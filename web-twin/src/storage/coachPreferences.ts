import { scopedStorageKey } from "./authStore";
import type { TrainingHand } from "../types/protocol";

const key = (hand: TrainingHand) => scopedStorageKey("handrehab.coach.minutes." + hand);
export const choices = [3, 5, 10, 15] as const;

export function readMinutes(hand: TrainingHand): number | null {
  try {
    const n = Number(localStorage.getItem(key(hand)));
    return choices.find(value => value === n) ?? null;
  } catch { return null; }
}

export function rememberMinutes(hand: TrainingHand, minutes: number | null): boolean {
  try {
    if (minutes === null) localStorage.removeItem(key(hand));
    else if (choices.some(n => n === minutes)) localStorage.setItem(key(hand), String(minutes));
    else return false;
    return true;
  } catch { return false; }
}

export function statedMinutes(text: string): number | null {
  const raw = text.match(/(\d+|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*分钟/)?.[1];
  if (!raw) return null;
  const value = raw.replace(/两/g, "二").replace(/[一二三四五六七八九]/g, ch => String("一二三四五六七八九".indexOf(ch) + 1));
  const [tens, ones] = value.split("十");
  return ones === undefined ? Number(value) : Number(tens || 1) * 10 + Number(ones || 0);
}
