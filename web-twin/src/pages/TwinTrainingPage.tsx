import { taskBudget, executable } from "../training/taskBudget";
import { captureLogin } from "../storage/authStore";
import { fetchLatestCloudPrescription } from "../adapters/backendClient";
import { discardPrescription, loadAdoptedPrescription, loadSessionRecords } from "../storage/localArchive";
import { useMemo } from "react";
import { useTrainingVoice } from "../adapters/useTrainingVoice";
import { hasDiscomfort, pauseReply } from "../training/triage";
import { TrainingPauseOverlay } from "../features/experience/training/TrainingPauseOverlay";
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
  warmTtsPhrase,
  type StreamingSpeaker,
} from "../adapters/voiceBridge";
import { buildPersonalizedIntroCue } from "../training/personalizedGreeting";
import { webLog } from "../adapters/webLog";
import { useFrameSourceApi } from "../app/FrameSourceContext";
import { BottomSheet, InfoList } from "../components/BottomSheet";
import {
  FlipCameraIcon,
  ScreenRotateIcon,
} from "../components/TwinTrainingWidgets";
import { evaluateFiveDim } from "../evaluator/fiveDimEvaluator";
import { getActiveUserId } from "../storage/authStore";
import { setPendingSettlement } from "../storage/localArchive";
import { GuideHandCanvas } from "../twin/GuideHandCanvas";
import {
  createNeutralAngles15,
  FINGER_NAMES_ZH,
} from "../twin/handKinematics";
import {
  GloveModel20CCanvas,
  type GloveViewPreset,
} from "../twin/presentation/GloveModel20CCanvas";
import {
  computeGloveSequenceState,
  GLOVE_REPS_PER_FINGER,
  GLOVE_TOTAL_REPS,
  type GloveSequenceState,
} from "../twin/presentation/singleFingerMotion";
import { SingleFingerPreviewCanvas } from "../twin/presentation/SingleFingerPreviewCanvas";
import { TwinSceneCanvas } from "../twin/TwinSceneCanvas";
import {
  buildBaseline,
  deriveSingleFingerThresholds,
  handLabelZh,
  loadBaseline,
  loadFingerCalibration,
  saveBaseline,
  saveFingerCalibration,
  type HandBaseline,
} from "../training/baselineStore";
import {
  resolveExtensionConfig,
} from "../training/extensionTracker";
import { FOUR_FINGERS, isFrameTrackable, type FourFinger } from "../training/fingerMetrics";
import { DEFAULT_PINCH_CONFIG } from "../training/pinchTracker";
import {
  DEFAULT_SINGLE_FINGER_CONFIG,
  type SingleFingerConfig,
} from "../training/singleFingerTracker";
import {
  acquireSharedSingleFingerSession,
  clearSharedSingleFingerSession,
} from "../training/sharedSingleFingerSession";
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
  /** 单指主动屈伸模式目标指（1=食指..4=小指）。 */
  initialFinger?: FourFinger;
  expectedHand: TrainingHand;
  /** v1.0 手套预览模式：复用双栏布局与语音，以 2.0C 手套模型替换视觉手部识别，无相机与动作按钮。 */
  glovePreview?: boolean;
  onSwitchExpectedHand: (hand: TrainingHand) => void;
  onSwitchTargetFinger?: (finger: FourFinger) => void;
  onBack: () => void;
  /** 评估完成后直接开始跟练（切换到训练入口）。 */
  onStartTraining: () => void;
  /** 训练完成结算跳转 P04 五维报告。 */
  onCompleteToReport: () => void;
}

