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
/** “捏错手指”持续驻留阈值与冷却间隔（防止手指路过误报）。 */
const WRONG_FINGER_HOLD_MS = 300;
const WRONG_FINGER_INTERVAL_MS = 5000;

export interface PinchConfig {
  /** 捏合判定阈值（间距 / 掌宽）。 */
  maxDurationMs?: number;
  pinchMaxRatio: number;
  /** 松开判定阈值（间距 / 掌宽），需大于 pinchMaxRatio 形成迟滞。 */
  releaseMinRatio: number;
  /** 保持时长（毫秒）。 */
  holdMs: number;
  /** 每根手指需完成的对指次数。 */
  repsPerFinger: number;
  /** 其余手指平均屈曲角超过该值时提示放松。 */
  relaxHintDeg: number;
  /** 单指做满 3 次后停留等待语音播报换指提示的缓冲时长（毫秒，默认 0 保持单测快进，实机 P02 传 3200）。 */
  fingerTransitionPauseMs?: number;
  /** 换到下一指后暂不触发“捏错手指”的准备宽限期（毫秒）。 */
  wrongFingerGraceMs?: number;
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
  | { type: "wrongFinger"; actual: FourFinger; expected: FourFinger }
  | { type: "relaxHint" };

/** 指序：食指 -> 中指 -> 无名指 -> 小指。 */
const SEQUENCE: readonly FourFinger[] = [1, 2, 3, 4];

export class PinchTracker {
  private readonly config: PinchConfig;
  private previous: number | null = null;
  private elapsed = 0;
  get activeMs() { return this.elapsed; }
  get timedOut() { return !!this.config.maxDurationMs && this.elapsed >= this.config.maxDurationMs; }
  get transitioning() { return this.pendingAdvanceAtMs !== null; }
  private targetIndex = 0;
  private readonly counts = [0, 0, 0, 0, 0];
  private totalValue = 0;
  private roundsValue = 0;
  private touching = false;
  private touchSinceMs = 0;
  private latched = false;
  private lastRelaxHintMs = Number.NEGATIVE_INFINITY;
  private wrongFingerCandidate: FourFinger | null = null;
  private wrongFingerSinceMs = 0;
  private lastWrongFingerMs = Number.NEGATIVE_INFINITY;
  /** 单指满 3 次后延迟切到下一指的到期时间戳；期间暂停计次与错指检测，让换指语音说完。 */
  private pendingAdvanceAtMs: number | null = null;
  /** 切入新手指后的错指宽限截止时间（避免刚切指还没来得及换姿势就被误报捏错）。 */
  private wrongFingerMutedUntilMs = 0;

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

  interrupt(): void {
    this.previous = null;
    this.touching = false;
    this.wrongFingerCandidate = null;
  }

  reset(): void {
    this.elapsed = 0;
    this.previous = null;
    this.targetIndex = 0;
    this.counts.fill(0);
    this.totalValue = 0;
    this.roundsValue = 0;
    this.touching = false;
    this.latched = false;
    this.lastRelaxHintMs = Number.NEGATIVE_INFINITY;
    this.wrongFingerCandidate = null;
    this.wrongFingerSinceMs = 0;
    this.lastWrongFingerMs = Number.NEGATIVE_INFINITY;
    this.pendingAdvanceAtMs = null;
    this.wrongFingerMutedUntilMs = 0;
  }

