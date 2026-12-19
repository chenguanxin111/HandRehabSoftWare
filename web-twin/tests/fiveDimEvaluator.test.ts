import { describe, expect, it } from "vitest";

import {
  buildShortRecommendations,
  evaluateFiveDim,
} from "../src/evaluator/fiveDimEvaluator";
import {
  idealExtensionTrajectory,
  pinchTrajectory,
  tremorAndCompensationTrajectory,
  weakFingerTrajectory,
} from "../src/evaluator/syntheticTrajectories";

describe("evaluateFiveDim", () => {
  it("scores an ideal smooth extension trajectory >= 85 across all five dimensions", () => {
    const frames = idealExtensionTrajectory(10);
    const report = evaluateFiveDim({
      sessionId: "sess_ideal",
      mode: "twin_extension",
      frames,
      taskMetrics: { completedReps: 10, targetReps: 10, heldRatio: 1 },
    });

    expect(report.overall).toBeGreaterThanOrEqual(85);
    expect(report.dimensions.rom).toBeGreaterThanOrEqual(85);
    expect(report.dimensions.smoothness).toBeGreaterThanOrEqual(85);
    expect(report.dimensions.synergy).toBeGreaterThanOrEqual(85);
    expect(report.dimensions.compensation).toBeGreaterThanOrEqual(85);
    expect(report.dimensions.completion).toBeGreaterThanOrEqual(85);
    expect(report.weakestFinger).toBe(-1);
    expect(report.fingerStatus).toEqual(["green", "green", "green", "green", "green"]);
    expect(report.syncStatus).toBe("local_only");
    expect(report.dataHonesty.missingChannels).toEqual(["tension5", "imu"]);
    expect(report.clinicalRef?.fmaUeMax).toBe(66);
    expect(report.evidence).toHaveLength(5);
  });

  it("identifies a restricted finger accurately and marks it red or yellow", () => {
    const frames = weakFingerTrajectory(2, 10); // 中指受限
    const report = evaluateFiveDim({
      sessionId: "sess_weak_mid",
      mode: "twin_extension",
      frames,
      taskMetrics: { completedReps: 8, targetReps: 10 },
    });

    expect(report.weakestFinger).toBe(2);
    expect(["red", "yellow"]).toContain(report.fingerStatus?.[2]);
    expect(report.fingerStatus?.[1]).toBe("green");
    expect(report.fingerStatus?.[3]).toBe("green");
    const recs = buildShortRecommendations(report);
    expect(recs).toHaveLength(3);
    expect(recs.some((tip) => tip.includes("中指"))).toBe(true);
  });

  it("penalizes smoothness and compensation clearly on high-frequency tremor and wrist drift", () => {
    const ideal = evaluateFiveDim({
      sessionId: "sess_ideal_cmp",
      mode: "game_orchard",
      frames: idealExtensionTrajectory(10),
      taskMetrics: { completedReps: 12, targetReps: 12 },
    });
    const shaky = evaluateFiveDim({
      sessionId: "sess_tremor",
      mode: "game_orchard",
      frames: tremorAndCompensationTrajectory(10),
      taskMetrics: { completedReps: 12, targetReps: 12 },
    });

    expect(shaky.dimensions.smoothness).toBeLessThan(ideal.dimensions.smoothness - 20);
    expect(shaky.dimensions.compensation).toBeLessThan(ideal.dimensions.compensation - 20);
    expect(shaky.dimensions.smoothness).toBeLessThan(70);
    expect(shaky.dimensions.compensation).toBeLessThan(70);
  });

  it("penalizes pinch synergy when non-target fingers co-flex (enslaving)", () => {
    const cleanPinch = evaluateFiveDim({
      sessionId: "sess_pinch_clean",
      mode: "twin_pinch",
      frames: pinchTrajectory(1, 5, 10),
      taskMetrics: { completedReps: 12, targetReps: 12, pinchFocusFinger: 1 },
    });
    const coflexPinch = evaluateFiveDim({
      sessionId: "sess_pinch_coflex",
      mode: "twin_pinch",
      frames: pinchTrajectory(1, 55, 10),
      taskMetrics: { completedReps: 12, targetReps: 12, pinchFocusFinger: 1 },
    });

    expect(cleanPinch.dimensions.synergy).toBeGreaterThanOrEqual(80);
    expect(coflexPinch.dimensions.synergy).toBeLessThan(
      cleanPinch.dimensions.synergy - 25
    );
  });
});
