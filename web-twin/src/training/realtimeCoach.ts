/**
 * P02 端侧主动实时 AI 陪伴引擎（零网络、纯确定性状态机，复用预制百炼 MP3 语音包）：
 * 1. 入场开场指导（进入评估 / 伸展 / 对指自动播报一次）；
 * 2. 动作中段“差几度加油”（持续停留在目标角 60%~90% 区间未完全到位时鼓励）；
 * 3. 姿态与手别实时纠偏（手腕代偿晃动、伸错左/右手）；
 * 4. 节拍与组间个性化分指总结（根据五指实时状态点名最弱指鼓励，如“下一组请小指再多努努力哦”）。
 *
 * 内置全局与分类冷却，避免频繁唠叨，并在用户说话/问答/紧急暂停时绝对让位。
 */

import type { FingerStatus } from "../types/protocol";
import type { HandBaseline } from "./baselineStore";
import type { TwinMode } from "./twinTypes";
import type {
  TrainingFeedback,
  TrainingSnapshot,
} from "./useTwinTraining";

export interface ProactiveCoachCue {
  clipId: string;
  badge: string;
  text: string;
}

export interface CoachTickInput {
  nowMs: number;
  tracked: boolean;
  wrongHand: boolean;
  assessment: boolean;
  mode: TwinMode;
  targetAngle: number | null;
  flexDeg?: number;
  wristSway: number;
  emergencyPaused: boolean;
  /** 用户正在说话、识别中、云端思考中或 AI 正在播报时为 true（主动教练绝对让位）。 */
  busy: boolean;
}

const PINCH_WRONG_TEXT: Record<number, string> = {
  1: "捏错手指啦，现在请用大拇指轻触食指哦。",
  2: "捏错手指啦，现在请用大拇指轻触中指哦。",
  3: "捏错手指啦，现在请用大拇指轻触无名指哦。",
  4: "捏错手指啦，现在请用大拇指轻触小指哦。",
};

const PINCH_NEXT_TEXT: Record<number, { clipId: string; text: string }> = {
  1: { clipId: "pinch_next_2", text: "食指完成了，接下来请用大拇指轻触中指。" },
  2: { clipId: "pinch_next_3", text: "中指完成了，接下来请用大拇指轻触无名指。" },
  3: { clipId: "pinch_next_4", text: "无名指完成了，最后请用大拇指轻触小指。" },
};

const FINGER_BOOST_TEXT: readonly string[] = [
  "前面这组做得不错，下一组请大拇指再多努努力哦！",
  "前面这组做得不错，下一组请食指再多努努力哦！",
  "前面这组做得不错，下一组请中指再多努努力哦！",
  "前面这组做得不错，下一组请无名指再多努努力哦！",
  "前面这组做得不错，下一组请小指再多努努力哦！",
];

function pickWeakestFinger(
  fingerStatus: readonly FingerStatus[],
  baseline: HandBaseline | null
): number {
  const redIdx = fingerStatus.findIndex((s) => s === "red");
  if (redIdx >= 0) return redIdx;
  const yellowIdx = fingerStatus.findIndex((s) => s === "yellow");
  if (yellowIdx >= 0) return yellowIdx;
  if (baseline && baseline.weakestFinger >= 0 && baseline.weakestFinger <= 4) {
    return baseline.weakestFinger;
  }
  return -1;
}

export class RealtimeCoachEngine {
  private lastGlobalCueAt = 0;
  private lastCategoryAt: Record<string, number> = {};
  private introSpokenKey: string | null = null;
  private wrongHandSince: number | null = null;
  private wristSwaySince: number | null = null;
  private almostSince: number | null = null;

  static readonly GLOBAL_COOLDOWN_MS = 7_500;
  static readonly CATEGORY_COOLDOWN_MS = 15_000;
  static readonly WRONG_HAND_DWELL_MS = 1_200;
  static readonly WRIST_SWAY_THRESHOLD = 0.085;
  static readonly WRIST_SWAY_DWELL_MS = 1_100;
  static readonly ALMOST_DWELL_MS = 1_100;

  resetForContext(): void {
    this.wrongHandSince = null;
    this.wristSwaySince = null;
    this.almostSince = null;
  }

  private canFire(category: string, nowMs: number, bypassGlobal = false): boolean {
    if (!bypassGlobal && nowMs - this.lastGlobalCueAt < RealtimeCoachEngine.GLOBAL_COOLDOWN_MS) {
      return false;
    }
    const prev = this.lastCategoryAt[category] ?? 0;
    return nowMs - prev >= RealtimeCoachEngine.CATEGORY_COOLDOWN_MS;
  }

  private markFired(category: string, nowMs: number): void {
    this.lastGlobalCueAt = nowMs;
    this.lastCategoryAt[category] = nowMs;
  }

  /** 进入某个训练/评估模式时的开场指导（同一模式只播报一次）。 */
  onEnter(
    assessment: boolean,
    mode: TwinMode,
    nowMs: number
  ): ProactiveCoachCue | null {
    const key = assessment ? "assess" : mode;
    if (this.introSpokenKey === key) return null;
    this.introSpokenKey = key;
    this.markFired("intro", nowMs);

    if (assessment) {
      return {
        clipId: "intro_assess",
        badge: "开场指导",
        text: "欢迎开始手部评估，请前臂轻靠桌面，慢慢握拳再完全张开，重复三次。",
      };
    }
    if (mode === "pinch") {
      return {
        clipId: "intro_pinch",
        badge: "开场指导",
        text: "现在开始拇指对指练习，用拇指依次轻触其余四指指腹，保持一秒再松开。",
      };
    }
    return {
      clipId: "intro_extension",
      badge: "开场指导",
      text: "我们开始五指伸展训练，请放稳手腕，慢慢握紧再完全张开，不痛优先。",
    };
  }

