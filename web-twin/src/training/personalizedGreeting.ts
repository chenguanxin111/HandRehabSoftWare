/**
 * Personalized opening voice greeting builder based on the user's most recent
 * real vision session (or saved baseline). Never alters prescription parameters.
 */

import type { LocalSessionRecord, TrainingHand } from "../types/protocol";
import type { HandBaseline } from "./baselineStore";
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
