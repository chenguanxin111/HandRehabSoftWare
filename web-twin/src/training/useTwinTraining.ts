/**
 * P02 训练会话钩子：把 30Hz 帧流接入伸展/对指状态机与实时指标，
 * 以 ~10Hz 向界面输出快照，避免大数字逐帧闪烁。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { UseFrameSourceResult } from "../adapters/frameSource";
import type {
  FingerStatus,
  Handedness,
  HandStateFrame,
  TrainingHand,
} from "../types/protocol";
import type { HandBaseline } from "./baselineStore";
import type { UncountedReasonItem } from "../features/experience/report/reportTypes";
import {
  FINGER_REFERENCE_ROM_DEG,
  fingerMeanAngle,
  handFlexion,
  isFrameTrackable,
  nonTargetFlexion,
  statusFromRatio,
  summarizeFingerStatus,
  thumbTipDistanceRatio,
  type FourFinger,
} from "./fingerMetrics";
import {
  type ExtensionConfig,
  GUIDED_EXTENSION_CONFIG,
  ExtensionTracker,
  type ExtensionPhase,
} from "./extensionTracker";
import {
  DEFAULT_PINCH_CONFIG,
  PinchTracker,
} from "./pinchTracker";
import {
  DEFAULT_SINGLE_FINGER_CONFIG,
  SingleFingerTracker,
  type SingleFingerConfig,
  type SingleFingerRejectReason,
} from "./singleFingerTracker";
import type { SharedSingleFingerSession } from "./sharedSingleFingerSession";
import {
  SmoothnessEstimator,
  SynergyEstimator,
  pinchSynergy,
  wholeHandSynergy,
} from "./motionQuality";
import { RollingSeries } from "./rollingStats";
import type { TwinMode } from "./twinTypes";

const UI_REFRESH_MS = 100;
const ROM_MIN_SPAN_MS = 3000;
/** 评估模式的行程统计窗口。 */
const ASSESS_WINDOW_MS = 120_000;
const ASSESS_MIN_SPAN_MS = 2000;
/** 痕迹过久视为无数据，避免沿用陈旧基线。 */
const MIN_BASELINE_ROM_DEG = 8;
/** 连续检出非目标手别帧数阈值，防止单帧误判闪烁。 */
const WRONG_HAND_DEBOUNCE_FRAMES = 4;

export type FeedbackKind =
  | "ready"
  | "flexed"
  | "rep"
  | "set"
  | "done"
  | "pinch"
  | "fingerDone"
  | "roundDone"
  | "wrongPinchFinger"
  | "relaxHint";

export interface TrainingFeedback {
  id: number;
  kind: FeedbackKind;
  finger: FourFinger | null;
  count: number;
}

export type FingerStatusTuple = readonly [
  FingerStatus,
  FingerStatus,
  FingerStatus,
  FingerStatus,
  FingerStatus,
];

export interface TrainingSnapshot {
  mode: TwinMode;
  tracked: boolean;
  /** 视觉模式下检测到与目标手别不符的另一只手。 */
  wrongHand: boolean;
  detectedHand: Handedness;
  frameSource: string | null;
  phase: ExtensionPhase;
  isArmed: boolean;
  reps: number;
  sets: number;
  totalReps: number;
  repsPerSet: number;
  targetSets: number;
  progress: number;
  done: boolean;
  activeMs: number;
  restMs: number;
  timedOut: boolean;
  interruptions: number;
  pinchTarget: FourFinger;
  pinchCounts: readonly number[];
  pinchTouching: boolean;
  pinchRatio: number | null;
  pinchRounds: number;
  pinchTotal: number;
  relaxHint: boolean;
  /** 指标卡：目标指角度（度）。 */
  targetAngle: number | null;
  /** 指标卡：协同指数 0~1。 */
  synergy: number | null;
  /** 指标卡：动作流畅 0~100。 */
  smoothness: number | null;
  fingerStatus: FingerStatusTuple;
  /** 是否已有足够动作数据判定手指状态。 */
  statusReady: boolean;
  /** 评估模式下、采集完成后的各指屈伸行程（度）。 */
  assessRom: readonly number[] | null;
  /** 单指主动屈伸模式字段（M8 / C81）。 */
  singleFingerTarget: FourFinger;
  singleFingerReject: SingleFingerRejectReason | null;
  neighborCoupledReps: number;
  uncountedReasons: UncountedReasonItem[];
  singleFingerRom: { minOpenDeg: number; maxFlexDeg: number } | null;
}

