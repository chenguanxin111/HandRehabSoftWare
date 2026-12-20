import {
  evaluateFiveDim,
  buildShortRecommendations,
} from "../src/evaluator/fiveDimEvaluator";
import { describe, expect, it, beforeEach } from "vitest";

import {
  NET_HEIGHT,
  TableTennisEngine,
  readPalm,
} from "../src/games/tableTennis/tableTennisEngine";
import {
  SharedSingleFingerSession,
  acquireSharedSingleFingerSession,
  clearSharedSingleFingerSession,
} from "../src/training/sharedSingleFingerSession";
import { DEFAULT_SINGLE_FINGER_CONFIG } from "../src/training/singleFingerTracker";
import type { Angles15, HandStateFrame, Vec3 } from "../src/types/protocol";

function makeVisionLandmarks(): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i < 21; i += 1) {
    pts.push([0.35 + (i % 5) * 0.06, 0.35 + Math.floor(i / 5) * 0.08, -0.02]);
  }
  return pts;
}

function makeFrame(
  ts: number,
  seq: number,
  indexDeg: number,
  handedness: "left" | "right" = "right",
): HandStateFrame {
  const angles: Angles15 = [
    [10, 10, 10],
    [indexDeg, indexDeg, indexDeg],
    [12, 12, 12],
    [12, 12, 12],
    [12, 12, 12],
  ];
  return {
    v: 1,
    type: "hand_frame",
    ts,
    seq,
    sessionId: null,
    source: "vision_rear",
    handedness,
    confidence: 0.96,
    angles15: angles,
    palmQuat: [0, 0, 0, 1],
    wristPos: [0, 0, 0],
    landmarks21: makeVisionLandmarks(),
    tension5: null,
    imu: null,
  };
}

/** 构造一段包含 `repCount` 次完整有效食指屈伸的确定性合成轨迹。 */
function buildValidIndexTrajectory(repCount: number): HandStateFrame[] {
  const frames: HandStateFrame[] = [];
  let ts = 1000;
  let seq = 1;
  const pushHold = (deg: number, steps: number) => {
    for (let i = 0; i < steps; i += 1) {
      frames.push(makeFrame(ts, seq, deg, "right"));
      ts += 80;
      seq += 1;
    }
  };
  // 初始伸展就位
  pushHold(12, 5);
  for (let r = 0; r < repCount; r += 1) {
    // 渐进屈曲到 64° 并保持 >= 220ms
    pushHold(34, 2);
    pushHold(64, 5);
    // 渐进伸展回 12° 并保持 >= 220ms
    pushHold(36, 2);
    pushHold(12, 5);
  }
  return frames;
}