  /** 响应计次/完组/捏错指事件：给出捏错指提醒、换指引导、组间分指总结与节奏轻鼓励。 */
  onFeedback(
    feedback: Pick<TrainingFeedback, "id" | "kind" | "count" | "finger">,
    snapshot: Pick<TrainingSnapshot, "fingerStatus">,
    baseline: HandBaseline | null,
    assessment: boolean,
    nowMs: number
  ): ProactiveCoachCue | null {
    // 1. 对指捏错手指：高优先级立即提醒（5 秒独立冷却，绕过全局冷却）
    if (feedback.kind === "wrongPinchFinger" && feedback.finger) {
      const prevWrong = this.lastCategoryAt["wrong_pinch"] ?? 0;
      if (nowMs - prevWrong >= 5_000) {
        this.markFired("wrong_pinch", nowMs);
        return {
          clipId: `pinch_wrong_${feedback.finger}`,
          badge: "指位纠偏",
          text:
            PINCH_WRONG_TEXT[feedback.finger] ??
            "捏错手指啦，请对准目标手指轻轻捏合哦。",
        };
      }
      return null;
    }

    // 2. 单指对指完成 3 次：主动播报切换下一根手指（食指→中指→无名指→小指）
    if (feedback.kind === "fingerDone" && feedback.finger && PINCH_NEXT_TEXT[feedback.finger]) {
      const nextInfo = PINCH_NEXT_TEXT[feedback.finger];
      this.markFired("pinch_next", nowMs);
      return {
        clipId: nextInfo.clipId,
        badge: "换指引导",
        text: nextInfo.text,
      };
    }

    // 3. 组完成、一轮对指完成，或评估做到第 2/3 次时做针对弱指的阶段总结
    const isSetSummary =
      feedback.kind === "set" ||
      feedback.kind === "roundDone" ||
      (assessment && feedback.kind === "rep" && feedback.count === 2);

    if (isSetSummary) {
      const weakIdx = pickWeakestFinger(snapshot.fingerStatus, baseline);
      this.markFired("set_summary", nowMs);
      if (weakIdx >= 0) {
        return {
          clipId: `set_boost_${weakIdx}`,
          badge: "组间总结",
          text: FINGER_BOOST_TEXT[weakIdx],
        };
      }
      return {
        clipId: "set_great_all",
        badge: "组间总结",
        text: "前面这组做得非常棒，五指都很均衡，继续保持这个节奏！",
      };
    }

    const isGoodRep =
      (feedback.kind === "rep" && (feedback.count === 1 || feedback.count % 3 === 0)) ||
      (feedback.kind === "pinch" && (feedback.count === 1 || feedback.count % 2 === 0));

    if (isGoodRep && this.canFire("rep_good", nowMs)) {
      this.markFired("rep_good", nowMs);
      return {
        clipId: "rep_good",
        badge: "节奏鼓励",
        text: "做得真稳，节奏保持得很好，继续加油！",
      };
    }

    return null;
  }

  /** 周期性运动学观察（约 2.5Hz）：手别提醒、抗代偿提醒、差几度加油。 */
  onTick(input: CoachTickInput): ProactiveCoachCue | null {
    const {
      nowMs,
      tracked,
      wrongHand,
      mode,
      targetAngle,
      wristSway,
      emergencyPaused,
      busy,
    } = input;

    if (emergencyPaused || busy || !tracked) {
      this.wrongHandSince = null;
      this.wristSwaySince = null;
      this.almostSince = null;
      return null;
    }

    // 1. 错手提醒（高优先）
    if (wrongHand) {
      this.wrongHandSince ??= nowMs;
      if (
        nowMs - this.wrongHandSince >= RealtimeCoachEngine.WRONG_HAND_DWELL_MS &&
        this.canFire("wrong_hand", nowMs, true)
      ) {
        this.wrongHandSince = null;
        this.markFired("wrong_hand", nowMs);
        return {
          clipId: "warn_wrong_hand",
          badge: "手别提醒",
          text: "当前检测到另一只手，请换回目标手继续练习哦。",
        };
      }
      return null;
    }
    this.wrongHandSince = null;

    // 2. 腕部代偿晃动提醒
    if (wristSway > RealtimeCoachEngine.WRIST_SWAY_THRESHOLD) {
      this.wristSwaySince ??= nowMs;
      if (
        nowMs - this.wristSwaySince >= RealtimeCoachEngine.WRIST_SWAY_DWELL_MS &&
        this.canFire("wrist", nowMs)
      ) {
        this.wristSwaySince = null;
        this.markFired("wrist", nowMs);
        return {
          clipId: "warn_wrist",
          badge: "姿态纠偏",
          text: "手腕放稳在桌面上，尽量只用手指发力哦。",
        };
      }
    } else {
      this.wristSwaySince = null;
    }

    // 3. 握拳/伸展到一半“差几度”加油鼓励
    const inAlmostZone =
      mode === "extension" &&
      targetAngle !== null &&
      targetAngle >= (input.flexDeg ?? 57) * 0.6 &&
      targetAngle < (input.flexDeg ?? 57);
    if (inAlmostZone) {
      this.almostSince ??= nowMs;
      if (
        nowMs - this.almostSince >= RealtimeCoachEngine.ALMOST_DWELL_MS &&
        this.canFire("almost", nowMs)
      ) {
        this.almostSince = null;
        this.markFired("almost", nowMs);
        return {
          clipId: "encourage_almost",
          badge: "动作加油",
          text: "很好，已经快到位了，再多伸展一点点，加油！",
        };
      }
    } else {
      this.almostSince = null;
    }

    return null;
  }
}
