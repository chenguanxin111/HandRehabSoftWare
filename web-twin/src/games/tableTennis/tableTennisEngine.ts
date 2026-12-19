/**
 * M10 · G101/G102 指尖乒乓纯确定性 3D 球台物理与回球动画引擎（无 React/DOM 依赖）。
 *
 * 设计目标：
 * - 慢速、单人、固定落点、「球等人」的适老化康复回球玩法；
 * - 球台采用国际标准尺寸（宽 1.525m × 长 2.74m，球网 z=0 高 0.1525m，台面 y=0）；
 * - 球拍自动对位固定舒适击球点，用户仅专注目标指的「屈曲蓄力 → 伸展回击」，无需甩腕或追球；
 * - 球在空中发生丢手、暂停、风险暂停或切后台时立即冻结，恢复时不将后台时间算作飞行时间，
 *   不突跳、不扣分、不追补回合；
 * - 对同一 `eventId` 与 `cycleId` 严格去重，绝不重复得分或重复挥拍；
 * - 漏接仅记录 `miss`，绝不取消有效训练动作，也不追加额外次数。
 */

import type { GameEvent, GameOutcome, Hand } from "../../types/experience";

export const TABLE_WIDTH = 1.525;
export const TABLE_LENGTH = 2.74;
export const NET_HEIGHT = 0.1525;
export const BALL_RADIUS = 0.024; // 略微放大（比赛球 20mm → 24mm）增强移动端清晰可读性

export type TableTennisStagePhase =
  | "waiting_ready"
  | "serving"
  | "waiting_hit"
  | "returning"
  | "missed"
  | "frozen";

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

export interface RippleEffect {
  x: number;
  z: number;
  ageSec: number;
  maxAgeSec: number;
  tone: "bounce" | "hit" | "opponent";
}

export interface TableTennisOptions {
  hand: Hand;
  /** 无倒计时模式（默认 true）：球在击球区无限期柔和等待，不催促不扣分。 */
  noCountdown: boolean;
  /** 减少动画模式：取消浮摆、尾迹和粒子抖动。 */
  reducedMotion: boolean;
  /** 关闭无倒计时模式时的等待宽限时长（毫秒），默认 5500ms。 */
  waitTimeoutMs?: number;
}

export interface TableTennisStepResult {
  outcome: GameOutcome | null;
  soundCue: "bounce" | "paddle_hit" | "opponent_hit" | null;
}

export interface TableTennisRenderState {
  phase: TableTennisStagePhase;
  resumePhase: Exclude<TableTennisStagePhase, "frozen">;
  hand: Hand;
  /** 乒乓球 3D 世界坐标（米）。 */
  ballPos: Vec3Tuple;
  /** 球尾迹（最近若干位置，减少动画时为空）。 */
  ballTrail: readonly Vec3Tuple[];
  /** 台面固定落点（玩家侧）X/Z 坐标。 */
  targetBouncePos: { x: number; z: number };
  /** 玩家舒适击球点 3D 坐标。 */
  hitZonePos: Vec3Tuple;
  /** 玩家球拍位置与姿态。 */
  playerPaddle: {
    pos: Vec3Tuple;
    /** 蓄力后引程度 0..1（随目标指弯曲平滑增加）。 */
    windup: number;
    /** 挥拍击球脉冲 0..1（伸展回击瞬间峰值）。 */
    swing: number;
  };
  /** 远端对手球拍位置与挥拍姿态。 */
  opponentPaddle: {
    pos: Vec3Tuple;
    swing: number;
  };
  /** 台面落点涟漪特效。 */
  ripples: readonly RippleEffect[];
  /** 命中与漏接表现计数（独立于训练计次）。 */
  hitCount: number;
  missCount: number;
  streak: number;
  /** 温和限时模式下的剩余等待比例 0..1；无倒计时模式下为 null。 */
  waitRemainingRatio: number | null;
  /** 当前状态短提示。 */
  cueText: string;
}

