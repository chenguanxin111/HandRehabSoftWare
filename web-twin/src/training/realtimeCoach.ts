/**
 * P02 端侧主动实时 AI 陪伴引擎（零网络、纯确定性状态机，复用预制百炼 MP3 语音包）：
 * 覆盖全部训练模式：五指伸展、拇指对指、视觉单指屈伸。
 * - 每类高频反馈内置 3~4 条不同语气的暖声变体，轮换播报不单调；
 * - 中途“差一点”鼓励固定 2 秒停留阈值，且 `busy` 期间不清空驻留计时；
 * - `priority: "phase"`（就位/握到位/单次完成/完组/换指）：可立即打断旧的局部提示，紧跟手部节奏；
 * - `priority: "correct"`（错手/手腕晃动/入框提醒）：独立冷却防刷屏；
 * - `priority: "nudge"`（中途差一点加油/放松提醒）：每次动作最多 1 次，绝不打断阶段播报。
 */

import type { FingerStatus } from "../types/protocol";
import type { HandBaseline } from "./baselineStore";
import type { FourFinger } from "./fingerMetrics";
import type { SingleFingerRejectReason } from "./singleFingerTracker";
import type { TwinMode } from "./twinTypes";
import type {
  TrainingFeedback,
  TrainingSnapshot,
} from "./useTwinTraining";

export type CoachCuePriority = "phase" | "correct" | "nudge";

export interface ProactiveCoachCue {
  clipId: string;
  badge: string;
  text: string;
  priority?: CoachCuePriority;
}

interface CueVariant {
  clipId: string;
  text: string;
}

export interface CoachFeedbackOptions {
  mode?: TwinMode;
  hasRest?: boolean;
  isSetEnd?: boolean;
  pinchRepsPerFinger?: number;
}

export interface CoachTickInput {
  nowMs: number;
  tracked: boolean;
  wrongHand: boolean;
  assessment: boolean;
  mode: TwinMode;
  targetAngle: number | null;
  flexDeg?: number;
  openDeg?: number;
  phase?: "open" | "flexing" | "flexed" | "extending";
  isArmed?: boolean;
  singleFingerReject?: SingleFingerRejectReason | null;
  pinchRatio?: number | null;
  pinchMaxRatio?: number;
  neighborCoupledReps?: number;
  wristSway: number;
  emergencyPaused: boolean;
  /** 用户正在说话、识别中、云端思考中或播报中时为 true（暂缓发声，但不清空停留计时）。 */
  busy: boolean;
}

const PINCH_WRONG_TEXT: Record<number, string> = {
  1: "捏错手指啦，现在请用大拇指轻触食指哦。",
  2: "捏错手指啦，现在请用大拇指轻触中指哦。",
  3: "捏错手指啦，现在请用大拇指轻触无名指哦。",
  4: "捏错手指啦，现在请用大拇指轻触小指哦。",
};

