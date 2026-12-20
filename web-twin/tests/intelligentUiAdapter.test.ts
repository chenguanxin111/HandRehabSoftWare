import { describe, expect, it } from "vitest";

import {
  collectRecentVisualIds,
  resolveMessageUiBlocks,
} from "../src/components/intelligentUi/uiBlockAdapter";
import type { FiveDimAssessment } from "../src/types/protocol";

const SAMPLE_ASSESSMENT: FiveDimAssessment = {
  sessionId: "sess_iui_fe",
  mode: "twin_extension",
  durationSec: 45,
  overall: 80,
  dimensions: {
    rom: 78,
    smoothness: 82,
    synergy: 75,
    compensation: 80,
    completion: 100,
  },
  fingerRom: [28, 57, 67, 71, 63],
  fingerStatus: ["yellow", "green", "green", "green", "green"],
  weakestFinger: 0,
  evidence: [],
  userFeedback: { fatigue: 1, mood: "unknown", note: "" },
  dataHonesty: {
    sourcesUsed: ["vision_rear"],
    missingChannels: ["tension5", "imu"],
    note: "vision",
  },
  syncStatus: "local_only",
};

describe("Intelligent UI frontend adapter", () => {
  it("maps tendon coupling, camera framing, and rehab pathway queries to matching visuals", () => {
    const tendon = resolveMessageUiBlocks({
      userText: "为什么动无名指时小指会跟着动？",
      hand: "right",
    });
    expect(tendon?.[0]).toMatchObject({
      type: "visual_explainer",
      visualId: "neighbor_tendon_coupling",
    });

    const framing = resolveMessageUiBlocks({
      userText: "手机镜头总是丢手怎么办？",
      hand: "right",
    });
    expect(framing?.[0]).toMatchObject({
      type: "visual_explainer",
      visualId: "camera_framing_guide",
    });

    const plan = resolveMessageUiBlocks({
      userText: "帮我看看康复方案流程怎么安排",
      hand: "left",
      latestAssessment: SAMPLE_ASSESSMENT,
    });
    expect(plan?.[0]).toMatchObject({
      type: "visual_explainer",
      visualId: "rehab_pathway_flow",
    });
  });

  it("suppresses visuals on greetings and safety turns", () => {
    expect(
      resolveMessageUiBlocks({ userText: "你好呀", hand: "right" })
    ).toBeUndefined();
    expect(
      resolveMessageUiBlocks({
        userText: "手腕老晃",
        hand: "right",
        safetyTriggered: true,
      })
    ).toBeUndefined();
  });

  it("applies 2-turn cooldown and allows explicit repeat requests", () => {
    const recent = collectRecentVisualIds([
      {
        uiBlocks: [
          {
            type: "visual_explainer",
            visualId: "camera_framing_guide",
            title: "取景",
            caption: "入框",
          },
        ],
      },
    ]);
    expect(
      resolveMessageUiBlocks({
        userText: "镜头还是丢手怎么办",
        hand: "right",
        recentVisualIds: recent,
      })
    ).toBeUndefined();

    const repeat = resolveMessageUiBlocks({
      userText: "再看一下取景图示",
      hand: "right",
      recentVisualIds: recent,
    });
    expect(repeat?.[0]).toMatchObject({
      type: "visual_explainer",
      visualId: "camera_framing_guide",
    });
  });

  it("hydrates fingerStatus on backend metric_spotlight and builds hand-map report fallback", () => {
    const hydrated = resolveMessageUiBlocks({
      userText: "看报告",
      hand: "right",
      latestAssessment: SAMPLE_ASSESSMENT,
      incomingBlocks: [
        {
          type: "metric_spotlight",
          title: "右手训练报告",
          fingerRom: [28, 57, 67, 71, 63],
          cta: "archive",
        },
      ],
    });
    expect(hydrated?.[0]).toMatchObject({
      type: "metric_spotlight",
      fingerStatus: ["yellow", "green", "green", "green", "green"],
    });

    const fallback = resolveMessageUiBlocks({
      userText: "请帮我解读最近一次右手训练报告",
      hand: "right",
      latestAssessment: SAMPLE_ASSESSMENT,
    });
    expect(fallback?.[0]).toMatchObject({
      type: "metric_spotlight",
      fingerRom: [28, 57, 67, 71, 63],
      fingerStatus: ["yellow", "green", "green", "green", "green"],
    });
  });

  it("keeps the named active finger when another finger follows", () => {
    const blocks = resolveMessageUiBlocks({
      userText: "为什么动无名指时小指会跟着动？",
      hand: "left",
    });
    expect(blocks?.[0]).toMatchObject({
      visualId: "neighbor_tendon_coupling", params: { hand: "left", finger: 3 },
    });
  });

  it("uses measured angles without inventing a target or a missing measurement", () => {
    const query = { userText: "食指弯了多少度", hand: "right" as const };
    for (const latestAssessment of [SAMPLE_ASSESSMENT, null]) {
      const blocks = resolveMessageUiBlocks({ ...query, latestAssessment });
      expect(blocks?.[0]).toMatchObject({
        visualId: "finger_rom_arc",
        params: { finger: 1, currentDeg: latestAssessment ? 57 : undefined, targetDeg: undefined },
      });
    }
  });
});