const SERVE_DURATION_MS = 1280;
const SERVE_BOUNCE_T = 0.62;
const RETURN_DURATION_MS = 1160;
const RETURN_BOUNCE_T = 0.64;
const MISS_DURATION_MS = 780;
const MAX_STEP_DT_MS = 50;
const DEFAULT_WAIT_TIMEOUT_MS = 5500;
const TRAIL_MAX_POINTS = 10;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstep(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

/** 计算给定手别对应的固定落点与击球点（右手偏右，左手镜像偏左）。 */
export function fixedZoneForHand(hand: Hand): {
  targetBounce: { x: number; z: number };
  hitZone: Vec3Tuple;
  opponentServe: Vec3Tuple;
  opponentBounce: { x: number; z: number };
} {
  const side = hand === "left" ? -1 : 1;
  return {
    targetBounce: { x: side * 0.24, z: 0.62 },
    hitZone: { x: side * 0.34, y: 0.29, z: 1.24 },
    opponentServe: { x: -side * 0.16, y: 0.28, z: -1.32 },
    opponentBounce: { x: -side * 0.2, z: -0.78 },
  };
}

export class TableTennisEngine {
  private options: Required<TableTennisOptions>;
  private phase: TableTennisStagePhase = "waiting_ready";
  private resumePhase: Exclude<TableTennisStagePhase, "frozen"> = "waiting_ready";
  private phaseElapsedMs = 0;
  private activeCycleId = "c_0";
  private activeSessionId = "";
  private fingerFlexProgress = 0; // 0=伸展, 1=弯曲到位
  private flexedArmed = false;
  private ballPos: Vec3Tuple;
  private ballTrail: Vec3Tuple[] = [];
  private ripples: RippleEffect[] = [];
  private bounceEmittedInPhase = false;
  private playerWindup = 0;
  private playerSwing = 0;
  private opponentSwing = 0;
  private hitCount = 0;
  private missCount = 0;
  private streak = 0;
  private readonly handledEventIds = new Set<string>();
  private readonly scoredCycleIds = new Set<string>();

  constructor(options: TableTennisOptions) {
    this.options = {
      hand: options.hand,
      noCountdown: options.noCountdown,
      reducedMotion: options.reducedMotion,
      waitTimeoutMs: options.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS,
    };
    const zones = fixedZoneForHand(this.options.hand);
    this.ballPos = { ...zones.opponentServe };
  }

  updateOptions(patch: Partial<TableTennisOptions>): void {
    const prevHand = this.options.hand;
    this.options = {
      ...this.options,
      ...patch,
      waitTimeoutMs: patch.waitTimeoutMs ?? this.options.waitTimeoutMs,
    };
    if (this.options.reducedMotion) {
      this.ballTrail = [];
    }
    if (prevHand !== this.options.hand && this.phase === "waiting_ready") {
      this.ballPos = { ...fixedZoneForHand(this.options.hand).opponentServe };
    }
  }

  /**
   * 输入实时单指弯曲进度（0..1），让球拍跟随目标指平滑后引，
   * 仅作视觉反馈，绝不触发得分或计次。
   */
  setFingerFlexProgress(progress01: number): void {
    if (this.phase === "frozen") return;
    this.fingerFlexProgress = clamp01(progress01);
  }

  /** 重置视觉位置以同步新会话或视图切换，不清空已有表现计数。 */
  syncForViewAttach(params: {
    sessionId: string;
    frozen: boolean;
    hitCount: number;
    missCount: number;
  }): void {
    this.activeSessionId = params.sessionId;
    this.hitCount = params.hitCount;
    this.missCount = params.missCount;
    this.ballTrail = [];
    this.ripples = [];
    this.playerSwing = 0;
    this.opponentSwing = 0;
    this.flexedArmed = false;
    const zones = fixedZoneForHand(this.options.hand);
    this.ballPos = { ...zones.opponentServe };
    this.phaseElapsedMs = 0;
    this.resumePhase = "waiting_ready";
    this.phase = params.frozen ? "frozen" : "waiting_ready";
  }

  /** 立即冻结游戏时钟、球位置与球拍姿态（丢手 / 暂停 / 切后台）。 */
  freeze(): void {
    if (this.phase !== "frozen") {
      this.resumePhase = this.phase;
      this.phase = "frozen";
    }
  }

  /** 从冻结态原地平滑恢复（绝不追补后台经过的时间）。 */
  unfreeze(): void {
    if (this.phase === "frozen") {
      this.phase = this.resumePhase;
    }
  }

  /**
   * 消费来自 `SharedSingleFingerSession` 的结构化 `GameEvent`。
   * 返回产生的游戏表现结果（`GameOutcome`）与音效触发信号。
   */
  applyEvent(event: GameEvent): TableTennisStepResult {
    if (this.handledEventIds.has(event.eventId)) {
      return { outcome: null, soundCue: null };
    }
    this.handledEventIds.add(event.eventId);
    this.activeSessionId = event.sessionId;

    if (event.kind === "frozen" || event.kind === "tracking_lost") {
      this.freeze();
      return { outcome: null, soundCue: null };
    }

    if (event.kind === "reset") {
      this.ballTrail = [];
      this.flexedArmed = false;
      this.playerSwing = 0;
      const zones = fixedZoneForHand(this.options.hand);
      this.ballPos = { ...zones.opponentServe };
      this.phaseElapsedMs = 0;
      this.resumePhase = "waiting_ready";
      this.phase = "waiting_ready";
      return { outcome: null, soundCue: null };
    }

    // 收到有效动作事件前若处于丢手冻结态，恢复继续
    if (this.phase === "frozen") {
      this.unfreeze();
    }

    if (event.kind === "ready") {
      this.activeCycleId = event.cycleId;
      if (this.phase === "waiting_ready" || this.phase === "missed") {
        this.startServe();
        return { outcome: null, soundCue: "opponent_hit" };
      }
      return { outcome: null, soundCue: null };
    }

    if (event.kind === "flexed") {
      this.activeCycleId = event.cycleId;
      this.flexedArmed = true;
      this.fingerFlexProgress = 1;
      // 如果还没发球就开始弯曲，立刻发球到固定击球点迎接用户
      if (this.phase === "waiting_ready") {
        this.startServe();
        return { outcome: null, soundCue: "opponent_hit" };
      }
      return { outcome: null, soundCue: null };
    }

    if (event.kind === "returned" || event.kind === "rep_valid") {
      this.activeCycleId = event.cycleId;
      if (this.scoredCycleIds.has(event.cycleId)) {
        return { outcome: null, soundCue: null };
      }
      this.scoredCycleIds.add(event.cycleId);
      this.flexedArmed = false;
      this.hitCount += 1;
      this.streak += 1;
      this.startReturnSwing();
      const outcome: GameOutcome = {
        sessionId: event.sessionId,
        cycleId: event.cycleId,
        outcome: "hit",
      };
      return { outcome, soundCue: "paddle_hit" };
    }

    return { outcome: null, soundCue: null };
  }

  private startServe(): void {
    const zones = fixedZoneForHand(this.options.hand);
    this.phase = "serving";
    this.resumePhase = "serving";
    this.phaseElapsedMs = 0;
    this.bounceEmittedInPhase = false;
    this.opponentSwing = 1;
    this.ballPos = { ...zones.opponentServe };
    this.ballTrail = [];
  }

  private startReturnSwing(): void {
    const zones = fixedZoneForHand(this.options.hand);
    this.phase = "returning";
    this.resumePhase = "returning";
    this.phaseElapsedMs = 0;
    this.bounceEmittedInPhase = false;
    this.playerSwing = 1;
    this.ballPos = { ...zones.hitZone };
    this.ballTrail = [];
    this.ripples.push({
      x: zones.hitZone.x,
      z: zones.hitZone.z,
      ageSec: 0,
      maxAgeSec: 0.55,
      tone: "hit",
    });
  }

  /**
   * 固定/变步长推进 3D 球台物理与动画状态。
   * 冻结态下严格零推进；单帧 dt 上限钳制 50ms，杜绝后台切回突跳。
   */
  step(rawDtMs: number): TableTennisStepResult {
    if (this.phase === "frozen" || rawDtMs <= 0) {
      return { outcome: null, soundCue: null };
    }
    const dtMs = Math.min(MAX_STEP_DT_MS, rawDtMs);
    const dtSec = dtMs / 1000;
    this.phaseElapsedMs += dtMs;

    // 衰减球拍挥拍与涟漪
    this.playerSwing = Math.max(0, this.playerSwing - dtSec * 3.4);
    this.opponentSwing = Math.max(0, this.opponentSwing - dtSec * 3.2);
    const targetWindup = this.flexedArmed ? 1 : this.fingerFlexProgress;
    const windupLerp = this.options.reducedMotion ? 1 : Math.min(1, dtSec * 10);
    this.playerWindup = lerp(this.playerWindup, targetWindup, windupLerp);

    this.ripples = this.ripples
      .map((r) => ({ ...r, ageSec: r.ageSec + dtSec }))
      .filter((r) => r.ageSec < r.maxAgeSec);

    const zones = fixedZoneForHand(this.options.hand);
    let soundCue: TableTennisStepResult["soundCue"] = null;
    let outcome: GameOutcome | null = null;

    if (this.phase === "waiting_ready") {
      const bob = this.options.reducedMotion
        ? 0
        : Math.sin(this.phaseElapsedMs * 0.004) * 0.014;
      this.ballPos = {
        x: zones.opponentServe.x,
        y: zones.opponentServe.y + bob,
        z: zones.opponentServe.z,
      };
    } else if (this.phase === "serving") {
      const t = clamp01(this.phaseElapsedMs / SERVE_DURATION_MS);
      if (t < SERVE_BOUNCE_T) {
        // 第一段：对手拍 → 优雅越过球网 → 落在本方固定落点
        const u = t / SERVE_BOUNCE_T;
        const x = lerp(zones.opponentServe.x, zones.targetBounce.x, u);
        const z = lerp(zones.opponentServe.z, zones.targetBounce.z, u);
        // 抛物线确保在 z=0（u≈0.66）清晰高于球网（y > 0.30 > NET_HEIGHT 0.1525）
        const linearY = lerp(zones.opponentServe.y, BALL_RADIUS, u);
        const arcY = 4 * 0.25 * u * (1 - u);
        this.ballPos = { x, y: linearY + arcY, z };
      } else {
        if (!this.bounceEmittedInPhase) {
          this.bounceEmittedInPhase = true;
          soundCue = "bounce";
          this.ripples.push({
            x: zones.targetBounce.x,
            z: zones.targetBounce.z,
            ageSec: 0,
            maxAgeSec: 0.75,
            tone: "bounce",
          });
        }
        // 第二段：台面弹起 → 慢速稳稳升至固定舒适击球区
        const u = (t - SERVE_BOUNCE_T) / (1 - SERVE_BOUNCE_T);
        const ease = smoothstep(u);
        const x = lerp(zones.targetBounce.x, zones.hitZone.x, ease);
        const z = lerp(zones.targetBounce.z, zones.hitZone.z, ease);
        const baseY = lerp(BALL_RADIUS, zones.hitZone.y, ease);
        const liftY = 4 * 0.075 * u * (1 - u);
        this.ballPos = { x, y: baseY + liftY, z };
      }

      this.pushTrail();

      if (t >= 1) {
        this.phase = "waiting_hit";
        this.resumePhase = "waiting_hit";
        this.phaseElapsedMs = 0;
        this.ballPos = { ...zones.hitZone };
      }
    } else if (this.phase === "waiting_hit") {
      // 球等人模式：球在舒适击球点柔和浮停，绝不催促用户
      const hover = this.options.reducedMotion
        ? 0
        : Math.sin(this.phaseElapsedMs * 0.0055) * 0.016;
      this.ballPos = {
        x: zones.hitZone.x,
        y: zones.hitZone.y + hover,
        z: zones.hitZone.z,
      };

      if (
        !this.options.noCountdown &&
        this.phaseElapsedMs >= this.options.waitTimeoutMs
      ) {
        this.phase = "missed";
        this.resumePhase = "missed";
        this.phaseElapsedMs = 0;
        this.missCount += 1;
        this.streak = 0;
        const missKey = `miss_${this.activeCycleId}_${this.missCount}`;
        if (this.activeSessionId && !this.scoredCycleIds.has(missKey)) {
          this.scoredCycleIds.add(missKey);
          outcome = {
            sessionId: this.activeSessionId,
            cycleId: missKey,
            outcome: "miss",
          };
        }
      }
    } else if (this.phase === "returning") {
      const t = clamp01(this.phaseElapsedMs / RETURN_DURATION_MS);
      if (t < RETURN_BOUNCE_T) {
        // 回球第一段：本方击球点 → 高弧线过网 → 落对面台面
        const u = t / RETURN_BOUNCE_T;
        const x = lerp(zones.hitZone.x, zones.opponentBounce.x, u);
        const z = lerp(zones.hitZone.z, zones.opponentBounce.z, u);
        const linearY = lerp(zones.hitZone.y, BALL_RADIUS, u);
        const arcY = 4 * 0.28 * u * (1 - u);
        this.ballPos = { x, y: linearY + arcY, z };
      } else {
        if (!this.bounceEmittedInPhase) {
          this.bounceEmittedInPhase = true;
          soundCue = "bounce";
          this.ripples.push({
            x: zones.opponentBounce.x,
            z: zones.opponentBounce.z,
            ageSec: 0,
            maxAgeSec: 0.65,
            tone: "opponent",
          });
        }
        // 回球第二段：对面台面弹起 → 对手球拍接住
        const u = (t - RETURN_BOUNCE_T) / (1 - RETURN_BOUNCE_T);
        const ease = smoothstep(u);
        const x = lerp(zones.opponentBounce.x, zones.opponentServe.x, ease);
        const z = lerp(zones.opponentBounce.z, zones.opponentServe.z, ease);
        const y = lerp(BALL_RADIUS, zones.opponentServe.y, ease) + 4 * 0.06 * u * (1 - u);
        this.ballPos = { x, y, z };
      }

      this.pushTrail();

      if (t >= 1) {
        // 对手稳稳接住，立刻发出下一颗慢球，形成流畅连贯的对打节奏
        this.startServe();
        soundCue = "opponent_hit";
      }
    } else if (this.phase === "missed") {
      const t = clamp01(this.phaseElapsedMs / MISS_DURATION_MS);
      this.ballPos = {
        x: zones.hitZone.x,
        y: Math.max(-0.22, zones.hitZone.y - t * 0.44),
        z: zones.hitZone.z + t * 0.36,
      };
      if (t >= 1) {
        this.startServe();
        soundCue = "opponent_hit";
      }
    }

    return { outcome, soundCue };
  }

  private pushTrail(): void {
    if (this.options.reducedMotion) return;
    this.ballTrail.push({ ...this.ballPos });
    if (this.ballTrail.length > TRAIL_MAX_POINTS) {
      this.ballTrail.shift();
    }
  }

  getRenderState(): TableTennisRenderState {
    const zones = fixedZoneForHand(this.options.hand);
    const side = this.options.hand === "left" ? -1 : 1;

    // 球拍固定对齐落点，随屈曲后引（z 增大、x 外展）、挥拍前推（z 减小）
    const windupZ = this.playerWindup * 0.22;
    const windupX = side * this.playerWindup * 0.1;
    const swingZ = -this.playerSwing * 0.28;
    const swingY = this.playerSwing * 0.055;

    const playerPaddlePos: Vec3Tuple = {
      x: zones.hitZone.x + side * 0.15 + windupX,
      y: zones.hitZone.y + 0.01 + swingY,
      z: zones.hitZone.z + 0.26 + windupZ + swingZ,
    };

    const opponentPaddlePos: Vec3Tuple = {
      x: zones.opponentServe.x,
      y: zones.opponentServe.y + 0.02,
      z: zones.opponentServe.z - 0.09 + this.opponentSwing * 0.16,
    };

    const waitRemainingRatio =
      this.phase === "waiting_hit" && !this.options.noCountdown
        ? clamp01(1 - this.phaseElapsedMs / this.options.waitTimeoutMs)
        : null;

    const cueText =
      this.phase === "frozen"
        ? "球台已冻结 · 就位后继续"
        : this.phase === "waiting_ready"
          ? "伸直目标指准备接球"
          : this.phase === "serving"
            ? "来球啦 · 准备弯曲蓄力"
            : this.phase === "waiting_hit"
              ? this.flexedArmed
                ? "蓄力到位 · 伸直手指挥拍！"
                : "球在等你 · 弯曲目标指拉拍"
              : this.phase === "returning"
                ? "好球！漂亮回击"
                : "没关系 · 下一球慢慢来";

    return {
      phase: this.phase,
      resumePhase: this.resumePhase,
      hand: this.options.hand,
      ballPos: { ...this.ballPos },
      ballTrail: this.options.reducedMotion ? [] : [...this.ballTrail],
      targetBouncePos: { ...zones.targetBounce },
      hitZonePos: { ...zones.hitZone },
      playerPaddle: {
        pos: playerPaddlePos,
        windup: this.playerWindup,
        swing: this.playerSwing,
      },
      opponentPaddle: {
        pos: opponentPaddlePos,
        swing: this.opponentSwing,
      },
      ripples: [...this.ripples],
      hitCount: this.hitCount,
      missCount: this.missCount,
      streak: this.streak,
      waitRemainingRatio,
      cueText,
    };
  }
}
