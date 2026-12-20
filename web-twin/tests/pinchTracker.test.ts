import { describe, expect, it } from "vitest";

import type { Angles15, HandStateFrame, Vec3 } from "../src/types/protocol";
import {
  DEFAULT_PINCH_CONFIG,
  PinchTracker,
} from "../src/training/pinchTracker";
import { thumbTipDistanceRatio } from "../src/training/fingerMetrics";

const FRAME_MS = 1000 / 30;

const ORIGIN: Vec3 = [0, 0, 0];

/** 构造掌宽为 1 的关键点：拇指尖与 [finger] 指尖的间距为 ratio。 */
function makeLandmarks(finger: number, ratio: number): Vec3[] {
  const landmarks: Vec3[] = Array.from({ length: 21 }, () => [0.5, 0.5, 0.5]);
  landmarks[5] = [0, 0, 0];
  landmarks[17] = [1, 0, 0]; // 掌宽 = 1
  landmarks[4] = [0.3, 0.5, 0];
  landmarks[4 + finger * 4] = [0.3 + ratio, 0.5, 0];
  return landmarks;
}

function makeFrame(
  finger: number,
  ratio: number,
  ts: number,
  otherFlex = 6,
  withLandmarks = true
): HandStateFrame {
  const flex = (value: number): [number, number, number] => [value, value, value];
  const angles15 = [
    flex(otherFlex),
    flex(otherFlex),
    flex(otherFlex),
    flex(otherFlex),
    flex(otherFlex),
  ] as Angles15;
  return {
    v: 1,
    type: "hand_frame",
    ts,
    seq: Math.round(ts / FRAME_MS),
    sessionId: "sess_test",
    source: "vision_rear",
    handedness: "right",
    confidence: 0.95,
    angles15,
    palmQuat: [0, 0, 0, 1],
    wristPos: [0, 0, 0],
    landmarks21: withLandmarks ? makeLandmarks(finger, ratio) : null,
    tension5: null,
    imu: null,
  };
}

interface PinchSegment {
  ratio: number;
  seconds: number;
  otherFlex?: number;
}

function drive(
  tracker: PinchTracker,
  segments: PinchSegment[],
  startMs = 0,
  withLandmarks = true
) {
  const events: ReturnType<PinchTracker["push"]> = [];
  let ts = startMs;
  for (const segment of segments) {
    const frames = Math.round((segment.seconds * 1000) / FRAME_MS);
    for (let i = 0; i < frames; i += 1) {
      ts += FRAME_MS;
      events.push(
        ...tracker.push(
          makeFrame(
            tracker.targetFinger,
            segment.ratio,
            ts,
            segment.otherFlex,
            withLandmarks
          )
        )
      );
    }
  }
  return events;
}

describe("thumbTipDistanceRatio", () => {
  it("normalizes by palm width so distance from camera does not matter", () => {
    const near = makeLandmarks(2, 0.2);
    const far = near.map(([x, y, z]) => [x * 3, y * 3, z * 3] as Vec3);
    expect(thumbTipDistanceRatio(near, 2)).toBeCloseTo(0.2, 6);
    expect(thumbTipDistanceRatio(far, 2)).toBeCloseTo(0.2, 6);
  });

  it("returns null without landmarks", () => {
    expect(thumbTipDistanceRatio(null, 1)).toBeNull();
    expect(thumbTipDistanceRatio([ORIGIN], 1)).toBeNull();
  });

  it("uses 2D XY fingertip distance so monocular Z depth noise does not block pinch", () => {
    const lm = makeLandmarks(1, 0.25);
    // Inject huge monocular Z error (+0.85 palm width) between thumb and index tip
    lm[4] = [0.3, 0.5, -0.45];
    lm[8] = [0.55, 0.5, 0.4];
    expect(thumbTipDistanceRatio(lm, 1)).toBeCloseTo(0.25, 6);
  });
});

