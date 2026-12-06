/**
 * 左右手训练选择与分侧手部评估基线：
 * - 持久化当前选中的训练手别（左手 / 右手）；
 * - 左右手各自独立维护一套 ROM 基线，互不覆盖。
 */

import { scopedStorageKey } from "../storage/authStore";
import type { FingerStatus, TrainingHand } from "../types/protocol";
import {
  FINGER_REFERENCE_ROM_DEG,
  fingerStatusFromRom,
} from "./fingerMetrics";

const LEGACY_STORAGE_KEY = "handrehab.m2.baseline";
const PRACTICE_DONE_KEY = "handrehab.m2.practice_done";
const ACTIVE_HAND_KEY = "handrehab.m3.active_hand";

function baselineKeyFor(hand: TrainingHand): string {
  return scopedStorageKey(`${LEGACY_STORAGE_KEY}.${hand}`);
}

export function handLabelZh(hand: TrainingHand): string {
  return hand === "left" ? "左手" : "右手";
}

export function loadSelectedHand(): TrainingHand {
  try {
    const raw = window.localStorage.getItem(scopedStorageKey(ACTIVE_HAND_KEY));
    return raw === "left" ? "left" : "right";
  } catch {
    return "right";
  }
}

export function saveSelectedHand(hand: TrainingHand): void {
  try {
    window.localStorage.setItem(scopedStorageKey(ACTIVE_HAND_KEY), hand);
  } catch {
    // 存储不可用时静默忽略
  }
}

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

export function loadBaseline(hand?: TrainingHand): HandBaseline | null {
  try {
    const targetHand = hand ?? loadSelectedHand();
    let raw = window.localStorage.getItem(baselineKeyFor(targetHand));
    // 兼容旧版未分左右手的数据（仅在未分用户且为右手时回退）
    if (!raw && targetHand === "right") {
      raw = window.localStorage.getItem(scopedStorageKey(LEGACY_STORAGE_KEY));
    }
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

export function saveBaseline(
  baseline: HandBaseline,
  hand?: TrainingHand
): void {
  try {
    const targetHand = hand ?? loadSelectedHand();
    window.localStorage.setItem(
      baselineKeyFor(targetHand),
      JSON.stringify(baseline)
    );
    window.localStorage.setItem(scopedStorageKey(PRACTICE_DONE_KEY), "1");
  } catch {
    // 存储不可用时静默降级为仅本次会话有效
  }
}

export function hasCompletedFirstPractice(): boolean {
  try {
    return (
      window.localStorage.getItem(scopedStorageKey(PRACTICE_DONE_KEY)) === "1" ||
      loadBaseline("left") !== null ||
      loadBaseline("right") !== null
    );
  } catch {
    return false;
  }
}

export function markFirstPracticeCompleted(): void {
  try {
    window.localStorage.setItem(scopedStorageKey(PRACTICE_DONE_KEY), "1");
  } catch {
    // 静默忽略存储异常
  }
}

export function clearPracticeRecords(hand?: TrainingHand): void {
  try {
    if (hand) {
      window.localStorage.removeItem(baselineKeyFor(hand));
      if (hand === "right") {
        window.localStorage.removeItem(scopedStorageKey(LEGACY_STORAGE_KEY));
      }
      return;
    }
    window.localStorage.removeItem(scopedStorageKey(LEGACY_STORAGE_KEY));
    window.localStorage.removeItem(baselineKeyFor("left"));
    window.localStorage.removeItem(baselineKeyFor("right"));
    window.localStorage.removeItem(scopedStorageKey(PRACTICE_DONE_KEY));
  } catch {
    // 静默忽略存储异常
  }
}
