/**
 * Independent frontend Intelligent UI adapter layer.
 * Bridges existing backend responses with visual explainer diagrams, hand-map
 * status hydration on reports, and 2-turn cooldown — without modifying any
 * backend code, API contracts, or core storage modules.
 */

import type { FiveDimAssessment, FingerStatus, TrainingHand } from "../../types/protocol";
import type { UiBlock, VisualExplainerBlock, VisualId } from "./types";

const FINGER_NAMES_ZH = ["拇指", "食指", "中指", "无名指", "小指"] as const;
const GREETING_ONLY_RE =
  /^(你好|您好|哈喽|嗨|在吗|早上好|中午好|晚上好|下午好|谢谢|多谢|拜拜|再见|好的|好哒|嗯|哦)[呀啊啦呢！!。,.，~\s]*$/;
const EXPLICIT_VISUAL_RE = /再看|重看|图示|看图|画个图|图解|流程图|示意图/;

function normalizeFingerStatus(
  assessment?: FiveDimAssessment | null
): (FingerStatus | "none")[] | null {
  if (!assessment?.fingerStatus || assessment.fingerStatus.length !== 5) return null;
  return assessment.fingerStatus.map((s) =>
    s === "green" || s === "yellow" || s === "red" ? s : "none"
  );
}

export function collectRecentVisualIds(
  messages: ReadonlyArray<{ uiBlocks?: readonly UiBlock[] }>,
  windowTurns = 2
): Set<VisualId> {
  const recent = messages.filter((m) => m.uiBlocks && m.uiBlocks.length > 0).slice(-windowTurns);
  const out = new Set<VisualId>();
  for (const m of recent) {
    for (const b of m.uiBlocks ?? []) {
      if (b.type === "visual_explainer") out.add(b.visualId);
      if (b.type === "guided_step_timer" && b.visualId) out.add(b.visualId);
    }
  }
  return out;
}

function inferVisualForQuery(
  query: string,
  hand: TrainingHand,
  latestAssessment?: FiveDimAssessment | null
): VisualExplainerBlock | null {
  const named = query.match(/拇指|食指|中指|无名指|小指/)?.[0];
  const namedFinger = ([0, 1, 2, 3, 4] as const).find(i => FINGER_NAMES_ZH[i] === named);
  if (/共用肌腱|跟着动|一起动|联动|分不开|带着动/.test(query)) {
    const finger = namedFinger ?? 3;
    return {
      type: "visual_explainer",
      visualId: "neighbor_tendon_coupling",
      title: "邻指联动示意",
      caption: "蓝色标出主动手指，紫色标出相邻手指",
      params: { hand, finger },
    };
  }
  if (/丢手|出框|镜头|取景|逆光|追踪不到|遮挡/.test(query)) {
    const issue = /逆光|光|暗|亮/.test(query)
      ? "lighting"
      : /遮挡|挡住/.test(query)
        ? "occlusion"
        : "distance";
    return {
      type: "visual_explainer",
      visualId: "camera_framing_guide",
      title: "整手入框取景指引",
      caption: "手掌自然正对镜头，光线均匀更易识别",
      params: { hand, issue },
    };
  }
  if (/弯曲角度|弯了多少度|弯多少度|屈曲角度/.test(query)) {
    const single = latestAssessment?.singleFinger;
    const finger = namedFinger ?? single?.targetFinger ?? 1;
    const match = single?.targetFinger === finger ? single : null;
    const currentDeg = match?.range?.maxFlexDeg ??
      (latestAssessment?.mode === "twin_extension" ? latestAssessment.fingerRom[finger] : undefined);
    return {
      type: "visual_explainer",
      visualId: "finger_rom_arc",
      title: FINGER_NAMES_ZH[finger] + (match ? "弯曲角度" : "活动范围"),
      caption: currentDeg != null ? "蓝色弧线表示最近一次记录的角度" : "完成一次相应训练后再查看角度",
      params: {
        hand, finger, currentDeg,
        minOpenDeg: match?.range?.minOpenDeg,
        targetDeg: match?.flexTargetDeg,
      },
    };
  }
  if (/手腕.*晃|甩腕|代偿|腕部晃/.test(query)) {
    return {
      type: "visual_explainer",
      visualId: "hand_posture_compare",
      title: "手腕放稳再练",
      caption: "前臂轻靠桌面，减少借力晃动",
      params: { hand },
    };
  }
  if (/温水|泡手|晨僵|水温/.test(query)) {
    return {
      type: "visual_explainer",
      visualId: "warm_soak_thermometer",
      title: "安全温水放松区间",
      caption: "38~40℃ 温热不烫，感觉迟钝请家人试温",
      params: { hand },
    };
  }
  if (/对指|捏合|O形|o形/.test(query)) {
    const finger = /小指/.test(query)
      ? 4
      : /无名指/.test(query)
        ? 3
        : /中指/.test(query)
          ? 2
          : 1;
    return {
      type: "visual_explainer",
      visualId: "pinch_o_ring",
      title: "指腹轻触成 O 形",
      caption: "慢慢捏合轻停一下，其余手指放松",
      params: { hand, finger },
    };
  }
  if (/五指伸展|握拳开合|怎么开合/.test(query)) {
    return {
      type: "visual_explainer",
      visualId: "extension_full_cycle",
      title: "伸展两步循环",
      caption: "先轻握停稳，再缓慢完全舒展",
      params: { hand },
    };
  }
  if (/练多久|每天练|训练节奏|时间分配/.test(query)) {
    return {
      type: "visual_explainer",
      visualId: "daily_session_rhythm",
      title: "单次训练节奏分配",
      caption: "热身和收尾同样重要，慢慢来更舒服",
      params: { hand },
    };
  }
  if (/发酸|酸胀|恢复慢|隔天练|休息节奏|多久练一次/.test(query)) {
    return {
      type: "visual_explainer",
      visualId: "recovery_pacing_rhythm",
      title: "练休平衡节奏",
      caption: "适度微酸就歇一歇，循序渐进更持久",
      params: { hand },
    };
  }
  if (/方案|流程|怎么安排|康复阶段|计划|步骤/.test(query)) {
    const score = latestAssessment?.overall;
    const stage = score == null ? undefined : score >= 82 ? 3 : score >= 55 ? 2 : 1;
    return {
      type: "visual_explainer",
      visualId: "rehab_pathway_flow",
      title: "康复三阶段流程",
      caption: "先热身放松，再专项跟练与趣味巩固",
      params: { hand, stage },
    };
  }
  return null;
}

