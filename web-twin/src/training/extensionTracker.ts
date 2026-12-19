/**
 * 五指伸展训练状态机（纯逻辑，无 React 依赖）：
 * 整手“张开 -> 握拳 -> 张开”为一个有效伸展次数，握拳与张开各自需保持一段时间，
 * 用双阈值迟滞避免临界抖动误计数。
 */

import type { HandStateFrame } from "../types/protocol";
import { handFlexion, isFrameTrackable } from "./fingerMetrics";

export interface ExtensionConfig {
  /** 握拳达标阈值（度，整手屈曲度）。 */
  flexTargetDeg: number;
  /** 完全张开阈值（度）。 */
  openMaxDeg: number;
  /** 各阶段需保持的时长（毫秒）。 */
  holdMs: number;
  /** 每组次数。 */
  repsPerSet: number;
  /** 目标组数。 */
  targetSets: number;
}

/** M2 默认处方：考虑单目握拳时末节（DIP）轻度遮挡对三关节均值的拉低，55° 对应可靠握拳。 */
export const DEFAULT_EXTENSION_CONFIG: ExtensionConfig = {
  flexTargetDeg: 55,
  openMaxDeg: 28,
  holdMs: 220,
  repsPerSet: 10,
  targetSets: 3,
};

/** 手部评估采集用的放宽配置：只需完成 3 次握拳-张开即可估算行程。 */
export const ASSESSMENT_EXTENSION_CONFIG: ExtensionConfig = {
  flexTargetDeg: 48,
  openMaxDeg: 30,
  holdMs: 200,
  repsPerSet: 3,
  targetSets: 1,
};

/** 统一三步训练链路第 1 步（五指伸展 3 次，同时自动更新五指活动度基线）。 */
export const GUIDED_EXTENSION_CONFIG: ExtensionConfig = {
  flexTargetDeg: 50,
  openMaxDeg: 30,
  holdMs: 200,
  repsPerSet: 3,
  targetSets: 1,
};

export type ExtensionPhase = "open" | "flexing" | "flexed" | "extending";

export type ExtensionEvent =
  | { type: "ready" }
  | { type: "flexed" }
  | { type: "rep"; reps: number; sets: number }
  | { type: "set"; sets: number }
  | { type: "done"; sets: number; totalReps: number };

export class ExtensionTracker {
  private readonly config: ExtensionConfig;
  private phaseValue: ExtensionPhase = "flexing";
  private armed = false;
  private reachedFlex = false;
  private candidate: "open" | "flex" | null = null;
  private candidateSinceMs = 0;
  private lostSinceMs: number | null = null;
  private done = false;

  private repsValue = 0;
  private setsValue = 0;
  private totalRepsValue = 0;
  /** 本次训练中各指达到过的最大平均屈曲角，用于收尾时的达标手指摘要。 */
  private readonly fingerPeak = [0, 0, 0, 0, 0];

  constructor(config: ExtensionConfig = DEFAULT_EXTENSION_CONFIG) {
    this.config = config;
  }

