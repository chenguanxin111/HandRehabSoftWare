import { evaluateFiveDim, buildShortRecommendations } from "../src/evaluator/fiveDimEvaluator";
import { describe, expect, it, beforeEach } from "vitest";

import {
  NET_HEIGHT,
  TableTennisEngine,
  fixedZoneForHand,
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
  handedness: "left" | "right" = "right"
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

describe("M10 · T19/T20 共享单指会话与 3D 指尖乒乓引擎", () => {
  beforeEach(() => {
    clearSharedSingleFingerSession();
  });

  it("T19: 同一段 3 次有效轨迹在跟练、全命中、先漏接、中途切玩法下有效训练计次严格一致", () => {
    const trajectory = buildValidIndexTrajectory(3);
    const baseCfg = {
      targetFinger: 1 as const,
      expectedHand: "right" as const,
      ...DEFAULT_SINGLE_FINGER_CONFIG,
      repsPerSet: 5,
      targetSets: 1,
    };

    // 1. 纯模型跟练
    const sGuided = new SharedSingleFingerSession({
      userId: "patient01",
      hand: "right",
      config: baseCfg,
      initialView: "guided",
    });
    trajectory.forEach((f) => sGuided.pushFrame(f));

    // 2. 指尖乒乓全部命中
    const sHit = new SharedSingleFingerSession({
      userId: "patient01",
      hand: "right",
      config: baseCfg,
      initialView: "table_tennis",
    });
    const engineHit = new TableTennisEngine({
      hand: "right",
      noCountdown: true,
      reducedMotion: false,
    });
    for (const f of trajectory) {
      const evs = sHit.pushFrame(f);
      for (const ev of evs) {
        const res = engineHit.applyEvent(ev);
        if (res.outcome) sHit.recordGameOutcome(res.outcome);
      }
      engineHit.step(33);
    }

    // 3. 指尖乒乓先触发超时漏接（关闭无倒计时），再执行相同轨迹
    const sMissThenPlay = new SharedSingleFingerSession({
      userId: "patient01",
      hand: "right",
      config: baseCfg,
      initialView: "table_tennis",
    });
    const engineMiss = new TableTennisEngine({
      hand: "right",
      noCountdown: false,
      reducedMotion: false,
      waitTimeoutMs: 400,
    });
    // 先发一球并推进到超时漏接
    const readyEv = {
      sessionId: sMissThenPlay.sessionId,
      taskId: sMissThenPlay.taskId,
      eventId: "synthetic_ready_1",
      cycleId: "c_miss_0",
      activeMs: 0,
      kind: "ready" as const,
    };
    engineMiss.applyEvent(readyEv);
    for (let i = 0; i < 60; i += 1) {
      const res = engineMiss.step(40);
      if (res.outcome) sMissThenPlay.recordGameOutcome(res.outcome);
    }
    expect(sMissThenPlay.getSnapshot().missCount).toBeGreaterThanOrEqual(1);
    // 再喂入同样的 3 次轨迹（不记游戏命中，只验证训练次数不受漏接扣减）
    for (const f of trajectory) {
      sMissThenPlay.pushFrame(f);
    }

    // 4. 中途无缝切换玩法：第 1 次在 guided，切到 table_tennis 完成第 2 次，再切回 guided 完成第 3 次
    const sSwitch = new SharedSingleFingerSession({
      userId: "patient01",
      hand: "right",
      config: baseCfg,
      initialView: "guided",
    });
    const engineSwitch = new TableTennisEngine({
      hand: "right",
      noCountdown: true,
      reducedMotion: false,
    });
    let switchedToGame = false;
    let switchedBack = false;
    for (const f of trajectory) {
      const evs = sSwitch.pushFrame(f);
      if (sSwitch.activeView === "table_tennis") {
        for (const ev of evs) {
          const res = engineSwitch.applyEvent(ev);
          if (res.outcome) sSwitch.recordGameOutcome(res.outcome);
        }
        engineSwitch.step(33);
      }
      const repsNow = sSwitch.getSnapshot().completedReps;
      if (!switchedToGame && repsNow === 1) {
        switchedToGame = true;
        const swEv = sSwitch.switchView("table_tennis");
        engineSwitch.applyEvent(swEv);
      } else if (!switchedBack && repsNow === 2) {
        switchedBack = true;
        sSwitch.switchView("guided");
      }
    }

    // 四种回放的有效训练计次完全一致（均为 3 次），任务目标量不变，而游戏命中数彼此独立
    expect(sGuided.getSnapshot().completedReps).toBe(3);
    expect(sHit.getSnapshot().completedReps).toBe(3);
    expect(sMissThenPlay.getSnapshot().completedReps).toBe(3);
    expect(sSwitch.getSnapshot().completedReps).toBe(3);

    expect(sGuided.getSnapshot().targetReps).toBe(5);
    expect(sHit.getSnapshot().targetReps).toBe(5);
    expect(sMissThenPlay.getSnapshot().targetReps).toBe(5);
    expect(sSwitch.getSnapshot().targetReps).toBe(5);

    expect(sGuided.getSnapshot().hitCount).toBe(0);
    expect(sHit.getSnapshot().hitCount).toBe(3);
    expect(sSwitch.getSnapshot().hitCount).toBe(1);
  });

  it("T19: 重复重放同一 eventId 与 cycleId 绝不重复得分或重复计数", () => {
    const engine = new TableTennisEngine({
      hand: "right",
      noCountdown: true,
      reducedMotion: false,
    });
    const dupEvent = {
      sessionId: "sess_dup",
      taskId: "task_1",
      eventId: "ev_same_1",
      cycleId: "c_1",
      activeMs: 1200,
      kind: "rep_valid" as const,
    };

    const first = engine.applyEvent(dupEvent);
    const second = engine.applyEvent(dupEvent);
    const thirdDifferentEventSameCycle = engine.applyEvent({
      ...dupEvent,
      eventId: "ev_same_2",
    });

    expect(first.outcome?.outcome).toBe("hit");
    expect(second.outcome).toBeNull();
    expect(thirdDifferentEventSameCycle.outcome).toBeNull();
    expect(engine.getRenderState().hitCount).toBe(1);
  });

  it("T20: 球在空中丢手、暂停、切后台时立即冻结，不突跳、不扣分、不追补回合", () => {
    const engine = new TableTennisEngine({
      hand: "right",
      noCountdown: false,
      reducedMotion: false,
      waitTimeoutMs: 1000,
    });
    engine.applyEvent({
      sessionId: "s1",
      taskId: "t1",
      eventId: "e1",
      cycleId: "c_1",
      activeMs: 0,
      kind: "ready",
    });

    // 球飞至半空
    for (let i = 0; i < 12; i += 1) engine.step(30);
    const beforeFreeze = engine.getRenderState();
    expect(beforeFreeze.phase).toBe("serving");

    // 空中丢手 / 切后台冻结
    engine.applyEvent({
      sessionId: "s1",
      taskId: "t1",
      eventId: "e2",
      cycleId: "lost",
      activeMs: 360,
      kind: "tracking_lost",
    });
    expect(engine.getRenderState().phase).toBe("frozen");

    // 即使经过很长后台时间，球位置完全不动且绝不触发漏接
    for (let i = 0; i < 100; i += 1) {
      const r = engine.step(500);
      expect(r.outcome).toBeNull();
    }
    const stillFrozen = engine.getRenderState();
    expect(stillFrozen.ballPos).toEqual(beforeFreeze.ballPos);
    expect(stillFrozen.missCount).toBe(0);

    // 恢复后从原冻结位置平滑前进（单帧大 dt 也被钳制，不会突跳）
    engine.unfreeze();
    engine.step(2000); // 模拟后台切回第一帧超大 delta
    const afterResume = engine.getRenderState();
    expect(afterResume.phase).toBe("serving");
    expect(
      Math.hypot(
        afterResume.ballPos.x - beforeFreeze.ballPos.x,
        afterResume.ballPos.y - beforeFreeze.ballPos.y,
        afterResume.ballPos.z - beforeFreeze.ballPos.z
      )
    ).toBeLessThan(0.25);
  });

  it("T20: 无倒计时模式（球等人）在固定落点无限期等待，绝不催促或判漏接", () => {
    const engine = new TableTennisEngine({
      hand: "right",
      noCountdown: true,
      reducedMotion: true,
    });
    engine.applyEvent({
      sessionId: "s_wait",
      taskId: "t1",
      eventId: "e_ready",
      cycleId: "c_1",
      activeMs: 0,
      kind: "ready",
    });
    // 推进 30 秒，球应安稳停在 waiting_hit 固定击球点，0 漏接
    for (let i = 0; i < 600; i += 1) {
      const res = engine.step(50);
      expect(res.outcome).toBeNull();
    }
    const state = engine.getRenderState();
    expect(state.phase).toBe("waiting_hit");
    expect(state.waitRemainingRatio).toBeNull();
    expect(state.missCount).toBe(0);
    expect(state.ballTrail.length).toBe(0); // reducedMotion 下不产生尾迹
  });

  it("T20: 发球与回球弧线均清晰越过球网，且左右手固定落点严格镜像对称", () => {
    const leftZones = fixedZoneForHand("left");
    const rightZones = fixedZoneForHand("right");
    expect(leftZones.targetBounce.x).toBeCloseTo(-rightZones.targetBounce.x, 5);
    expect(leftZones.hitZone.x).toBeCloseTo(-rightZones.hitZone.x, 5);

    const engine = new TableTennisEngine({
      hand: "right",
      noCountdown: true,
      reducedMotion: false,
    });
    engine.applyEvent({
      sessionId: "s_net",
      taskId: "t1",
      eventId: "e_r",
      cycleId: "c_1",
      activeMs: 0,
      kind: "ready",
    });

    let minNetClearance = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 60; i += 1) {
      engine.step(25);
      const b = engine.getRenderState().ballPos;
      if (Math.abs(b.z) < 0.08) {
        minNetClearance = Math.min(minNetClearance, b.y);
      }
    }
    expect(minNetClearance).toBeGreaterThan(NET_HEIGHT);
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
  for (const bad of [{ confidence:0 }, { handedness:"left" as const }]) {
    const session = new SharedSingleFingerSession({userId:"test",hand:"right",
      config:{...DEFAULT_SINGLE_FINGER_CONFIG,targetFinger:1}});
    frames.forEach((f,i)=>session.pushFrame(i===12 ? {...f,...bad} : f));
    expect(session.getSnapshot().completedReps).toBe(0);
    expect(session.getSnapshot().uncountedReasons.length).toBeGreaterThan(0);
    session.pause(true);
    session.reset();
    expect(session.resume()).toBe(false);
  }
  const assessment = evaluateFiveDim({sessionId:"single",mode:"twin_single_finger",frames,
    taskMetrics:{completedReps:1,targetReps:1},
    singleFinger:{targetFinger:1,range:{minOpenDeg:12,maxFlexDeg:64},algorithm:"single-v1",
      flexTargetDeg:52,openMaxDeg:26,holdMs:220,uncountedReasons:[]}});
  expect(assessment.weakestFinger).toBe(-1);
  expect(assessment.fingerStatus).toBeNull();
  expect(assessment.clinicalRef).toBeNull();
  expect(buildShortRecommendations(assessment).join("")).not.toContain("拇指");
});
