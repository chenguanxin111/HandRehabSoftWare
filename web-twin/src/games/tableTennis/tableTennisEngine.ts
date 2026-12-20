import {
  fingerMeanAngle,
  FOUR_FINGERS,
  handFlexion,
  TRACKING_CONFIDENCE,
} from "../../training/fingerMetrics";
import type { HandStateFrame, TrainingHand } from "../../types/protocol";

export const TABLE_WIDTH = 1.525;
export const TABLE_LENGTH = 2.74;
export const NET_HEIGHT = 0.1525;
export const BALL_RADIUS = 0.034;
export const BALLS = 5;
export const levels = {
  easy: {
    label: "轻松",
    flight: 2450,
    window: 6800,
    radius: 0.235,
    low: 42,
    high: 95,
  },
  normal: {
    label: "标准",
    flight: 1920,
    window: 4400,
    radius: 0.18,
    low: 50,
    high: 88,
  },
  hard: {
    label: "挑战",
    flight: 1500,
    window: 3100,
    radius: 0.135,
    low: 58,
    high: 82,
  },
};
export type Difficulty = keyof typeof levels;
export type Landing = "fixed" | "random";
export type Shot = "good" | "net" | "out" | "miss";
export type TableTennisStagePhase =
  | "intro"
  | "countdown"
  | "ready"
  | "serving"
  | "waiting_hit"
  | "returning"
  | "result"
  | "done";
export interface TableTennisOptions {
  hand: TrainingHand;
  difficulty: Difficulty;
  landing: Landing;
  reducedMotion: boolean;
}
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
  tone: "bounce" | "hit";
}
export type TableTennisRenderState = ReturnType<
  TableTennisEngine["getRenderState"]
>;
export type TableTennisStepResult =
  | "bounce"
  | "paddle_hit"
  | "opponent_hit"
  | "complete"
  | null;

const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, v));
const serve = { x: -0.18, y: 0.31, z: -1.32 };
const middle = { x: 0, z: 0.8 };
function arc(a: Vec3Tuple, b: Vec3Tuple, t: number, height: number): Vec3Tuple {
  t = clamp(t, 0, 1);
  return {
    x: a.x + (b.x - a.x) * t,
    z: a.z + (b.z - a.z) * t,
    y: a.y + (b.y - a.y) * t + 4 * height * t * (1 - t),
  };
}

// A light curl is enough to prepare. Only the final opening sets the virtual power.
export function readPalm(frame: HandStateFrame, hand: TrainingHand) {
  if (
    (frame.source !== "vision_front" && frame.source !== "vision_rear") ||
    !(frame.confidence >= TRACKING_CONFIDENCE) ||
    frame.handedness !== hand
  )
    return null;
  const [x, y] = frame.wristPos;
  const angle = handFlexion(frame.angles15);
  if (![x, y, angle].every(Number.isFinite)) return null;
  const curled = FOUR_FINGERS.filter(
    (i) => fingerMeanAngle(frame.angles15, i) >= 23,
  ).length;
  return { x, y, angle, closed: curled >= 3 && angle >= 31 };
}
export type Palm = NonNullable<ReturnType<typeof readPalm>>;
export const openingPower = (angle: number) =>
  Math.round(clamp((38 - angle) * 3, 0, 100));

export class TableTennisEngine {
  private phase: TableTennisStagePhase = "intro";
  private elapsed = 0;
  private lost = 9999;
  private wrongHand = false;
  private paused = false;
  private risk = false;
  private palm = { ...middle };
  private target = { ...middle };
  private ball = { ...serve };
  private launch = { ...serve };
  private trail: Vec3Tuple[] = [];
  private ripples: RippleEffect[] = [];
  private grip = false;
  private alignedGrip = false;
  private gripAngle = 0;
  private openingMs = 0;
  private openingSamples = 0;
  private lastPower = 0;
  private power = 0;
  private result: Shot | null = null;
  private early = false;
  private bounced = false;
  private replay = false;
  private counts = { good: 0, net: 0, out: 0, miss: 0 };
  private activeMs = 0;
  private lastInputValid = false;
  private get level() {
    return levels[this.options.difficulty];
  }
  private get aligned() {
    return (
      Math.hypot(this.palm.x - this.target.x, this.palm.z - this.target.z) <=
      this.level.radius
    );
  }
  private get played() {
    return Object.values(this.counts).reduce((a, b) => a + b, 0);
  }
  constructor(
    public options: TableTennisOptions,
    private random = Math.random,
  ) {}

