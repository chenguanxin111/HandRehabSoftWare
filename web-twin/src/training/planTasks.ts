import { taskBudget } from "./taskBudget";
/**
 * Single source of truth for dynamic task lists shared by `HomePage` and `PlanDetailPage`.
 *
 * Eliminates hardcoded "剩余关数 × 4", fixed 3-level templates, and 40%/35%/25% splits:
 * - Uncalibrated accounts (`!baseline && !adoptedPrescription && handRecords.length === 0`)
 *   get an honest `isUncalibrated = true` state with NO fabricated degrees, duration, or %.
 * - Effective task count and estimated minutes follow `adoptedPrescription` or the user's
 *   saved `preferredMinutes` (`readMinutes(hand)`), matching `resolveExtensionConfig()`.
 */

import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import type {
  LocalSessionRecord,
  RehabPrescription,
  TrainingHand,
} from "../types/protocol";
import { handLabelZh, type HandBaseline } from "./baselineStore";
import { resolveExtensionConfig } from "./extensionTracker";

export type DynamicTaskKind = "extension" | "pinch" | "games";

export interface DynamicTaskItem {
  id: string;
  kind: DynamicTaskKind;
  title: string;
  cue: string;
  estMinutes: number;
  targetReps: number;
  completed: boolean;
  steps: readonly string[];
  accent: "blue" | "rose" | "emerald";
}

export interface TodayPlanState {
  isUncalibrated: boolean;
  hasAdoptedPlan: boolean;
  sourceLabel: string;
  planTitle: string;
  focusFinger: number | null;
  focusLabel: string;
  targetDeg: number | null;
  holdSec: number | null;
  targetSets: number | null;
  totalEstMinutes: number | null;
  remainingEstMinutes: number | null;
  completedCount: number;
  totalCount: number;
  progressPct: number;
  tasks: readonly DynamicTaskItem[];
  nextTask: DynamicTaskItem | null;
}

export interface PlanDiffEntry {
  key: string;
  label: string;
  currentValue: string;
  candidateValue: string;
  changed: boolean;
}

export function buildTodayPlanState(params: {
  hand: TrainingHand;
  baseline: HandBaseline | null;
  adoptedPrescription: RehabPrescription | null;
  handRecords: readonly LocalSessionRecord[];
  todayRecords: readonly LocalSessionRecord[];
  playedToday?: boolean;
  preferredMinutes: number | null;
  /** When true (e.g. PlanDetailPage previewing a candidate), renders tasks even if uncalibrated. */
  previewCandidate?: RehabPrescription | null;
}): TodayPlanState {
  const {
    hand,
    baseline,
    adoptedPrescription,
    handRecords,
    todayRecords,
    preferredMinutes,
    previewCandidate = null,
  } = params;

  const handZh = handLabelZh(hand);
  const activePlan = previewCandidate ?? adoptedPrescription;

  const isUncalibrated =
    !activePlan && !baseline && handRecords.length === 0;

  if (isUncalibrated) {
    return {
      isUncalibrated: true,
      hasAdoptedPlan: false,
      sourceLabel: "尚未建立有效校准",
      planTitle: `${handZh}待校准`,
      focusFinger: null,
      focusLabel: "待校准",
      targetDeg: null,
      holdSec: null,
      targetSets: null,
      totalEstMinutes: preferredMinutes,
      remainingEstMinutes: null,
      completedCount: 0,
      totalCount: 0,
      progressPct: 0,
      tasks: [],
      nextTask: null,
    };
  }

  const extCfg = resolveExtensionConfig(false, activePlan && { ...activePlan, userConfirmed: true });
  const targetDeg = extCfg.flexTargetDeg;
  const holdSec = extCfg.holdMs / 1000;
  const targetSets = extCfg.targetSets;
  const totalExtReps = extCfg.repsPerSet * extCfg.targetSets;

  const focusFinger =
    activePlan && activePlan.focusFingers.length > 0
      ? activePlan.focusFingers[0]
      : baseline && baseline.weakestFinger >= 0
        ? baseline.weakestFinger
        : null;
  const focusName =
    focusFinger !== null && focusFinger >= 0 && focusFinger <= 4
      ? FINGER_NAMES_ZH[focusFinger]
      : null;
  const focusLabel = activePlan
    ? activePlan.planSummary.title
    : focusName
      ? `${focusName}优先`
      : "日常基础跟练";

  // 预计总时长：优先已采纳/候选方案，其次用户常用时间偏好，绝不写死 12/15 混用
  const totalEstMinutes =
    activePlan?.planSummary.durationMin ?? preferredMinutes ?? 8;

  const { labels: mins, extensionSec, pinchSec } = taskBudget(activePlan, totalEstMinutes);
  const taskCount = mins.length;
  const todayModes = new Set(todayRecords.filter(r => {
    const run = r.assessment.execution;
    return r.completedReps >= r.targetReps && r.targetReps > 0 &&
      (!activePlan || (run?.prescriptionId === activePlan.prescriptionId &&
        run.version === (activePlan.version ?? null) && run.stop === "target"));
  }).map(r => r.mode));
  const doneExt = todayModes.has("twin_extension");
  const donePinch = todayModes.has("twin_pinch");
  const doneGames = params.playedToday ?? todayModes.has("game_orchard");

  const tasks: DynamicTaskItem[] = [
    {
      id: "task-extension",
      kind: "extension",
      title: "五指舒缓伸展",
      cue: `目标 ≥${targetDeg}° · 保持 ${holdSec}s · ${totalExtReps} 次 · 组间 ${(extCfg.restMs ?? 0)/1000}s${activePlan ? " · 上限 " + extensionSec + "s" : ""}`,
      estMinutes: mins[0],
      targetReps: totalExtReps,
      completed: doneExt,
      accent: "blue",
      steps: [
        "前臂轻靠桌面，保持手腕稳定不借力。",
        `匀速张开${handZh}五指，在无痛舒适范围内活动。`,
        `屈曲至 ≥${targetDeg}° 保持 ${holdSec} 秒后慢慢打开，共 ${targetSets} 组（合计 ${totalExtReps} 次）。`,
      ],
    },
  ];

  if (taskCount >= 2) {
    tasks.push({
      id: "task-pinch",
      kind: "pinch",
      title: "拇指对指练习",
      cue: `每指 3 次${activePlan ? " · 上限 " + pinchSec + "s" : ""} · ${focusName ? `留意${focusName}` : "稳住手腕"}`,
      estMinutes: mins[1],
      targetReps: 12,
      completed: donePinch,
      accent: "emerald",
      steps: [
        `用${handZh}拇指与${focusFinger && focusFinger >= 1 ? FINGER_NAMES_ZH[focusFinger] : "食指"}指腹轻轻对触成“O”形。`,
        `保持 ${activePlan ? holdSec : 0.26} 秒后缓慢张开，其余手指自然放松。`,
        "若有不适请立刻暂停休息。",
      ],
    });
  }

  if (taskCount >= 3) {
    tasks.push({
      id: "task-games",
      kind: "games",
      title: "趣味游戏",
      cue: "任选一款游戏练习",
      estMinutes: mins[2],
      targetReps: 1,
      completed: doneGames,
      accent: "rose",
      steps: [
        "在趣味游戏中选择一种玩法。",
        "跟随示范练习，觉得不适可随时停止。",
        "保存一局记录即可完成今天的游戏任务。",
      ],
    });
  }

  const completedCount = tasks.filter((t) => t.completed).length;
  const remainingTasks = tasks.filter((t) => !t.completed);
  const remainingEstMinutes = remainingTasks.reduce(
    (sum, t) => sum + t.estMinutes,
    0
  );
  const progressPct = tasks.length
    ? Math.round((completedCount / tasks.length) * 100)
    : 0;

  const sourceLabel = activePlan
    ? ["cloud_agent", "reviewed"].includes(activePlan.generatedBy) ? "云端方案 · V" + activePlan.version : activePlan.generatedBy === "offline_rules"
      ? "已采纳 · 端侧规则方案"
      : "已采纳 · 云端智能体方案"
    : baseline
      ? "依据本地校准基线"
      : "依据近期训练记录";

  return {
    isUncalibrated: false,
    hasAdoptedPlan: Boolean(adoptedPrescription),
    sourceLabel,
    planTitle: activePlan ? activePlan.planSummary.title : `${handZh}当日跟练`,
    focusFinger,
    focusLabel,
    targetDeg,
    holdSec,
    targetSets,
    totalEstMinutes,
    remainingEstMinutes,
    completedCount,
    totalCount: tasks.length,
    progressPct,
    tasks,
    nextTask: remainingTasks[0] ?? null,
  };
}

