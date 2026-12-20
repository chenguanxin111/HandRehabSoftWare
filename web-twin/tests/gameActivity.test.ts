import { describe, expect, it } from "vitest";
import { collectGames, gameStats } from "../src/storage/gameActivity";
import { buildTodayPlanState } from "../src/training/planTasks";
import { tutorialPose } from "../src/games/tableTennis/TennisTutorial";
import type { LocalSessionRecord } from "../src/types/protocol";
import type { TennisRound } from "../src/storage/tennisRounds";

const now = new Date(2026, 11, 20, 10).getTime();
const orchard = {
  sessionId: "a",
  handedness: "right",
  mode: "game_orchard",
  createdAt: now - 15000,
  completedReps: 5,
  targetReps: 8,
  assessment: { dataHonesty: { sourcesUsed: ["vision_rear"] }, durationSec: 8 },
} as LocalSessionRecord;
const tennis: TennisRound = {
  hand: "right",
  at: now,
  activeMs: 30000,
  difficulty: "normal",
  landing: "fixed",
  counts: { good: 3, out: 1, miss: 1, net: 0 },
};
describe("趣味游戏", () => {
  it("combines games once per round and scopes by hand, date and real sources", () => {
    const games = collectGames(
      [
        orchard,
        orchard,
        { ...orchard, mode: "twin_extension", sessionId: "b" },
        {
          ...orchard,
          sessionId: "mock",
          assessment: {
            ...orchard.assessment,
            dataHonesty: {
              ...orchard.assessment.dataHonesty,
              sourcesUsed: ["mock_glove"],
            },
          },
        },
      ],
      [
        tennis,
        tennis,
        { ...tennis, hand: "left" },
        { ...tennis, at: now - 9 * 86400000 },
      ],
    );
    const right = gameStats(games, "right", now);
    expect(right.rounds).toHaveLength(3);
    expect(right.days).toBe(2);
    expect(right.seconds).toBe(68);
    expect(right.today).toBe(2);
    expect(right.week.map((day) => day.count)).toEqual([0, 0, 0, 0, 0, 0, 2]);
    expect(gameStats(games, "all", now).today).toBe(3);
    expect(gameStats(games, "left", now).seconds).toBe(30);
  });
  it("counts a saved game once in the daily plan, without substituting for calibration", () => {
    const params = {
      hand: "right" as const,
      baseline: null,
      adoptedPrescription: null,
      handRecords: [],
      todayRecords: [],
      preferredMinutes: 15,
      playedToday: true,
    };
    expect(buildTodayPlanState(params).isUncalibrated).toBe(true);
    const plan = buildTodayPlanState({
      ...params,
      handRecords: [{ ...orchard, mode: "twin_pinch" }],
    });
    expect(plan.tasks.filter((t) => t.kind === "games")).toHaveLength(1);
    expect(plan.completedCount).toBe(1);
  });
  it("shows two distinct directions and opens only after the ball has landed", () => {
    const left = tutorialPose(3550, false),
      right = tutorialPose(3550, true);
    expect(left.sample.x).toBeLessThan(0);
    expect(right.sample.x).toBeGreaterThan(0);
    expect(left.sample.y).toBeGreaterThan(right.sample.y);
    expect(left.sample.closed).toBe(true);
    expect(tutorialPose(5000, false).sample.closed).toBe(false);
  });
});
