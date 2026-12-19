/**
 * Pure presentation model for G61 `TrainingControls`.
 * Strictly uses C00 `Intent` values (`EXPERIENCE_VERSION = 1`).
 * Never invents a restart intent (protocol currently has no restart action).
 */

import type { Intent, TrainingView } from "../../../types/experience";

export interface G61ControlItem {
  intent: Intent;
  label: string;
  enabled: boolean;
  needsConfirm: boolean;
  disabledReason?: string;
}

export interface TrainingControlsModel {
  isSafetyPaused: boolean;
  isEnded: boolean;
  isOrchard: boolean;
  pause: G61ControlItem;
  end: G61ControlItem;
  resume: G61ControlItem | null;
  secondary: readonly G61ControlItem[];
  statusHint: string | null;
}

export function deriveTrainingControlsModel(
  snapshot: TrainingView,
  awaitingIntent: Intent | null = null
): TrainingControlsModel {
  const isSafetyPaused = snapshot.phase === "safety_paused";
  const isEnded = snapshot.phase === "ended";
  const isPreview = snapshot.view === "glove_preview";
  const isOrchard = snapshot.view === "orchard";
  const allowed = snapshot.allowed;

  // 暂停与结束始终可点击（只要快照 allowed 允许），绝不受等待其他回执阻塞
  const pauseEnabled =
    !isSafetyPaused && !isPreview && !isEnded && allowed.includes("pause");
  const endEnabled = !isPreview && !isEnded && allowed.includes("end");

  const pause: G61ControlItem = {
    intent: "pause",
    label: isSafetyPaused ? "已风险暂停" : "暂停",
    enabled: pauseEnabled,
    needsConfirm: false,
    disabledReason: pauseEnabled
      ? undefined
      : isSafetyPaused
        ? "已处于风险暂停锁定状态"
        : isPreview
          ? "动作预览无需暂停"
          : isEnded
            ? "本轮已结束"
            : snapshot.phase === "paused"
              ? "当前已暂停"
              : "当前状态不可暂停",
  };

  const end: G61ControlItem = {
    intent: "end",
    label: isSafetyPaused ? "结束并休息" : "结束",
    enabled: endEnabled,
    needsConfirm: false,
    disabledReason: endEnabled
      ? undefined
      : isPreview
        ? "动作预览不会结算训练"
        : isEnded
          ? "本轮已结束"
          : "当前无进行中的训练",
  };

  // 风险暂停下严格隐藏继续/恢复入口
  const resume: G61ControlItem | null =
    !isSafetyPaused && allowed.includes("request_resume")
      ? {
          intent: "request_resume",
          label: "恢复训练",
          enabled: awaitingIntent === null,
          needsConfirm: true,
        }
      : null;

  const secondary: G61ControlItem[] = [];
  if (!isSafetyPaused) {
    if (allowed.includes("repeat_demo")) {
      secondary.push({
        intent: "repeat_demo",
        label: "再看示范",
        enabled: awaitingIntent === null,
        needsConfirm: false,
      });
    }
    if (allowed.includes("change_hand")) {
      secondary.push({
        intent: "change_hand",
        label: `换${snapshot.hand === "right" ? "左手" : "右手"}`,
        enabled: awaitingIntent === null,
        needsConfirm: true,
      });
    }
    if (allowed.includes("change_view") && !isOrchard) {
      secondary.push({
        intent: "change_view",
        label: snapshot.view === "guided" ? "切回球" : "切跟练",
        enabled: awaitingIntent === null,
        needsConfirm: false,
      });
    } else if (allowed.includes("change_view") && isOrchard) {
      secondary.push({
        intent: "change_view",
        label: "切跟练",
        enabled: awaitingIntent === null,
        needsConfirm: false,
      });
    }
    if (isEnded && allowed.includes("feedback")) {
      secondary.push({
        intent: "feedback",
        label: "记录感受",
        enabled: awaitingIntent === null,
        needsConfirm: false,
      });
    }
  }

  let statusHint: string | null = null;
  if (isSafetyPaused) {
    statusHint = "风险暂停中：已锁定恢复与切换，仅允许结束休息或保持关麦。";
  } else if (awaitingIntent !== null) {
    statusHint = "正在等待宿主回执，仍可随时点击暂停或结束。";
  }

  return {
    isSafetyPaused,
    isEnded,
    isOrchard,
    pause,
    end,
    resume,
    secondary,
    statusHint,
  };
}
