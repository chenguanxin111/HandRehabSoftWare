/**
 * Dev-only synthetic scenarios for G71 `SessionSummary` and `ProgressTrend`.
 * Never imported by production. Strictly non-clinical synthetic examples.
 */

import type {
  ProgressTrendData,
  SessionSummaryData,
} from "../../features/experience";

export interface G71Scenario {
  key: "valid" | "empty" | "simulation" | "incomparable" | "insufficient";
  label: string;
  summary: SessionSummaryData;
  trend: ProgressTrendData;
}

export const G71_SCENARIOS: readonly G71Scenario[] = [
  {
    key: "valid",
    label: "有效记录",
    summary: {
      sessionId: "demo-g71-valid",
      revision: 4,
      kind: "valid",
      hand: "right",
      finger: 1,
      taskLabel: "右手食指 · 单指屈伸",
      sourceLabel: "视觉 · 后置摄像头",
      completedReps: 4,
      targetReps: 5,
      activeDurationMs: 128000,
      stopReason: "主动结束本轮",
      qualityNote: "大部分帧清晰，1 次短时出画未计入",
      uncountedReasons: [
        { code: "out_of_frame", label: "指尖离开画面", count: 1 },
        { code: "short_hold", label: "保持时间不足", count: 1 },
      ],
      syncStatusLabel: "已存本机 · 待同步",
      initialFeedback: {
        fatigue: 2,
        discomfort: false,
        wantsAgain: true,
        preferredView: "table_tennis",
      },
    },
    trend: {
      comparability: "comparable",
      metricLabel: "完成次数趋势（右手食指）",
      unit: "次",
      sourceLabel: "视觉 · 后置摄像头",
      scopeLabel: "右手 · 食指单指屈伸 · 同一校准版本",
      reasonText: null,
      points: [
        { id: "p1", dateLabel: "12/12", value: 3 },
        { id: "p2", dateLabel: "12/14", value: 4 },
        { id: "p3", dateLabel: "12/16", value: 4 },
        { id: "p4", dateLabel: "12/19", value: 5 },
      ],
    },
  },
  {
    key: "empty",
    label: "空数据",
    summary: {
      sessionId: null,
      revision: 0,
      kind: "empty",
      hand: "right",
      finger: 1,
      taskLabel: null,
      sourceLabel: "视觉 · 示例",
      completedReps: null,
      targetReps: null,
      activeDurationMs: null,
      stopReason: null,
      qualityNote: null,
      uncountedReasons: [],
      syncStatusLabel: null,
    },
    trend: {
      comparability: "empty",
      metricLabel: "历史趋势",
      unit: "次",
      sourceLabel: "个人档案",
      scopeLabel: null,
      reasonText: null,
      points: [],
    },
  },
  {
    key: "simulation",
    label: "仿真样本",
    summary: {
      sessionId: "sim-preview-01",
      revision: 1,
      kind: "simulation",
      hand: "right",
      finger: 1,
      taskLabel: "右手食指 · 预览样本",
      sourceLabel: "仿真 / 动作预览（隔离）",
      completedReps: 5,
      targetReps: 5,
      activeDurationMs: 60000,
      stopReason: "演示播放结束",
      qualityNote: "非真实传感器采集，已与个人档案隔离",
      uncountedReasons: [],
      syncStatusLabel: "仅内存演示",
    },
    trend: {
      comparability: "simulation",
      metricLabel: "完成次数趋势",
      unit: "次",
      sourceLabel: "仿真 / 动作预览（隔离）",
      scopeLabel: null,
      reasonText: null,
      points: [
        { id: "s1", dateLabel: "演示1", value: 5 },
        { id: "s2", dateLabel: "演示2", value: 5 },
      ],
    },
  },
  {
    key: "incomparable",
    label: "条件不可比",
    summary: {
      sessionId: "demo-g71-incomp",
      revision: 2,
      kind: "incomparable",
      hand: "left",
      finger: 2,
      taskLabel: "左手中指 · 单指屈伸",
      sourceLabel: "视觉 · 前置摄像头",
      completedReps: 3,
      targetReps: 5,
      activeDurationMs: 95000,
      stopReason: "用户主动结束",
      qualityNote: "与上次记录的手别或镜头方向不同",
      uncountedReasons: [
        { code: "wrong_hand", label: "检测到另一只手", count: 2 },
      ],
      syncStatusLabel: "仅本机保存",
    },
    trend: {
      comparability: "incomparable",
      metricLabel: "完成次数趋势",
      unit: "次",
      sourceLabel: "跨条件历史",
      scopeLabel: "上次为右手后置，本次为左手前置",
      reasonText: "手别、目标指或采集镜头不一致，暂不连线对比，避免误导。",
      points: [
        { id: "i1", dateLabel: "12/15", value: 4 },
        { id: "i2", dateLabel: "12/19", value: 3 },
      ],
    },
  },
  {
    key: "insufficient",
    label: "数据不足",
    summary: {
      sessionId: "demo-g71-insuff",
      revision: 3,
      kind: "insufficient",
      hand: "right",
      finger: 1,
      taskLabel: "右手食指 · 单指屈伸",
      sourceLabel: "视觉 · 后置摄像头",
      completedReps: 1,
      targetReps: 5,
      activeDurationMs: 42000,
      stopReason: "多次遮挡后结束",
      qualityNote: "有效关键点帧比例偏低，建议调整取景光线与距离",
      uncountedReasons: [
        { code: "occluded", label: "手指遮挡", count: 3 },
        { code: "lost", label: "目标离开画面", count: 2 },
      ],
      syncStatusLabel: "已存本机",
    },
    trend: {
      comparability: "insufficient",
      metricLabel: "完成次数趋势（右手食指）",
      unit: "次",
      sourceLabel: "视觉 · 后置摄像头",
      scopeLabel: "右手 · 食指单指屈伸",
      reasonText: "目前只有 1 次同口径记录，至少需 2 次再展示趋势。",
      points: [{ id: "u1", dateLabel: "12/19", value: 1 }],
    },
  },
];
