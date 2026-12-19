/**
 * Visual single-finger active flexion/extension state machine (M8 / C81).
 *
 * Pure deterministic logic (no React/DOM dependency), reusable by both
 * guided training (`TwinTrainingPage`) and future M10 Table Tennis (`C101`).
 *
 * - Strictly excludes thumb; targets one of index(1), middle(2), ring(3), pinky(4).
 * - Breaks half-reps on occlusion, wrong hand, jitter spikes, or long frame gaps
 *   (NEVER stitches a half-rep across a tracking drop).
 * - Observes neighbor finger coupling without falsely rejecting valid target reps.
 * - Emits structured cycle events with `cycleId` and `activeMs`.
 */

import type { UncountedReasonItem } from "../features/experience/report/reportTypes";
import type { HandStateFrame, TrainingHand } from "../types/protocol";
import {
  assessSingleFingerFrame,
  type FourFinger,
  type SingleFingerFrameRejectReason,
} from "./fingerMetrics";

export interface SingleFingerConfig {
  targetFinger: FourFinger;
  expectedHand?: TrainingHand;
  flexTargetDeg: number;
  openMaxDeg: number;
  holdMs: number;
  repsPerSet: number;
  targetSets: number;
  restMs?: number;
  maxDurationMs?: number;
}

export const DEFAULT_SINGLE_FINGER_CONFIG: Omit<SingleFingerConfig, "targetFinger"> = {
  flexTargetDeg: 52,
  openMaxDeg: 26,
  holdMs: 220,
  repsPerSet: 5,
  targetSets: 1,
  restMs: 0,
  maxDurationMs: 0,
};

export type SingleFingerPhase = "open" | "flexing" | "flexed" | "extending" | "resting";

export type SingleFingerRejectReason =
  | SingleFingerFrameRejectReason
  | "wrong_hand"
  | "short_hold"
  | "resting_ignored";

export type SingleFingerEvent =
  | { type: "ready"; cycleId: number; activeMs: number }
  | { type: "flexed"; cycleId: number; activeMs: number; neighborCoupled: boolean }
  | { type: "returned"; cycleId: number; activeMs: number }
  | {
      type: "rep_valid";
      cycleId: number;
      reps: number;
      sets: number;
      totalReps: number;
      activeMs: number;
      neighborCoupled: boolean;
    }
  | { type: "set"; sets: number; activeMs: number }
  | { type: "done"; sets: number; totalReps: number; activeMs: number }
  | { type: "tracking_lost"; reason: SingleFingerRejectReason; activeMs: number }
  | { type: "rejected"; reason: SingleFingerRejectReason; activeMs: number };

const REJECT_LABELS: Readonly<Record<SingleFingerRejectReason, string>> = {
  low_confidence: "追踪置信度偏低",
  occluded: "目标指被遮挡或出框",
  frame_gap: "画面中断重置半次",
  jitter: "角度跳变抖动",
  wrong_hand: "检测到非目标手",
  short_hold: "保持时间不足",
  resting_ignored: "组间休息中动作",
};

export class SingleFingerTracker {
  private readonly config: SingleFingerConfig;
  private phaseValue: SingleFingerPhase = "flexing";
  private armed = false;
  private reachedFlex = false;
  private cycleNeighborCoupled = false;
  private candidate: "open" | "flex" | null = null;
  private candidateSinceMs = 0;
  private prevUsableFrame: HandStateFrame | null = null;
  private lastTsMs: number | null = null;
  private activeMsValue = 0;
  private restUntilMs: number | null = null;
  private done = false;
  private cycleIdCounter = 1;
  private repsValue = 0;
  private setsValue = 0;
  private totalRepsValue = 0;
  private neighborCoupledRepsValue = 0;
  private minObservedDeg = Number.POSITIVE_INFINITY;
  private maxObservedDeg = Number.NEGATIVE_INFINITY;
  private lastRejectReasonValue: SingleFingerRejectReason | null = null;

  private readonly rejectedCounts: Record<SingleFingerRejectReason, number> = {
    low_confidence: 0,
    occluded: 0,
    frame_gap: 0,
    jitter: 0,
    wrong_hand: 0,
    short_hold: 0,
    resting_ignored: 0,
  };

  constructor(config: SingleFingerConfig) {
    this.config = config;
  }

  get targetFinger(): FourFinger {
    return this.config.targetFinger;
  }

