/**
 * P02 数字孪生评估与训练页（双分屏规范指导 + 轻气泡语音陪伴版）：
 * - 竖屏：上下二分屏（上：规范指导区，下：实时孪生区）；横屏：左右二分屏（左：规范指导区，右：实时孪生区）；
 * - 上/左半区：顶部轻量 [AI] / [我] 对话气泡（无大框，AI 保留最新一句，用户说话后 3s 自动收起）
 *   + 中左 3D 规范「指导模型」 + 右侧「目标指标」竖条 + 底部「指导文字」；
 * - 下/右半区：中左 3D 实时「孪生手」 + 右上「实况」动态锚定相机小窗 + 右下「实时数据」竖条（与上方指标对齐）；
 * - 保留端侧 30Hz 动作教练、三级本地语音路由、硬件半双工防回声，移除“好的，您稍等。”等待提示音。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  Eye,
  Info,
  Mic,
  MicOff,
  RotateCcw,
  Camera,
  CameraOff,
} from "lucide-react";

import {
  androidHostActions,
  type OrientationModeWire,
} from "../adapters/androidBridge";
import {
  checkBackendHealth,
  requestCloudChat,
  requestCloudChatStream,
} from "../adapters/backendClient";
import {
  createStreamingSpeaker,
  isHandsFreeAvailable,
  playCoachClip,
  setCloudTtsAvailable,
  setHandsFreeMuted,
  speakText,
  startHandsFreeListening,
  stopHandsFreeListening,
  stopSpeaking,
  type StreamingSpeaker,
} from "../adapters/voiceBridge";
import { webLog } from "../adapters/webLog";
import { useFrameSourceApi } from "../app/FrameSourceContext";
import { BottomSheet, InfoList } from "../components/BottomSheet";
import {
  AiRobotAvatarIcon,
  FlipCameraIcon,
  ScreenRotateIcon,
  UserAvatarIcon,
} from "../components/TwinTrainingWidgets";
import { evaluateFiveDim } from "../evaluator/fiveDimEvaluator";
import { setPendingSettlement } from "../storage/localArchive";
import { GuideHandCanvas } from "../twin/GuideHandCanvas";
import {
  createNeutralAngles15,
  FINGER_NAMES_ZH,
} from "../twin/handKinematics";
import { TwinSceneCanvas } from "../twin/TwinSceneCanvas";
import {
  buildBaseline,
  handLabelZh,
  loadBaseline,
  saveBaseline,
  type HandBaseline,
} from "../training/baselineStore";
import {
  ASSESSMENT_EXTENSION_CONFIG,
  GUIDED_EXTENSION_CONFIG,
} from "../training/extensionTracker";
import { isFrameTrackable } from "../training/fingerMetrics";
import { DEFAULT_PINCH_CONFIG } from "../training/pinchTracker";
import {
  RealtimeCoachEngine,
  type ProactiveCoachCue,
} from "../training/realtimeCoach";
import {
  buildFingerBadge,
  useTwinTraining,
} from "../training/useTwinTraining";
import { TWIN_MODE_LABELS, type TwinMode } from "../training/twinTypes";
import {
  routeVoiceUtterance,
  type LocalVoiceCommand,
} from "../training/voiceIntentRouter";
import type { HandStateFrame, TrainingHand } from "../types/protocol";

const FRAME_STALE_MS = 900;
const TIP_VISIBLE_MS = 8000;
const TOAST_VISIBLE_MS = 1200;
const USER_BUBBLE_LINGER_MS = 3000;
const MAX_RECORDED_FRAMES = 900;
const RECORD_INTERVAL_MS = 65;
/** 播报结束后额外屏蔽 VAD 的尾音回声保护窗口（毫秒）。 */
const ECHO_TAIL_GUARD_MS = 450;
const NEUTRAL_ANGLES = createNeutralAngles15();

type CompanionPhase =
  | "paused"
  | "opening"
  | "listening"
  | "speaking_user"
  | "transcribing"
  | "thinking"
  | "speaking_ai"
  | "emergency"
  | "unavailable";

