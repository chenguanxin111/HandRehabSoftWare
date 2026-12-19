import { describe, expect, it } from "vitest";

import {
  DEFAULT_SINGLE_FINGER_CONFIG,
  SingleFingerTracker,
  type SingleFingerEvent,
} from "../src/training/singleFingerTracker";
import type { FourFinger } from "../src/training/fingerMetrics";
import type { Angles15, HandStateFrame, Vec3 } from "../src/types/protocol";

function makeHandLandmarks(occludeFinger?: FourFinger): Vec3[] {
  const pts: Vec3[] = Array.from({ length: 21 }, (_, idx) => {
    const col = Math.floor((idx - 1) / 4);
    const row = (idx - 1) % 4;
    if (idx === 0) return [0.5, 0.85, 0];
    return [0.35 + col * 0.08, 0.65 - row * 0.1, 0];
  });
  if (occludeFinger) {
    // Push target finger tip outside viewport normalized bounds
    pts[occludeFinger * 4 + 4] = [0.5, 0.005, 0];
  }
  return pts;
}

function makeFrame(params: {
  ts: number;
  seq: number;
  finger: FourFinger;
  targetDeg: number;
  otherDeg?: number;
  hand?: "left" | "right";
  confidence?: number;
  landmarks21?: Vec3[] | null;
}): HandStateFrame {
  const other = params.otherDeg ?? 8;
  const angles: Angles15 = [
    [0, 0, 0],
    [other, other, other],
    [other, other, other],
    [other, other, other],
    [other, other, other],
  ];
  angles[params.finger] = [params.targetDeg, params.targetDeg, params.targetDeg];
  return {
    v: 1,
    type: "hand_frame",
    ts: params.ts,
    seq: params.seq,
    sessionId: "sf_test",
    source: "vision_rear",
    handedness: params.hand ?? "right",
    confidence: params.confidence ?? 0.92,
    angles15: angles,
    palmQuat: [0, 0, 0, 1],
    wristPos: [0, 0, 0],
    landmarks21: params.landmarks21 ?? makeHandLandmarks(),
    tension5: null,
    imu: null,
  };
}

describe("M8 / C81 SingleFingerTracker (T11)", () => {
  it("counts valid complete cycles for all 4 fingers on both left and right hands", () => {
    for (const hand of ["left", "right"] as const) {
      for (const finger of [1, 2, 3, 4] as const) {
        const tracker = new SingleFingerTracker({
          ...DEFAULT_SINGLE_FINGER_CONFIG,
          targetFinger: finger,
          expectedHand: hand,
          flexTargetDeg: 50,
          openMaxDeg: 25,
          holdMs: 200,
          repsPerSet: 2,
          targetSets: 1,
        });
        let ts = 0;
        let seq = 0;
        const events: SingleFingerEvent[] = [];
        const step = (deg: number, frames: number) => {
          for (let i = 0; i < frames; i += 1) {
            ts += 50;
            seq += 1;
            events.push(
              ...tracker.push(makeFrame({ ts, seq, finger, targetDeg: deg, hand }))
            );
          }
        };

        step(10, 6); // arm open
        step(30, 3);
        step(62, 6); // flex hold
        step(30, 3);
        step(10, 6); // rep 1
        step(30, 3);
        step(62, 6); // flex hold
        step(30, 3);
        step(10, 6); // rep 2 -> done

        expect(tracker.totalReps, `${hand}-${finger}`).toBe(2);
        expect(tracker.isDone, `${hand}-${finger}`).toBe(true);
        expect(events.filter((e) => e.type === "rep_valid")).toHaveLength(2);
        expect(tracker.fingerRomRange()?.maxFlexDeg).toBeCloseTo(62, 1);
      }
    }
  });

  it("breaks half-rep on long frame gap, occlusion, jitter spike, and wrong hand (never stitches)", () => {
    const tracker = new SingleFingerTracker({
      ...DEFAULT_SINGLE_FINGER_CONFIG,
      targetFinger: 1,
      expectedHand: "right",
      flexTargetDeg: 50,
      openMaxDeg: 25,
      holdMs: 200,
      repsPerSet: 2,
      targetSets: 1,
    });
    let ts = 0;
    let seq = 0;
    const step = (
      deg: number,
      frames: number,
      extra?: Partial<Parameters<typeof makeFrame>[0]>
    ) => {
      for (let i = 0; i < frames; i += 1) {
        ts += 50;
        seq += 1;
        tracker.push(makeFrame({ ts, seq, finger: 1, targetDeg: deg, ...extra }));
      }
    };

    // 1. Long frame gap breaks half-rep
    step(10, 6);
    step(35, 2);
    step(62, 6);
    ts += 900; // > 450ms drop
    step(10, 6);
    expect(tracker.totalReps).toBe(0);
    expect(tracker.uncountedReasons().some((r) => r.code === "frame_gap")).toBe(true);

    // 2. Occluded target finger breaks half-rep
    step(10, 6);
    step(35, 2);
    step(62, 6);
    step(62, 1, { landmarks21: makeHandLandmarks(1) });
    step(10, 6);
    expect(tracker.totalReps).toBe(0);
    expect(tracker.uncountedReasons().some((r) => r.code === "occluded")).toBe(true);

    // 3. Jitter spike (> 42° jump) breaks half-rep
    step(10, 6);
    step(62, 1); // instant 52° jump
    expect(tracker.uncountedReasons().some((r) => r.code === "jitter")).toBe(true);

    // 4. Wrong hand breaks half-rep
    step(10, 6);
    step(35, 2);
    step(62, 6);
    step(62, 1, { hand: "left" });
    step(10, 6);
    expect(tracker.totalReps).toBe(0);
    expect(tracker.uncountedReasons().some((r) => r.code === "wrong_hand")).toBe(true);
  });

  it("observes neighbor finger coupling without falsely blocking valid target-finger reps", () => {
    const tracker = new SingleFingerTracker({
      ...DEFAULT_SINGLE_FINGER_CONFIG,
      targetFinger: 2,
      expectedHand: "right",
      flexTargetDeg: 50,
      openMaxDeg: 25,
      holdMs: 200,
      repsPerSet: 1,
      targetSets: 1,
    });
    let ts = 0;
    let seq = 0;
    const step = (deg: number, otherDeg: number, frames: number) => {
      for (let i = 0; i < frames; i += 1) {
        ts += 50;
        seq += 1;
        tracker.push(
          makeFrame({ ts, seq, finger: 2, targetDeg: deg, otherDeg, hand: "right" })
        );
      }
    };

    step(10, 10, 6);
    step(35, 25, 2);
    step(62, 42, 6); // neighbors coupled (>= 35°)
    step(35, 20, 2);
    step(10, 10, 6);

    expect(tracker.totalReps).toBe(1);
    expect(tracker.neighborCoupledReps).toBe(1);
    expect(tracker.isDone).toBe(true);
  });
});
