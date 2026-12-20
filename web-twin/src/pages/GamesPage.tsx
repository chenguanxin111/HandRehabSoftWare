import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ChartNoAxesCombined } from "lucide-react";
import { goBack, navigate } from "../app/routes";
import {
  collectGames,
  gameCatalog,
  gameStats,
  gameDuration,
  type GameId,
} from "../storage/gameActivity";
import { loadSessionRecords } from "../storage/localArchive";
import type { TrainingHand } from "../types/protocol";
import { handLabelZh } from "../training/baselineStore";
import "../styles/games-hub.css";

function Illustration({ game }: { game: GameId }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 120 92">
      {game === "tennis" ? (
        <>
          <circle cx="59" cy="46" r="43" fill="#e1f0ff" />
          <path fill="#175f99" d="M8 57 72 39l41 20v5L53 84 8 63Z" />
          <path
            fill="#579cdd"
            stroke="white"
            strokeWidth="1.5"
            d="M8 57 72 39l41 20-60 20Z"
          />
          <path d="M30 68 93 49" stroke="white" strokeWidth="1.5" />
          <path d="m39 48 43 21v-12l-43-21Z" fill="#164468" stroke="#fbffff" />
          <g transform="rotate(38 72 29)">
            <rect x="67" y="36" width="10" height="33" rx="2" fill="#e9ad6e" />
            <ellipse cx="70" cy="30" rx="18" ry="22" fill="#983645" />
            <ellipse
              cx="73"
              cy="27"
              rx="18"
              ry="22"
              stroke="#ffe8a8"
              strokeWidth="2"
              fill="#ef5947"
            />
          </g>
          <circle cx="31" cy="28" r="7" fill="#ffb73b" />
          <circle cx="29" cy="26" r="2" fill="#fff2b2" />
        </>
      ) : game === "orchard" ? (
        <>
          <circle cx="59" cy="46" r="43" fill="#e2f4dc" />
          <path d="M19 41Q61 57 105 38L93 78Q63 89 30 78Z" fill="#b57539" />
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <path
              key={i}
              d={`M${27 + i * 13} 44l${8 - 3 * i} 37`}
              stroke="#e9b767"
              strokeWidth="9"
            />
          ))}
          {[
            [36, 36, 0],
            [80, 34, 15],
            [57, 51, -10],
          ].map(([x, y, r], i) => (
            <g key={i} transform={`translate(${x} ${y}) rotate(${r})`}>
              <path
                d="M0 -10C-28 -26-21 25 0 17C17 25 28 -24 0 -10"
                fill={i === 1 ? "#f68a3a" : "#e54938"}
              />
              <path
                d="M0 -10Q-1 -17 3 -22"
                stroke="#714126"
                strokeWidth="3"
                fill="none"
              />
              <path d="M0 -14Q-17 -10-16 -25Q-5 -27 0 -14" fill="#3f9658" />
              <path
                d="M-13 0Q-11 -5-8 -5"
                fill="none"
                strokeWidth="3"
                strokeLinecap="round"
                stroke="#ffb69c"
              />
            </g>
          ))}
          <path
            d="M17 46Q56 64 106 45"
            fill="none"
            stroke="#eeb05a"
            strokeLinecap="round"
            strokeWidth="9"
          />
        </>
      ) : (
        <>
          <circle cx="59" cy="46" r="43" fill="#eae8fa" />
          <g transform="rotate(-10 60 48)">
            <rect x="15" y="28" width="90" height="45" rx="4" fill="#434479" />
            {Array.from({ length: 7 }, (_, i) => (
              <rect
                x={19 + i * 12}
                y="37"
                rx="1"
                width="11"
                height="32"
                fill="white"
                key={i}
              />
            ))}
            {[0, 1, 3, 4, 5].map((i) => (
              <rect
                key={i}
                x={27 + i * 12}
                y="36"
                width="7"
                height="19"
                fill="#24234d"
              />
            ))}
            <path
              d="M38 18V5l16 3v6l-13-3v8q-7 8-11 2q-1-5 8-3"
              fill="#896ad7"
            />
          </g>
        </>
      )}
    </svg>
  );
}

export function GameStats({ stats }: { stats: ReturnType<typeof gameStats> }) {
  const max = Math.max(1, ...stats.week.map((d) => d.count));
  return (
    <div className="fun-stats">
      <div className="fun-metrics">
        <div>
          <strong>{stats.rounds.length}</strong>累计局数
        </div>
        <div>
          <strong>{gameDuration(stats.seconds)}</strong>练习时长
        </div>
        <div>
          <strong>{stats.days}</strong>活跃天数
        </div>
      </div>
      <div className="fun-week" aria-label="近七天游戏局数">
        {stats.week.map((day, i) => (
          <div key={day.label} aria-label={day.label + "，" + day.count + "局"}>
            <small>{day.count || ""}</small>
            <i style={{ height: 3 + (day.count / max) * 28 }} />
            <span>{i === 6 ? "今天" : day.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function GamesPage({
  hand,
  onHand,
}: {
  hand: TrainingHand;
  onHand: (h: TrainingHand) => void;
}) {
  const [records, setRecords] = useState(loadSessionRecords);
  useEffect(() => {
    const refresh = () => setRecords(loadSessionRecords());
    window.addEventListener("handrehab-archive-change", refresh);
    return () =>
      window.removeEventListener("handrehab-archive-change", refresh);
  }, []);
  const stats = gameStats(collectGames(records), hand);
  return (
    <main className="fun-page">
      <header>
        <button aria-label="返回" onClick={() => goBack("/train")}>
          <ChevronLeft />
        </button>
        <h1>趣味游戏</h1>
        {(["left", "right"] as const).map((h) => (
          <button
            key={h}
            aria-pressed={hand === h}
            onClick={() => {
              if (h !== hand) {
                onHand(h);
                navigate("/games?hand=" + h, { replace: true });
              }
            }}
          >
            {handLabelZh(h)}
          </button>
        ))}
      </header>
      <div className="fun-content">
        <div className="fun-stats-head">
          <h2>游戏记录</h2>
          <button onClick={() => navigate("/archive?mode=games&hand=" + hand)}>
            <ChartNoAxesCombined size={16} />
            查看详情
          </button>
        </div>
        {stats.rounds.length > 0 ? (
          <GameStats stats={stats} />
        ) : (
          <p className="fun-empty">
            保存第一局后，在这里查看所有游戏的练习时长和近七天记录。
          </p>
        )}
        <h2>选个游戏</h2>
        {gameCatalog.map((g) => (
          <button
            className="fun-option"
            key={g.id}
            disabled={!g.route}
            onClick={() => g.route && navigate(g.route + "?hand=" + hand)}
          >
            <Illustration game={g.id} />
            <span>
              <strong>{g.name}</strong>
              <small>{g.action}</small>
            </span>
            {g.route ? <ChevronRight size={21} /> : <small>筹备中</small>}
          </button>
        ))}
      </div>
    </main>
  );
}