  get phase(): SingleFingerPhase {
    return this.phaseValue;
  }

  get isArmed(): boolean {
    return this.armed;
  }

  get isDone(): boolean {
    return this.done;
  }

  get reps(): number {
    return this.repsValue;
  }

  get sets(): number {
    return this.setsValue;
  }

  get totalReps(): number {
    return this.totalRepsValue;
  }

  get activeMs(): number {
    return this.activeMsValue;
  }

  get neighborCoupledReps(): number {
    return this.neighborCoupledRepsValue;
  }

  get lastRejectReason(): SingleFingerRejectReason | null {
    return this.lastRejectReasonValue;
  }

  get progress(): number {
    const total = this.config.repsPerSet * this.config.targetSets;
    if (total <= 0) return 0;
    return Math.min(1, this.totalRepsValue / total);
  }

  fingerRomRange(): { minOpenDeg: number; maxFlexDeg: number } | null {
    if (!Number.isFinite(this.minObservedDeg) || !Number.isFinite(this.maxObservedDeg)) {
      return null;
    }
    return {
      minOpenDeg: this.minObservedDeg,
      maxFlexDeg: this.maxObservedDeg,
    };
  }

  uncountedReasons(): UncountedReasonItem[] {
    const items: UncountedReasonItem[] = [];
    for (const key of Object.keys(this.rejectedCounts) as SingleFingerRejectReason[]) {
      const count = this.rejectedCounts[key];
      if (count > 0) {
        items.push({ code: key, label: REJECT_LABELS[key], count });
      }
    }
    return items;
  }

  interrupt(): void {
    this.armed = false;
    this.reachedFlex = false;
    this.cycleNeighborCoupled = false;
    this.candidate = null;
    this.prevUsableFrame = null;
    this.lastTsMs = null;
    this.phaseValue = "flexing";
  }

  reset(): void {
    this.interrupt();
    this.activeMsValue = 0;
    this.restUntilMs = null;
    this.done = false;
    this.cycleIdCounter = 1;
    this.repsValue = 0;
    this.setsValue = 0;
    this.totalRepsValue = 0;
    this.neighborCoupledRepsValue = 0;
    this.minObservedDeg = Number.POSITIVE_INFINITY;
    this.maxObservedDeg = Number.NEGATIVE_INFINITY;
    this.lastRejectReasonValue = null;
    (Object.keys(this.rejectedCounts) as SingleFingerRejectReason[]).forEach((k) => {
      this.rejectedCounts[k] = 0;
    });
  }

  private breakHalfRep(reason: SingleFingerRejectReason, recordLost: boolean): SingleFingerEvent[] {
    this.lastRejectReasonValue = reason;
    const hadProgress = this.reachedFlex || this.candidate !== null || this.armed;
    if (this.reachedFlex || recordLost) {
      this.rejectedCounts[reason] += 1;
    }
    this.reachedFlex = false;
    this.cycleNeighborCoupled = false;
    this.candidate = null;
    this.armed = false;
    this.prevUsableFrame = null;
    this.lastTsMs = null;
    this.phaseValue = "flexing";

    if (hadProgress) {
      return [
        { type: "tracking_lost", reason, activeMs: this.activeMsValue },
      ];
    }
    return [];
  }

