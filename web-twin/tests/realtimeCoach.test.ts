import { describe, expect, it } from "vitest";

import { RealtimeCoachEngine } from "../src/training/realtimeCoach";
import type { FingerStatusTuple } from "../src/training/useTwinTraining";

function makeSnapshot(
  fingerStatus: FingerStatusTuple = [
    "green",
    "green",
    "green",
    "green",
    "red",
  ]
) {
  return { fingerStatus };
}

describe("RealtimeCoachEngine", () => {
  it("fires intro guidance once per mode", () => {
    const coach = new RealtimeCoachEngine();
    const first = coach.onEnter(true, "extension", 1000);
    expect(first?.clipId).toBe("intro_assess");
    expect(coach.onEnter(true, "extension", 2000)).toBeNull();
    const switchToPinch = coach.onEnter(false, "pinch", 3000);
    expect(switchToPinch?.clipId).toBe("intro_pinch");
  });

  it("picks the weakest finger for personalized set completion encouragement", () => {
    const coach = new RealtimeCoachEngine();
    const pinkyCue = coach.onFeedback(
      { id: 1, kind: "set", count: 1, finger: null },
      makeSnapshot(["green", "green", "green", "green", "red"]),
      null,
      false,
      20_000
    );
    expect(pinkyCue?.clipId).toBe("set_boost_4");
    expect(pinkyCue?.text).toContain("小指");

    const allGoodCue = coach.onFeedback(
      { id: 2, kind: "set", count: 2, finger: null },
      makeSnapshot(["green", "green", "green", "green", "green"]),
      null,
      false,
      40_000
    );
    expect(allGoodCue?.clipId).toBe("set_great_all");

    const wrongPinch = coach.onFeedback(
      { id: 3, kind: "wrongPinchFinger", count: 0, finger: 2 },
      makeSnapshot(),
      null,
      false,
      50_000
    );
    expect(wrongPinch?.clipId).toBe("pinch_wrong_2");
    expect(wrongPinch?.text).toContain("中指");

    const nextFinger = coach.onFeedback(
      { id: 4, kind: "fingerDone", count: 3, finger: 1 },
      makeSnapshot(),
      null,
      false,
      55_000
    );
    expect(nextFinger?.clipId).toBe("pinch_next_2");
  });

  it("fires mid-motion almost-there encouragement and wrist sway correction after dwell", () => {
    const coach = new RealtimeCoachEngine();
    // Stay in halfway flexing zone for >= 2000ms (even across busy ticks)
    expect(
      coach.onTick({
        nowMs: 20_000,
        tracked: true,
        wrongHand: false,
        assessment: false,
        mode: "extension",
        targetAngle: 46,
        wristSway: 0.01,
        emergencyPaused: false,
        busy: false,
      })
    ).toBeNull();
    // Busy tick must NOT wipe the accumulated dwell timer
    expect(
      coach.onTick({
        nowMs: 21_500,
        tracked: true,
        wrongHand: false,
        assessment: false,
        mode: "extension",
        targetAngle: 47,
        wristSway: 0.01,
        emergencyPaused: false,
        busy: true,
      })
    ).toBeNull();
    const almost = coach.onTick({
      nowMs: 22_100,
      tracked: true,
      wrongHand: false,
      assessment: false,
      mode: "extension",
      targetAngle: 48,
      wristSway: 0.01,
      emergencyPaused: false,
      busy: false,
    });
    expect(almost?.clipId).toBe("encourage_almost");

    // Respects busy deferral on wrist sway
    expect(
      coach.onTick({
        nowMs: 40_000,
        tracked: true,
        wrongHand: false,
        assessment: false,
        mode: "extension",
        targetAngle: 20,
        wristSway: 0.12,
        emergencyPaused: false,
        busy: true,
      })
    ).toBeNull();
  });

  it("rotates variants across repeated extension reps and wrong-hand alerts", () => {
    const coach = new RealtimeCoachEngine();
    const repIds = [1, 2, 3, 4].map(
      (i) =>
        coach.onFeedback({ id: i, kind: "rep", count: i, finger: null }, makeSnapshot(), null, false, i * 3000, {
          mode: "extension",
          isSetEnd: false,
        })?.clipId
    );
    expect(new Set(repIds).size).toBe(4);

    // Wrong hand dwells 1s and rotates between two variants
    expect(
      coach.onTick({
        nowMs: 20_000,
        tracked: true,
        wrongHand: true,
        assessment: false,
        mode: "extension",
        targetAngle: 20,
        wristSway: 0,
        emergencyPaused: false,
        busy: false,
      })
    ).toBeNull();
    const w1 = coach.onTick({
      nowMs: 21_100,
      tracked: true,
      wrongHand: true,
      assessment: false,
      mode: "extension",
      targetAngle: 20,
      wristSway: 0,
      emergencyPaused: false,
      busy: false,
    });
    expect(w1?.clipId).toBe("warn_wrong_hand");

    expect(
      coach.onTick({
        nowMs: 32_000,
        tracked: true,
        wrongHand: true,
        assessment: false,
        mode: "extension",
        targetAngle: 20,
        wristSway: 0,
        emergencyPaused: false,
        busy: false,
      })
    ).toBeNull();
    const w2 = coach.onTick({
      nowMs: 33_100,
      tracked: true,
      wrongHand: true,
      assessment: false,
      mode: "extension",
      targetAngle: 20,
      wristSway: 0,
      emergencyPaused: false,
      busy: false,
    });
    expect(w2?.clipId).toBe("warn_wrong_hand_2");
  });

  it("guides full extension cycle (ready -> almost -> flexed -> almost_open -> rep -> set_go)", () => {
    const coach = new RealtimeCoachEngine();
    expect(coach.onEnter(false, "extension", 1000)?.clipId).toBe("intro_extension");
    expect(
      coach.onFeedback({ id: 1, kind: "ready", count: 0, finger: null }, makeSnapshot(), null, false, 2000, { mode: "extension" })?.clipId
    ).toBe("ext_ready_flex");
    const flex1 = coach.onFeedback({ id: 2, kind: "flexed", count: 0, finger: null }, makeSnapshot(), null, false, 3000, { mode: "extension" });
    expect(flex1?.clipId).toBe("ext_flexed_1");
    expect(flex1?.priority).toBe("phase");

    // Opening halfway nudge
    expect(
      coach.onTick({
        nowMs: 4000,
        tracked: true,
        wrongHand: false,
        assessment: false,
        mode: "extension",
        phase: "extending",
        targetAngle: 38,
        flexDeg: 55,
        openDeg: 28,
        wristSway: 0,
        emergencyPaused: false,
        busy: false,
      })
    ).toBeNull();
    expect(
      coach.onTick({
        nowMs: 6000,
        tracked: true,
        wrongHand: false,
        assessment: false,
        mode: "extension",
        phase: "extending",
        targetAngle: 36,
        flexDeg: 55,
        openDeg: 28,
        wristSway: 0,
        emergencyPaused: false,
        busy: false,
      })?.clipId
    ).toBe("ext_almost_open");

    expect(
      coach.onFeedback({ id: 3, kind: "rep", count: 1, finger: null }, makeSnapshot(), null, false, 7000, { mode: "extension", isSetEnd: false })?.clipId
    ).toBe("ext_rep_1");
    expect(
      coach.onFeedback(
        { id: 4, kind: "set", count: 1, finger: null },
        makeSnapshot(["green", "green", "green", "green", "green"]),
        null,
        false,
        8000,
        { mode: "extension", hasRest: true }
      )?.clipId
    ).toBe("ext_set_rest");
    expect(
      coach.onFeedback(
        { id: 5, kind: "set", count: 2, finger: null },
        makeSnapshot(["green", "green", "green", "green", "green"]),
        null,
        false,
        25000,
        { mode: "extension", hasRest: false }
      )?.clipId
    ).toBe("ext_set_go");
  });

  it("guides thumb pinch and single-finger modes with almost/frame/relax cues", () => {
    const pinchCoach = new RealtimeCoachEngine();
    expect(pinchCoach.onEnter(false, "pinch", 1000)?.clipId).toBe("intro_pinch");
    expect(
      pinchCoach.onFeedback({ id: 1, kind: "pinch", count: 1, finger: 1 }, makeSnapshot(), null, false, 2000, { mode: "pinch", pinchRepsPerFinger: 3 })?.clipId
    ).toBe("pinch_ok_1");
    expect(
      pinchCoach.onFeedback({ id: 2, kind: "relaxHint", count: 0, finger: null }, makeSnapshot(), null, false, 15000, { mode: "pinch" })?.clipId
    ).toBe("pinch_relax");
    expect(
      pinchCoach.onTick({
        nowMs: 18000,
        tracked: true,
        wrongHand: false,
        assessment: false,
        mode: "pinch",
        targetAngle: 30,
        pinchRatio: 0.55,
        pinchMaxRatio: 0.42,
        wristSway: 0,
        emergencyPaused: false,
        busy: false,
      })
    ).toBeNull();
    expect(
      pinchCoach.onTick({
        nowMs: 20_100,
        tracked: true,
        wrongHand: false,
        assessment: false,
        mode: "pinch",
        targetAngle: 30,
        pinchRatio: 0.55,
        pinchMaxRatio: 0.42,
        wristSway: 0,
        emergencyPaused: false,
        busy: false,
      })?.clipId
    ).toBe("pinch_almost");
    expect(
      pinchCoach.onFeedback({ id: 3, kind: "roundDone", count: 1, finger: null }, makeSnapshot(), null, false, 25000, { mode: "pinch" })?.clipId
    ).toBe("pinch_round_done");

    const sfCoach = new RealtimeCoachEngine();
    expect(sfCoach.onEnter(false, "single_finger", 1000, 3)?.clipId).toBe("sf_intro_3");
    expect(
      sfCoach.onFeedback({ id: 1, kind: "ready", count: 0, finger: 3 }, makeSnapshot(), null, false, 2000, { mode: "single_finger" })?.clipId
    ).toBe("sf_ready_3");
    expect(
      sfCoach.onFeedback({ id: 2, kind: "flexed", count: 0, finger: 3 }, makeSnapshot(), null, false, 3000, { mode: "single_finger" })?.clipId
    ).toBe("sf_flexed");
    expect(
      sfCoach.onTick({
        nowMs: 15000,
        tracked: false,
        wrongHand: false,
        assessment: false,
        mode: "single_finger",
        targetAngle: null,
        singleFingerReject: "occluded",
        wristSway: 0,
        emergencyPaused: false,
        busy: false,
      })
    ).toBeNull();
    expect(
      sfCoach.onTick({
        nowMs: 16300,
        tracked: false,
        wrongHand: false,
        assessment: false,
        mode: "single_finger",
        targetAngle: null,
        singleFingerReject: "occluded",
        wristSway: 0,
        emergencyPaused: false,
        busy: false,
      })?.clipId
    ).toBe("sf_frame");
  });

  it("tolerates threshold jitter across flexDeg and brief dips during 2s halfway encouragement", () => {
    const coach = new RealtimeCoachEngine();
    // Start flexing in zone (flexDeg=60, openDeg=30)
    expect(
      coach.onTick({
        nowMs: 10_000,
        tracked: true,
        wrongHand: false,
        assessment: false,
        mode: "extension",
        phase: "flexing",
        isArmed: true,
        targetAngle: 56,
        flexDeg: 60,
        openDeg: 30,
        wristSway: 0,
        emergencyPaused: false,
        busy: false,
      })
    ).toBeNull();
    // Jitter briefly above flexDeg=60 without holding long enough
    expect(
      coach.onTick({
        nowMs: 10_800,
        tracked: true,
        wrongHand: false,
        assessment: false,
        mode: "extension",
        phase: "flexing",
        isArmed: true,
        targetAngle: 62,
        flexDeg: 60,
        openDeg: 30,
        wristSway: 0,
        emergencyPaused: false,
        busy: false,
      })
    ).toBeNull();
    // Brief dip below threshold (<500ms grace)
    expect(
      coach.onTick({
        nowMs: 11_400,
        tracked: true,
        wrongHand: false,
        assessment: false,
        mode: "extension",
        phase: "flexing",
        isArmed: true,
        targetAngle: 29,
        flexDeg: 60,
        openDeg: 30,
        wristSway: 0,
        emergencyPaused: false,
        busy: false,
      })
    ).toBeNull();
    // Back in zone at 2.1s total elapsed -> encouragement MUST fire
    expect(
      coach.onTick({
        nowMs: 12_100,
        tracked: true,
        wrongHand: false,
        assessment: false,
        mode: "extension",
        phase: "flexing",
        isArmed: true,
        targetAngle: 57,
        flexDeg: 60,
        openDeg: 30,
        wristSway: 0,
        emergencyPaused: false,
        busy: false,
      })?.clipId
    ).toBe("encourage_almost");
  });
});
