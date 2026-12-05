/**
 * 标准合成手部轨迹生成器（用于 Vitest 确定性验证五维生物力学评估引擎）。
 */

import type { Angles15, HandStateFrame, Quat4, Vec3 } from "../types/protocol";

const DEFAULT_FPS = 30;

function makeBaseFrame(
  ts: number,
  seq: number,
  angles15: Angles15,
  wristPos: Vec3 = [0, 0, 0],
  palmQuat: Quat4 = [0, 0, 0, 1]
): HandStateFrame {
  return {
    v: 1,
    type: "hand_frame",
    ts,
    seq,
    sessionId: "sess_synth",
    source: "vision_rear",
    handedness: "right",
    confidence: 0.96,
    angles15,
    palmQuat,
    wristPos,
    landmarks21: null,
    tension5: null,
    imu: null,
  };
}

/** 1. 理想整手屈伸轨迹：平滑 0.35Hz 正弦，五指幅度饱满、同步一致、无抖动无代偿。 */
export function idealExtensionTrajectory(durationSec = 10): HandStateFrame[] {
  const total = Math.round(durationSec * DEFAULT_FPS);
  const frames: HandStateFrame[] = [];
  for (let i = 0; i < total; i += 1) {
    const t = i / DEFAULT_FPS;
    const phase = 0.5 * (1 - Math.cos(2 * Math.PI * 0.35 * t));
    const thumb = 5 + 62 * phase;
    const finger = 4 + 76 * phase;
    const angles15: Angles15 = [
      [thumb, thumb, thumb],
      [finger, finger, finger],
      [finger, finger, finger],
      [finger, finger, finger],
      [finger * 0.95, finger * 0.95, finger * 0.95],
    ];
    frames.push(makeBaseFrame(Math.round(t * 1000), i, angles15));
  }
  return frames;
}

/** 2. 单指受限轨迹：指定手指活动度明显不足（约 25% 满行程），其余手指正常。 */
export function weakFingerTrajectory(
  weakFinger: 0 | 1 | 2 | 3 | 4,
  durationSec = 10
): HandStateFrame[] {
  const total = Math.round(durationSec * DEFAULT_FPS);
  const frames: HandStateFrame[] = [];
  for (let i = 0; i < total; i += 1) {
    const t = i / DEFAULT_FPS;
    const phase = 0.5 * (1 - Math.cos(2 * Math.PI * 0.35 * t));
    const angles15 = [0, 1, 2, 3, 4].map((f) => {
      const peak = f === weakFinger ? 22 : f === 0 ? 64 : 76;
      const val = 4 + peak * phase;
      return [val, val, val] as [number, number, number];
    }) as Angles15;
    frames.push(makeBaseFrame(Math.round(t * 1000), i, angles15));
  }
  return frames;
}

/** 3. 高频抖动与腕部代偿轨迹：叠加 8Hz 颤动 + 腕部大范围晃动与掌面翻转。 */
export function tremorAndCompensationTrajectory(
  durationSec = 10
): HandStateFrame[] {
  const total = Math.round(durationSec * DEFAULT_FPS);
  const frames: HandStateFrame[] = [];
  for (let i = 0; i < total; i += 1) {
    const t = i / DEFAULT_FPS;
    const phase = 0.5 * (1 - Math.cos(2 * Math.PI * 0.35 * t));
    const tremor = 14 * Math.sin(2 * Math.PI * 8.5 * t);
    const val = Math.max(0, Math.min(95, 10 + 62 * phase + tremor));
    const angles15: Angles15 = [
      [val * 0.8, val * 0.8, val * 0.8],
      [val, val, val],
      [val, val, val],
      [val, val, val],
      [val, val, val],
    ];
    const wristPos: Vec3 = [
      0.38 * Math.sin(2 * Math.PI * 0.7 * t),
      0.32 * Math.cos(2 * Math.PI * 0.5 * t),
      0,
    ];
    const roll = 0.55 * Math.sin(2 * Math.PI * 0.6 * t);
    const palmQuat: Quat4 = [0, 0, Math.sin(roll / 2), Math.cos(roll / 2)];
    frames.push(
      makeBaseFrame(Math.round(t * 1000), i, angles15, wristPos, palmQuat)
    );
  }
  return frames;
}

/** 4. 对指模式合成轨迹：可控制其余三指伴随弯曲幅度（enslaving）。 */
export function pinchTrajectory(
  targetFinger: 1 | 2 | 3 | 4,
  companionFlexDeg: number,
  durationSec = 10
): HandStateFrame[] {
  const total = Math.round(durationSec * DEFAULT_FPS);
  const frames: HandStateFrame[] = [];
  for (let i = 0; i < total; i += 1) {
    const t = i / DEFAULT_FPS;
    const phase = 0.5 * (1 - Math.cos(2 * Math.PI * 0.4 * t));
    const angles15 = [0, 1, 2, 3, 4].map((f) => {
      if (f === 0) {
        const v = 8 + 46 * phase;
        return [v, v, v];
      }
      if (f === targetFinger) {
        const v = 6 + 62 * phase;
        return [v, v, v];
      }
      const v = 4 + companionFlexDeg * phase;
      return [v, v, v];
    }) as Angles15;
    frames.push(makeBaseFrame(Math.round(t * 1000), i, angles15));
  }
  return frames;
}
