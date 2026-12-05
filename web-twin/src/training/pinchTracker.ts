/**
 * 拇指对指捏合训练状态机（纯逻辑，无 React 依赖）：
 * 拇指依次与食指/中指/无名指/小指捏合。以“拇指尖-目标指尖间距 / 掌宽”为判据，
 * 需保持一段时间才算有效对指，并要求先松开再进行下一次，防止持续贴合被重复计数。
 */

import type { HandStateFrame } from "../types/protocol";
import {
  isFrameTrackable,
  nonTargetFlexion,
  thumbTipDistanceRatio,
  type FourFinger,
} from "./fingerMetrics";

/** “其余手指放松”提示的最小间隔。 */
const RELAX_HINT_INTERVAL_MS = 2500;

export interface PinchConfig {
  /** 捏合判定阈值（间距 / 掌宽）。 */
  pinchMaxRatio: number;
  /** 松开判定阈值（间距 / 掌宽），需大于 pinchMaxRatio 形成迟滞。 */
  releaseMinRatio: number;
  /** 保持时长（毫秒）。 */
  holdMs: number;
  /** 每根手指需完成的对指次数。 */
  repsPerFinger: number;
  /** 其余手指平均屈曲角超过该值时提示放松。 */
  relaxHintDeg: number;
}

export const DEFAULT_PINCH_CONFIG: PinchConfig = {
  pinchMaxRatio: 0.42,
  releaseMinRatio: 0.72,
  holdMs: 260,
  repsPerFinger: 3,
  relaxHintDeg: 40,
};

export type PinchEvent =
  | { type: "pinch"; finger: FourFinger; count: number }
  | { type: "fingerDone"; finger: FourFinger }
  | { type: "roundDone"; rounds: number }
  | { type: "relaxHint" };

/** 指序：食指 -> 中指 -> 无名指 -> 小指。 */
const SEQUENCE: readonly FourFinger[] = [1, 2, 3, 4];

export class PinchTracker {
  private readonly config: PinchConfig;
  private targetIndex = 0;
  private readonly counts = [0, 0, 0, 0, 0];
  private totalValue = 0;
  private roundsValue = 0;
  private touching = false;
  private touchSinceMs = 0;
  private latched = false;
  private lostSinceMs: number | null = null;
  private lastRelaxHintMs = Number.NEGATIVE_INFINITY;

  constructor(config: PinchConfig = DEFAULT_PINCH_CONFIG) {
    this.config = config;
  }

  get targetFinger(): FourFinger {
    return SEQUENCE[this.targetIndex];
  }

  get countsByFinger(): readonly number[] {
    return this.counts;
  }

  get totalReps(): number {
    return this.totalValue;
  }

  get rounds(): number {
    return this.roundsValue;
  }

  /** 是否处于有效捏合中（用于高亮反馈）。 */
  get isTouching(): boolean {
    return this.touching;
  }

  /** 当前目标指的对指进度 0~1。 */
  get targetProgress(): number {
    return Math.min(1, this.counts[this.targetFinger] / this.config.repsPerFinger);
  }

  reset(): void {
    this.targetIndex = 0;
    this.counts.fill(0);
    this.totalValue = 0;
    this.roundsValue = 0;
    this.touching = false;
    this.latched = false;
    this.lostSinceMs = null;
    this.lastRelaxHintMs = Number.NEGATIVE_INFINITY;
  }

  /** 逐帧推进，返回这一帧触发的事件。 */
  push(frame: HandStateFrame): PinchEvent[] {
    if (!isFrameTrackable(frame)) {
      if (this.lostSinceMs === null) this.lostSinceMs = frame.ts;
      if (frame.ts - this.lostSinceMs >= this.config.holdMs) this.touching = false;
      return [];
    }
    this.lostSinceMs = null;

    const ratio = thumbTipDistanceRatio(frame.landmarks21, this.targetFinger);
    if (ratio === null) return [];
    const events: PinchEvent[] = [];
    const now = frame.ts;

    if (ratio <= this.config.pinchMaxRatio) {
      if (!this.touching) {
        this.touching = true;
        this.touchSinceMs = now;
      }
      if (!this.latched && now - this.touchSinceMs >= this.config.holdMs) {
        this.latched = true;
        this.recordPinch(events);
      }
    } else if (ratio >= this.config.releaseMinRatio) {
      this.touching = false;
      this.latched = false;
    }

    if (
      !this.touching &&
      nonTargetFlexion(frame.angles15, this.targetFinger) > this.config.relaxHintDeg &&
      now - this.lastRelaxHintMs >= RELAX_HINT_INTERVAL_MS
    ) {
      this.lastRelaxHintMs = now;
      events.push({ type: "relaxHint" });
    }
    return events;
  }

  private recordPinch(events: PinchEvent[]): void {
    const finger = this.targetFinger;
    this.counts[finger] += 1;
    this.totalValue += 1;
    events.push({ type: "pinch", finger, count: this.counts[finger] });
    if (this.counts[finger] < this.config.repsPerFinger) return;

    events.push({ type: "fingerDone", finger });
    this.targetIndex = (this.targetIndex + 1) % SEQUENCE.length;
    // 相邻指尖本就近，直接滑到下一指捏合也应计数：换指后重新起算保持时间
    this.touching = false;
    this.latched = false;
    if (this.targetIndex === 0) {
      this.roundsValue += 1;
      this.counts.fill(0);
      events.push({ type: "roundDone", rounds: this.roundsValue });
    }
  }
}