  push(frame: HandStateFrame): SingleFingerEvent[] {
    if (this.done) return [];

    // 错手检测：若指定手别且当前非仿真流，立即中断半次
    if (
      this.config.expectedHand &&
      frame.source !== "mock_glove" &&
      (frame.handedness === "left" || frame.handedness === "right") &&
      frame.handedness !== this.config.expectedHand
    ) {
      return this.breakHalfRep("wrong_hand", true);
    }

    const check = assessSingleFingerFrame(
      frame,
      this.prevUsableFrame,
      this.config.targetFinger
    );
    if (!check.usable) {
      // frame_gap 需要清掉半次后允许当前帧作为新起点重新就位
      const events = this.breakHalfRep(check.reason, true);
      if (check.reason === "frame_gap") {
        this.prevUsableFrame = frame;
        this.lastTsMs = frame.ts;
      }
      return events;
    }

    this.lastRejectReasonValue = null;
    const now = frame.ts;
    if (this.lastTsMs !== null && now > this.lastTsMs) {
      this.activeMsValue += Math.min(500, now - this.lastTsMs);
    }
    this.lastTsMs = now;
    this.prevUsableFrame = frame;

    if (check.targetAngleDeg < this.minObservedDeg) {
      this.minObservedDeg = check.targetAngleDeg;
    }
    if (check.targetAngleDeg > this.maxObservedDeg) {
      this.maxObservedDeg = check.targetAngleDeg;
    }

    if (
      this.config.maxDurationMs &&
      this.config.maxDurationMs > 0 &&
      this.activeMsValue >= this.config.maxDurationMs
    ) {
      this.done = true;
      return [
        {
          type: "done",
          sets: this.setsValue,
          totalReps: this.totalRepsValue,
          activeMs: this.activeMsValue,
        },
      ];
    }

    const target: "open" | "flex" | null =
      check.targetAngleDeg <= this.config.openMaxDeg
        ? "open"
        : check.targetAngleDeg >= this.config.flexTargetDeg
          ? "flex"
          : null;

    // 组间休息窗口
    if (this.restUntilMs !== null && now < this.restUntilMs) {
      this.phaseValue = "resting";
      if (target === "flex" && this.candidate !== "flex") {
        this.rejectedCounts.resting_ignored += 1;
        this.candidate = target;
        this.candidateSinceMs = now;
        return [{ type: "rejected", reason: "resting_ignored", activeMs: this.activeMsValue }];
      }
      this.candidate = target;
      this.candidateSinceMs = now;
      return [];
    }
    if (this.restUntilMs !== null && now >= this.restUntilMs) {
      this.restUntilMs = null;
      this.phaseValue = "open";
    }

    const events: SingleFingerEvent[] = [];
    if (target !== this.candidate) {
      if (
        this.armed &&
        this.candidate === "flex" &&
        !this.reachedFlex &&
        now - this.candidateSinceMs < this.config.holdMs
      ) {
        this.rejectedCounts.short_hold += 1;
        events.push({ type: "rejected", reason: "short_hold", activeMs: this.activeMsValue });
      }
      this.candidate = target;
      this.candidateSinceMs = now;
    }

    if (target === null || now - this.candidateSinceMs < this.config.holdMs) {
      if (target === null) {
        this.phaseValue = this.reachedFlex ? "extending" : "flexing";
      }
      return events;
    }

    if (!this.armed && target === "open") {
      this.armed = true;
      this.phaseValue = "open";
      events.push({
        type: "ready",
        cycleId: this.cycleIdCounter,
        activeMs: this.activeMsValue,
      });
      return events;
    }
    if (!this.armed) return events;

    if (target === "flex" && !this.reachedFlex) {
      this.reachedFlex = true;
      this.cycleNeighborCoupled = check.neighborCoupled;
      this.phaseValue = "flexed";
      events.push({
        type: "flexed",
        cycleId: this.cycleIdCounter,
        activeMs: this.activeMsValue,
        neighborCoupled: check.neighborCoupled,
      });
      return events;
    }

    if (target === "open" && this.reachedFlex) {
      const cycleId = this.cycleIdCounter;
      this.cycleIdCounter += 1;
      const coupled = this.cycleNeighborCoupled || check.neighborCoupled;
      if (coupled) this.neighborCoupledRepsValue += 1;

      this.reachedFlex = false;
      this.cycleNeighborCoupled = false;
      this.phaseValue = "open";
      this.repsValue += 1;
      this.totalRepsValue += 1;

      events.push({ type: "returned", cycleId, activeMs: this.activeMsValue });
      events.push({
        type: "rep_valid",
        cycleId,
        reps: this.repsValue,
        sets: this.setsValue,
        totalReps: this.totalRepsValue,
        activeMs: this.activeMsValue,
        neighborCoupled: coupled,
      });

      if (this.repsValue >= this.config.repsPerSet) {
        this.repsValue = 0;
        this.setsValue += 1;
        events.push({ type: "set", sets: this.setsValue, activeMs: this.activeMsValue });
        if (this.setsValue >= this.config.targetSets) {
          this.done = true;
          events.push({
            type: "done",
            sets: this.setsValue,
            totalReps: this.totalRepsValue,
            activeMs: this.activeMsValue,
          });
        } else if (this.config.restMs && this.config.restMs > 0) {
          this.restUntilMs = now + this.config.restMs;
          this.phaseValue = "resting";
        }
      }
      return events;
    }

    this.phaseValue = target === "open" ? "open" : "flexed";
    return events;
  }
}
