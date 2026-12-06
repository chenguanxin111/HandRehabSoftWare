/**
 * P02 数字孪生评估与训练页（Phase C Step 1：加大陪伴框 + 自适应快切 VAD + 三级本地语音路由）：
 * - 顶栏：单条动态状态胶囊（错手 > 弱指 > 右/左手追踪中）+ 原有 3 个工具钮；
 * - 左上方「AI 实时陪伴框」（156px 高，与右上角相机画中画并排）：
 *   1) 默认开启常开免提 VAD 监听，框内自带「暂停 / 开启」开关与实时 5 柱声纹；
 *   2) 识别结果经 `routeVoiceUtterance` 三级本地路由：
 *      - Level 0 紧急安全（手痛/抽筋/麻木/停下）→ 0ms 暂停训练 + 警示边框 + 百炼安抚语音；
 *      - Level 1 端侧快捷指令（重来/换手/切模式/示范手/切镜头/看报告）→ 0ms 执行 + 确认语音；
 *      - Level 2 开放式问答 → 携带实时五指运动学快照走云端 SSE 流式 + 声画同步百炼暖声播报；
 *   3) 播报全程硬件半双工门控（`setHandsFreeMuted(true)` + 450ms 尾音保护），杜绝 AI 录进自己声音。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  ChevronLeft,
  Eye,
  EyeOff,
  Info,
  Mic,
  MicOff,
  RotateCcw,
  ShieldAlert,
} from "lucide-react";

import { androidHostActions } from "../adapters/androidBridge";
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
  FlipCameraIcon,
  MetricCard,
} from "../components/TwinTrainingWidgets";
import { evaluateFiveDim } from "../evaluator/fiveDimEvaluator";
import { setPendingSettlement } from "../storage/localArchive";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import { TwinSceneCanvas } from "../twin/TwinSceneCanvas";
import { useGhostTargetAngles } from "../twin/useGhostTargetAngles";
import {
  buildBaseline,
  handLabelZh,
  loadBaseline,
  saveBaseline,
  type HandBaseline,
} from "../training/baselineStore";
import { isFrameTrackable } from "../training/fingerMetrics";
import { DEFAULT_PINCH_CONFIG } from "../training/pinchTracker";
import {
  buildFingerBadge,
  useTwinTraining,
} from "../training/useTwinTraining";
import { TWIN_MODE_LABELS, type TwinMode } from "../training/twinTypes";
import {
  RealtimeCoachEngine,
  type ProactiveCoachCue,
} from "../training/realtimeCoach";
import {
  routeVoiceUtterance,
  type LocalVoiceCommand,
} from "../training/voiceIntentRouter";
import type { HandStateFrame, TrainingHand } from "../types/protocol";

const FRAME_STALE_MS = 900;
const TIP_VISIBLE_MS = 8000;
const TOAST_VISIBLE_MS = 1200;
const MAX_RECORDED_FRAMES = 900;
const RECORD_INTERVAL_MS = 65;
/** 播报结束后额外屏蔽 VAD 的尾音回声保护窗口（毫秒）。 */
const ECHO_TAIL_GUARD_MS = 450;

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
  const [ghostVisible, setGhostVisible] = useState(false);
  const [pipVisible, setPipVisible] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const [summary, setSummary] = useState<null | "training" | "assessment">(null);
  const [baseline, setBaseline] = useState<HandBaseline | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const [tip, setTip] = useState<{ text: string; at: number } | null>(null);

  // 左上方「AI 实时陪伴框」状态
  const [companionEnabled, setCompanionEnabled] = useState(true);
  const [companionPhase, setCompanionPhase] = useState<CompanionPhase>(() =>
    isHandsFreeAvailable() ? "opening" : "unavailable"
  );
  const [emergencyPaused, setEmergencyPaused] = useState(false);
  const [lastUserSpeech, setLastUserSpeech] = useState<string>("");
  const [aiReplyText, setAiReplyText] = useState<string>("");
  const [routeBadge, setRouteBadge] = useState<string | null>(null);
  const [companionError, setCompanionError] = useState<string | null>(null);
  const [voiceLevel, setVoiceLevel] = useState(0);

  const handledRef = useRef(false);
  const recordedFramesRef = useRef<HandStateFrame[]>([]);
  const lastRecordTsRef = useRef(0);
  const startedAtRef = useRef(Date.now());
  const companionBodyRef = useRef<HTMLDivElement | null>(null);
  const streamSpeakerRef = useRef<StreamingSpeaker | null>(null);
  const echoTimerRef = useRef<number | null>(null);
  const revealTimerRef = useRef<number | null>(null);
  const releaseGuardRef = useRef<number | null>(null);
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
      // 15 帧滚动窗口计算腕部 XY 2D 标准差，零 React 重渲染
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
    [clearPlaybackTimers, releaseEchoGate]
  );

  /** 展示并播报一条端侧主动陪伴提示（仅在实时陪伴开启且未被打断时触发）。 */
  const deliverProactiveCue = useCallback(
    (cue: ProactiveCoachCue) => {
      if (!companionEnabledRef.current || emergencyPausedRef.current) return;
      setLastUserSpeech("");
      setRouteBadge(cue.badge);
      setAiReplyText(cue.text);
      speakShortWithEchoGate(cue.text, { clipId: cue.clipId });
    },
    [speakShortWithEchoGate]
  );

  // 进入 P02：开启相机推理 + 探测云端语音状态
  const { isAndroidHost, setLocalMockPattern } = source;
  useEffect(() => {
    webLog.info(`P02 mount entry=${entry} mode=${mode} androidHost=${isAndroidHost}`);
    androidHostActions.setCaptureActive(true);
    androidHostActions.setCameraPreviewVisible(true);

    void checkBackendHealth().then((st) => {
      cloudOnlineRef.current = st.reachable;
      const voiceReady = st.reachable && (st.voiceConfigured ?? true);
      setCloudTtsAvailable(voiceReady);
    });

    return () => {
      webLog.info("P02 unmount -> cleanup camera, hands-free mic & TTS");
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      stopSpeaking();
      stopHandsFreeListening();
      androidHostActions.setCaptureActive(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      setRouteBadge("端侧指令");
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
          setGhostVisible(true);
          break;
        case "ghost_off":
          setGhostVisible(false);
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

  /** Level 2 开放式提问：附带实时五指运动学快照走云端 SSE + 声画同步百炼暖声播报。 */
  const handleCloudQa = useCallback(
    async (question: string) => {
      const ctx = liveCtxRef.current;
      setRouteBadge("云端解答");
      setCompanionPhase("thinking");
      setAiReplyText("好的，我结合您当前动作看一下…");
      setHandsFreeMuted(true);

      // 0ms 播放预制百炼暖声等待语
      playCoachClip("wait_moment", "好的，您稍等。");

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
    [clearPlaybackTimers, releaseEchoGate, speakShortWithEchoGate]
  );

  /** 统一入口：ASR 产出完整一句话 → 三级本地路由层分流。 */
  const handleRecognizedSentence = useCallback(
    (text: string) => {
      setLastUserSpeech(text);
      setCompanionError(null);
      const decision = routeVoiceUtterance(text);
      webLog.info(`P02 voiceRoute level=${decision.level} kind=${decision.kind} text=${text}`);

      if (decision.level === 0) {
        setEmergencyPaused(true);
        setRouteBadge("紧急保护");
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
    [executeLocalCommand, handleCloudQa, speakShortWithEchoGate]
  );

  // 用 Ref 持有最新语句路由处理器，保证免提监听 useEffect 仅依赖 companionEnabled，绝不因 30Hz 帧刷新反复重启麦克风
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
        setCompanionPhase((cur) =>
          cur === "transcribing" ? "listening" : cur
        );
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
      setCompanionError("麦克风暂时忙碌，请点「开启」重试");
    }

    return () => {
      stopHandsFreeListening();
    };
  }, [companionEnabled, clearPlaybackTimers]);

  useEffect(() => {
    const el = companionBodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [aiReplyText, lastUserSpeech]);

  useEffect(() => {
    androidHostActions.setCameraPreviewVisible(pipVisible);
  }, [pipVisible]);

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

    // 任何主动提示（含捏错指提醒）都绝不打断正在播报的换指/开场/AI回复语音，避免语音打架
    const phase = companionPhaseRef.current;
    const allowFeedbackVoice =
      companionEnabledRef.current &&
      (phase === "listening" ||
        (feedback.kind === "fingerDone" && phase !== "speaking_user" && phase !== "transcribing" && phase !== "thinking"));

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

  // 统一训练收尾：完成 3 次五指伸展（同步自动更新五指基线）或完成每指 3 次拇指对指后，
  // 统一进入 P04 结算页，由用户决定“仅保存”或“保存并继续下一项”
  useEffect(() => {
    if (handledRef.current || emergencyPaused) return;
    if (snapshot.done || (assessment && snapshot.assessRom)) {
      handledRef.current = true;
      const nowMs = Date.now();
      // 五指伸展（步骤 1）完成时自动刷新该手别 5 指 ROM 基线，不再单独拆分评估流程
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

  const ghostAngles = useGhostTargetAngles(
    ghostVisible && !assessment,
    mode === "pinch" ? "pinch" : "fist",
    mode === "pinch" ? snapshot.pinchTarget : undefined
  );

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

  const actionTitle =
    mode === "pinch"
      ? `2/3 拇指对指 · ${FINGER_NAMES_ZH[snapshot.pinchTarget]}`
      : "1/3 五指伸展";
  const setsLabel =
    mode === "pinch"
      ? `${snapshot.pinchCounts[snapshot.pinchTarget]} / ${DEFAULT_PINCH_CONFIG.repsPerFinger} 次`
      : `${snapshot.totalReps} / ${snapshot.repsPerSet * snapshot.targetSets} 次`;

  const sourceText = isMock
    ? "仿真测试源（非真实传感器）"
    : `视觉 · ${facing === "front" ? "前置" : "后置"}摄像头`;

  const companionStatusLabel =
    companionPhase === "emergency"
      ? "安全暂停"
      : companionPhase === "speaking_user"
        ? "正在听您说…"
        : companionPhase === "transcribing"
          ? "识别中…"
          : companionPhase === "thinking"
            ? "思考中…"
            : companionPhase === "speaking_ai"
              ? "AI 回复中"
              : companionPhase === "listening"
                ? "聆听中"
                : companionPhase === "opening"
                  ? "开启中…"
                  : companionPhase === "unavailable"
                    ? "需真机麦克风"
                    : "已暂停";

  const reserveRightForPip = isAndroidHost && pipVisible;
  const barMultipliers = [0.55, 0.9, 1.0, 0.85, 0.5];

  return (
    <div className="p2">
      {/* 顶栏：左侧返回 + 标题/单态胶囊；右侧保持原有 3 按钮 */}
      <header className="p2-topbar">
        <button
          type="button"
          className="p2-iconbtn"
          aria-label="返回"
          onClick={onBack}
        >
          <ChevronLeft size={22} />
        </button>
        <div className="p2-title-group">
          <h1 className="p2-title">
            {handText} · {mode === "pinch" ? "拇指对指" : "五指伸展"}
          </h1>
          <span className={`p2-top-chip ${topStatusClass}`} role="status">
            <i className="p2-dot" />
            {topStatusText}
          </span>
        </div>
        <div className="p2-actions">
          {isAndroidHost ? (
            <>
              <button
                type="button"
                className="p2-iconbtn"
                aria-label="切换前后摄像头"
                onClick={() =>
                  androidHostActions.switchCamera(facing === "rear" ? "front" : "rear")
                }
              >
                <FlipCameraIcon facing={facing} />
              </button>
              <button
                type="button"
                className={`p2-iconbtn ${pipVisible ? "is-on" : ""}`}
                aria-label={pipVisible ? "折叠相机小窗" : "展开相机小窗"}
                aria-pressed={pipVisible}
                onClick={() => setPipVisible((value) => !value)}
              >
                {pipVisible ? <Camera size={19} /> : <CameraOff size={19} />}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={`p2-iconbtn ${source.localMockEnabled ? "is-on" : ""}`}
              aria-label="仿真预览"
              aria-pressed={source.localMockEnabled}
              onClick={() => source.setLocalMockEnabled(!source.localMockEnabled)}
            >
              <Eye size={19} />
            </button>
          )}
          <button
            type="button"
            className="p2-iconbtn"
            aria-label="数据来源说明"
            onClick={() => setInfoOpen(true)}
          >
            <Info size={19} />
          </button>
        </div>
      </header>

      {/* 左上方加大型 AI 实时陪伴框（默认开启，内置启停开关与三级语音路由反馈） */}
      <section
        className={`p2-companion is-${companionPhase} ${emergencyPaused ? "is-emergency" : ""} ${reserveRightForPip ? "with-pip" : ""}`}
        aria-label="实时 AI 陪伴区"
      >
        <div className="p2-companion-head">
          <div className="p2-companion-status">
            {emergencyPaused ? (
              <ShieldAlert size={14} className="p2-emg-icon" />
            ) : (
              <span className="p2-companion-dot" aria-hidden="true" />
            )}
            <span>{companionStatusLabel}</span>
            {routeBadge && !emergencyPaused && (
              <span className="p2-route-tag">{routeBadge}</span>
            )}
            {(companionPhase === "listening" || companionPhase === "speaking_user") && (
              <span className="p2-mini-wave" aria-hidden="true">
                {barMultipliers.map((m, idx) => {
                  const h =
                    companionPhase === "speaking_user"
                      ? 5 + Math.round(voiceLevel * 12 * m)
                      : 4 + Math.round(voiceLevel * 5 * m);
                  return <i key={idx} style={{ height: `${h}px` }} />;
                })}
              </span>
            )}
          </div>

          <button
            type="button"
            className={`p2-companion-toggle ${companionEnabled ? "is-on" : ""}`}
            onClick={() => setCompanionEnabled((v) => !v)}
          >
            {companionEnabled ? <Mic size={13} /> : <MicOff size={13} />}
            <span>{companionEnabled ? "暂停" : "开启"}</span>
          </button>
        </div>

        {lastUserSpeech && (
          <div className="p2-user-echo">您：{lastUserSpeech}</div>
        )}

        <div ref={companionBodyRef} className="p2-companion-body">
          {companionError && (
            <p className="p2-companion-err">{companionError}</p>
          )}

          {aiReplyText ? (
            <p className="p2-ai-reply">{aiReplyText}</p>
          ) : (
            <p className="p2-companion-placeholder">
              {companionEnabled
                ? "免提陪伴已开启，可直接说“手痛”“重来”“换左手”或问动作要点"
                : "实时陪伴已暂停，点右上角「开启」恢复免提互动"}
            </p>
          )}

          {emergencyPaused && (
            <div className="p2-emg-actions">
              <button
                type="button"
                className="p2-emg-btn is-resume"
                onClick={() => {
                  setEmergencyPaused(false);
                  setRouteBadge(null);
                  setCompanionPhase(companionEnabled ? "listening" : "paused");
                }}
              >
                恢复训练
              </button>
              <button
                type="button"
                className="p2-emg-btn"
                onClick={onBack}
              >
                返回首页
              </button>
            </div>
          )}
        </div>
      </section>

      {wrongHand && (
        <div className="p2-banner" role="alert">
          <span>检测到{otherHandText}，已暂停计次；请换{handText}</span>
          <button
            type="button"
            onClick={() => onSwitchExpectedHand(otherHand)}
          >
            改练{otherHandText}
          </button>
        </div>
      )}

      {tipVisible && (
        <div className="p2-banner" role="alert">
          <span>{tip.text}</span>
          {isAndroidHost && (
            <button type="button" onClick={() => androidHostActions.setCaptureActive(true)}>
              重试
            </button>
          )}
        </div>
      )}

      {/* 中部 3D 手部模型舞台 */}
      <div className="p2-stage">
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
          ghostVisible={ghostVisible && !assessment}
          ghostTargetAngles={ghostAngles}
          highlightFinger={mode === "pinch" && !assessment ? snapshot.pinchTarget : null}
          immersive
        />
        {toast && <div className="p2-toast is-visible">{toast.text}</div>}
      </div>

      <div className="p2-metrics">
        <MetricCard label="目标指角度" value={snapshot.targetAngle} unit="°" tone="sky" />
        <MetricCard
          label="协同指数"
          value={snapshot.synergy === null ? null : Math.round(snapshot.synergy * 100) / 100}
          tone="cyan"
        />
        <MetricCard
          label="动作流畅"
          value={snapshot.smoothness}
          unit="%"
          tone="green"
        />
      </div>

      {/* 极简底部控制卡：重置按钮紧凑放在边上 */}
      <section className="p2-dock is-compact" aria-label="训练控制">
        <div className="p2-dock-row">
          <div className="p2-dock-left">
            <span className="p2-action">{actionTitle}</span>
            <span className="p2-sets">{setsLabel}</span>
          </div>
          <div className="p2-dock-right">
            <button
              type="button"
              className="p2-mini-btn"
              onClick={restartTraining}
              aria-label="重新采集"
            >
              <RotateCcw size={14} />
              <span>重置</span>
            </button>
            {!assessment && (
              <button
                type="button"
                className="p2-mini-btn is-primary"
                onClick={() => {
                  handledRef.current = true;
                  goToSettlementReport();
                }}
              >
                完成
              </button>
            )}
          </div>
        </div>

        <div className="p2-progress" aria-hidden="true">
          <i style={{ width: `${Math.round(snapshot.progress * 100)}%` }} />
        </div>

        {!assessment && (
          <div className="p2-controls">
            <div className="p2-seg" role="tablist" aria-label="训练模式">
              {(["extension", "pinch"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={mode === value}
                  className={`p2-seg-item ${mode === value ? "is-active" : ""}`}
                  onClick={() => switchMode(value)}
                >
                  {TWIN_MODE_LABELS[value]}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={`p2-toggle ${ghostVisible ? "is-on" : ""}`}
              aria-label="幽灵手示范"
              aria-pressed={ghostVisible}
              onClick={() => setGhostVisible((value) => !value)}
            >
              {ghostVisible ? <Eye size={17} /> : <EyeOff size={17} />}
            </button>
          </div>
        )}
      </section>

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
                <li key={finger} className={`chip status-${baseline.fingerStatus[finger]}`}>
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
            { label: "目标指角度", value: "重点手指三关节平均屈曲角" },
            { label: "协同指数", value: "四指步调一致性 / 对指分离度" },
            { label: "动作流畅", value: "由关节角加速度估计" },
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
