import { getActiveUserId, scopedStorageKey } from "./authStore";
import type { LocalSessionRecord, TrainingHand } from "../types/protocol";
import type {
  Difficulty,
  Landing,
  Shot,
} from "../games/tableTennis/tableTennisEngine";

export interface TennisResult {
  difficulty: Difficulty;
  landing: Landing;
  counts: Record<Shot, number>;
  activeMs: number;
}
export interface TennisRound extends TennisResult {
  at: number;
  hand: TrainingHand;
  sessionId?: string;
  synced?: boolean;
}
export interface TennisSession {
  sessionId: string;
  createdAt: number;
  handedness: TrainingHand;
  mode: "game_table_tennis";
  completedReps: number;
  targetReps: 5;
  game: TennisResult;
  syncStatus: "local_only" | "synced";
  hasReplay: false;
  frameCount: 0;
}
export type ArchiveEntry = LocalSessionRecord | TennisSession;
export const isTennis = (r: ArchiveEntry): r is TennisSession =>
  r.mode === "game_table_tennis";
export const isSynced = (r: ArchiveEntry) =>
  (isTennis(r) ? r.syncStatus : r.assessment.syncStatus) === "synced";
export const roundsKey = () => scopedStorageKey("handrehab.tennis.rounds.v1");

export function tennisSession(t: TennisRound): TennisSession {
  const { hand, at, counts, difficulty, landing, activeMs } = t;
  const nums = [counts.good, counts.net, counts.out, counts.miss];
  const played = nums.reduce((a, b) => a + b, 0);
  if (
    !Number.isSafeInteger(at) ||
    at < 0 ||
    !["left", "right"].includes(hand) ||
    !["easy", "normal", "hard"].includes(difficulty) ||
    !["fixed", "random"].includes(landing) ||
    !Number.isFinite(activeMs) ||
    activeMs <= 0 ||
    nums.some((n) => !Number.isInteger(n) || n < 0) ||
    played < 1 ||
    played > 5
  )
    throw new Error("invalid_tennis_result");
  return {
    sessionId:
      t.sessionId ?? "tennis-" + getActiveUserId() + "-" + hand + "-" + at,
    createdAt: at,
    handedness: hand,
    mode: "game_table_tennis",
    completedReps: played,
    targetReps: 5,
    game: { difficulty, landing, counts, activeMs },
    syncStatus: t.synced ? "synced" : "local_only",
    hasReplay: false,
    frameCount: 0,
  };
}