const ALL_GREEN: FingerStatusTuple = ["green", "green", "green", "green", "green"];

function initialSnapshot(mode: TwinMode, targetFinger: FourFinger = 1): TrainingSnapshot {
  return {
    mode,
    tracked: false,
    wrongHand: false,
    detectedHand: "unknown",
    frameSource: null,
    phase: "flexing",
    isArmed: false,
    reps: 0,
    sets: 0,
    totalReps: 0,
    repsPerSet: GUIDED_EXTENSION_CONFIG.repsPerSet,
    targetSets: GUIDED_EXTENSION_CONFIG.targetSets,
    progress: 0,
    done: false, activeMs: 0, restMs: 0, timedOut: false, interruptions: 0,
    pinchTarget: 1,
    pinchCounts: [0, 0, 0, 0, 0],
    pinchTouching: false,
    pinchRatio: null,
    pinchRounds: 0,
    pinchTotal: 0,
    relaxHint: false,
    targetAngle: null,
    synergy: null,
    smoothness: null,
    fingerStatus: ALL_GREEN,
    statusReady: false,
    assessRom: null,
    singleFingerTarget: targetFinger,
    singleFingerReject: null,
    neighborCoupledReps: 0,
    uncountedReasons: [],
    singleFingerRom: null,
  };
}

