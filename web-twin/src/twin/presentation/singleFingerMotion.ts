/**
 * Pure kinematic generator for Glove 2.0C four-finger / single-finger preview (G81 / C82).
 *
 * Strictly isolated from training trackers, baselines, BLE, and cloud sync:
 * - Only index (1), middle (2), ring (3), pinky (4), or all four ("all4") are allowed.
 * - Thumb (0) is ALWAYS stationary at `[0, 0, 0]`.
 * - Slow, rehab-paced curve with explicit hold pauses at flexion and extension ends.
 */

import type { TargetFinger } from "../../types/experience";
import type { Angles15 } from "../../types/protocol";
import { createNeutralAngles15 } from "../handKinematics";

export type GlovePreviewAction = "idle" | "flex" | "extend" | "cycle";
export type GlovePreviewTarget = TargetFinger | "all4";

export const GLOVE_PREVIEW_FINGERS: readonly TargetFinger[] = [1, 2, 3, 4];

/** 对应 2.0C 仿真首末帧 MCP/PIP/DIP（约 70° / 90° / 55°）。 */
const TARGET_FLEX_POSE: readonly [number, number, number] = [70, 90, 55];

export const GLOVE_MOTION_TIMING = {
  preHoldSec: 0.6,
  flexSec: 2.2,
  holdFlexSec: 1.6,
  extendSec: 2.2,
  holdExtendSec: 1.6,
  extendPreHoldSec: 0.5,
} as const;

export const GLOVE_CYCLE_DURATION_SEC =
  GLOVE_MOTION_TIMING.preHoldSec +
  GLOVE_MOTION_TIMING.flexSec +
  GLOVE_MOTION_TIMING.holdFlexSec +
  GLOVE_MOTION_TIMING.extendSec +
  GLOVE_MOTION_TIMING.holdExtendSec; // 8.2s

export const GLOVE_REPS_PER_FINGER = 2;
export const GLOVE_TOTAL_REPS = GLOVE_PREVIEW_FINGERS.length * GLOVE_REPS_PER_FINGER; // 8
export const GLOVE_SEQUENCE_DURATION_SEC = GLOVE_TOTAL_REPS * GLOVE_CYCLE_DURATION_SEC; // 65.6s

const FINGER_NAMES: Readonly<Record<TargetFinger, string>> = {
  1: "食指",
  2: "中指",
  3: "无名指",
  4: "小指",
};

export interface GloveSequenceState {
  activeFinger: TargetFinger;
  fingerIdx: number; // 0..3
  repInFinger: number; // 0..1 (active rep index)
  fingerRepCompleted: number; // 0..2
  totalRepsCompleted: number; // 0..8
  progress: number; // 0..1 current finger flexion
  fingerProgresses: [number, number, number, number];
  angles15: Angles15;
  stageLabel: string;
  cueText: string;
  refMcpDeg: number;
  finished: boolean;
}

/** Sequential slow preview: index -> middle -> ring -> pinky, 2 reps each (8 total). */
export function computeGloveSequenceState(elapsedSec: number): GloveSequenceState {
  const t = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
  if (t >= GLOVE_SEQUENCE_DURATION_SEC) {
    return {
      activeFinger: 4,
      fingerIdx: 3,
      repInFinger: GLOVE_REPS_PER_FINGER - 1,
      fingerRepCompleted: GLOVE_REPS_PER_FINGER,
      totalRepsCompleted: GLOVE_TOTAL_REPS,
      progress: 0,
      fingerProgresses: [0, 0, 0, 0],
      angles15: createNeutralAngles15(),
      stageLabel: "本组完成",
      cueText: "单指伸展预览已完成（食指至小指各 2 次）",
      refMcpDeg: 0,
      finished: true,
    };
  }

  const repIndex = Math.min(
    GLOVE_TOTAL_REPS - 1,
    Math.floor(t / GLOVE_CYCLE_DURATION_SEC)
  );
  const fingerIdx = Math.floor(repIndex / GLOVE_REPS_PER_FINGER);
  const activeFinger = (fingerIdx + 1) as TargetFinger;
  const repInFinger = repIndex % GLOVE_REPS_PER_FINGER;
  const repElapsed = t - repIndex * GLOVE_CYCLE_DURATION_SEC;
  const phase = describeGloveMotionPhase("cycle", repElapsed);

  const fingerProgresses: [number, number, number, number] = [0, 0, 0, 0];
  fingerProgresses[fingerIdx] = phase.progress;

  const angles15 = createNeutralAngles15();
  if (phase.progress > 0) {
    angles15[activeFinger] = [
      TARGET_FLEX_POSE[0] * phase.progress,
      TARGET_FLEX_POSE[1] * phase.progress,
      TARGET_FLEX_POSE[2] * phase.progress,
    ];
  }

  const fingerName = FINGER_NAMES[activeFinger];
  const repLabel = `第 ${repInFinger + 1}/${GLOVE_REPS_PER_FINGER} 次`;
  const cueText =
    phase.stageLabel === "准备就位"
      ? `${fingerName}准备就位，即将缓慢弯曲（${repLabel}）`
      : phase.stageLabel === "缓慢弯曲"
        ? `${fingerName}缓慢弯曲 → 停顿保持 → 缓慢伸展（${repLabel}）`
        : phase.stageLabel === "弯曲保持"
          ? `${fingerName}弯曲到位，停顿保持（${repLabel}）`
          : phase.stageLabel === "缓慢伸展"
            ? `${fingerName}缓慢伸展回开（${repLabel}）`
            : `${fingerName}完全伸展，停顿保持（${repLabel}）`;

  return {
    activeFinger,
    fingerIdx,
    repInFinger,
    fingerRepCompleted: repInFinger,
    totalRepsCompleted: repIndex,
    progress: phase.progress,
    fingerProgresses,
    angles15,
    stageLabel: phase.stageLabel,
    cueText,
    refMcpDeg: phase.refMcpDeg,
    finished: false,
  };
}

