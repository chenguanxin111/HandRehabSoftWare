/**
 * M10 · 指尖乒乓慢速回球游戏页（`/table-tennis`）。
 *
 * - 复用 `SharedSingleFingerSession` 与 M8 的 `SingleFingerTracker` 状态机，
 *   与「单指模型跟练」无缝共享同一任务的已完成次数、有效时长、录制帧、未计原因与风险暂停锁；
 * - 第一人称 3D 室内康复球馆舞台（`TableTennisStage`），慢速固定落点、球等人、球拍自动对位；
 * - 球在空中发生丢手、手动暂停、风险暂停或切后台（`visibilitychange` / `blur`）时立即冻结，
 *   恢复时绝不突跳、不扣分、不追补回合；
 * - 提供静音、减少动画与无倒计时（默认开启）开关，卸载时彻底释放音频、监听与计时器。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  ChevronLeft,
  Eye,
  Info,
  Repeat,
  RotateCcw,
  Volume2,
  VolumeX,
} from "lucide-react";

import { androidHostActions } from "../adapters/androidBridge";
import { checkBackendHealth } from "../adapters/backendClient";
import { useTrainingVoice } from "../adapters/useTrainingVoice";
import {
  isHandsFreeAvailable,
  setCloudTtsAvailable,
  stopHandsFreeListening,
  stopSpeaking,
} from "../adapters/voiceBridge";
import { webLog } from "../adapters/webLog";
import { useFrameSourceApi } from "../app/FrameSourceContext";
import { BottomSheet, InfoList } from "../components/BottomSheet";
import { FlipCameraIcon } from "../components/TwinTrainingWidgets";
import { evaluateFiveDim } from "../evaluator/fiveDimEvaluator";
import { scopedStorageKey, getActiveUserId } from "../storage/authStore";
import { setPendingSettlement } from "../storage/localArchive";
import {
  deriveSingleFingerThresholds,
  handLabelZh,
  loadBaseline,
  loadFingerCalibration,
  saveFingerCalibration,
} from "../training/baselineStore";
import { FOUR_FINGERS, type FourFinger } from "../training/fingerMetrics";
import {
  acquireSharedSingleFingerSession,
  clearSharedSingleFingerSession,
  type SharedSingleFingerSnapshot,
} from "../training/sharedSingleFingerSession";
import {
  DEFAULT_SINGLE_FINGER_CONFIG,
  type SingleFingerConfig,
} from "../training/singleFingerTracker";
import { pauseReply } from "../training/triage";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import type { GameOutcome } from "../types/experience";
import type { TrainingHand } from "../types/protocol";
import {
  RehabGameAudio,
  TableTennisEngine,
  TableTennisStage,
  type TableTennisRenderState,
} from "./tableTennis";
import "./tableTennis/tableTennis.css";

const GAME_PREFS_KEY = "handrehab.table_tennis.prefs.v1";

interface LocalTableTennisPrefs {
  soundEnabled: boolean;
  reducedMotion: boolean;
  noCountdown: boolean;
}

function readLocalGamePrefs(): LocalTableTennisPrefs {
  const defaultReduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  try {
    const raw = window.localStorage.getItem(scopedStorageKey(GAME_PREFS_KEY));
    if (!raw) {
      return {
        soundEnabled: true,
        reducedMotion: defaultReduced,
        noCountdown: true,
      };
    }
    const parsed = JSON.parse(raw) as Partial<LocalTableTennisPrefs>;
    return {
      soundEnabled: parsed.soundEnabled !== false,
      reducedMotion:
        typeof parsed.reducedMotion === "boolean"
          ? parsed.reducedMotion
          : defaultReduced,
      noCountdown: parsed.noCountdown !== false,
    };
  } catch {
    return {
      soundEnabled: true,
      reducedMotion: defaultReduced,
      noCountdown: true,
    };
  }
}

function saveLocalGamePrefs(prefs: LocalTableTennisPrefs): void {
  try {
    window.localStorage.setItem(scopedStorageKey(GAME_PREFS_KEY), JSON.stringify(prefs));
  } catch {
    // 静默忽略存储异常
  }
}

export interface TableTennisGameProps {
  expectedHand: TrainingHand;
  targetFinger: FourFinger;
  onSwitchExpectedHand: (hand: TrainingHand) => void;
  onSwitchTargetFinger: (finger: FourFinger) => void;
  onSwitchToGuided: (hand: TrainingHand, finger: FourFinger) => void;
  onBack: () => void;
  onCompleteToReport: () => void;
}

export function TableTennisGame({
  expectedHand,
  targetFinger,
  onSwitchExpectedHand,
  onSwitchTargetFinger,
  onSwitchToGuided,
  onBack,
  onCompleteToReport,
}: TableTennisGameProps) {
  const source = useFrameSourceApi();
  const userId = getActiveUserId();
  const handText = handLabelZh(expectedHand);
  const otherHand: TrainingHand = expectedHand === "left" ? "right" : "left";
  const otherHandText = handLabelZh(otherHand);
  const fingerName = FINGER_NAMES_ZH[targetFinger];

  const baseline = useMemo(() => loadBaseline(expectedHand), [expectedHand]);
  const singleConfig = useMemo<SingleFingerConfig>(() => {
    const cal = loadFingerCalibration(expectedHand, targetFinger);
    const thresholds = deriveSingleFingerThresholds(cal);
    return {
      targetFinger,
      expectedHand,
      ...DEFAULT_SINGLE_FINGER_CONFIG,
      ...thresholds,
    };
  }, [expectedHand, targetFinger]);

  // 共享单指会话：与模型跟练无缝继承已完成次数、有效时长、未计原因与风险暂停态
  const session = useMemo(
    () =>
      acquireSharedSingleFingerSession({
        userId,
        hand: expectedHand,
        config: singleConfig,
        initialView: "table_tennis",
      }),
    [userId, expectedHand, singleConfig]
  );

  const [snap, setSnap] = useState<SharedSingleFingerSnapshot>(() =>
    session.getSnapshot()
  );
  const [prefs, setPrefs] = useState<LocalTableTennisPrefs>(() =>
    ({ ...readLocalGamePrefs(), ...(window.location.hash.includes("wait=1") ? { noCountdown: true } : {}) })
  );
  const [pipVisible, setPipVisible] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  /** 仅非真机浏览器预览：支持按住鼠标/空格键模拟目标指屈曲蓄力、松开伸展挥拍，不计入正式档案。 */
  const [desktopSimFlexing, setDesktopSimFlexing] = useState(false);
  const desktopSimFlexRef = useRef(false);
  desktopSimFlexRef.current = desktopSimFlexing;
  const desktopSimSeqRef = useRef(1);

  const [companionEnabled, setCompanionEnabled] = useState(false);
  const [companionPhase, setCompanionPhase] = useState<
    "paused" | "opening" | "listening" | "speaking_user" | "speaking_ai" | "unavailable"
  >(() => (isHandsFreeAvailable() ? "paused" : "unavailable"));
  const [userCaption, setUserCaption] = useState("");
  const [aiCaption, setAiCaption] = useState("");
  const [companionError, setCompanionError] = useState<string | null>(null);

  const engineRef = useRef<TableTennisEngine>(
    new TableTennisEngine({
      hand: expectedHand,
      noCountdown: prefs.noCountdown,
      reducedMotion: prefs.reducedMotion,
    })
  );
  const audioRef = useRef<RehabGameAudio>(new RehabGameAudio());
  const [renderState, setRenderState] = useState<TableTennisRenderState>(() =>
    engineRef.current.getRenderState()
  );

  const finishedRef = useRef(false);
  const frameStaleMsRef = useRef(0);

  // 同步本地偏好到引擎与音效器
  useEffect(() => {
    saveLocalGamePrefs(prefs);
    audioRef.current.setEnabled(prefs.soundEnabled);
    engineRef.current.updateOptions({
      hand: expectedHand,
      noCountdown: prefs.noCountdown,
      reducedMotion: prefs.reducedMotion,
    });
  }, [prefs, expectedHand]);

  // 订阅共享单指会话快照
  useEffect(() => {
    const initial = session.getSnapshot();
    setSnap(initial);
    engineRef.current.syncForViewAttach({
      sessionId: initial.sessionId,
      frozen: initial.paused || initial.safetyLocked,
      hitCount: initial.hitCount,
      missCount: initial.missCount,
    });
    setRenderState(engineRef.current.getRenderState());
    return session.subscribe((next) => {
      setSnap(next);
    });
  }, [session]);

  const pauseSession = useCallback(
    (risk: boolean) => {
      const ev = session.pause(risk);
      engineRef.current.applyEvent(ev);
      setRenderState(engineRef.current.getRenderState());
      setCompanionEnabled(false);
      stopSpeaking();
      stopHandsFreeListening();
      setAiCaption(risk ? pauseReply : "已暂停，球台已冻结");
    },
    [session]
  );

  const resumeSession = useCallback(() => {
    if (session.resume()) {
      engineRef.current.unfreeze();
      setRenderState(engineRef.current.getRenderState());
      setAiCaption("");
    }
  }, [session]);

  const finishAndEvaluate = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    const current = session.getSnapshot();
    session.end();
    stopSpeaking();
    stopHandsFreeListening();
    audioRef.current.playCompleteChime();

    const frames = [...session.frames];
    const durationSec = Math.max(1, current.activeMs / 1000);
    // 仅真实视觉帧更新按指校准，mock_glove 绝不污染基线
    if (
      current.singleFingerRom &&
      frames.length > 0 &&
      frames.every((f) => f.source === "vision_front" || f.source === "vision_rear")
    ) {
      const src = frames[frames.length - 1].source as "vision_front" | "vision_rear";
      saveFingerCalibration({
        hand: expectedHand,
        finger: targetFinger,
        minOpenDeg: current.singleFingerRom.minOpenDeg,
        maxFlexDeg: current.singleFingerRom.maxFlexDeg,
        capturedAt: Date.now(),
        source: src,
      });
    }

    const assessment = evaluateFiveDim({
      sessionId: current.sessionId,
      mode: "twin_single_finger",
      singleFinger: { targetFinger, range: current.singleFingerRom,
        uncountedReasons: current.uncountedReasons, algorithm: "single-v1",
        flexTargetDeg: current.flexTargetDeg, openMaxDeg: current.openMaxDeg, holdMs: session.config.holdMs },
      frames,
      baseline,
      durationSec,
      taskMetrics: {
        completedReps: current.completedReps,
        targetReps: current.targetReps,
      },
    });

    setPendingSettlement({
      assessment,
      handedness: expectedHand,
      completedReps: current.completedReps,
      targetReps: current.targetReps,
      frames,
      createdAt: Date.now(),
      targetFinger,
      uncountedReasons: current.uncountedReasons,
      singleFingerRom: current.singleFingerRom,
    });
    clearSharedSingleFingerSession();
    onCompleteToReport();
  }, [baseline, expectedHand, onCompleteToReport, session, targetFinger]);

  const finishRef = useRef(finishAndEvaluate);
  finishRef.current = finishAndEvaluate;

  // 完成目标次数自动收尾结算（延迟 900ms 让最后一次漂亮挥拍回球完整呈现）
  useEffect(() => {
    if (!snap.done || finishedRef.current || snap.paused || snap.safetyLocked) return;
    const timer = window.setTimeout(() => {
      if (!session.getSnapshot().paused) finishRef.current();
    }, 900);
    return () => window.clearTimeout(timer);
  }, [snap.done, snap.safetyLocked, snap.paused, session]);

  // 接入语音状态条与暂停/风险拦截
  const { setHealth: setVoiceHealth, selector: voiceSelector, panel } = useTrainingVoice({
    enabled: companionEnabled && !snap.paused && !snap.safetyLocked,
    context: {
      hand: expectedHand,
      mode: "table_tennis",
      finger: targetFinger,
      completed: snap.completedReps,
      target: snap.targetReps,
    },
    disable: () => setCompanionEnabled(false),
    phase: setCompanionPhase,
    error: setCompanionError,
    pause: pauseSession,
    reply: setAiCaption,
    user: setUserCaption,
  });

  // 挂载：开启视觉采集、探测后端健康、注册切后台自动冻结与卸载清理
  const { isAndroidHost, setLocalMockPattern } = source;
  useEffect(() => {
    webLog.info(`M10 TableTennisGame mount hand=${expectedHand} finger=${targetFinger}`);
    androidHostActions.setCaptureActive(true);
    androidHostActions.setCameraPreviewVisible(true);

    void checkBackendHealth().then((st) => {
      setVoiceHealth(st);
      setCloudTtsAvailable(st.reachable && (st.voiceConfigured ?? true));
    });

    const handleVisibility = () => {
      if (document.hidden) {
        pauseSession(false);
      }
    };
    const handleBlur = () => {
      engineRef.current.freeze();
      setRenderState(engineRef.current.getRenderState());
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("blur", handleBlur);

    const audio = audioRef.current;
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("blur", handleBlur);
      stopSpeaking();
      stopHandsFreeListening();
      audio.dispose();
      androidHostActions.setCaptureActive(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    androidHostActions.setCameraPreviewVisible(pipVisible);
  }, [pipVisible]);

  useEffect(() => {
    if (isAndroidHost) return;
    setLocalMockPattern("fist");
  }, [isAndroidHost, setLocalMockPattern]);

  // 仅非真机桌面浏览器：按住空格或按住「模拟屈曲蓄力」按钮，直接驱动真实 SingleFingerTracker 试玩回球
  useEffect(() => {
    if (isAndroidHost || !source.localMockEnabled) return undefined;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !e.repeat) {
        e.preventDefault();
        setDesktopSimFlexing(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        e.preventDefault();
        setDesktopSimFlexing(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    let currentDeg = 12;
    const landmarks = Array.from({ length: 21 }, (_, i) => [
      0.34 + (i % 5) * 0.06,
      0.32 + Math.floor(i / 5) * 0.08,
      -0.02,
    ]) as [number, number, number][];

    const timer = window.setInterval(() => {
      const targetDeg = desktopSimFlexRef.current
        ? Math.max(66, singleConfig.flexTargetDeg + 12)
        : Math.max(8, singleConfig.openMaxDeg - 12);
      // 平滑逼近目标角度（每帧步进 <= 12°，绝不触发单帧跳变抖动拦截）
      const diff = targetDeg - currentDeg;
      currentDeg += Math.max(-12, Math.min(12, diff * 0.42));

      const angles15: [
        [number, number, number],
        [number, number, number],
        [number, number, number],
        [number, number, number],
        [number, number, number],
      ] = [
        [12, 12, 12],
        [12, 12, 12],
        [12, 12, 12],
        [12, 12, 12],
        [12, 12, 12],
      ];
      angles15[targetFinger] = [currentDeg, currentDeg, currentDeg];

      const simFrame = {
        v: 1 as const,
        type: "hand_frame" as const,
        ts: Date.now(),
        seq: desktopSimSeqRef.current++,
        sessionId: session.sessionId,
        source: "mock_glove" as const,
        handedness: expectedHand,
        confidence: 0.96,
        angles15,
        palmQuat: [0, 0, 0, 1] as [number, number, number, number],
        wristPos: [0, 0, 0] as [number, number, number],
        landmarks21: landmarks,
        tension5: null,
        imu: null,
      };
      frameStaleMsRef.current = simFrame.ts;
      const events = session.pushFrame(simFrame);
      const latestSnap = session.getSnapshot();
      if (latestSnap.targetAngle !== null) {
        const span = Math.max(10, latestSnap.flexTargetDeg - latestSnap.openMaxDeg);
        engineRef.current.setFingerFlexProgress(
          (latestSnap.targetAngle - latestSnap.openMaxDeg) / span
        );
      }
      for (const ev of events) {
        const res = engineRef.current.applyEvent(ev);
        if (res.soundCue === "paddle_hit") audioRef.current.playPaddleHit(false);
        else if (res.soundCue === "opponent_hit") audioRef.current.playPaddleHit(true);
        else if (res.soundCue === "bounce") audioRef.current.playBounce();
        if (res.outcome) session.recordGameOutcome(res.outcome);
      }
    }, 60);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.clearInterval(timer);
      setDesktopSimFlexing(false);
    };
  }, [
    isAndroidHost,
    source.localMockEnabled,
    expectedHand,
    targetFinger,
    singleConfig.flexTargetDeg,
    singleConfig.openMaxDeg,
    session,
  ]);

  // 30Hz 视觉手部帧 → 共享 SingleFingerTracker → 驱动 3D 乒乓球台（绝不让球台自己计数）
  useEffect(() => {
    const unsub = source.subscribe((frame) => {
      // 非真机开启交互式单指仿真试玩时，忽略自动整手 mock 帧以免互相覆盖
      if (!isAndroidHost && source.localMockEnabled && frame.source === "mock_glove") {
        return;
      }
      frameStaleMsRef.current = Date.now();
      const events = session.pushFrame(frame);
      const latestSnap = session.getSnapshot();

      if (latestSnap.targetAngle !== null) {
        const span = Math.max(10, latestSnap.flexTargetDeg - latestSnap.openMaxDeg);
        const progress =
          (latestSnap.targetAngle - latestSnap.openMaxDeg) / span;
        engineRef.current.setFingerFlexProgress(progress);
      }

      for (const ev of events) {
        const res = engineRef.current.applyEvent(ev);
        if (res.soundCue === "paddle_hit") {
          audioRef.current.playPaddleHit(false);
        } else if (res.soundCue === "opponent_hit") {
          audioRef.current.playPaddleHit(true);
        } else if (res.soundCue === "bounce") {
          audioRef.current.playBounce();
        }
        if (res.outcome) {
          session.recordGameOutcome(res.outcome);
        }
      }
    });
    return unsub;
  }, [source, session, isAndroidHost, source.localMockEnabled]);

  // 丢帧超时看门狗（超过 950ms 无有效帧立即冻结空中球体，防止继续飞行或扣分）
  useEffect(() => {
    const timer = window.setInterval(() => {
      const cur = session.getSnapshot();
      if (cur.paused || cur.safetyLocked || cur.done) return;
      if (
        frameStaleMsRef.current > 0 &&
        Date.now() - frameStaleMsRef.current >= 950 &&
        engineRef.current.getRenderState().phase !== "frozen" &&
        engineRef.current.getRenderState().phase !== "waiting_ready"
      ) {
        engineRef.current.freeze();
        setRenderState(engineRef.current.getRenderState());
      }
    }, 260);
    return () => window.clearInterval(timer);
  }, [session]);

  const handleEngineOutcome = useCallback(
    (outcome: GameOutcome) => {
      session.recordGameOutcome(outcome);
    },
    [session]
  );

  const handleSwitchToGuided = () => {
    if (session.getSnapshot().safetyLocked || session.getSnapshot().done) return;
    session.switchView("guided");
    onSwitchToGuided(expectedHand, targetFinger);
  };

  const handleRestart = () => {
    if (session.getSnapshot().paused) return;
    if (!window.confirm("清空本轮单指与乒乓计数并重新开始？")) return;
    finishedRef.current = false;
    session.reset();
    engineRef.current.syncForViewAttach({
      sessionId: session.sessionId,
      frozen: false,
      hitCount: 0,
      missCount: 0,
    });
    setRenderState(engineRef.current.getRenderState());
  };

  const frozen = snap.paused || snap.safetyLocked;
  const facing = source.bridgeState?.cameraFacing ?? "rear";
  const isMock = source.latestFrame?.source === "mock_glove";
  const sourceLabel = isMock
    ? "仿真测试源（不计入档案）"
    : `视觉 · ${facing === "front" ? "前置" : "后置"}摄像头`;

  const statusChipClass = snap.safetyLocked
    ? "is-limited"
    : snap.wrongHand
      ? "is-warn"
      : frozen
        ? "is-idle"
        : snap.tracked
          ? "is-tracking"
          : "is-idle";

  const statusChipText = snap.safetyLocked
    ? "风险暂停"
    : snap.paused
      ? "已暂停"
      : snap.wrongHand
        ? `请换${handText}`
        : !snap.tracked
          ? `请伸出${handText}${fingerName}`
          : snap.lastRejectReason === "occluded" || snap.lastRejectReason === "jitter"
            ? `请让${fingerName}完整入框`
            : `${handText}${fingerName}追踪中`;

  const captionText = snap.safetyLocked
    ? pauseReply
    : snap.paused
      ? "已暂停，球台已冻结；点继续后重新就位"
      : companionError || aiCaption || renderState.cueText;

  const { controls, voiceBar } = panel({
    phase: companionPhase,
    paused: snap.paused,
    risk: snap.safetyLocked,
    tracked: snap.tracked,
    wrongHand: snap.wrongHand,
    source: sourceLabel,
    caption: captionText,
    userCaption,
    singleRowVoice: true,
    resume: resumeSession,
    enable: () => setCompanionEnabled(true),
    end: () => {
      if (snap.safetyLocked) {
        clearSharedSingleFingerSession();
        onBack();
        return;
      }
      finishAndEvaluate();
    },
  });

  const activeSec = Math.floor(snap.activeMs / 1000);
  const activeTimeLabel = `${Math.floor(activeSec / 60)}:${String(activeSec % 60).padStart(2, "0")}`;

  return (
    <div className="tt-page">
      {/* 顶栏 */}
      <header className="tt-topbar">
        <div className="tt-top-left">
          <button
            type="button"
            className="p2v2-iconbtn"
            aria-label="返回"
            onClick={onBack}
          >
            <ChevronLeft size={20} />
          </button>
          <div className="tt-title-wrap">
            <h1 className="tt-title">
              指尖乒乓 · {handText}{fingerName}
            </h1>
            <span className={`p2-top-chip ${statusChipClass}`} role="status">
              <i className="p2-dot" />
              {statusChipText}
            </span>
          </div>
        </div>

        <div className="tt-top-actions">
          <button
            type="button"
            className="tt-switch-view-btn"
            disabled={snap.safetyLocked || snap.done} onClick={handleSwitchToGuided}
            title="保留当前已完成次数与有效时长，切回 3D 指导手跟练"
          >
            <Repeat size={14} />
            <span>切回跟练</span>
          </button>

          <button
            type="button"
            className={`p2v2-iconbtn ${prefs.soundEnabled ? "is-on" : ""}`}
            aria-label={prefs.soundEnabled ? "关闭音效" : "开启音效"}
            onClick={() =>
              setPrefs((p) => ({ ...p, soundEnabled: !p.soundEnabled }))
            }
          >
            {prefs.soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>

          {isAndroidHost ? (
            <>
              <button
                type="button"
                className="p2v2-iconbtn"
                disabled={frozen} aria-label="切换前后摄像头"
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
                className={`p2v2-iconbtn ${pipVisible ? "is-on" : ""}`}
                aria-label={pipVisible ? "隐藏相机小窗" : "显示相机小窗"}
                onClick={() => setPipVisible((v) => !v)}
              >
                {pipVisible ? <Camera size={16} /> : <CameraOff size={16} />}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={`p2v2-iconbtn ${source.localMockEnabled ? "is-on" : ""}`}
              aria-label="仿真测试预览"
              aria-pressed={source.localMockEnabled}
              disabled={frozen}
              onClick={() => source.setLocalMockEnabled(!source.localMockEnabled)}
            >
              <Eye size={16} />
            </button>
          )}

          <button
            type="button"
            className="p2v2-iconbtn"
            disabled={snap.safetyLocked} aria-label="游戏设置与说明"
            onClick={() => setInfoOpen(true)}
          >
            <Info size={16} />
          </button>
        </div>
      </header>

      {/* 单行轻量语音状态条（为右上相机 PiP 留白） */}
      <div className={`tt-voice-strip ${isAndroidHost && pipVisible ? "with-pip" : ""}`}>
        {voiceBar}
      </div>

      {snap.wrongHand && (
        <div className="p2-banner" role="alert">
          <span>
            检测到{otherHandText}，球台已暂停；请换用{handText}
          </span>
          <button
            type="button"
            disabled={frozen}
            onClick={() => {
              if (window.confirm(`切换到${otherHandText}并重新开始本轮？`)) {
                clearSharedSingleFingerSession();
                onSwitchExpectedHand(otherHand);
              }
            }}
          >
            改练{otherHandText}
          </button>
        </div>
      )}

      {/* 核心 3D 第一人称康复乒乓球馆舞台 */}
      <TableTennisStage
        engineRef={engineRef}
        audioRef={audioRef}
        hand={expectedHand}
        fingerLabel={fingerName}
        targetAngle={snap.targetAngle}
        flexTargetDeg={snap.flexTargetDeg}
        openMaxDeg={snap.openMaxDeg}
        completedReps={snap.completedReps}
        targetReps={snap.targetReps}
        renderState={renderState}
        reducedMotion={prefs.reducedMotion}
        frozen={frozen || renderState.phase === "frozen"}
        onOutcome={handleEngineOutcome}
        onHudSync={setRenderState}
      />

      {/* 底部紧凑指标与常驻暂停/结束控制条 */}
      <div className="tt-bottom">
        {!isAndroidHost && source.localMockEnabled && !frozen && (
          <button
            type="button"
            className={`tt-sim-trigger ${desktopSimFlexing ? "is-flexing" : ""}`}
            onPointerDown={() => setDesktopSimFlexing(true)}
            onPointerUp={() => setDesktopSimFlexing(false)}
            onPointerLeave={() => setDesktopSimFlexing(false)}
            onPointerCancel={() => setDesktopSimFlexing(false)}
          >
            {desktopSimFlexing
              ? `蓄力中（松开模拟${fingerName}伸展挥拍击球！）`
              : `桌面仿真试玩：按住此处或空格键模拟${fingerName}弯曲蓄力 · 松开挥拍（不计入档案）`}
          </button>
        )}
        <div className="tt-hud-row">
          <div className="tt-hud-box">
            <span>有效动作</span>
            <strong>
              {snap.completedReps} / {snap.targetReps} 次
            </strong>
          </div>
          <div className="tt-hud-box">
            <span>有效时长</span>
            <strong>{activeTimeLabel}</strong>
          </div>
          <div className="tt-hud-box">
            <span>回球命中</span>
            <strong>
              {renderState.hitCount} 球
              {renderState.streak >= 2 ? ` · ${renderState.streak}连击` : ""}
            </strong>
          </div>
        </div>

        <div className="tt-controls-row">
          {controls}
          {!frozen && (
            <button
              type="button"
              className="p3-btn is-icon-reset"
              aria-label="重新开始"
              onClick={handleRestart}
            >
              <RotateCcw size={17} />
            </button>
          )}
        </div>
      </div>

      {/* [i] 设置与说明抽屉：四指切换、静音/减动画/无倒计时开关、数据来源诚实说明 */}
      <BottomSheet
        open={infoOpen && !snap.safetyLocked}
        title="指尖乒乓 · 设置与说明"
        tone="dark"
        onClose={() => setInfoOpen(false)}
      >
        <p className="sheet-note" style={{ marginBottom: 8 }}>
          选择目标单指（切换手指将开启新任务，不含拇指）
        </p>
        <div className="tt-finger-pills" role="group" aria-label="选择目标单指">
          {FOUR_FINGERS.map((f) => (
            <button
              key={f}
              type="button"
              disabled={frozen || snap.done}
              className={`tt-finger-pill ${f === targetFinger ? "is-active" : ""}`}
              onClick={() => {
                if (f === targetFinger || session.getSnapshot().paused) return;
                if (
                  snap.completedReps > 0 &&
                  !window.confirm(`切换到${FINGER_NAMES_ZH[f]}将开启新任务，确认切换？`)
                ) {
                  return;
                }
                clearSharedSingleFingerSession();
                setInfoOpen(false);
                onSwitchTargetFinger(f);
              }}
            >
              {FINGER_NAMES_ZH[f]}
            </button>
          ))}
        </div>

        <div className="tt-toggle-list">
          <label className="tt-toggle-row">
            <span>开启球台音效（碰台与击球提示音）</span>
            <input
              type="checkbox"
              checked={prefs.soundEnabled}
              onChange={(e) =>
                setPrefs((p) => ({ ...p, soundEnabled: e.target.checked }))
              }
            />
          </label>
          <label className="tt-toggle-row">
            <span>减少动画（关闭球体尾迹、涟漪与浮摆）</span>
            <input
              type="checkbox"
              checked={prefs.reducedMotion}
              onChange={(e) =>
                setPrefs((p) => ({ ...p, reducedMotion: e.target.checked }))
              }
            />
          </label>
          <label className="tt-toggle-row">
            <span>无倒计时模式（球在固定落点等你，不催促）</span>
            <input
              type="checkbox"
              checked={prefs.noCountdown}
              onChange={(e) =>
                setPrefs((p) => ({ ...p, noCountdown: e.target.checked }))
              }
            />
          </label>
        </div>

        {voiceSelector}

        <InfoList
          rows={[
            { label: "数据来源", value: sourceLabel },
            { label: "动作判定", value: `${fingerName}屈曲 ≥ ${snap.flexTargetDeg}° 蓄力，伸展 ≤ ${snap.openMaxDeg}° 挥拍` },
            { label: "共享会话", value: "切回单指跟练自动继承已完成次数与有效时长" },
            { label: "漏接保护", value: "未接球不扣减有效训练次数，不追加任务量" },
            { label: "未接入通道", value: "张力、IMU（纯视觉模式）" },
          ]}
        />
        <p className="sheet-note">
          本玩法与单指主动屈伸共用同一动作计次器；如感手部疼痛、麻木或抽筋请立刻暂停休息。
        </p>
      </BottomSheet>
    </div>
  );
}
