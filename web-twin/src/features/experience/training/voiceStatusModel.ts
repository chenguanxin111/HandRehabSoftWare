/**
 * Pure presentation model for G61 `VoiceStatusBar`.
 * Strictly consumes C00 read-only `TrainingView` snapshots (`EXPERIENCE_VERSION = 1`).
 */

import type { TrainingView } from "../../../types/experience";
import type { StatusTone } from "../trainingCardModel";

export type VoiceEngineOption = TrainingView["engine"] | "auto";

export interface VoiceStateDescriptor {
  label: string;
  detailLabel: string;
  tone: StatusTone;
  isListening: boolean;
  isSpeaking: boolean;
  engineLabel: string;
}

export interface MicControlDescriptor {
  intent: "mute" | "unmute" | null;
  label: string;
  ariaLabel: string;
  enabled: boolean;
  isMutedVisual: boolean;
  disabledReason?: string;
}

export interface EngineChoiceDescriptor {
  value: VoiceEngineOption;
  label: string;
  active: boolean;
  enabled: boolean;
}

export const ENGINE_LABELS_ZH: Readonly<Record<VoiceEngineOption, string>> = {
  auto: "自动优选",
  realtime: "实时全双工",
  cascade: "级联回退",
  local: "仅本地提示",
  off: "关闭语音",
};

const ENGINE_OPTIONS: readonly VoiceEngineOption[] = [
  "auto",
  "realtime",
  "cascade",
  "local",
  "off",
];

export function deriveVoiceState(snapshot: TrainingView): VoiceStateDescriptor {
  const engineLabel = ENGINE_LABELS_ZH[snapshot.engine];

  switch (snapshot.voice) {
    case "connecting":
      return {
        label: "连接中",
        detailLabel: `正在连接${engineLabel}`,
        tone: "info",
        isListening: false,
        isSpeaking: false,
        engineLabel,
      };
    case "listening":
      if (snapshot.engine === "off") {
        return {
          label: "已关麦",
          detailLabel: "麦克风未开启",
          tone: "neutral",
          isListening: false,
          isSpeaking: false,
          engineLabel,
        };
      }
      return {
        label: "正在聆听",
        detailLabel: `${engineLabel} · 可随时打断或关麦`,
        tone: "success",
        isListening: true,
        isSpeaking: false,
        engineLabel,
      };
    case "speaking":
      return {
        label: "正在播报",
        detailLabel: `${engineLabel} · 开口或关麦可打断`,
        tone: "info",
        isListening: false,
        isSpeaking: true,
        engineLabel,
      };
    case "fallback":
      return {
        label: "已回退级联",
        detailLabel: "实时通道波动，已切换至级联语音",
        tone: "warning",
        isListening: false,
        isSpeaking: false,
        engineLabel,
      };
    case "unavailable":
      if (snapshot.engine === "local") {
        return {
          label: "离线 · 仅本地提示",
          detailLabel: "网络不可用，保留屏幕控制与本地提示",
          tone: "warning",
          isListening: false,
          isSpeaking: false,
          engineLabel,
        };
      }
      return {
        label: "权限或语音不可用",
        detailLabel: "麦克风权限或云端语音不可用，仍可触控操作",
        tone: "warning",
        isListening: false,
        isSpeaking: false,
        engineLabel,
      };
    case "off":
      return {
        label: "已关麦",
        detailLabel: "语音陪伴已关闭，不影响屏幕跟练",
        tone: "neutral",
        isListening: false,
        isSpeaking: false,
        engineLabel,
      };
  }
}

export function deriveMicControl(snapshot: TrainingView): MicControlDescriptor {
  const canMute = snapshot.allowed.includes("mute");
  const canUnmute = snapshot.allowed.includes("unmute");
  const isSafetyPaused = snapshot.phase === "safety_paused";

  if (canMute) {
    return {
      intent: "mute",
      label: "关麦",
      ariaLabel: "关闭麦克风（不暂停训练）",
      enabled: true,
      isMutedVisual: false,
    };
  }

  // 风险暂停下仅允许关麦，绝不自动提供开麦
  if (isSafetyPaused) {
    return {
      intent: null,
      label: "已关麦",
      ariaLabel: "风险暂停期间麦克风不可开启",
      enabled: false,
      isMutedVisual: true,
      disabledReason: "风险暂停期间仅允许结束休息或保持关麦",
    };
  }

  if (canUnmute) {
    return {
      intent: "unmute",
      label: "开麦",
      ariaLabel: "开启语音陪伴麦克风",
      enabled: true,
      isMutedVisual: true,
    };
  }

  return {
    intent: null,
    label: snapshot.voice === "unavailable" ? "不可用" : "已关麦",
    ariaLabel: "当前不可切换麦克风",
    enabled: false,
    isMutedVisual: true,
    disabledReason:
      snapshot.voice === "unavailable"
        ? "当前离线或无麦克风权限，仍可直接触控暂停/结束"
        : "当前状态未开放麦克风开关",
  };
}

export function deriveEngineChoices(
  snapshot: TrainingView
): readonly EngineChoiceDescriptor[] {
  const allowed =
    snapshot.phase !== "safety_paused" &&
    snapshot.allowed.includes("change_engine");
  return ENGINE_OPTIONS.map((value) => ({
    value,
    label: ENGINE_LABELS_ZH[value],
    active: value === snapshot.engine,
    enabled: allowed && value !== snapshot.engine,
  }));
}
