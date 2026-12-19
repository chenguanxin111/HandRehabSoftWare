import { beforeEach, describe, expect, it } from "vitest";

import {
  deriveSingleFingerThresholds,
  loadAllFingerCalibrations,
  loadFingerCalibration,
  saveFingerCalibration,
} from "../src/training/baselineStore";
import {
  loadPendingPrescriptionConfirms,
  queuePendingPrescriptionConfirm,
} from "../src/storage/cloudSync";
import type { RehabPrescription } from "../src/types/protocol";

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("M7 / M8 per-finger calibration & offline confirm queue", () => {
  beforeEach(() => {
    const store = makeMemoryStorage();
    Object.defineProperty(globalThis, "window", {
      value: { localStorage: store },
      configurable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: store,
      configurable: true,
    });
  });

  it("persists per-hand, per-finger vision calibration and rejects insufficient span / mock source", () => {
    // Reject mock_glove cast
    expect(
      saveFingerCalibration({
        hand: "right",
        finger: 1,
        minOpenDeg: 10,
        maxFlexDeg: 60,
        capturedAt: 1000,
        source: "mock_glove" as unknown as "vision_rear",
      })
    ).toBe(false);

    // Reject span < 15°
    expect(
      saveFingerCalibration({
        hand: "right",
        finger: 1,
        minOpenDeg: 20,
        maxFlexDeg: 30,
        capturedAt: 1000,
        source: "vision_rear",
      })
    ).toBe(false);

    expect(
      saveFingerCalibration({
        hand: "right",
        finger: 1,
        minOpenDeg: 12,
        maxFlexDeg: 62,
        capturedAt: 2000,
        source: "vision_rear",
      })
    ).toBe(true);

    const loaded = loadFingerCalibration("right", 1);
    expect(loaded?.maxFlexDeg).toBe(62);
    expect(loadFingerCalibration("left", 1)).toBeNull();
    expect(Object.keys(loadAllFingerCalibrations("right"))).toEqual(["1"]);

    const th = deriveSingleFingerThresholds(loaded);
    expect(th.openMaxDeg).toBe(25);
    expect(th.flexTargetDeg).toBe(51);
  });

  it("deduplicates queued offline prescription confirms by prescriptionId", () => {
    const rx: RehabPrescription = {
      prescriptionId: "rx_offline_1",
      handedness: "right",
      targetMode: "twin_extension",
      focusFingers: [1],
      targetFlexionDeg: 48,
      holdMs: 1000,
      difficulty: 1,
      durationSec: 300,
      planSummary: {
        title: "离线方案",
        cycles: 2,
        gamesIncluded: ["game_orchard"],
        durationMin: 5,
        intensityLabel: "轻柔",
      },
      rationale: "test",
      knowledgeCitations: [],
      encouragement: "加油",
      safetyNotice: "不痛优先",
      generatedBy: "offline_rules",
      userConfirmed: true,
    };

    queuePendingPrescriptionConfirm("right", rx, "evt_1");
    queuePendingPrescriptionConfirm("right", rx, "evt_2");
    const queued = loadPendingPrescriptionConfirms();
    expect(queued).toHaveLength(1);
    expect(queued[0].clientEventId).toBe("evt_2");
  });
});
