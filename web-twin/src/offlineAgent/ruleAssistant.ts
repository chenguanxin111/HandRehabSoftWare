/**
 * 端侧确定性规则版康复助手与结构化知识库：
 * - 无网 / 云端超时时作为无缝降级引擎，保证 AI 康复管家 100% 可用；
 * - 支持按具体手指（拇指~小指）给出针对性指导、大白话解读五维报告、
 *   以及高疲劳/疼痛安全停练护栏和温水热敷计时卡。
 */

import type {
  FingerStatus,
  FiveDimAssessment,
  KnowledgeCitation,
  RehabPrescription,
  TrainingHand,
} from "../types/protocol";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import { handLabelZh, type HandBaseline } from "../training/baselineStore";

export const OFFLINE_KNOWLEDGE_BASE: readonly KnowledgeCitation[] = [
  {
    docId: "kb_rom_ext_01",
    title: "单指伸展与握持协同训练指南",
    snippet:
      "先以五指伸展激活主动伸指肌群，再配合任务导向抓握，有助于降低异常屈曲代偿。",
  },
  {
    docId: "kb_tcm_warm_soak_01",
    title: "晨僵缓解与温水热敷指南",
    snippet:
      "训练前可用 38~40℃ 温水浸泡或热毛巾敷手 10 分钟，软化关节囊后再轻柔活动。",
  },
  {
    docId: "kb_safety_load_03",
    title: "居家康复安全边界与疲劳降载",
    snippet:
      "遵循无痛、循序渐进原则；主观疲劳达到 4 级以上或出现疼痛抽筋时立即停止并下调强度。",
  },
  {
    docId: "kb_pinch_indep_04",
    title: "拇指对指与手指独立分离练习",
    snippet:
      "食指至小指依次与拇指指腹轻触，其余三指保持自然伸直，减少非目标指伴随弯曲。",
  },
];

export const SAFETY_NOTICE_ZH =
  "本建议仅供居家康复与手部日常养护参考，不构成医疗诊断；若出现刺痛、麻木或抽筋请立即停止休息。";

/** 安全护栏：限制目标角度 [20°, 90°]，高疲劳（>= 4）或疼痛信号强制降载。 */
export function applySafetyGuard(
  rx: RehabPrescription,
  fatigue = 0
): RehabPrescription {
  let targetFlexionDeg = Math.max(20, Math.min(90, rx.targetFlexionDeg));
  let durationSec = Math.max(180, Math.min(1800, rx.durationSec));
  let difficulty = rx.difficulty;
  let cycles = rx.planSummary.cycles;
  let intensityLabel = rx.planSummary.intensityLabel;

  if (fatigue >= 4) {
    targetFlexionDeg = Math.min(50, Math.max(30, targetFlexionDeg - 10));
    durationSec = Math.min(durationSec, 600);
    difficulty = 1;
    cycles = 1;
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
      durationMin: Math.max(5, Math.round(durationSec / 60)),
      intensityLabel,
    },
    safetyNotice: SAFETY_NOTICE_ZH,
  };
}

