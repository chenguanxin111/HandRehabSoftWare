import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { G71_SCENARIOS } from "../../src/dev/experience/g71Fixtures";
import {
  ProgressTrend,
  SessionSummary,
} from "../../src/features/experience";

function byKey(key: string) {
  const item = G71_SCENARIOS.find((s) => s.key === key);
  if (!item) throw new Error(`Missing scenario ${key}`);
  return item;
}

describe("G71 SessionSummary & ProgressTrend", () => {
  it("renders valid record with actual reps, uncounted reasons, and feedback form", () => {
    const valid = byKey("valid");
    const summaryHtml = renderToStaticMarkup(
      createElement(SessionSummary, {
        data: valid.summary,
        onIntent: vi.fn(),
      })
    );
    expect(summaryHtml).toContain("有效记录");
    expect(summaryHtml).toContain("指尖离开画面");
    expect(summaryHtml).toContain("保持时间不足");
    expect(summaryHtml).toContain('data-testid="g71-feedback-form"');
    expect(summaryHtml).not.toContain("Brunnstrom");
    expect(summaryHtml).not.toContain("FMA");

    const trendHtml = renderToStaticMarkup(
      createElement(ProgressTrend, { data: valid.trend })
    );
    expect(trendHtml).toContain('data-testid="g71-trend-chart"');
    expect(trendHtml).toContain("同口径可比");
    expect(trendHtml).toContain("样本数：4 次有效记录");
    expect(trendHtml).not.toContain("不代表临床疗效");
  });

  it("never draws scores, charts, or feedback form for empty state", () => {
    const empty = byKey("empty");
    const summaryHtml = renderToStaticMarkup(
      createElement(SessionSummary, {
        data: empty.summary,
        onIntent: vi.fn(),
      })
    );
    expect(summaryHtml).toContain("暂无记录");
    expect(summaryHtml).toContain('data-testid="g71-no-measurements"');
    expect(summaryHtml).not.toContain('data-testid="g71-feedback-form"');
    expect(summaryHtml).not.toContain("95 分");

    const trendHtml = renderToStaticMarkup(
      createElement(ProgressTrend, { data: empty.trend })
    );
    expect(trendHtml).not.toContain('data-testid="g71-trend-chart"');
    expect(trendHtml).toContain('data-testid="g71-trend-empty"');
  });

  it("isolates simulation records and suppresses trend lines and feedback submission", () => {
    const sim = byKey("simulation");
    const summaryHtml = renderToStaticMarkup(
      createElement(SessionSummary, {
        data: sim.summary,
        onIntent: vi.fn(),
      })
    );
    expect(summaryHtml).toContain("仿真 / 预览");
    expect(summaryHtml).toContain("不会写入个人基线");
    expect(summaryHtml).not.toContain('data-testid="g71-feedback-form"');

    const trendHtml = renderToStaticMarkup(
      createElement(ProgressTrend, { data: sim.trend })
    );
    expect(trendHtml).toContain("仿真样本");
    expect(trendHtml).not.toContain('data-testid="g71-trend-chart"');
  });

  it("suppresses trend line for incomparable and insufficient datasets", () => {
    for (const key of ["incomparable", "insufficient"] as const) {
      const scenario = byKey(key);
      const trendHtml = renderToStaticMarkup(
        createElement(ProgressTrend, { data: scenario.trend })
      );
      expect(trendHtml, key).not.toContain('data-testid="g71-trend-chart"');
      expect(trendHtml, key).toContain('data-testid="g71-trend-empty"');
    }
  });

  it("never draws a chart when comparable has fewer than 2 data points", () => {
    const html = renderToStaticMarkup(
      createElement(ProgressTrend, {
        data: {
          comparability: "comparable",
          metricLabel: "测试",
          unit: "次",
          sourceLabel: "视觉",
          scopeLabel: "右手食指",
          reasonText: null,
          points: [{ id: "only", dateLabel: "12/19", value: 3 }],
        },
      })
    );
    expect(html).not.toContain('data-testid="g71-trend-chart"');
    expect(html).toContain('data-testid="g71-trend-empty"');
  });

  it("keeps no inferred mood or clinical stage text in summary", () => {
    const valid = byKey("valid");
    const html = renderToStaticMarkup(
      createElement(SessionSummary, {
        data: valid.summary,
        onIntent: vi.fn(),
      })
    );
    expect(html).not.toContain("情绪");
    expect(html).not.toContain("calm");
    expect(html).not.toContain("Brunnstrom");
    expect(html).not.toContain("FMA-UE");
  });
});