  /** 逐帧推进，返回这一帧触发的事件。 */
  push(frame: HandStateFrame): PinchEvent[] {
    if (this.timedOut) return [];
    const now = frame.ts;
    if (this.previous !== null && now <= this.previous) return [];
    if (this.previous !== null && now - this.previous > 500) this.interrupt();

    // 换指播报缓冲期：等语音把下一指提示说完再正式切换目标指并恢复错指判定
    if (this.pendingAdvanceAtMs !== null) {
      this.previous = null;
      if (now < this.pendingAdvanceAtMs) {
        return [];
      }
      this.pendingAdvanceAtMs = null;
      this.targetIndex = (this.targetIndex + 1) % SEQUENCE.length;
      this.touching = false;
      this.latched = false;
      this.wrongFingerCandidate = null;
      const grace = this.config.wrongFingerGraceMs ?? 1200;
      this.wrongFingerMutedUntilMs = now + grace;
    }

    if (!isFrameTrackable(frame)) {
      this.interrupt();
      return [];
    }

    const ratio = thumbTipDistanceRatio(frame.landmarks21, this.targetFinger);
    if (ratio === null) { this.interrupt(); return []; }
    if (this.previous !== null) this.elapsed += now - this.previous;
    this.previous = now;
    if (this.timedOut) {
      this.elapsed = this.config.maxDurationMs!;
      return [];
    }
    const events: PinchEvent[] = [];

    if (ratio <= this.config.pinchMaxRatio) {
      this.wrongFingerCandidate = null;
      if (!this.touching) {
        this.touching = true;
        this.touchSinceMs = now;
      }
      if (!this.latched && now - this.touchSinceMs >= this.config.holdMs) {
        this.latched = true;
        this.recordPinch(events, now);
      }
    } else {
      if (!this.latched) this.touching = false;
      if (ratio >= this.config.releaseMinRatio) {
        this.touching = false;
        this.latched = false;
      }

      // 目标指未接触且不在换指宽限期内，检查是否“单指”捏到了错误手指
      if (
        now >= this.wrongFingerMutedUntilMs &&
        ratio > this.config.pinchMaxRatio * 1.15
      ) {
        let closestWrong: FourFinger | null = null;
        let closestWrongRatio = this.config.pinchMaxRatio;
        let closeWrongCount = 0;
        for (const f of SEQUENCE) {
          if (f === this.targetFinger) continue;
          const otherRatio = thumbTipDistanceRatio(frame.landmarks21, f);
          if (otherRatio !== null && otherRatio <= this.config.pinchMaxRatio) {
            closeWrongCount += 1;
            if (otherRatio <= closestWrongRatio && otherRatio + 0.08 < ratio) {
              closestWrong = f;
              closestWrongRatio = otherRatio;
            }
          }
        }
        if (closeWrongCount === 1 && closestWrong !== null) {
          if (this.wrongFingerCandidate !== closestWrong) {
            this.wrongFingerCandidate = closestWrong;
            this.wrongFingerSinceMs = now;
          } else if (
            now - this.wrongFingerSinceMs >= WRONG_FINGER_HOLD_MS &&
            now - this.lastWrongFingerMs >= WRONG_FINGER_INTERVAL_MS
          ) {
            this.lastWrongFingerMs = now;
            this.wrongFingerCandidate = null;
            events.push({
              type: "wrongFinger",
              actual: closestWrong,
              expected: this.targetFinger,
            });
          }
        } else {
          this.wrongFingerCandidate = null;
        }
      } else {
        this.wrongFingerCandidate = null;
      }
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

  private recordPinch(events: PinchEvent[], now: number): void {
    const finger = this.targetFinger;
    this.counts[finger] += 1;
    this.totalValue += 1;
    events.push({ type: "pinch", finger, count: this.counts[finger] });
    if (this.counts[finger] < this.config.repsPerFinger) return;

    events.push({ type: "fingerDone", finger });
    const isLastFinger = this.targetIndex === SEQUENCE.length - 1;
    const pauseMs = this.config.fingerTransitionPauseMs ?? 0;

    if (!isLastFinger && pauseMs > 0) {
      // 保留当前手指显示并暂停判定，让换指语音完整播报完毕后再切下一指
      this.pendingAdvanceAtMs = now + pauseMs;
      this.touching = false;
      this.latched = false;
      this.wrongFingerCandidate = null;
      return;
    }

    this.targetIndex = (this.targetIndex + 1) % SEQUENCE.length;
    // 相邻指尖本就近，直接滑到下一指捏合也应计数：换指后重新起算保持时间
    this.touching = false;
    this.latched = false;
    this.wrongFingerCandidate = null;
    if (this.targetIndex === 0) {
      this.roundsValue += 1;
      this.counts.fill(0);
      events.push({ type: "roundDone", rounds: this.roundsValue });
    }
  }
}
