import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { experienceFixtures } from "../../src/dev/fixtures/experience";
import {
  deriveEngineChoices,
  deriveMicControl,
  deriveTrainingControlsModel,
  deriveVoiceState,
  TrainingControls,
  VoiceStatusBar,
} from "../../src/features/experience";
import type { TrainingView } from "../../src/types/experience";

function makeSnapshot(overrides: Partial<TrainingView>): TrainingView {
  return {
    ...experienceFixtures.active,
    ...overrides,
  };
}

describe("G61 VoiceStatusBar & TrainingControls", () => {
  it("maps all 7 voice states honestly and never says listening when mic is off", () => {
    const cases: Array<{
      name: string;
      snap: TrainingView;
      label: string;
      listening: boolean;
    }> = [
      {
        name: "connecting",
        snap: makeSnapshot({ voice: "connecting", engine: "realtime" }),
        label: "连接中",
        listening: false,
      },
      {
        name: "listening",
        snap: makeSnapshot({ voice: "listening", engine: "realtime" }),
        label: "正在聆听",
        listening: true,
      },
      {
        name: "listening-but-engine-off",
        snap: makeSnapshot({ voice: "listening", engine: "off" }),
        label: "已关麦",
        listening: false,
      },
      {
        name: "speaking",
        snap: makeSnapshot({ voice: "speaking", engine: "realtime" }),
        label: "正在播报",
        listening: false,
      },
      {
        name: "fallback",
        snap: makeSnapshot({ voice: "fallback", engine: "cascade" }),
        label: "已回退级联",
        listening: false,
      },
      {
        name: "offline-local",
        snap: makeSnapshot({ voice: "unavailable", engine: "local" }),
        label: "离线 · 仅本地提示",
        listening: false,
      },
      {
        name: "permission-unavailable",
        snap: makeSnapshot({ voice: "unavailable", engine: "off" }),
        label: "权限或语音不可用",
        listening: false,
      },
      {
        name: "muted-off",
        snap: makeSnapshot({ voice: "off", engine: "off", allowed: ["pause", "end", "unmute"] }),
        label: "已关麦",
        listening: false,
      },
    ];

    for (const item of cases) {
      const state = deriveVoiceState(item.snap);
      expect(state.label, item.name).toBe(item.label);
      expect(state.isListening, item.name).toBe(item.listening);

      const html = renderToStaticMarkup(
        createElement(VoiceStatusBar, {
          snapshot: item.snap,
          onIntent: vi.fn(),
        })
      );
      if (!item.listening) {
        expect(html, item.name).not.toContain("正在聆听");
      }
    }
  });

  it("keeps engine selector inside expandable details panel by default", () => {
    const collapsed = renderToStaticMarkup(
      createElement(VoiceStatusBar, {
        snapshot: experienceFixtures.active,
        onIntent: vi.fn(),
      })
    );
    expect(collapsed).toContain("详情");
    expect(collapsed).not.toContain('data-testid="g61-engine-panel"');

    const expanded = renderToStaticMarkup(
      createElement(VoiceStatusBar, {
        snapshot: experienceFixtures.active,
        onIntent: vi.fn(),
        defaultDetailsOpen: true,
      })
    );
    expect(expanded).toContain('data-testid="g61-engine-panel"');
    expect(expanded).toContain("级联回退");
    expect(expanded).toContain("仅本地提示");
  });

  it("locks non-end/non-mute controls under safety_paused and hides resume", () => {
    const snap = makeSnapshot({
      phase: "safety_paused",
      voice: "off",
      engine: "off",
      allowed: ["end", "mute", "request_resume", "change_hand", "change_engine"],
    });
    const controls = deriveTrainingControlsModel(snap);
    expect(controls.isSafetyPaused).toBe(true);
    expect(controls.pause.enabled).toBe(false);
    expect(controls.end.enabled).toBe(true);
    expect(controls.resume).toBeNull();
    expect(controls.secondary).toHaveLength(0);

    const mic = deriveMicControl(snap);
    expect(mic.intent).toBe("mute");
    expect(mic.enabled).toBe(true);

    const engines = deriveEngineChoices(snap);
    expect(engines.every((e) => !e.enabled)).toBe(true);

    const html = renderToStaticMarkup(
      createElement(TrainingControls, {
        snapshot: snap,
        onIntent: vi.fn(),
      })
    );
    expect(html).toContain("结束并休息");
    expect(html).not.toContain("恢复训练");
    expect(html).not.toContain("重开");
  });

  it("keeps pause and end clickable even while awaiting another receipt", () => {
    const snap = makeSnapshot({
      phase: "running",
      allowed: ["pause", "end", "repeat_demo", "change_hand"],
    });
    const controls = deriveTrainingControlsModel(snap, "repeat_demo");
    expect(controls.pause.enabled).toBe(true);
    expect(controls.end.enabled).toBe(true);
    expect(controls.secondary.find((s) => s.intent === "repeat_demo")?.enabled).toBe(false);
    expect(controls.statusHint).toContain("仍可随时点击暂停或结束");
  });

  it("marks resume and change_hand as confirmation-required and emits no restart intent", () => {
    const paused = makeSnapshot({
      phase: "paused",
      allowed: ["request_resume", "end", "change_hand", "repeat_demo"],
    });
    const controls = deriveTrainingControlsModel(paused);
    expect(controls.resume?.needsConfirm).toBe(true);
    expect(
      controls.secondary.find((s) => s.intent === "change_hand")?.needsConfirm
    ).toBe(true);
    expect(
      controls.secondary.some((s) => String(s.intent).includes("restart"))
    ).toBe(false);
  });

  it("renders ephemeral caption without requiring or touching browser storage", () => {
    const html = renderToStaticMarkup(
      createElement(VoiceStatusBar, {
        snapshot: makeSnapshot({ voice: "speaking" }),
        caption: "放慢节奏，食指轻轻伸直。",
        captionSpeaker: "ai",
        onIntent: vi.fn(),
      })
    );
    expect(html).toContain('data-testid="g61-caption"');
    expect(html).toContain("放慢节奏，食指轻轻伸直。");

    const noCaption = renderToStaticMarkup(
      createElement(VoiceStatusBar, {
        snapshot: experienceFixtures.active,
        onIntent: vi.fn(),
      })
    );
    expect(noCaption).not.toContain('data-testid="g61-caption"');
  });

  it("adapts cleanly for orchard view without hiding pause or end", () => {
    const orchardSnap = makeSnapshot({
      view: "orchard",
      goalLabel: "整手抓放 · 果园",
      allowed: ["pause", "end", "mute", "change_view"],
    });
    const controls = deriveTrainingControlsModel(orchardSnap);
    expect(controls.isOrchard).toBe(true);
    expect(controls.pause.enabled).toBe(true);
    expect(controls.end.enabled).toBe(true);
    expect(controls.secondary.find((s) => s.intent === "change_view")?.label).toBe("切跟练");
  });

  it("renders single-row voice bar with one toggle button, inline hint, and no details drawer", () => {
    const offSnap = makeSnapshot({
      voice: "off",
      engine: "off",
      allowed: ["pause", "end", "unmute"],
    });
    const offHtml = renderToStaticMarkup(
      createElement(VoiceStatusBar, {
        snapshot: offSnap,
        singleRow: true,
        caption: "按画面跟练，点开麦可语音提问",
        captionSpeaker: "system",
        onIntent: vi.fn(),
      })
    );
    expect(offHtml).toContain("is-single-row");
    expect(offHtml).toContain("开麦");
    expect(offHtml).toContain("按画面跟练，点开麦可语音提问");
    expect(offHtml).not.toContain("已关麦");
    expect(offHtml).not.toContain("详情");
    expect(offHtml).not.toContain("聆听");
    expect(offHtml).not.toContain("exp-g61-inline-speaker");

    const liveHtml = renderToStaticMarkup(
      createElement(VoiceStatusBar, {
        snapshot: makeSnapshot({ voice: "listening", engine: "realtime" }),
        singleRow: true,
        caption: "慢慢握拳，不痛优先",
        captionSpeaker: "ai",
        onIntent: vi.fn(),
      })
    );
    expect(liveHtml).toContain("聆听中");
    expect(liveHtml).toContain("AI");
    expect(liveHtml).toContain("慢慢握拳，不痛优先");
  });

  it("renders compact topbar controls and locks out resume under safety_paused", () => {
    const runningHtml = renderToStaticMarkup(
      createElement(TrainingControls, {
        snapshot: makeSnapshot({ phase: "running", allowed: ["pause", "end"] }),
        variant: "topbar",
        onIntent: vi.fn(),
      })
    );
    expect(runningHtml).toContain("is-topbar");
    expect(runningHtml).toContain("暂停");
    expect(runningHtml).toContain("结束");

    const pausedHtml = renderToStaticMarkup(
      createElement(TrainingControls, {
        snapshot: makeSnapshot({ phase: "paused", allowed: ["request_resume", "end"] }),
        variant: "topbar",
        onIntent: vi.fn(),
      })
    );
    expect(pausedHtml).toContain("继续");
    expect(pausedHtml).toContain("结束");

    const safetyHtml = renderToStaticMarkup(
      createElement(TrainingControls, {
        snapshot: makeSnapshot({
          phase: "safety_paused",
          voice: "off",
          engine: "off",
          allowed: ["end", "request_resume"],
        }),
        variant: "topbar",
        onIntent: vi.fn(),
      })
    );
    expect(safetyHtml).toContain("结束并休息");
    expect(safetyHtml).toContain("已安全暂停，请先休息");
    expect(safetyHtml).not.toContain("继续");
  });
});