function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

export interface GloveMotionPhaseInfo {
  progress: number;
  stageLabel: string;
  cueText: string;
  refMcpDeg: number;
}

/** Describes normalized flexion progress `0..1` and human-readable slow-motion phase. */
export function describeGloveMotionPhase(
  action: GlovePreviewAction,
  elapsedSec: number
): GloveMotionPhaseInfo {
  const t = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
  let progress = 0;
  let stageLabel = "中性静止";
  let cueText = "选择目标指与动作，慢速观察屈伸节奏（拇指不参与）";

  switch (action) {
    case "idle":
      progress = 0;
      stageLabel = "中性静止";
      cueText = "仅展示本地手套动作，不连接蓝牙、不计次、不保存记录";
      break;
    case "flex": {
      if (t < GLOVE_MOTION_TIMING.flexSec) {
        progress = easeInOutCubic(t / GLOVE_MOTION_TIMING.flexSec);
        stageLabel = "缓慢弯曲";
        cueText = "缓慢收紧拉绳，观察指尖匀速弯曲";
      } else {
        progress = 1;
        stageLabel = "弯曲保持";
        cueText = "弯曲到位后停顿保持，可点“伸展”回开";
      }
      break;
    }
    case "extend": {
      const pre = GLOVE_MOTION_TIMING.extendPreHoldSec;
      const ext = GLOVE_MOTION_TIMING.extendSec;
      if (t < pre) {
        progress = 1;
        stageLabel = "准备伸展";
        cueText = "保持弯曲一瞬，准备缓慢伸展";
      } else if (t < pre + ext) {
        progress = 1 - easeInOutCubic((t - pre) / ext);
        stageLabel = "缓慢伸展";
        cueText = "缓慢释放掌绳、轻拉背绳，手指匀速舒展";
      } else {
        progress = 0;
        stageLabel = "伸展保持";
        cueText = "已缓慢完全伸展，停顿保持中";
      }
      break;
    }
    case "cycle": {
      const { preHoldSec, flexSec, holdFlexSec, extendSec } = GLOVE_MOTION_TIMING;
      const p = t % GLOVE_CYCLE_DURATION_SEC;
      const tFlexStart = preHoldSec;
      const tHoldFlexStart = tFlexStart + flexSec;
      const tExtendStart = tHoldFlexStart + holdFlexSec;
      const tHoldExtendStart = tExtendStart + extendSec;

      if (p < tFlexStart) {
        progress = 0;
        stageLabel = "准备就位";
        cueText = "轻停准备，即将缓慢弯曲";
      } else if (p < tHoldFlexStart) {
        progress = easeInOutCubic((p - tFlexStart) / flexSec);
        stageLabel = "缓慢弯曲";
        cueText = "缓慢弯曲 → 停顿保持 → 缓慢伸展";
      } else if (p < tExtendStart) {
        progress = 1;
        stageLabel = "弯曲保持";
        cueText = "弯曲到位停顿保持（1.6 秒）";
      } else if (p < tHoldExtendStart) {
        progress = 1 - easeInOutCubic((p - tExtendStart) / extendSec);
        stageLabel = "缓慢伸展";
        cueText = "缓慢伸展回开，动作平稳不急躁";
      } else {
        progress = 0;
        stageLabel = "伸展保持";
        cueText = "完全伸展停顿保持（1.6 秒）";
      }
      break;
    }
  }

  return {
    progress,
    stageLabel,
    cueText,
    refMcpDeg: Math.round(TARGET_FLEX_POSE[0] * progress),
  };
}

/** Computes normalized flexion progress `0..1` for a preview action at `elapsedSec`. */
export function computeSingleFingerProgress(
  action: GlovePreviewAction,
  elapsedSec: number
): number {
  return describeGloveMotionPhase(action, elapsedSec).progress;
}

/** Generates 15-DOF angles moving ONLY `target` (`1..4` or `"all4"`); thumb stays 0. */
export function computeGloveTargetAngles(
  target: GlovePreviewTarget,
  action: GlovePreviewAction,
  elapsedSec: number
): Angles15 {
  const angles = createNeutralAngles15();
  const progress = computeSingleFingerProgress(action, elapsedSec);
  if (progress <= 0) return angles;

  const pose: [number, number, number] = [
    TARGET_FLEX_POSE[0] * progress,
    TARGET_FLEX_POSE[1] * progress,
    TARGET_FLEX_POSE[2] * progress,
  ];
  if (target === "all4") {
    for (const f of GLOVE_PREVIEW_FINGERS) {
      angles[f] = [...pose];
    }
  } else if (target >= 1 && target <= 4) {
    angles[target] = pose;
  }
  return angles;
}

/** Generates 15-DOF angles moving ONLY `finger` (1..4); thumb & other fingers stay 0. */
export function computeSingleFingerPreviewAngles(
  finger: TargetFinger,
  action: GlovePreviewAction,
  elapsedSec: number
): Angles15 {
  return computeGloveTargetAngles(finger, action, elapsedSec);
}
