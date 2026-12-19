/**
 * M10 · C101 共享单指训练会话管理器（纯确定性核心，无 React/DOM 依赖）。
 *
 * - 直接复用 M8 的 `SingleFingerTracker` 状态机与结构化事件，不重复实现计次逻辑；
 * - 支持「单指模型跟练 (`guided`)」与「指尖乒乓 (`table_tennis`)」无缝切换，
 *   沿用同一任务的 sessionId、已完成次数、有效时长、录制帧、未计原因与风险暂停状态；
 * - 每个 `cycleId` 只计一次有效动作，重复 `eventId` 幂等忽略；
 * - 仅记录游戏表现（命中 / 漏接 / 取消），漏接绝不扣减有效训练次数，也不追加任务量；
 * - 苹果果园（整手抓放）绝不接入此单指会话。
 */

import type { UncountedReasonItem } from "../features/experience/report/reportTypes";
import type {
  GameEvent,
  GameOutcome,
  Phase,
  TrainingView,
} from "../types/experience";
import type { HandStateFrame, TrainingHand } from "../types/protocol";
import { fingerMeanAngle, isFrameTrackable, type FourFinger } from "./fingerMetrics";
import {
  DEFAULT_SINGLE_FINGER_CONFIG,
  SingleFingerTracker,
  type SingleFingerConfig,
  type SingleFingerRejectReason,
} from "./singleFingerTracker";

export type SingleFingerViewKind = "guided" | "table_tennis";

const MAX_RECORDED_FRAMES = 900;
const RECORD_INTERVAL_MS = 65;

export interface SharedSingleFingerSnapshot {
  sessionId: string;
  taskId: string;
  revision: number;
  userId: string;
  hand: TrainingHand;
  targetFinger: FourFinger;
  activeView: SingleFingerViewKind;
  phase: Phase;
  paused: boolean;
  safetyLocked: boolean;
  done: boolean;
  tracked: boolean;
  wrongHand: boolean;
  isArmed: boolean;
  trackerPhase: "open" | "flexing" | "flexed" | "extending" | "resting";
  targetAngle: number | null;
  flexTargetDeg: number;
  openMaxDeg: number;
  reps: number;
  sets: number;
  completedReps: number;
  targetReps: number;
  repsPerSet: number;
  targetSets: number;
  progress: number;
  activeMs: number;
  hitCount: number;
  missCount: number;
  lastEvent: GameEvent | null;
  lastRejectReason: SingleFingerRejectReason | null;
  neighborCoupledReps: number;
  uncountedReasons: UncountedReasonItem[];
  singleFingerRom: { minOpenDeg: number; maxFlexDeg: number } | null;
  recordedFrameCount: number;
}

export interface SharedSingleFingerInit {
  userId: string;
  hand: TrainingHand;
  config: SingleFingerConfig;
  initialView?: SingleFingerViewKind;
  sessionId?: string;
  taskId?: string;
}

type SessionListener = (snapshot: SharedSingleFingerSnapshot) => void;

export class SharedSingleFingerSession {
  readonly sessionId: string;
  readonly taskId: string;
  readonly userId: string;
  readonly hand: TrainingHand;
  readonly config: SingleFingerConfig;

  private tracker: SingleFingerTracker;
  private revisionValue = 1;
  private activeViewValue: SingleFingerViewKind;
  private phaseValue: Phase = "idle";
  private pausedValue = false;
  private safetyLockedValue = false;
  private endedValue = false;
  private trackedValue = false;
  private wrongHandValue = false;
  private targetAngleValue: number | null = null;
  private eventSeq = 0;
  private lastEventValue: GameEvent | null = null;
  private readonly countedCycleIds = new Set<number>();
  private readonly processedEventIds = new Set<string>();
  private readonly outcomesByCycle = new Map<string, GameOutcome>();
  private readonly recordedFrames: HandStateFrame[] = [];
  private lastRecordTs = 0;
  private readonly listeners = new Set<SessionListener>();