/** 根据最新五维报告或基线生成 4 周个性化离线康复处方。 */
export function generateOfflinePrescription(params: {
  hand?: TrainingHand;
  latestAssessment?: FiveDimAssessment | null;
  baseline?: HandBaseline | null;
  difficultyOverride?: 1 | 2 | 3;
  focusFingerOverride?: number;
  fatigueOverride?: number;
  now?: number;
}): RehabPrescription {
  const {
    hand = "right",
    latestAssessment,
    baseline,
    difficultyOverride,
    focusFingerOverride,
    fatigueOverride,
  } = params;
  const now = params.now ?? Date.now();
  const handZh = handLabelZh(hand);

  const weakFromReport =
    latestAssessment && latestAssessment.weakestFinger >= 0
      ? latestAssessment.weakestFinger
      : -1;
  const weakFromBaseline =
    baseline && baseline.weakestFinger >= 0 ? baseline.weakestFinger : -1;
  const focusFinger =
    typeof focusFingerOverride === "number" && focusFingerOverride >= 0
      ? focusFingerOverride
      : weakFromReport >= 0
        ? weakFromReport
        : weakFromBaseline;

  const overall = latestAssessment?.overall ?? 74;
  const fatigue = fatigueOverride ?? latestAssessment?.userFeedback.fatigue ?? 0;

  let difficulty: 1 | 2 | 3 =
    difficultyOverride ?? (overall >= 84 ? 3 : overall >= 65 ? 2 : 1);
  if (fatigue >= 4) difficulty = 1;

  // 若存在明确偏弱手指，基于其真实活动度渐进设定目标角（避免总分高却给 19° 拇指硬塞 68°）
  const fingerRomArr = latestAssessment?.fingerRom ?? baseline?.fingerRom ?? null;
  const weakRomDeg =
    focusFinger >= 0 && fingerRomArr && typeof fingerRomArr[focusFinger] === "number"
      ? fingerRomArr[focusFinger]
      : null;

  let targetFlexionDeg: number;
  if (weakRomDeg !== null && weakRomDeg > 0) {
    const stepAdd = difficulty === 1 ? 8 : difficulty === 2 ? 12 : 16;
    const maxSafe = focusFinger === 0 ? 45 : 78;
    const rawTarget = Math.round(weakRomDeg + stepAdd);
    targetFlexionDeg = Math.max(25, Math.min(maxSafe, rawTarget));
    if (difficulty === 1) targetFlexionDeg = Math.min(50, targetFlexionDeg);
  } else {
    targetFlexionDeg = difficulty === 1 ? 48 : difficulty === 2 ? 60 : 68;
  }

  const durationSec = difficulty === 1 ? 600 : difficulty === 2 ? 900 : 1080;
  const cycles = difficulty === 1 ? 1 : difficulty === 2 ? 2 : 3;
  const intensityLabel =
    difficulty === 1 ? "轻柔" : difficulty === 2 ? "常规" : "进阶";

  const focusName = focusFinger >= 0 ? FINGER_NAMES_ZH[focusFinger] : null;
  const title = focusName
    ? `${handZh} · ${focusName}伸展唤醒`
    : `${handZh} · 五指伸展与对指`;

  const rationale = focusName
    ? `${handZh}${focusName}主动屈伸幅度偏弱，建议先温水放松再做五指舒缓开合，配合抓取苹果与拇指对指巩固协同。`
    : `${handZh}五指活动整体较均衡，建议以五指舒缓开合搭配抓取苹果与对指练习，稳步提升精细控制与流畅度。`;

  const raw: RehabPrescription = {
    prescriptionId: `rx_offline_${hand}_${now}`,
    handedness: hand,
    targetMode:
      latestAssessment && latestAssessment.dimensions.synergy < 72
        ? "twin_pinch"
        : "twin_extension",
    focusFingers: focusFinger >= 0 ? [focusFinger] : [1, 2],
    targetFlexionDeg,
    holdMs: difficulty === 1 ? 800 : 1200,
    difficulty,
    durationSec,
    planSummary: {
      title,
      cycles,
      gamesIncluded:
        difficulty === 1 ? ["五指舒缓开合"] : ["五指舒缓开合", "果园丰收抓握"],
      durationMin: Math.round(durationSec / 60),
      intensityLabel,
    },
    rationale,
    knowledgeCitations: [OFFLINE_KNOWLEDGE_BASE[0], OFFLINE_KNOWLEDGE_BASE[2]],
    encouragement: focusName
      ? `每天稳稳练习 10~15 分钟，${handZh}${focusName}会越来越灵活！`
      : `保持轻松匀速的节奏，${handZh}的手感会一天比一天顺畅！`,
    safetyNotice: SAFETY_NOTICE_ZH,
    generatedBy: "offline_rules",
    userConfirmed: false,
  };

  return applySafetyGuard(raw, difficultyOverride && fatigue < 4 ? 0 : fatigue);
}

export interface CareGuideCard {
  title: string;
  subtitle: string;
  steps: readonly string[];
  /** 若提供分钟数（如 10），卡片内嵌可交互倒计时器。 */
  timerMinutes?: number;
}

export interface AssistantMessage {
  id: string;
  role: "assistant" | "user";
  text: string;
  sourceLabel?: string;
  planCard?: RehabPrescription;
  guideCard?: CareGuideCard;
  citations?: readonly KnowledgeCitation[];
  safetyTriggered?: boolean;
}

export const MORNING_STIFFNESS_GUIDE: CareGuideCard = {
  title: "晨僵缓解与温水热敷指南",
  subtitle: "训练前热敷 10 分钟，手指更松软",
  timerMinutes: 10,
  steps: [
    "准备 38~40℃ 温水（手感温热不烫），浸泡手掌与手腕 10 分钟；糖尿病或手部感觉迟钝者请先用温度计或请家人试温。",
    "擦干后轻揉虎口（合谷穴）和掌心（劳宫穴）各 30 秒，再慢速张开五指 3 次。",
    "训练中以“微酸不痛”为界，出现刺痛、麻木或抽筋立刻停下来休息。",
  ],
};

