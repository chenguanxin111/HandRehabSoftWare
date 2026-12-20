import { describe, expect, it } from "vitest";

import type { Angles15, HandStateFrame } from "../src/types/protocol";
import {
  ASSESSMENT_EXTENSION_CONFIG,
  ExtensionTracker,
  resolveExtensionConfig,
} from "../src/training/extensionTracker";
import { handFlexion } from "../src/training/fingerMetrics";

const FRAME_MS = 1000 / 30;

/** 四指屈曲角均为 flex、拇指为其 0.6 倍的合成帧。 */
function makeFrame(flex: number, ts: number, confidence = 0.95): HandStateFrame {
  const angles15 = [
    [flex * 0.6, flex * 0.6, flex * 0.6],
    [flex, flex, flex],
    [flex, flex, flex],
    [flex, flex, flex],
    [flex, flex, flex],
  ] as Angles15;
  return {
    v: 1,
    type: "hand_frame",
    ts,
    seq: Math.round(ts / FRAME_MS),
    sessionId: "sess_test",
    source: "vision_rear",
    handedness: "right",
    confidence,
    angles15,
    palmQuat: [0, 0, 0, 1],
    wristPos: [0, 0, 0],
    landmarks21: null,
    tension5: null,
    imu: null,
  };
}

interface ScriptedSegment {
  flex: number;
  seconds: number;
  confidence?: number;
}

/** 按脚本逐帧驱动 tracker，返回全部事件。 */
function drive(
  tracker: ExtensionTracker,
  segments: ScriptedSegment[],
  startMs = 0
): ReturnType<ExtensionTracker["push"]> {
  const events: ReturnType<ExtensionTracker["push"]> = [];
  let ts = startMs;
  for (const segment of segments) {
    const frames = Math.round((segment.seconds * 1000) / FRAME_MS);
    for (let i = 0; i < frames; i += 1) {
      ts += FRAME_MS;
      events.push(...tracker.push(makeFrame(segment.flex, ts, segment.confidence)));
    }
  }
  return events;
}

