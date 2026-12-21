/**
 * Personalized opening voice greeting builder based on the user's most recent
 * real vision session (or saved baseline). Never alters prescription parameters.
 */

import type { FiveDimAssessment, LocalSessionRecord, TrainingHand } from "../types/protocol";
import { handLabelZh, type HandBaseline } from "./baselineStore";
import { FINGER_REFERENCE_ROM_DEG, statusFromRatio, type FourFinger } from "./fingerMetrics";
import type { TwinMode } from "./twinTypes";

const SPOKEN_FINGER: readonly string[] = ["大拇指", "食指", "中指", "无名指", "小指"];

const DEFAULT_SF_INTRO: Record<FourFinger, string> = {
  1: "现在开始食指单指训练，先张开手掌，只慢慢弯曲食指。",
  2: "现在开始中指单指训练，先张开手掌，只慢慢弯曲中指。",
  3: "现在开始无名指单指训练，先张开手掌，只慢慢弯曲无名指。",
  4: "现在开始小指单指训练，先张开手掌，只慢慢弯曲小指。",
};

export interface PersonalizedGreeting {
  text: string;
  fallbackClipId: string;
  isPersonalized: boolean;
  bestFinger: number | null;
  weakFinger: number | null;
}

function defaultIntro(mode: TwinMode, singleFingerTarget: FourFinger): PersonalizedGreeting {
  if (mode === "pinch") {
    return {
      text: "现在开始拇指对指，先用大拇指轻轻碰一下食指指尖。",
      fallbackClipId: "intro_pinch",
      isPersonalized: false,
      bestFinger: null,
      weakFinger: null,
    };
  }
  if (mode === "single_finger") {
    return {
      text: DEFAULT_SF_INTRO[singleFingerTarget],
      fallbackClipId: `sf_intro_${singleFingerTarget}`,
      isPersonalized: false,
      bestFinger: null,
      weakFinger: null,
    };
  }
  return {
    text: "我们开始五指伸展，先把手掌自然张开，跟着画面慢慢来。",
    fallbackClipId: "intro_extension",
    isPersonalized: false,
    bestFinger: null,
    weakFinger: null,
  };
}

function hasUsableRom(rom: readonly number[] | undefined | null): rom is readonly number[] {
  if (!Array.isArray(rom) || rom.length < 5) return false;
  return rom.filter((v) => Number.isFinite(v) && v > 5).length >= 3;
}

function isRealRecord(record: LocalSessionRecord): boolean {
  const sources = record.assessment?.dataHonesty?.sourcesUsed;
  return !(Array.isArray(sources) && sources.includes("mock_glove"));
}

function pickRomSource(
  hand: TrainingHand,
  baseline: HandBaseline | null,
  records: readonly LocalSessionRecord[]
): readonly number[] | null {
  const sorted = [...records]
    .filter((r) => r.handedness === hand && isRealRecord(r) && hasUsableRom(r.assessment?.fingerRom))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  if (sorted.length > 0) {
    return sorted[0].assessment.fingerRom;
  }
  if (baseline && hasUsableRom(baseline.fingerRom)) {
    return baseline.fingerRom;
  }
  return null;
}

function analyzeRomFingers(rom: readonly number[]): {
  bestFinger: number;
  weakFinger: number | null;
} {
  const ratios = [0, 1, 2, 3, 4].map((i) => Math.max(0, rom[i] ?? 0) / FINGER_REFERENCE_ROM_DEG[i]);
  const statuses = ratios.map((r) => statusFromRatio(r));

  let bestFinger = 0;
  let minIdx = 0;
  for (let i = 1; i < 5; i += 1) {
    if (ratios[i] > ratios[bestFinger]) bestFinger = i;
    if (ratios[i] < ratios[minIdx]) minIdx = i;
  }

  let weakFinger: number | null = null;
  const redIndices = [0, 1, 2, 3, 4].filter((i) => statuses[i] === "red");
  const yellowIndices = [0, 1, 2, 3, 4].filter((i) => statuses[i] === "yellow");
  if (redIndices.length > 0) {
    weakFinger = redIndices.reduce((a, b) => (ratios[a] <= ratios[b] ? a : b));
  } else if (yellowIndices.length > 0) {
    weakFinger = yellowIndices.reduce((a, b) => (ratios[a] <= ratios[b] ? a : b));
  } else if (ratios[bestFinger] - ratios[minIdx] >= 0.12) {
    weakFinger = minIdx;
  }

  return { bestFinger, weakFinger };
}

export function buildPersonalizedIntroCue(params: {
  hand: TrainingHand;
  mode: TwinMode;
  singleFingerTarget?: FourFinger;
  baseline: HandBaseline | null;
  records: readonly LocalSessionRecord[];
}): PersonalizedGreeting {
  const target = params.singleFingerTarget ?? 1;
  const fallback = defaultIntro(params.mode, target);
  const rom = pickRomSource(params.hand, params.baseline, params.records);
  if (!rom) return fallback;

  const { bestFinger, weakFinger } = analyzeRomFingers(rom);

  if (weakFinger !== null && weakFinger !== bestFinger) {
    const bestName = SPOKEN_FINGER[bestFinger];
    const weakName = SPOKEN_FINGER[weakFinger];
    return {
      text: `上一次您的${bestName}很不错，不过${weakName}还要加强哦，我们今天多练一练${weakName}！`,
      fallbackClipId: fallback.fallbackClipId,
      isPersonalized: true,
      bestFinger,
      weakFinger,
    };
  }

  return {
    text: "上一次您的五指状态都很不错，今天继续保持这个好节奏，咱们开始吧！",
    fallbackClipId: fallback.fallbackClipId,
    isPersonalized: true,
    bestFinger,
    weakFinger: null,
  };
}

