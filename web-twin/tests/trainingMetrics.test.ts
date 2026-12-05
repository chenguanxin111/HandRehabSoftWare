import { describe, expect, it } from "vitest";

import type { Angles15 } from "../src/types/protocol";
import {
  FINGER_NAMES_ZH,
  FINGER_ANGLE_LIMITS,
} from "../src/twin/handKinematics";
import { buildBaseline, emptyBaseline } from "../src/training/baselineStore";
import {
  fingerMeanAngle,
  fingerStatusFromRom,
  handFlexion,
  nonTargetFlexion,
  statusFromRatio,
  summarizeFingerStatus,
  thumbTipDistanceRatio,
} from "../src/training/fingerMetrics";
import {
  SmoothnessEstimator,
  SynergyEstimator,
  pinchSynergy,
  wholeHandSynergy,
} from "../src/training/motionQuality";
import { RollingSeries } from "../src/training/rollingStats";

const FRAME_MS = 1000 / 30;

function uniform(flex: number): Angles15 {
  const finger = [flex, flex, flex] as [number, number, number];
  return [finger, finger, finger, finger, finger];
}

/** 仅第 [finger] 指（从 0 计）屈曲，其余伸直。 */
function singleFinger(finger: number, flex: number): Angles15 {
  const angles = uniform(0);
  angles[finger] = [flex, flex, flex];
  return angles;
}

describe("fingerMetrics", () => {
  it("computes per-finger mean and whole-hand flexion", () => {
    const angles = uniform(60);
    expect(fingerMeanAngle(angles, 2)).toBe(60);
    expect(handFlexion(angles)).toBe(60);
    expect(nonTargetFlexion(angles, 3)).toBe(60);
    // 整手屈曲度只统计四指，拇指不影响
    angles[0] = [70, 80, 90];
    expect(handFlexion(angles)).toBe(60);
  });

  it("maps range of motion to status colours", () => {
    expect(fingerStatusFromRom(70, 2)).toBe("green");
    expect(fingerStatusFromRom(45, 2)).toBe("yellow");
    expect(fingerStatusFromRom(20, 2)).toBe("red");
    expect(statusFromRatio(0.69)).toBe("yellow");
    expect(statusFromRatio(0.44)).toBe("red");
  });

  it("summarizes the weakest finger in a single short label", () => {
    expect(summarizeFingerStatus(["green", "green", "green", "green", "green"])).toEqual(
      { tone: "ok", label: "五指状态正常" }
    );
    expect(summarizeFingerStatus(["green", "green", "red", "green", "green"])).toEqual(
      { tone: "limited", label: `${FINGER_NAMES_ZH[2]} · 偏弱` }
    );
    expect(summarizeFingerStatus(["yellow", "green", "green", "green", "green"])).toEqual(
      { tone: "weak", label: `${FINGER_NAMES_ZH[0]} · 偏弱` }
    );
  });

  it("keeps thumb-to-finger distance independent of hand scale", () => {
    const palm = 0.08;
    const landmarks = Array.from({ length: 21 }, () => [0.1, 0.1, 0] as [number, number, number]);
    landmarks[5] = [0.06, 0.1, 0];
    landmarks[17] = [0.06 + palm, 0.1, 0];
    landmarks[4] = [0.1, 0.05, 0];
    for (const finger of [1, 2, 3, 4] as const) {
      landmarks[4 + finger * 4] = [0.1 + 0.02 * finger, 0.05, 0];
      expect(thumbTipDistanceRatio(landmarks, finger)).toBeCloseTo((0.02 * finger) / palm, 6);
    }
  });
});

describe("baseline", () => {
  it("is derived deterministically from finger range of motion", () => {
    const baseline = buildBaseline([50, 70, 30, 65, 60], 1000);
    expect(baseline.fingerStatus).toEqual(["green", "green", "red", "green", "green"]);
    expect(baseline.weakestFinger).toBe(2);
    const healthy = buildBaseline([60, 70, 70, 70, 60], 1000);
    expect(healthy.weakestFinger).toBe(-1);
    expect(emptyBaseline().weakestFinger).toBe(-1);
  });
});

describe("rollingStats", () => {
  it("evicts samples older than the window and resists outliers in span", () => {
    const series = new RollingSeries(1000);
    let ts = 0;
    // 先以 10 持续 2 秒（全部被窗口淘汰），再以 70 持续 0.5 秒，最后回到 10 持续 0.5 秒
    for (; ts < 2000; ts += FRAME_MS) series.push(10, ts);
    for (; ts < 2500; ts += FRAME_MS) series.push(70, ts);
    for (; ts < 3000; ts += FRAME_MS) series.push(10, ts);
    expect(series.length).toBeLessThan(40);
    const span = series.span();
    expect(span).not.toBeNull();
    expect(span!).toBeGreaterThan(50);
    series.push(500, ts); // 单帧极值不应显著拉大行程
    expect(series.span()!).toBeLessThan(75);
  });

  it("reports null until the window spans the required duration", () => {
    const series = new RollingSeries(10_000);
    series.push(5, 0);
    expect(series.span(3000)).toBeNull();
    series.push(45, 3000);
    // 两点线性插值分位：q95 = 43，q05 = 7
    expect(series.span(3000)).toBeCloseTo(36);
  });
});

describe("motionQuality", () => {
  it("gives high synergy when fingers move together and low when one lags", () => {
    expect(wholeHandSynergy(uniform(70))).toBeGreaterThan(0.95);
    const lagging = uniform(70);
    lagging[3] = [10, 10, 10];
    expect(wholeHandSynergy(lagging)).toBeLessThan(0.4);
  });

  it("pinch synergy rewards relaxed non-target fingers", () => {
    const focused = singleFinger(1, 60);
    const crowded = uniform(60);
    expect(pinchSynergy(focused, 1)).toBeGreaterThan(pinchSynergy(crowded, 1));
    expect(pinchSynergy(focused, 1)).toBeGreaterThan(0.8);
  });

  it("smooth estimator converges and resets", () => {
    const estimator = new SynergyEstimator();
    const first = estimator.push(1);
    const second = estimator.push(0);
    expect(first).toBe(1);
    expect(second).toBeGreaterThan(0.8);
    estimator.reset();
    expect(estimator.value).toBe(0);
  });

  it("scores smooth sinusoidal motion far higher than tremor", () => {
    const smooth = new SmoothnessEstimator();
    const tremor = new SmoothnessEstimator();
    let smoothScore: number | null = null;
    let tremorScore: number | null = null;
    for (let i = 0; i < 150; i += 1) {
      const t = i * FRAME_MS / 1000;
      smoothScore = smooth.push(40 + 35 * Math.sin(2 * Math.PI * 0.5 * t), i * FRAME_MS);
      tremorScore = tremor.push(
        40 + 35 * Math.sin(2 * Math.PI * 0.5 * t) + 3 * Math.sin(2 * Math.PI * 9 * t),
        i * FRAME_MS
      );
    }
    expect(smoothScore).not.toBeNull();
    expect(smoothScore!).toBeGreaterThan(70);
    expect(tremorScore!).toBeLessThan(smoothScore! - 30);
  });

  it("keeps mock pattern angles within anatomical limits", () => {
    for (const finger of [0, 1, 2, 3, 4]) {
      const max = FINGER_ANGLE_LIMITS[finger];
      const full = [max[0].max, max[1].max, max[2].max] as [number, number, number];
      const angles = uniform(0);
      angles[finger] = full;
      expect(fingerMeanAngle(angles, finger)).toBeCloseTo(
        (full[0] + full[1] + full[2]) / 3,
        6
      );
    }
  });
});