export function createInitialAssistantMessages(
  hand: TrainingHand,
  plan: RehabPrescription,
  latestAssessment?: FiveDimAssessment | null
): AssistantMessage[] {
  const handZh = handLabelZh(hand);
  const weakName =
    latestAssessment && latestAssessment.weakestFinger >= 0
      ? FINGER_NAMES_ZH[latestAssessment.weakestFinger]
      : null;

  const intro = latestAssessment
    ? `您好！我已查看您最近一次${handZh}评估（综合 **${Math.round(latestAssessment.overall)} 分**）${weakName ? `，其中**${weakName}**略偏弱` : "，五指整体均衡"}。不用打字，直接点手部模型上的手指、左侧大字卡片，或点下方话筒说话就能问我。`
    : `您好！我是您的 AI 康复管家。当前查看的是**${handZh}**方案，您可以直接点手部模型、左侧快捷卡片，或点下方话筒开口提问。`;

  return [
    {
      id: `msg_welcome_${hand}`,
      role: "assistant",
      sourceLabel: plan.generatedBy === "offline_rules" ? "端侧方案" : "云端方案",
      text: intro,
      planCard: plan,
      citations: [OFFLINE_KNOWLEDGE_BASE[0]],
    },
  ];
}

/** 大白话解读五维报告（适老化表达）。 */
export function buildReportExplainOfflineReply(
  hand: TrainingHand,
  latestAssessment: FiveDimAssessment | null,
  plan: RehabPrescription
): AssistantMessage {
  const handZh = handLabelZh(hand);
  const id = `msg_report_${Date.now()}`;
  if (!latestAssessment) {
    return {
      id,
      role: "assistant",
      sourceLabel: "离线规则",
      text: `目前还没有**${handZh}**的评估记录。建议您回到首页点「开始${handZh}评估」，对着镜头慢慢握拳再张开 3 次，只要半分钟就能生成专属五指体检报告！`,
      citations: [OFFLINE_KNOWLEDGE_BASE[0]],
    };
  }

  const d = latestAssessment.dimensions;
  const weakIdx = latestAssessment.weakestFinger;
  const weakSentence =
    weakIdx >= 0
      ? `需要多照顾的是**${FINGER_NAMES_ZH[weakIdx]}**（当前活动行程约 ${Math.round(latestAssessment.fingerRom[weakIdx])}°）`
      : "五根手指的活动幅度都很均衡";
  const smoothTip =
    d.smoothness >= 75
      ? "动作过渡挺稳，节奏掌握得不错"
      : "动作有一点点发紧停顿，下次放慢速度会更顺滑";
  const compTip =
    d.compensation >= 75
      ? "手腕也很稳，基本没有借力晃动"
      : "手腕稍微有点跟着晃，练习时可以把前臂轻靠在桌面上";

  return {
    id,
    role: "assistant",
    sourceLabel: "离线规则",
    text: `给您用大白话讲讲最近这次**${handZh}**报告（综合 **${Math.round(latestAssessment.overall)} 分**）：\n1. **活动幅度**：${weakSentence}。\n2. **动作顺滑度**：${smoothTip}。\n3. **手腕稳定度**：${compTip}。\n4. **参考提示**：量表映射仅作居家趋势参考，不代替医院诊断；纯视觉模式未接入实体手套张力数据。`,
    planCard: plan,
    citations: [OFFLINE_KNOWLEDGE_BASE[0], OFFLINE_KNOWLEDGE_BASE[2]],
  };
}

/** 针对用户点击的某根手指，给出专属温和练习提示。 */
export function buildFingerSpecificOfflineReply(params: {
  hand: TrainingHand;
  fingerIdx: number;
  romDeg: number | null;
  status: FingerStatus | "none";
  latestAssessment?: FiveDimAssessment | null;
  baseline?: HandBaseline | null;
}): AssistantMessage {
  const { hand, fingerIdx, romDeg, status, latestAssessment, baseline } = params;
  const handZh = handLabelZh(hand);
  const name = FINGER_NAMES_ZH[fingerIdx] ?? "手指";
  const id = `msg_finger_${fingerIdx}_${Date.now()}`;
  const isThumb = fingerIdx === 0;
  const isWeak = status === "red" || status === "yellow";

  const tip = isThumb
    ? `**${handZh}拇指**是抓握的关键：建议先用 38~40℃ 温水泡手放松，再做「拇指依次轻触食指、中指指腹」的对指练习，每一下停顿 1 秒，不用使劲硬捏。`
    : fingerIdx >= 3
      ? `**${handZh}${name}**通常最容易发紧：训练时先把前臂轻托在桌面上，慢慢五指张开到微酸但不痛的位置停 1 秒，再结合对指训练单独唤醒${name}。`
      : `**${handZh}${name}**配合拇指完成日常拿捏：可以先做 2 组五指舒缓开合，再玩一局《果园丰收》练抓握与放松。`;

  const degText =
    romDeg !== null ? `（当前测得约 **${Math.round(romDeg)}°**）` : "";

  const planCard = isWeak
    ? generateOfflinePrescription({
        hand,
        latestAssessment,
        baseline,
        focusFingerOverride: fingerIdx,
      })
    : undefined;

  return {
    id,
    role: "assistant",
    sourceLabel: "离线规则",
    text: `${name}${degText}练习建议：\n${tip}`,
    planCard,
    citations: [
      isThumb ? OFFLINE_KNOWLEDGE_BASE[3] : OFFLINE_KNOWLEDGE_BASE[0],
      OFFLINE_KNOWLEDGE_BASE[2],
    ],
  };
}