describe("ExtensionTracker", () => {
  it("counts one rep after open -> fist -> open with the required hold", () => {
    const tracker = new ExtensionTracker();
    const events = drive(tracker, [
      { flex: 8, seconds: 0.6 },
      { flex: 80, seconds: 0.8 },
      { flex: 8, seconds: 0.8 },
    ]);
    expect(events.map((e) => e.type)).toEqual(["ready", "flexed", "rep"]);
    expect(tracker.reps).toBe(1);
    expect(tracker.totalReps).toBe(1);
    expect(tracker.phase).toBe("open");
  });

  it("does not count when the fist is not held long enough", () => {
    const tracker = new ExtensionTracker();
    const events = drive(tracker, [
      { flex: 8, seconds: 0.6 },
      { flex: 80, seconds: 0.1 },
      { flex: 8, seconds: 0.8 },
    ]);
    expect(events.map((e) => e.type)).toEqual(["ready"]);
    expect(tracker.reps).toBe(0);
  });

  it("must first see an open hand before counting (arming)", () => {
    const tracker = new ExtensionTracker();
    expect(tracker.isArmed).toBe(false);
    drive(tracker, [{ flex: 80, seconds: 1 }]);
    expect(tracker.isArmed).toBe(false);
    drive(tracker, [{ flex: 8, seconds: 0.6 }], 1000);
    expect(tracker.isArmed).toBe(true);
  });

  it("ignores half-flexed hysteresis band between open and fist thresholds", () => {
    const tracker = new ExtensionTracker();
    drive(tracker, [{ flex: 8, seconds: 0.6 }]);
    const events = drive(
      tracker,
      [
        { flex: 45, seconds: 1 },
        { flex: 80, seconds: 0.8 },
        { flex: 45, seconds: 1 },
        { flex: 8, seconds: 0.8 },
      ],
      600
    );
    expect(events.map((e) => e.type)).toEqual(["flexed", "rep"]);
    expect(tracker.reps).toBe(1);
  });

  it("completes sets and emits done at the target", () => {
    const tracker = new ExtensionTracker({
      flexTargetDeg: 65,
      openMaxDeg: 25,
      holdMs: 200,
      repsPerSet: 2,
      targetSets: 2,
    });
    const cycle: ScriptedSegment[] = [
      { flex: 80, seconds: 0.6 },
      { flex: 8, seconds: 0.6 },
    ];
    const events = drive(tracker, [
      { flex: 8, seconds: 0.5 },
      ...cycle,
      ...cycle,
      ...cycle,
      ...cycle,
    ]);
    expect(events.filter((e) => e.type === "rep")).toHaveLength(4);
    expect(
      events.filter((e) => e.type === "set").map((e) => (e as { sets: number }).sets)
    ).toEqual([1, 2]);
    expect(events.at(-1)).toMatchObject({ type: "done", sets: 2, totalReps: 4 });
    expect(tracker.isDone).toBe(true);
    expect(tracker.progress).toBe(1);
    // 完成后不再计数
    expect(drive(tracker, cycle, 5000)).toEqual([]);
    expect(tracker.totalReps).toBe(4);
  });

  it("drops the in-progress fist after tracking is lost", () => {
    const tracker = new ExtensionTracker();
    const events = drive(tracker, [
      { flex: 8, seconds: 0.6 },
      { flex: 80, seconds: 0.8 },
      { flex: 80, seconds: 0.6, confidence: 0 },
      { flex: 8, seconds: 0.8 },
    ]);
    expect(events.map((e) => e.type)).toEqual(["ready", "flexed"]);
    expect(tracker.reps).toBe(0);
  });

  it("tracks the peak flexion of every finger for the summary", () => {
    const tracker = new ExtensionTracker();
    drive(tracker, [
      { flex: 8, seconds: 0.6 },
      { flex: 72, seconds: 0.8 },
    ]);
    expect(tracker.fingerPeaks.slice(1)).toEqual([72, 72, 72, 72]);
    expect(tracker.fingerPeaks[0]).toBeCloseTo(43.2, 5);
  });

  it("assessment preset needs only three cycles", () => {
    expect(ASSESSMENT_EXTENSION_CONFIG.repsPerSet).toBe(3);
    expect(ASSESSMENT_EXTENSION_CONFIG.targetSets).toBe(1);
    const tracker = new ExtensionTracker(ASSESSMENT_EXTENSION_CONFIG);
    const cycle: ScriptedSegment[] = [
      { flex: 60, seconds: 0.6 },
      { flex: 10, seconds: 0.6 },
    ];
    const events = drive(tracker, [
      { flex: 10, seconds: 0.5 },
      ...cycle,
      ...cycle,
      ...cycle,
    ]);
    expect(events.at(-1)).toMatchObject({ type: "done" });
  });

  it("reset returns to the initial state", () => {
    const tracker = new ExtensionTracker();
    drive(tracker, [
      { flex: 8, seconds: 0.6 },
      { flex: 80, seconds: 0.8 },
    ]);
    tracker.reset();
    expect(tracker.isArmed).toBe(false);
    expect(tracker.reps).toBe(0);
    expect(tracker.fingerPeaks).toEqual([0, 0, 0, 0, 0]);
    expect(handFlexion(makeFrame(60, 0).angles15)).toBe(60);
  });
});

it("uses the adopted threshold and discards a half cycle on pause", () => {
  const trial = (targetFlexionDeg: number) => {
    const config = resolveExtensionConfig(false, {
      userConfirmed: true, targetFlexionDeg, holdMs: 600,
      planSummary: { title: "test", gamesIncluded: [], cycles: 2, durationMin: 5, intensityLabel: "常规" }
    });
    expect(config.targetSets).toBe(2);
    const tracker = new ExtensionTracker(config);
    let time = 0;
    const hold = (flex: number) => {
      for (let i = 0; i < 30; i++) tracker.push(makeFrame(flex, time += FRAME_MS));
    };
    hold(10); hold(58); tracker.interrupt(); hold(10);
    expect(tracker.totalReps).toBe(0);
    hold(58); hold(10);
    return tracker.totalReps;
  };
  expect(trial(48)).toBe(1);
  expect(trial(68)).toBe(0);
});

