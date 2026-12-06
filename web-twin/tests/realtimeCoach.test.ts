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
    // Stay in 34..56 deg zone for >= 1100ms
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
    const almost = coach.onTick({
      nowMs: 21_200,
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

    // Respects cooldown while busy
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
});
