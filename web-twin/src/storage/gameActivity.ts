import { type LocalSessionRecord, type TrainingHand } from "../types/protocol";
import { levels } from "../games/tableTennis/tableTennisEngine";
import type { TennisRound } from "./tennisRounds";
import { tennisRounds } from "./localArchive";

export const gameCatalog = [
  {
    id: "orchard",
    name: "果园丰收",
    action: "移掌 · 握拳 · 松开",
    route: "/game",
  },
  {
    id: "tennis",
    name: "掌控乒乓",
    action: "移动球拍 · 张掌回球",
    route: "/table-tennis",
  },
  { id: "piano", name: "指尖钢琴", action: "分指控制 · 节奏练习", route: null },
] as const;
export type GameId = (typeof gameCatalog)[number]["id"];
export interface GameActivity {
  id: string;
  game: GameId;
  hand: TrainingHand;
  at: number;
  seconds: number;
  detail: string;
  record?: LocalSessionRecord;
  synced: boolean;
}

// All games contribute one session and its actual duration. Their native
// scores are deliberately confined to the round details.
export function collectGames(
  records: readonly LocalSessionRecord[],
  tennis: readonly TennisRound[] = tennisRounds(),
) {
  const games = new Map<string, GameActivity>();
  for (const r of records) {
    if (
      r.mode !== "game_orchard" ||
      r.assessment.dataHonesty.sourcesUsed.includes("mock_glove")
    )
      continue;
    games.set(r.sessionId, {
      id: r.sessionId,
      game: "orchard",
      hand: r.handedness,
      at: r.createdAt,
      seconds: r.assessment.durationSec,
      detail: "收获 " + r.completedReps + " / " + r.targetReps + " 个苹果",
      record: r,
      synced: r.assessment.syncStatus === "synced",
    });
  }
  for (const t of tennis) {
    const id = t.sessionId ?? "tennis-" + t.hand + "-" + t.at;
    const c = t.counts;
    if (
      !c ||
      !(t.activeMs > 0) ||
      !levels[t.difficulty] ||
      !(c.good + c.net + c.out + c.miss > 0)
    )
      continue;
    games.set(id, {
      id,
      game: "tennis",
      synced: !!t.synced,
      hand: t.hand,
      at: t.at,
      seconds: t.activeMs / 1000,
      detail:
        levels[t.difficulty].label +
        " · " +
        (t.landing === "fixed" ? "固定" : "随机") +
        "落点 · 好球 " +
        c.good +
        " · 下网 " +
        c.net +
        " · 出界 " +
        c.out +
        " · 漏接 " +
        c.miss,
    });
  }
  return Array.from(games.values()).sort((a, b) => b.at - a.at);
}
function localDay(at: number) {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
export function gameStats(
  games: readonly GameActivity[],
  hand: TrainingHand | "all",
  now = Date.now(),
) {
  const rounds = games.filter((g) => hand === "all" || g.hand === hand);
  const days = new Map<number, number>();
  let seconds = 0;
  for (const r of rounds) {
    const day = localDay(r.at);
    days.set(day, (days.get(day) ?? 0) + 1);
    seconds += r.seconds;
  }
  const week = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now);
    d.setDate(d.getDate() - 6 + i);
    return {
      label: d.getMonth() + 1 + "/" + d.getDate(),
      count: days.get(localDay(d.getTime())) ?? 0,
    };
  });
  return { rounds, seconds, days: days.size, week, today: week[6].count };
}
export function gameDuration(sec: number) {
  const total = Math.round(sec);
  return total < 60
    ? total + " 秒"
    : Math.floor(total / 60) +
        " 分" +
        (total % 60 ? " " + (total % 60) + " 秒" : "");
}
