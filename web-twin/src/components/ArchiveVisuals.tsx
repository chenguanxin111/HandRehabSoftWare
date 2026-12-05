/**
 * P06 康复档案可视化组件：SVG 评分趋势折线图与 3D 动作回放弹窗。
 */

import { useEffect, useRef, useState } from "react";
import { Pause, Play, X } from "lucide-react";

import type { TrendPoint } from "../storage/localArchive";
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
  if (points.length === 0) {
    return (
      <div className="p6-trend-empty">
        完成训练结算后，这里将自动绘出你的康复评分进步曲线
      </div>
    );
  }

  const w = 310;
  const h = 118;
  const padX = 24;
  const padTop = 18;
  const padBot = 24;
  const plotW = w - padX * 2;
  const plotH = h - padTop - padBot;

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

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="p6-trend-svg" role="img" aria-label="评分趋势图">
      <defs>
        <linearGradient id="p6-area" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#1E6BFF" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#1E6BFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75, 1].map((g) => {
        const y = padTop + (1 - g) * plotH;
        return (
          <line
            key={g}
            x1={padX}
            y1={y}
            x2={w - padX}
            y2={y}
            stroke="#EEF2F6"
            strokeWidth="1"
          />
        );
      })}
      {areaPath && <path d={areaPath} fill="url(#p6-area)" />}
      {coords.length >= 2 && (
        <path
          d={linePath}
          fill="none"
          stroke="#1E6BFF"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {coords.map(({ x, y, pt }) => (
        <g key={pt.sessionId}>
          <circle
            cx={x}
            cy={y}
            r="4.2"
            fill="#FFFFFF"
            stroke="#1E6BFF"
            strokeWidth="2.4"
          />
          <text
            x={x}
            y={y - 9}
            textAnchor="middle"
            fill="#1E6BFF"
            fontSize="10"
            fontWeight="700"
          >
            {pt.score}
          </text>
          <text
            x={x}
            y={h - 6}
            textAnchor="middle"
            fill="#94A3B8"
            fontSize="10"
            fontWeight="600"
          >
            {pt.label}
          </text>
        </g>
      ))}
    </svg>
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
      : "right";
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
            <h3>{record.modeLabel} · 3D 动作回放</h3>
            <span>
              综合 {Math.round(record.assessment.overall)} 分 · {frames.length} 帧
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
