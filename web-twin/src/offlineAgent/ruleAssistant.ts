import productDocs from "../../../backend/knowledge/kb_product.json";
import { fingerFromText, readMemory, type Preference } from "../storage/coachMemory";
import { loadFingerCalibration } from "../training/baselineStore";
import { readMinutes, statedMinutes } from "../storage/coachPreferences";
import { hasDiscomfort, wantsPause, pauseReply, careReply, careQuestion } from "../training/triage";
import type { CoachCard } from "../types/experience";
/**
 * 端侧确定性规则版康复助手与结构化知识库：
 * - 无网 / 云端超时时作为无缝降级引擎，保证 AI 康复管家 100% 可用；
 * - 支持按具体手指（拇指~小指）给出针对性指导、大白话解读五维报告、
 *   以及高疲劳/疼痛安全停练护栏和校准卡。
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

function product(id: string): KnowledgeCitation {
  const doc = productDocs.find(d => d.docId === "app_" + id && d.reviewStatus === "product");
  if (!doc) throw new Error("Missing bundled product guide " + id);
  const {docId, title, snippet, version, source} = doc;
  return {docId, title, snippet, version, source};
}
export const OFFLINE_KNOWLEDGE_BASE = ["extension","tracking","safety","pinch"].map(product);

export const SAFETY_NOTICE_ZH =
  "练习以舒适不痛为先，若出现刺痛、麻木或抽筋请立即停止休息。";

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
      durationMin: Math.max(3, Math.round(durationSec / 60)),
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
  availableMinutes?: number | null;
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

  const budget = params.availableMinutes ?? readMinutes(hand) ?? 20;
  const durationSec = Math.min(Math.max(3, budget) * 60, difficulty === 1 ? 480 : difficulty === 2 ? 720 : 900);
  const cycles = difficulty === 1 ? 1 : difficulty === 2 ? 2 : 3;
  const intensityLabel =
    difficulty === 1 ? "轻柔" : difficulty === 2 ? "常规" : "进阶";

  const focusName = focusFinger >= 0 ? FINGER_NAMES_ZH[focusFinger] : null;
  const title = focusName
    ? `${handZh} · ${focusName}伸展唤醒`
    : `${handZh} · 五指伸展与对指`;

  const rationale = handZh + (focusName ? focusName + "的活动幅度来自同侧记录，可能受遮挡影响。" : "开合与对指练习候选。") +
    "预计用时 " + Math.round(durationSec / 60) + " 分钟，先确认动作和时间是否合适。";

  const raw: RehabPrescription = {
    prescriptionId: `rx_offline_${hand}_${now}`,
    handedness: hand,
    targetMode:
      latestAssessment && latestAssessment.dimensions.synergy < 72
        ? "twin_pinch"
        : "twin_extension",
    focusFingers: focusFinger >= 0 ? [focusFinger] : [1, 2],
    targetFlexionDeg,
    restSec: difficulty === 1 ? 30 : 20,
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
    encouragement: "可以随时暂停，不必追求分数。",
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
  uiBlocks?: readonly import("../components/intelligentUi/types").UiBlock[];
  checkinAnswered?: boolean;
  citations?: readonly KnowledgeCitation[];
  safetyTriggered?: boolean;
  card?: CoachCard;
  dismissed?: boolean;
  preference?: Preference;
  preferenceHandled?: boolean;
  contextKey?: string;
  pendingView?: "guided" | "table_tennis";
}

export function createInitialAssistantMessages(
  hand: TrainingHand,
  _plan: RehabPrescription,
  latestAssessment?: FiveDimAssessment | null
): AssistantMessage[] {
  const handZh = handLabelZh(hand);
  const weakName =
    latestAssessment && latestAssessment.weakestFinger >= 0
      ? FINGER_NAMES_ZH[latestAssessment.weakestFinger]
      : null;

  const intro = latestAssessment
    ? `你好呀，已帮你找到最近的${handZh}记录${weakName ? `（${weakName}值得多留意一下）` : ""}。今天想聊训练感受、动作要领，还是看看恢复情况？`
    : `你好呀，我是你的手部康复助手，当前查看的是${handZh}。不管是动作疑问、日常放松，还是想看看今天怎么练，直接问我就行。`;

  return [
    {
      id: `msg_welcome_${hand}`,
      role: "assistant",
      sourceLabel: "AI 康复管家",
      text: intro,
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
    text: `给您用大白话讲讲最近这次**${handZh}**报告（综合 **${Math.round(latestAssessment.overall)} 分**）：\n1. **活动幅度**：${weakSentence}。\n2. **动作顺滑度**：${smoothTip}。\n3. **手腕稳定度**：${compTip}。\n4. **暖心鼓励**：坚持练习本身就非常棒，按自己舒服的节奏稳步推进就好～`,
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
  const name = FINGER_NAMES_ZH[fingerIdx] ?? "手指";
  const id = `msg_finger_${fingerIdx}_${Date.now()}`;
  const isThumb = fingerIdx === 0;
  const isWeak = status === "red" || status === "yellow";

  if (romDeg == null || !Number.isFinite(romDeg) || romDeg <= 0) {
    return { id, role: "assistant", sourceLabel: "端侧提示", text: "尚未测得这根手指的有效活动幅度，请先校准。",
      card: { cardId: id, kind: "calibration", title: "先校准", summary: "缺少记录", evidence: [], actions: ["calibrate"], expiresAt: null } };
  }
  const tip = isThumb
    ? "拇指对指时，镜头需要同时看清拇指和目标指的指尖。当前手套预览没有拇指驱动。"
    : "回放时留意指尖有没有被遮挡。镜头估计的活动幅度不能代表单指力量。";

  const degText =
    romDeg !== null ? `（当前测得约 **${Math.round(romDeg)}°**）` : "";

  const planCard = isWeak && (latestAssessment?.userFeedback.fatigue ?? 0) < 4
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
  userText: string, hand: TrainingHand, _plan: RehabPrescription,
  latestAssessment?: FiveDimAssessment | null, baseline?: HandBaseline | null,
  recent = latestAssessment, blocked = false
): AssistantMessage {
  const q = userText.trim();
  const side = handLabelZh(hand);
  const id = "msg_" + Date.now();
  const mem = readMemory(hand);
  const pref: Preference = mem.enabled ? mem : {};
  const answer = (kind: CoachCard["kind"], title: string, text: string,
    actions: CoachCard["actions"] = [], detail: Partial<CoachCard> = {},
    citations: readonly KnowledgeCitation[] = []): AssistantMessage => ({
    id, role: "assistant", text, sourceLabel: "端侧助手", safetyTriggered: kind === "safety", citations,
    card: {cardId: id, hand, kind, title, summary:text, actions, evidence:citations.map(c => c.docId),
      expiresAt: kind === "task" || kind === "calibration" ? Date.now()+1800000 : null, ...detail},
  });
  const explain = (key: string, basis?: string) => {
    const doc = product(key);
    return answer("knowledge", doc.title, doc.snippet, [], {basis}, [doc]);
  };
  if (hasDiscomfort(q) || wantsPause(q) || (recent?.userFeedback.fatigue ?? 0) >= 4)
    return answer("safety", "请先暂停练习", pauseReply, ["feedback"], {}, [product("safety")]);
  if (/累|打气|鼓励|焦虑|泄气|难过|沮丧|坚持不下|没信心|太慢|进步慢/.test(q)) {
    const scoreNote = recent
      ? `你看最近这次${side}练习综合拿到 ${Math.round(recent.overall)} 分，` +
        (recent.weakestFinger >= 0
          ? `${FINGER_NAMES_ZH[recent.weakestFinger]}也在跟着一点点活动开，`
          : "五指配合得也挺稳，")
      : "";
    return answer(
      "knowledge",
      "慢慢来，你已经很棒啦",
      `康复本来就是一条循序渐进的路，有时候觉得累或者进步慢一点，真的太正常了。${scoreNote}哪怕今天只是轻轻活动开手指、或者给自己放个假歇一歇，都是在好好照顾自己。我一直都在陪着你，咱们不急，按舒服的节奏来～`
    );
  }
  if (careQuestion(q)) return answer("knowledge","轻柔放松小提醒",careReply);
  if (q.includes(hand === "left" ? "右手" : "左手"))
    return answer("knowledge","切换一下手别","现在正在看" + side + "的记录哦，点一下切换就能看另一只手啦，这样左右手进度会更清楚。",["change_hand"]);
  if (/手套/.test(q)) return answer("knowledge","手套预览说明","现在可以直接看四指手套的动作演示哦，等实体手套连上后就能同步采集和互动啦。");
  const calibration = () => answer("calibration", "先记录一下" + side, "还没有" + side + "的练习记录呢，咱们先花半分钟轻松校准一次，我就能帮你看数据啦。",["calibrate"]);
  if (/报告|分数|评估结果|复盘|进步|上次练/.test(q) && !/调整|生成/.test(q)) {
    if (!recent) return calibration();
    const m = recent.singleFinger;
    const text = recent.mode === "twin_single_finger"
      ? m?.range ? "这次" + FINGER_NAMES_ZH[m.targetFinger] + "的活动范围在 " + Math.round(m.range.minOpenDeg) +
          "° 至 " + Math.round(m.range.maxFlexDeg) + "° 之间，完成得很认真呀。" +
          (m.uncountedReasons.length ? "有几下因为" + m.uncountedReasons.map(r => r.label).join("、") + "没有计入，下次调整好光线和手位会更准。" : "")
        : "这条早期记录里目标指信息还不够完整，咱们再练一次就能看到清晰变化啦。"
      : "这次任务完成度 " + Math.round(recent.dimensions.completion) + "%，画面记录到" +
        recent.fingerRom.map((v,i) => v > 0 ? FINGER_NAMES_ZH[i] + Math.round(v) + "°" : "").filter(Boolean).join("、") + "，坚持练习就能慢慢看到进步。";
    return answer("review", side + "训练记录", text,["archive"],{evidence:[recent.sessionId]});
  }
  if (/术后|骨折|禁止|不能弯|不能伸|医嘱|限制活动/.test(q))
    return answer("safety","先和医生确认一下","听起来你现在有活动限制，为了安全起见咱们先不开始训练，先问问医生或康复师哪些动作可以做哦。",["feedback"]);
  const requested = fingerFromText(q);
  const play = /乒乓|打球|回球/.test(q);
  const quiet = /跟练|安静|不想打球|不要打球/.test(q);
  const task = /推荐|安排|方案|调整|强度|轻柔|训练|计划|练什么|怎么练|练习|单指|只练|想练|太快|分钟|时间不够|取景失败/.test(q) || play || quiet;
  if (task && (blocked || pref.reason === "discomfort"))
    return answer("safety","先照顾好手部状态","看你刚才提到有点不舒服，今天咱们先停下来好好休息，确认舒服了或者问过康复老师再练会更安心哦。",["feedback"]);
  const budget = statedMinutes(q) ?? pref.minutes;
  if (task && budget != null && budget < 3)
    return answer("knowledge","先轻轻松松了解一下","今天时间比较紧，可以先看看动作要领活动一下，等有 3 分钟以上空余咱们再完整跟练一轮～");
  if (task && /拇指/.test(q)) return answer("knowledge","拇指推荐对指练习","单指屈伸模式目前主要针对食指到小指哦，如果想练拇指，可以试试拇指对指练习。");
  if (/取景失败|追踪不到|手出框|丢手/.test(q) || (task && pref.reason === "tracking" && !requested && !play && !quiet))
    return explain("tracking", pref.reason === "tracking" ? "上次反馈取景困难" : undefined);
  if (task && pref.reason === "time" && budget == null)
    return answer("knowledge","看看今天有多少时间","上次觉得时间有点紧，今天大约有几分钟可以轻松练一会儿呀？");
  const generic = /今天|练什么|推荐|上次|下次/.test(q) && !/常规|轻柔|进阶/.test(q);
  const limited = /只能|只练|仅练|只想练|单指/.test(q);
  if (!quiet && (play || (task && generic && !requested && pref.view==="table_tennis"))) {
    if (limited) return answer("knowledge","乒乓适合整手开合","掌控乒乓需要整手握拳和张掌配合哦；如果今天只想活动一根手指，选单指跟练会更合适～");
    const doc = product("tennis");
    const basis = pref.reason==="pace" ? "上次反馈节奏太快，建议选轻松和固定落点" :
      !play ? "采用你保存的玩法偏好" : undefined;
    return answer("task",side+" · 掌控乒乓",doc.snippet,["start","decline"],
      {view:"table_tennis",basis},[doc]);
  }
  if (task && (requested || quiet || /单指/.test(q) || (generic && (pref.view || pref.finger || pref.reason === "pace")))) {
    const finger = requested ?? pref.finger;
    const slow = pref.reason === "pace" ? "考虑到你上次觉得节奏偏快，这次选安静跟练会更舒服。" : "";
    if (!finger) return answer("knowledge","挑一根想练的手指",slow + "今天想先活动" + side + "的食指、中指、无名指还是小指呀？");
    const label = side + FINGER_NAMES_ZH[finger];
    const budgetText = budget ? "今天预留了 " + budget + " 分钟，节奏刚刚好。" : "";
    if (!loadFingerCalibration(hand, finger)) return answer("calibration", "先认识一下" + label,
      budgetText + slow + "咱们还没测过这根手指的活动范围呢，打开单指跟练轻松屈伸一次就能建立参考啦。",["calibrate"],{finger});
    const doc = product("single");
    return answer("task",label+" · 单指跟练",budgetText+doc.snippet,["start","decline"],
      {finger,view:"guided",basis:pref.reason==="pace"?"上次反馈节奏太快":undefined},[doc]);
  }
  if (/怎么做|怎么练|如何|玩法/.test(q) && !/计划|方案/.test(q)) {
    const known = productDocs.find(d => d.tags.some(t => q.includes(t)));
    if (known) return explain(known.docId.slice(4));
  }
  if (task) {
    if (!latestAssessment && !baseline) return calibration();
    const level = /轻柔|降低|慢|简单/.test(q) ? 1 : /进阶|加强|挑战/.test(q) ? 3 : /常规/.test(q) ? 2 : undefined;
    const rx = generateOfflinePrescription({availableMinutes:budget,hand,latestAssessment,baseline,difficultyOverride:level});
    return {...answer("task",rx.planSummary.title,rx.rationale,["adopt","decline"],
      {cardId:rx.prescriptionId, basis:pref.minutes && !statedMinutes(q) ? "使用已保存的常用时间" : null},
      rx.knowledgeCitations),planCard:rx};
  }
  const doc = productDocs.find(d => d.tags.some(t => q.includes(t)));
  if (doc) return explain(doc.docId.slice(4));
  if (/你好|您好|哈喽|嗨|在吗|早上好|中午好|晚上好|谢谢/.test(q))
    return answer("knowledge","你好呀","你好呀！我是你的手部康复助手，当前正在查看" + side + "。不管是想聊聊手部感觉、看看训练记录，还是了解怎么放松和练习，都可以直接跟我说～");
  return answer("knowledge","我在这里呢","我随时在线陪着你！你可以跟我聊聊今天" + side + "的状态，也可以让我帮你解读训练记录、看看动作要领，或一起安排一轮轻松练习。");
}
