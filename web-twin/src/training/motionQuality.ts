/**
 * 实时运动质量指标（纯逻辑）：协同指数与动作流畅度。
 * 均为确定性的时序统计量，供 P02 三项精简指标卡使用；正式五维评估在 M3 实现。
 */

import type { Angles15 } from "../types/protocol";
import {
  fingerMeanAngle,
  FOUR_FINGERS,
  type FourFinger,
} from "./fingerMetrics";

/** 协同指数平滑系数（每帧），越大越平滑。 */
const SYNERGY_SMOOTHING = 0.12;
/** 流畅度加速度归一化上限（度/秒²）：超过即视为明显顿挫。 */
const ACCEL_FULL_SCALE = 6000;
/** 加速度绝对值的平滑系数。 */
const ACCEL_SMOOTHING = 0.1;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * 整手模式的协同指数：四指屈曲步调的一致性。
 * 各指相对整手均值的离散度越大（某指跟不上），指数越低。
 */
export function wholeHandSynergy(angles: Angles15): number {
  const means = FOUR_FINGERS.map((f) => fingerMeanAngle(angles, f));
  const average = means.reduce((a, b) => a + b, 0) / means.length;
  // 以 15° 作为离散度的软化项，避免整手接近伸直时噪声被放大
  let dispersion = 0;
  for (const mean of means) dispersion += ((mean - average) / 15) ** 2;
  dispersion = Math.sqrt(dispersion / means.length);
  return clamp01(1 - dispersion);
}

/**
 * 对指模式的协同指数：目标指活动量相对非目标指伴随弯曲的分离度。
 * 其余手指越放松，指数越高。
 */
export function pinchSynergy(
  angles: Angles15,
  targetFinger: FourFinger
): number {
  const target = fingerMeanAngle(angles, targetFinger);
  let others = 0;
  for (const f of FOUR_FINGERS) {
    if (f !== targetFinger) others += fingerMeanAngle(angles, f);
  }
  others /= FOUR_FINGERS.length - 1;
  return clamp01(1 - others / 60 + (target / 60) * 0.3);
}

/** 逐帧累积并平滑协同指数。 */
export class SynergyEstimator {
  private smoothed: number | null = null;

  reset(): void {
    this.smoothed = null;
  }

  push(instant: number): number {
    if (this.smoothed === null) this.smoothed = instant;
    else {
      this.smoothed += SYNERGY_SMOOTHING * (instant - this.smoothed);
    }
    return this.smoothed;
  }

  get value(): number {
    return this.smoothed ?? 0;
  }
}

/**
 * 动作流畅度：由整手屈曲角的角加速度估计。
 * 平滑节律性动作加速度小、得分高；顿挫与高频颤抖会显著拉低得分。
 */
export class SmoothnessEstimator {
  private lastValue: number | null = null;
  private lastTs: number | null = null;
  private lastVelocity: number | null = null;
  private meanAbsAccel = 0;
  private hasSample = false;

  reset(): void {
    this.lastValue = null;
    this.lastTs = null;
    this.lastVelocity = null;
    this.meanAbsAccel = 0;
    this.hasSample = false;
  }

  /** @param signal 整手屈曲度（度），@param tsMs 帧时间戳。返回当前流畅度，样本不足时为 null。 */
  push(signal: number, tsMs: number): number | null {
    if (this.lastValue !== null && this.lastTs !== null) {
      const dt = Math.max(1, tsMs - this.lastTs) / 1000;
      // 帧间隔过长（暂停/丢帧）时速度不可信，重置速度基准
      const velocity = dt > 0.2 ? null : (signal - this.lastValue) / dt;
      if (velocity !== null && this.lastVelocity !== null) {
        const accel = Math.abs((velocity - this.lastVelocity) / dt);
        if (!this.hasSample) {
          this.meanAbsAccel = accel;
          this.hasSample = true;
        } else {
          this.meanAbsAccel += ACCEL_SMOOTHING * (accel - this.meanAbsAccel);
        }
      }
      this.lastVelocity = velocity;
    }
    this.lastValue = signal;
    this.lastTs = tsMs;
    return this.score;
  }

  /** 0~100 的流畅度百分比；样本不足时返回 null。 */
  get score(): number | null {
    if (!this.hasSample) return null;
    return Math.round(100 * clamp01(1 - this.meanAbsAccel / ACCEL_FULL_SCALE));
  }
}
