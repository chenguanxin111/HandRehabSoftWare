/**
 * P06 康复档案可视化组件：SVG 评分趋势折线图与 3D 动作回放弹窗。
 */

import { useEffect, useRef, useState } from "react";
import { Pause, Play, X } from "lucide-react";

import type { TrendPoint } from "../storage/localArchive";
import { handLabelZh } from "../training/baselineStore";
import { TwinSceneCanvas } from "../twin/TwinSceneCanvas";
import { createNeutralAngles15 } from "../twin/handKinematics";
import type {
  FingerStatus,
  HandStateFrame,
  LocalSessionRecord,
} from "../types/protocol";

const REPLAY_SPEEDS = [0.5, 1, 2] as const;

function fallbackReplayFrame(): HandStateFrame {
  return {
    v: 1,
    type: "hand_frame",
    ts: 0,
    seq: 0,
    sessionId: null,
    source: "vision_rear",
    handedness: "right",
    confidence: 1,
    angles15: createNeutralAngles15(),
    palmQuat: [0, 0, 0, 1],
    wristPos: [0, 0, 0],
    landmarks21: null,
    tension5: null,
    imu: null,
  };
}

export function TrendLineChart({ points }: { points: readonly TrendPoint[] }) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // 每次记录数或时间范围变化时自动滚至最右侧（最新一次训练），向左滑动即可查看更早与多日记录
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollLeft = el.scrollWidth;
  }, [points.length]);

  if (points.length === 0) {
    return (
      <div className="p6-trend-empty">
        完成训练结算后，这里将自动绘出你的康复评分进步曲线
      </div>
    );
  }

  const h = 144;
  const padTop = 22;
  const padBot = 38;
  const plotH = h - padTop - padBot;
  const padX = 28;
  const stepX = 56;
  const minW = 264;
  const w =
    points.length <= 1
      ? minW
      : Math.max(minW, padX * 2 + (points.length - 1) * stepX);
  const plotW = w - padX * 2;
  const scrollable = points.length >= 5;

  const coords = points.map((pt, idx) => {
    const x =
      points.length === 1
        ? w / 2
        : padX + (idx / (points.length - 1)) * plotW;
    const normY = Math.max(0, Math.min(1, pt.score / 100));
    const y = padTop + (1 - normY) * plotH;
    return { x, y, pt };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? "M" : "L"}${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(" ");
  const areaPath =
    coords.length >= 2
      ? `${linePath} L${coords[coords.length - 1].x.toFixed(1)} ${(h - padBot).toFixed(1)} L${coords[0].x.toFixed(1)} ${(h - padBot).toFixed(1)} Z`
      : "";

  const activePoint =
    points.find((p) => p.sessionId === selectedId) ?? points[points.length - 1];
  const yTicks = [100, 75, 50, 25] as const;

  return (
    <div className="p6-trend-wrap">
      <div className="p6-trend-meta">
        <span className="p6-trend-selected">
          {activePoint.dateLabel} {activePoint.timeLabel} ·{" "}
          {handLabelZh(activePoint.handedness)} · {activePoint.modeLabel} ·{" "}
          <strong>{activePoint.score} 分</strong>
        </span>
        {scrollable && (
          <span className="p6-trend-swipe">左右滑动 · 共 {points.length} 次</span>
        )}
      </div>

      <div className="p6-trend-frame">
        {/* 左侧固定 Y 轴刻度，横向滚动时保持对齐可读 */}
        <svg
          width="30"
          height={h}
          viewBox={`0 0 30 ${h}`}
          className="p6-trend-yaxis"
          aria-hidden="true"
        >
          {yTicks.map((val) => {
            const y = padTop + (1 - val / 100) * plotH;
            return (
              <text
                key={val}
                x="26"
                y={y + 3.5}
                textAnchor="end"
                fill="#94A3B8"
                fontSize="10"
                fontWeight="600"
              >
                {val}
              </text>
            );
          })}
        </svg>

        {/* 横向可滚动折线区（单日多次 & 多日连续查看） */}
        <div
          ref={scrollRef}
          className="p6-trend-scroll"
          aria-label="康复评分趋势横滚图"
        >
          <svg
            width={w}
            height={h}
            viewBox={`0 0 ${w} ${h}`}
            className="p6-trend-svg"
            role="img"
            aria-label="评分趋势图"
          >
            <defs>
              <linearGradient id="p6-area" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#1E6BFF" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#1E6BFF" stopOpacity="0" />
              </linearGradient>
            </defs>

            {/* 水平参考网格线 */}
            {yTicks.map((val) => {
              const y = padTop + (1 - val / 100) * plotH;
              return (
                <line
                  key={val}
                  x1={0}
                  y1={y}
                  x2={w}
                  y2={y}
                  stroke="#EEF2F6"
                  strokeWidth="1"
                />
              );
            })}
            <line
              x1={0}
              y1={h - padBot}
              x2={w}
              y2={h - padBot}
              stroke="#E2E8F0"
              strokeWidth="1"
            />

            {/* 跨日虚线分隔：清晰区分多日记录与同日多次记录 */}
            {coords.map((c, idx) => {
              if (idx === 0) return null;
              const prev = coords[idx - 1];
              if (prev.pt.dateLabel === c.pt.dateLabel) return null;
              const divX = (prev.x + c.x) / 2;
              return (
                <line
                  key={`day-${c.pt.sessionId}`}
                  x1={divX}
                  y1={padTop - 4}
                  x2={divX}
                  y2={h - padBot + 4}
                  stroke="#CBD5E1"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
              );
            })}

            {areaPath && <path d={areaPath} fill="url(#p6-area)" />}
            {coords.length >= 2 && (
              <path
                d={linePath}
                fill="none"
                stroke="#1E6BFF"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {coords.map(({ x, y, pt }) => {
              const isSelected = activePoint.sessionId === pt.sessionId;
              return (
                <g
                  key={pt.sessionId}
                  className="p6-trend-node"
                  onClick={() => setSelectedId(pt.sessionId)}
                >
                  {/* 扩大触控热区，便于手指点选任意节点 */}
                  <rect
                    x={x - 22}
                    y={padTop - 14}
                    width={44}
                    height={h - padTop + 14}
                    fill="transparent"
                  />
                  {isSelected && (
                    <circle
                      cx={x}
                      cy={y}
                      r="8.5"
                      fill="rgba(30, 107, 255, 0.14)"
                    />
                  )}
                  <circle
                    cx={x}
                    cy={y}
                    r={isSelected ? 4.8 : 4.1}
                    fill={isSelected ? "#1E6BFF" : "#FFFFFF"}
                    stroke="#1E6BFF"
                    strokeWidth="2.4"
                  />
                  <text
                    x={x}
                    y={y - 10}
                    textAnchor="middle"
                    fill="#1E6BFF"
                    fontSize="11"
                    fontWeight="800"
                  >
                    {pt.score}
                  </text>
                  {/* 横轴双行时间标签：第一行 MM/DD，第二行 HH:mm */}
                  <text
                    x={x}
                    y={h - 20}
                    textAnchor="middle"
                    fill={isSelected ? "#0F172A" : "#64748B"}
                    fontSize="10"
                    fontWeight={isSelected ? "700" : "600"}
                  >
                    {pt.dateLabel}
                  </text>
                  <text
                    x={x}
                    y={h - 7}
                    textAnchor="middle"
                    fill={isSelected ? "#1E6BFF" : "#94A3B8"}
                    fontSize="9.5"
                    fontWeight="600"
                  >
                    {pt.timeLabel}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    </div>
  );
}

/** 精简版 3D 动作回放弹窗（复用 TwinSceneCanvas，全离线读取 IndexedDB 录制帧）。 */
export function SessionReplayModal({
  record,
  frames,
  onClose,
}: {
  record: LocalSessionRecord;
  frames: readonly HandStateFrame[];
  onClose: () => void;
}) {
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState<number>(1);
  const [index, setIndex] = useState(0);
  const liveFrameRef = useRef<HandStateFrame>(
    frames[0] ?? fallbackReplayFrame()
  );

  useEffect(() => {
    const safeIdx = Math.max(0, Math.min(frames.length - 1, index));
    liveFrameRef.current = frames[safeIdx] ?? fallbackReplayFrame();
  }, [frames, index]);

  useEffect(() => {
    if (!playing || frames.length <= 1) return undefined;
    const avgStepMs =
      frames.length >= 2
        ? Math.max(
            20,
            Math.min(
              100,
              (frames[frames.length - 1].ts - frames[0].ts) / (frames.length - 1)
            )
          )
        : 60;
    const intervalMs = Math.max(16, Math.round(avgStepMs / speed));
    const timer = window.setInterval(() => {
      setIndex((cur) => (cur + 1) % frames.length);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [playing, speed, frames]);

  const activeFrame = frames[Math.min(index, frames.length - 1)] ?? frames[0];
  const handedness =
    activeFrame?.handedness === "left" || activeFrame?.handedness === "right"
      ? activeFrame.handedness
      : record.handedness;
  const fingerStatus = record.assessment.fingerStatus as readonly [
    FingerStatus,
    FingerStatus,
    FingerStatus,
    FingerStatus,
    FingerStatus,
  ];

  return (
    <div
      className="replay-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="3D 动作回放"
    >
      <div className="replay-modal">
        <header className="replay-modal-head">
          <div>
            <h3>
              {handLabelZh(record.handedness)} · {record.modeLabel} · 3D 回放
            </h3>
            <span>
              {record.mode === "twin_single_finger" ? record.completedReps + " 次" : "综合 " + Math.round(record.assessment.overall) + " 分"} · {frames.length} 帧
            </span>
          </div>
          <button
            type="button"
            className="p2-iconbtn"
            aria-label="关闭回放"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </header>

        <div className="replay-modal-stage">
          <div className="p2-aura" aria-hidden="true" />
          <div className="p2-base" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <TwinSceneCanvas
            frameRef={liveFrameRef}
            handedness={handedness}
            fingerStatus={fingerStatus}
            ghostVisible={false}
            ghostTargetAngles={activeFrame.angles15}
            immersive
          />
        </div>

        <div className="replay-modal-controls">
          <input
            type="range"
            min={0}
            max={Math.max(0, frames.length - 1)}
            value={index}
            onChange={(e) => {
              setPlaying(false);
              setIndex(Number(e.target.value));
            }}
            className="replay-modal-slider"
            aria-label="回放进度"
          />
          <div className="replay-modal-bar">
            <button
              type="button"
              className="p2-iconbtn is-on"
              aria-label={playing ? "暂停" : "播放"}
              onClick={() => setPlaying((p) => !p)}
            >
              {playing ? <Pause size={18} /> : <Play size={18} />}
            </button>
            <span className="replay-modal-count">
              {index + 1} / {frames.length} 帧
            </span>
            <div className="replay-modal-speeds">
              {REPLAY_SPEEDS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  className={speed === sp ? "is-active" : ""}
                  onClick={() => setSpeed(sp)}
                >
                  {sp}x
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