describe("PinchTracker", () => {
  it("starts with the index finger and counts a held pinch", () => {
    const tracker = new PinchTracker();
    expect(tracker.targetFinger).toBe(1);
    const events = drive(tracker, [
      { ratio: 1.2, seconds: 0.4 },
      { ratio: 0.2, seconds: 0.6 },
    ]);
    expect(events).toEqual([{ type: "pinch", finger: 1, count: 1 }]);
    expect(tracker.totalReps).toBe(1);
    expect(tracker.isTouching).toBe(true);
  });

  it("does not count a touch shorter than the hold time", () => {
    const tracker = new PinchTracker();
    const events = drive(tracker, [
      { ratio: 1.2, seconds: 0.3 },
      { ratio: 0.2, seconds: 0.1 },
      { ratio: 1.2, seconds: 0.5 },
    ]);
    expect(events).toEqual([]);
  });

  it("requires a release before counting the next pinch", () => {
    const tracker = new PinchTracker();
    const events = drive(tracker, [
      { ratio: 0.2, seconds: 3 }, // 持续贴合只记 1 次
      { ratio: 0.4, seconds: 1 }, // 未完全松开，仍不计数
      { ratio: 1.2, seconds: 0.5 },
      { ratio: 0.2, seconds: 0.6 },
    ]);
    expect(events.map((e) => e.type)).toEqual(["pinch", "pinch"]);
    expect(tracker.countsByFinger[1]).toBe(2);
  });

  it("moves to the next finger after repsPerFinger pinches", () => {
    const tracker = new PinchTracker({
      ...DEFAULT_PINCH_CONFIG,
      repsPerFinger: 2,
    });
    const events = drive(tracker, [
      { ratio: 0.2, seconds: 0.5 },
      { ratio: 1.2, seconds: 0.4 },
      { ratio: 0.2, seconds: 0.5 },
    ]);
    expect(events.map((e) => e.type)).toEqual(["pinch", "pinch", "fingerDone"]);
    expect(tracker.targetFinger).toBe(2);
    expect(tracker.targetProgress).toBe(0);
  });

  it("completes a round over four fingers and wraps back to the index", () => {
    const tracker = new PinchTracker({
      ...DEFAULT_PINCH_CONFIG,
      holdMs: 100,
      repsPerFinger: 1,
    });
    // 逐帧驱动：每根手指先分开，再捏合直到记满一次
    const events: ReturnType<PinchTracker["push"]> = [];
    let ts = 0;
    const step = (ratio: number) => {
      ts += FRAME_MS;
      events.push(...tracker.push(makeFrame(tracker.targetFinger, ratio, ts)));
    };
    for (let finger = 0; finger < 4; finger += 1) {
      for (let i = 0; i < 10; i += 1) step(1.2);
      for (let i = 0; i < 30 && tracker.targetFinger === finger + 1; i += 1) {
        step(0.2);
      }
      expect(tracker.targetFinger).toBe(((finger + 1) % 4) + 1);
    }
    expect(events.filter((e) => e.type === "pinch")).toHaveLength(4);
    expect(events.filter((e) => e.type === "fingerDone")).toHaveLength(4);
    expect(events.at(-1)).toMatchObject({ type: "roundDone", rounds: 1 });
    expect(tracker.targetFinger).toBe(1);
    expect(tracker.totalReps).toBe(4);
  });

  it("counts a direct slide to the next finger without a full release", () => {
    const tracker = new PinchTracker({
      ...DEFAULT_PINCH_CONFIG,
      holdMs: 100,
      repsPerFinger: 1,
    });
    const events: ReturnType<PinchTracker["push"]>[] = [];
    let ts = 0;
    // 始终保持贴合状态 2 秒：换指后无需松开即可继续计数
    for (let i = 0; i < 60; i += 1) {
      ts += FRAME_MS;
      events.push(tracker.push(makeFrame(tracker.targetFinger, 0.2, ts)));
    }
    const flat = events.flat();
    expect(flat.filter((e) => e.type === "pinch").length).toBeGreaterThanOrEqual(2);
  });

  it("emits a relax hint when the other fingers stay flexed", () => {
    const tracker = new PinchTracker();
    const events = drive(tracker, [
      { ratio: 1.2, seconds: 1, otherFlex: 55 },
    ]);
    expect(events.some((e) => e.type === "relaxHint")).toBe(true);
    const relaxed = new PinchTracker();
    expect(
      drive(relaxed, [{ ratio: 1.2, seconds: 1, otherFlex: 6 }]).some(
        (e) => e.type === "relaxHint"
      )
    ).toBe(false);
  });

  it("produces no events when landmarks are unavailable", () => {
    const tracker = new PinchTracker();
    expect(
      drive(tracker, [{ ratio: 0.2, seconds: 1 }], 0, false)
    ).toEqual([]);
  });

  it("reset clears counts and returns to the index finger", () => {
    const tracker = new PinchTracker({
      ...DEFAULT_PINCH_CONFIG,
      holdMs: 200,
      repsPerFinger: 1,
    });
    // 捏合 0.3s：0.2s 时记满一次并换指，剩余 0.1s 不足保持时长，不会连锁计数
    drive(tracker, [
      { ratio: 0.2, seconds: 0.3 },
      { ratio: 1.2, seconds: 0.4 },
    ]);
    expect(tracker.targetFinger).toBe(2);
    tracker.reset();
    expect(tracker.targetFinger).toBe(1);
    expect(tracker.totalReps).toBe(0);
    expect(tracker.rounds).toBe(0);
  });

  it("emits wrongFinger when user pinches another finger instead of targetFinger", () => {
    const tracker = new PinchTracker();
    // Target is index (1), all fingers spread apart except middle (2) pinching thumb (ratio=0.2)
    const events: ReturnType<PinchTracker["push"]> = [];
    for (let i = 1; i <= 20; i += 1) {
      const frame = makeFrame(2, 0.2, i * FRAME_MS);
      const lm = frame.landmarks21!;
      // Keep non-pinching fingertips spread out from thumb [0.3, 0.5, 0]
      lm[8] = [1.4, 0.5, 0];  // index (target) far
      lm[16] = [1.4, 0.7, 0]; // ring far
      lm[20] = [1.4, 0.9, 0]; // pinky far
      events.push(...tracker.push(frame));
    }
    expect(events).toContainEqual({
      type: "wrongFinger",
      actual: 2,
      expected: 1,
    });
    expect(tracker.totalReps).toBe(0);
  });

  it("pauses before switching to next finger and mutes wrongFinger during transition grace", () => {
    const tracker = new PinchTracker({
      ...DEFAULT_PINCH_CONFIG,
      holdMs: 100,
      repsPerFinger: 1,
      fingerTransitionPauseMs: 3000,
      wrongFingerGraceMs: 1000,
    });
    const events: ReturnType<PinchTracker["push"]> = [];
    let ts = 0;
    const spreadFrame = (pinchedFinger: number, ratio: number) => {
      ts += 100;
      const f = makeFrame(pinchedFinger, ratio, ts);
      const lm = f.landmarks21!;
      for (const idx of [8, 12, 16, 20]) {
        if (idx !== 4 + pinchedFinger * 4) lm[idx] = [1.4, 0.8, 0];
      }
      return f;
    };

    // Complete index (1)
    events.push(...tracker.push(spreadFrame(1, 0.2)));
    events.push(...tracker.push(spreadFrame(1, 0.2)));
    expect(events.some((e) => e.type === "fingerDone")).toBe(true);
    // Still on index (1) while waiting 3s for transition voice prompt!
    expect(tracker.targetFinger).toBe(1);

    // Keep index pinched for 2.5s -> must NOT switch yet and must NOT emit wrongFinger
    for (let i = 0; i < 25; i += 1) {
      events.push(...tracker.push(spreadFrame(1, 0.2)));
    }
    expect(tracker.targetFinger).toBe(1);
    expect(events.some((e) => e.type === "wrongFinger")).toBe(false);

    // Cross 3.0s transition -> switches to middle (2), still muted for 1.0s grace
    for (let i = 0; i < 8; i += 1) {
      events.push(...tracker.push(spreadFrame(1, 0.2)));
    }
    expect(tracker.targetFinger).toBe(2);
    expect(events.some((e) => e.type === "wrongFinger")).toBe(false);

    // After 1.0s grace expires, keeping index pinched now triggers wrongFinger
    for (let i = 0; i < 15; i += 1) {
      events.push(...tracker.push(spreadFrame(1, 0.2)));
    }
    expect(events).toContainEqual({
      type: "wrongFinger",
      actual: 1,
      expected: 2,
    });
  });
});

it("uses the prescribed contact hold and freezes the budget during gaps and pauses", () => {
  const trial = (holdMs:number) => {
    const t=new PinchTracker({...DEFAULT_PINCH_CONFIG,holdMs,maxDurationMs:800});
    for(let i=0;i<5;i++) t.push(makeFrame(1,.25,100*i));
    expect(t.activeMs).toBe(400);
    t.interrupt();
    t.push(makeFrame(1,.9,5000));
    expect(t.activeMs).toBe(400);
    t.push(makeFrame(1,.25,10000));
    expect(t.activeMs).toBe(400);
    t.push(makeFrame(1,.25,10400));
    expect(t.timedOut).toBe(true);
    expect(t.push(makeFrame(1,.25,10500))).toEqual([]);
    return t.totalReps;
  };
  expect(trial(300)).toBe(1);
  expect(trial(600)).toBe(0);
});