  get phase(): ExtensionPhase {
    return this.phaseValue;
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

  get isArmed(): boolean {
    return this.armed;
  }

  get isDone(): boolean {
    return this.done;
  }

  get fingerPeaks(): readonly number[] {
    return this.fingerPeak;
  }

  /** 组内进度 0~1；全部组完成时为 1。 */
  get progress(): number {
    const totalTarget = this.config.repsPerSet * this.config.targetSets;
    if (totalTarget <= 0) return 0;
    return Math.min(
      1,
      (this.setsValue * this.config.repsPerSet + this.repsValue) / totalTarget
    );
  }

  interrupt(): void {
    this.armed = false;
    this.phaseValue = "flexing";
    this.candidate = null;
    this.reachedFlex = false;
    this.lostSinceMs = null;
  }

  reset(): void {
    this.phaseValue = "flexing";
    this.armed = false;
    this.reachedFlex = false;
    this.candidate = null;
    this.lostSinceMs = null;
    this.done = false;
    this.repsValue = 0;
    this.setsValue = 0;
    this.totalRepsValue = 0;
    this.fingerPeak.fill(0);
  }

  /** 逐帧推进，返回这一帧触发的事件（可能为空）。 */
  push(frame: HandStateFrame): ExtensionEvent[] {
    if (this.done) return [];
    if (!isFrameTrackable(frame)) {
      this.handleTrackingLost(frame.ts);
      return [];
    }
    this.lostSinceMs = null;

    const now = frame.ts;
    frame.angles15.forEach((joints, finger) => {
      const mean = (joints[0] + joints[1] + joints[2]) / 3;
      if (mean > this.fingerPeak[finger]) this.fingerPeak[finger] = mean;
    });

    const value = handFlexion(frame.angles15);
    const events: ExtensionEvent[] = [];
    const target: "open" | "flex" | null = value <= this.config.openMaxDeg
      ? "open"
      : value >= this.config.flexTargetDeg
        ? "flex"
        : null;

    if (target !== this.candidate) {
      this.candidate = target;
      this.candidateSinceMs = now;
    }
    if (target === null || now - this.candidateSinceMs < this.config.holdMs) {
      // 处于迟滞带内：仅更新过渡阶段，不产生事件
      if (target === null) {
        this.phaseValue = this.reachedFlex ? "extending" : "flexing";
      }
      return events;
    }

    if (!this.armed && target === "open") {
      // 首次确认完全张开，开始计数
      this.armed = true;
      this.phaseValue = "open";
      events.push({ type: "ready" });
      return events;
    }
    if (!this.armed) return events;

    if (target === "flex" && !this.reachedFlex) {
      this.reachedFlex = true;
      this.phaseValue = "flexed";
      events.push({ type: "flexed" });
      return events;
    }
    if (target === "open" && this.reachedFlex) {
      this.reachedFlex = false;
      this.phaseValue = "open";
      this.repsValue += 1;
      this.totalRepsValue += 1;
      events.push({ type: "rep", reps: this.repsValue, sets: this.setsValue });
      if (this.repsValue >= this.config.repsPerSet) {
        this.repsValue = 0;
        this.setsValue += 1;
        events.push({ type: "set", sets: this.setsValue });
        if (this.setsValue >= this.config.targetSets) {
          this.done = true;
          events.push({
            type: "done",
            sets: this.setsValue,
            totalReps: this.totalRepsValue,
          });
        }
      }
      return events;
    }
    // 稳定保持的状态：张开保持 open，握拳保持 flexed
    this.phaseValue = target === "open" ? "open" : "flexed";
    return events;
  }

  /** 追踪丢失超过保持时长则清空未完成的阶段，避免跨丢失拼接动作。 */
  private handleTrackingLost(ts: number): void {
    if (this.lostSinceMs === null) this.lostSinceMs = ts;
    if (ts - this.lostSinceMs < this.config.holdMs) return;
    this.candidate = null;
    this.reachedFlex = false;
    this.phaseValue = this.armed ? "open" : "flexing";
  }
}

/** Freeze parameters at session start. Never use an adopted target for calibration. */
export function resolveExtensionConfig(
  assessment: boolean,
  plan: Pick<import("../types/protocol").RehabPrescription, "targetFlexionDeg" | "holdMs" | "planSummary" | "userConfirmed"> | null
): ExtensionConfig {
  if (assessment) return ASSESSMENT_EXTENSION_CONFIG;
  if (!plan?.userConfirmed || !Number.isFinite(plan.targetFlexionDeg) || !Number.isFinite(plan.holdMs)) {
    return GUIDED_EXTENSION_CONFIG;
  }
  const flexTargetDeg = Math.max(20, Math.min(90, plan.targetFlexionDeg));
  return {
    ...GUIDED_EXTENSION_CONFIG, flexTargetDeg,
    openMaxDeg: Math.min(GUIDED_EXTENSION_CONFIG.openMaxDeg, flexTargetDeg - 8),
    holdMs: Math.max(200, Math.min(3000, plan.holdMs)),
    targetSets: Math.min(5, Math.max(1, Math.round(plan.planSummary?.cycles || 1))),
  };
}
