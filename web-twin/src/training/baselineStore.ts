/**
 * 手部评估基线（M2）：由 P02 评估模式采集的各指屈伸行程，保存在 LocalStorage。
 * 用于首页“重点手指”提示与 P02 实时状态徽章；M3 将升级为完整的本地档案库。
 */

import type { FingerStatus } from "../types/protocol";
import {
  FINGER_REFERENCE_ROM_DEG,
  fingerStatusFromRom,
} from "./fingerMetrics";

const STORAGE_KEY = "handrehab.m2.baseline";
const PRACTICE_DONE_KEY = "handrehab.m2.practice_done";

export interface HandBaseline {
  /** 采集时间（Unix 毫秒）。 */
  capturedAt: number;
  /** 各指有效屈伸行程（度）。 */
  fingerRom: [number, number, number, number, number];
  fingerStatus: [FingerStatus, FingerStatus, FingerStatus, FingerStatus, FingerStatus];
  /** 最弱手指下标，-1 表示五指均正常。 */
  weakestFinger: number;
}

export function emptyBaseline(): HandBaseline {
  return {
    capturedAt: 0,
    fingerRom: [0, 0, 0, 0, 0],
    fingerStatus: ["green", "green", "green", "green", "green"],
    weakestFinger: -1,
  };
}

/** 由各指行程确定性地生成基线。 */
export function buildBaseline(
  fingerRom: readonly [number, number, number, number, number],
  capturedAt: number
): HandBaseline {
  const fingerStatus = fingerRom.map((rom, finger) =>
    fingerStatusFromRom(rom, finger)
  ) as HandBaseline["fingerStatus"];
  let weakestFinger = -1;
  let worstRatio = 1;
  fingerRom.forEach((rom, finger) => {
    const ratio = rom / FINGER_REFERENCE_ROM_DEG[finger];
    if (
      fingerStatus[finger] !== "green" &&
      (weakestFinger < 0 || ratio < worstRatio)
    ) {
      weakestFinger = finger;
      worstRatio = ratio;
    }
  });
  return {
    capturedAt,
    fingerRom: [...fingerRom] as HandBaseline["fingerRom"],
    fingerStatus,
    weakestFinger,
  };
}

export function loadBaseline(): HandBaseline | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<HandBaseline>;
    if (
      typeof parsed.capturedAt !== "number" ||
      !Array.isArray(parsed.fingerRom) ||
      parsed.fingerRom.length !== 5
    ) {
      return null;
    }
    return buildBaseline(
      parsed.fingerRom.map((v) => Number(v) || 0) as [
        number,
        number,
        number,
        number,
        number,
      ],
      parsed.capturedAt
    );
  } catch {
    return null;
  }
}

export function saveBaseline(baseline: HandBaseline): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(baseline));
    window.localStorage.setItem(PRACTICE_DONE_KEY, "1");
  } catch {
    // 存储不可用时静默降级为仅本次会话有效
  }
}

export function hasCompletedFirstPractice(): boolean {
  try {
    return (
      window.localStorage.getItem(PRACTICE_DONE_KEY) === "1" ||
      loadBaseline() !== null
    );
  } catch {
    return false;
  }
}

export function markFirstPracticeCompleted(): void {
  try {
    window.localStorage.setItem(PRACTICE_DONE_KEY, "1");
  } catch {
    // 静默忽略存储异常
  }
}

export function clearPracticeRecords(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(PRACTICE_DONE_KEY);
  } catch {
    // 静默忽略存储异常
  }
}
