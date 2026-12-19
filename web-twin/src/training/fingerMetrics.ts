/**
 * 手指角度指标（纯函数）：由 15-DOF 角度与可选的 21 点关键点推导训练所需的基础量。
 * 阈值为 M2 实时提示用的启发式参数，正式五维生物力学评估在 M3 实现。
 */

import type {
  Angles15,
  FingerStatus,
  HandStateFrame,
  Vec3,
} from "../types/protocol";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";

/** 四指（食指~小指）的下标，整手伸展训练的关注范围。 */
export const FOUR_FINGERS = [1, 2, 3, 4] as const;
export type FourFinger = (typeof FOUR_FINGERS)[number];

/** 视为有效追踪的最低置信度。 */
export const TRACKING_CONFIDENCE = 0.5;

/**
 * 各指“三关节平均屈曲角”的参考满行程（度）。
 * 由生理极限的关节均值并结合视觉可分辨的实际可达范围折中给出。
 */
export const FINGER_REFERENCE_ROM_DEG: readonly [
  number,
  number,
  number,
  number,
  number,
] = [65, 75, 75, 75, 70];

/** 达到参考行程的比例阈值：>= GREEN 为正常，>= YELLOW 为偏弱，否则受限。 */
export const STATUS_GREEN_RATIO = 0.7;
export const STATUS_YELLOW_RATIO = 0.45;

/** 单指三关节平均屈曲角（度）。 */
export function fingerMeanAngle(angles: Angles15, finger: number): number {
  const joints = angles[finger];
  return (joints[0] + joints[1] + joints[2]) / 3;
}

/** 整手屈曲度：四指平均屈曲角的均值，用于五指伸展的握拳/张开判定。 */
export function handFlexion(angles: Angles15): number {
  let sum = 0;
  for (const finger of FOUR_FINGERS) sum += fingerMeanAngle(angles, finger);
  return sum / FOUR_FINGERS.length;
}

/** 除目标指外其余三指的平均屈曲角，用于对指训练的“其余手指放松”提示。 */
export function nonTargetFlexion(
  angles: Angles15,
  targetFinger: FourFinger
): number {
  let sum = 0;
  for (const finger of FOUR_FINGERS) {
    if (finger !== targetFinger) sum += fingerMeanAngle(angles, finger);
  }
  return sum / (FOUR_FINGERS.length - 1);
}

