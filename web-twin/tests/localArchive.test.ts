import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { evaluateFiveDim } from "../src/evaluator/fiveDimEvaluator";
import {
  idealExtensionTrajectory,
  weakFingerTrajectory,
} from "../src/evaluator/syntheticTrajectories";
import { generateOfflinePrescription } from "../src/offlineAgent/ruleAssistant";
import {
  clearLocalArchive,
  computeArchiveSummary,
  deleteSessionRecord,
  loadAdoptedPrescription,
  loadReplayFrames,
  loadSessionRecords,
  saveAdoptedPrescription,
  saveCompletedSession,
} from "../src/storage/localArchive";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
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

describe("localArchive & offline prescription", () => {
  const originalWindow = globalThis.window;

  beforeEach(async () => {
    const storage = createMemoryStorage();
    Object.defineProperty(globalThis, "window", {
      value: { localStorage: storage },
      configurable: true,
      writable: true,
    });
    await clearLocalArchive();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
  });

  it("persists completed sessions as local_only with replay frames and computes 4-week trend", async () => {
    const now = 1_760_000_000_000;
    const dayMs = 24 * 60 * 60 * 1000;

    const firstFrames = weakFingerTrajectory(2, 8);
    const firstReport = evaluateFiveDim({
      sessionId: "sess_day1",
      mode: "twin_extension",
      frames: firstFrames,
      taskMetrics: { completedReps: 6, targetReps: 10 },
    });

    const latestFrames = idealExtensionTrajectory(10);
    const latestReport = evaluateFiveDim({
      sessionId: "sess_today",
      mode: "game_orchard",
      frames: latestFrames,
      taskMetrics: { completedReps: 12, targetReps: 12 },
    });

    await saveCompletedSession({
      assessment: firstReport,
      handedness: "left",
      completedReps: 6,
      targetReps: 10,
      frames: firstFrames,
      createdAt: now - 5 * dayMs,
    });
    await saveCompletedSession({
      assessment: latestReport,
      handedness: "right",
      completedReps: 12,
      targetReps: 12,
      frames: latestFrames,
      createdAt: now,
    });

    const records = loadSessionRecords();
    expect(records).toHaveLength(2);
    expect(records[0].sessionId).toBe("sess_today");
    expect(records[0].handedness).toBe("right");
    expect(records[1].handedness).toBe("left");
    expect(records[0].assessment.syncStatus).toBe("local_only");
    expect(records[0].hasReplay).toBe(true);

    const loadedFrames = await loadReplayFrames("sess_today");
    expect(loadedFrames.length).toBe(latestFrames.length);

    const summary = computeArchiveSummary(records, "4w", now);
    expect(summary.totalSessions).toBe(2);
    expect(summary.trendPoints).toHaveLength(2);
    expect(summary.trendPoints[0].dateLabel).toMatch(/^\d{2}\/\d{2}$/);
    expect(summary.trendPoints[0].timeLabel).toMatch(/^\d{2}:\d{2}$/);
    expect(summary.improvementPct).not.toBeNull();
    expect(summary.improvementPct!).toBeGreaterThan(0);

    const afterDelete = await deleteSessionRecord("sess_today");
    expect(afterDelete).toHaveLength(1);
    expect(afterDelete[0].sessionId).toBe("sess_day1");
    expect(await loadReplayFrames("sess_today")).toEqual([]);
  });

  it("persists adopted offline prescription and respects high-fatigue safety downgrade", () => {
    const fatigued = evaluateFiveDim({
      sessionId: "sess_tired",
      mode: "twin_extension",
      frames: weakFingerTrajectory(3, 8),
      taskMetrics: { completedReps: 8, targetReps: 10 },
      userFeedback: { fatigue: 5, mood: "tired" },
    });

    const rx = generateOfflinePrescription({ latestAssessment: fatigued, now: 1234 });
    expect(rx.generatedBy).toBe("offline_rules");
    expect(rx.difficulty).toBe(1);
    expect(rx.targetFlexionDeg).toBeLessThanOrEqual(50);
    expect(rx.focusFingers).toEqual([3]);

    const saved = saveAdoptedPrescription(rx);
    expect(saved.userConfirmed).toBe(true);
    const reloaded = loadAdoptedPrescription();
    expect(reloaded?.prescriptionId).toBe(rx.prescriptionId);
    expect(reloaded?.userConfirmed).toBe(true);
  });
});