const PINCH_NEXT_TEXT: Record<number, CueVariant> = {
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

const SF_INTRO_TEXT: Record<FourFinger, string> = {
  1: "现在开始食指单指训练，先张开手掌，只慢慢弯曲食指。",
  2: "现在开始中指单指训练，先张开手掌，只慢慢弯曲中指。",
  3: "现在开始无名指单指训练，先张开手掌，只慢慢弯曲无名指。",
  4: "现在开始小指单指训练，先张开手掌，只慢慢弯曲小指。",
};

const SF_READY_TEXT: Record<FourFinger, string> = {
  1: "手掌放好啦，请慢慢弯曲食指。",
  2: "手掌放好啦，请慢慢弯曲中指。",
  3: "手掌放好啦，请慢慢弯曲无名指。",
  4: "手掌放好啦，请慢慢弯曲小指。",
};

const EXT_FLEXED_POOL: readonly CueVariant[] = [
  { clipId: "ext_flexed_1", text: "太棒了，您做到了！现在把手掌慢慢张开。" },
  { clipId: "ext_flexed_2", text: "握得很稳，现在慢慢把手掌张开。" },
  { clipId: "ext_flexed_3", text: "漂亮！握拳到位啦，慢慢把五指舒展开。" },
  { clipId: "ext_flexed_4", text: "真不错，保持得很好，现在轻轻张开手掌。" },
];

const EXT_REP_POOL: readonly CueVariant[] = [
  { clipId: "ext_rep_1", text: "真棒，接着缓慢握拳。" },
  { clipId: "ext_rep_2", text: "很稳，再来一次握拳。" },
  { clipId: "ext_rep_3", text: "节奏特别好，我们继续慢慢握拳。" },
  { clipId: "ext_rep_4", text: "做得漂亮，手掌已经舒展开啦，再握一次拳。" },
];

const EXT_SET_GO_POOL: readonly CueVariant[] = [
  { clipId: "ext_set_go", text: "真棒，这一组五指伸展做完了，我们继续！" },
  { clipId: "ext_set_go_2", text: "太厉害了，顺利完成一组，保持这个好状态！" },
  { clipId: "ext_set_go_3", text: "这一组完成得非常稳，咱们接着练下一组！" },
];

const EXT_ALMOST_FLEX_POOL: readonly CueVariant[] = [
  { clipId: "encourage_almost", text: "您还差一点点哦，稍微再用点力。" },
  { clipId: "ext_almost_flex_2", text: "已经很接近啦，再往里收一点点，加油！" },
  { clipId: "ext_almost_flex_3", text: "慢慢来不着急，手指再轻轻弯多一点。" },
  { clipId: "ext_almost_flex_4", text: "就差最后一点幅度啦，稳住再用点力。" },
];

const EXT_ALMOST_OPEN_POOL: readonly CueVariant[] = [
  { clipId: "ext_almost_open", text: "再把手指慢慢舒展开一点，很好。" },
  { clipId: "ext_almost_open_2", text: "还差一点就完全张开啦，试着把指尖再打开些。" },
  { clipId: "ext_almost_open_3", text: "放松手掌，把五根手指再舒展一下。" },
];

const PINCH_OK_POOL: readonly CueVariant[] = [
  { clipId: "pinch_ok_1", text: "太棒了，轻触到位，慢慢松开再来一次。" },
  { clipId: "pinch_ok_2", text: "很准，松开手指继续。" },
  { clipId: "pinch_ok_3", text: "对得很稳，轻轻放开再来一下。" },
  { clipId: "pinch_ok_4", text: "漂亮！指尖碰得很准，放松再捏一次。" },
];

const PINCH_ALMOST_POOL: readonly CueVariant[] = [
  { clipId: "pinch_almost", text: "快碰到了哦，指尖再靠近一点点。" },
  { clipId: "pinch_almost_2", text: "就差一点距离啦，大拇指和目标指尖轻轻靠拢。" },
  { clipId: "pinch_almost_3", text: "慢慢对准，再靠近一点点就成功啦。" },
];

const SF_FLEXED_POOL: readonly CueVariant[] = [
  { clipId: "sf_flexed", text: "弯得很到位！现在把手指慢慢伸直。" },
  { clipId: "sf_flexed_2", text: "很好，弯曲很到位，慢慢伸直手指。" },
  { clipId: "sf_flexed_3", text: "漂亮！保持一下，现在把手指慢慢展开。" },
];

const SF_REP_POOL: readonly CueVariant[] = [
  { clipId: "sf_rep", text: "真棒，完成一次，接着慢慢弯曲。" },
  { clipId: "sf_rep_2", text: "节奏很稳，再来一次弯曲吧。" },
  { clipId: "sf_rep_3", text: "做得真好，继续慢慢弯曲手指。" },
];

const SF_ALMOST_POOL: readonly CueVariant[] = [
  { clipId: "sf_almost", text: "还差一点点哦，这根手指再多弯一点。" },
  { clipId: "sf_almost_2", text: "加油，目标手指再慢慢多弯一点点。" },
  { clipId: "sf_almost_3", text: "已经快到位啦，稳住再弯一点。" },
];

const WRONG_HAND_POOL: readonly CueVariant[] = [
  { clipId: "warn_wrong_hand", text: "当前检测到另一只手，请换回目标手继续练习哦。" },
  { clipId: "warn_wrong_hand_2", text: "咦，好像伸成另一只手啦，请换回目标手继续吧。" },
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
  private variantCursor: Record<string, number> = {};
  private introSpokenKey: string | null = null;
  private wrongHandSince: number | null = null;
  private wristSwaySince: number | null = null;
  private almostSince: number | null = null;
  private almostOutSince: number | null = null;
  private openAlmostSince: number | null = null;
  private openAlmostOutSince: number | null = null;
  private openResetSince: number | null = null;
  private pinchAlmostSince: number | null = null;
  private pinchAlmostOutSince: number | null = null;
  private sfFrameSince: number | null = null;

  private flexNudgeFired = false;
  private openNudgeFired = false;
  private pinchNudgeFired = false;
  private neighborNoticeFired = false;

  static readonly GLOBAL_COOLDOWN_MS = 7_500;
  static readonly CATEGORY_COOLDOWN_MS = 10_000;
  static readonly WRONG_HAND_DWELL_MS = 1_000;
  static readonly WRIST_SWAY_THRESHOLD = 0.085;
  static readonly WRIST_SWAY_DWELL_MS = 1_400;
  static readonly ALMOST_DWELL_MS = 2_000;
  static readonly ALMOST_DIP_GRACE_MS = 500;
  static readonly OPEN_RESET_DWELL_MS = 800;
  static readonly OPEN_ALMOST_DWELL_MS = 2_000;
  static readonly SF_ALMOST_DWELL_MS = 2_000;
  static readonly SF_FRAME_DWELL_MS = 1_200;
  static readonly PINCH_ALMOST_DWELL_MS = 2_000;

  resetForContext(): void {
    this.wrongHandSince = null;
    this.wristSwaySince = null;
    this.almostSince = null;
    this.almostOutSince = null;
    this.openAlmostSince = null;
    this.openAlmostOutSince = null;
    this.openResetSince = null;
    this.pinchAlmostSince = null;
    this.pinchAlmostOutSince = null;
    this.sfFrameSince = null;
    this.flexNudgeFired = false;
    this.openNudgeFired = false;
    this.pinchNudgeFired = false;
    this.neighborNoticeFired = false;
  }

  private pickVariant(key: string, pool: readonly CueVariant[]): CueVariant {
    const idx = this.variantCursor[key] ?? 0;
    this.variantCursor[key] = (idx + 1) % pool.length;
    return pool[idx % pool.length];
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
    nowMs: number,
    singleFingerTarget: FourFinger = 1
  ): ProactiveCoachCue | null {
    const key = assessment
      ? "assess"
      : mode === "single_finger"
        ? `single_finger_${singleFingerTarget}`
        : mode;
    if (this.introSpokenKey === key) return null;
    this.introSpokenKey = key;
    this.markFired("intro", nowMs);

    if (assessment) {
      return {
        clipId: "intro_assess",
        badge: "开场指导",
        text: "欢迎开始手部评估，请前臂轻靠桌面，慢慢握拳再完全张开，重复三次。",
        priority: "phase",
      };
    }
    if (mode === "pinch") {
      return {
        clipId: "intro_pinch",
        badge: "开场指导",
        text: "现在开始拇指对指，先用大拇指轻轻碰一下食指指尖。",
        priority: "phase",
      };
    }
    if (mode === "single_finger") {
      return {
        clipId: `sf_intro_${singleFingerTarget}`,
        badge: "开场指导",
        text: SF_INTRO_TEXT[singleFingerTarget],
        priority: "phase",
      };
    }
    return {
      clipId: "intro_extension",
      badge: "开场指导",
      text: "我们开始五指伸展，先把手掌自然张开，跟着画面慢慢来。",
      priority: "phase",
    };
  }

  /** 响应状态机实时事件：就位/握到位/单次/完组/对指/换指/放松。 */
  onFeedback(
    feedback: Pick<TrainingFeedback, "id" | "kind" | "count" | "finger">,
    snapshot: Pick<TrainingSnapshot, "fingerStatus">,
    baseline: HandBaseline | null,
    assessment: boolean,
    nowMs: number,
    opts?: CoachFeedbackOptions
  ): ProactiveCoachCue | null {
    const mode = opts?.mode;

    // 1. 首次张开就位
    if (feedback.kind === "ready") {
      this.flexNudgeFired = false;
      this.openNudgeFired = false;
      this.markFired("ready", nowMs);
      if (mode === "single_finger" && feedback.finger) {
        return {
          clipId: `sf_ready_${feedback.finger}`,
          badge: "动作引导",
          text: SF_READY_TEXT[feedback.finger],
          priority: "phase",
        };
      }
      return {
        clipId: "ext_ready_flex",
        badge: "动作引导",
        text: "手掌张开啦，请您缓慢握拳。",
        priority: "phase",
      };
    }

    // 2. 握拳 / 单指弯曲到位
    if (feedback.kind === "flexed") {
      this.flexNudgeFired = false;
      this.openNudgeFired = false;
      this.almostSince = null;
      this.markFired("flexed", nowMs);
      if (mode === "single_finger") {
        const v = this.pickVariant("sf_flexed", SF_FLEXED_POOL);
        return { ...v, badge: "动作到位", priority: "phase" };
      }
      const v = this.pickVariant("ext_flexed", EXT_FLEXED_POOL);
      return { ...v, badge: "动作到位", priority: "phase" };
    }

    // 3. 对指捏错手指（高优先 5s 独立冷却）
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
          priority: "correct",
        };
      }
      return null;
    }

    // 4. 其余手指紧张放松提示（10s 独立冷却）
    if (feedback.kind === "relaxHint") {
      if (this.canFire("relax_hint", nowMs, true)) {
        this.markFired("relax_hint", nowMs);
        return {
          clipId: "pinch_relax",
          badge: "放松提示",
          text: "其他手指尽量自然放松，不要太用力哦。",
          priority: "nudge",
        };
      }
      return null;
    }

    // 5. 单指对指轻触成功（非换指末次）
    if (feedback.kind === "pinch") {
      this.pinchNudgeFired = false;
      this.pinchAlmostSince = null;
      const limit = opts?.pinchRepsPerFinger ?? 3;
      if (feedback.count < limit) {
        this.markFired("pinch_ok", nowMs);
        const v = this.pickVariant("pinch_ok", PINCH_OK_POOL);
        return { ...v, badge: "对指到位", priority: "phase" };
      }
      return null;
    }

    // 6. 单指对指完成 3 次：主动播报切换下一根手指
    if (feedback.kind === "fingerDone" && feedback.finger && PINCH_NEXT_TEXT[feedback.finger]) {
      this.pinchNudgeFired = false;
      const nextInfo = PINCH_NEXT_TEXT[feedback.finger];
      this.markFired("pinch_next", nowMs);
      return {
        clipId: nextInfo.clipId,
        badge: "换指引导",
        text: nextInfo.text,
        priority: "phase",
      };
    }

    // 7. 全部完成
    if (feedback.kind === "done") {
      this.markFired("done", nowMs);
      if (mode === "single_finger") {
        return {
          clipId: "sf_done",
          badge: "训练完成",
          text: "太棒了，单指屈伸训练全部完成啦！",
          priority: "phase",
        };
      }
      return {
        clipId: "done_all_train",
        badge: "训练完成",
        text: "太棒了，本次训练全部完成，马上为您生成报告。",
        priority: "phase",
      };
    }

    // 8. 一轮对指完成
    if (feedback.kind === "roundDone") {
      this.markFired("set_summary", nowMs);
      if (mode === "pinch") {
        return {
          clipId: "pinch_round_done",
          badge: "对指完成",
          text: "太棒了，四根手指都对指完成啦，马上查看报告！",
          priority: "phase",
        };
      }
      const weakIdx = pickWeakestFinger(snapshot.fingerStatus, baseline);
      if (weakIdx >= 0) {
        return {
          clipId: `set_boost_${weakIdx}`,
          badge: "组间总结",
          text: FINGER_BOOST_TEXT[weakIdx],
          priority: "phase",
        };
      }
      return {
        clipId: "set_great_all",
        badge: "组间总结",
        text: "前面这组做得非常棒，五指都很均衡，继续保持这个节奏！",
        priority: "phase",
      };
    }

    // 9. 组完成 / 评估第 2 次
    const isSetSummary =
      feedback.kind === "set" ||
      (assessment && feedback.kind === "rep" && feedback.count === 2);

    if (isSetSummary) {
      this.flexNudgeFired = false;
      this.openNudgeFired = false;
      this.markFired("set_summary", nowMs);
      if (feedback.kind === "set" && opts?.hasRest) {
        return {
          clipId: "ext_set_rest",
          badge: "组间休息",
          text: "真棒，这一组做完啦！先放松手腕休息一下。",
          priority: "phase",
        };
      }
      const weakIdx = pickWeakestFinger(snapshot.fingerStatus, baseline);
      if (weakIdx >= 0) {
        return {
          clipId: `set_boost_${weakIdx}`,
          badge: "组间总结",
          text: FINGER_BOOST_TEXT[weakIdx],
          priority: "phase",
        };
      }
      if (mode === "extension") {
        const v = this.pickVariant("ext_set_go", EXT_SET_GO_POOL);
        return { ...v, badge: "组间鼓励", priority: "phase" };
      }
      return {
        clipId: "set_great_all",
        badge: "组间总结",
        text: "前面这组做得非常棒，五指都很均衡，继续保持这个节奏！",
        priority: "phase",
      };
    }

    // 10. 单次完成（非本组末次）
    if (feedback.kind === "rep" && !opts?.isSetEnd) {
      this.flexNudgeFired = false;
      this.openNudgeFired = false;
      this.openAlmostSince = null;
      this.markFired("rep_good", nowMs);
      if (mode === "single_finger") {
        const v = this.pickVariant("sf_rep", SF_REP_POOL);
        return { ...v, badge: "完成一次", priority: "phase" };
      }
      const v = this.pickVariant("ext_rep", EXT_REP_POOL);
      return { ...v, badge: "节奏鼓励", priority: "phase" };
    }

    return null;
  }

  /**
   * 周期性运动学观察（约 2.5Hz）：手别提醒、抗代偿、单指入框、2 秒差一点鼓励。
   * 注意：`busy=true` 时仅暂缓触发，绝不清空已累计的驻留计时！
   */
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
      phase,
      isArmed,
      singleFingerReject,
      pinchRatio,
      pinchMaxRatio = 0.42,
      neighborCoupledReps = 0,
    } = input;

    if (emergencyPaused) {
      this.wrongHandSince = null;
      this.wristSwaySince = null;
      this.almostSince = null;
      this.openAlmostSince = null;
      this.pinchAlmostSince = null;
      this.sfFrameSince = null;
      return null;
    }

    // 单指模式目标指被遮挡/出框提醒（即使追踪暂时受阻也可累积计时）
    if (
      mode === "single_finger" &&
      (singleFingerReject === "occluded" ||
        singleFingerReject === "jitter" ||
        singleFingerReject === "frame_gap")
    ) {
      this.sfFrameSince ??= nowMs;
      if (
        !busy &&
        nowMs - this.sfFrameSince >= RealtimeCoachEngine.SF_FRAME_DWELL_MS &&
        this.canFire("sf_frame", nowMs, true)
      ) {
        this.sfFrameSince = null;
        this.markFired("sf_frame", nowMs);
        return {
          clipId: "sf_frame",
          badge: "取景提醒",
          text: "请调整一下手的位置，让目标手指完整入框哦。",
          priority: "correct",
        };
      }
    } else {
      this.sfFrameSince = null;
    }

    if (!tracked) {
      this.wrongHandSince = null;
      this.wristSwaySince = null;
      this.almostSince = null;
      this.openAlmostSince = null;
      this.pinchAlmostSince = null;
      return null;
    }

    // 1. 错手提醒（高优先，1 秒停留，10 秒冷却）
    if (wrongHand) {
      this.wrongHandSince ??= nowMs;
      if (
        !busy &&
        nowMs - this.wrongHandSince >= RealtimeCoachEngine.WRONG_HAND_DWELL_MS &&
        this.canFire("wrong_hand", nowMs, true)
      ) {
        this.wrongHandSince = null;
        this.markFired("wrong_hand", nowMs);
        const v = this.pickVariant("warn_wrong_hand", WRONG_HAND_POOL);
        return { ...v, badge: "手别提醒", priority: "correct" };
      }
      return null;
    }
    this.wrongHandSince = null;

    // 2. 腕部代偿晃动提醒
    if (wristSway > RealtimeCoachEngine.WRIST_SWAY_THRESHOLD) {
      this.wristSwaySince ??= nowMs;
      if (
        !busy &&
        nowMs - this.wristSwaySince >= RealtimeCoachEngine.WRIST_SWAY_DWELL_MS &&
        this.canFire("wrist", nowMs, true)
      ) {
        this.wristSwaySince = null;
        this.markFired("wrist", nowMs);
        return {
          clipId: "warn_wrist",
          badge: "姿态纠偏",
          text: "手腕放稳在桌面上，尽量只用手指发力哦。",
          priority: "correct",
        };
      }
    } else {
      this.wristSwaySince = null;
    }

    // 3. 单指首次邻指随动安抚
    if (mode === "single_finger" && neighborCoupledReps > 0 && !this.neighborNoticeFired) {
      if (!busy) {
        this.neighborNoticeFired = true;
        this.markFired("sf_neighbor", nowMs);
        return {
          clipId: "sf_neighbor",
          badge: "温和提示",
          text: "旁边的手指跟着动一点很正常，放慢节奏就行。",
          priority: "nudge",
        };
      }
    }

    const flexDeg = input.flexDeg ?? 55;
    const openDeg = input.openDeg ?? 28;

    // 4. 五指伸展：握拳中途 2 秒差一点加油 / 伸掌中途 2 秒差一点加油
    //    容忍临界抖动（不因短暂越过 flexDeg 或 <500ms 回落而清空计时）
    if (mode === "extension" && targetAngle !== null) {
      const isOpeningPhase = phase === "flexed" || phase === "extending";
      if (!isOpeningPhase) {
        this.openAlmostSince = null;
        this.openAlmostOutSince = null;
        if (targetAngle <= openDeg) {
          this.openResetSince ??= nowMs;
          if (nowMs - this.openResetSince >= RealtimeCoachEngine.OPEN_RESET_DWELL_MS) {
            this.flexNudgeFired = false;
          }
        } else {
          this.openResetSince = null;
        }
        const inFlexAlmost =
          isArmed !== false &&
          targetAngle >= Math.max(openDeg + 4, flexDeg * 0.45);
        if (inFlexAlmost && !this.flexNudgeFired) {
          this.almostOutSince = null;
          this.almostSince ??= nowMs;
          if (!busy && nowMs - this.almostSince >= RealtimeCoachEngine.ALMOST_DWELL_MS) {
            this.almostSince = null;
            this.flexNudgeFired = true;
            this.markFired("almost", nowMs);
            const v = this.pickVariant("ext_almost_flex", EXT_ALMOST_FLEX_POOL);
            return { ...v, badge: "动作加油", priority: "nudge" };
          }
        } else if (!inFlexAlmost && this.almostSince !== null) {
          this.almostOutSince ??= nowMs;
          if (nowMs - this.almostOutSince >= RealtimeCoachEngine.ALMOST_DIP_GRACE_MS) {
            this.almostSince = null;
            this.almostOutSince = null;
          }
        }
      } else {
        this.almostSince = null;
        this.almostOutSince = null;
        this.openResetSince = null;
        const inOpenAlmost = targetAngle > openDeg;
        if (inOpenAlmost && !this.openNudgeFired) {
          this.openAlmostOutSince = null;
          this.openAlmostSince ??= nowMs;
          if (!busy && nowMs - this.openAlmostSince >= RealtimeCoachEngine.OPEN_ALMOST_DWELL_MS) {
            this.openAlmostSince = null;
            this.openNudgeFired = true;
            this.markFired("almost_open", nowMs);
            const v = this.pickVariant("ext_almost_open", EXT_ALMOST_OPEN_POOL);
            return { ...v, badge: "伸展加油", priority: "nudge" };
          }
        } else if (!inOpenAlmost && this.openAlmostSince !== null) {
          this.openAlmostOutSince ??= nowMs;
          if (nowMs - this.openAlmostOutSince >= RealtimeCoachEngine.ALMOST_DIP_GRACE_MS) {
            this.openAlmostSince = null;
            this.openAlmostOutSince = null;
          }
        }
      }
      return null;
    }

    // 5. 单指屈伸：弯曲中途 2 秒差一点加油（容忍临界抖动与短暂回落）
    if (mode === "single_finger" && targetAngle !== null) {
      const isOpeningPhase = phase === "flexed" || phase === "extending";
      if (!isOpeningPhase && targetAngle <= openDeg) {
        this.openResetSince ??= nowMs;
        if (nowMs - this.openResetSince >= RealtimeCoachEngine.OPEN_RESET_DWELL_MS) {
          this.flexNudgeFired = false;
        }
      } else {
        this.openResetSince = null;
      }
      const inSfAlmost =
        !isOpeningPhase &&
        isArmed !== false &&
        targetAngle >= Math.max(openDeg + 4, flexDeg * 0.45);
      if (inSfAlmost && !this.flexNudgeFired) {
        this.almostOutSince = null;
        this.almostSince ??= nowMs;
        if (!busy && nowMs - this.almostSince >= RealtimeCoachEngine.SF_ALMOST_DWELL_MS) {
          this.almostSince = null;
          this.flexNudgeFired = true;
          this.markFired("sf_almost", nowMs);
          const v = this.pickVariant("sf_almost", SF_ALMOST_POOL);
          return { ...v, badge: "单指加油", priority: "nudge" };
        }
      } else if (!inSfAlmost && this.almostSince !== null) {
        this.almostOutSince ??= nowMs;
        if (nowMs - this.almostOutSince >= RealtimeCoachEngine.ALMOST_DIP_GRACE_MS) {
          this.almostSince = null;
          this.almostOutSince = null;
        }
      }
      return null;
    }

    // 6. 拇指对指：接近但尚未轻触，2 秒加油（容忍短暂抖动）
    if (mode === "pinch" && pinchRatio != null) {
      const inPinchAlmost =
        pinchRatio > pinchMaxRatio && pinchRatio <= pinchMaxRatio * 1.85;
      if (inPinchAlmost && !this.pinchNudgeFired) {
        this.pinchAlmostOutSince = null;
        this.pinchAlmostSince ??= nowMs;
        if (!busy && nowMs - this.pinchAlmostSince >= RealtimeCoachEngine.PINCH_ALMOST_DWELL_MS) {
          this.pinchAlmostSince = null;
          this.pinchNudgeFired = true;
          this.markFired("pinch_almost", nowMs);
          const v = this.pickVariant("pinch_almost", PINCH_ALMOST_POOL);
          return { ...v, badge: "对指加油", priority: "nudge" };
        }
      } else if (!inPinchAlmost && this.pinchAlmostSince !== null) {
        this.pinchAlmostOutSince ??= nowMs;
        if (nowMs - this.pinchAlmostOutSince >= RealtimeCoachEngine.ALMOST_DIP_GRACE_MS) {
          this.pinchAlmostSince = null;
          this.pinchAlmostOutSince = null;
        }
      }
    }

    return null;
  }
}
