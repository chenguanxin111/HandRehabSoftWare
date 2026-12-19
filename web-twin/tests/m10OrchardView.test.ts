import { describe, expect, it } from "vitest";

import {
  computeMagnetFeedback,
  isApplePosSafe,
  spawnSafeApplePos,
} from "../src/games/orchardView/orchardHelpers";
import {
  acquireSharedSingleFingerSession,
  clearSharedSingleFingerSession,
} from "../src/training/sharedSingleFingerSession";
import { DEFAULT_SINGLE_FINGER_CONFIG } from "../src/training/singleFingerTracker";

describe("M10 · G103/T20 果园安全区落点、磁吸反馈与单指任务隔离", () => {
  it("竖屏与横屏（含右上角相机 PiP）下生成的苹果落点均避开字幕、相机小窗与果篮", () => {
    const configs = [
      { hasPip: true, isLandscape: false },
      { hasPip: false, isLandscape: false },
      { hasPip: true, isLandscape: true },
      { hasPip: false, isLandscape: true },
    ];

    let seed = 1337;
    const deterministicRng = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (const opts of configs) {
      let prev = null;
      for (let i = 0; i < 60; i += 1) {
        const pos = spawnSafeApplePos(prev, opts, deterministicRng);
        expect(isApplePosSafe(pos, opts)).toBe(true);
        // 绝不落在右上相机小窗区
        if (opts.hasPip) {
          expect(pos.xPct > 62 && pos.yPct < 48).toBe(false);
        }
        // 绝不落在右下果篮区
        expect(pos.xPct > 66 && pos.yPct > 60).toBe(false);
        prev = pos;
      }
    }
  });

  it("掌心靠近苹果时输出平滑递进的磁吸强度并在对准半径内锁定", () => {
    const apple = { xPct: 50, yPct: 45 };
    const far = computeMagnetFeedback({ xPct: 10, yPct: 10 }, apple, 21);
    const approaching = computeMagnetFeedback({ xPct: 24, yPct: 45 }, apple, 21);
    const locked = computeMagnetFeedback({ xPct: 45, yPct: 45 }, apple, 21);

    expect(far.aligned).toBe(false);
    expect(far.strength).toBe(0);

    expect(approaching.aligned).toBe(false);
    expect(approaching.strength).toBeGreaterThan(0);
    expect(approaching.strength).toBeLessThan(locked.strength);

    expect(locked.aligned).toBe(true);
    expect(locked.strength).toBeGreaterThan(0.7);
  });

  it("果园工具纯函数与单指共享会话完全解耦，不改变单指任务计次", () => {
    clearSharedSingleFingerSession();
    const sf = acquireSharedSingleFingerSession({
      userId: "patient01",
      hand: "right",
      config: { targetFinger: 1, ...DEFAULT_SINGLE_FINGER_CONFIG },
      initialView: "guided",
    });

    const spot = spawnSafeApplePos(null, { hasPip: true, isLandscape: false });
    computeMagnetFeedback(spot, spot, 21);

    expect(sf.getSnapshot().completedReps).toBe(0);
    expect(sf.getSnapshot().activeView).toBe("guided");
    clearSharedSingleFingerSession();
  });
});
