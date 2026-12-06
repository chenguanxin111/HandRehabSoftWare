import { beforeEach, describe, expect, it } from "vitest";

import {
  clearAuthSession,
  getActiveUserId,
  migrateLegacyDataToPatient01,
  saveAuthSession,
  scopedStorageKey,
  verifyOfflineAccount,
} from "../src/storage/authStore";
import { createChatThread, loadChatThreads } from "../src/storage/chatStore";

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

describe("authStore & per-user storage isolation", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: { localStorage: new MemoryStorage() },
      configurable: true,
      writable: true,
    });
    clearAuthSession();
  });

  it("verifies preset accounts patient01 / patient02 / patient03 offline", () => {
    expect(verifyOfflineAccount("patient01", "123456")?.userId).toBe("patient01");
    expect(verifyOfflineAccount("patient02", "123456")?.userId).toBe("patient02");
    expect(verifyOfflineAccount("patient03", "123456")?.userId).toBe("patient03");
    expect(verifyOfflineAccount("patient01", "wrong")).toBeNull();
    expect(verifyOfflineAccount("patient99", "123456")).toBeNull();
  });

  it("isolates chat threads cleanly between patient01 and patient02", () => {
    saveAuthSession({
      token: "t1",
      user: {
        userId: "patient01",
        username: "patient01",
        displayName: "康复用户 01",
        role: "patient",
      },
      loginMode: "cloud",
      loggedInAt: Date.now(),
    });
    expect(getActiveUserId()).toBe("patient01");
    expect(scopedStorageKey("k")).toBe("k.u_patient01");
    createChatThread("right", [
      { id: "u1", role: "user", text: "patient01 的问题" },
    ]);
    expect(loadChatThreads()).toHaveLength(1);

    // Switch to patient02 -> clean separate storage
    saveAuthSession({
      token: "t2",
      user: {
        userId: "patient02",
        username: "patient02",
        displayName: "康复用户 02",
        role: "patient",
      },
      loginMode: "cloud",
      loggedInAt: Date.now(),
    });
    expect(loadChatThreads()).toHaveLength(0);
    createChatThread("left", [
      { id: "u2", role: "user", text: "patient02 的问题" },
    ]);
    expect(loadChatThreads()[0].title).toBe("patient02 的问题");
  });

  it("migrates legacy pre-login local data into patient01 without polluting patient02", () => {
    window.localStorage.setItem(
      "handrehab.m3.reports",
      JSON.stringify([{ sessionId: "legacy_s1", handedness: "right" }])
    );
    window.localStorage.setItem(
      "handrehab.m2.baseline.right",
      JSON.stringify({ capturedAt: 100, fingerRom: [30, 60, 65, 60, 55] })
    );

    expect(migrateLegacyDataToPatient01()).toBe(true);
    // 幂等：二次调用不再重复迁移
    expect(migrateLegacyDataToPatient01()).toBe(false);

    const p1Reports = JSON.parse(
      window.localStorage.getItem("handrehab.m3.reports.u_patient01") || "[]"
    );
    expect(p1Reports).toHaveLength(1);
    expect(p1Reports[0].sessionId).toBe("legacy_s1");
    expect(
      window.localStorage.getItem("handrehab.m2.baseline.right.u_patient01")
    ).toBeTruthy();
    expect(
      window.localStorage.getItem("handrehab.m3.reports.u_patient02")
    ).toBeNull();
  });
});
