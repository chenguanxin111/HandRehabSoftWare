import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { experienceFixtures } from "../../src/dev/fixtures/experience";
import {
  buildIntentEvent,
  deriveTrainingCardModel,
  formatRemainingTime,
  TrainingStageCard,
} from "../../src/features/experience";
import { EXPERIENCE_VERSION } from "../../src/types/experience";

describe("G00 TrainingStageCard & C00 contract v1", () => {
  it("matches C00 EXPERIENCE_VERSION = 1", () => {
    expect(EXPERIENCE_VERSION).toBe(1);
  });

  it("formats remaining milliseconds without faking unmeasured values", () => {
    expect(formatRemainingTime(null)).toBe("不计时");
    expect(formatRemainingTime(90_000)).toBe("01:30");
    expect(formatRemainingTime(0)).toBe("00:00");
    expect(formatRemainingTime(5_200)).toBe("00:06");
  });

  it("renders uncalibrated empty state with calibrate CTA and zero fake scores", () => {
    const model = deriveTrainingCardModel(experienceFixtures.empty);
    expect(model.theme).toBe("light");
    expect(model.metrics).toHaveLength(0);
    expect(model.emptyMetricNotice).toContain("尚无有效测量记录");
    expect(model.primaryControl?.intent).toBe("calibrate");
    expect(model.pauseControl.enabled).toBe(false);
    expect(model.pauseControl.disabledReason).toContain("尚未开始训练");
    expect(model.voiceStatus.isListening).toBe(false);
    expect(model.voiceStatus.label).not.toBe("正在聆听");

    const html = renderToStaticMarkup(
      createElement(TrainingStageCard, {
        snapshot: experienceFixtures.empty,
        onIntent: vi.fn(),
      })
    );
    expect(html).toContain("开始校准");
    expect(html).toContain("已关麦");
    expect(html).not.toContain("正在聆听");
    expect(html).not.toContain("95 分");
  });

  it("renders active training state with real metrics and reachable pause/end", () => {
    const model = deriveTrainingCardModel(experienceFixtures.active);
    expect(model.theme).toBe("dark");
    expect(model.pauseControl.enabled).toBe(true);
    expect(model.endControl.enabled).toBe(true);
    expect(model.voiceStatus.isListening).toBe(true);
    expect(model.metrics.map((m) => m.value)).toEqual([
      "2 / 5",
      "01:30",
    ]);

    const html = renderToStaticMarkup(
      createElement(TrainingStageCard, {
        snapshot: experienceFixtures.active,
        onIntent: vi.fn(),
      })
    );
    expect(html).toContain("暂停训练");
    expect(html).toContain("结束本轮");
    expect(html).toContain("正在聆听");
    expect(html).toContain("关麦（不停练）");
  });

  it("hides resume completely under safetyPaused and elevates end/feedback", () => {
    const model = deriveTrainingCardModel(experienceFixtures.safetyPaused);
    expect(model.theme).toBe("danger");
    expect(model.isSafetyPaused).toBe(true);
    expect(model.showResumeControl).toBe(false);
    expect(model.pauseControl.enabled).toBe(false);
    expect(model.endControl.enabled).toBe(true);
    expect(model.primaryControl?.intent).toBe("feedback");

    const html = renderToStaticMarkup(
      createElement(TrainingStageCard, {
        snapshot: experienceFixtures.safetyPaused,
        onIntent: vi.fn(),
      })
    );
    expect(html).toContain("已触发风险暂停");
    expect(html).toContain("结束并休息");
    expect(html).toContain("记录不适反馈");
    expect(html).not.toContain("确认继续");
    expect(html).not.toContain("正在聆听");
  });

  it("keeps glove preview disconnected, uncounted, and excludes thumb", () => {
    const model = deriveTrainingCardModel(experienceFixtures.preview);
    expect(model.isPreviewOnly).toBe(true);
    expect(model.metrics).toHaveLength(0);
    expect(model.pauseControl.enabled).toBe(false);
    expect(model.endControl.enabled).toBe(false);
    expect(model.phaseBadge.label).toBe("仅演示 · 不计次");

    const html = renderToStaticMarkup(
      createElement(TrainingStageCard, {
        snapshot: experienceFixtures.preview,
        onIntent: vi.fn(),
      })
    );
    expect(html).toContain("动作预览 · 未连接设备");
    expect(html).toContain("拇指不参与单指预览");
    expect(html).toContain("演示单指屈伸");
    expect(html).not.toContain("张力");
    expect(html).not.toContain("IMU");
  });

  it("keeps screen pause/end enabled when offline and never claims listening", () => {
    const model = deriveTrainingCardModel(experienceFixtures.offline);
    expect(model.pauseControl.enabled).toBe(true);
    expect(model.endControl.enabled).toBe(true);
    expect(model.voiceStatus.isListening).toBe(false);
    expect(model.voiceStatus.label).toBe("语音不可用");
  });

  it("handles revoked fixture with explicit disabled explanation", () => {
    const model = deriveTrainingCardModel(experienceFixtures.revoked);
    expect(model.pauseControl.enabled).toBe(false);
    expect(model.endControl.enabled).toBe(false);
    expect(model.disabledReasons.length).toBeGreaterThan(0);
  });

  it("builds typed IntentEvent payloads matching C00 contract", () => {
    const pauseEv = buildIntentEvent(experienceFixtures.active, "pause");
    expect(pauseEv).toEqual({
      sessionId: "demo-r1",
      revision: 1,
      intent: "pause",
    });

    const handEv = buildIntentEvent(experienceFixtures.empty, "change_hand", {
      hand: "left",
    });
    expect(handEv).toEqual({
      sessionId: null,
      revision: 0,
      intent: "change_hand",
      payload: { hand: "left" },
    });
  });
});
