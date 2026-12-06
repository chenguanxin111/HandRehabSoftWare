/**
 * P05a AI 康复管家专用适老化组件：
 * - InteractiveHandModel：上部居中大尺寸左/右手交互式解剖模型，五指按红/黄/绿着色并标注全称与角度，点手指直接提问；
 * - WarmSoakTimer：内嵌在晨僵指南卡片里的 10 分钟温水热敷实时倒计时；
 * - FormattedSpeechText：把简洁 Markdown（加粗、编号条目）渲染为易读大字排版。
 */

import { useEffect, useId, useState } from "react";
import { Pause, Play, RotateCcw, Timer } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { speakText } from "../adapters/voiceBridge";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import { handLabelZh } from "../training/baselineStore";
import type { FingerStatus, TrainingHand } from "../types/protocol";

export interface FingerTileItem {
  index: number;
  name: string;
  romDeg: number | null;
  status: FingerStatus | "none";
}

interface JointPt {
  readonly x: number;
  readonly y: number;
}

interface FingerModelSpec {
  readonly index: number;
  readonly name: string;
  readonly path: string;
  readonly joints: readonly JointPt[];
  readonly tip: JointPt;
  /** 左手坐标系下的标签中心（右手自动水平镜像，文字保持正向）。 */
  readonly badge: JointPt;
}

const VB_W = 220;
const VB_H = 156;
const WRIST_CENTER: JointPt = { x: 110, y: 124 };

// 基于 HandIllustration 原坐标平移 (+54, +26) 至 220x156 画布居中
const HAND_FINGERS: readonly FingerModelSpec[] = [
  {
    index: 0,
    name: "拇指",
    path: "M85 111 C79 105, 71 96, 66 87 C63.4 82.2, 66.2 77.4, 71.0 78.8 C76.0 80.2, 83.0 88.5, 89.0 96.5 Z",
    joints: [
      { x: 86, y: 104 },
      { x: 77.5, y: 93.5 },
      { x: 70, y: 84 },
    ],
    tip: { x: 67, y: 82 },
    badge: { x: 34, y: 78 },
  },
  {
    index: 1,
    name: "食指",
    path: "M88.5 82.5 C86.2 70.5, 83.0 57.5, 82.0 49.0 C81.5 44.8, 84.4 42.2, 87.6 42.8 C90.8 43.4, 92.6 46.6, 93.4 51.2 C94.8 59.8, 96.6 71.2, 97.8 80.2 Z",
    joints: [
      { x: 93, y: 79.5 },
      { x: 89.8, y: 64.5 },
      { x: 87.3, y: 50.5 },
    ],
    tip: { x: 86.5, y: 44 },
    badge: { x: 52, y: 33 },
  },
  {
    index: 2,
    name: "中指",
    path: "M100.8 78.5 C100.4 64.2, 100.5 48.8, 101.0 39.8 C101.3 35.6, 104.2 33.2, 107.4 33.4 C110.6 33.6, 112.8 36.4, 112.8 40.6 C112.8 49.8, 112.3 64.8, 111.6 78.2 Z",
    joints: [
      { x: 106.4, y: 76.8 },
      { x: 106.6, y: 59.5 },
      { x: 106.8, y: 43.5 },
    ],
    tip: { x: 107, y: 34 },
    badge: { x: 110, y: 12 },
  },
  {
    index: 3,
    name: "无名指",
    path: "M114.8 79.5 C116.5 67.2, 119.4 53.6, 121.4 45.6 C122.4 41.6, 125.5 39.8, 128.4 41.0 C131.3 42.2, 132.5 45.4, 131.6 49.6 C129.8 58.0, 127.2 70.8, 125.0 82.4 Z",
    joints: [
      { x: 120.2, y: 79.2 },
      { x: 123.8, y: 63.8 },
      { x: 126.5, y: 49.2 },
    ],
    tip: { x: 127, y: 42 },
    badge: { x: 168, y: 33 },
  },
  {
    index: 4,
    name: "小指",
    path: "M127.8 86.5 C131.4 77.0, 136.0 66.4, 139.4 59.6 C141.2 56.0, 144.4 55.0, 147.0 56.6 C149.6 58.2, 150.0 61.6, 148.4 65.2 C145.2 72.6, 140.4 83.4, 136.8 92.8 Z",
    joints: [
      { x: 132.6, y: 87.5 },
      { x: 138.4, y: 75.0 },
      { x: 143.2, y: 64.0 },
    ],
    tip: { x: 145, y: 58 },
    badge: { x: 185, y: 64 },
  },
];