export function TwinTrainingPage({
  entry,
  initialMode,
  initialFinger = 1,
  expectedHand,
  glovePreview = false,
  onSwitchExpectedHand,
  onSwitchTargetFinger,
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
  const [gloveView, setGloveView] = useState<GloveViewPreset>("palm");
  const [gloveState, setGloveState] = useState<GloveSequenceState>(() =>
    computeGloveSequenceState(0)
  );
  const [pipVisible, setPipVisible] = useState(!glovePreview);
  const [infoOpen, setInfoOpen] = useState(false);
  const [summary, setSummary] = useState<null | "training" | "assessment">(null);
  const [baseline, setBaseline] = useState<HandBaseline | null>(() => loadBaseline(expectedHand));
  const [now, setNow] = useState(() => Date.now());
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const [tip, setTip] = useState<{ text: string; at: number } | null>(null);

  // 横竖屏状态：默认随重力感应自动旋转，也可通过顶栏按钮手动切换
  const [orientationPref, setOrientationPref] = useState<OrientationModeWire>("auto");
  const [viewportLandscape, setViewportLandscape] = useState<boolean>(detectViewportLandscape);

  // 轻量级 AI / 用户对话气泡状态（默认开启麦克风实时陪伴；保留 AI 最新一句）
  const [companionEnabled, setCompanionEnabled] = useState(true);
  const [coachVoiceEnabled, setCoachVoiceEnabled] = useState(true);
  const [companionPhase, setCompanionPhase] = useState<CompanionPhase>(() =>
    isHandsFreeAvailable() ? "opening" : "unavailable"
  );
  const [paused, setPaused] = useState(false);
  const [emergencyPaused, setEmergencyPaused] = useState(false);
  const [userBubbleText, setUserBubbleText] = useState<string>("");
  const [aiReplyText, setAiReplyText] = useState<string>("");
  const [companionError, setCompanionError] = useState<string | null>(null);

  const handledRef = useRef(false);
  const recordedFramesRef = useRef<HandStateFrame[]>([]);
  const lastRecordTsRef = useRef(0);
  const startedAtRef = useRef(Date.now());
  const rootRef = useRef<HTMLDivElement | null>(null);
  const liveSlotRef = useRef<HTMLButtonElement | null>(null);
  const lastReportedRectRef = useRef<string>("");
  const gloveElapsedRef = useRef(0);
  const gloveFinishedToastRef = useRef(false);
  const prevGloveFingerRef = useRef<number>(1);
  const prevGloveStageRef = useRef<string>("");
  const prevGloveFinishedRef = useRef<boolean>(false);
  const prevRestMsRef = useRef<number>(0);
  const activeSpeechSourceRef = useRef<"none" | "coach" | "cloud_qa" | "pause">("none");
  const speechSeqRef = useRef(0);
  const introPlayingRef = useRef(false);
  const introDoneKeyRef = useRef<string | null>(null);
  const introFollowupTimerRef = useRef<number | null>(null);
  const lastCoachPlayAtRef = useRef<number>(0);
  const micBeforePauseRef = useRef<boolean>(true);
  const completionTimerRef = useRef<number | null>(null);
  const coachVoiceEnabledRef = useRef(coachVoiceEnabled);
  coachVoiceEnabledRef.current = coachVoiceEnabled;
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

  const isLandscape =
    orientationPref === "landscape" ||
    (orientationPref === "auto" && viewportLandscape);

  const focusFinger =
    baseline && baseline.weakestFinger >= 0 ? baseline.weakestFinger : null;
  const plan = useMemo(() => assessment || glovePreview || mode === "single_finger"
    ? null : loadAdoptedPrescription(expectedHand), [assessment, glovePreview, expectedHand, mode]);
  const invalidPlan = !!plan && (!executable(plan) || plan.handedness !== expectedHand);
  const budget = useMemo(() => taskBudget(invalidPlan ? null : plan), [plan, invalidPlan]);
  const assigned = !!plan && !invalidPlan && (mode === "extension" || budget.pinchSec > 0);
  const [withdrawn, setWithdrawn] = useState(false);
  const [checking, setChecking] = useState(assigned && ["reviewed", "cloud_agent"].includes(plan?.generatedBy ?? ""));
  const frozen = emergencyPaused || paused || invalidPlan || withdrawn || checking;
  emergencyPausedRef.current = frozen;
  const extCfg = useMemo(() => resolveExtensionConfig(assessment, invalidPlan ? null : plan), [assessment, invalidPlan, plan]);
  const holdMs = mode === "pinch" && !assigned ? DEFAULT_PINCH_CONFIG.holdMs : extCfg.holdMs;
  const limitMs = mode === "pinch" ? budget.pinchSec * 1000 : extCfg.maxDurationMs;
  const taskCue = !assigned ? "" : (mode === "extension"
    ? "屈曲至" + extCfg.flexTargetDeg + "度，张开至" + extCfg.openMaxDeg + "度以内，各保持" + holdMs/1000 +
      "秒，共" + extCfg.targetSets + "组，每组" + extCfg.repsPerSet + "次，组间休息" + (extCfg.restMs ?? 0)/1000 + "秒"
    : "每指对指三次，轻触保持" + holdMs/1000 + "秒后松开") + "，有效时长上限" + (limitMs ?? 0)/1000 + "秒。";
  const singleFingerCfg = useMemo<SingleFingerConfig>(() => {
    const cal = loadFingerCalibration(expectedHand, initialFinger);
    const thresholds = deriveSingleFingerThresholds(cal);
    return {
      targetFinger: initialFinger,
      expectedHand,
      ...DEFAULT_SINGLE_FINGER_CONFIG,
      ...thresholds,
    };
  }, [expectedHand, initialFinger]);
  const activeUserId = getActiveUserId();
  const sharedSingleSession = useMemo(() => {
    if (glovePreview || assessment || mode !== "single_finger") return null;
    return acquireSharedSingleFingerSession({
      userId: activeUserId,
      hand: expectedHand,
      config: singleFingerCfg,
      initialView: "guided",
    });
  }, [glovePreview, assessment, mode, activeUserId, expectedHand, singleFingerCfg]);

  // 若恢复会话时处于暂停或风险暂停态，立即继承锁定
  useEffect(() => {
    if (!sharedSingleSession) return;
    const s = sharedSingleSession.getSnapshot();
    if (s.safetyLocked) {
      setPaused(true);
      setEmergencyPaused(true);
    } else if (s.paused) {
      setPaused(true);
    }
  }, [sharedSingleSession]);

  const { snapshot, feedback, reset, recordingAllowed } = useTwinTraining(
    source,
    mode,
    focusFinger,
    baseline,
    {
      assessment,
      expectedHand,
      paused: frozen,
      config: extCfg,
      pinchHoldMs: holdMs, pinchLimitMs: assigned ? budget.pinchSec * 1000 : undefined,
      singleFingerConfig: singleFingerCfg,
      sharedSingleSession,
    }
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

  // v1.0 手套预览顺序动作时钟（食指 -> 中指 -> 无名指 -> 小指，每指 2 次；暂停即刻冻结）
  useEffect(() => {
    if (!glovePreview || frozen) return undefined;
    let rafId = 0;
    let lastFrameMs = performance.now();
    let lastUiMs = 0;
    const step = (nowMs: number) => {
      const dt = Math.min(0.1, Math.max(0, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;
      gloveElapsedRef.current += dt;
      if (nowMs - lastUiMs >= 100) {
        lastUiMs = nowMs;
        const next = computeGloveSequenceState(gloveElapsedRef.current);
        setGloveState(next);
        if (next.finished && !gloveFinishedToastRef.current) {
          gloveFinishedToastRef.current = true;
          setToast({ id: Date.now(), text: "v1.0手套预览完成，可点左上角返回或重置重看" });
        }
      }
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [glovePreview, frozen]);

  // 录制有效关键帧 + 滑动计算腕部晃动幅值（用于端侧抗代偿主动陪伴）
  useEffect(() => {
    if (glovePreview) return undefined;
    const unsub = source.subscribe((frame) => {
      if (emergencyPausedRef.current) return;
      if (!isFrameTrackable(frame) || !recordingAllowed(frame.ts)) return;
      if (
        frame.source !== "mock_glove" &&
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
  }, [source, expectedHand, glovePreview, recordingAllowed]);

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

  const clearIntroFollowup = useCallback(() => {
    if (introFollowupTimerRef.current !== null) {
      window.clearTimeout(introFollowupTimerRef.current);
      introFollowupTimerRef.current = null;
    }
  }, []);

  const clearPlaybackTimers = useCallback(() => {
    clearIntroFollowup();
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
  }, [clearIntroFollowup]);

  /** 半双工放开 VAD（带 450ms / 150ms 尾音回声保护），恢复免提或全双工上行。 */
  const releaseEchoGate = useCallback(() => {
    if (echoTimerRef.current !== null) {
      window.clearTimeout(echoTimerRef.current);
    }
    const tailMs = duplexRef.current ? 150 : ECHO_TAIL_GUARD_MS;
    echoTimerRef.current = window.setTimeout(() => {
      echoTimerRef.current = null;
      activeSpeechSourceRef.current = "none";
      if (companionEnabledRef.current) {
        if (duplexRef.current) {
          setRealtimeMutedRef.current(false);
        } else {
          setHandsFreeMuted(false);
        }
        setCompanionPhase(emergencyPausedRef.current ? "emergency" : "listening");
      } else {
        setCompanionPhase(emergencyPausedRef.current ? "emergency" : "paused");
      }
    }, tailMs);
  }, []);

  /** 以预制百炼暖声 MP3（优先 0ms）或云端 TTS 播报短句，期间自动锁住 VAD 防回声。 */
  const pauseAt = useRef<number | null>(null);
  const voiceGeneration = useRef(0);
  const setRealtimeMutedRef = useRef<(muted: boolean) => void>(() => {});
  const flushRealtimeRef = useRef<() => void>(() => {});
  const pauseSession = useCallback((risk: boolean) => {
    voiceGeneration.current++;
    const seq = ++speechSeqRef.current;
    introPlayingRef.current = false;
    emergencyPausedRef.current = true;
    pauseAt.current ??= Date.now();
    micBeforePauseRef.current = !risk && companionEnabledRef.current;
    setPaused(true);
    if (risk) setEmergencyPaused(true);
    sharedSingleSession?.pause(risk);
    setCompanionEnabled(false);
    clearPlaybackTimers();
    streamSpeakerRef.current?.cancel();
    stopSpeaking();
    flushRealtimeRef.current();
    setRealtimeMutedRef.current(false);
    const text = risk ? pauseReply : "已暂停，点继续后可以继续训练。";
    setAiReplyText(text);
    setCompanionError(null);
    activeSpeechSourceRef.current = "pause";
    playCoachClip(risk ? "emergency_stop" : "cmd_pause", text, () => {
      if (seq === speechSeqRef.current && activeSpeechSourceRef.current === "pause") {
        activeSpeechSourceRef.current = "none";
      }
    });
  }, [clearPlaybackTimers, sharedSingleSession]);
  useEffect(() => {
    if (!frozen && pauseAt.current !== null) {
      startedAtRef.current += Date.now() - pauseAt.current;
      pauseAt.current = null;
      setAiReplyText("");
    }
  }, [frozen]);
  useEffect(() => {
    if (!plan || !assigned) { setChecking(false); return; }
    const current = captureLogin();
    let live = true;
    let busy = false;
    const stop = () => {
      if (!live) return;
      live = false;
      setWithdrawn(true);
      setChecking(false);
      pauseSession(true);
    };
    const changed = () => {
      if (!current() || loadAdoptedPrescription(expectedHand)?.prescriptionId !== plan.prescriptionId) stop();
    };
    const verify = async () => {
      if (!live || busy || !current()) return;
      const version = plan.version ?? loadAdoptedPrescription(expectedHand)?.version;
      if (!version) return;
      busy = true;
      const active = await fetchLatestCloudPrescription(expectedHand);
      busy = false;
      if (!live || !current()) return;
      if (active === undefined) {
        if (["reviewed", "cloud_agent"].includes(plan.generatedBy)) {
          setChecking(true);
          pauseSession(false);
        }
        return;
      }
      if (active?.prescriptionId !== plan.prescriptionId || active.version !== version ||
          active.targetFlexionDeg !== plan.targetFlexionDeg || active.holdMs !== plan.holdMs ||
          active.durationSec !== plan.durationSec || active.planSummary.cycles !== plan.planSummary.cycles ||
          (active.restSec ?? 15) !== (plan.restSec ?? 15) || (active.repsPerSet ?? 3) !== (plan.repsPerSet ?? 3) ||
          !!active.extensionOnly !== !!plan.extensionOnly || active.planSummary.durationMin !== plan.planSummary.durationMin) {
        stop();
        discardPrescription(expectedHand, plan.prescriptionId);
      } else setChecking(false);
    };
    void verify();
    const timer = window.setInterval(verify, 5000);
    window.addEventListener("handrehab-plan-change", changed);
    window.addEventListener("online", verify);
    window.addEventListener("storage", changed);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("handrehab-plan-change", changed);
      window.removeEventListener("online", verify);
      window.removeEventListener("storage", changed);
    };
  }, [assigned, plan, expectedHand, pauseSession]);

  const { setHealth: setVoiceHealth, cascade, duplex, selector: voiceSelector, panel, setRealtimeMuted, flushRealtime } = useTrainingVoice({
    enabled: companionEnabled && !frozen,
    context: glovePreview
      ? {
          hand: expectedHand,
          mode: "glove",
          stage: gloveState.stageLabel,
          angle: gloveState.refMcpDeg,
          completed: gloveState.totalRepsCompleted,
          target: GLOVE_TOTAL_REPS,
        }
      : { hand: expectedHand, mode,
          stage: snapshot.phase,
          angle: snapshot.targetAngle ?? undefined,
          ...(assigned ? { version:plan?.version, holdMs, limitSec:(limitMs ?? 0)/1000, resting:!!snapshot.restMs,
            ...(mode === "extension" ? {flexDeg:extCfg.flexTargetDeg, openDeg:extCfg.openMaxDeg, restSec:(extCfg.restMs ?? 0)/1000} : {}) } : {}),
          finger: mode === "single_finger" ? snapshot.singleFingerTarget : undefined, completed: mode === "pinch" ? snapshot.pinchTotal : snapshot.totalReps, target: mode === "pinch" ? DEFAULT_PINCH_CONFIG.repsPerFinger * 4 : snapshot.repsPerSet * snapshot.targetSets },
    disable: () => setCompanionEnabled(false),
    phase: setCompanionPhase, error: setCompanionError, pause: pauseSession,
    reply: setAiReplyText, user: setUserBubbleText,
    onRealtimeStart: () => {
      speechSeqRef.current++;
      introPlayingRef.current = false;
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      stopSpeaking();
      activeSpeechSourceRef.current = "none";
      setRealtimeMutedRef.current(false);
    },
  });
  const duplexRef = useRef(false);
  duplexRef.current = duplex;
  setRealtimeMutedRef.current = setRealtimeMuted;
  flushRealtimeRef.current = flushRealtime;

  const speakShortWithEchoGate = useCallback(
    (
      text: string,
      options?: {
        clipId?: string;
        nextPhaseAfter?: CompanionPhase;
        source?: "coach" | "cloud_qa" | "pause";
        onIntroDone?: () => void;
      }
    ) => {
      const seq = ++speechSeqRef.current;
      clearPlaybackTimers();
      clearUserBubbleLater(true);
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      activeSpeechSourceRef.current = options?.source ?? "coach";
      if (companionEnabledRef.current) {
        if (duplexRef.current) {
          setRealtimeMutedRef.current(true);
        } else {
          setHandsFreeMuted(true);
        }
      }
      setCompanionPhase(
        options?.nextPhaseAfter === "emergency" ? "emergency" : "speaking_ai"
      );

      const onFinished = () => {
        if (seq !== speechSeqRef.current) return;
        options?.onIntroDone?.();
        if (options?.nextPhaseAfter === "paused") {
          activeSpeechSourceRef.current = "none";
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

  /** 展示并播报一条端侧主动陪伴提示（默认开启，无论未开麦/级联/全双工均生效；用户或云端AI开口时立刻让位）。 */
  const deliverProactiveCue = useCallback(
    (cue: ProactiveCoachCue) => {
      if (!coachVoiceEnabledRef.current || emergencyPausedRef.current) return;
      if (introPlayingRef.current) return;
      const phase = companionPhaseRef.current;
      if (
        phase === "speaking_user" ||
        phase === "transcribing" ||
        phase === "thinking"
      ) {
        return;
      }
      const curSrc = activeSpeechSourceRef.current;
      if (phase === "speaking_ai" && curSrc !== "coach") return;
      if (curSrc === "cloud_qa" || curSrc === "pause") return;
      const priority = cue.priority ?? "nudge";
      const nowMs = Date.now();
      if (curSrc === "coach") {
        // 阶段切换可打断正在播报的旧局部提示，保证跟手不延迟
        if (priority !== "phase" || nowMs - lastCoachPlayAtRef.current < 1200) return;
      }
      lastCoachPlayAtRef.current = nowMs;
      setAiReplyText(cue.text);
      speakShortWithEchoGate(cue.text, { clipId: cue.clipId, source: "coach" });
    },
    [speakShortWithEchoGate]
  );

  // 进入 P02：视觉模式开启相机推理；手套预览模式不开启相机；均允许横竖屏旋转并探测云端语音状态
  const { isAndroidHost, setLocalMockPattern, liveFrameRef } = source;
  useEffect(() => {
    webLog.info(
      `P02 mount entry=${entry} mode=${mode} glovePreview=${glovePreview} androidHost=${isAndroidHost}`
    );
    androidHostActions.setOrientationMode("auto");
    if (glovePreview) {
      androidHostActions.setCaptureActive(false);
      androidHostActions.setCameraPreviewVisible(false);
      androidHostActions.clearCameraPreviewRect();
    } else {
      androidHostActions.setCaptureActive(true);
      androidHostActions.setCameraPreviewVisible(true);
    }

    void checkBackendHealth().then((st) => {
      setVoiceHealth(st);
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
      if (completionTimerRef.current !== null) {
        window.clearTimeout(completionTimerRef.current);
        completionTimerRef.current = null;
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

  // 将「实况」占位槽的精确视口坐标同步给 Android 宿主（横竖屏切换自动跟随；暂停时自动隐藏防止穿破遮罩）
  useEffect(() => {
    lastReportedRectRef.current = "";
    if (glovePreview || !isAndroidHost || !pipVisible || frozen) {
      androidHostActions.setCameraPreviewVisible(false);
      androidHostActions.clearCameraPreviewRect();
      return undefined;
    }
    androidHostActions.setCameraPreviewVisible(true);

    // 横竖屏切换瞬间先清除上一方向坐标，等待新布局稳定后上报
    androidHostActions.clearCameraPreviewRect();

    const reportRect = () => {
      const el = liveSlotRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10) {
        const left = Math.round(rect.left * 2) / 2;
        const top = Math.round(rect.top * 2) / 2;
        const width = Math.round(rect.width * 2) / 2;
        const height = Math.round(rect.height * 2) / 2;
        const key = `${left},${top},${width},${height}`;
        if (lastReportedRectRef.current === key) return;
        lastReportedRectRef.current = key;
        androidHostActions.setCameraPreviewRect(left, top, width, height);
      }
    };

    const rafId = window.requestAnimationFrame(reportRect);
    const t1 = window.setTimeout(reportRect, 120);
    const t2 = window.setTimeout(reportRect, 320);
    const slotEl = liveSlotRef.current;
    const rootEl = rootRef.current;
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => reportRect())
        : null;
    if (ro && slotEl) ro.observe(slotEl);
    if (ro && rootEl) ro.observe(rootEl);

    const vv = window.visualViewport;
    window.addEventListener("resize", reportRect);
    window.addEventListener("orientationchange", reportRect);
    vv?.addEventListener("resize", reportRect);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      ro?.disconnect();
      window.removeEventListener("resize", reportRect);
      window.removeEventListener("orientationchange", reportRect);
      vv?.removeEventListener("resize", reportRect);
    };
  }, [isAndroidHost, pipVisible, isLandscape, glovePreview, frozen]);

  // 入场开场主动引导：结合上一次真实训练/基线的五指状态个性化开场，预热百炼暖声 TTS 并保护播报不被抢断
  useEffect(() => {
    if (glovePreview) {
      const timer = window.setTimeout(() => {
        deliverProactiveCue({
          clipId: "glove_intro",
          badge: "手套预览",
          text: "欢迎体验康复手套预览，先跟着模型看食指缓慢弯曲。",
          priority: "phase",
        });
      }, 800);
      return () => window.clearTimeout(timer);
    }
    coachEngineRef.current.resetForContext();
    const introKey = `${expectedHand}:${assessment ? "assess" : mode}:${initialFinger}`;
    if (introDoneKeyRef.current === introKey) return undefined;
    introDoneKeyRef.current = introKey;

    const greeting = assessment
      ? null
      : buildPersonalizedIntroCue({
          hand: expectedHand,
          mode,
          singleFingerTarget: initialFinger,
          baseline,
          records: loadSessionRecords(),
        });
    if (greeting?.isPersonalized) {
      warmTtsPhrase(greeting.text);
    }

    const timer = window.setTimeout(() => {
      if (emergencyPausedRef.current || !coachVoiceEnabledRef.current) return;
      const phase = companionPhaseRef.current;
      if (phase === "speaking_user" || phase === "transcribing" || phase === "thinking") return;
      if (greeting?.isPersonalized && cloudOnlineRef.current) {
        introPlayingRef.current = true;
        lastCoachPlayAtRef.current = Date.now();
        setAiReplyText(greeting.text);
        speakShortWithEchoGate(greeting.text, {
          source: "coach",
          onIntroDone: () => {
            introPlayingRef.current = false;
            clearIntroFollowup();
            introFollowupTimerRef.current = window.setTimeout(() => {
              introFollowupTimerRef.current = null;
              if (emergencyPausedRef.current || !coachVoiceEnabledRef.current) return;
              const ph = companionPhaseRef.current;
              if (ph === "speaking_user" || ph === "transcribing" || ph === "thinking" || ph === "speaking_ai") return;
              const ctx = liveCtxRef.current;
              if (ctx.mode === "extension" && ctx.snapshot.isArmed && ctx.snapshot.phase === "open") {
                deliverProactiveCue({ clipId: "ext_ready_flex", badge: "动作引导", text: "手掌张开啦，请您缓慢握拳。", priority: "phase" });
              } else if (ctx.mode === "single_finger" && ctx.snapshot.isArmed && ctx.snapshot.phase === "open") {
                const f = ctx.snapshot.singleFingerTarget;
                const map: Record<number, string> = {
                  1: "手掌放好啦，请慢慢弯曲食指。",
                  2: "手掌放好啦，请慢慢弯曲中指。",
                  3: "手掌放好啦，请慢慢弯曲无名指。",
                  4: "手掌放好啦，请慢慢弯曲小指。",
                };
                deliverProactiveCue({ clipId: `sf_ready_${f}`, badge: "动作引导", text: map[f] ?? map[1], priority: "phase" });
              } else if (ctx.mode === "pinch" && ctx.snapshot.pinchTotal === 0) {
                deliverProactiveCue({ clipId: "intro_pinch", badge: "动作引导", text: "现在开始拇指对指，先用大拇指轻轻碰一下食指指尖。", priority: "phase" });
              }
            }, 320);
          },
        });
        return;
      }
      const cue = coachEngineRef.current.onEnter(assessment, mode, Date.now(), initialFinger);
      if (cue) {
        introPlayingRef.current = true;
        lastCoachPlayAtRef.current = Date.now();
        setAiReplyText(cue.text);
        speakShortWithEchoGate(cue.text, {
          clipId: cue.clipId,
          source: "coach",
          onIntroDone: () => {
            introPlayingRef.current = false;
            clearIntroFollowup();
            introFollowupTimerRef.current = window.setTimeout(() => {
              introFollowupTimerRef.current = null;
              if (emergencyPausedRef.current || !coachVoiceEnabledRef.current) return;
              const ph = companionPhaseRef.current;
              if (ph === "speaking_user" || ph === "transcribing" || ph === "thinking" || ph === "speaking_ai") return;
              const ctx = liveCtxRef.current;
              if (ctx.mode === "extension" && ctx.snapshot.isArmed && ctx.snapshot.phase === "open") {
                deliverProactiveCue({ clipId: "ext_ready_flex", badge: "动作引导", text: "手掌张开啦，请您缓慢握拳。", priority: "phase" });
              } else if (ctx.mode === "single_finger" && ctx.snapshot.isArmed && ctx.snapshot.phase === "open") {
                const f = ctx.snapshot.singleFingerTarget;
                const map: Record<number, string> = {
                  1: "手掌放好啦，请慢慢弯曲食指。",
                  2: "手掌放好啦，请慢慢弯曲中指。",
                  3: "手掌放好啦，请慢慢弯曲无名指。",
                  4: "手掌放好啦，请慢慢弯曲小指。",
                };
                deliverProactiveCue({ clipId: `sf_ready_${f}`, badge: "动作引导", text: map[f] ?? map[1], priority: "phase" });
              }
            }, 320);
          },
        });
      }
    }, 850);
    return () => {
      window.clearTimeout(timer);
      clearIntroFollowup();
      introPlayingRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assessment, mode, glovePreview, initialFinger, expectedHand]);

  // v1.0 手套预览动作阶段同步语音引导
  useEffect(() => {
    if (!glovePreview || frozen) return;
    if (gloveState.finished && !prevGloveFinishedRef.current) {
      prevGloveFinishedRef.current = true;
      deliverProactiveCue({
        clipId: "glove_done",
        badge: "预览完成",
        text: "四指单指伸展预览全部完成，做得真棒！",
        priority: "phase",
      });
      return;
    }
    if (gloveState.activeFinger !== prevGloveFingerRef.current) {
      prevGloveFingerRef.current = gloveState.activeFinger;
      const nextClipMap: Record<number, { clipId: string; text: string }> = {
        2: { clipId: "glove_next_2", text: "食指完成两次啦，接下来切换到中指。" },
        3: { clipId: "glove_next_3", text: "中指完成两次啦，接下来切换到无名指。" },
        4: { clipId: "glove_next_4", text: "无名指完成两次啦，最后切换到小指。" },
      };
      const nextCue = nextClipMap[gloveState.activeFinger];
      if (nextCue) {
        deliverProactiveCue({ ...nextCue, badge: "换指引导", priority: "phase" });
      }
      prevGloveStageRef.current = gloveState.stageLabel;
      return;
    }
    if (
      gloveState.stageLabel === "弯曲保持" &&
      prevGloveStageRef.current !== "弯曲保持" &&
      gloveState.repInFinger === 0
    ) {
      deliverProactiveCue({
        clipId: "glove_hold_flex",
        badge: "保持感受",
        text: "弯曲到位，停顿感受一下，准备慢慢伸直。",
        priority: "phase",
      });
    }
    prevGloveStageRef.current = gloveState.stageLabel;
  }, [glovePreview, frozen, gloveState, deliverProactiveCue]);

  // 组间休息结束主动提醒继续
  useEffect(() => {
    if (glovePreview || frozen) {
      prevRestMsRef.current = snapshot.restMs;
      return;
    }
    if (prevRestMsRef.current > 0 && snapshot.restMs === 0 && !snapshot.done) {
      deliverProactiveCue({
        clipId: "ext_rest_done",
        badge: "休息结束",
        text: "休息好啦，先张开手掌继续下一组。",
        priority: "phase",
      });
    }
    prevRestMsRef.current = snapshot.restMs;
  }, [glovePreview, frozen, snapshot.restMs, snapshot.done, deliverProactiveCue]);

  const restartTraining = useCallback(() => {
    if (emergencyPausedRef.current) return;
    handledRef.current = false;
    recordedFramesRef.current = [];
    lastRecordTsRef.current = 0;
    startedAtRef.current = Date.now();
    gloveElapsedRef.current = 0;
    gloveFinishedToastRef.current = false;
    prevGloveFingerRef.current = 1;
    prevGloveStageRef.current = "";
    prevGloveFinishedRef.current = false;
    prevRestMsRef.current = 0;
    setGloveState(computeGloveSequenceState(0));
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
    const durationSec = Math.max(1, ((pauseAt.current ?? Date.now()) - startedAtRef.current) / 1000);
    const taskMode = ctx.assessment
      ? "baseline_rom"
      : ctx.mode === "pinch"
        ? "twin_pinch"
        : ctx.mode === "single_finger"
          ? "twin_single_finger"
          : "twin_extension";
    const completedReps =
      ctx.mode === "pinch" ? ctx.snapshot.pinchTotal : ctx.snapshot.totalReps;
    const targetReps =
      ctx.mode === "pinch"
        ? DEFAULT_PINCH_CONFIG.repsPerFinger * 4
        : ctx.snapshot.repsPerSet * ctx.snapshot.targetSets;

    const sharedFrames =
      ctx.mode === "single_finger" && sharedSingleSession && sharedSingleSession.frames.length > 0
        ? [...sharedSingleSession.frames]
        : recordedFramesRef.current;
    const effectiveDurationSec =
      ctx.mode === "single_finger" && sharedSingleSession && sharedSingleSession.getSnapshot().activeMs > 0
        ? Math.max(1, sharedSingleSession.getSnapshot().activeMs / 1000)
        : assigned ? ctx.snapshot.activeMs / 1000 : durationSec;

    // 单指模式且全为真实视觉帧时，更新按手别、按指别个人校准
    if (
      ctx.mode === "single_finger" &&
      ctx.snapshot.singleFingerRom &&
      sharedFrames.length > 0 &&
      sharedFrames.every(
        (f) => f.source === "vision_rear" || f.source === "vision_front"
      )
    ) {
      const src = sharedFrames[0].source as "vision_rear" | "vision_front";
      saveFingerCalibration({
        hand: ctx.expectedHand,
        finger: ctx.snapshot.singleFingerTarget,
        minOpenDeg: ctx.snapshot.singleFingerRom.minOpenDeg,
        maxFlexDeg: ctx.snapshot.singleFingerRom.maxFlexDeg,
        capturedAt: Date.now(),
        source: src,
      });
    }

    const assessmentObj = evaluateFiveDim({
      sessionId: sharedSingleSession?.sessionId ?? `${taskMode}_${Date.now()}`,
      mode: taskMode,
      singleFinger: sharedSingleSession ? {
        targetFinger: sharedSingleSession.targetFinger, range: sharedSingleSession.getSnapshot().singleFingerRom,
        uncountedReasons: sharedSingleSession.getSnapshot().uncountedReasons, algorithm: "single-v1",
        flexTargetDeg: sharedSingleSession.config.flexTargetDeg, openMaxDeg: sharedSingleSession.config.openMaxDeg,
        holdMs: sharedSingleSession.config.holdMs,
      } : undefined,
      frames: sharedFrames,
      baseline: ctx.baseline,
      durationSec: effectiveDurationSec,
      taskMetrics: {
        completedReps,
        targetReps,
        pinchFocusFinger: ctx.mode === "pinch" ? ctx.snapshot.pinchTarget : undefined,
      },
    });
    if (assigned && plan && limitMs) {
      const ext = ctx.mode === "extension";
      const synced = loadAdoptedPrescription(ctx.expectedHand);
      assessmentObj.execution = {
        algorithm: "twin-v2", calibrationAt: ctx.baseline?.capturedAt ?? null,
        prescriptionId: plan.prescriptionId,
        version: plan.version ?? (synced?.prescriptionId === plan.prescriptionId ? synced.version ?? null : null),
        totalSec: budget.totalSec, activeMs: ctx.snapshot.activeMs, limitMs, holdMs,
        restMs: ext ? extCfg.restMs ?? 0 : 0, sets: ext ? extCfg.targetSets : 1,
        reps: ext ? extCfg.repsPerSet : DEFAULT_PINCH_CONFIG.repsPerFinger,
        ...(ext ? { flexDeg: extCfg.flexTargetDeg, openDeg: extCfg.openMaxDeg }
          : { pinchRatio: DEFAULT_PINCH_CONFIG.pinchMaxRatio, releaseRatio: DEFAULT_PINCH_CONFIG.releaseMinRatio }),
        interruptions: ctx.snapshot.interruptions,
        stop: withdrawn ? "revoked" : emergencyPaused ? "discomfort" : ctx.snapshot.timedOut ? "timeout" :
          ctx.snapshot.done ? "target" : "manual",
        next: ext && budget.pinchSec ? "pinch" : budget.gameSec ? "games" : null,
      };
    }
    setPendingSettlement({
      assessment: assessmentObj,
      handedness: ctx.expectedHand,
      completedReps,
      targetReps,
      frames: sharedFrames,
      createdAt: Date.now(),
      targetFinger:
        ctx.mode === "single_finger" ? ctx.snapshot.singleFingerTarget : null,
      uncountedReasons: ctx.snapshot.uncountedReasons,
      singleFingerRom:
        ctx.mode === "single_finger" ? ctx.snapshot.singleFingerRom : null,
    });
    if (ctx.mode === "single_finger") {
      sharedSingleSession?.end();
      clearSharedSingleFingerSession();
    }
    onCompleteToReport();
  }, [clearPlaybackTimers, onCompleteToReport, sharedSingleSession, assigned, plan, budget, limitMs, holdMs, extCfg, withdrawn, emergencyPaused]);

  const settleRef = useRef(goToSettlementReport);
  settleRef.current = goToSettlementReport;

  /** Level 1 本地快捷指令执行器（0ms 响应，直接播放预制百炼 MP3，不走大模型）。 */
  const executeLocalCommand = useCallback(
    (cmd: LocalVoiceCommand, reply: string, clipId: string) => {
      if (emergencyPausedRef.current) return;
      const ctx = liveCtxRef.current;
      setAiReplyText(reply);
      if (["reset", "switch_left", "switch_right", "mode_pinch", "mode_extension"].includes(cmd)
        && !window.confirm("将重新开始本轮，确认执行吗？")) {
        setAiReplyText("已取消，本轮保持不变");
        return;
      }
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
          if (handledRef.current) return;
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
      const generation = voiceGeneration.current;
      const ctx = liveCtxRef.current;
      setCompanionPhase("thinking");
      activeSpeechSourceRef.current = "cloud_qa";
      setHandsFreeMuted(true);

      const liveBadge = buildFingerBadge(
        ctx.snapshot.fingerStatus,
        ctx.snapshot.statusReady,
        ctx.baseline
      );
      const realtimeSummary = [
        taskCue && "方案版本" + (plan?.version ?? "待同步") + "，" + taskCue, ctx.snapshot.restMs ? "组间休息中，不提示动作" : null,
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
        if (generation !== voiceGeneration.current) return;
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
        if (generation !== voiceGeneration.current) return;
        setAiReplyText(clean);
        speakShortWithEchoGate(clean, { source: "cloud_qa" });
      } else {
        const offlineTip = `当前网络较慢，请先保持${ctx.handText}放稳前臂、匀速慢练，以微酸不痛为准。`;
        if (generation !== voiceGeneration.current) return;
        setAiReplyText(offlineTip);
        speakShortWithEchoGate(offlineTip, { source: "cloud_qa" });
      }
    },
    [clearPlaybackTimers, clearUserBubbleLater, releaseEchoGate, speakShortWithEchoGate, taskCue, plan]
  );

  /** 统一入口：ASR 产出完整一句话 → 三级本地路由层分流。 */
  const handleRecognizedSentence = useCallback(
    (text: string) => {
      setUserBubbleText(text);
      clearUserBubbleLater(false);
      setCompanionError(null);
      const decision = routeVoiceUtterance(text);
      webLog.info(`P02 voiceRoute level=${decision.level} kind=${decision.kind}`);

      if (decision.level === 0) {
        pauseSession(hasDiscomfort(text));
        return;
      }
      if (emergencyPausedRef.current || !companionEnabledRef.current) return;
      if (decision.level === 1) {
        executeLocalCommand(decision.command, decision.reply, decision.clipId);
        return;
      }

      void handleCloudQa(decision.cleanedText);
    },
    [clearUserBubbleLater, executeLocalCommand, handleCloudQa, pauseSession]
  );

  const sentenceHandlerRef = useRef(handleRecognizedSentence);
  sentenceHandlerRef.current = handleRecognizedSentence;

  // 常开免提 VAD 监听生命周期（严格仅在开关切换或页面卸载时启停）
  useEffect(() => {
    voiceGeneration.current++;
    if (!companionEnabled || frozen) {
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      stopSpeaking();
      stopHandsFreeListening();
      setCompanionPhase("paused");
      setUserBubbleText("");
      return;
    }

    if (!cascade) return;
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
      onLevel: () => undefined,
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
  }, [companionEnabled, clearPlaybackTimers, cascade, frozen]);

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

  // 训练计数轻提示 + 端侧全阶段跟手语音教练（就位/握到位/单次/完组/对指/换指/放松）
  useEffect(() => {
    if (!feedback || frozen) return;
    let text: string | null = null;
    switch (feedback.kind) {
      case "flexed":
        text = mode === "single_finger" ? "弯曲到位" : "握拳到位";
        break;
      case "rep":
        text = `达标 ${feedback.count}`;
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
        break;
    }
    if (text) setToast({ id: feedback.id, text });

    if (coachVoiceEnabledRef.current && feedback.kind !== "done" && feedback.kind !== "roundDone") {
      const ctx = liveCtxRef.current;
      const isSetEnd =
        feedback.kind === "rep" &&
        ctx.snapshot.repsPerSet > 0 &&
        feedback.count % ctx.snapshot.repsPerSet === 0;
      const cue = coachEngineRef.current.onFeedback(
        feedback,
        ctx.snapshot,
        ctx.baseline,
        ctx.assessment,
        Date.now(),
        {
          mode: ctx.mode,
          hasRest: Boolean(extCfg.restMs && ctx.mode === "extension" && ctx.snapshot.sets < ctx.snapshot.targetSets),
          isSetEnd,
          pinchRepsPerFinger: DEFAULT_PINCH_CONFIG.repsPerFinger,
        }
      );
      if (cue) deliverProactiveCue(cue);
    }
  }, [feedback, frozen, deliverProactiveCue, extCfg, mode]);

  // 统一训练收尾：先播报完赛/生成报告语音，再平滑跳转 P04 结算（避免跳转瞬间被切断）
  useEffect(() => {
    if (glovePreview || handledRef.current || frozen) return;
    if (snapshot.done || (assessment && snapshot.assessRom)) {
      handledRef.current = true;
      const nowMs = Date.now();
      if (assessment && mode === "extension" && recordedFramesRef.current.length > 0 && recordedFramesRef.current.every(f => f.source === "vision_rear" || f.source === "vision_front")) {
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
        if (previewEval.fingerRom.some(value => value > 0)) {
          saveBaseline(nextBase, expectedHand);
          setBaseline(nextBase);
        }
      }

      if (!coachVoiceEnabledRef.current) {
        settleRef.current();
        return;
      }
      let navigated = false;
      const finishNav = () => {
        if (navigated) return;
        navigated = true;
        if (completionTimerRef.current !== null) {
          window.clearTimeout(completionTimerRef.current);
          completionTimerRef.current = null;
        }
        settleRef.current();
      };
      const doneClip =
        mode === "pinch"
          ? "pinch_round_done"
          : mode === "single_finger"
            ? "sf_done"
            : "done_all_train";
      const doneText =
        mode === "pinch"
          ? "太棒了，四根手指都对指完成啦，马上查看报告！"
          : mode === "single_finger"
            ? "太棒了，单指屈伸训练全部完成啦！"
            : "太棒了，本次训练全部完成，马上为您生成报告。";
      setToast({ id: Date.now(), text: "训练完成，正在为您生成报告…" });
      setAiReplyText(doneText);
      stopHandsFreeListening();
      setRealtimeMutedRef.current(false);
      activeSpeechSourceRef.current = "coach";
      const seq = ++speechSeqRef.current;
      completionTimerRef.current = window.setTimeout(finishNav, 3200);
      const ok = playCoachClip(doneClip, doneText, () => {
        if (seq === speechSeqRef.current) finishNav();
      });
      if (!ok) finishNav();
    }
  }, [
    glovePreview,
    assessment,
    baseline,
    frozen,
    expectedHand,
    mode,
    snapshot.assessRom,
    snapshot.done,
    snapshot.totalReps,
    snapshot.repsPerSet,
    snapshot.targetSets,
  ]);

  // 周期刷新陈旧性 + 驱动端侧主动陪伴观察（使用稳定 liveFrameRef，绝不因 source 对象刷新重置计时）
  useEffect(() => {
    if (glovePreview) return undefined;
    const timer = window.setInterval(() => {
      const ts = Date.now();
      setNow(ts);
      if (!coachVoiceEnabledRef.current || emergencyPausedRef.current) return;
      const phase = companionPhaseRef.current;
      const busyNow =
        phase === "speaking_user" ||
        phase === "transcribing" ||
        phase === "thinking" ||
        phase === "speaking_ai" ||
        activeSpeechSourceRef.current !== "none";
      const ctx = liveCtxRef.current;
      const latestFrame = liveFrameRef.current;
      const isFresh = latestFrame !== null && latestFrame.ts > 0 && ts - latestFrame.ts < FRAME_STALE_MS;
      if (ctx.snapshot.restMs) return;
      const cue = coachEngineRef.current.onTick({
        flexDeg: ctx.mode === "single_finger" ? singleFingerCfg.flexTargetDeg : extCfg.flexTargetDeg,
        openDeg: ctx.mode === "single_finger" ? singleFingerCfg.openMaxDeg : extCfg.openMaxDeg,
        phase: ctx.snapshot.phase,
        isArmed: ctx.snapshot.isArmed,
        singleFingerReject: ctx.snapshot.singleFingerReject,
        pinchRatio: ctx.snapshot.pinchRatio,
        pinchMaxRatio: DEFAULT_PINCH_CONFIG.pinchMaxRatio,
        neighborCoupledReps: ctx.snapshot.neighborCoupledReps,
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
  }, [liveFrameRef, deliverProactiveCue, glovePreview, extCfg, singleFingerCfg]);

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
  const topStatusClass = glovePreview
    ? "is-tracking"
    : wrongHand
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
  const topStatusText = glovePreview
    ? "v1.0手套预览"
    : wrongHand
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


  const targetRepsTotal = snapshot.repsPerSet * snapshot.targetSets;
  const pinchTotalTarget = DEFAULT_PINCH_CONFIG.repsPerFinger * 4;

  // 当前指导文字（规范指导区底部大白话提示，具体度数留在右侧目标指标卡）
  const guideText = invalidPlan ? "方案需要更新，请返回重新选择" :
    withdrawn ? "方案已更新，本轮已停止计次" :
    checking ? "正在同步最新方案，请保持联网" : emergencyPaused
    ? "已安全暂停，请先把手自然放平休息"
    : paused
      ? "已暂停，点中间按钮即可继续"
      : snapshot.restMs ? "组间休息 " + Math.ceil(snapshot.restMs/1000) + " 秒 · 放松手腕休息一下"
      : glovePreview
        ? gloveState.cueText
        : mode === "single_finger"
          ? snapshot.singleFingerReject === "occluded" ||
            snapshot.singleFingerReject === "jitter" ||
            snapshot.singleFingerReject === "frame_gap"
            ? `请调整位置，让${FINGER_NAMES_ZH[snapshot.singleFingerTarget]}完整入框`
            : snapshot.phase === "flexed" || snapshot.phase === "extending"
              ? `慢慢把${FINGER_NAMES_ZH[snapshot.singleFingerTarget]}伸直`
              : snapshot.isArmed
                ? `请慢慢弯曲${FINGER_NAMES_ZH[snapshot.singleFingerTarget]}`
                : "先把手掌自然张开，准备开始"
          : mode === "pinch"
            ? `用大拇指轻轻碰一下${FINGER_NAMES_ZH[snapshot.pinchTarget]}指尖，再慢慢松开`
            : snapshot.phase === "flexed" || snapshot.phase === "extending"
              ? "很好！现在把手掌慢慢张开"
              : snapshot.isArmed
                ? "请缓慢握成拳头，保持一小会儿"
                : "先把手掌自然张开，准备开始";

  const angleMet =
    snapshot.targetAngle !== null &&
    (mode === "pinch"
      ? snapshot.pinchTouching
      : mode === "single_finger" ? snapshot.targetAngle >= singleFingerCfg.flexTargetDeg
      : snapshot.isArmed && snapshot.phase !== "extending" && snapshot.phase !== "flexed"
        ? snapshot.targetAngle >= extCfg.flexTargetDeg : snapshot.targetAngle <= extCfg.openMaxDeg);

  // AI 气泡始终保留最新一句；出错时简短提示，否则展示最新 AI 语音句子
  const aiBubbleDisplay = frozen ? (emergencyPaused ? pauseReply : "已暂停，点击继续重新就位") : companionError
    ? companionError
    : aiReplyText ||
      (companionEnabled
        ? "可以问进度，或说“暂停训练”"
        : "按画面跟练，点开麦可语音提问");

  const sourceText = glovePreview
    ? "v1.0手套预览"
    : isMock
      ? "仿真测试源（非真实传感器）"
      : `视觉 · ${facing === "front" ? "前置" : "后置"}摄像头`;

  const handleResumeTraining = useCallback(() => {
    if (sharedSingleSession && !sharedSingleSession.resume()) return;
    setPaused(false);
    if (micBeforePauseRef.current) {
      setCompanionEnabled(true);
    }
    if (coachVoiceEnabledRef.current) {
      const text = glovePreview
        ? "好，我们继续加油！"
        : "好，我们继续，先把手掌自然张开。";
      setAiReplyText(text);
      activeSpeechSourceRef.current = "coach";
      lastCoachPlayAtRef.current = Date.now();
      const seq = ++speechSeqRef.current;
      playCoachClip(glovePreview ? "cmd_resume_game" : "cmd_resume_open", text, () => {
        if (seq === speechSeqRef.current && activeSpeechSourceRef.current === "coach") {
          activeSpeechSourceRef.current = "none";
        }
      });
    }
  }, [sharedSingleSession, glovePreview]);

  const handleEndFromOverlay = useCallback(() => {
    if (invalidPlan || (emergencyPaused && (!assigned || !recordedFramesRef.current.length))) {
      if (sharedSingleSession) clearSharedSingleFingerSession();
      return onBack();
    }
    if (glovePreview || assessment) return onBack();
    if (handledRef.current) return;
    handledRef.current = true;
    goToSettlementReport();
  }, [invalidPlan, emergencyPaused, assigned, sharedSingleSession, glovePreview, assessment, onBack, goToSettlementReport]);

  const { controls, voiceBar } = panel({
    phase: companionPhase,
    paused,
    risk: emergencyPaused || invalidPlan || withdrawn,
    tracked: glovePreview ? true : tracked,
    wrongHand: glovePreview ? false : wrongHand,
    source: sourceText,
    caption: aiBubbleDisplay,
    userCaption: userBubbleText,
    controlsVariant: "topbar",
    singleRowVoice: true,
    hideConfirmPopover: true,
    coachAudioEnabled: coachVoiceEnabled,
    onToggleCoachAudio: () => {
      setCoachVoiceEnabled((prev) => {
        const next = !prev;
        if (!next && activeSpeechSourceRef.current === "coach") {
          clearPlaybackTimers();
          stopSpeaking();
          activeSpeechSourceRef.current = "none";
        }
        return next;
      });
    },
    onInterruptCoach: () => {
      speechSeqRef.current++;
      introPlayingRef.current = false;
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      stopSpeaking();
      flushRealtimeRef.current();
      activeSpeechSourceRef.current = "none";
      if (companionEnabledRef.current) {
        if (duplexRef.current) setRealtimeMutedRef.current(false);
        else setHandsFreeMuted(false);
        setCompanionPhase("listening");
      }
    },
    resume: handleResumeTraining,
    enable: () => {
      setCoachVoiceEnabled(true);
      setCompanionEnabled(true);
    },
    end: handleEndFromOverlay,
  });

  return (
    <div ref={rootRef} className={`p2 p2v2 ${isLandscape ? "is-landscape" : "is-portrait"}`}>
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
              {handText} ·{" "}
              {glovePreview
                ? "单指伸展"
                : mode === "single_finger"
                  ? `${FINGER_NAMES_ZH[snapshot.singleFingerTarget]}屈伸`
                  : mode === "pinch"
                    ? "拇指对指"
                    : "五指伸展"}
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
            className={`p2v2-iconbtn ${isLandscape ? "is-on" : ""}`}
            aria-label={isLandscape ? "切回竖屏" : "切为横屏"}
            onClick={toggleOrientation}
          >
            <ScreenRotateIcon landscape={isLandscape} />
          </button>

          {!glovePreview && (
            isAndroidHost ? (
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
                disabled={frozen} onClick={() => { restartTraining(); source.setLocalMockEnabled(!source.localMockEnabled); }}
              >
                <Eye size={16} />
              </button>
            )
          )}

          {controls}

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
          <div className="live-voice-bar">{voiceBar}</div>

          {/* 中部：左侧 3D 指导模型 + 右侧「目标指标」竖列 */}
          <div className="p2v2-pane-body">
            <div className="p2v2-model-stage is-guide">
              <span className="p2v2-stage-tag">{assigned && limitMs ? "V" + (plan?.version ?? "待同步") + " · 有效剩余 " + Math.ceil((limitMs-snapshot.activeMs)/1000) + "s" : "指导模型"}</span>
              <div className="p2v2-guide-aura" aria-hidden="true" />
              {glovePreview ? (
                <SingleFingerPreviewCanvas
                  hand={expectedHand}
                  target={gloveState.activeFinger}
                  action="cycle"
                  sequenceElapsedRef={gloveElapsedRef}
                />
              ) : mode === "single_finger" ? (
                <SingleFingerPreviewCanvas
                  hand={expectedHand}
                  target={snapshot.singleFingerTarget}
                  action="cycle"
                />
              ) : (
                <GuideHandCanvas
                  handedness={expectedHand}
                  mode={mode}
                  pinchTarget={snapshot.pinchTarget} holdMs={holdMs} flexDeg={extCfg.flexTargetDeg}
                  frozen={frozen} resting={snapshot.restMs > 0}
                />
              )}
            </div>

            <aside className="p2v2-side-col" aria-label="目标指标">
              <div className="p2v2-col-box is-target">
                <span className="p2v2-col-title">目标指标</span>
                {glovePreview ? (
                  <>
                    <div className="p2v2-stat">
                      <span>目标指</span>
                      <strong>{FINGER_NAMES_ZH[gloveState.activeFinger]}</strong>
                    </div>
                    <div className="p2v2-stat">
                      <span>本指</span>
                      <strong>
                        {gloveState.fingerRepCompleted}/{GLOVE_REPS_PER_FINGER}
                      </strong>
                    </div>
                    <div className="p2v2-stat">
                      <span>总计</span>
                      <strong>
                        {gloveState.totalRepsCompleted}/{GLOVE_TOTAL_REPS}
                      </strong>
                    </div>
                  </>
                ) : mode === "single_finger" ? (
                  <>
                    <div className="p2v2-stat">
                      <span>目标指</span>
                      <strong>{FINGER_NAMES_ZH[snapshot.singleFingerTarget]}</strong>
                    </div>
                    <div className="p2v2-stat">
                      <span>屈曲</span>
                      <strong>≥{singleFingerCfg.flexTargetDeg}°</strong>
                    </div>
                    <div className="p2v2-stat">
                      <span>进度</span>
                      <strong>
                        {snapshot.totalReps}/{targetRepsTotal}
                      </strong>
                    </div>
                  </>
                ) : mode === "extension" ? (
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
            <span>{assigned && mode === "extension" && plan && ["reviewed", "cloud_agent"].includes(plan.generatedBy) &&
              !invalidPlan && !checking && !withdrawn && snapshot.activeMs < 3000 && !snapshot.restMs
              ? plan.encouragement + " " + guideText : guideText}</span>
            <div className="p2v2-guide-bar" aria-hidden="true">
              <i
                style={{
                  width: `${Math.round(
                    (glovePreview ? gloveState.progress : snapshot.progress) * 100
                  )}%`,
                }}
              />
            </div>
          </div>
        </section>

        <div className="p2v2-divider" aria-hidden="true" />

        {/* 下半区 / 右半区：实时孪生区 / 手套模型区 */}
        <section
          className="p2v2-pane is-twin"
          aria-label={glovePreview ? "手套模型区" : "实时孪生区"}
        >
          <div className="p2v2-pane-body">
            <div className="p2v2-model-stage is-twin">
              <span className="p2v2-stage-tag is-twin">
                {glovePreview ? "手套模型" : "孪生手"}
              </span>
              {glovePreview ? (
                <>
                  <div className="p2v2-glove-views" role="group" aria-label="视角切换">
                    {(
                      [
                        { id: "palm", label: "掌心" },
                        { id: "back", label: "手背" },
                        { id: "iso", label: "斜视" },
                      ] as const
                    ).map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        className={`p2v2-glove-view-pill ${gloveView === v.id ? "is-active" : ""}`}
                        aria-pressed={gloveView === v.id}
                        onClick={() => setGloveView(v.id)}
                      >
                        {v.label}
                      </button>
                    ))}
                  </div>
                  <GloveModel20CCanvas
                    hand={expectedHand}
                    target={gloveState.activeFinger}
                    action="cycle"
                    actionStartMs={0}
                    viewPreset={gloveView}
                    sequenceElapsedRef={gloveElapsedRef}
                  />
                </>
              ) : (
                <>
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
                      mode === "pinch" && !assessment
                        ? snapshot.pinchTarget
                        : mode === "single_finger"
                          ? snapshot.singleFingerTarget
                          : null
                    }
                    immersive
                  />
                  {(wrongHand ||
                    tipVisible ||
                    (mode === "single_finger" &&
                      (snapshot.singleFingerReject === "occluded" ||
                        snapshot.singleFingerReject === "jitter" ||
                        snapshot.singleFingerReject === "frame_gap"))) && (
                    <div className="p2v2-inline-alert" role="alert">
                      <span>
                        {wrongHand
                          ? `检测到${otherHandText}，请换${handText}`
                          : mode === "single_finger" &&
                              (snapshot.singleFingerReject === "occluded" ||
                                snapshot.singleFingerReject === "jitter" ||
                                snapshot.singleFingerReject === "frame_gap")
                            ? `请调整取景，让${FINGER_NAMES_ZH[snapshot.singleFingerTarget]}完整入框`
                            : tip?.text}
                      </span>
                      {wrongHand ? (
                        <button
                          type="button"
                          disabled={frozen}
                          onClick={() => {
                            if (window.confirm("切换手别并重置本轮？"))
                              onSwitchExpectedHand(otherHand);
                          }}
                        >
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
                </>
              )}
              {toast && <div className="p2-toast is-visible">{toast.text}</div>}
            </div>

            <aside
              className={`p2v2-side-col ${glovePreview ? "" : "is-twin-col"}`}
              aria-label={glovePreview ? "手套状态" : "实况与实时数据"}
            >
              {/* 视觉模式右上：「实况」小窗锚定槽（手套预览模式隐藏） */}
              {!glovePreview && (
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
              )}

              {/* 右下：「实时数据」竖条，与上方「目标指标」垂直对齐 */}
              <div className="p2v2-col-box is-realtime">
                <span className="p2v2-col-title">实时数据</span>
                {glovePreview ? (
                  <>
                    <div className="p2v2-stat tone-cyan">
                      <span>当前指</span>
                      <strong>{FINGER_NAMES_ZH[gloveState.activeFinger]}</strong>
                    </div>
                    <div className="p2v2-stat tone-sky">
                      <span>当前角</span>
                      <strong>{gloveState.refMcpDeg}°</strong>
                    </div>
                    <div className="p2v2-stat tone-green">
                      <span>阶段</span>
                      <strong className="is-phase-text">{gloveState.stageLabel}</strong>
                    </div>
                  </>
                ) : (
                  <>
                    <div className={`p2v2-stat tone-sky ${angleMet ? "is-met" : ""}`}>
                      <span>当前角</span>
                      <strong>
                        {snapshot.targetAngle === null ? "--" : `${snapshot.targetAngle}°`}
                      </strong>
                    </div>
                    <div className="p2v2-stat tone-cyan">
                      <span>{mode === "single_finger" ? "邻指随动" : "协同"}</span>
                      <strong>
                        {mode === "single_finger"
                          ? `${snapshot.neighborCoupledReps}次`
                          : snapshot.synergy === null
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
                  </>
                )}
              </div>
            </aside>
          </div>
        </section>
      </main>

      <TrainingPauseOverlay
        open={paused || emergencyPaused || invalidPlan || withdrawn}
        risk={emergencyPaused || invalidPlan || withdrawn}
        title={
          invalidPlan
            ? "方案需要重新选择"
            : withdrawn
              ? "方案已更新"
              : undefined
        }
        subtitle={
          invalidPlan
            ? "当前方案参数不完整，请返回重新选择训练。"
            : withdrawn
              ? "云端方案已被替换或撤回，已为您停止计次。"
              : undefined
        }
        onResume={handleResumeTraining}
        onEnd={handleEndFromOverlay}
      />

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
        {voiceSelector}
        {mode === "single_finger" && !glovePreview && onSwitchTargetFinger && (
          <div style={{ display: "flex", gap: 6, margin: "8px 0" }}>
            {FOUR_FINGERS.map((f) => (
              <button
                key={f}
                type="button"
                className={`sheet-btn ${snapshot.singleFingerTarget === f ? "is-primary" : ""}`}
                style={{ flex: 1, minHeight: 34, padding: "0 6px", fontSize: 12.5 }}
                disabled={frozen}
                onClick={() => {
                  if (f !== snapshot.singleFingerTarget) {
                    setInfoOpen(false);
                    onSwitchTargetFinger(f);
                  }
                }}
              >
                {FINGER_NAMES_ZH[f]}
              </button>
            ))}
          </div>
        )}
        <InfoList
          rows={
            glovePreview
              ? [
                  { label: "模式", value: "v1.0手套预览" },
                  {
                    label: "动作流程",
                    value: "单指伸展（食指→中指→无名指→小指，每指 2 次）",
                  },
                  {
                    label: "视角交互",
                    value: "拖动模型可旋转，右上角可切换掌心/手背/斜视",
                  },
                ]
              : [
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
                ]
          }
        />
        <p className="sheet-note">练习以舒适不痛为先，循序渐进效果更好。</p>
        <div className="sheet-footer-links">
          <button
            type="button"
            className="sheet-lab-link"
            disabled={frozen}
            onClick={() => {
              if (window.confirm("重置本轮计次并重新开始？")) {
                setInfoOpen(false);
                restartTraining();
              }
            }}
          >
            <RotateCcw size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
            重置本轮计次
          </button>
        </div>
      </BottomSheet>
    </div>
  );
}
