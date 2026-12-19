/**
 * G71 `ProgressTrend`: honest comparability-aware trend display.
 * - Renders inline SVG chart ONLY when `comparability === "comparable"` and `points.length >= 2`.
 * - For `empty`, `simulation`, `insufficient`, `incomparable`: renders honest notice with
 *   ZERO chart line, ZERO fake score, and ZERO health color band.
 */

import { AlertTriangle, BarChart3, Info, Sparkles } from "lucide-react";

import type { ProgressTrendProps, TrendComparability } from "./reportTypes";
import "./report.css";

function getComparabilityMeta(c: TrendComparability): {
  label: string;
  tone: "ok" | "neutral" | "warn" | "sim";
  fallbackReason: string;
} {
  switch (c) {
    case "comparable":
      return { label: "同口径可比", tone: "ok", fallbackReason: "" };
    case "empty":
      return {
        label: "暂无记录",
        tone: "neutral",
        fallbackReason: "还没有可展示的历史记录，不会绘制趋势图或默认分数。",
      };
    case "simulation":
      return {
        label: "仿真样本",
        tone: "sim",
        fallbackReason: "仿真或预览数据已与个人档案隔离，不生成个人趋势曲线。",
      };
    case "insufficient":
      return {
        label: "数据不足",
        tone: "warn",
        fallbackReason: "当前有效记录少于 2 次，暂不绘制趋势对比。",
      };
    case "incomparable":
      return {
        label: "条件不可比",
        tone: "warn",
        fallbackReason: "历史记录的手别、任务或采集条件不同，不可直接连线比较。",
      };
  }
}

export function ProgressTrend({ data }: ProgressTrendProps) {
  const meta = getComparabilityMeta(data.comparability);
  const showChart =
    data.comparability === "comparable" && data.points.length >= 2;

  // SVG 坐标计算（仅在同口径可比且 >=2 个有效点时绘制）
  const chartW = 310;
  const chartH = 128;
  const padX = 28;
  const padTop = 20;
  const padBottom = 26;
  const innerW = chartW - padX * 2;
  const innerH = chartH - padTop - padBottom;

  const vals = data.points.map((p) => p.value);
  const minVal = showChart ? Math.min(...vals) : 0;
  const maxVal = showChart ? Math.max(...vals) : 1;
  const span = Math.max(1, maxVal - minVal);
  const yMin = Math.max(0, minVal - span * 0.25);
  const yMax = maxVal + span * 0.25;
  const ySpan = Math.max(1, yMax - yMin);

  const coords = showChart
    ? data.points.map((p, idx) => {
        const x =
          padX +
          (data.points.length === 1
            ? innerW / 2
            : (idx / (data.points.length - 1)) * innerW);
        const y = padTop + innerH - ((p.value - yMin) / ySpan) * innerH;
        return { ...p, x, y };
      })
    : [];

  const polylinePoints = coords
    .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");

  return (
    <section
      className={`exp-g71-card tone-${meta.tone}`}
      data-testid="g71-progress-trend"
      data-comparability={data.comparability}
      aria-label="进度趋势"
    >
      <header className="exp-g71-head">
        <div className="exp-g71-head-left">
          <span className="exp-g71-source">{data.sourceLabel}</span>
          <h3 className="exp-g71-title">{data.metricLabel}</h3>
        </div>
        <span
          className={`exp-g71-badge tone-${meta.tone}`}
          data-testid="g71-trend-badge"
        >
          {meta.label}
        </span>
      </header>

      {data.scopeLabel && (
        <p className="exp-g71-scope">统计口径：{data.scopeLabel}</p>
      )}

      {showChart ? (
        <div className="exp-g71-chart-wrap" data-testid="g71-trend-chart">
          <svg
            viewBox={`0 0 ${chartW} ${chartH}`}
            width="100%"
            role="img"
            aria-label={`${data.metricLabel}趋势图，共 ${coords.length} 次同口径记录`}
          >
            {/* 轻量网格基线（非健康色带） */}
            <line
              x1={padX}
              y1={padTop}
              x2={chartW - padX}
              y2={padTop}
              stroke="#e2e8f0"
              strokeDasharray="3 3"
            />
            <line
              x1={padX}
              y1={padTop + innerH}
              x2={chartW - padX}
              y2={padTop + innerH}
              stroke="#cbd5e1"
            />

            <polyline
              points={polylinePoints}
              fill="none"
              stroke="#2563eb"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {coords.map((pt) => (
              <g key={pt.id}>
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r="4.5"
                  fill="#2563eb"
                  stroke="#ffffff"
                  strokeWidth="2"
                />
                <text
                  x={pt.x}
                  y={pt.y - 9}
                  textAnchor="middle"
                  fontSize="10.5"
                  fontWeight="700"
                  fill="#1e3a8a"
                >
                  {pt.value}
                  {data.unit}
                </text>
                <text
                  x={pt.x}
                  y={chartH - 7}
                  textAnchor="middle"
                  fontSize="10"
                  fill="#64748b"
                >
                  {pt.dateLabel}
                </text>
              </g>
            ))}
          </svg>
          <p className="exp-g71-chart-foot">
            样本数：{coords.length} 次有效记录（仅供过程回顾，不代表临床疗效）
          </p>
        </div>
      ) : (
        <div
          className={`exp-g71-notice tone-${meta.tone}`}
          data-testid="g71-trend-empty"
          role="note"
        >
          {meta.tone === "warn" ? (
            <AlertTriangle size={16} aria-hidden="true" />
          ) : meta.tone === "sim" ? (
            <Sparkles size={16} aria-hidden="true" />
          ) : data.comparability === "empty" ? (
            <BarChart3 size={16} aria-hidden="true" />
          ) : (
            <Info size={16} aria-hidden="true" />
          )}
          <span>{data.reasonText ?? meta.fallbackReason}</span>
        </div>
      )}
    </section>
  );
}
