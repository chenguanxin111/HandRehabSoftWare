/**
 * M3 离线规则版康复助手与结构化知识库（零外网，M4 接云端 RAG + LLM 后无缝升级）：
 * - 基于本地五维报告与个人基线生成符合安全护栏的 `RehabPrescription`；
 * - 支撑 P05a 快捷问答（方案微调 / 动作答疑 / 饮食护理）、嵌入方案卡片与晨僵热敷指南。
 */

import type {
  FiveDimAssessment,
  KnowledgeCitation,
  RehabPrescription,
} from "../types/protocol";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import type { HandBaseline } from "../training/baselineStore";

export const OFFLINE_KNOWLEDGE_BASE: readonly KnowledgeCitation[] = [
  {
    docId: "kb_rom_ext_01",
    title: "单指伸展与握持协同训练指南",
    snippet: "先以五指伸展激活主动伸指肌群，再配合任务导向抓握，有助于降低异常屈曲代偿。",
  },
  {
    docId: "kb_morning_stiff_02",
    title: "晨僵缓解与温水热敷护理原则",
    snippet: "训练前可用 38~42℃ 温水浸泡或热毛巾敷手 5~8 分钟，软化关节囊后再轻柔活动。",
  },
  {
    docId: "kb_safety_load_03",
    title: "居家康复安全边界与疲劳降载",
    snippet: "遵循无痛、循序渐进原则；主观疲劳达到 4 级以上时应自动下调目标角度与单次时长。",
  },
  {
    docId: "kb_pinch_indep_04",
    title: "拇指对指与手指独立分离练习",
    snippet: "食指至小指依次与拇指指腹轻触，其余三指保持自然伸直，减少非目标指伴随弯曲。",
  },
];

export const SAFETY_NOTICE_ZH =
  "本建议仅供居家康复与手部日常养护参考，不构成医疗诊断；若出现疼痛或痉挛加重请立即停止。";

/** 安全护栏：限制目标角度 [35°, 80°]，高疲劳（>= 4）自动降载。 */
export function applySafetyGuard(rx: RehabPrescription, fatigue = 0): RehabPrescription {
  let targetFlexionDeg = Math.max(35, Math.min(80, rx.targetFlexionDeg));
  let durationSec = Math.max(300, Math.min(1800, rx.durationSec));
  let difficulty = rx.difficulty;
  let cycles = rx.planSummary.cycles;
  let intensityLabel = rx.planSummary.intensityLabel;

  if (fatigue >= 4) {
    targetFlexionDeg = Math.max(40, targetFlexionDeg - 10);
    durationSec = Math.min(durationSec, 600);
    difficulty = 1;
    cycles = 2;
    intensityLabel = "轻柔恢复";
  }

  return {
    ...rx,
    targetFlexionDeg,
    durationSec,
    difficulty,
    planSummary: {
      ...rx.planSummary,
      cycles,
      durationMin: Math.round(durationSec / 60),
      intensityLabel,
    },
    safetyNotice: SAFETY_NOTICE_ZH,
  };
}

/** 根据最新五维报告或基线生成 4 周个性化离线康复处方。 */
export function generateOfflinePrescription(params: {
  latestAssessment?: FiveDimAssessment | null;
  baseline?: HandBaseline | null;
  difficultyOverride?: 1 | 2 | 3;
  now?: number;
}): RehabPrescription {
  const { latestAssessment, baseline, difficultyOverride } = params;
  const now = params.now ?? Date.now();

  const weakFromReport =
    latestAssessment && latestAssessment.weakestFinger >= 0
      ? latestAssessment.weakestFinger
      : -1;
  const weakFromBaseline =
    baseline && baseline.weakestFinger >= 0 ? baseline.weakestFinger : -1;
  const focusFinger = weakFromReport >= 0 ? weakFromReport : weakFromBaseline;

  const overall = latestAssessment?.overall ?? 74;
  const fatigue = latestAssessment?.userFeedback.fatigue ?? 0;

  let difficulty: 1 | 2 | 3 =
    difficultyOverride ?? (overall >= 84 ? 3 : overall >= 65 ? 2 : 1);
  if (fatigue >= 4 && !difficultyOverride) difficulty = 1;

  const targetFlexionDeg = difficulty === 1 ? 50 : difficulty === 2 ? 60 : 68;
  const durationSec = difficulty === 1 ? 600 : difficulty === 2 ? 900 : 1080;
  const cycles = difficulty === 1 ? 2 : 3;
  const intensityLabel =
    difficulty === 1 ? "轻柔强度" : difficulty === 2 ? "中等强度" : "进阶强度";

  const focusName = focusFinger >= 0 ? FINGER_NAMES_ZH[focusFinger] : null;
  const title = focusName ? `重点 · ${focusName}伸展` : "重点 · 伸展与对指";

  const rationale = focusName
    ? `${focusName}主动屈伸幅度相对偏弱，建议先完成五指伸展激活，再结合抓取苹果与拇指对指巩固协同。`
    : "当前五指活动较为均衡，建议以抓取苹果结合四指对指练习，稳步提升精细控制与流畅度。";

  const raw: RehabPrescription = {
    prescriptionId: `rx_offline_${now}`,
    targetMode:
      latestAssessment && latestAssessment.dimensions.synergy < 72
        ? "twin_pinch"
        : "twin_extension",
    focusFingers: focusFinger >= 0 ? [focusFinger] : [1, 2],
    targetFlexionDeg,
    holdMs: difficulty === 1 ? 450 : 600,
    difficulty,
    durationSec,
    planSummary: {
      title,
      cycles,
      gamesIncluded: ["抓取苹果", "拇指对指"],
      durationMin: Math.round(durationSec / 60),
      intensityLabel,
    },
    rationale,
    knowledgeCitations: [OFFLINE_KNOWLEDGE_BASE[0], OFFLINE_KNOWLEDGE_BASE[2]],
    encouragement: focusName
      ? `稳步唤醒${focusName}活力，每天坚持 10~15 分钟就很好！`
      : "保持轻松连贯的训练节奏，手感会越来越灵活！",
    safetyNotice: SAFETY_NOTICE_ZH,
    generatedBy: "offline_rules",
    userConfirmed: false,
  };

  return applySafetyGuard(raw, difficultyOverride ? 0 : fatigue);
}