export function resolveMessageUiBlocks(params: {
  userText: string;
  incomingBlocks?: readonly UiBlock[];
  safetyTriggered?: boolean;
  hand: TrainingHand;
  latestAssessment?: FiveDimAssessment | null;
  recentVisualIds?: ReadonlySet<VisualId>;
}): readonly UiBlock[] | undefined {
  const { userText, incomingBlocks, safetyTriggered, hand, latestAssessment, recentVisualIds } =
    params;

  // Hard safety isolation: never attach non-safety visual cards on red-flag turns
  if (safetyTriggered) return undefined;

  const fingerStatus = normalizeFingerStatus(latestAssessment);

  // If backend already provided blocks, respect them and only hydrate missing hand status
  if (incomingBlocks && incomingBlocks.length > 0) {
    return incomingBlocks.map((b) =>
      b.type === "metric_spotlight" && !b.fingerStatus && fingerStatus
        ? { ...b, fingerStatus, hand: b.hand ?? hand }
        : b
    );
  }

  const trimmed = userText.trim();
  if (trimmed.length <= 10 && GREETING_ONLY_RE.test(trimmed)) {
    return undefined;
  }

  const allowRepeat = EXPLICIT_VISUAL_RE.test(trimmed);

  // Report review fallback: hydrate real hand map + 5-finger bars from latest vision record
  if (
    /报告|评估结果|得分|进步|上次练|复盘/.test(trimmed) &&
    !/生成|调整/.test(trimmed) &&
    latestAssessment &&
    latestAssessment.fingerRom.some((v) => v > 0)
  ) {
    const validRom = latestAssessment.fingerRom.map((v) => Math.round(v));
    const bestIdx = validRom.reduce((best, val, idx, arr) => (val > arr[best] ? idx : best), 0);
    return [
      {
        type: "metric_spotlight",
        title: `${hand === "left" ? "左手" : "右手"}训练状态解读`,
        hand,
        highlights: [
          { label: "完成度", value: `${Math.round(latestAssessment.dimensions.completion)}%` },
          { label: "流畅度", value: `${Math.round(latestAssessment.dimensions.smoothness)}` },
          { label: "最舒展", value: FINGER_NAMES_ZH[bestIdx] },
        ],
        fingerRom: validRom,
        fingerStatus,
        cta: "archive",
      },
    ];
  }

  const visual = inferVisualForQuery(trimmed, hand, latestAssessment);
  if (!visual) return undefined;
  if (!allowRepeat && recentVisualIds?.has(visual.visualId)) {
    return undefined;
  }
  return [visual];
}
