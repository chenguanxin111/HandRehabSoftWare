import { describe, expect, it } from "vitest";

import { routeVoiceUtterance } from "../src/training/voiceIntentRouter";

describe("voiceIntentRouter", () => {
  it("prioritizes Level 0 emergency stop on pain, spasm, or numbness", () => {
    for (const phrase of [
      "哎哟手痛",
      "我大拇指有点抽筋",
      "手指发麻不舒服",
      "停一下别练了",
    ]) {
      const decision = routeVoiceUtterance(phrase);
      expect(decision.level).toBe(0);
      expect(decision.kind).toBe("emergency");
    }
  });

  it("routes Level 1 quick training commands locally without LLM", () => {
    expect(routeVoiceUtterance("我想重新试试")).toMatchObject({
      level: 1,
      kind: "command",
      command: "reset",
    });
    expect(routeVoiceUtterance("这一轮重来吧")).toMatchObject({
      level: 1,
      kind: "command",
      command: "reset",
    });
    expect(routeVoiceUtterance("帮我换左手练习")).toMatchObject({
      level: 1,
      kind: "command",
      command: "switch_left",
    });
    expect(routeVoiceUtterance("切换为左手")).toMatchObject({
      level: 1,
      kind: "command",
      command: "switch_left",
    });
    expect(routeVoiceUtterance("切换到右手吧")).toMatchObject({
      level: 1,
      kind: "command",
      command: "switch_right",
    });
    expect(routeVoiceUtterance("切换为对指模式")).toMatchObject({
      level: 1,
      kind: "command",
      command: "mode_pinch",
    });
    expect(routeVoiceUtterance("打开示范手")).toMatchObject({
      level: 1,
      kind: "command",
      command: "ghost_on",
    });
    expect(routeVoiceUtterance("结束训练查看报告")).toMatchObject({
      level: 1,
      kind: "command",
      command: "finish_report",
    });
  });

  it("routes open rehab questions to Level 2 cloud Q&A", () => {
    const decision = routeVoiceUtterance("为什么我无名指和小指总是伸不直？");
    expect(decision).toEqual({
      level: 2,
      kind: "cloud_qa",
      cleanedText: "为什么我无名指和小指总是伸不直？",
    });

    // Long open question mentioning "重来" should still go to cloud Q&A
    const longQ = routeVoiceUtterance("为什么我重新试试了好几次小指还是伸不直怎么办？");
    expect(longQ.level).toBe(2);
    expect(longQ.kind).toBe("cloud_qa");
  });
});