function stripInlineMarkdown(raw: string): string {
  return raw.replace(/\*\*(.*?)\*\*/g, "$1").replace(/[`#>*_~]/g, "");
}

function detectViewportLandscape(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth > window.innerHeight && window.innerWidth >= 520;
}

export interface TwinTrainingPageProps {
  entry: "train" | "assess";
  initialMode: TwinMode;
  expectedHand: TrainingHand;
  onSwitchExpectedHand: (hand: TrainingHand) => void;
  onBack: () => void;
  /** 评估完成后直接开始跟练（切换到训练入口）。 */
  onStartTraining: () => void;
  /** 训练完成结算跳转 P04 五维报告。 */
  onCompleteToReport: () => void;
}

export function TwinTrainingPage({
  entry,
  initialMode,
  expectedHand,
  onSwitchExpectedHand,
  onBack,
  onStartTraining,
  onCompleteToReport,
}: TwinTrainingPageProps) {
  const source = useFrameSourceApi();
  const assessment = entry === "assess";
  const handText = handLabelZh(expectedHand);
  const otherHand: TrainingHand = expectedHand === "left" ? "right" : "left";
  const otherHandText = handLabelZh(otherHand);

  const [mode, setMode] = useState<TwinMode>(initialMode);
  const [pipVisible, setPipVisible] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const [summary, setSummary] = useState<null | "training" | "assessment">(null);
  const [baseline, setBaseline] = useState<HandBaseline | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const [tip, setTip] = useState<{ text: string; at: number } | null>(null);

  // 横竖屏状态：默认随重力感应自动旋转，也可通过顶栏按钮手动切换
  const [orientationPref, setOrientationPref] = useState<OrientationModeWire>("auto");
  const [viewportLandscape, setViewportLandscape] = useState<boolean>(detectViewportLandscape);

  // 轻量级 AI / 用户对话气泡状态（保留 AI 最新一句；用户气泡开口显现、3s 后自动淡出）
  const [companionEnabled, setCompanionEnabled] = useState(true);
  const [companionPhase, setCompanionPhase] = useState<CompanionPhase>(() =>
    isHandsFreeAvailable() ? "opening" : "unavailable"
  );
  const [emergencyPaused, setEmergencyPaused] = useState(false);
  const [userBubbleText, setUserBubbleText] = useState<string>("");
  const [aiReplyText, setAiReplyText] = useState<string>("");
  const [companionError, setCompanionError] = useState<string | null>(null);
  const [voiceLevel, setVoiceLevel] = useState(0);

  const handledRef = useRef(false);
  const recordedFramesRef = useRef<HandStateFrame[]>([]);
  const lastRecordTsRef = useRef(0);
  const startedAtRef = useRef(Date.now());
  const liveSlotRef = useRef<HTMLButtonElement | null>(null);
  const streamSpeakerRef = useRef<StreamingSpeaker | null>(null);
  const echoTimerRef = useRef<number | null>(null);
  const revealTimerRef = useRef<number | null>(null);
  const releaseGuardRef = useRef<number | null>(null);
  const userBubbleTimerRef = useRef<number | null>(null);
  const cloudOnlineRef = useRef(false);
  const coachEngineRef = useRef<RealtimeCoachEngine>(new RealtimeCoachEngine());
  const wristWindowRef = useRef<Array<[number, number]>>([]);
  const wristSwayRef = useRef(0);
  const companionPhaseRef = useRef<CompanionPhase>(companionPhase);
  companionPhaseRef.current = companionPhase;
  const companionEnabledRef = useRef(companionEnabled);
  companionEnabledRef.current = companionEnabled;
  const emergencyPausedRef = useRef(emergencyPaused);
  emergencyPausedRef.current = emergencyPaused;

  const isLandscape =
    orientationPref === "landscape" ||
    (orientationPref === "auto" && viewportLandscape);

  const focusFinger =
    baseline && baseline.weakestFinger >= 0 ? baseline.weakestFinger : null;
  const { snapshot, feedback, reset } = useTwinTraining(
    source,
    mode,
    focusFinger,
    baseline,
    { assessment, expectedHand }
  );

  // 最新训练状态快照引用，供语音路由回调实时读取（避免闭包陈旧）
  const liveCtxRef = useRef({
    handText,
    expectedHand,
    otherHand,
    assessment,
    mode,
    facing: source.bridgeState?.cameraFacing ?? ("rear" as "rear" | "front"),
    snapshot,
    baseline,
  });
  liveCtxRef.current = {
    handText,
    expectedHand,
    otherHand,
    assessment,
    mode,
    facing: source.bridgeState?.cameraFacing ?? "rear",
    snapshot,
    baseline,
  };

  useEffect(() => {
    setBaseline(loadBaseline(expectedHand));
  }, [expectedHand]);

  useEffect(() => {
    handledRef.current = false;
    recordedFramesRef.current = [];
    lastRecordTsRef.current = 0;
    startedAtRef.current = Date.now();
    setSummary(null);
    setEmergencyPaused(false);
  }, [entry, expectedHand]);

  // 监听视口宽高变化（支持手机重力旋转与浏览器预览）
  useEffect(() => {
    const syncViewport = () => setViewportLandscape(detectViewportLandscape());
    syncViewport();
    window.addEventListener("resize", syncViewport);
    window.addEventListener("orientationchange", syncViewport);
    return () => {
      window.removeEventListener("resize", syncViewport);
      window.removeEventListener("orientationchange", syncViewport);
    };
  }, []);

  // 录制有效关键帧 + 滑动计算腕部晃动幅值（用于端侧抗代偿主动陪伴）
  useEffect(() => {
    const unsub = source.subscribe((frame) => {
      if (emergencyPausedRef.current) return;
      if (!isFrameTrackable(frame)) return;
      if (
        frame.source !== "mock_glove" &&
        (frame.handedness === "left" || frame.handedness === "right") &&
        frame.handedness !== expectedHand
      ) {
        return;
      }
      const win = wristWindowRef.current;
      win.push([frame.wristPos[0], frame.wristPos[1]]);
      if (win.length > 15) win.shift();
      if (win.length >= 6) {
        let mx = 0;
        let my = 0;
        for (let i = 0; i < win.length; i += 1) {
          mx += win[i][0];
          my += win[i][1];
        }
        mx /= win.length;
        my /= win.length;
        let vx = 0;
        let vy = 0;
        for (let i = 0; i < win.length; i += 1) {
          vx += (win[i][0] - mx) ** 2;
          vy += (win[i][1] - my) ** 2;
        }
        wristSwayRef.current = Math.hypot(
          Math.sqrt(vx / win.length),
          Math.sqrt(vy / win.length)
        );
      }
      if (
        frame.ts - lastRecordTsRef.current >= RECORD_INTERVAL_MS &&
        recordedFramesRef.current.length < MAX_RECORDED_FRAMES
      ) {
        lastRecordTsRef.current = frame.ts;
        recordedFramesRef.current.push(frame);
      }
    });
    return unsub;
  }, [source, expectedHand]);

  const clearUserBubbleLater = useCallback((immediately = false) => {
    if (userBubbleTimerRef.current !== null) {
      window.clearTimeout(userBubbleTimerRef.current);
      userBubbleTimerRef.current = null;
    }
    if (immediately) {
      setUserBubbleText("");
      return;
    }
    userBubbleTimerRef.current = window.setTimeout(() => {
      userBubbleTimerRef.current = null;
      setUserBubbleText("");
    }, USER_BUBBLE_LINGER_MS);
  }, []);

  const clearPlaybackTimers = useCallback(() => {
    if (echoTimerRef.current !== null) {
      window.clearTimeout(echoTimerRef.current);
      echoTimerRef.current = null;
    }
    if (revealTimerRef.current !== null) {
      window.clearInterval(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    if (releaseGuardRef.current !== null) {
      window.clearTimeout(releaseGuardRef.current);
      releaseGuardRef.current = null;
    }
  }, []);

  /** 半双工放开 VAD（带 450ms 尾音回声保护），恢复免提监听。 */
  const releaseEchoGate = useCallback(() => {
    if (echoTimerRef.current !== null) {
      window.clearTimeout(echoTimerRef.current);
    }
    echoTimerRef.current = window.setTimeout(() => {
      echoTimerRef.current = null;
      if (companionEnabledRef.current) {
        setHandsFreeMuted(false);
        setCompanionPhase(emergencyPausedRef.current ? "emergency" : "listening");
      }
    }, ECHO_TAIL_GUARD_MS);
  }, []);

  /** 以预制百炼暖声 MP3（优先 0ms）或云端 TTS 播报短句，期间自动锁住 VAD 防回声。 */
  const speakShortWithEchoGate = useCallback(
    (text: string, options?: { clipId?: string; nextPhaseAfter?: CompanionPhase }) => {
      clearPlaybackTimers();
      clearUserBubbleLater(true);
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      setHandsFreeMuted(true);
      setCompanionPhase(
        options?.nextPhaseAfter === "emergency" ? "emergency" : "speaking_ai"
      );

      const onFinished = () => {
        if (options?.nextPhaseAfter === "paused") {
          setCompanionEnabled(false);
          return;
        }
        releaseEchoGate();
      };

      const ok = options?.clipId
        ? playCoachClip(options.clipId, text, onFinished)
        : speakText(text, onFinished);
      if (!ok) {
        onFinished();
      }
    },
    [clearPlaybackTimers, clearUserBubbleLater, releaseEchoGate]
  );

  /** 展示并播报一条端侧主动陪伴提示（仅在实时陪伴开启且未被打断时触发）。 */
  const deliverProactiveCue = useCallback(
    (cue: ProactiveCoachCue) => {
      if (!companionEnabledRef.current || emergencyPausedRef.current) return;
      setAiReplyText(cue.text);
      speakShortWithEchoGate(cue.text, { clipId: cue.clipId });
    },
    [speakShortWithEchoGate]
  );

  // 进入 P02：开启相机推理 + 允许横竖屏旋转 + 探测云端语音状态；离开时还原竖屏并清空 PiP 矩形
  const { isAndroidHost, setLocalMockPattern } = source;
  useEffect(() => {
    webLog.info(`P02 mount entry=${entry} mode=${mode} androidHost=${isAndroidHost}`);
    androidHostActions.setOrientationMode("auto");
    androidHostActions.setCaptureActive(true);
    androidHostActions.setCameraPreviewVisible(true);

    void checkBackendHealth().then((st) => {
      cloudOnlineRef.current = st.reachable;
      const voiceReady = st.reachable && (st.voiceConfigured ?? true);
      setCloudTtsAvailable(voiceReady);
    });

    return () => {
      webLog.info("P02 unmount -> restore portrait, clear pip rect & cleanup audio");
      clearPlaybackTimers();
      if (userBubbleTimerRef.current !== null) {
        window.clearTimeout(userBubbleTimerRef.current);
        userBubbleTimerRef.current = null;
      }
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      stopSpeaking();
      stopHandsFreeListening();
      androidHostActions.setCaptureActive(false);
      androidHostActions.clearCameraPreviewRect();
      androidHostActions.setOrientationMode("portrait");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 将「实况」占位槽的精确视口坐标同步给 Android 宿主（横竖屏切换自动跟随）
  useEffect(() => {
    androidHostActions.setCameraPreviewVisible(pipVisible);
    if (!isAndroidHost || !pipVisible) {
      androidHostActions.clearCameraPreviewRect();
      return undefined;
    }

    const reportRect = () => {
      const el = liveSlotRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10) {
        androidHostActions.setCameraPreviewRect(
          rect.left,
          rect.top,
          rect.width,
          rect.height
        );
      }
    };

    const rafId = window.requestAnimationFrame(reportRect);
    const settleTimer = window.setTimeout(reportRect, 220);
    const el = liveSlotRef.current;
    const ro =
      typeof ResizeObserver !== "undefined" && el
        ? new ResizeObserver(() => reportRect())
        : null;
    if (ro && el) ro.observe(el);

    window.addEventListener("resize", reportRect);
    window.addEventListener("orientationchange", reportRect);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
      ro?.disconnect();
      window.removeEventListener("resize", reportRect);
      window.removeEventListener("orientationchange", reportRect);
    };
  }, [isAndroidHost, pipVisible, isLandscape]);

  // 入场开场主动引导（延迟 900ms，等页面与麦克风稳定后用预制 MP3 播报一次）
  useEffect(() => {
    coachEngineRef.current.resetForContext();
    const timer = window.setTimeout(() => {
      if (!companionEnabledRef.current || emergencyPausedRef.current) return;
      const phase = companionPhaseRef.current;
      if (
        phase === "speaking_user" ||
        phase === "transcribing" ||
        phase === "thinking" ||
        phase === "speaking_ai"
      ) {
        return;
      }
      const cue = coachEngineRef.current.onEnter(assessment, mode, Date.now());
      if (cue) deliverProactiveCue(cue);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [assessment, mode, deliverProactiveCue]);

  const restartTraining = useCallback(() => {
    handledRef.current = false;
    recordedFramesRef.current = [];
    lastRecordTsRef.current = 0;
    startedAtRef.current = Date.now();
    reset();
    setSummary(null);
    setEmergencyPaused(false);
  }, [reset]);

  const switchMode = useCallback(
    (next: TwinMode) => {
      if (next === mode) return;
      webLog.info(`P02 switchMode ${mode} -> ${next}`);
      handledRef.current = false;
      recordedFramesRef.current = [];
      lastRecordTsRef.current = 0;
      startedAtRef.current = Date.now();
      setSummary(null);
      setMode(next);
    },
    [mode]
  );

  const toggleOrientation = useCallback(() => {
    const next: OrientationModeWire = isLandscape ? "portrait" : "landscape";
    setOrientationPref(next);
    androidHostActions.setOrientationMode(next);
  }, [isLandscape]);

  const goToSettlementReport = useCallback(() => {
    clearPlaybackTimers();
    streamSpeakerRef.current?.cancel();
    stopSpeaking();
    stopHandsFreeListening();
    const ctx = liveCtxRef.current;
    const durationSec = Math.max(1, (Date.now() - startedAtRef.current) / 1000);
    const taskMode = ctx.mode === "pinch" ? "twin_pinch" : "twin_extension";
    const completedReps =
      ctx.mode === "pinch" ? ctx.snapshot.pinchTotal : ctx.snapshot.totalReps;
    const targetReps =
      ctx.mode === "pinch"
        ? DEFAULT_PINCH_CONFIG.repsPerFinger * 4
        : ctx.snapshot.repsPerSet * ctx.snapshot.targetSets;

    const assessmentObj = evaluateFiveDim({
      sessionId: `${taskMode}_${Date.now()}`,
      mode: taskMode,
      frames: recordedFramesRef.current,
      baseline: ctx.baseline,
      durationSec,
      taskMetrics: {
        completedReps,
        targetReps,
        pinchFocusFinger: ctx.mode === "pinch" ? ctx.snapshot.pinchTarget : undefined,
      },
    });
    setPendingSettlement({
      assessment: assessmentObj,
      handedness: ctx.expectedHand,
      completedReps,
      targetReps,
      frames: recordedFramesRef.current,
      createdAt: Date.now(),
    });
    onCompleteToReport();
  }, [clearPlaybackTimers, onCompleteToReport]);

  const settleRef = useRef(goToSettlementReport);
  settleRef.current = goToSettlementReport;

  /** Level 1 本地快捷指令执行器（0ms 响应，直接播放预制百炼 MP3，不走大模型）。 */
  const executeLocalCommand = useCallback(
    (cmd: LocalVoiceCommand, reply: string, clipId: string) => {
      const ctx = liveCtxRef.current;
      setAiReplyText(reply);
      switch (cmd) {
        case "reset":
          restartTraining();
          break;
        case "resume_training":
          setEmergencyPaused(false);
          break;
        case "switch_left":
          if (ctx.expectedHand !== "left") onSwitchExpectedHand("left");
          break;
        case "switch_right":
          if (ctx.expectedHand !== "right") onSwitchExpectedHand("right");
          break;
        case "mode_pinch":
          if (!ctx.assessment) switchMode("pinch");
          break;
        case "mode_extension":
          if (!ctx.assessment) switchMode("extension");
          break;
        case "ghost_on":
        case "ghost_off":
          break;
        case "flip_camera":
          androidHostActions.switchCamera(ctx.facing === "rear" ? "front" : "rear");
          break;
        case "toggle_pip":
          setPipVisible((v) => !v);
          break;
        case "finish_report":
          handledRef.current = true;
          goToSettlementReport();
          return;
        case "pause_companion":
          speakShortWithEchoGate(reply, { clipId, nextPhaseAfter: "paused" });
          return;
      }
      speakShortWithEchoGate(reply, { clipId });
    },
    [
      goToSettlementReport,
      onSwitchExpectedHand,
      restartTraining,
      speakShortWithEchoGate,
      switchMode,
    ]
  );

  /** Level 2 开放式提问：静默请求云端 SSE（已移除“好的，您稍等。”提示音），保留 AI 最新一句气泡直至流式回复开始。 */
  const handleCloudQa = useCallback(
    async (question: string) => {
      const ctx = liveCtxRef.current;
      setCompanionPhase("thinking");
      setHandsFreeMuted(true);

      const liveBadge = buildFingerBadge(
        ctx.snapshot.fingerStatus,
        ctx.snapshot.statusReady,
        ctx.baseline
      );
      const realtimeSummary = [
        `正在进行${ctx.handText}${ctx.assessment ? "手部评估" : TWIN_MODE_LABELS[ctx.mode]}`,
        ctx.snapshot.targetAngle !== null
          ? `实时目标指角度 ${ctx.snapshot.targetAngle}°`
          : null,
        ctx.snapshot.synergy !== null
          ? `协同 ${ctx.snapshot.synergy.toFixed(2)}`
          : null,
        ctx.snapshot.smoothness !== null
          ? `流畅度 ${ctx.snapshot.smoothness}%`
          : null,
        liveBadge ? `当前指态：${liveBadge.label}` : null,
      ]
        .filter(Boolean)
        .join("，");

      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();

      let fullStreamed = "";
      let revealedLen = 0;
      let revealStarted = false;
      let streamDone = false;

      const startSyncedReveal = () => {
        if (revealStarted) return;
        revealStarted = true;
        clearUserBubbleLater(true);
        if (releaseGuardRef.current !== null) {
          window.clearTimeout(releaseGuardRef.current);
          releaseGuardRef.current = null;
        }
        setCompanionPhase("speaking_ai");
        revealedLen = Math.min(fullStreamed.length, 4);
        if (revealedLen > 0) {
          setAiReplyText(stripInlineMarkdown(fullStreamed.slice(0, revealedLen)));
        }
        revealTimerRef.current = window.setInterval(() => {
          if (revealedLen < fullStreamed.length) {
            revealedLen = Math.min(fullStreamed.length, revealedLen + 1);
            setAiReplyText(stripInlineMarkdown(fullStreamed.slice(0, revealedLen)));
          } else if (streamDone && revealTimerRef.current !== null) {
            window.clearInterval(revealTimerRef.current);
            revealTimerRef.current = null;
          }
        }, 135);
      };

      const speaker = createStreamingSpeaker({
        onAudioStart: startSyncedReveal,
        onAllDone: () => {
          if (revealTimerRef.current !== null) {
            window.clearInterval(revealTimerRef.current);
            revealTimerRef.current = null;
          }
          if (fullStreamed) setAiReplyText(stripInlineMarkdown(fullStreamed));
          releaseEchoGate();
        },
      });
      streamSpeakerRef.current = speaker;

      let usedStream = false;
      let cloud = await requestCloudChatStream(
        {
          handedness: ctx.expectedHand,
          message: question,
          activePlanSummary: realtimeSummary,
          voiceMode: true,
        },
        {
          onDelta: (delta) => {
            fullStreamed += delta;
            if (!usedStream) {
              usedStream = true;
              releaseGuardRef.current = window.setTimeout(startSyncedReveal, 4000);
            }
            speaker.pushDelta(delta);
          },
        }
      );

      if (cloud && usedStream) {
        fullStreamed = cloud.reply;
        streamDone = true;
        speaker.finish();
        streamSpeakerRef.current = null;
        return;
      }

      speaker.cancel();
      streamSpeakerRef.current = null;
      clearPlaybackTimers();

      if (!cloud && cloudOnlineRef.current) {
        cloud = await requestCloudChat({
          handedness: ctx.expectedHand,
          message: question,
          activePlanSummary: realtimeSummary,
          voiceMode: true,
        });
      }

      if (cloud?.reply) {
        const clean = stripInlineMarkdown(cloud.reply);
        setAiReplyText(clean);
        speakShortWithEchoGate(clean);
      } else {
        const offlineTip = `当前网络较慢，请先保持${ctx.handText}放稳前臂、匀速慢练，以微酸不痛为准。`;
        setAiReplyText(offlineTip);
        speakShortWithEchoGate(offlineTip);
      }
    },
    [clearPlaybackTimers, clearUserBubbleLater, releaseEchoGate, speakShortWithEchoGate]
  );

  /** 统一入口：ASR 产出完整一句话 → 三级本地路由层分流。 */
  const handleRecognizedSentence = useCallback(
    (text: string) => {
      setUserBubbleText(text);
      clearUserBubbleLater(false);
      setCompanionError(null);
      const decision = routeVoiceUtterance(text);
      webLog.info(`P02 voiceRoute level=${decision.level} kind=${decision.kind} text=${text}`);

      if (decision.level === 0) {
        setEmergencyPaused(true);
        setAiReplyText(decision.reply);
        speakShortWithEchoGate(decision.reply, {
          clipId: decision.clipId,
          nextPhaseAfter: "emergency",
        });
        return;
      }

      if (decision.level === 1) {
        executeLocalCommand(decision.command, decision.reply, decision.clipId);
        return;
      }

      void handleCloudQa(decision.cleanedText);
    },
    [clearUserBubbleLater, executeLocalCommand, handleCloudQa, speakShortWithEchoGate]
  );

  const sentenceHandlerRef = useRef(handleRecognizedSentence);
  sentenceHandlerRef.current = handleRecognizedSentence;

  // 常开免提 VAD 监听生命周期（严格仅在开关切换或页面卸载时启停）
  useEffect(() => {
    if (!companionEnabled) {
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      stopSpeaking();
      stopHandsFreeListening();
      setVoiceLevel(0);
      setCompanionPhase("paused");
      return;
    }

    if (!isHandsFreeAvailable()) {
      setCompanionPhase("unavailable");
      return;
    }
    setCompanionError(null);
    setCompanionPhase("opening");
    const ok = startHandsFreeListening({
      onReady: () => {
        setCompanionError(null);
        setCompanionPhase(emergencyPausedRef.current ? "emergency" : "listening");
      },
      onLevel: (rms) => {
        setVoiceLevel(Math.min(1, rms * 5.5));
      },
      onSpeechStart: () => {
        setCompanionError(null);
        setCompanionPhase("speaking_user");
      },
      onTranscribing: () => {
        setCompanionPhase("transcribing");
      },
      onSentence: (text) => sentenceHandlerRef.current(text),
      onIgnored: () => {
        setCompanionPhase(emergencyPausedRef.current ? "emergency" : "listening");
      },
      onError: (reason) => {
        setCompanionError(reason);
        setCompanionPhase((cur) => (cur === "transcribing" ? "listening" : cur));
      },
      onStopped: () => {
        setVoiceLevel(0);
        setCompanionPhase("paused");
        setCompanionEnabled(false);
      },
    });
    if (!ok) {
      setCompanionPhase("paused");
      setCompanionEnabled(false);
      setCompanionError("麦克风暂时忙碌，请点击语音按钮重试");
    }

    return () => {
      stopHandsFreeListening();
    };
  }, [companionEnabled, clearPlaybackTimers]);

  useEffect(() => {
    if (isAndroidHost) return;
    setLocalMockPattern(mode === "pinch" ? "pinch" : "fist");
  }, [mode, isAndroidHost, setLocalMockPattern]);

  const coachTip = source.coachTip;
  useEffect(() => {
    if (!coachTip) return;
    setTip({ text: coachTip.text, at: Date.now() });
  }, [coachTip]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), TOAST_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // 训练计数轻提示 + 端侧主动节奏鼓励/组间分指总结
  useEffect(() => {
    if (!feedback || emergencyPaused) return;
    let text: string | null = null;
    switch (feedback.kind) {
      case "flexed":
        text = "握拳到位";
        break;
      case "rep":
        text = `伸展达标 ${feedback.count}`;
        break;
      case "set":
        text = `第 ${feedback.count} 组完成`;
        break;
      case "pinch":
        text = `对指成功 ${feedback.count}`;
        break;
      case "fingerDone":
        text = feedback.finger ? `${FINGER_NAMES_ZH[feedback.finger]}完成` : "换下一指";
        break;
      case "wrongPinchFinger":
        text = feedback.finger ? `请轻触${FINGER_NAMES_ZH[feedback.finger]}` : "捏错手指啦";
        break;
      case "roundDone":
        text = "一轮对指完成";
        break;
      default:
        return;
    }
    if (text) setToast({ id: feedback.id, text });

    const phase = companionPhaseRef.current;
    const allowFeedbackVoice =
      companionEnabledRef.current &&
      (phase === "listening" ||
        (feedback.kind === "fingerDone" &&
          phase !== "speaking_user" &&
          phase !== "transcribing" &&
          phase !== "thinking"));

    if (allowFeedbackVoice) {
      const ctx = liveCtxRef.current;
      const cue = coachEngineRef.current.onFeedback(
        feedback,
        ctx.snapshot,
        ctx.baseline,
        ctx.assessment,
        Date.now()
      );
      if (cue) deliverProactiveCue(cue);
    }
  }, [feedback, emergencyPaused, deliverProactiveCue]);

  // 统一训练收尾：完成五指伸展或拇指对指后进入 P04 结算
  useEffect(() => {
    if (handledRef.current || emergencyPaused) return;
    if (snapshot.done || (assessment && snapshot.assessRom)) {
      handledRef.current = true;
      const nowMs = Date.now();
      if (mode === "extension" && recordedFramesRef.current.length > 0) {
        const previewEval = evaluateFiveDim({
          sessionId: `ext_base_${expectedHand}_${nowMs}`,
          mode: "twin_extension",
          frames: recordedFramesRef.current,
          baseline,
          durationSec: Math.max(1, (nowMs - startedAtRef.current) / 1000),
          taskMetrics: {
            completedReps: snapshot.totalReps,
            targetReps: snapshot.repsPerSet * snapshot.targetSets,
          },
        });
        const nextBase = buildBaseline(previewEval.fingerRom, nowMs);
        saveBaseline(nextBase, expectedHand);
        setBaseline(nextBase);
      }
      settleRef.current();
    }
  }, [
    assessment,
    baseline,
    emergencyPaused,
    expectedHand,
    mode,
    snapshot.assessRom,
    snapshot.done,
    snapshot.totalReps,
    snapshot.repsPerSet,
    snapshot.targetSets,
  ]);

  // 周期刷新陈旧性 + 驱动端侧主动陪伴观察（差几度加油 / 抗代偿 / 错手提醒）
  useEffect(() => {
    const timer = window.setInterval(() => {
      const ts = Date.now();
      setNow(ts);
      if (!companionEnabledRef.current || emergencyPausedRef.current) return;
      const phase = companionPhaseRef.current;
      const busyNow = phase !== "listening";
      const ctx = liveCtxRef.current;
      const latestFrame = source.latestFrame;
      const isFresh = latestFrame !== null && ts - latestFrame.ts < FRAME_STALE_MS;
      const cue = coachEngineRef.current.onTick({
        nowMs: ts,
        tracked: isFresh && ctx.snapshot.tracked,
        wrongHand: isFresh && ctx.snapshot.tracked && ctx.snapshot.wrongHand,
        assessment: ctx.assessment,
        mode: ctx.mode,
        targetAngle: ctx.snapshot.targetAngle,
        wristSway: wristSwayRef.current,
        emergencyPaused: emergencyPausedRef.current,
        busy: busyNow,
      });
      if (cue) deliverProactiveCue(cue);
    }, 400);
    return () => window.clearInterval(timer);
  }, [source, deliverProactiveCue]);

  const latest = source.latestFrame;
  const fresh = latest !== null && now - latest.ts < FRAME_STALE_MS;
  const isMock = latest?.source === "mock_glove";
  const noInput = !isAndroidHost && !source.localMockEnabled;
  const tracked = fresh && snapshot.tracked;
  const wrongHand = tracked && snapshot.wrongHand;
  const facing = source.bridgeState?.cameraFacing ?? "rear";

  const badge = buildFingerBadge(snapshot.fingerStatus, snapshot.statusReady, baseline);
  const hasWeakBadge = Boolean(
    tracked && !wrongHand && badge && (badge.tone === "weak" || badge.tone === "limited")
  );
  const topStatusClass = wrongHand
    ? "is-warn"
    : hasWeakBadge
      ? badge!.tone === "limited"
        ? "is-limited"
        : "is-warn"
      : isMock
        ? "is-warn"
        : tracked
          ? "is-tracking"
          : "is-idle";
  const topStatusText = wrongHand
    ? `请换${handText}`
    : hasWeakBadge
      ? badge!.label
      : isMock
        ? `仿真 · ${handText}`
        : noInput
          ? "等待画面"
          : tracked
            ? `${handText}追踪中`
            : `请伸出${handText}`;

  const tipVisible = tip !== null && now - tip.at < TIP_VISIBLE_MS;
  const handSide =
    latest?.handedness === "left" || latest?.handedness === "right"
      ? latest.handedness
      : expectedHand;

  const extCfg = assessment ? ASSESSMENT_EXTENSION_CONFIG : GUIDED_EXTENSION_CONFIG;
  const targetRepsTotal = snapshot.repsPerSet * snapshot.targetSets;
  const pinchTotalTarget = DEFAULT_PINCH_CONFIG.repsPerFinger * 4;

  // 当前指导文字（规范指导区底部一行清晰要领）
  const guideText = emergencyPaused
    ? "安全保护已暂停训练，放松手部后点击「恢复」或说「继续训练」"
    : mode === "pinch"
      ? `拇指与${FINGER_NAMES_ZH[snapshot.pinchTarget]}指尖轻触成 O 形，其余指放松`
      : snapshot.phase === "flexed" || snapshot.phase === "extending"
        ? `保持片刻后缓慢完全张开（≤ ${extCfg.openMaxDeg}°）`
        : `缓慢匀速握拳至 ≥ ${extCfg.flexTargetDeg}°，跟着上方模型节拍`;

  const angleMet =
    snapshot.targetAngle !== null &&
    (mode === "pinch"
      ? snapshot.pinchTouching
      : snapshot.targetAngle >= extCfg.flexTargetDeg);

  // AI 气泡始终保留最新一句；出错时简短提示，否则展示最新 AI 语音句子
  const aiBubbleDisplay = companionError
    ? companionError
    : aiReplyText ||
      (companionEnabled
        ? "跟着指导模型动作，随时语音提问或说“重来 / 换手”"
        : "语音陪伴已静音，点右上麦克风开启");

  const showUserBubble =
    companionPhase === "speaking_user" ||
    companionPhase === "transcribing" ||
    Boolean(userBubbleText);

  const sourceText = isMock
    ? "仿真测试源（非真实传感器）"
    : `视觉 · ${facing === "front" ? "前置" : "后置"}摄像头`;

  const barMultipliers = [0.55, 0.9, 1.0, 0.85, 0.5];

  return (
    <div className={`p2 p2v2 ${isLandscape ? "is-landscape" : "is-portrait"}`}>
      {/* 极简半透明顶栏：保留全部功能而不侵占双分屏主体 */}
      <header className="p2v2-topbar">
        <div className="p2v2-top-left">
          <button
            type="button"
            className="p2v2-iconbtn"
            aria-label="返回"
            onClick={onBack}
          >
            <ChevronLeft size={20} />
          </button>
          <div className="p2v2-title-wrap">
            <h1 className="p2v2-title">
              {handText} · {mode === "pinch" ? "拇指对指" : "五指伸展"}
            </h1>
            <span className={`p2-top-chip ${topStatusClass}`} role="status">
              <i className="p2-dot" />
              {topStatusText}
            </span>
          </div>
        </div>

        <div className="p2v2-top-actions">
          <button
            type="button"
            className={`p2v2-iconbtn ${companionEnabled ? "is-on" : ""}`}
            aria-label={companionEnabled ? "静音 AI 语音陪伴" : "开启 AI 语音陪伴"}
            aria-pressed={companionEnabled}
            onClick={() => setCompanionEnabled((v) => !v)}
          >
            {companionEnabled ? <Mic size={16} /> : <MicOff size={16} />}
          </button>

          <button
            type="button"
            className={`p2v2-iconbtn ${isLandscape ? "is-on" : ""}`}
            aria-label={isLandscape ? "切回竖屏" : "切为横屏"}
            onClick={toggleOrientation}
          >
            <ScreenRotateIcon landscape={isLandscape} />
          </button>

          {isAndroidHost ? (
            <button
              type="button"
              className="p2v2-iconbtn"
              aria-label="切换前后摄像头"
              onClick={() =>
                androidHostActions.switchCamera(facing === "rear" ? "front" : "rear")
              }
            >
              <FlipCameraIcon facing={facing} />
            </button>
          ) : (
            <button
              type="button"
              className={`p2v2-iconbtn ${source.localMockEnabled ? "is-on" : ""}`}
              aria-label="仿真预览"
              aria-pressed={source.localMockEnabled}
              onClick={() => source.setLocalMockEnabled(!source.localMockEnabled)}
            >
              <Eye size={16} />
            </button>
          )}

          <button
            type="button"
            className="p2v2-iconbtn"
            aria-label="重置"
            onClick={restartTraining}
          >
            <RotateCcw size={15} />
          </button>

          {!assessment && (
            <button
              type="button"
              className="p2v2-done-btn"
              onClick={() => {
                handledRef.current = true;
                goToSettlementReport();
              }}
            >
              完成
            </button>
          )}

          <button
            type="button"
            className="p2v2-iconbtn"
            aria-label="数据来源说明"
            onClick={() => setInfoOpen(true)}
          >
            <Info size={16} />
          </button>
        </div>
      </header>

      {/* 主体二分屏：竖屏上下，横屏左右 */}
      <main className="p2v2-split">
        {/* 上半区 / 左半区：规范指导区 */}
        <section className="p2v2-pane is-guide" aria-label="规范指导区">
          {/* 顶部轻量对话气泡（无大框，语音为主） */}
          <div className="p2v2-bubbles">
            <div
              className={`p2v2-bubble-row is-ai is-${companionPhase} ${emergencyPaused ? "is-emergency" : ""}`}
            >
              <span className="p2v2-avatar is-ai" aria-hidden="true">
                <AiRobotAvatarIcon
                  emergency={emergencyPaused}
                  speaking={companionPhase === "speaking_ai"}
                />
              </span>
              <div className="p2v2-bubble is-ai">
                <p className="p2v2-bubble-text">{aiBubbleDisplay}</p>
                {companionPhase === "thinking" && (
                  <span className="p2v2-thinking-dots" aria-label="思考中">
                    <i />
                    <i />
                    <i />
                  </span>
                )}
                {emergencyPaused && (
                  <div className="p2v2-emg-inline">
                    <button
                      type="button"
                      className="p2-emg-btn is-resume"
                      onClick={() => {
                        setEmergencyPaused(false);
                        setCompanionPhase(companionEnabled ? "listening" : "paused");
                      }}
                    >
                      恢复
                    </button>
                    <button type="button" className="p2-emg-btn" onClick={onBack}>
                      首页
                    </button>
                  </div>
                )}
              </div>
            </div>

            {showUserBubble && (
              <div className="p2v2-bubble-row is-user">
                <div className="p2v2-bubble is-user">
                  {companionPhase === "speaking_user" ? (
                    <span className="p2v2-user-live">
                      <span className="p2-mini-wave" aria-hidden="true">
                        {barMultipliers.map((m, idx) => {
                          const h = 5 + Math.round(voiceLevel * 11 * m);
                          return <i key={idx} style={{ height: `${h}px` }} />;
                        })}
                      </span>
                      <span>聆听中…</span>
                    </span>
                  ) : companionPhase === "transcribing" ? (
                    <span className="p2v2-user-live">识别中…</span>
                  ) : (
                    <span className="p2v2-user-text">{userBubbleText}</span>
                  )}
                </div>
                <span className="p2v2-avatar is-user" aria-hidden="true">
                  <UserAvatarIcon />
                </span>
              </div>
            )}
          </div>

          {/* 中部：左侧 3D 指导模型 + 右侧「目标指标」竖列 */}
          <div className="p2v2-pane-body">
            <div className="p2v2-model-stage is-guide">
              <span className="p2v2-stage-tag">指导模型</span>
              <div className="p2v2-guide-aura" aria-hidden="true" />
              <GuideHandCanvas
                handedness={expectedHand}
                mode={mode}
                pinchTarget={snapshot.pinchTarget}
              />
            </div>

            <aside className="p2v2-side-col" aria-label="目标指标">
              <div className="p2v2-col-box is-target">
                <span className="p2v2-col-title">目标指标</span>
                {mode === "extension" ? (
                  <>
                    <div className="p2v2-stat">
                      <span>握拳</span>
                      <strong>≥{extCfg.flexTargetDeg}°</strong>
                    </div>
                    <div className="p2v2-stat">
                      <span>张开</span>
                      <strong>≤{extCfg.openMaxDeg}°</strong>
                    </div>
                    <div className="p2v2-stat">
                      <span>进度</span>
                      <strong>
                        {snapshot.totalReps}/{targetRepsTotal}
                      </strong>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="p2v2-stat">
                      <span>目标指</span>
                      <strong>{FINGER_NAMES_ZH[snapshot.pinchTarget]}</strong>
                    </div>
                    <div className="p2v2-stat">
                      <span>本指</span>
                      <strong>
                        {snapshot.pinchCounts[snapshot.pinchTarget]}/
                        {DEFAULT_PINCH_CONFIG.repsPerFinger}
                      </strong>
                    </div>
                    <div className="p2v2-stat">
                      <span>总计</span>
                      <strong>
                        {snapshot.pinchTotal}/{pinchTotalTarget}
                      </strong>
                    </div>
                  </>
                )}
              </div>
            </aside>
          </div>

          {/* 底部：一行「指导文字」 + 极细进度条 */}
          <div className="p2v2-guide-text">
            <span>{guideText}</span>
            <div className="p2v2-guide-bar" aria-hidden="true">
              <i style={{ width: `${Math.round(snapshot.progress * 100)}%` }} />
            </div>
          </div>
        </section>

        <div className="p2v2-divider" aria-hidden="true" />

        {/* 下半区 / 右半区：实时孪生区 */}
        <section className="p2v2-pane is-twin" aria-label="实时孪生区">
          {(wrongHand || tipVisible) && (
            <div className="p2v2-inline-alert" role="alert">
              <span>
                {wrongHand
                  ? `检测到${otherHandText}，请换${handText}`
                  : tip?.text}
              </span>
              {wrongHand ? (
                <button type="button" onClick={() => onSwitchExpectedHand(otherHand)}>
                  改练{otherHandText}
                </button>
              ) : (
                isAndroidHost && (
                  <button
                    type="button"
                    onClick={() => androidHostActions.setCaptureActive(true)}
                  >
                    重试
                  </button>
                )
              )}
            </div>
          )}

          <div className="p2v2-pane-body">
            <div className="p2v2-model-stage is-twin">
              <span className="p2v2-stage-tag is-twin">孪生手</span>
              <div className="p2-aura" aria-hidden="true" />
              <div className="p2-base" aria-hidden="true">
                <i />
                <i />
                <i />
              </div>
              <TwinSceneCanvas
                frameRef={source.liveFrameRef}
                handedness={handSide}
                fingerStatus={snapshot.fingerStatus}
                ghostVisible={false}
                ghostTargetAngles={NEUTRAL_ANGLES}
                highlightFinger={
                  mode === "pinch" && !assessment ? snapshot.pinchTarget : null
                }
                immersive
              />
              {toast && <div className="p2-toast is-visible">{toast.text}</div>}
            </div>

            <aside className="p2v2-side-col is-twin-col" aria-label="实况与实时数据">
              {/* 右上：「实况」小窗锚定槽（点击可折叠/展开相机画面） */}
              <button
                ref={liveSlotRef}
                type="button"
                className={`p2v2-live-slot ${pipVisible ? "is-open" : "is-collapsed"}`}
                aria-label={pipVisible ? "折叠实况小窗" : "展开实况小窗"}
                aria-pressed={pipVisible}
                onClick={() => setPipVisible((v) => !v)}
              >
                <span className="p2v2-live-badge">
                  {pipVisible ? <Camera size={12} /> : <CameraOff size={12} />}
                  <span>实况</span>
                </span>
                {!isAndroidHost && (
                  <span className="p2v2-live-hint">
                    {pipVisible ? (source.localMockEnabled ? "仿真流" : "相机槽") : "已折叠"}
                  </span>
                )}
                {isAndroidHost && !pipVisible && (
                  <span className="p2v2-live-hint">已折叠</span>
                )}
              </button>

              {/* 右下：「实时数据」竖条，与上方「目标指标」垂直对齐 */}
              <div className="p2v2-col-box is-realtime">
                <span className="p2v2-col-title">实时数据</span>
                <div className={`p2v2-stat tone-sky ${angleMet ? "is-met" : ""}`}>
                  <span>当前角</span>
                  <strong>
                    {snapshot.targetAngle === null ? "--" : `${snapshot.targetAngle}°`}
                  </strong>
                </div>
                <div className="p2v2-stat tone-cyan">
                  <span>协同</span>
                  <strong>
                    {snapshot.synergy === null
                      ? "--"
                      : (Math.round(snapshot.synergy * 100) / 100).toFixed(2)}
                  </strong>
                </div>
                <div className="p2v2-stat tone-green">
                  <span>流畅</span>
                  <strong>
                    {snapshot.smoothness === null ? "--" : `${snapshot.smoothness}%`}
                  </strong>
                </div>
              </div>
            </aside>
          </div>
        </section>
      </main>

      <BottomSheet
        open={summary === "assessment"}
        title="评估完成"
        tone="dark"
        onClose={() => setSummary(null)}
      >
        {baseline && (
          <>
            <p className="sheet-big">
              {baseline.weakestFinger >= 0
                ? `重点训练 · ${FINGER_NAMES_ZH[baseline.weakestFinger]}`
                : "五指状态良好"}
            </p>
            <ul className="finger-chips">
              {baseline.fingerRom.map((rom, finger) => (
                <li
                  key={finger}
                  className={`chip status-${baseline.fingerStatus[finger]}`}
                >
                  <span>{FINGER_NAMES_ZH[finger]}</span>
                  <strong>{Math.round(rom)}°</strong>
                </li>
              ))}
            </ul>
            <div className="sheet-actions">
              <button type="button" className="sheet-btn" onClick={onBack}>
                返回首页
              </button>
              <button
                type="button"
                className="sheet-btn is-primary"
                onClick={onStartTraining}
              >
                开始跟练
              </button>
            </div>
          </>
        )}
      </BottomSheet>

      <BottomSheet
        open={infoOpen}
        title="数据来源与指标口径"
        tone="dark"
        onClose={() => setInfoOpen(false)}
      >
        <InfoList
          rows={[
            { label: "数据来源", value: sourceText },
            { label: "采集解算", value: "30 Hz · worldLandmarks · One Euro 平滑" },
            { label: "未接入通道", value: "张力、IMU（未连接实体手套）" },
            { label: "当前角", value: "重点手指三关节平均屈曲角" },
            { label: "协同", value: "四指步调一致性 / 对指分离度" },
            { label: "流畅", value: "由关节角加速度估计" },
            {
              label: "运行信息",
              value: `${source.telemetry.fps.toFixed(1)} Hz · ${source.transportMode}`,
            },
          ]}
        />
        <p className="sheet-note">仅供居家康复参考，不构成医疗诊断。</p>
      </BottomSheet>
    </div>
  );
}