export interface CareGuideCard {
  title: string;
  subtitle: string;
  steps: readonly string[];
}

export interface AssistantMessage {
  id: string;
  role: "assistant" | "user";
  text: string;
  planCard?: RehabPrescription;
  guideCard?: CareGuideCard;
  citations?: readonly KnowledgeCitation[];
}

export const MORNING_STIFFNESS_GUIDE: CareGuideCard = {
  title: "晨僵缓解与热敷指南",
  subtitle: "训练前 5 分钟舒缓，提升关节顺滑度",
  steps: [
    "38~42℃ 温水浸手或热毛巾包敷 5~8 分钟，避免过烫。",
    "热敷后先轻柔活动手腕与大拇指，再做 3 次慢速全手张开。",
    "训练中若出现刺痛、麻木或痉挛加重，请立即暂停休息。",
  ],
};

export function createInitialAssistantMessages(
  plan: RehabPrescription,
  latestAssessment?: FiveDimAssessment | null
): AssistantMessage[] {
  const intro = latestAssessment
    ? `已结合你最近一次评估（综合 ${Math.round(latestAssessment.overall)} 分）整理好本周离线康复方案，你可以随时调整强度或查看晨僵热敷指南。`
    : "你好！当前为离线基础康复助手，我已为你准备好默认 4 周居家康复方案；完成一次评估后方案会自动聚焦偏弱手指。";

  return [
    {
      id: "msg_welcome",
      role: "assistant",
      text: intro,
      planCard: plan,
      guideCard: MORNING_STIFFNESS_GUIDE,
      citations: [OFFLINE_KNOWLEDGE_BASE[0], OFFLINE_KNOWLEDGE_BASE[1]],
    },
  ];
}

export function buildOfflineReply(
  userText: string,
  plan: RehabPrescription,
  latestAssessment?: FiveDimAssessment | null
): AssistantMessage {
  const q = userText.trim();
  const id = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  if (/方案|微调|强度|太累|太难|调整|降低/.test(q)) {
    const adjusted = generateOfflinePrescription({
      latestAssessment,
      difficultyOverride: /太累|降低|轻/.test(q) ? 1 : plan.difficulty,
    });
    return {
      id,
      role: "assistant",
      text: /太累|降低|轻/.test(q)
        ? "已为你切换到更温和的轻柔强度（目标角度下调并缩短单次时长），点下方卡片即可查看并同步到首页。"
        : "已根据你最新的手部状态刷新了个性化方案，点进详情页可以自由调节轻柔/中等/进阶强度后采纳。",
      planCard: adjusted,
      citations: [OFFLINE_KNOWLEDGE_BASE[2]],
    };
  }

  if (/晨僵|热敷|护理|饮食|疼|酸|累|僵/.test(q)) {
    return {
      id,
      role: "assistant",
      text: "手部发紧或晨僵时建议先温热放松再练；日常饮食可注意优质蛋白与均衡蔬果，避免高盐高油，训练以“微酸不痛”为安全边界。",
      guideCard: MORNING_STIFFNESS_GUIDE,
      citations: [OFFLINE_KNOWLEDGE_BASE[1], OFFLINE_KNOWLEDGE_BASE[2]],
    };
  }

  if (/对指|伸展|苹果|动作|代偿|抖|怎么练/.test(q)) {
    return {
      id,
      role: "assistant",
      text: "动作要点：① 前臂轻靠桌面减少手腕借力；② 五指伸展和抓取苹果时先慢握到位、停顿半秒再完全张开；③ 拇指对指时尽量让其余三指自然放松，不用追求速度。",
      citations: [OFFLINE_KNOWLEDGE_BASE[0], OFFLINE_KNOWLEDGE_BASE[3]],
    };
  }

  return {
    id,
    role: "assistant",
    text: `收到！当前处于离线规则模式，重点建议是「${plan.planSummary.title}」。你可以点击上方「方案微调 / 动作答疑 / 饮食护理」快速获取针对性建议，或点进方案卡片调整每日训练计划。`,
    planCard: plan,
    citations: [OFFLINE_KNOWLEDGE_BASE[0]],
  };
}