const STATUS_PALETTE: Record<
  FingerStatus | "none",
  {
    fillTop: string;
    fillBot: string;
    stroke: string;
    badgeBg: string;
    badgeBorder: string;
    badgeText: string;
  }
> = {
  red: {
    fillTop: "#FEE2E2",
    fillBot: "#FCA5A5",
    stroke: "#EF4444",
    badgeBg: "#FEF2F2",
    badgeBorder: "#F87171",
    badgeText: "#B91C1C",
  },
  yellow: {
    fillTop: "#FEF3C7",
    fillBot: "#FCD34D",
    stroke: "#F59E0B",
    badgeBg: "#FFFBEB",
    badgeBorder: "#FBBF24",
    badgeText: "#B45309",
  },
  green: {
    fillTop: "#DCFCE7",
    fillBot: "#86EFAC",
    stroke: "#10B981",
    badgeBg: "#F0FDF4",
    badgeBorder: "#34D399",
    badgeText: "#15803D",
  },
  none: {
    fillTop: "#DBEAFE",
    fillBot: "#BFDBFE",
    stroke: "#3B82F6",
    badgeBg: "#EFF6FF",
    badgeBorder: "#93C5FD",
    badgeText: "#1D4ED8",
  },
};

/** 上部居中大尺寸左/右手状态模型：五指按红/黄/绿着色并标注全称与角度，点手指即可提问。 */
export function InteractiveHandModel({
  hand,
  fingers,
  disabled,
  onSelectFinger,
  onGoAssess,
}: {
  hand: TrainingHand;
  fingers: readonly FingerTileItem[];
  disabled?: boolean;
  onSelectFinger: (finger: FingerTileItem) => void;
  onGoAssess?: () => void;
}) {
  const uid = useId().replace(/:/g, "");
  const isRight = hand === "right";
  const handZh = handLabelZh(hand);
  const hasData = fingers.some((f) => f.status !== "none");
  const mx = (x: number) => (isRight ? VB_W - x : x);

  return (
    <section
      className="p5a-hand-stage"
      aria-label={`${handZh}五指状态模型，点击手指可直接提问`}
    >
      <div className="p5a-hand-stage-head">
        <strong>{handZh}五指状态 · 点手指直接问</strong>
        {!hasData && onGoAssess && (
          <button
            type="button"
            className="p5a-finger-assess-link"
            onClick={onGoAssess}
          >
            去评估
          </button>
        )}
      </div>

      <svg
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        className="p5a-hand-svg"
        role="img"
        aria-label={`${handZh}手部模型`}
      >
        <defs>
          <radialGradient id={`hm-halo-${uid}`} cx="50%" cy="56%" r="48%">
            <stop offset="0%" stopColor="#3B82F6" stopOpacity="0.14" />
            <stop offset="72%" stopColor="#60A5FA" stopOpacity="0.04" />
            <stop offset="100%" stopColor="#60A5FA" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={`hm-palm-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#EFF6FF" />
            <stop offset="55%" stopColor="#DBEAFE" />
            <stop offset="100%" stopColor="#BFDBFE" />
          </linearGradient>
          {(["red", "yellow", "green", "none"] as const).map((st) => (
            <linearGradient
              key={st}
              id={`hm-f-${st}-${uid}`}
              x1="0%"
              y1="0%"
              x2="0%"
              y2="100%"
            >
              <stop offset="0%" stopColor={STATUS_PALETTE[st].fillTop} />
              <stop offset="100%" stopColor={STATUS_PALETTE[st].fillBot} />
            </linearGradient>
          ))}
        </defs>

        {/* 背景柔光与数字孪生扫描刻度环 */}
        <circle cx="110" cy="90" r="56" fill={`url(#hm-halo-${uid})`} />
        <circle
          cx="110"
          cy="90"
          r="50"
          fill="none"
          stroke="#BFDBFE"
          strokeWidth="1"
          strokeDasharray="3 4"
          opacity="0.7"
        />

        {/* 解剖手掌与五指（右手水平镜像，保持解剖准确） */}
        <g transform={isRight ? `translate(${VB_W}, 0) scale(-1, 1)` : undefined}>
          {HAND_FINGERS.map((spec) => {
            const tile = fingers[spec.index];
            const st = tile?.status ?? "none";
            const pal = STATUS_PALETTE[st];
            const isAlert = st === "red" || st === "yellow";
            return (
              <path
                key={spec.index}
                d={spec.path}
                fill={`url(#hm-f-${st}-${uid})`}
                stroke={pal.stroke}
                strokeWidth={isAlert ? 2.0 : 1.5}
                strokeLinejoin="round"
                className={disabled ? undefined : "p5a-hand-finger-hit"}
                onClick={() => !disabled && tile && onSelectFinger(tile)}
              />
            );
          })}

          {/* 完整手掌与腕部轮廓 */}
          <path
            d="M88 81 C98 76, 116 76, 128 82 C135 85.5, 139 91, 138.5 100 C138 110.5, 133.5 122, 127.5 129.5 C125.5 132, 124.5 135, 124.5 139.5 C124.5 141.2, 123 142.5, 121 142.5 L99 142.5 C97 142.5, 95.5 141.2, 95.5 139.5 C95.5 135, 94.5 132, 92.2 129 C85.5 120.5, 82.5 110.5, 83.5 99 C84.2 90.5, 85 84, 88 81 Z"
            fill={`url(#hm-palm-${uid})`}
            stroke="#60A5FA"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />

          {/* 掌心纹路 */}
          <path
            d="M91 104 C100 99, 116 99, 128 105"
            fill="none"
            stroke="#60A5FA"
            strokeWidth="1.2"
            strokeLinecap="round"
            opacity="0.5"
          />

          {/* 运动学骨架与节点 */}
          {HAND_FINGERS.map((spec) => {
            const tile = fingers[spec.index];
            const st = tile?.status ?? "none";
            const pal = STATUS_PALETTE[st];
            const isAlert = st === "red" || st === "yellow";
            const [mcp, pip, dip] = spec.joints;
            return (
              <g key={`sk-${spec.index}`} pointerEvents="none">
                <path
                  d={`M${WRIST_CENTER.x} ${WRIST_CENTER.y} L${mcp.x} ${mcp.y} L${pip.x} ${pip.y} L${dip.x} ${dip.y}`}
                  fill="none"
                  stroke={pal.stroke}
                  strokeWidth={isAlert ? 1.5 : 1.05}
                  strokeLinecap="round"
                  opacity={isAlert ? 0.85 : 0.45}
                />
                {spec.joints.map((pt, jIdx) => (
                  <g key={jIdx}>
                    {isAlert && jIdx === 2 && (
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={6.0}
                        fill={pal.stroke}
                        opacity="0.2"
                      />
                    )}
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isAlert ? 2.7 : 2.1}
                      fill="#FFFFFF"
                      stroke={pal.stroke}
                      strokeWidth={1.65}
                    />
                  </g>
                ))}
              </g>
            );
          })}

          {/* 腕心传感点 */}
          <circle cx={WRIST_CENTER.x} cy={WRIST_CENTER.y} r="5.2" fill="#1E6BFF" opacity="0.14" />
          <circle
            cx={WRIST_CENTER.x}
            cy={WRIST_CENTER.y}
            r="2.8"
            fill="#FFFFFF"
            stroke="#1E6BFF"
            strokeWidth="1.7"
          />
        </g>

        {/* 正向全称手指角度徽章与大触控热区 */}
        {HAND_FINGERS.map((spec) => {
          const tile = fingers[spec.index];
          const st = tile?.status ?? "none";
          const pal = STATUS_PALETTE[st];
          const bx = mx(spec.badge.x);
          const by = spec.badge.y;
          const tx = mx(spec.tip.x);
          const ty = spec.tip.y;
          const hasDeg = Boolean(tile && tile.romDeg !== null);
          const label = hasDeg
            ? `${spec.name} ${Math.round(tile!.romDeg!)}°`
            : spec.name;
          const pillW = hasDeg ? (spec.name.length >= 3 ? 64 : 56) : spec.name.length >= 3 ? 44 : 36;
          const pillH = 20;

          return (
            <g
              key={`badge-${spec.index}`}
              className={disabled ? undefined : "p5a-hand-badge-hit"}
              role="button"
              tabIndex={disabled ? -1 : 0}
              aria-label={`${handZh}${spec.name}，${label}，点击提问`}
              onClick={() => !disabled && tile && onSelectFinger(tile)}
              onKeyDown={(e) => {
                if (!disabled && tile && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  onSelectFinger(tile);
                }
              }}
            >
              <line
                x1={tx}
                y1={ty}
                x2={bx}
                y2={by}
                stroke={pal.badgeBorder}
                strokeWidth="1.2"
                strokeDasharray="2.5 2.5"
                opacity="0.8"
              />
              <circle cx={bx} cy={by} r="19" fill="transparent" />
              <rect
                x={bx - pillW / 2}
                y={by - pillH / 2}
                width={pillW}
                height={pillH}
                rx="10"
                fill={pal.badgeBg}
                stroke={pal.badgeBorder}
                strokeWidth="1.3"
              />
              <text
                x={bx}
                y={by + 3.6}
                textAnchor="middle"
                fill={pal.badgeText}
                fontSize="10.2"
                fontWeight="800"
              >
                {label}
              </text>
            </g>
          );
        })}
      </svg>
    </section>
  );
}

/** 嵌入晨僵热敷指南卡内的实时倒计时小组件（默认 10 分钟）。 */
export function WarmSoakTimer({ minutes = 10 }: { minutes?: number }) {
  const totalSec = Math.max(60, Math.round(minutes * 60));
  const [remaining, setRemaining] = useState(totalSec);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      setRemaining((prev) => {
        if (prev <= 1) {
          setRunning(false);
          setDone(true);
          speakText(
            `${minutes}分钟温水热敷完成了，请用毛巾轻轻擦干手，再开始舒缓训练吧`
          );
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [running, minutes]);

  const mm = String(Math.floor(remaining / 60)).padStart(2, "0");
  const ss = String(remaining % 60).padStart(2, "0");
  const pct = Math.round(((totalSec - remaining) / totalSec) * 100);

  return (
    <div className="p5a-soak-timer" aria-label="温水热敷倒计时">
      <div className="p5a-soak-top">
        <span className="p5a-soak-label">
          <Timer size={15} />
          {done ? "热敷已完成，擦干准备训练" : "温水热敷计时器"}
        </span>
        <strong className="p5a-soak-clock">
          {mm}:{ss}
        </strong>
      </div>
      <div className="p5a-soak-track" aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
      </div>
      <div className="p5a-soak-actions">
        <button
          type="button"
          className="p5a-soak-btn is-primary"
          onClick={() => {
            if (done) {
              setRemaining(totalSec);
              setDone(false);
              setRunning(true);
            } else {
              setRunning((v) => !v);
            }
          }}
        >
          {running ? <Pause size={15} /> : <Play size={15} />}
          {running
            ? "暂停计时"
            : done
              ? "再敷一次"
              : remaining < totalSec
                ? "继续计时"
                : `开始 ${minutes} 分钟热敷`}
        </button>
        {(running || remaining < totalSec) && (
          <button
            type="button"
            className="p5a-soak-btn"
            onClick={() => {
              setRunning(false);
              setDone(false);
              setRemaining(totalSec);
            }}
          >
            <RotateCcw size={15} />
            重置
          </button>
        )}
      </div>
    </div>
  );
}

/** 完整 GFM Markdown 渲染器（支持表格、标题、列表、加粗、引用、代码块，表格自动横向可滚动）。 */
export function FormattedSpeechText({ text }: { text: string }) {
  return (
    <div className="p5a-md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          table: ({ children }) => (
            <div className="p5a-md-table-wrap">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

export function buildFingerTiles(
  fingerRom?: readonly number[] | null,
  fingerStatus?: readonly FingerStatus[] | null
): FingerTileItem[] {
  return FINGER_NAMES_ZH.map((name, index) => ({
    index,
    name,
    romDeg:
      fingerRom && typeof fingerRom[index] === "number" ? fingerRom[index] : null,
    status: fingerStatus?.[index] ?? "none",
  }));
}
