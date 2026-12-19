import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { G72_SCENARIOS } from "../../src/dev/experience/g72Fixtures";
import { PlanReview, TodayPlan } from "../../src/features/experience";
import {
  buildTodayPlanState,
  computePlanDiffRows,
} from "../../src/training/planTasks";
import type { RehabPrescription } from "../../src/types/protocol";

function makePrescription(
  overrides: Partial<RehabPrescription> = {}
): RehabPrescription {
  return {
    prescriptionId: "rx-test-1",
    handedness: "right",
    targetMode: "twin_extension",
    targetFlexionDeg: 48,
    holdMs: 1000,
    difficulty: 1,
    durationSec: 300,
    focusFingers: [1],
    rationale: "test",
    encouragement: "慢慢来",
    safetyNotice: "stop on pain",
    knowledgeCitations: [],
    planSummary: {
      title: "轻柔方案",
      intensityLabel: "轻柔",
      durationMin: 5,
      cycles: 2,
      gamesIncluded: ["game_orchard"],
    },
    generatedBy: "offline_rules",
    userConfirmed: true,
    ...overrides,
  };
}

describe("G72 TodayPlan, PlanReview & dynamic planTasks (T06-T09)", () => {
  it("reports honest uncalibrated state with zero fake degrees or minutes", () => {
    const state = buildTodayPlanState({
      hand: "right",
      baseline: null,
      adoptedPrescription: null,
      handRecords: [],
      todayRecords: [],
      preferredMinutes: null,
    });
    expect(state.isUncalibrated).toBe(true);
    expect(state.targetDeg).toBeNull();
    expect(state.tasks).toHaveLength(0);
    expect(state.remainingEstMinutes).toBeNull();
  });

  it("derives dynamic task counts & minutes from adopted plan / preference", () => {
    const shortPlan = makePrescription({
      targetFlexionDeg: 48,
      holdMs: 1000,
      planSummary: {
        title: "5分钟轻柔",
        intensityLabel: "轻柔",
        durationMin: 5,
        cycles: 2,
        gamesIncluded: [],
      },
    });
    const shortState = buildTodayPlanState({
      hand: "right",
      baseline: null,
      adoptedPrescription: shortPlan,
      handRecords: [],
      todayRecords: [],
      preferredMinutes: 5,
    });
    expect(shortState.targetDeg).toBe(48);
    expect(shortState.tasks.length).toBe(2);
    expect(
      shortState.tasks.reduce((sum, t) => sum + t.estMinutes, 0)
    ).toBe(5);
    expect(shortState.tasks[0].targetReps).toBe(6);

    const longPlan = makePrescription({
      targetFlexionDeg: 68,
      holdMs: 1500,
      planSummary: {
        title: "15分钟进阶",
        intensityLabel: "进阶",
        durationMin: 15,
        cycles: 3,
        gamesIncluded: ["game_orchard"],
      },
    });
    const longState = buildTodayPlanState({
      hand: "right",
      baseline: null,
      adoptedPrescription: longPlan,
      handRecords: [],
      todayRecords: [],
      preferredMinutes: 15,
    });
    expect(longState.targetDeg).toBe(68);
    expect(longState.tasks.length).toBe(3);
    expect(
      longState.tasks.reduce((sum, t) => sum + t.estMinutes, 0)
    ).toBe(15);
    expect(longState.tasks[0].targetReps).toBe(9);
  });

  it("computes candidate vs active diff rows accurately", () => {
    const current = makePrescription({ targetFlexionDeg: 50, holdMs: 1500 });
    const candidate = makePrescription({
      targetFlexionDeg: 48,
      holdMs: 1000,
      planSummary: {
        title: "更轻柔",
        intensityLabel: "轻柔",
        durationMin: 4,
        cycles: 2,
        gamesIncluded: [],
      },
    });
    const rows = computePlanDiffRows(current, candidate);
    expect(rows.find((r) => r.key === "deg")?.changed).toBe(true);
    expect(rows.find((r) => r.key === "hold")?.changed).toBe(true);
    expect(rows.find((r) => r.key === "focus")?.changed).toBe(false);
  });

  it("renders uncalibrated TodayPlan without fake progress or fixed 3 levels", () => {
    const scenario = G72_SCENARIOS.find((s) => s.key === "uncalibrated")!;
    const html = renderToStaticMarkup(
      createElement(TodayPlan, { data: scenario.plan, onIntent: vi.fn() })
    );
    expect(html).toContain("开始校准");
    expect(html).toContain("先看示范");
    expect(html).not.toContain("60°");
    expect(html).not.toContain("12 分钟");
    expect(html).not.toContain("第 1 关");
  });

  it("blocks start and adopt when plan is revoked or in conflict", () => {
    const revoked = G72_SCENARIOS.find((s) => s.key === "revoked")!;
    const planHtml = renderToStaticMarkup(
      createElement(TodayPlan, { data: revoked.plan, onIntent: vi.fn() })
    );
    expect(planHtml).toContain("已撤回不可开始");
    expect(planHtml).toContain("disabled");

    const reviewHtml = renderToStaticMarkup(
      createElement(PlanReview, {
        data: revoked.review!,
        onIntent: vi.fn(),
        onRequestLighter: vi.fn(),
      })
    );
    expect(reviewHtml).toContain("已撤回");
    expect(reviewHtml).toContain("仅作历史只读查看");
  });

  it("shows side-by-side diff and pending_sync status honestly", () => {
    const diff = G72_SCENARIOS.find((s) => s.key === "candidateDiff")!;
    const html = renderToStaticMarkup(
      createElement(PlanReview, {
        data: diff.review!,
        onIntent: vi.fn(),
        onRequestLighter: vi.fn(),
      })
    );
    expect(html).toContain("≥ 50°");
    expect(html).toContain("≥ 48°");
    expect(html).toContain("减少一点");
    expect(html).toContain("暂不采纳");

    const sync = G72_SCENARIOS.find((s) => s.key === "pendingSync")!;
    const syncHtml = renderToStaticMarkup(
      createElement(PlanReview, { data: sync.review!, onIntent: vi.fn() })
    );
    expect(syncHtml).toContain("待同步");
    expect(syncHtml).toContain("幂等同步");
  });
});