it("T07: rejects short holds, ignores reps during inter-set rest, and stops at maxDurationMs", () => {
  const restTracker = new ExtensionTracker({
    flexTargetDeg: 50,
    openMaxDeg: 28,
    holdMs: 300,
    repsPerSet: 1,
    targetSets: 2,
    restMs: 1000,
  });
  let t = 0;
  const pushDeg = (deg: number, count: number) => {
    const out = [];
    for (let i = 0; i < count; i += 1) {
      t += 50;
      out.push(...restTracker.push(makeFrame(deg, t)));
    }
    return out;
  };
  pushDeg(10, 8); // arm open (400ms)
  // Short hold (< 300ms) should be rejected
  pushDeg(65, 3);
  pushDeg(10, 8);
  expect(restTracker.totalReps).toBe(0);
  expect(restTracker.uncountedReasons().some((r) => r.code === "short_hold")).toBe(true);

  // Valid rep completes set 1 and triggers 1000ms rest
  pushDeg(65, 8);
  const setEvents = pushDeg(10, 8);
  expect(setEvents.some((e) => e.type === "set")).toBe(true);
  expect(restTracker.totalReps).toBe(1);

  // Rep attempted during rest must be ignored
  pushDeg(65, 8);
  pushDeg(10, 8);
  expect(restTracker.totalReps).toBe(1);
  expect(restTracker.uncountedReasons().some((r) => r.code === "resting_ignored")).toBe(true);

  // Max duration limit stops session cleanly once
  const capTracker = new ExtensionTracker({
    flexTargetDeg: 50,
    openMaxDeg: 28,
    holdMs: 200,
    repsPerSet: 10,
    targetSets: 3,
    maxDurationMs: 600,
  });
  let ct = 0;
  const capEvents = [];
  for (let i = 0; i < 20; i += 1) {
    ct += 50;
    capEvents.push(...capTracker.push(makeFrame(10, ct)));
  }
  expect(capEvents.filter((e) => e.type === "done")).toHaveLength(1);
  expect(capTracker.isDone).toBe(true);
});

it("locks exact task time and excludes rest, tracking gaps and pause from the clock", () => {
  const plan = { userConfirmed:true, holdMs:200, targetFlexionDeg:48, durationSec:300, repsPerSet:1, restSec:2,
    planSummary:{ title:"test", gamesIncluded:[], cycles:2, durationMin:5, intensityLabel:"test" } };
  const cfg = resolveExtensionConfig(false, plan);
  expect(cfg.maxDurationMs).toBe(180000);
  expect(cfg.restMs).toBe(2000);
  expect(resolveExtensionConfig(true,plan).maxDurationMs).toBeUndefined();
  const t=new ExtensionTracker(cfg);
  let ts=0;
  const push=(angle:number,n=3)=>{for(let i=0;i<n;i++) t.push(makeFrame(angle,ts+=100));};
  push(15);push(55);push(15);
  expect(t.totalReps).toBe(1);
  const first=t.activeMs;
  push(85,19);
  expect(t.activeMs).toBe(first);
  expect(t.fingerPeaks[1]).toBe(55);
  push(55);push(15);
  expect(t.totalReps).toBe(1);
  const before=t.activeMs;
  t.interrupt();ts+=60000;push(15,1);
  expect(t.activeMs).toBe(before);
  ts+=4000;push(15,1);
  expect(t.activeMs).toBe(before);
  push(15);push(55);push(15);
  expect(t.isDone).toBe(true);
  expect(t.timedOut).toBe(false);
});