  constructor(init: SharedSingleFingerInit) {
    const now = Date.now();
    this.sessionId =
      init.sessionId ??
      `sf_${init.hand}_f${init.config.targetFinger}_${now}_${Math.random().toString(36).slice(2, 6)}`;
    this.taskId =
      init.taskId ?? `task_sf_${init.hand}_f${init.config.targetFinger}`;
    this.userId = init.userId;
    this.hand = init.hand;
    this.config = {
      ...DEFAULT_SINGLE_FINGER_CONFIG,
      ...init.config,
      expectedHand: init.config.expectedHand ?? init.hand,
    };
    this.activeViewValue = init.initialView ?? "guided";
    this.tracker = new SingleFingerTracker(this.config);
  }

  get targetFinger(): FourFinger {
    return this.config.targetFinger;
  }

  get activeView(): SingleFingerViewKind {
    return this.activeViewValue;
  }

  get revision(): number {
    return this.revisionValue;
  }

  get frames(): readonly HandStateFrame[] {
    return this.recordedFrames;
  }

  subscribe(listener: SessionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  private makeEvent(
    kind: GameEvent["kind"],
    cycleId: number | string
  ): GameEvent {
    this.eventSeq += 1;
    const ev: GameEvent = {
      sessionId: this.sessionId,
      taskId: this.taskId,
      eventId: `${this.sessionId}_ev_${this.eventSeq}`,
      cycleId: typeof cycleId === "number" ? `c_${cycleId}` : cycleId,
      activeMs: this.tracker.activeMs,
      kind,
    };
    this.lastEventValue = ev;
    return ev;
  }

  /**
   * 推入一帧手部数据，驱动单指状态机并返回结构化游戏事件。
   * 暂停、风险暂停或已结束时严格冻结：不前进时钟、不计次、不录帧。
   */
  pushFrame(frame: HandStateFrame): GameEvent[] {
    if (this.pausedValue || this.safetyLockedValue || this.endedValue || this.tracker.isDone) {
      return [];
    }

    if (!isFrameTrackable(frame)) {
      const wasTracked = this.trackedValue;
      this.trackedValue = false;
      this.wrongHandValue = false;
      this.targetAngleValue = null;
      if (wasTracked) this.tracker.push(frame);
      if (wasTracked) {
        this.phaseValue = "tracking_lost";
        const lostEv = this.makeEvent("tracking_lost", "lost");
        this.emit();
        return [lostEv];
      }
      return [];
    }

    const mismatch =
      frame.source !== "mock_glove" &&
      (frame.handedness === "left" || frame.handedness === "right") &&
      frame.handedness !== this.hand;

    if (mismatch) {
      this.trackedValue = true;
      this.wrongHandValue = true;
      this.targetAngleValue = null;
      const trackerEvents = this.tracker.push(frame);
      this.phaseValue = "tracking_lost";
      const out: GameEvent[] = [];
      if (trackerEvents.some((e) => e.type === "tracking_lost")) {
        out.push(this.makeEvent("tracking_lost", "wrong_hand"));
      }
      this.emit();
      return out;
    }

    this.trackedValue = true;
    this.wrongHandValue = false;
    this.targetAngleValue = Math.round(
      fingerMeanAngle(frame.angles15, this.config.targetFinger)
    );

    if (
      frame.ts - this.lastRecordTs >= RECORD_INTERVAL_MS &&
      this.recordedFrames.length < MAX_RECORDED_FRAMES
    ) {
      this.lastRecordTs = frame.ts;
      this.recordedFrames.push(frame);
    }

    const rawEvents = this.tracker.push(frame);
    const gameEvents: GameEvent[] = [];

    for (const ev of rawEvents) {
      if (ev.type === "ready") {
        this.phaseValue = "ready";
        gameEvents.push(this.makeEvent("ready", ev.cycleId));
      } else if (ev.type === "flexed") {
        this.phaseValue = "running";
        gameEvents.push(this.makeEvent("flexed", ev.cycleId));
      } else if (ev.type === "returned") {
        this.phaseValue = "running";
        gameEvents.push(this.makeEvent("returned", ev.cycleId));
      } else if (ev.type === "rep_valid") {
        // 每个 cycleId 严格只记一次有效次数
        if (!this.countedCycleIds.has(ev.cycleId)) {
          this.countedCycleIds.add(ev.cycleId);
          this.phaseValue = this.tracker.phase === "resting" ? "resting" : "running";
          gameEvents.push(this.makeEvent("rep_valid", ev.cycleId));
        }
      } else if (ev.type === "tracking_lost") {
        this.phaseValue = "tracking_lost";
        gameEvents.push(this.makeEvent("tracking_lost", ev.reason));
      } else if (ev.type === "done") {
        this.phaseValue = "ended";
        this.endedValue = true;
      }
    }

    if (
      gameEvents.length === 0 &&
      (this.phaseValue === "idle" || this.phaseValue === "tracking_lost")
    ) {
      this.phaseValue = this.tracker.isArmed ? "running" : "ready";
    }

    this.emit();
    return gameEvents;
  }

  /**
   * 外部事件重放校验（用于契约验证：重复 eventId 绝不重复计次或派发）。
   */
  ingestExternalEventOnce(event: GameEvent): boolean {
    if (event.sessionId !== this.sessionId) return false;
    if (this.processedEventIds.has(event.eventId)) return false;
    this.processedEventIds.add(event.eventId);
    this.lastEventValue = event;
    return true;
  }

  /**
   * 记录来自游戏表现层的结果（命中/漏接/取消）：
   * 按 cycleId 去重，且绝不修改已完成训练次数、目标量或有效时长。
   */
  recordGameOutcome(outcome: GameOutcome): boolean {
    if (outcome.sessionId !== this.sessionId) return false;
    if (this.outcomesByCycle.has(outcome.cycleId)) return false;
    this.outcomesByCycle.set(outcome.cycleId, outcome);
    this.emit();
    return true;
  }

  /**
   * 暂停当前会话（含普通暂停与风险暂停）。
   * 立即中断半次动作、冻结有效时钟并发出 frozen 事件。
   */
  pause(risk: boolean): GameEvent {
    this.tracker.interrupt();
    this.pausedValue = true;
    if (risk) {
      this.safetyLockedValue = true;
      this.phaseValue = "safety_paused";
    } else if (!this.safetyLockedValue) {
      this.phaseValue = "paused";
    }
    this.revisionValue += 1;
    const ev = this.makeEvent("frozen", risk ? "safety_paused" : "paused");
    this.emit();
    return ev;
  }

  /**
   * 请求恢复训练：风险暂停锁定或已结束时严格拒绝恢复。
   */
  resume(): boolean {
    if (this.safetyLockedValue || this.endedValue || this.tracker.isDone) {
      return false;
    }
    if (!this.pausedValue) return true;
    this.pausedValue = false;
    this.phaseValue = this.trackedValue ? "ready" : "idle";
    this.revisionValue += 1;
    this.emit();
    return true;
  }

  /**
   * 在「单指模型跟练」与「指尖乒乓」间无缝切换：
   * 完整保留已完成次数、有效时长、录制帧、未计原因与风险暂停锁。
   */
  switchView(nextView: SingleFingerViewKind): GameEvent {
    this.activeViewValue = nextView;
    this.revisionValue += 1;
    const ev = this.makeEvent(
      this.pausedValue || this.safetyLockedValue ? "frozen" : "reset",
      `switch_${nextView}_${this.revisionValue}`
    );
    this.emit();
    return ev;
  }

  /** 重置整个会话（仅用于用户明确确认「重新开始」）。 */
  reset(): void {
    if (this.safetyLockedValue) return;
    this.tracker.reset();
    this.countedCycleIds.clear();
    this.processedEventIds.clear();
    this.outcomesByCycle.clear();
    this.recordedFrames.length = 0;
    this.lastRecordTs = 0;
    this.pausedValue = false;
    this.safetyLockedValue = false;
    this.endedValue = false;
    this.trackedValue = false;
    this.wrongHandValue = false;
    this.targetAngleValue = null;
    this.phaseValue = "idle";
    this.lastEventValue = null;
    this.revisionValue += 1;
    this.emit();
  }

  end(): void {
    this.tracker.interrupt();
    this.endedValue = true;
    this.phaseValue = "ended";
    this.revisionValue += 1;
    this.emit();
  }

  getSnapshot(): SharedSingleFingerSnapshot {
    let hitCount = 0;
    let missCount = 0;
    this.outcomesByCycle.forEach((o) => {
      if (o.outcome === "hit") hitCount += 1;
      else if (o.outcome === "miss") missCount += 1;
    });

    const targetReps = this.config.repsPerSet * this.config.targetSets;
    return {
      sessionId: this.sessionId,
      taskId: this.taskId,
      revision: this.revisionValue,
      userId: this.userId,
      hand: this.hand,
      targetFinger: this.config.targetFinger,
      activeView: this.activeViewValue,
      phase: this.phaseValue,
      paused: this.pausedValue,
      safetyLocked: this.safetyLockedValue,
      done: this.tracker.isDone || this.endedValue,
      tracked: this.trackedValue,
      wrongHand: this.wrongHandValue,
      isArmed: this.tracker.isArmed,
      trackerPhase: this.tracker.phase,
      targetAngle: this.targetAngleValue,
      flexTargetDeg: this.config.flexTargetDeg,
      openMaxDeg: this.config.openMaxDeg,
      reps: this.tracker.reps,
      sets: this.tracker.sets,
      completedReps: this.countedCycleIds.size,
      targetReps,
      repsPerSet: this.config.repsPerSet,
      targetSets: this.config.targetSets,
      progress: targetReps > 0 ? Math.min(1, this.countedCycleIds.size / targetReps) : 0,
      activeMs: this.tracker.activeMs,
      hitCount,
      missCount,
      lastEvent: this.lastEventValue,
      lastRejectReason: this.tracker.lastRejectReason,
      neighborCoupledReps: this.tracker.neighborCoupledReps,
      uncountedReasons: this.tracker.uncountedReasons(),
      singleFingerRom: this.tracker.fingerRomRange(),
      recordedFrameCount: this.recordedFrames.length,
    };
  }

  /** 输出与 `types/experience.ts` 兼容的只读 `TrainingView` 快照。 */
  toTrainingView(params: {
    sourceLabel: string;
    hint: string;
    goalLabel: string | null;
    engine: TrainingView["engine"];
    voice: TrainingView["voice"];
  }): TrainingView {
    const snap = this.getSnapshot();
    const allowed: TrainingView["allowed"] = snap.safetyLocked
      ? ["end", "feedback"]
      : snap.paused
        ? ["request_resume", "end", "change_view"]
        : ["pause", "end", "mute", "unmute", "change_view", "feedback"];

    return {
      sessionId: snap.sessionId,
      revision: snap.revision,
      hand: snap.hand,
      finger: snap.targetFinger,
      view: snap.activeView,
      phase: snap.phase,
      sourceLabel: params.sourceLabel,
      hint: params.hint,
      goalLabel: params.goalLabel,
      completedReps: snap.completedReps,
      targetReps: snap.targetReps,
      remainingMs:
        this.config.maxDurationMs && this.config.maxDurationMs > 0
          ? Math.max(0, this.config.maxDurationMs - snap.activeMs)
          : null,
      tracking: !snap.tracked
        ? "lost"
        : snap.wrongHand
          ? "wrong_hand"
          : "ready",
      engine: params.engine,
      voice: params.voice,
      allowed,
    };
  }
}

// ---------- 会话级全局注册表（支持路由切换时跨页面无缝继承） ----------

let activeSession: SharedSingleFingerSession | null = null;

/**
 * 获取或创建当前用户的共享单指会话：
 * - 若已有相同账号、同手别、同目标指且未结束的会话，直接复用并切换 `activeView`；
 * - 若切换了账号、手别、目标指或原会话已结束，则安全释放并新建会话。
 */
export function acquireSharedSingleFingerSession(
  init: SharedSingleFingerInit
): SharedSingleFingerSession {
  const nextView = init.initialView ?? "guided";
  if (
    activeSession &&
    activeSession.userId === init.userId &&
    activeSession.hand === init.hand &&
    activeSession.targetFinger === init.config.targetFinger &&
    !activeSession.getSnapshot().done
  ) {
    if (activeSession.activeView !== nextView) {
      activeSession.switchView(nextView);
    }
    return activeSession;
  }

  activeSession = new SharedSingleFingerSession(init);
  return activeSession;
}

export function getActiveSharedSingleFingerSession(): SharedSingleFingerSession | null {
  return activeSession;
}

export function clearSharedSingleFingerSession(): void {
  activeSession = null;
}
