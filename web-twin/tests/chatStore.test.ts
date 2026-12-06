import { beforeEach, describe, expect, it } from "vitest";

import {
  buildRollingSummary,
  clearAllChatThreads,
  createChatThread,
  deleteChatThread,
  extractRecentHistoryTurns,
  getOrCreateActiveThread,
  loadChatThreads,
  saveThreadMessages,
} from "../src/storage/chatStore";
import type { AssistantMessage } from "../src/offlineAgent/ruleAssistant";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

describe("chatStore", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: { localStorage: new MemoryStorage() },
      configurable: true,
      writable: true,
    });
    clearAllChatThreads();
  });

  it("persists active threads independently for left and right hands", () => {
    const right = createChatThread("right", [
      { id: "msg_welcome_right", role: "assistant", text: "右手欢迎" },
    ]);
    saveThreadMessages(right.id, "right", [
      ...right.messages,
      { id: "u1", role: "user", text: "右手拇指怎么练" },
    ]);

    const left = createChatThread("left", [
      { id: "msg_welcome_left", role: "assistant", text: "左手欢迎" },
    ]);
    saveThreadMessages(left.id, "left", [
      ...left.messages,
      { id: "u2", role: "user", text: "左手无名指发僵" },
    ]);

    const restoredRight = getOrCreateActiveThread("right", () => []);
    const restoredLeft = getOrCreateActiveThread("left", () => []);
    expect(restoredRight.active.title).toBe("右手拇指怎么练");
    expect(restoredLeft.active.title).toBe("左手无名指发僵");
    expect(loadChatThreads()).toHaveLength(2);

    const afterDel = deleteChatThread(left.id);
    expect(afterDel).toHaveLength(1);
    expect(afterDel[0].id).toBe(right.id);
  });

  it("reuses existing empty thread instead of creating duplicate empty sessions", () => {
    const first = createChatThread("left", [
      { id: "msg_welcome_left", role: "assistant", text: "左手欢迎" },
    ]);
    const second = createChatThread("left", [
      { id: "msg_welcome_left", role: "assistant", text: "左手欢迎" },
    ]);
    expect(second.id).toBe(first.id);
    expect(loadChatThreads()).toHaveLength(1);
  });

  it("builds a rolling summary once conversation exceeds the 10-message sliding window", () => {
    const msgs: AssistantMessage[] = [
      { id: "msg_welcome_right", role: "assistant", text: "欢迎语" },
    ];
    for (let i = 1; i <= 7; i += 1) {
      msgs.push({ id: `u_${i}`, role: "user", text: `第${i}轮提问关于拇指伸展` });
      msgs.push({ id: `a_${i}`, role: "assistant", text: `第${i}轮回复建议` });
    }
    const recent = extractRecentHistoryTurns(msgs);
    expect(recent).toHaveLength(10);
    const summary = buildRollingSummary(msgs);
    expect(summary).toContain("第1轮提问关于拇指伸展");
    expect(summary).toContain("第2轮提问关于拇指伸展");
  });
});
