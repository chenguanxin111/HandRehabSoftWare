import { useTrainingVoice } from "../adapters/useTrainingVoice";
import { hasDiscomfort, pauseReply } from "../training/triage";
import { TrainingPauseOverlay } from "../features/experience/training/TrainingPauseOverlay";
/**
 * P03 趣味游戏训练：《抓取苹果》（有机填充实时 21 点 2D 小手 + 顶部下移预留 AI 实时语音陪伴框）：
 * - 顶栏：单态动态状态胶囊 + 原有 3 钮（切镜头 / 画中画 / 说明）；
 * - 左上方（与右上角相机画中画并排）：「AI 实时陪伴框」，默认开启常开免提 VAD 监听与三级本地路由，
 *   播报期间硬件半双工防回声门控，入场/抓住/落篮/错手均使用预制百炼暖声 0ms 反馈；
 * - 中部果园舞台上沿下移，内部使用 60/120fps 高刷有机填充 2D 小手（100% 跟随实时 21 关节姿态）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  ChevronLeft,
  Eye,
  Info,
  Mic,
  MicOff,
  RotateCcw,
  ShieldAlert,
  Volume2,
  VolumeX,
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
import { FlipCameraIcon } from "../components/TwinTrainingWidgets";
import { evaluateFiveDim } from "../evaluator/fiveDimEvaluator";
import {
  loadAdoptedPrescription,
  setPendingSettlement,
} from "../storage/localArchive";
import { handLabelZh, loadBaseline } from "../training/baselineStore";
import { handFlexion, isFrameTrackable } from "../training/fingerMetrics";
import {
  routeVoiceUtterance,
  type LocalVoiceCommand,
} from "../training/voiceIntentRouter";
import type { HandStateFrame, TrainingHand } from "../types/protocol";
import {
  LiveHand2DCanvas,
  type LiveHand2DVisualState,
  type StagePos,
} from "./LiveHand2D";
import { OrchardAppleSvg, OrchardBasketSvg } from "./OrchardArtwork";
import {
  computeMagnetFeedback,
  spawnSafeApplePos,
} from "./orchardView/orchardHelpers";
import { RehabGameAudio } from "./tableTennis/gameAudio";

const DEFAULT_TARGET_APPLES = 8;
const HOLD_TARGET_MS = 350;
const OPEN_RELEASE_DEG = 28;
const FRAME_STALE_MS = 900;
const MAX_RECORDED_FRAMES = 900;
const RECORD_INTERVAL_MS = 65;
const HUD_REFRESH_MS = 90;
const ALIGN_RADIUS_PCT = 21;
const WRONG_HAND_DEBOUNCE_FRAMES = 4;
const ECHO_TAIL_GUARD_MS = 450;

type AppleStage = "hanging" | "held" | "falling";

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

function spawnNextApplePos(
  prev: StagePos | null,
  hasPip = true,
  isLandscape = false
): StagePos {
  return spawnSafeApplePos(prev, { hasPip, isLandscape });
}

function mapWristToStagePos(wx: number, wy: number): StagePos {
  const cx = Math.max(-0.85, Math.min(0.85, wx));
  const cy = Math.max(-0.85, Math.min(0.85, wy));
  return {
    xPct: 50 + cx * 36,
    yPct: 52 - cy * 30,
  };
}

export function OrchardHarvestGame({
  expectedHand,
  onSwitchExpectedHand,
  onBack,
  onCompleteToReport,
}: {
  expectedHand: TrainingHand;
  onSwitchExpectedHand: (hand: TrainingHand) => void;
  onBack: () => void;
  onCompleteToReport: () => void;
}) {
  const source = useFrameSourceApi();
  const handText = handLabelZh(expectedHand);
  const otherHand: TrainingHand = expectedHand === "left" ? "right" : "left";
  const otherHandText = handLabelZh(otherHand);
  const prescription = useMemo(
    () => loadAdoptedPrescription(expectedHand),
    [expectedHand]
  );
  const baseline = useMemo(() => loadBaseline(expectedHand), [expectedHand]);

  const targetFlexDeg = useMemo(() => {
    const raw = prescription?.targetFlexionDeg ?? 55;
    return Math.round(Math.max(45, Math.min(65, raw)));
  }, [prescription]);

  const targetApples = useMemo(() => {
    const cycles = prescription?.planSummary.cycles;
    if (!cycles) return DEFAULT_TARGET_APPLES;
    return Math.max(6, Math.min(12, cycles * 4));
  }, [prescription]);

  const [paused, setPaused] = useState(false);
  const [emergencyPaused, setEmergencyPaused] = useState(false);
  const frozen = paused || emergencyPaused;
  const [pipVisible, setPipVisible] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
  const [magnetStrength, setMagnetStrength] = useState(0);
  const gameAudioRef = useRef<RehabGameAudio>(new RehabGameAudio());

  const [harvested, setHarvested] = useState(0);
  const [stage, setStage] = useState<AppleStage>("hanging");
  const [applePos, setApplePos] = useState<StagePos>(() =>
    spawnNextApplePos(
      null,
      true,
      typeof window !== "undefined" && window.innerWidth > window.innerHeight
    )
  );
  const [aligned, setAligned] = useState(false);
  const [holdProgress, setHoldProgress] = useState(0);
  const [flexDeg, setFlexDeg] = useState<number | null>(null);
  const [tracked, setTracked] = useState(false);
  const [wrongHand, setWrongHand] = useState(false);
  const [plusOneKey, setPlusOneKey] = useState(0);

  // 左上方 AI 实时陪伴状态（默认开启麦克风与跟手预制语音）
  const [companionEnabled, setCompanionEnabled] = useState(true);
  const [coachVoiceEnabled, setCoachVoiceEnabled] = useState(true);
  const [companionPhase, setCompanionPhase] = useState<CompanionPhase>(() =>
    isHandsFreeAvailable() ? "opening" : "unavailable"
  );
  const [lastUserSpeech, setLastUserSpeech] = useState("");
  const [aiReplyText, setAiReplyText] = useState("");
  const [routeBadge, setRouteBadge] = useState<string | null>(null);
  const [companionError, setCompanionError] = useState<string | null>(null);
  const [voiceLevel, setVoiceLevel] = useState(0);

  const targetPosRef = useRef<StagePos>({ xPct: 50, yPct: 56 });
  const visualStateRef = useRef<LiveHand2DVisualState>({
    tracked: false,
    grasping: false,
    wrongHand: false,
    holdProgress: 0,
    stage: "hanging",
  });
  const appleElRef = useRef<HTMLDivElement | null>(null);
  const companionBodyRef = useRef<HTMLDivElement | null>(null);
  const streamSpeakerRef = useRef<StreamingSpeaker | null>(null);
  const echoTimerRef = useRef<number | null>(null);
  const revealTimerRef = useRef<number | null>(null);
  const releaseGuardRef = useRef<number | null>(null);
  const cloudOnlineRef = useRef(false);
  const activeSpeechSourceRef = useRef<"none" | "coach" | "cloud_qa" | "pause">("none");
  const speechSeqRef = useRef(0);
  const lastCoachPlayAtRef = useRef(0);
  const lastWrongVoiceMsRef = useRef(0);
  const unalignedSinceRef = useRef<number | null>(null);
  const almostGrabSinceRef = useRef<number | null>(null);
  const alignNudgeFiredRef = useRef(false);
  const almostNudgeFiredRef = useRef(false);
  const grabAltRef = useRef(0);
  const dropAltRef = useRef(0);
  const almostAltRef = useRef(0);
  const wrongAltRef = useRef(0);
  const micBeforePauseRef = useRef(true);
  const completionTimerRef = useRef<number | null>(null);
  const coachVoiceEnabledRef = useRef(coachVoiceEnabled);
  coachVoiceEnabledRef.current = coachVoiceEnabled;
  const setRealtimeMutedRef = useRef<(muted: boolean) => void>(() => {});
  const flushRealtimeRef = useRef<() => void>(() => {});

  const pausedRef = useRef(false);
  pausedRef.current = paused || emergencyPaused;
  const emergencyPausedRef = useRef(false);
  emergencyPausedRef.current = emergencyPaused;
  const companionEnabledRef = useRef(true);
  companionEnabledRef.current = companionEnabled;
  const companionPhaseRef = useRef<CompanionPhase>(companionPhase);
  companionPhaseRef.current = companionPhase;

  const stageRef = useRef<AppleStage>("hanging");
  const applePosRef = useRef<StagePos>(applePos);
  applePosRef.current = applePos;
  const alignedRef = useRef(false);
  const trackedRef = useRef(false);
  const wrongHandRef = useRef(false);
  const wrongHandStreakRef = useRef(0);
  const lastHudSyncMsRef = useRef(0);
  const lastHudFlexRef = useRef<number | null>(null);
  const lastHudHoldRef = useRef(0);
  const holdSinceRef = useRef<number | null>(null);
  const harvestedRef = useRef(0);
  const finishedRef = useRef(false);
  const startedAtRef = useRef(Date.now());
  const recordedFramesRef = useRef<HandStateFrame[]>([]);
  const lastRecordTsRef = useRef(0);
  const lastFrameSeenMsRef = useRef(0);

  const liveCtxRef = useRef({
    handText,
    expectedHand,
    otherHand,
    targetFlexDeg,
    targetApples,
    harvested,
    flexDeg,
    facing: source.bridgeState?.cameraFacing ?? ("rear" as "rear" | "front"),
  });
  liveCtxRef.current = {
    handText,
    expectedHand,
    otherHand,
    targetFlexDeg,
    targetApples,
    harvested,
    flexDeg,
    facing: source.bridgeState?.cameraFacing ?? "rear",
  };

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

  const pauseAt = useRef<number | null>(null);
  const voiceGeneration = useRef(0);
  const pauseSession = useCallback((risk: boolean) => {
    voiceGeneration.current++;
    const seq = ++speechSeqRef.current;
    emergencyPausedRef.current = true;
    pauseAt.current ??= Date.now();
    micBeforePauseRef.current = !risk && companionEnabledRef.current;
    setPaused(true);
    if (risk) setEmergencyPaused(true);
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
    pausedRef.current = true;
    holdSinceRef.current = null;
    if (stageRef.current === "held") {
      stageRef.current = visualStateRef.current.stage = "hanging";
      setStage("hanging");
    }
  }, [clearPlaybackTimers]);
  useEffect(() => {
    if (!frozen && pauseAt.current !== null) {
      startedAtRef.current += Date.now() - pauseAt.current;
      pauseAt.current = null;
      setAiReplyText("");
    }
  }, [frozen]);
  const { setHealth: setVoiceHealth, cascade, duplex, selector: voiceSelector, panel, setRealtimeMuted, flushRealtime } = useTrainingVoice({
    enabled: companionEnabled && !frozen,
    context: { hand: expectedHand, mode: "orchard", stage, angle: flexDeg ?? undefined, completed: harvested, target: targetApples },
    disable: () => setCompanionEnabled(false),
    phase: setCompanionPhase, error: setCompanionError, pause: pauseSession,
    reply: setAiReplyText, user: setLastUserSpeech,
    onRealtimeStart: () => {
      speechSeqRef.current++;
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
      }
    ) => {
      const seq = ++speechSeqRef.current;
      clearPlaybackTimers();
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
      if (!ok) onFinished();
    },
    [clearPlaybackTimers, releaseEchoGate]
  );

  const deliverGameCue = useCallback(
    (
      clipId: string,
      badge: string,
      text: string,
      priority: "phase" | "correct" | "nudge" = "phase"
    ) => {
      if (!coachVoiceEnabledRef.current || emergencyPausedRef.current) return;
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
      const now = Date.now();
      if (curSrc === "coach") {
        if (priority !== "phase" || now - lastCoachPlayAtRef.current < 1200) return;
      }
      lastCoachPlayAtRef.current = now;
      setLastUserSpeech("");
      setRouteBadge(badge);
      setAiReplyText(text);
      speakShortWithEchoGate(text, { clipId, source: "coach" });
    },
    [speakShortWithEchoGate]
  );

  const deliverGameCueRef = useRef(deliverGameCue);
  deliverGameCueRef.current = deliverGameCue;

  const restartGame = useCallback(() => {
    finishedRef.current = false;
    harvestedRef.current = 0;
    holdSinceRef.current = null;
    stageRef.current = "hanging";
    visualStateRef.current.stage = "hanging";
    visualStateRef.current.holdProgress = 0;
    recordedFramesRef.current = [];
    lastRecordTsRef.current = 0;
    startedAtRef.current = Date.now();
    const nextSpot = spawnNextApplePos(
      null,
      pipVisible,
      typeof window !== "undefined" && window.innerWidth > window.innerHeight
    );
    applePosRef.current = nextSpot;
    setApplePos(nextSpot);
    setHarvested(0);
    setStage("hanging");
    setHoldProgress(0);
    setMagnetStrength(0);
    setPaused(false);
    setEmergencyPaused(false);
  }, [pipVisible]);

  const finishAndEvaluate = useCallback(
    (completedCount: number) => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      stopSpeaking();
      stopHandsFreeListening();

      const durationSec = Math.max(1, ((pauseAt.current ?? Date.now()) - startedAtRef.current) / 1000);
      const sessionId = `orchard_${Date.now()}`;
      const frames = recordedFramesRef.current;
      const assessment = evaluateFiveDim({
        sessionId,
        mode: "game_orchard",
        frames,
        baseline,
        durationSec,
        taskMetrics: {
          completedReps: completedCount,
          targetReps: targetApples,
        },
      });

      setPendingSettlement({
        assessment,
        handedness: expectedHand,
        completedReps: completedCount,
        targetReps: targetApples,
        frames,
        createdAt: Date.now(),
      });
      onCompleteToReport();
    },
    [
      baseline,
      clearPlaybackTimers,
      expectedHand,
      onCompleteToReport,
      targetApples,
    ]
  );

  const finishRef = useRef(finishAndEvaluate);
  finishRef.current = finishAndEvaluate;

  useEffect(() => {
    gameAudioRef.current.setEnabled(soundEnabled);
  }, [soundEnabled]);

  const { isAndroidHost, setLocalMockPattern } = source;
  useEffect(() => {
    webLog.info("P03 OrchardHarvestGame mount");
    androidHostActions.setCaptureActive(true);
    androidHostActions.setCameraPreviewVisible(true);

    void checkBackendHealth().then((st) => {
      setVoiceHealth(st);
      cloudOnlineRef.current = st.reachable;
      setCloudTtsAvailable(st.reachable && (st.voiceConfigured ?? true));
    });

    const onVisibilityChange = () => {
      if (document.hidden) {
        pauseSession(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    // 入场主动开场语音引导（预制百炼暖声 0ms 播报）
    const introTimer = window.setTimeout(() => {
      deliverGameCueRef.current(
        "orchard_intro",
        "游戏引导",
        "欢迎来到果园丰收，请把掌心对准红苹果，握拳抓住再张开手放进果篮！",
        "phase"
      );
    }, 800);

    const audio = gameAudioRef.current;
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.clearTimeout(introTimer);
      if (completionTimerRef.current !== null) {
        window.clearTimeout(completionTimerRef.current);
        completionTimerRef.current = null;
      }
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      stopSpeaking();
      flushRealtimeRef.current();
      stopHandsFreeListening();
      audio.dispose();
      androidHostActions.setCaptureActive(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    androidHostActions.setCameraPreviewVisible(pipVisible && !frozen);
  }, [pipVisible, frozen]);

  useEffect(() => {
    if (isAndroidHost) return;
    setLocalMockPattern("fist");
  }, [isAndroidHost, setLocalMockPattern]);

  // 切换目标手别时重置录制
  useEffect(() => {
    wrongHandStreakRef.current = 0;
    wrongHandRef.current = false;
    visualStateRef.current.wrongHand = false;
    setWrongHand(false);
    recordedFramesRef.current = [];
    lastRecordTsRef.current = 0;
    startedAtRef.current = Date.now();
  }, [expectedHand]);

  // ---------- 三级本地语音路由与云端问答 ----------

  const executeLocalCommand = useCallback(
    (cmd: LocalVoiceCommand, reply: string, clipId: string) => {
      const ctx = liveCtxRef.current;
      setRouteBadge("端侧指令");
      setAiReplyText(reply);
      if (["reset", "switch_left", "switch_right", "mode_pinch", "mode_extension"].includes(cmd)
        && !window.confirm("将重新开始本轮，确认执行吗？")) {
        setAiReplyText("已取消，本轮保持不变");
        return;
      }
      switch (cmd) {
        case "reset":
          restartGame();
          break;
        case "resume_training":
          setEmergencyPaused(false);
          setPaused(false);
          break;
        case "switch_left":
          if (ctx.expectedHand !== "left") onSwitchExpectedHand("left");
          break;
        case "switch_right":
          if (ctx.expectedHand !== "right") onSwitchExpectedHand("right");
          break;
        case "flip_camera":
          androidHostActions.switchCamera(ctx.facing === "rear" ? "front" : "rear");
          break;
        case "toggle_pip":
          setPipVisible((v) => !v);
          break;
        case "finish_report":
          finishRef.current(harvestedRef.current);
          return;
        case "pause_companion":
          speakShortWithEchoGate(reply, { clipId, nextPhaseAfter: "paused" });
          return;
        default:
          break;
      }
      speakShortWithEchoGate(reply, { clipId });
    },
    [onSwitchExpectedHand, restartGame, speakShortWithEchoGate]
  );

  const handleCloudQa = useCallback(
    async (question: string) => {
      const generation = voiceGeneration.current;
      const ctx = liveCtxRef.current;
      setRouteBadge("云端解答");
      setCompanionPhase("thinking");
      activeSpeechSourceRef.current = "cloud_qa";
      setHandsFreeMuted(true);

      const realtimeSummary = [
        `正在进行${ctx.handText}《抓取苹果》趣味抓握训练（已摘 ${ctx.harvested}/${ctx.targetApples} 颗）`,
        ctx.flexDeg !== null ? `实时握拳弯曲角 ${ctx.flexDeg}°` : null,
        `目标握拳角 ${ctx.targetFlexDeg}°`,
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
        const fallback = "请先将掌心慢慢移到红苹果上方，握拳稳住半秒再自然张开即可。";
        if (generation !== voiceGeneration.current) return;
        setAiReplyText(fallback);
        speakShortWithEchoGate(fallback, { source: "cloud_qa" });
      }
    },
    [clearPlaybackTimers, releaseEchoGate, speakShortWithEchoGate]
  );

  const handleRecognizedSentence = useCallback(
    (text: string) => {
      setLastUserSpeech(text);
      setCompanionError(null);
      const decision = routeVoiceUtterance(text);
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
    [executeLocalCommand, handleCloudQa, pauseSession]
  );

  const sentenceHandlerRef = useRef(handleRecognizedSentence);
  sentenceHandlerRef.current = handleRecognizedSentence;

  // 常开免提 VAD 监听生命周期（仅依赖开关状态，避免高频帧打断麦克风）
  useEffect(() => {
    voiceGeneration.current++;
    if (!companionEnabled || frozen) {
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      stopSpeaking();
      stopHandsFreeListening();
      setVoiceLevel(0);
      setCompanionPhase("paused");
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
      onLevel: (rms) => setVoiceLevel(Math.min(1, rms * 5.5)),
      onSpeechStart: () => {
        setCompanionError(null);
        setCompanionPhase("speaking_user");
      },
      onTranscribing: () => setCompanionPhase("transcribing"),
      onSentence: (text) => sentenceHandlerRef.current(text),
      onIgnored: () =>
        setCompanionPhase(emergencyPausedRef.current ? "emergency" : "listening"),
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
      setCompanionError("麦克风忙碌，请点「开启」重试");
    }
    return () => {
      stopHandsFreeListening();
    };
  }, [companionEnabled, clearPlaybackTimers, cascade, frozen]);

  useEffect(() => {
    const el = companionBodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [aiReplyText]);

  // ---------- 30Hz 手部帧订阅（零逐帧 React 渲染） ----------

  useEffect(() => {
    const unsub = source.subscribe((frame) => {
      if (pausedRef.current || finishedRef.current) return;
      if (!isFrameTrackable(frame)) {
        holdSinceRef.current = null;
        visualStateRef.current.holdProgress = 0;
        if (lastHudHoldRef.current !== 0) {
          lastHudHoldRef.current = 0;
          setHoldProgress(0);
        }
        return;
      }

      const nowMs = Date.now();
      lastFrameSeenMsRef.current = nowMs;

      const isMockStream = frame.source === "mock_glove";
      const nextHandPos = isMockStream
        ? applePosRef.current
        : mapWristToStagePos(frame.wristPos[0], frame.wristPos[1]);
      targetPosRef.current = nextHandPos;

      const mismatch =
        !isMockStream &&
        (frame.handedness === "left" || frame.handedness === "right") &&
        frame.handedness !== expectedHand;
      if (mismatch) {
        wrongHandStreakRef.current += 1;
        if (wrongHandStreakRef.current >= WRONG_HAND_DEBOUNCE_FRAMES) {
          holdSinceRef.current = null;
          visualStateRef.current.tracked = true;
          visualStateRef.current.wrongHand = true;
          visualStateRef.current.grasping = false;
          visualStateRef.current.holdProgress = 0;
          if (!trackedRef.current) {
            trackedRef.current = true;
            setTracked(true);
          }
          if (!wrongHandRef.current) {
            wrongHandRef.current = true;
            setWrongHand(true);
          }
          if (alignedRef.current) {
            alignedRef.current = false;
            setAligned(false);
          }
          if (lastHudHoldRef.current !== 0) {
            lastHudHoldRef.current = 0;
            setHoldProgress(0);
          }
          if (nowMs - lastWrongVoiceMsRef.current >= 10_000) {
            lastWrongVoiceMsRef.current = nowMs;
            const useAltW = wrongAltRef.current++ % 2 === 1;
            deliverGameCueRef.current(
              useAltW ? "warn_wrong_hand_2" : "warn_wrong_hand",
              "手别提醒",
              useAltW
                ? "咦，好像伸成另一只手啦，请换回目标手继续吧。"
                : "当前检测到另一只手，请换回目标手继续练习哦。",
              "correct"
            );
          }
          return;
        }
      } else {
        wrongHandStreakRef.current = 0;
        visualStateRef.current.wrongHand = false;
        if (wrongHandRef.current) {
          wrongHandRef.current = false;
          setWrongHand(false);
        }
      }

      if (
        frame.ts - lastRecordTsRef.current >= RECORD_INTERVAL_MS &&
        recordedFramesRef.current.length < MAX_RECORDED_FRAMES
      ) {
        lastRecordTsRef.current = frame.ts;
        recordedFramesRef.current.push(frame);
      }

      const flex = handFlexion(frame.angles15);
      const flexRounded = Math.round(flex);

      const magnet = computeMagnetFeedback(
        nextHandPos,
        applePosRef.current,
        ALIGN_RADIUS_PCT
      );
      const inRange = isMockStream || magnet.aligned;

      const curStage = stageRef.current;
      let nextHold = 0;

      if (curStage === "hanging") {
        if (!inRange) {
          almostGrabSinceRef.current = null;
          unalignedSinceRef.current ??= nowMs;
          if (!alignNudgeFiredRef.current && nowMs - unalignedSinceRef.current >= 3500) {
            alignNudgeFiredRef.current = true;
            deliverGameCueRef.current(
              "orchard_align",
              "对准提示",
              "轻轻移动手掌，把掌心对准红苹果哦。",
              "nudge"
            );
          }
        } else {
          unalignedSinceRef.current = null;
          if (flex >= targetFlexDeg * 0.45 && flex < targetFlexDeg) {
            almostGrabSinceRef.current ??= nowMs;
            if (!almostNudgeFiredRef.current && nowMs - almostGrabSinceRef.current >= 2000) {
              almostNudgeFiredRef.current = true;
              const pool = [
                { id: "orchard_almost", text: "快抓住啦，手指再握紧一点点！" },
                { id: "orchard_almost_2", text: "已经对准苹果啦，再握紧一点就能抓住！" },
                { id: "orchard_almost_3", text: "差一点点就能抓稳啦，手指再收紧些。" },
              ];
              const pick = pool[almostAltRef.current++ % pool.length];
              deliverGameCueRef.current(pick.id, "抓握加油", pick.text, "nudge");
            }
          } else {
            almostGrabSinceRef.current = null;
          }
        }
        if (inRange && flex >= targetFlexDeg) {
          if (holdSinceRef.current === null) holdSinceRef.current = frame.ts;
          const elapsed = frame.ts - holdSinceRef.current;
          nextHold = Math.min(1, Math.max(0, elapsed / HOLD_TARGET_MS));
          if (elapsed >= HOLD_TARGET_MS) {
            stageRef.current = "held";
            visualStateRef.current.stage = "held";
            nextHold = 1;
            holdSinceRef.current = null;
            unalignedSinceRef.current = null;
            almostGrabSinceRef.current = null;
            setStage("held");
            lastHudHoldRef.current = 1;
            setHoldProgress(1);
            gameAudioRef.current.playAppleGrab();
            const grabPool = [
              { id: "orchard_grab", text: "抓住啦！现在慢慢张开手掌放进果篮。" },
              { id: "orchard_grab_2", text: "抓得真稳，张开手放进果篮吧。" },
              { id: "orchard_grab_3", text: "太准啦！稳稳抓住，张开手放进果篮。" },
            ];
            const grabPick = grabPool[grabAltRef.current++ % grabPool.length];
            deliverGameCueRef.current(grabPick.id, "抓住苹果", grabPick.text, "phase");
          }
        } else {
          holdSinceRef.current = null;
          nextHold = 0;
        }
      } else if (curStage === "held") {
        nextHold = 1;
        if (flex <= OPEN_RELEASE_DEG) {
          const appleEl = appleElRef.current;
          if (appleEl) {
            appleEl.style.left = `${targetPosRef.current.xPct.toFixed(1)}%`;
            appleEl.style.top = `${targetPosRef.current.yPct.toFixed(1)}%`;
            appleEl.style.transform = "";
            void appleEl.offsetWidth;
          }
          stageRef.current = "falling";
          visualStateRef.current.stage = "falling";
          nextHold = 0;
          setStage("falling");
          lastHudHoldRef.current = 0;
          setHoldProgress(0);
          gameAudioRef.current.playAppleDrop();

          const nextCount = harvestedRef.current + 1;
          harvestedRef.current = nextCount;
          setHarvested(nextCount);
          setPlusOneKey((k) => k + 1);

          if (nextCount >= targetApples) {
            deliverGameCueRef.current(
              "orchard_done",
              "全部摘完",
              "太棒了，果篮装满啦，马上查看报告！",
              "phase"
            );
          } else if (targetApples - nextCount === 2) {
            deliverGameCueRef.current(
              "orchard_last2",
              "冲刺加油",
              "只剩最后两颗苹果啦，加油！",
              "phase"
            );
          } else if (nextCount === Math.floor(targetApples / 2)) {
            deliverGameCueRef.current(
              "orchard_half",
              "进度过半",
              "已经摘了一半啦，节奏真好，加油！",
              "phase"
            );
          } else {
            const dropPool = [
              { id: "orchard_drop", text: "太棒了，稳稳落进果篮，继续摘下一颗吧！" },
              { id: "orchard_drop_2", text: "好样的，继续摘下一颗！" },
              { id: "orchard_drop_3", text: "漂亮！又收获一颗红苹果，继续加油。" },
              { id: "orchard_drop_4", text: "稳稳落篮，手感越来越好啦！" },
            ];
            const dropPick = dropPool[dropAltRef.current++ % dropPool.length];
            deliverGameCueRef.current(dropPick.id, "丰收鼓励", dropPick.text, "phase");
          }
        }
      }

      visualStateRef.current.tracked = true;
      visualStateRef.current.grasping =
        stageRef.current === "held" || (inRange && flex >= targetFlexDeg);
      visualStateRef.current.holdProgress = nextHold;

      if (!trackedRef.current) {
        trackedRef.current = true;
        setTracked(true);
      }
      if (alignedRef.current !== inRange) {
        alignedRef.current = inRange;
        setAligned(inRange);
      }
      if (nowMs - lastHudSyncMsRef.current >= HUD_REFRESH_MS) {
        lastHudSyncMsRef.current = nowMs;
        setMagnetStrength(isMockStream ? 1 : Number(magnet.strength.toFixed(2)));
        if (lastHudFlexRef.current !== flexRounded) {
          lastHudFlexRef.current = flexRounded;
          setFlexDeg(flexRounded);
        }
        const roundedHold = Math.round(nextHold * 20) / 20;
        if (lastHudHoldRef.current !== roundedHold) {
          lastHudHoldRef.current = roundedHold;
          setHoldProgress(roundedHold);
        }
      }
    });
    return unsub;
  }, [source, targetFlexDeg, targetApples, expectedHand]);

  // 丢手超时看门狗
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (pausedRef.current) return;
      if (
        lastFrameSeenMsRef.current > 0 &&
        Date.now() - lastFrameSeenMsRef.current >= FRAME_STALE_MS
      ) {
        visualStateRef.current.tracked = false;
        visualStateRef.current.wrongHand = false;
        visualStateRef.current.grasping = false;
        visualStateRef.current.holdProgress = 0;
        wrongHandStreakRef.current = 0;
        if (trackedRef.current) {
          trackedRef.current = false;
          setTracked(false);
        }
        if (wrongHandRef.current) {
          wrongHandRef.current = false;
          setWrongHand(false);
        }
        if (alignedRef.current) {
          alignedRef.current = false;
          setAligned(false);
        }
        if (lastHudFlexRef.current !== null) {
          lastHudFlexRef.current = null;
          setFlexDeg(null);
        }
        if (lastHudHoldRef.current !== 0) {
          lastHudHoldRef.current = 0;
          setHoldProgress(0);
        }
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, []);

  const facing = source.bridgeState?.cameraFacing ?? "rear";
  const isMock = source.latestFrame?.source === "mock_glove";

  const topChipClass = wrongHand
    ? "is-warn"
    : stage === "held" || stage === "falling" || aligned
      ? "is-tracking"
      : tracked
        ? "is-tracking"
        : "is-idle";

  useEffect(() => {
    if (stage !== "falling" || frozen) return;
    if (harvested >= targetApples) {
      if (!coachVoiceEnabledRef.current) {
        const fastTimer = window.setTimeout(() => finishRef.current(harvested), reducedMotion ? 220 : 520);
        return () => window.clearTimeout(fastTimer);
      }
      let navigated = false;
      const doneNav = () => {
        if (navigated || pausedRef.current) return;
        navigated = true;
        if (completionTimerRef.current !== null) {
          window.clearTimeout(completionTimerRef.current);
          completionTimerRef.current = null;
        }
        finishRef.current(harvested);
      };
      const doneText = "太棒了，果篮装满啦，马上查看报告！";
      setAiReplyText(doneText);
      stopHandsFreeListening();
      setRealtimeMutedRef.current(false);
      activeSpeechSourceRef.current = "coach";
      const seq = ++speechSeqRef.current;
      completionTimerRef.current = window.setTimeout(doneNav, 3200);
      const ok = playCoachClip("orchard_done", doneText, () => {
        if (seq === speechSeqRef.current) doneNav();
      });
      if (!ok) doneNav();
      return () => {
        if (completionTimerRef.current !== null) {
          window.clearTimeout(completionTimerRef.current);
          completionTimerRef.current = null;
        }
      };
    }
    const timer = window.setTimeout(() => {
      if (finishedRef.current || pausedRef.current) return;
      const spot = spawnNextApplePos(
        applePosRef.current,
        isAndroidHost && pipVisible,
        typeof window !== "undefined" && window.innerWidth > window.innerHeight
      );
      applePosRef.current = spot;
      setApplePos(spot);
      unalignedSinceRef.current = null;
      almostGrabSinceRef.current = null;
      alignNudgeFiredRef.current = false;
      almostNudgeFiredRef.current = false;
      stageRef.current = visualStateRef.current.stage = "hanging";
      setStage("hanging");
    }, reducedMotion ? 220 : 520);
    return () => window.clearTimeout(timer);
  }, [stage, frozen, harvested, targetApples, isAndroidHost, pipVisible, reducedMotion]);

  const topChipText = paused || emergencyPaused
    ? "已暂停"
    : !tracked
      ? `请伸出${handText}`
      : wrongHand
        ? `请换${handText}`
        : stage === "held"
          ? "抓住啦 · 张开放入果篮"
          : aligned
            ? `已对准 · 握拳至 ${targetFlexDeg}°`
            : "移动掌心对准苹果";

  const companionStatusLabel = !companionEnabled ? "已关麦" :
    companionPhase === "emergency"
      ? "安全暂停"
      : companionPhase === "speaking_user"
        ? "正在听您说…"
        : companionPhase === "transcribing"
          ? "识别中…"
          : companionPhase === "thinking"
            ? "思考中…"
            : companionPhase === "speaking_ai"
              ? "AI 陪伴中"
              : companionPhase === "listening"
                ? "聆听中"
                : companionPhase === "opening"
                  ? "开启中…"
                  : companionPhase === "unavailable"
                    ? "需真机麦克风"
                    : "已暂停";

  const reachedNow =
    stage === "held" || (aligned && flexDeg !== null && flexDeg >= targetFlexDeg);
  const reserveRightForPip = isAndroidHost && pipVisible;
  const barMultipliers = [0.55, 0.9, 1.0, 0.85, 0.5];

  const activeAppleStyle =
    stage === "falling"
      ? { left: "84%", top: "84%" }
      : stage === "held"
        ? undefined
        : { left: `${applePos.xPct}%`, top: `${applePos.yPct}%` };

  return (
    <div className="p3">
      {/* 顶栏：与 P02 一致的单态状态胶囊 + 3 个工具钮 */}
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
          <h1 className="p2-title">3/3 抓取苹果 · {handText}</h1>
          <span className={`p2-top-chip ${topChipClass}`} role="status">
            <i className="p2-dot" />
            {topChipText}
          </span>
        </div>
        <div className="p2-actions">
          <button
            type="button"
            className={`p2-iconbtn ${soundEnabled ? "is-on" : ""}`}
            aria-label={soundEnabled ? "关闭音效" : "开启音效"}
            onClick={() => setSoundEnabled((v) => !v)}
          >
            {soundEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
          {isAndroidHost ? (
            <>
              <button
                type="button"
                className="p2-iconbtn"
                aria-label="切换前后摄像头"
                onClick={() =>
                  androidHostActions.switchCamera(
                    facing === "rear" ? "front" : "rear"
                  )
                }
              >
                <FlipCameraIcon facing={facing} />
              </button>
              <button
                type="button"
                className={`p2-iconbtn ${pipVisible ? "is-on" : ""}`}
                aria-label={pipVisible ? "折叠相机小窗" : "展开相机小窗"}
                onClick={() => setPipVisible((v) => !v)}
              >
                {pipVisible ? <Camera size={19} /> : <CameraOff size={19} />}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={`p2-iconbtn ${source.localMockEnabled ? "is-on" : ""}`}
              aria-label="仿真预览"
              onClick={() => source.setLocalMockEnabled(!source.localMockEnabled)}
            >
              <Eye size={19} />
            </button>
          )}
          <button
            type="button"
            className="p2-iconbtn"
            aria-label="游戏说明"
            onClick={() => setInfoOpen(true)}
          >
            <Info size={19} />
          </button>
        </div>
      </header>

      {/* 左上方 AI 实时陪伴框（游戏舞台上沿下移留出此区域，与右上 PiP 并排） */}
      <section
        className={`p2-companion p3-companion is-${companionPhase} ${emergencyPaused ? "is-emergency" : ""} ${reserveRightForPip ? "with-pip" : ""}`}
        aria-label="果园游戏 AI 实时陪伴区"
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

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="exp-g61-coach-mute"
              aria-label={coachVoiceEnabled ? "静音跟练播报" : "开启跟练播报"}
              aria-pressed={coachVoiceEnabled}
              onClick={() => {
                setCoachVoiceEnabled((prev) => {
                  const next = !prev;
                  if (!next && activeSpeechSourceRef.current === "coach") {
                    clearPlaybackTimers();
                    stopSpeaking();
                    activeSpeechSourceRef.current = "none";
                  }
                  return next;
                });
              }}
            >
              {coachVoiceEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
            </button>
            <button
              type="button"
              className={`p2-companion-toggle ${companionEnabled ? "is-on" : ""}`}
              disabled={frozen} onClick={() => setCompanionEnabled((v) => !v)}
            >
              {companionEnabled ? <Mic size={13} /> : <MicOff size={13} />}
              <span>{companionEnabled ? "关麦" : "开麦"}</span>
            </button>
          </div>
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
                ? "对准红苹果握拳摘取，随时可以说“暂停训练”"
                : "语音陪伴已关闭，点「开麦」提问"}
            </p>
          )}

          {emergencyPaused && (
            <div className="p2-emg-actions">
              <button type="button" className="p2-emg-btn" onClick={onBack}>
                返回首页
              </button>
            </div>
          )}
        </div>
      </section>

      {wrongHand && (
        <div className="p2-banner" role="alert">
          <span>检测到{otherHandText}，已暂停抓握；请换用{handText}</span>
          <button type="button" disabled={frozen} onClick={() => { if (window.confirm("切换手别并重置本轮？")) onSwitchExpectedHand(otherHand); }}>
            改练{otherHandText}
          </button>
        </div>
      )}

      {/* 下移后的夜色果园舞台：红苹果 + 60/120fps 有机填充实时 21 点 2D 小手 + 果篮 */}
      <div className={`p3-stage ${reducedMotion ? "is-reduced-motion" : ""}`}>
        <div className="p3-sky-glow" aria-hidden="true" />

        <svg viewBox="0 0 360 90" className="p3-branch" aria-hidden="true">
          <path
            d="M-10 24 C60 12, 140 34, 210 22 C270 12, 320 26, 370 16"
            fill="none"
            stroke="#5C3D2E"
            strokeWidth="9"
            strokeLinecap="round"
          />
          <path d="M72 22 C56 4, 36 10, 46 28 C54 38, 68 32, 72 22 Z" fill="#15803D" />
          <path d="M150 26 C134 8, 118 12, 126 30 C134 40, 146 36, 150 26 Z" fill="#16A34A" />
          <path d="M235 20 C250 2, 274 6, 264 24 C256 36, 242 30, 235 20 Z" fill="#15803D" />
          <path d="M296 20 C310 4, 330 10, 322 26 C314 36, 302 32, 296 20 Z" fill="#22C55E" opacity="0.85" />
        </svg>

        <div
          ref={appleElRef}
          className={`p3-apple-actor is-${stage} ${aligned && stage === "hanging" ? "is-aligned" : ""}`}
          style={activeAppleStyle}
        >
          {stage === "hanging" && magnetStrength > 0.12 && (
            <span
              className={`p3-magnet-aura ${aligned ? "is-locked" : ""}`}
              style={{
                opacity: Math.min(0.95, magnetStrength * 0.9),
                transform: `scale(${(1.24 - magnetStrength * 0.24).toFixed(2)})`,
              }}
              aria-hidden="true"
            />
          )}
          {stage === "hanging" && (
            <svg viewBox="0 0 84 84" className="p3-hold-ring" aria-hidden="true">
              <circle
                cx="42"
                cy="42"
                r="36"
                fill="none"
                stroke={aligned ? "rgba(52,211,153,0.65)" : "rgba(255,255,255,0.18)"}
                strokeWidth={aligned ? 3.2 : 1.5}
                strokeDasharray={aligned ? undefined : "5 5"}
              />
              {holdProgress > 0.02 && (
                <circle
                  cx="42"
                  cy="42"
                  r="36"
                  fill="none"
                  stroke="#10B981"
                  strokeWidth="4.4"
                  strokeLinecap="round"
                  strokeDasharray={226.2}
                  strokeDashoffset={226.2 * (1 - holdProgress)}
                  transform="rotate(-90 42 42)"
                />
              )}
            </svg>
          )}
          <OrchardAppleSvg />
          {stage === "held" && <span className="p3-held-tag">张开放入果篮</span>}
        </div>

        {plusOneKey > 0 && (
          <div key={plusOneKey} className="p3-plus-one" aria-live="polite">
            +1 达标
          </div>
        )}

        <LiveHand2DCanvas
          frameRef={source.liveFrameRef}
          targetPosRef={targetPosRef}
          visualStateRef={visualStateRef}
          appleElRef={appleElRef}
        />

        <div
          className={`p3-basket-wrap ${stage === "held" ? "is-ready-drop" : ""}`}
          aria-hidden="true"
        >
          <OrchardBasketSvg count={harvested} bounceKey={harvested} />
        </div>
      </div>

      {/* 紧凑底部 HUD 与控制条 */}
      <div className="p3-hud">
        <div className="p3-hud-card">
          <span className="p3-hud-label">已摘苹果</span>
          <strong className="p3-hud-val is-green">
            {harvested}
            <small> / {targetApples}</small>
          </strong>
        </div>
        <div className="p3-hud-card">
          <span className="p3-hud-label">当前握拳角</span>
          <div className="p3-hud-angle-row">
            <strong className="p3-hud-val is-cyan">
              {flexDeg === null ? "--" : `${flexDeg}°`}
            </strong>
            <span className={`p3-chip ${reachedNow ? "is-ok" : ""}`}>
              目标 {targetFlexDeg}°
            </span>
          </div>
        </div>
      </div>

      <div className="live-game-controls">
        {panel({
          phase: companionPhase, paused, risk: emergencyPaused, tracked, wrongHand,
          source: isMock ? "仿真" : facing, caption: aiReplyText || topChipText,
          hideConfirmPopover: true,
          resume: () => {
            setPaused(false);
            if (micBeforePauseRef.current) setCompanionEnabled(true);
            if (coachVoiceEnabledRef.current) {
              const text = "好，我们继续加油！";
              setAiReplyText(text);
              activeSpeechSourceRef.current = "coach";
              lastCoachPlayAtRef.current = Date.now();
              const seq = ++speechSeqRef.current;
              playCoachClip("cmd_resume_game", text, () => {
                if (seq === speechSeqRef.current && activeSpeechSourceRef.current === "coach") {
                  activeSpeechSourceRef.current = "none";
                }
              });
            }
          },
          enable: () => {
            setCoachVoiceEnabled(true);
            setCompanionEnabled(true);
          },
          end: () => emergencyPaused ? onBack() : finishAndEvaluate(harvested),
        }).controls}
        {!frozen && <button type="button" className="p3-btn is-icon-reset" aria-label="重新开始"
          onClick={() => { if (window.confirm("清空本轮收获并重新开始？")) restartGame(); }}>
          <RotateCcw size={17} />
        </button>}
      </div>

      <TrainingPauseOverlay
        open={paused || emergencyPaused}
        risk={emergencyPaused}
        onResume={() => {
          setPaused(false);
          if (micBeforePauseRef.current) setCompanionEnabled(true);
          if (coachVoiceEnabledRef.current) {
            const text = "好，我们继续加油！";
            setAiReplyText(text);
            activeSpeechSourceRef.current = "coach";
            lastCoachPlayAtRef.current = Date.now();
            const seq = ++speechSeqRef.current;
            playCoachClip("cmd_resume_game", text, () => {
              if (seq === speechSeqRef.current && activeSpeechSourceRef.current === "coach") {
                activeSpeechSourceRef.current = "none";
              }
            });
          }
        }}
        onEnd={() => emergencyPaused ? onBack() : finishAndEvaluate(harvested)}
      />

      <BottomSheet
        open={infoOpen}
        title="抓取苹果游戏说明"
        tone="dark"
        onClose={() => setInfoOpen(false)}
      >
        <div className="tt-toggle-list">
          <label className="tt-toggle-row">
            <span>开启抓摘与入篮音效</span>
            <input
              type="checkbox"
              checked={soundEnabled}
              onChange={(e) => setSoundEnabled(e.target.checked)}
            />
          </label>
          <label className="tt-toggle-row">
            <span>减少动画（弱化飘字与弹跳动效）</span>
            <input
              type="checkbox"
              checked={reducedMotion}
              onChange={(e) => setReducedMotion(e.target.checked)}
            />
          </label>
        </div>
        {voiceSelector}
        <InfoList
          rows={[
            { label: "训练语义", value: "整手抓放练习（独立计数，不与单指任务混用）" },
            { label: "数据来源", value: isMock ? "仿真测试源" : `视觉 · ${facing === "front" ? "前置" : "后置"}摄像头` },
            { label: "手部渲染", value: "实时 MediaPipe 21 关节有机填充渲染" },
            { label: "抓握目标", value: `掌心对准苹果，握拳 ≥ ${targetFlexDeg}° 保持 0.35 秒` },
            { label: "释放得分", value: `手掌张开至 ≤ ${OPEN_RELEASE_DEG}° 放入果篮` },
            { label: "未接入通道", value: "张力、IMU（纯视觉模式）" },
          ]}
        />
        <p className="sheet-note">
          游戏旨在训练主动抓握与完全放松能力，如感手部不适请直接说“手痛”或点击暂停休息。
        </p>
      </BottomSheet>
    </div>
  );
}