/** Computes side-by-side comparison rows between an active plan and a candidate plan. */
export function computePlanDiffRows(
  current: RehabPrescription | null,
  candidate: RehabPrescription
): readonly PlanDiffEntry[] {
  const curFocus =
    current && current.focusFingers.length > 0
      ? current.focusFingers.map((i) => FINGER_NAMES_ZH[i]).join("、")
      : "未设置";
  const nextFocus =
    candidate.focusFingers.length > 0
      ? candidate.focusFingers.map((i) => FINGER_NAMES_ZH[i]).join("、")
      : "整手";

  const rows: Omit<PlanDiffEntry, "changed">[] = [
    {
      key: "deg",
      label: "目标屈曲角",
      currentValue: current ? `≥ ${Math.round(current.targetFlexionDeg)}°` : "尚未采纳",
      candidateValue: `≥ ${Math.round(candidate.targetFlexionDeg)}°`,
    },
    {
      key: "hold",
      label: "保持时长",
      currentValue: current ? `${(current.holdMs / 1000).toFixed(1)} 秒` : "尚未采纳",
      candidateValue: `${(candidate.holdMs / 1000).toFixed(1)} 秒`,
    },
    {
      key: "rest", label: "组间休息",
      currentValue: current ? (current.restSec ?? 15) + " 秒" : "尚未采纳",
      candidateValue: (candidate.restSec ?? 15) + " 秒",
    }, {
      key: "reps", label: "每组次数",
      currentValue: current ? String(current.repsPerSet ?? 3) : "尚未采纳",
      candidateValue: String(candidate.repsPerSet ?? 3),
    }, {
      key: "cycles",
      label: "训练组数",
      currentValue: current ? `${current.planSummary.cycles} 组` : "尚未采纳",
      candidateValue: `${candidate.planSummary.cycles} 组`,
    },
    {
      key: "duration",
      label: "预计时长",
      currentValue: current ? `约 ${current.planSummary.durationMin} 分钟` : "尚未采纳",
      candidateValue: `约 ${candidate.planSummary.durationMin} 分钟`,
    },
    {
      key: "focus",
      label: "重点照顾",
      currentValue: curFocus,
      candidateValue: nextFocus,
    },
  ];

  return rows.map((row) => ({
    ...row,
    changed: row.currentValue !== row.candidateValue,
  }));
}