export interface PostSessionEncouragement {
  tag: string;
  title: string;
  body: string;
  spokenText: string;
  tone: "warm" | "celebrate" | "care";
}

export function buildPostSessionEncouragement(params: {
  hand: TrainingHand;
  assessment: FiveDimAssessment;
  completedReps: number;
  targetReps: number;
  fatigue: number;
  stopReason?: string;
  previousRecords: readonly LocalSessionRecord[];
}): PostSessionEncouragement {
  const handZh = handLabelZh(params.hand);
  const fingerInsight = hasUsableRom(params.assessment.fingerRom)
    ? analyzeRomFingers(params.assessment.fingerRom)
    : null;
  const bestName = fingerInsight ? SPOKEN_FINGER[fingerInsight.bestFinger] : null;
  const weakName =
    fingerInsight &&
    fingerInsight.weakFinger !== null &&
    fingerInsight.weakFinger !== fingerInsight.bestFinger
      ? SPOKEN_FINGER[fingerInsight.weakFinger]
      : null;

  const prevSameHand = [...params.previousRecords]
    .filter((r) => r.handedness === params.hand && isRealRecord(r))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0];

  if (params.stopReason === "discomfort" || params.fatigue >= 4) {
    const title = "您今天已经很努力啦";
    const body =
      "听从身体的信号及时休息，本身就是康复里很重要的一步。现在先放松手腕、喝口温水，等舒服了再慢慢继续。";
    return {
      tag: "先歇一歇",
      title,
      body,
      spokenText: `${title}${body}`,
      tone: "care",
    };
  }

  if (prevSameHand && params.assessment.overall >= prevSameHand.assessment.overall + 3) {
    const title = "太棒了，今天比上次更稳啦！";
    const body =
      bestName && weakName
        ? `这次${handZh}状态进步很明显，${bestName}配合得很流畅；${weakName}也在一点点跟上节奏，每天进步一点点就非常了不起。`
        : `这次${handZh}的整体流畅度和稳定性都比上次更好了，坚持的每一步都算数，为您点赞！`;
    return {
      tag: "稳步进步中",
      title,
      body,
      spokenText: `${title}${body}`,
      tone: "celebrate",
    };
  }

  if (params.completedReps >= params.targetReps || params.assessment.overall >= 70) {
    const title = "真棒，顺利完成本轮练习！";
    const body =
      bestName && weakName
        ? `这次${handZh}的${bestName}表现很棒，${weakName}虽然还需要多一点耐心，但您已经稳稳迈出一步啦，继续保持好心情！`
        : `这次${handZh}五指配合得很稳，您一直认真跟着节奏完成，给自己点个赞吧！`;
    return {
      tag: "今日打卡完成",
      title,
      body,
      spokenText: `${title}${body}`,
      tone: "warm",
    };
  }

  const title = "每一次活动都在积累进步";
  const body = `康复从来不是比快，而是稳稳地坚持。今天已经活动开了${handZh}，歇一小会儿再按自己舒服的节奏继续就好。`;
  return {
    tag: "循序渐进",
    title,
    body,
    spokenText: `${title}${body}`,
    tone: "warm",
  };
}

export interface AssistantWelcomeGreeting {
  badge: string;
  headline: string;
  message: string;
  quickPrompts: readonly string[];
}

export function buildAssistantWelcomeGreeting(params: {
  hand: TrainingHand;
  baseline: HandBaseline | null;
  records: readonly LocalSessionRecord[];
}): AssistantWelcomeGreeting {
  const handZh = handLabelZh(params.hand);
  const badge = `AI 暖心陪伴 · ${handZh}`;
  const rom = pickRomSource(params.hand, params.baseline, params.records);

  if (rom) {
    const { bestFinger, weakFinger } = analyzeRomFingers(rom);
    const message =
      weakFinger !== null && weakFinger !== bestFinger
        ? `上次您的${SPOKEN_FINGER[bestFinger]}表现很不错，今天${SPOKEN_FINGER[weakFinger]}感觉轻松些了吗？想聊动作要领，或者有点累想歇会儿，我都在～`
        : `最近您的${handZh}练习节奏保持得真不错！今天手感怎么样？随时可以跟我聊聊。`;
    return {
      badge,
      headline: "嗨，欢迎回来",
      message,
      quickPrompts: [
        "最近练得有点累，帮我打打气",
        "用大白话帮我看看最近的训练记录",
        "今天只有 5 分钟，帮我安排轻松练习",
      ],
    };
  }

  return {
    badge,
    headline: "手部康复小助手",
    message: "康复不用着急，我们一步一步慢慢来。随时聊聊动作要领、日常放松，或者让我陪你打打气。",
    quickPrompts: [
      "早上起来手有点僵，练前该怎么放松？",
      "最近练得有点累，帮我打打气",
      "今天只有 5 分钟，帮我安排轻松练习",
    ],
  };
}