export function useTwinTraining(
  source: UseFrameSourceResult,
  mode: TwinMode,
  focusFinger: number | null,
  baseline: HandBaseline | null,
  options: {
    assessment: boolean;
    expectedHand?: TrainingHand;
    paused: boolean;
    config: ExtensionConfig;
    pinchLimitMs?: number;
    pinchHoldMs?: number;
    singleFingerConfig?: SingleFingerConfig;
    /** 可选共享单指会话（M10 / C101）：保存单指跟练已完成次数与有效时长。 */
    sharedSingleSession?: SharedSingleFingerSession | null;
  }
): {
  snapshot: TrainingSnapshot;
  feedback: TrainingFeedback | null;
  fingerPeaks: readonly number[];
  recordingAllowed: (ts: number) => boolean;
  reset: () => void;
} {
  const assessment = options.assessment;
  const expectedHand = options.expectedHand;
  const activeExtConfig = options.config;
  const singleOpt = options.singleFingerConfig;
  const sharedSingleSession = options.sharedSingleSession ?? null;
  const sfTargetFinger = singleOpt?.targetFinger ?? 1;
  const sfExpectedHand = singleOpt ? singleOpt.expectedHand : expectedHand;
  const sfFlexTargetDeg = singleOpt?.flexTargetDeg ?? DEFAULT_SINGLE_FINGER_CONFIG.flexTargetDeg;
  const sfOpenMaxDeg = singleOpt?.openMaxDeg ?? DEFAULT_SINGLE_FINGER_CONFIG.openMaxDeg;
  const sfHoldMs = singleOpt?.holdMs ?? DEFAULT_SINGLE_FINGER_CONFIG.holdMs;
  const sfRepsPerSet = singleOpt?.repsPerSet ?? DEFAULT_SINGLE_FINGER_CONFIG.repsPerSet;
  const sfTargetSets = singleOpt?.targetSets ?? DEFAULT_SINGLE_FINGER_CONFIG.targetSets;
  const sfRestMs = singleOpt?.restMs;
  const sfMaxDurationMs = singleOpt?.maxDurationMs;
  const activeSingleConfig = useMemo<SingleFingerConfig>(
    () => ({
      targetFinger: sfTargetFinger,
      expectedHand: sfExpectedHand,
      flexTargetDeg: sfFlexTargetDeg,
      openMaxDeg: sfOpenMaxDeg,
      holdMs: sfHoldMs,
      repsPerSet: sfRepsPerSet,
      targetSets: sfTargetSets,
      restMs: sfRestMs,
      maxDurationMs: sfMaxDurationMs,
    }),
    [
      sfTargetFinger,
      sfExpectedHand,
      sfFlexTargetDeg,
      sfOpenMaxDeg,
      sfHoldMs,
      sfRepsPerSet,
      sfTargetSets,
      sfRestMs,
      sfMaxDurationMs,
    ]
  );
  const paused = options.paused;
  const subscribe = source.subscribe;
  const interruptions = useRef(0);
  const pinchConfig = useMemo(() => ({
    ...DEFAULT_PINCH_CONFIG, holdMs: options.pinchHoldMs ?? DEFAULT_PINCH_CONFIG.holdMs,
    maxDurationMs: options.pinchLimitMs, fingerTransitionPauseMs: 3200, wrongFingerGraceMs: 1200,
  }), [options.pinchHoldMs, options.pinchLimitMs]);
  const extensionRef = useRef(new ExtensionTracker(activeExtConfig));
  const singleRef = useRef(new SingleFingerTracker(activeSingleConfig));
  // 实机对指练习：单指满 3 次后停留 3.2 秒让换指语音播完，再切换下一指并再给 1.2 秒准备宽限期
  const pinchRef = useRef(
    new PinchTracker(pinchConfig)
  );
  const synergyRef = useRef(new SynergyEstimator());
  const smoothnessRef = useRef(new SmoothnessEstimator());
  const romRef = useRef(
    Array.from({ length: 5 }, () => new RollingSeries(ASSESS_WINDOW_MS))
  );
  const latestFrameRef = useRef<HandStateFrame | null>(null);
  const wrongHandStreakRef = useRef(0);
  const wrongHandRef = useRef(false);
  const dirtyRef = useRef(false);
  const feedbackIdRef = useRef(0);

  const [snapshot, setSnapshot] = useState<TrainingSnapshot>(() =>
    initialSnapshot(mode, activeSingleConfig.targetFinger)
  );
  const [feedback, setFeedback] = useState<TrainingFeedback | null>(null);

  const emitFeedback = useCallback((kind: FeedbackKind, finger: FourFinger | null = null, count = 0) => {
    const next: TrainingFeedback = { id: ++feedbackIdRef.current, kind, finger, count };
    setFeedback(next);
  }, []);

  const reset = useCallback(() => {
    const cfg = activeExtConfig;
    extensionRef.current = new ExtensionTracker(cfg);
    singleRef.current = new SingleFingerTracker(activeSingleConfig);
    if (mode === "single_finger" && sharedSingleSession) {
      sharedSingleSession.reset();
    }
    pinchRef.current = new PinchTracker(pinchConfig);
    interruptions.current = 0;
    synergyRef.current.reset();
    smoothnessRef.current.reset();
    romRef.current = Array.from(
      { length: 5 },
      () => new RollingSeries(ASSESS_WINDOW_MS)
    );
    latestFrameRef.current = null;
    wrongHandStreakRef.current = 0;
    wrongHandRef.current = false;
    dirtyRef.current = false;
    setSnapshot({
      ...initialSnapshot(mode, activeSingleConfig.targetFinger),
      repsPerSet:
        mode === "single_finger" ? activeSingleConfig.repsPerSet : cfg.repsPerSet,
      targetSets:
        mode === "single_finger" ? activeSingleConfig.targetSets : cfg.targetSets,
    });
  }, [mode, activeExtConfig, activeSingleConfig, sharedSingleSession, pinchConfig]);

  // 模式或目标手别切换即开始新一轮动作统计；但单指共享会话存在时只同步继承快照，绝不清空进度
  useEffect(() => {
    if (mode === "single_finger" && sharedSingleSession) {
      const s = sharedSingleSession.getSnapshot();
      const mappedPhase: ExtensionPhase =
        s.trackerPhase === "resting" ? "open" : s.trackerPhase;
      setSnapshot((prev) => ({
        ...prev,
        mode: "single_finger",
        phase: mappedPhase,
        isArmed: s.isArmed,
        reps: s.reps,
        sets: s.sets,
        totalReps: s.completedReps,
        repsPerSet: s.repsPerSet,
        targetSets: s.targetSets,
        progress: s.progress,
        done: s.done,
        singleFingerTarget: s.targetFinger,
        singleFingerReject: s.lastRejectReason,
        neighborCoupledReps: s.neighborCoupledReps,
        uncountedReasons: s.uncountedReasons,
        singleFingerRom: s.singleFingerRom,
      }));
      return;
    }
    reset();
  }, [reset, expectedHand, mode, sharedSingleSession]);

  useEffect(() => {
    if (paused) {
      extensionRef.current.interrupt();
      singleRef.current.interrupt();
      pinchRef.current.interrupt();
      setFeedback(null);
      dirtyRef.current = false;
      return;
    }
    let previousTs = 0;
    const unsubscribe = subscribe((frame) => {
      if (mode === "extension" && extensionRef.current.isDone) return;
      if (mode === "pinch" && (pinchRef.current.timedOut || pinchRef.current.rounds)) return;
      if (previousTs && frame.ts <= previousTs) return;
      if (previousTs && frame.ts - previousTs > 500) {
        interruptions.current++;
        extensionRef.current.interrupt();
        singleRef.current.interrupt();
        pinchRef.current.interrupt();
      }
      else if (previousTs && (!isFrameTrackable(frame) ||
        (expectedHand && frame.source !== "mock_glove" && frame.handedness !== expectedHand))) {
        if (latestFrameRef.current && isFrameTrackable(latestFrameRef.current) &&
            latestFrameRef.current.handedness === expectedHand) interruptions.current++;
      }
      previousTs = frame.ts;
      latestFrameRef.current = frame;
      if (!isFrameTrackable(frame)) {
        if (mode === "single_finger") sharedSingleSession?.pushFrame(frame);
        extensionRef.current.interrupt();
        singleRef.current.interrupt();
        pinchRef.current.interrupt();
        wrongHandStreakRef.current = 0;
        wrongHandRef.current = false;
        dirtyRef.current = true;
        return;
      }

      // 实时校验手别：伸出非目标手时暂停计次与评估采样，防止左右手数据串用
      const mismatch =
        expectedHand !== undefined &&
        frame.source !== "mock_glove" &&
        frame.handedness !== expectedHand;
      if (mismatch) {
        if (mode === "single_finger") sharedSingleSession?.pushFrame(frame);
        extensionRef.current.interrupt();
        singleRef.current.interrupt();
        pinchRef.current.interrupt();
        wrongHandStreakRef.current += 1;
        if (wrongHandStreakRef.current >= WRONG_HAND_DEBOUNCE_FRAMES) {
          wrongHandRef.current = true;
          dirtyRef.current = true;
          return;
        }
        return;
      } else {
        wrongHandStreakRef.current = 0;
        wrongHandRef.current = false;
      }

      const ts = frame.ts;
      if (mode === "extension" && extensionRef.current.isResting(ts)) {
        extensionRef.current.push(frame);
        dirtyRef.current = true;
        return;
      }
      frame.angles15.forEach((joints, finger) => {
        romRef.current[finger].push((joints[0] + joints[1] + joints[2]) / 3, ts);
      });
      synergyRef.current.push(
        mode === "extension"
          ? wholeHandSynergy(frame.angles15)
          : mode === "single_finger"
            ? Math.max(0, 1 - nonTargetFlexion(frame.angles15, singleRef.current.targetFinger) / 90)
            : pinchSynergy(frame.angles15, pinchRef.current.targetFinger)
      );
      smoothnessRef.current.push(
        mode === "single_finger"
          ? fingerMeanAngle(frame.angles15, singleRef.current.targetFinger)
          : handFlexion(frame.angles15),
        ts
      );

      if (mode === "extension") {
        extensionRef.current.push(frame).forEach((event) => {
          if (event.type === "ready") emitFeedback("ready");
          else if (event.type === "flexed") emitFeedback("flexed");
          else if (event.type === "rep") emitFeedback("rep", null, event.reps);
          else if (event.type === "set") emitFeedback("set", null, event.sets);
          else emitFeedback("done", null, event.totalReps);
        });
      } else if (mode === "single_finger") {
        if (sharedSingleSession) {
          const prevSets = sharedSingleSession.getSnapshot().sets;
          const gameEvents = sharedSingleSession.pushFrame(frame);
          const after = sharedSingleSession.getSnapshot();
          gameEvents.forEach((ev) => {
            if (ev.kind === "ready") emitFeedback("ready", after.targetFinger);
            else if (ev.kind === "flexed") emitFeedback("flexed", after.targetFinger);
            else if (ev.kind === "rep_valid")
              emitFeedback("rep", after.targetFinger, after.completedReps);
          });
          if (after.sets > prevSets) {
            emitFeedback("set", after.targetFinger, after.sets);
          }
          if (after.done) {
            emitFeedback("done", after.targetFinger, after.completedReps);
          }
        } else {
          singleRef.current.push(frame).forEach((event) => {
            if (event.type === "ready") emitFeedback("ready", singleRef.current.targetFinger);
            else if (event.type === "flexed") emitFeedback("flexed", singleRef.current.targetFinger);
            else if (event.type === "rep_valid")
              emitFeedback("rep", singleRef.current.targetFinger, event.totalReps);
            else if (event.type === "set") emitFeedback("set", singleRef.current.targetFinger, event.sets);
            else if (event.type === "done") emitFeedback("done", singleRef.current.targetFinger, event.totalReps);
          });
        }
      } else {
        pinchRef.current.push(frame).forEach((event) => {
          if (event.type === "pinch") emitFeedback("pinch", event.finger, event.count);
          else if (event.type === "fingerDone") emitFeedback("fingerDone", event.finger);
          else if (event.type === "roundDone") emitFeedback("roundDone", null, event.rounds);
          else if (event.type === "wrongFinger") emitFeedback("wrongPinchFinger", event.expected);
          else emitFeedback("relaxHint");
        });
      }
      dirtyRef.current = true;
    });
    return unsubscribe;
  }, [subscribe, mode, expectedHand, emitFeedback, paused, sharedSingleSession]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!dirtyRef.current) return;
      dirtyRef.current = false;
      const frame = latestFrameRef.current;
      const tracked = frame !== null && isFrameTrackable(frame);
      const extension = extensionRef.current;
      const single = singleRef.current;
      const sharedSnap =
        mode === "single_finger" && sharedSingleSession
          ? sharedSingleSession.getSnapshot()
          : null;
      const pinch = pinchRef.current;

      const fingerStatus: FingerStatus[] = ["green", "green", "green", "green", "green"];
      let statusReady = false;
      for (let finger = 0; finger < 5; finger += 1) {
        const rom = romRef.current[finger].span(ROM_MIN_SPAN_MS);
        if (rom === null) continue;
        statusReady = true;
        let ratio = rom / FINGER_REFERENCE_ROM_DEG[finger];
        const personal = baseline?.fingerRom[finger] ?? 0;
        // 取“相对参考满行程”与“相对个人基线”中较差者：基线偏弱的手指持续被标记
        if (personal > MIN_BASELINE_ROM_DEG) ratio = Math.min(ratio, rom / personal);
        fingerStatus[finger] = statusFromRatio(ratio);
      }

      const isSingle = mode === "single_finger";
      const rawSinglePhase = sharedSnap ? sharedSnap.trackerPhase : single.phase;
      const mappedSinglePhase: ExtensionPhase =
        rawSinglePhase === "resting" ? "open" : rawSinglePhase;

      setSnapshot({
        mode,
        tracked,
        wrongHand: tracked && wrongHandRef.current,
        detectedHand: tracked ? frame.handedness : "unknown",
        frameSource: tracked ? frame.source : null,
        phase: isSingle ? mappedSinglePhase : extension.phase,
        isArmed: isSingle ? (sharedSnap ? sharedSnap.isArmed : single.isArmed) : extension.isArmed,
        reps: isSingle ? (sharedSnap ? sharedSnap.reps : single.reps) : extension.reps,
        sets: isSingle ? (sharedSnap ? sharedSnap.sets : single.sets) : extension.sets,
        totalReps: isSingle
          ? sharedSnap
            ? sharedSnap.completedReps
            : single.totalReps
          : extension.totalReps,
        repsPerSet: isSingle
          ? sharedSnap
            ? sharedSnap.repsPerSet
            : activeSingleConfig.repsPerSet
          : activeExtConfig.repsPerSet,
        targetSets: isSingle
          ? sharedSnap
            ? sharedSnap.targetSets
            : activeSingleConfig.targetSets
          : activeExtConfig.targetSets,
        progress: isSingle
          ? sharedSnap
            ? sharedSnap.progress
            : single.progress
          : mode === "extension"
            ? extension.progress
            : pinch.targetProgress,
        activeMs: mode === "pinch" ? pinch.activeMs : extension.activeMs,
        restMs: mode === "extension" && frame ? extension.restRemaining(frame.ts) : 0,
        timedOut: mode === "pinch" ? pinch.timedOut : extension.timedOut,
        interruptions: interruptions.current,
        done: isSingle
          ? sharedSnap
            ? sharedSnap.done
            : single.isDone
          : mode === "extension"
            ? extension.isDone
            : pinch.timedOut || pinch.rounds >= 1,
        pinchTarget: pinch.targetFinger,
        pinchCounts: pinch.countsByFinger,
        pinchTouching: pinch.isTouching,
        pinchRatio:
          mode === "pinch" && tracked
            ? thumbTipDistanceRatio(frame.landmarks21, pinch.targetFinger)
            : null,
        pinchRounds: pinch.rounds,
        pinchTotal: pinch.totalReps,
        relaxHint:
          mode === "pinch" &&
          tracked &&
          nonTargetFlexion(frame.angles15, pinch.targetFinger) >
            DEFAULT_PINCH_CONFIG.relaxHintDeg,
        targetAngle: !tracked
          ? null
          : isSingle
            ? Math.round(
                fingerMeanAngle(
                  frame.angles15,
                  sharedSnap ? sharedSnap.targetFinger : single.targetFinger
                )
              )
            : mode === "pinch"
              ? Math.round(fingerMeanAngle(frame.angles15, pinch.targetFinger))
              : Math.round(handFlexion(frame.angles15)),
        synergy: tracked ? synergyRef.current.value : null,
        smoothness: tracked ? smoothnessRef.current.score : null,
        fingerStatus: [...fingerStatus] as unknown as FingerStatusTuple,
        statusReady,
        assessRom:
          assessment && extension.isDone
            ? ([0, 1, 2, 3, 4].map((finger) =>
                romRef.current[finger].span(ASSESS_MIN_SPAN_MS) ?? 0
              ) as number[])
            : null,
        singleFingerTarget: sharedSnap ? sharedSnap.targetFinger : single.targetFinger,
        singleFingerReject: isSingle
          ? sharedSnap
            ? sharedSnap.lastRejectReason
            : single.lastRejectReason
          : null,
        neighborCoupledReps: isSingle
          ? sharedSnap
            ? sharedSnap.neighborCoupledReps
            : single.neighborCoupledReps
          : 0,
        uncountedReasons: isSingle
          ? sharedSnap
            ? sharedSnap.uncountedReasons
            : single.uncountedReasons()
          : extension.uncountedReasons(),
        singleFingerRom: isSingle
          ? sharedSnap
            ? sharedSnap.singleFingerRom
            : single.fingerRomRange()
          : null,
      });
    }, UI_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [
    mode,
    focusFinger,
    baseline,
    assessment,
    activeExtConfig,
    activeSingleConfig.repsPerSet,
    activeSingleConfig.targetSets,
    sharedSingleSession,
  ]);

  const recordingAllowed = useCallback((ts: number) =>
    mode === "extension" ? !extensionRef.current.isResting(ts) :
    mode !== "pinch" || !pinchRef.current.transitioning, [mode]);
  return { snapshot, feedback, recordingAllowed, fingerPeaks: extensionRef.current.fingerPeaks, reset };
}

export type FingerBadge = { tone: "ok" | "weak" | "limited"; label: string };

/**
 * 顶部单指状态徽章。
 * 本次动作数据充足时按实时行程判定；否则回退到已保存的评估基线；都没有则返回 null（显示“评估中”）。
 */
export function buildFingerBadge(
  status: readonly FingerStatus[],
  statusReady: boolean,
  baseline: HandBaseline | null
): FingerBadge | null {
  if (statusReady) return summarizeFingerStatus(status);
  if (baseline && baseline.weakestFinger >= 0) {
    return summarizeFingerStatus(baseline.fingerStatus);
  }
  return null;
}

/** 训练是否达标的判定（针对食指~小指）：伸展看各指峰值屈曲角，对指看各指完成次数。 */
export function fingerAchieved(
  mode: TwinMode,
  finger: number,
  fingerPeaks: readonly number[],
  pinchCounts: readonly number[]
): boolean {
  return mode === "extension"
    ? fingerPeaks[finger] >= GUIDED_EXTENSION_CONFIG.flexTargetDeg * 0.8
    : pinchCounts[finger] >= DEFAULT_PINCH_CONFIG.repsPerFinger;
}
