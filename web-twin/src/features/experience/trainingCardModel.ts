/**
 * Pure presentation model for G00 TrainingStageCard & TrainingControlBar.
 * Strictly consumes C00 read-only `TrainingView` snapshots (`EXPERIENCE_VERSION = 1`).
 */

import type {
  Hand,
  Intent,
  IntentEvent,
  Phase,
  TargetFinger,
  TrainingView,
  ViewMode,
} from "../../types/experience";

export const FINGER_LABEL_ZH: Readonly<Record<TargetFinger, string>> = {
  1: "食指",
  2: "中指",
  3: "无名指",
  4: "小指",
};

export const HAND_LABEL_ZH: Readonly<Record<Hand, string>> = {
  left: "左手",
  right: "右手",
};

export const VIEW_LABEL_ZH: Readonly<Record<ViewMode, string>> = {
  guided: "规范跟练",
  table_tennis: "慢速回球",
  orchard: "抓取苹果",
  glove_preview: "手套预览",
};

export type CardTheme = "light" | "dark" | "danger";
export type StatusTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface ControlDescriptor {
  id: string;
  intent: Intent;
  label: string;
  enabled: boolean;
  disabledReason?: string;
  variant: "primary" | "pause" | "end" | "secondary" | "danger";
}

export interface BadgeDescriptor {
  label: string;
  tone: StatusTone;
}

export interface VoiceStatusDescriptor {
  label: string;
  tone: StatusTone;
  isListening: boolean;
  engineLabel: string;
}

export interface MetricDescriptor {
  label: string;
  value: string;
  sublabel?: string;
}

export interface DisabledReasonItem {
  controlLabel: string;
  reason: string;
}

export interface TrainingCardModel {
  theme: CardTheme;
  phaseBadge: BadgeDescriptor;
  trackingBadge: BadgeDescriptor;
  voiceStatus: VoiceStatusDescriptor;
  handFingerLabel: string;
  sourceLabel: string;
  isPreviewOnly: boolean;
  isSafetyPaused: boolean;
  titleText: string;
  subtitleText: string;
  metrics: readonly MetricDescriptor[];
  emptyMetricNotice: string | null;
  primaryControl: ControlDescriptor | null;
  pauseControl: ControlDescriptor;
  endControl: ControlDescriptor;
  secondaryControls: readonly ControlDescriptor[];
  disabledReasons: readonly DisabledReasonItem[];
  showResumeControl: boolean;
}