describe("掌控乒乓 · 整手回球", () => {
  beforeEach(() => clearSharedSingleFingerSession());
  function game(random = false) {
    const engine = new TableTennisEngine(
      {
        hand: "right",
        difficulty: "normal",
        landing: random ? "random" : "fixed",
        reducedMotion: false,
      },
      () => 0.99,
    );
    const tick = (ms: number, angle = 36, x = 0, y = 0) => {
      for (let t = 0; t < ms; t += 25) {
        engine.input({ angle, x, y, closed: angle >= 31 });
        engine.step(25);
      }
      return engine.getRenderState();
    };
    engine.start();
    return { engine, tick };
  }

  it("uses the palm position and multiple fingers, not just the index", () => {
    const frame = makeFrame(1, 1, 85);
    expect(readPalm(frame, "right")?.closed).toBe(false);
    frame.angles15[2] = frame.angles15[3] = [32, 32, 32];
    expect(readPalm(frame, "right")?.closed).toBe(true);
    expect(readPalm(frame, "left")).toBeNull();
    expect(readPalm({ ...frame, confidence: 0 }, "right")).toBeNull();
    const { tick } = game();
    const left = tick(500, 32, -0.4, -0.3);
    const right = tick(500, 32, 0.4, 0.3);
    expect(left.playerPaddle.pos.x).toBeLessThan(right.playerPaddle.pos.x);
    expect(left.playerPaddle.pos.z).toBeGreaterThan(right.playerPaddle.pos.z);
    expect(right.phase).toBe("countdown");
  });

  it.each([
    [27, "net"],
    [16, "good"],
    [5, "out"],
  ] as const)("scores opening %i as %s exactly once", (angle, outcome) => {
    const { tick } = game();
    expect(tick(5050, 32).phase).toBe("waiting_hit");
    const shot = tick(550, angle);
    expect(shot.result).toBe(outcome);
    expect(shot.played).toBe(1);
    expect(tick(2000, angle).played).toBe(1);
  });

  it("requires a closed approach to the actual random landing before opening", () => {
    const { tick } = game(true);
    const state = tick(5050);
    expect(state.targetBouncePos.x).toBeGreaterThan(0.4);
    expect(tick(600, 16).played).toBe(0);
    expect(tick(600, 16, 0.45, -0.3).played).toBe(0);
    expect(tick(350, 34, 0.45, -0.3).aligned).toBe(true);
    expect(tick(550, 16, 0.45, -0.3).counts.good).toBe(1);
  });

  it("rejects early release, checks net clearance both ways, and counts timeout once", () => {
    const { tick } = game();
    tick(3150);
    let min = 1;
    for (let i = 0; i < 82; i++) {
      const p = tick(25, 16).ballPos;
      if (Math.abs(p.z) < 0.04) min = Math.min(min, p.y);
    }
    expect(min).toBeGreaterThan(NET_HEIGHT + 0.034);
    expect(tick(4500, 16).counts.miss).toBe(1);
    const next = tick(4000);
    expect(next.phase).toBe("waiting_hit");
    min = 1;
    for (let i = 0; i < 65; i++) {
      const p = tick(25, 16).ballPos;
      if (Math.abs(p.z) < 0.04) min = Math.min(min, p.y);
    }
    expect(min).toBeGreaterThan(NET_HEIGHT + 0.034);
    expect(min).toBeLessThan(1);
  });

  it("brief loss keeps motion, long loss re-serves, risk pause cannot resume", () => {
    const { engine, tick } = game();
    const before = tick(3900);
    engine.input(null);
    engine.step(90);
    expect(engine.getRenderState().ballPos.z).toBeGreaterThan(before.ballPos.z);
    for (let i = 0; i < 12; i++) engine.step(80);
    expect(engine.getRenderState()).toMatchObject({
      phase: "ready",
      played: 0,
    });
    expect(tick(100).phase).toBe("serving");
    engine.pause();
    engine.resume();
    expect(tick(100).phase).toBe("serving");
    engine.pause(true);
    engine.resume();
    expect(tick(6000)).toMatchObject({ paused: true, risk: true, played: 0 });
  });

  it("finishes after five serves including missed shots", () => {
    const { tick } = game();
    expect(tick(50000, 10)).toMatchObject({
      phase: "done",
      counts: { miss: 5 },
      played: 5,
    });
  });

  it("T03/C101: 风险暂停跨视图切到指尖乒乓仍保持锁定，且切账号彻底隔离会话", () => {
    const s1 = acquireSharedSingleFingerSession({
      userId: "patient01",
      hand: "right",
      config: { targetFinger: 1, ...DEFAULT_SINGLE_FINGER_CONFIG },
      initialView: "guided",
    });
    s1.pause(true);
    expect(s1.getSnapshot().safetyLocked).toBe(true);

    // 切到指尖乒乓仍复用同一会话并保持风险暂停锁定
    const s1Game = acquireSharedSingleFingerSession({
      userId: "patient01",
      hand: "right",
      config: { targetFinger: 1, ...DEFAULT_SINGLE_FINGER_CONFIG },
      initialView: "table_tennis",
    });
    expect(s1Game.sessionId).toBe(s1.sessionId);
    expect(s1Game.getSnapshot().safetyLocked).toBe(true);
    expect(s1Game.resume()).toBe(false);

    // 风险暂停下推入完整轨迹绝不计次
    buildValidIndexTrajectory(2).forEach((f) => s1Game.pushFrame(f));
    expect(s1Game.getSnapshot().completedReps).toBe(0);

    // 切换到 patient02 时自动新建干净隔离会话
    const s2 = acquireSharedSingleFingerSession({
      userId: "patient02",
      hand: "right",
      config: { targetFinger: 1, ...DEFAULT_SINGLE_FINGER_CONFIG },
      initialView: "table_tennis",
    });
    expect(s2.sessionId).not.toBe(s1.sessionId);
    expect(s2.getSnapshot().safetyLocked).toBe(false);
    expect(s2.getSnapshot().completedReps).toBe(0);
  });
});

it("does not score inactive fingers or join a rep across one lost frame", () => {
  const frames = buildValidIndexTrajectory(1);
  for (const bad of [{ confidence: 0 }, { handedness: "left" as const }]) {
    const session = new SharedSingleFingerSession({
      userId: "test",
      hand: "right",
      config: { ...DEFAULT_SINGLE_FINGER_CONFIG, targetFinger: 1 },
    });
    frames.forEach((f, i) =>
      session.pushFrame(i === 12 ? { ...f, ...bad } : f),
    );
    expect(session.getSnapshot().completedReps).toBe(0);
    expect(session.getSnapshot().uncountedReasons.length).toBeGreaterThan(0);
    session.pause(true);
    session.reset();
    expect(session.resume()).toBe(false);
  }
  const assessment = evaluateFiveDim({
    sessionId: "single",
    mode: "twin_single_finger",
    frames,
    taskMetrics: { completedReps: 1, targetReps: 1 },
    singleFinger: {
      targetFinger: 1,
      range: { minOpenDeg: 12, maxFlexDeg: 64 },
      algorithm: "single-v1",
      flexTargetDeg: 52,
      openMaxDeg: 26,
      holdMs: 220,
      uncountedReasons: [],
    },
  });
  expect(assessment.weakestFinger).toBe(-1);
  expect(assessment.fingerStatus).toBeNull();
  expect(assessment.clinicalRef).toBeNull();
  expect(buildShortRecommendations(assessment).join("")).not.toContain("拇指");
});
