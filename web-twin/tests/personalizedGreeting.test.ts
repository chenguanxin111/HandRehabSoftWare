import { describe, expect, it } from "vitest";

import { buildPersonalizedIntroCue } from "../src/training/personalizedGreeting";
import type { HandBaseline } from "../src/training/baselineStore";
import type { LocalSessionRecord } from "../src/types/protocol";

function makeRecord(
  overrides: Partial<LocalSessionRecord> & { fingerRom: number[]; sourcesUsed?: string[] }
): LocalSessionRecord {
  const { fingerRom, sourcesUsed = ["vision_rear"], ...rest } = overrides;
  return {
    sessionId: "sess_1",
    mode: "twin_extension",
    modeLabel: "五指伸展",
    handedness: "right",
    createdAt: 1000,
    completedReps: 6,
    targetReps: 6,
    frameCount: 120,
    hasReplay: false,
    assessment: {
      sessionId: "sess_1",
      mode: "twin_extension",
      overall: 80,
      dimensions: {
        rom: 80,
        completion: 100,
        smoothness: 85,
        synergy: 80,
        compensation: 100,
      },
      fingerRom: fingerRom as [number, number, number, number, number],
      fingerStatus: ["green", "green", "green", "green", "green"],
      weakestFinger: -1,
      durationSec: 60,
      evidence: [],
      userFeedback: { fatigue: 1, mood: "unknown", note: "" },
      dataHonesty: {
        sourcesUsed: sourcesUsed as ("vision_rear" | "mock_glove")[],
        missingChannels: ["tension5", "imu"],
        note: "test",
      },
      syncStatus: "synced",
    },
    ...rest,
  };
}

describe("buildPersonalizedIntroCue", () => {
  it("highlights strong middle finger and weak thumb from most recent real record", () => {
    const res = buildPersonalizedIntroCue({
      hand: "right",
      mode: "extension",
      baseline: null,
      records: [
        makeRecord({
          sessionId: "old",
          createdAt: 100,
          fingerRom: [60, 70, 50, 60, 50],
        }),
        makeRecord({
          sessionId: "latest",
          createdAt: 200,
          // ref ROMs are [55, 75, 80, 75, 65] -> thumb weak, middle strong
          fingerRom: [22, 62, 78, 60, 52],
        }),
      ],
    });
    expect(res.isPersonalized).toBe(true);
    expect(res.bestFinger).toBe(2);
    expect(res.weakFinger).toBe(0);
    expect(res.text).toBe("上一次您的中指很不错，不过大拇指还要加强哦，我们今天多练一练大拇指！");
  });

  it("ignores mock_glove sessions and falls back to saved baseline", () => {
    const baseline: HandBaseline = {
      fingerRom: [20, 68, 72, 65, 58],
      fingerStatus: ["red", "green", "green", "green", "green"],
      weakestFinger: 0,
      capturedAt: 50,
    };
    const res = buildPersonalizedIntroCue({
      hand: "right",
      mode: "pinch",
      baseline,
      records: [
        makeRecord({
          sessionId: "mock_1",
          createdAt: 999,
          sourcesUsed: ["mock_glove"],
          fingerRom: [55, 75, 80, 75, 65],
        }),
      ],
    });
    expect(res.isPersonalized).toBe(true);
    expect(res.weakFinger).toBe(0);
    expect(res.text).toContain("大拇指还要加强");
    expect(res.fallbackClipId).toBe("intro_pinch");
  });

  it("returns balanced praise when all five fingers are strong and even", () => {
    const res = buildPersonalizedIntroCue({
      hand: "right",
      mode: "extension",
      baseline: null,
      records: [makeRecord({ fingerRom: [62, 72, 74, 72, 67] })],
    });
    expect(res.isPersonalized).toBe(true);
    expect(res.weakFinger).toBeNull();
    expect(res.text).toContain("五指状态都很不错");
  });

  it("falls back to default mode intro clip when user has no history or baseline", () => {
    const res = buildPersonalizedIntroCue({
      hand: "left",
      mode: "single_finger",
      singleFingerTarget: 3,
      baseline: null,
      records: [],
    });
    expect(res.isPersonalized).toBe(false);
    expect(res.fallbackClipId).toBe("sf_intro_3");
  });
});