  private enter(next: TableTennisStagePhase) {
    this.phase = next;
    this.elapsed = 0;
    this.bounced = false;
  }
  private disarm() {
    this.grip = this.alignedGrip = false;
    this.gripAngle = this.openingMs = this.openingSamples = 0;
  }
  private resetBall() {
    this.ball = { ...serve };
    this.trail = [];
    this.ripples = [];
    this.disarm();
    this.early = false;
    this.power = 0;
    this.result = null;
  }
  start() {
    if (this.phase !== "intro" || this.risk) return;
    this.enter("countdown");
  }
  pause(risk = false) {
    if (this.phase === "done") return;
    this.risk ||= risk;
    this.paused = true;
    this.disarm();
  }
  resume() {
    if (this.risk || !this.paused) return;
    this.paused = false;
    this.lost = 9999;
    this.lastInputValid = false;
    if (this.phase === "serving" || this.phase === "waiting_hit") this.retry();
    if (this.phase === "countdown") this.elapsed = 0;
  }
  private retry() {
    this.resetBall();
    this.replay = true;
    this.enter("ready");
  }
  private serveBall() {
    if (!this.replay && this.options.landing === "random") {
      this.target = {
        x: (this.random() - 0.5) * 0.94,
        z: 0.57 + this.random() * 0.47,
      };
    }
    this.replay = false;
    this.enter("serving");
  }
  input(sample: Palm | null, wrongHand = false) {
    if (this.paused || this.phase === "done") return;
    this.wrongHand = wrongHand;
    this.lastInputValid = !!sample;
    if (!sample) {
      this.disarm();
      return;
    }
    const smooth = this.lost > 240 ? 1 : 0.6;
    this.lost = 0;
    this.palm.x += (clamp(sample.x * 1.02, -0.67, 0.67) - this.palm.x) * smooth;
    this.palm.z +=
      (clamp(0.8 - sample.y * 0.78, 0.32, 1.26) - this.palm.z) * smooth;
    if (this.phase !== "serving" && this.phase !== "waiting_hit") return;

    if (this.openingMs) {
      if (!this.aligned || sample.closed) {
        this.power = 0;
        this.disarm();
      } else {
        // Ignore a one-frame spike from an occluded fingertip.
        const current = openingPower(sample.angle);
        const stable = Math.min(this.lastPower, current);
        this.power =
          this.openingSamples === 1 ? stable : Math.max(this.power, stable);
        this.lastPower = current;
        this.openingSamples++;
        return;
      }
    }
    if (sample.closed) {
      this.grip = true;
      this.gripAngle = Math.max(this.gripAngle, sample.angle);
      this.alignedGrip = this.aligned;
      this.early = false;
      this.power = 0;
    } else if (this.grip) {
      if (!this.aligned) this.alignedGrip = false;
      if (sample.angle <= Math.min(29, this.gripAngle - 5)) {
        if (this.phase === "waiting_hit" && this.aligned && this.alignedGrip) {
          this.openingMs = 1;
          this.openingSamples = 1;
          this.power = this.lastPower = openingPower(sample.angle);
        } else {
          this.disarm();
          this.early = true;
        }
      }
    }
  }
  private ripple(tone: RippleEffect["tone"]) {
    this.ripples = [{ ...this.ball, tone, ageSec: 0, maxAgeSec: 0.48 }];
  }
  private strike() {
    const { low, high } = this.level;
    this.result = this.power < low ? "net" : this.power > high ? "out" : "good";
    this.counts[this.result]++;
    this.launch = { ...this.ball };
    this.ripple("hit");
    this.disarm();
    this.enter("returning");
  }
  step(deltaMs: number): TableTennisStepResult {
    if (this.paused || this.phase === "intro" || this.phase === "done")
      return null;
    const dt = clamp(deltaMs, 0, 100);
    this.elapsed += dt;
    this.lost += dt;
    if (this.lost > 230) this.disarm();
    if (
      this.lost > 720 &&
      (this.phase === "serving" || this.phase === "waiting_hit")
    ) {
      this.retry();
      return null;
    }
    this.ripples = this.ripples.filter(
      (r) => (r.ageSec += dt / 1000) < r.maxAgeSec,
    );
    if (this.phase === "countdown") {
      if (this.elapsed >= 3000) this.enter("ready");
      return null;
    }
    if (this.phase === "ready") {
      if (this.lost < 230 && this.lastInputValid) {
        this.serveBall();
        return "opponent_hit";
      }
      return null;
    }
    this.activeMs += dt;
    if (!this.options.reducedMotion)
      this.trail = [...this.trail.slice(-7), this.ball];
    const bounce = { ...this.target, y: BALL_RADIUS };
    if (this.phase === "serving") {
      const t = this.elapsed / this.level.flight;
      const first = {
        x: (serve.x + this.target.x) / 2,
        y: BALL_RADIUS,
        z: -0.68,
      };
      this.ball =
        t < 0.29
          ? arc(serve, first, t / 0.29, 0.09)
          : arc(first, bounce, (t - 0.29) / 0.71, 0.32);
      if (t >= 1) {
        this.enter("waiting_hit");
        this.ripple("bounce");
        return "bounce";
      }
      if (!this.bounced && t >= 0.29) {
        this.bounced = true;
        this.ripple("bounce");
        return "bounce";
      }
    } else if (this.phase === "waiting_hit") {
      this.ball = {
        ...bounce,
        y:
          BALL_RADIUS +
          0.165 * (1 - Math.exp(-this.elapsed / 135)) +
          (this.options.reducedMotion
            ? 0
            : 0.019 * Math.sin(this.elapsed / 165)),
      };
      if (this.openingMs) {
        this.openingMs += dt;
        if (
          this.openingMs >= 450 &&
          this.openingSamples >= 2 &&
          this.lost < 180
        ) {
          this.strike();
          return "paddle_hit";
        }
      } else if (
        this.elapsed >= this.level.window &&
        this.lost < 230 &&
        this.lastInputValid
      ) {
        this.result = "miss";
        this.counts.miss++;
        this.launch = this.ball;
        this.enter("result");
      }
    } else if (this.phase === "returning") {
      const net = this.result === "net";
      const t = this.elapsed / (net ? 630 : 1470 - this.power * 5);
      const end = net
        ? { x: this.launch.x * 0.58, y: 0.105, z: BALL_RADIUS }
        : {
            x: -this.launch.x * 0.62,
            y: BALL_RADIUS,
            z:
              this.result === "out"
                ? -1.84
                : -0.48 - (this.power - this.level.low) * 0.015,
          };
      this.ball = arc(this.launch, end, t, net ? 0.055 : 0.285);
      if (t >= 1) {
        this.ripple("bounce");
        this.launch = this.ball;
        this.enter("result");
        return "bounce";
      }
    } else if (this.phase === "result") {
      const net = this.result === "net";
      const t = this.elapsed / 880;
      this.ball = arc(
        this.launch,
        {
          ...this.launch,
          y: net ? BALL_RADIUS : -0.65,
          z:
            this.launch.z + (net ? 0.4 : this.result === "miss" ? 1.18 : -1.32),
        },
        t,
        net ? 0.04 : 0.38,
      );
      if (this.elapsed >= 1650) {
        if (this.played >= BALLS) {
          this.enter("done");
          return "complete";
        }
        this.resetBall();
        this.enter("ready");
      }
    }
    return null;
  }
  private hint() {
    if (this.risk) return "已因不适暂停，请结束本轮";
    if (this.paused) return "已暂停，继续后重新就位";
    if (this.phase === "intro") return "先轻握，再移动，最后张开";
    if (this.phase === "countdown") return "掌心放进画面，准备接球";
    if (this.phase === "done") return "本轮结束";
    if (this.phase === "returning") return "已击球，看落点";
    if (this.result)
      return {
        good: "好球！保持这个幅度",
        net: "下网了，下次多张开一点",
        out: "出界了，下次少张开一点",
        miss: "漏接了，下一球先握拳对准",
      }[this.result];
    if (this.wrongHand)
      return "请换回" + (this.options.hand === "left" ? "左手" : "右手");
    if (this.lost > 350 || this.phase === "ready")
      return this.replay
        ? "手掌回到镜头内，这球重新发"
        : "让手掌完整入镜，准备发球";
    if (this.openingMs) return "保持张开，正在击球";
    if (this.early) return "张早了，重新轻握对准";
    if (!this.grip) return "轻轻握拳，准备接球";
    if (!this.alignedGrip) {
      const dx = this.target.x - this.palm.x,
        dz = this.target.z - this.palm.z;
      return (
        "保持握拳，向" +
        (Math.abs(dx) > Math.abs(dz)
          ? dx > 0
            ? "右"
            : "左"
          : dz > 0
            ? "下"
            : "上") +
        "移到黄圈"
      );
    }
    return this.phase === "serving" ? "已对准，等球落台" : "现在张开手掌！";
  }
  getRenderState() {
    const swing =
      this.phase === "returning" ? Math.max(0, 1 - this.elapsed / 360) : 0;
    const contact =
      this.phase === "returning"
        ? swing
        : clamp((this.openingMs - 315) / 135, 0, 1);
    const aim = { ...this.palm };
    const paddle = arc(
      { x: aim.x, y: 0.115, z: aim.z + 0.205 },
      { ...this.target, y: 0.195, z: this.target.z + 0.018 },
      contact,
      0,
    );
    return {
      phase: this.phase,
      countdown: Math.max(1, 3 - Math.floor(this.elapsed / 1000)),
      paused: this.paused,
      risk: this.risk,
      tracked: this.lost < 350,
      wrongHand: this.wrongHand,
      cueText: this.hint(),
      power: this.power,
      result: this.result,
      activeMs: this.activeMs,
      counts: { ...this.counts },
      played: this.played,
      closed: this.grip,
      aligned: this.alignedGrip,
      opening: !!this.openingMs,
      radius: this.level.radius,
      targetBouncePos: { ...this.target },
      waitRemainingRatio:
        this.phase === "waiting_hit"
          ? Math.max(0, 1 - this.elapsed / this.level.window)
          : null,
      ballPos: this.ball,
      ballTrail: this.trail,
      ripples: this.ripples,
      aim,
      playerPaddle: { pos: paddle, windup: this.grip ? 1 : 0, swing },
      opponentPaddle: {
        pos: { ...serve, z: serve.z - 0.06 },
        swing:
          this.phase === "serving" ? Math.max(0, 1 - this.elapsed / 350) : 0,
      },
    };
  }
}