export function buildOfflineReply(
  userText: string,
  hand: TrainingHand,
  plan: RehabPrescription,
  latestAssessment?: FiveDimAssessment | null,
  baseline?: HandBaseline | null
): AssistantMessage {
  const q = userText.trim();
  const handZh = handLabelZh(hand);
  const id = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  const hasPain = /疼|痛|刺痛|麻木|发麻|抽筋|痉挛|红肿/.test(q);
  const hasFatigue = /太累|疲惫|疲劳|没力气|累/.test(q);

  if (hasPain || hasFatigue) {
    const safePlan = generateOfflinePrescription({
      hand,
      latestAssessment,
      baseline,
      difficultyOverride: 1,
      fatigueOverride: 5,
    });
    return {
      id,
      role: "assistant",
      sourceLabel: "安全护栏 · 离线",
      safetyTriggered: true,
      text: hasPain
        ? `检测到您提到**${handZh}出现疼痛、麻木或抽筋**，请**立刻暂停训练**，把手自然放平放松；若不适持续请及时咨询康复医师。\n安全护栏已为您准备 1 级轻柔休养方案（目标角度 ≤ 50°），等完全舒服后再练。`
        : `今天感觉比较累就别硬撑啦！安全护栏已自动把**${handZh}**方案降为 **1 级轻柔档**（10 分钟以内），建议先用温水泡手舒缓，明天精神好再恢复常规节奏。`,
      planCard: safePlan,
      guideCard: MORNING_STIFFNESS_GUIDE,
      citations: [OFFLINE_KNOWLEDGE_BASE[2], OFFLINE_KNOWLEDGE_BASE[1]],
    };
  }

  if (/报告|分数|几分|评估结果|读懂/.test(q)) {
    return buildReportExplainOfflineReply(hand, latestAssessment ?? null, plan);
  }

  if (/晨僵|热敷|僵硬|发紧|温水|放松|按摩|护理|饮食/.test(q)) {
    return {
      id,
      role: "assistant",
      sourceLabel: "离线规则",
      text: `早上或天冷时${handZh}容易发僵，千万别一上来就用力掰手指。建议先按下方卡片做 **10 分钟 38~40℃ 温水热敷**（可以直接点按钮倒计时），手松软后再慢速活动。`,
      guideCard: MORNING_STIFFNESS_GUIDE,
      citations: [OFFLINE_KNOWLEDGE_BASE[1], OFFLINE_KNOWLEDGE_BASE[2]],
    };
  }

  if (/方案|微调|强度|太难|调整|降低|轻柔|进阶|常规/.test(q)) {
    const diff: 1 | 2 | 3 = /轻柔|降低|慢|简单/.test(q)
      ? 1
      : /进阶|加强|挑战/.test(q)
        ? 3
        : 2;
    const adjusted = generateOfflinePrescription({
      hand,
      latestAssessment,
      baseline,
      difficultyOverride: diff,
    });
    return {
      id,
      role: "assistant",
      sourceLabel: "离线规则",
      text: `已为您的**${handZh}**整理好【${adjusted.planSummary.intensityLabel}档】训练方案（目标约 ${adjusted.targetFlexionDeg}° · 每日 ${adjusted.planSummary.durationMin} 分钟），可以直接点下方「一键采纳」同步到首页。`,
      planCard: adjusted,
      citations: [OFFLINE_KNOWLEDGE_BASE[0], OFFLINE_KNOWLEDGE_BASE[2]],
    };
  }

  if (/对指|伸展|苹果|动作|代偿|抖|怎么练/.test(q)) {
    return {
      id,
      role: "assistant",
      sourceLabel: "离线规则",
      text: `居家训练 3 个小口诀：\n1. **前臂垫稳**：把小臂轻靠在桌面上，减少手腕和肩膀借力。\n2. **慢起慢落**：握拳和张开都保持匀速，到位后轻轻停顿 1 秒。\n3. **不痛优先**：有一点酸胀感正好，千万不要勉强硬掰。`,
      citations: [OFFLINE_KNOWLEDGE_BASE[0], OFFLINE_KNOWLEDGE_BASE[3]],
    };
  }

  return {
    id,
    role: "assistant",
    sourceLabel: "离线规则",
    text: `收到！当前处于离线规则模式，为您推荐**${handZh}**的「${plan.planSummary.title}」。您也可以点顶部状态胶囊配置云端服务器地址，连接云端智能体获得更深入的个性化解答。`,
    planCard: plan,
    citations: [OFFLINE_KNOWLEDGE_BASE[0]],
  };
}