function distance3D(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function distance2D(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/**
 * 拇指尖与目标指尖在相机二维平面（XY）的间距，按三维掌宽尺度归一化。
 * - 只取二维 XY 间距，彻底免疫单目 RGB 深度 Z 估计误差（正面/侧面对指均稳定）；
 * - 分母采用三维掌宽（并取 0.65 × 掌长兜底），侧手旋转时尺度不塌缩；
 * - 无关键点数据时返回 null。
 */
export function thumbTipDistanceRatio(
  landmarks21: Vec3[] | null | undefined,
  targetFinger: FourFinger
): number | null {
  if (!landmarks21 || landmarks21.length < 21) return null;
  const palmWidth3D = distance3D(landmarks21[5], landmarks21[17]);
  const palmHeight3D = distance3D(landmarks21[0], landmarks21[9]);
  const palmScale = Math.max(palmWidth3D, palmHeight3D * 0.65);
  if (palmScale < 1e-6) return null;
  const tip = landmarks21[4 + targetFinger * 4];
  const thumbTip = landmarks21[4];
  if (!tip || !thumbTip) return null;
  return distance2D(thumbTip, tip) / palmScale;
}

export function statusFromRatio(ratio: number): FingerStatus {
  if (ratio >= STATUS_GREEN_RATIO) return "green";
  if (ratio >= STATUS_YELLOW_RATIO) return "yellow";
  return "red";
}

export function fingerStatusFromRom(rom: number, finger: number): FingerStatus {
  return statusFromRatio(rom / FINGER_REFERENCE_ROM_DEG[finger]);
}

/** 由 5 指状态生成单行徽章文案。 */
export function summarizeFingerStatus(
  status: readonly FingerStatus[]
): { tone: "ok" | "weak" | "limited"; label: string } {
  let weakest = -1;
  status.forEach((item, idx) => {
    if (item === "red") weakest = idx;
  });
  if (weakest < 0) {
    status.forEach((item, idx) => {
      if (item === "yellow") weakest = idx;
    });
  }
  if (weakest < 0) return { tone: "ok", label: "五指状态正常" };
  return {
    tone: status[weakest] === "red" ? "limited" : "weak",
    label: `${FINGER_NAMES_ZH[weakest]} · 偏弱`,
  };
}

/** 帧是否可用于训练判定（追踪有效且有左右手信息）。 */
export function isFrameTrackable(frame: HandStateFrame): boolean {
  return frame.confidence >= TRACKING_CONFIDENCE;
}

export type SingleFingerFrameRejectReason =
  | "low_confidence"
  | "occluded"
  | "frame_gap"
  | "jitter";

export type SingleFingerFrameAssessment =
  | {
      usable: true;
      targetAngleDeg: number;
      neighborFlexDeg: number;
      neighborCoupled: boolean;
    }
  | {
      usable: false;
      reason: SingleFingerFrameRejectReason;
      targetAngleDeg: number | null;
      neighborFlexDeg: number | null;
    };

export const SINGLE_FINGER_MAX_FRAME_GAP_MS = 450;
export const SINGLE_FINGER_MAX_JUMP_DEG = 42;
export const SINGLE_FINGER_NEIGHBOR_COUPLE_DEG = 35;

/**
 * 评估单帧是否可用于视觉单指屈伸计次（C81 / T11）。
 * - 检查置信度、目标指 4 个关键点是否越界/遮挡、帧间隔是否断裂、单帧角度跳变是否异常；
 * - 邻指联动仅作观察字段返回，不阻断目标指有效计次。
 */
export function assessSingleFingerFrame(
  frame: HandStateFrame,
  prevFrame: HandStateFrame | null,
  targetFinger: FourFinger
): SingleFingerFrameAssessment {
  if (!isFrameTrackable(frame)) {
    return {
      usable: false,
      reason: "low_confidence",
      targetAngleDeg: null,
      neighborFlexDeg: null,
    };
  }

  const targetAngleDeg = fingerMeanAngle(frame.angles15, targetFinger);
  const neighborFlexDeg = nonTargetFlexion(frame.angles15, targetFinger);

  if (!Number.isFinite(targetAngleDeg) || !Number.isFinite(neighborFlexDeg)) {
    return {
      usable: false,
      reason: "jitter",
      targetAngleDeg: null,
      neighborFlexDeg: null,
    };
  }

  // 若携带 21 点关键点，检查目标指 4 关节是否可见且未出框
  const lm = frame.landmarks21;
  if (lm && lm.length >= 21) {
    const startIdx = targetFinger * 4 + 1;
    let boneSpan = 0;
    for (let i = 0; i < 4; i += 1) {
      const pt = lm[startIdx + i];
      if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
        return { usable: false, reason: "occluded", targetAngleDeg, neighborFlexDeg };
      }
      // 仅对归一化 0..1 坐标执行视口边界检查（兼容测试中的世界米制坐标）
      const looksNormalized = lm[0][0] >= -0.2 && lm[0][0] <= 1.2 && lm[0][1] >= -0.2 && lm[0][1] <= 1.2;
      if (looksNormalized && (pt[0] < 0.02 || pt[0] > 0.98 || pt[1] < 0.02 || pt[1] > 0.98)) {
        return { usable: false, reason: "occluded", targetAngleDeg, neighborFlexDeg };
      }
      if (i > 0) {
        boneSpan += distance3D(lm[startIdx + i - 1], pt);
      }
    }
    const palmScale = Math.max(distance3D(lm[5], lm[17]), distance3D(lm[0], lm[9]) * 0.65);
    if (palmScale > 1e-6 && boneSpan < palmScale * 0.12) {
      return { usable: false, reason: "occluded", targetAngleDeg, neighborFlexDeg };
    }
  }

  // 连续性检查：长丢帧断层或剧烈抖动跳变
  if (prevFrame && isFrameTrackable(prevFrame)) {
    const dt = frame.ts - prevFrame.ts;
    if (dt > SINGLE_FINGER_MAX_FRAME_GAP_MS) {
      return { usable: false, reason: "frame_gap", targetAngleDeg, neighborFlexDeg };
    }
    const prevAngle = fingerMeanAngle(prevFrame.angles15, targetFinger);
    if (Math.abs(targetAngleDeg - prevAngle) > SINGLE_FINGER_MAX_JUMP_DEG) {
      return { usable: false, reason: "jitter", targetAngleDeg, neighborFlexDeg };
    }
  }

  return {
    usable: true,
    targetAngleDeg,
    neighborFlexDeg,
    neighborCoupled: neighborFlexDeg >= SINGLE_FINGER_NEIGHBOR_COUPLE_DEG,
  };
}