/** Formats remaining duration in milliseconds as `MM:SS`, or `"不计时"` when null. */
export function formatRemainingTime(remainingMs: number | null): string {
  if (remainingMs === null || !Number.isFinite(remainingMs)) return "不计时";
  const clampedSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(clampedSec / 60);
  const secs = clampedSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function buildIntentEvent<K extends Intent>(
  snapshot: TrainingView,
  intent: K,
  ...payloadArgs: Extract<IntentEvent, { intent: K }> extends { payload: infer P }
    ? [payload: P]
    : []
): Extract<IntentEvent, { intent: K }> {
  const base = {
    sessionId: snapshot.sessionId,
    revision: snapshot.revision,
    intent,
  };
  if (payloadArgs.length > 0) {
    return { ...base, payload: payloadArgs[0] } as Extract<
      IntentEvent,
      { intent: K }
    >;
  }
  return base as Extract<IntentEvent, { intent: K }>;
}

function getPhaseBadge(phase: Phase, isPreview: boolean): BadgeDescriptor {
  if (isPreview) return { label: "仅演示 · 不计次", tone: "info" };
  switch (phase) {
    case "idle":
      return { label: "待校准 / 未开始", tone: "neutral" };
    case "calibrating":
      return { label: "校准中", tone: "info" };
    case "ready":
      return { label: "已就位", tone: "success" };
    case "running":
      return { label: "跟练进行中", tone: "success" };
    case "resting":
      return { label: "组间休息", tone: "info" };
    case "tracking_lost":
      return { label: "追踪中断", tone: "warning" };
    case "paused":
      return { label: "已手动暂停", tone: "warning" };
    case "safety_paused":
      return { label: "风险暂停", tone: "danger" };
    case "ended":
      return { label: "已结束", tone: "neutral" };
  }
}

function getTrackingBadge(
  tracking: TrainingView["tracking"],
  isPreview: boolean
): BadgeDescriptor {
  if (isPreview) return { label: "无传感器采集", tone: "neutral" };
  switch (tracking) {
    case "ready":
      return { label: "追踪正常", tone: "success" };
    case "wrong_hand":
      return { label: "检测到另一只手", tone: "warning" };
    case "lost":
      return { label: "未看清目标指", tone: "warning" };
    case "unknown":
      return { label: "尚未采集", tone: "neutral" };
  }
}

function getEngineLabel(engine: TrainingView["engine"]): string {
  switch (engine) {
    case "realtime":
      return "实时语音";
    case "cascade":
      return "级联语音";
    case "local":
      return "仅本地提示";
    case "off":
      return "语音未启用";
  }
}

function getVoiceStatus(snapshot: TrainingView): VoiceStatusDescriptor {
  const engineLabel = getEngineLabel(snapshot.engine);
  switch (snapshot.voice) {
    case "listening":
      return {
        label: "正在聆听",
        tone: "success",
        isListening: true,
        engineLabel,
      };
    case "speaking":
      return {
        label: "正在播报",
        tone: "info",
        isListening: false,
        engineLabel,
      };
    case "connecting":
      return {
        label: "连接中",
        tone: "info",
        isListening: false,
        engineLabel,
      };
    case "fallback":
      return {
        label: "已切回级联语音",
        tone: "warning",
        isListening: false,
        engineLabel,
      };
    case "unavailable":
      return {
        label: "语音不可用",
        tone: "warning",
        isListening: false,
        engineLabel,
      };
    case "off":
      return {
        label: "已关麦",
        tone: "neutral",
        isListening: false,
        engineLabel,
      };
  }
}

function hasIntent(snapshot: TrainingView, intent: Intent): boolean {
  return snapshot.allowed.includes(intent);
}

function getTheme(snapshot: TrainingView): CardTheme {
  if (snapshot.phase === "safety_paused") return "danger";
  if (
    snapshot.phase === "running" ||
    snapshot.phase === "resting" ||
    snapshot.phase === "tracking_lost" ||
    snapshot.phase === "paused"
  ) {
    return "dark";
  }
  return "light";
}

function getPauseDisabledReason(snapshot: TrainingView): string {
  if (snapshot.view === "glove_preview") {
    return "当前为未连接设备的动作预览，未启动训练计时，无需暂停";
  }
  if (snapshot.phase === "safety_paused") {
    return "已处于风险暂停锁定状态，计时与计次已冻结";
  }
  if (snapshot.phase === "idle") {
    return "尚未开始训练，完成示范或校准后即可开启跟练";
  }
  if (snapshot.phase === "ended") {
    return "本轮已结束，可记录感受或重新查看计划";
  }
  if (snapshot.phase === "paused") {
    return "当前已暂停，确认准备就绪后可申请恢复";
  }
  return "当前状态不允许暂停";
}

function getEndDisabledReason(snapshot: TrainingView): string {
  if (snapshot.view === "glove_preview") {
    return "当前为动作预览，不会生成或结算训练记录";
  }
  if (snapshot.phase === "idle") {
    return "尚未开始训练，无需结束本轮";
  }
  if (snapshot.phase === "ended") {
    return "本轮已结束并等待记录反馈或同步";
  }
  return "当前状态无进行中的训练会话";
}

export function deriveTrainingCardModel(
  snapshot: TrainingView
): TrainingCardModel {
  const isPreview = snapshot.view === "glove_preview";
  const isSafetyPaused = snapshot.phase === "safety_paused";
  const theme = getTheme(snapshot);
  const handText = HAND_LABEL_ZH[snapshot.hand];
  const fingerText =
    snapshot.finger !== null ? FINGER_LABEL_ZH[snapshot.finger] : "整手";
  const handFingerLabel = `${handText}${fingerText}`;

  const metrics: MetricDescriptor[] = [];
  let emptyMetricNotice: string | null = null;

  if (isPreview) {
    emptyMetricNotice =
      "动作预览仅驱动展示模型，不采集传感器、不产生训练次数或评分。";
  } else if (
    snapshot.completedReps !== null ||
    snapshot.targetReps !== null ||
    snapshot.remainingMs !== null
  ) {
    const repsText =
      snapshot.completedReps !== null && snapshot.targetReps !== null
        ? `${snapshot.completedReps} / ${snapshot.targetReps}`
        : snapshot.completedReps !== null
          ? `${snapshot.completedReps}`
          : "待定";
    metrics.push({ label: "已完成", value: repsText, sublabel: "次" });
    metrics.push({
      label: "剩余时间",
      value: formatRemainingTime(snapshot.remainingMs),
    });
  } else {
    emptyMetricNotice =
      "尚无有效测量记录，不会展示默认角度、评分或进度环。";
  }

  let primaryControl: ControlDescriptor | null = null;
  if (isPreview) {
    primaryControl = {
      id: "primary-repeat-demo",
      intent: "repeat_demo",
      label: "演示单指屈伸",
      enabled: hasIntent(snapshot, "repeat_demo"),
      disabledReason: hasIntent(snapshot, "repeat_demo")
        ? undefined
        : "当前不可触发演示动画",
      variant: "primary",
    };
  } else if (isSafetyPaused) {
    primaryControl = {
      id: "primary-feedback",
      intent: "feedback",
      label: "记录不适反馈",
      enabled: hasIntent(snapshot, "feedback"),
      disabledReason: hasIntent(snapshot, "feedback")
        ? undefined
        : "当前无法记录反馈，请先结束本轮",
      variant: "danger",
    };
  } else if (snapshot.phase === "idle" && hasIntent(snapshot, "calibrate")) {
    primaryControl = {
      id: "primary-calibrate",
      intent: "calibrate",
      label: "开始校准",
      enabled: true,
      variant: "primary",
    };
  } else if (
    (snapshot.phase === "ready" || snapshot.phase === "paused") &&
    hasIntent(snapshot, "start")
  ) {
    primaryControl = {
      id: "primary-start",
      intent: "start",
      label: "开始跟练",
      enabled: true,
      variant: "primary",
    };
  } else if (snapshot.phase === "paused" && hasIntent(snapshot, "request_resume")) {
    primaryControl = {
      id: "primary-resume",
      intent: "request_resume",
      label: "确认继续",
      enabled: true,
      variant: "primary",
    };
  } else if (snapshot.phase === "ended" && hasIntent(snapshot, "feedback")) {
    primaryControl = {
      id: "primary-feedback-ended",
      intent: "feedback",
      label: "填写本轮感受",
      enabled: true,
      variant: "primary",
    };
  }

  const pauseEnabled = !isSafetyPaused && !isPreview && hasIntent(snapshot, "pause");
  const pauseControl: ControlDescriptor = {
    id: "ctrl-pause",
    intent: "pause",
    label: isSafetyPaused ? "已风险暂停" : "暂停训练",
    enabled: pauseEnabled,
    disabledReason: pauseEnabled ? undefined : getPauseDisabledReason(snapshot),
    variant: "pause",
  };

  const endEnabled = !isPreview && hasIntent(snapshot, "end");
  const endControl: ControlDescriptor = {
    id: "ctrl-end",
    intent: "end",
    label: isSafetyPaused ? "结束并休息" : "结束本轮",
    enabled: endEnabled,
    disabledReason: endEnabled ? undefined : getEndDisabledReason(snapshot),
    variant: isSafetyPaused ? "danger" : "end",
  };

  const secondaryControls: ControlDescriptor[] = [];

  if (!isPreview && !isSafetyPaused && hasIntent(snapshot, "repeat_demo")) {
    secondaryControls.push({
      id: "sec-demo",
      intent: "repeat_demo",
      label: "再看示范",
      enabled: true,
      variant: "secondary",
    });
  } else if (isPreview && hasIntent(snapshot, "repeat_demo")) {
    secondaryControls.push({
      id: "sec-stop-hint",
      intent: "repeat_demo",
      label: "回中姿态",
      enabled: true,
      variant: "secondary",
    });
  }

  if (hasIntent(snapshot, "change_hand")) {
    secondaryControls.push({
      id: "sec-hand",
      intent: "change_hand",
      label: `换为${snapshot.hand === "right" ? "左手" : "右手"}`,
      enabled: true,
      variant: "secondary",
    });
  }

  if (!isSafetyPaused) {
    if (hasIntent(snapshot, "mute")) {
      secondaryControls.push({
        id: "sec-mute",
        intent: "mute",
        label: "关麦（不停练）",
        enabled: true,
        variant: "secondary",
      });
    } else if (hasIntent(snapshot, "unmute")) {
      secondaryControls.push({
        id: "sec-unmute",
        intent: "unmute",
        label: "开启陪伴麦",
        enabled: true,
        variant: "secondary",
      });
    }
  }

  if (hasIntent(snapshot, "change_view")) {
    secondaryControls.push({
      id: "sec-view",
      intent: "change_view",
      label: snapshot.view === "guided" ? "切慢速回球" : "切回跟练",
      enabled: true,
      variant: "secondary",
    });
  }

  const disabledReasons: DisabledReasonItem[] = [];
  if (!pauseControl.enabled && pauseControl.disabledReason) {
    disabledReasons.push({
      controlLabel: pauseControl.label,
      reason: pauseControl.disabledReason,
    });
  }
  if (!endControl.enabled && endControl.disabledReason) {
    disabledReasons.push({
      controlLabel: endControl.label,
      reason: endControl.disabledReason,
    });
  }
  if (isSafetyPaused) {
    disabledReasons.push({
      controlLabel: "继续训练",
      reason: "风险暂停期间不提供继续入口；请先结束休息",
    });
  } else if (isPreview) {
    disabledReasons.push({
      controlLabel: "保存 / 计次",
      reason: "预览模式不连接实体设备，不会写入基线、档案或云端同步队列",
    });
  } else if (snapshot.allowed.length === 0) {
    disabledReasons.push({
      controlLabel: "全部操作",
      reason: "当前建议已不可执行，请返回首页或重新核对最新方案",
    });
  }

  const titleText = isPreview
    ? `${handFingerLabel} · 单指屈伸`
    : snapshot.goalLabel ?? `${handFingerLabel} · 准备开始`;

  const subtitleText = isSafetyPaused
    ? "已冻结计时与计次，请先结束本轮并记录不适感受。"
    : snapshot.hint;

  return {
    theme,
    phaseBadge: getPhaseBadge(snapshot.phase, isPreview),
    trackingBadge: getTrackingBadge(snapshot.tracking, isPreview),
    voiceStatus: getVoiceStatus(snapshot),
    handFingerLabel,
    sourceLabel: snapshot.sourceLabel,
    isPreviewOnly: isPreview,
    isSafetyPaused,
    titleText,
    subtitleText,
    metrics,
    emptyMetricNotice,
    primaryControl,
    pauseControl,
    endControl,
    secondaryControls,
    disabledReasons,
    // 风险暂停下严格隐藏任何继续入口
    showResumeControl: !isSafetyPaused && hasIntent(snapshot, "request_resume"),
  };
}
