/**
 * Original inline SVG hand target visual for G00 preview.
 * Highlights the active finger (1=index .. 4=pinky) and dims others;
 * mirrors cleanly between left and right hands. Thumb is excluded from single-finger tasks.
 */

import type { Hand, TargetFinger } from "../../types/experience";

export interface FingerTargetVisualProps {
  hand: Hand;
  finger: TargetFinger | null;
  previewOnly?: boolean;
  tone?: "light" | "dark" | "danger";
}

interface FingerGeom {
  index: TargetFinger;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  tipX: number;
  tipY: number;
}

const FINGERS_RIGHT: readonly FingerGeom[] = [
  { index: 1, label: "食指", x: 52, y: 20, width: 17, height: 70, tipX: 60.5, tipY: 14 },
  { index: 2, label: "中指", x: 75, y: 12, width: 17, height: 76, tipX: 83.5, tipY: 7 },
  { index: 3, label: "无名指", x: 98, y: 22, width: 16, height: 67, tipX: 106, tipY: 16 },
  { index: 4, label: "小指", x: 119, y: 38, width: 14, height: 54, tipX: 126, tipY: 32 },
];

export function FingerTargetVisual({
  hand,
  finger,
  previewOnly = false,
  tone = "light",
}: FingerTargetVisualProps) {
  const isLeft = hand === "left";
  const isDanger = tone === "danger";
  const isDark = tone === "dark" || isDanger;

  const palmFill = isDanger
    ? "rgba(239, 68, 68, 0.14)"
    : isDark
      ? "rgba(56, 189, 248, 0.14)"
      : "#e8f0fe";
  const palmStroke = isDanger
    ? "rgba(248, 113, 113, 0.55)"
    : isDark
      ? "rgba(125, 211, 252, 0.45)"
      : "#93b4f5";

  const mutedFill = isDark ? "rgba(148, 163, 184, 0.18)" : "#e5e7eb";
  const mutedStroke = isDark ? "rgba(148, 163, 184, 0.35)" : "#cbd5e1";

  const activeFill = isDanger
    ? "#ef4444"
    : previewOnly
      ? "#0ea5e9"
      : isDark
        ? "#22d3ee"
        : "#2563eb";
  const activeStroke = isDanger
    ? "#fecaca"
    : previewOnly
      ? "#bae6fd"
      : isDark
        ? "#a5f3fc"
        : "#1d4ed8";

  const wristText = isDark ? "#cbd5e1" : "#475569";

  return (
    <div
      className={`exp-hand-visual tone-${tone} ${previewOnly ? "is-preview" : ""}`}
      role="img"
      aria-label={`${isLeft ? "左手" : "右手"}${finger ? FINGERS_RIGHT[finger - 1].label : "整手"}示意${previewOnly ? "（仅动作预览，未连接设备，拇指不参与）" : ""}`}
    >
      <svg
        viewBox="0 0 160 156"
        width="132"
        height="128"
        fill="none"
        aria-hidden="true"
      >
        <g transform={isLeft ? "translate(160 0) scale(-1 1)" : undefined}>
          {/* 拇指：单指任务与手套 1.0 预览均不参与，固定保持低对比灰 */}
          <path
            d="M46 108 L26 90 C21 85 20 77 25 73 C30 69 37 70 42 76 L54 92 Z"
            fill={mutedFill}
            stroke={mutedStroke}
            strokeWidth="1.6"
            strokeLinejoin="round"
            opacity="0.7"
          />

          {/* 四指（食/中/无/小） */}
          {FINGERS_RIGHT.map((item) => {
            const highlighted = finger === null || finger === item.index;
            return (
              <g key={item.index}>
                {highlighted && finger !== null && (
                  <rect
                    x={item.x - 4}
                    y={item.y - 4}
                    width={item.width + 8}
                    height={item.height + 8}
                    rx={(item.width + 8) / 2}
                    fill={activeFill}
                    opacity="0.18"
                  />
                )}
                <rect
                  x={item.x}
                  y={item.y}
                  width={item.width}
                  height={item.height}
                  rx={item.width / 2}
                  fill={highlighted ? activeFill : mutedFill}
                  stroke={highlighted ? activeStroke : mutedStroke}
                  strokeWidth={highlighted ? "2" : "1.4"}
                />
                {highlighted && (
                  <circle
                    cx={item.x + item.width / 2}
                    cy={item.y + item.height * 0.28}
                    r="3.2"
                    fill="#ffffff"
                    opacity="0.88"
                  />
                )}
              </g>
            );
          })}

          {/* 手掌 */}
          <path
            d="M48 84 C48 77 54 74 62 74 L124 74 C131 74 135 80 135 88 L131 116 C129 128 119 135 106 135 L68 135 C55 135 46 125 46 112 Z"
            fill={palmFill}
            stroke={palmStroke}
            strokeWidth="2"
          />

          {/* 手腕基座 */}
          <rect
            x="64"
            y="134"
            width="46"
            height="14"
            rx="5"
            fill={palmFill}
            stroke={palmStroke}
            strokeWidth="1.6"
          />
        </g>

        <text
          x="80"
          y="112"
          textAnchor="middle"
          fontSize="12"
          fontWeight="700"
          fill={wristText}
        >
          {isLeft ? "左手" : "右手"}
        </text>
      </svg>

      {previewOnly && (
        <span className="exp-hand-preview-note">拇指不参与单指预览</span>
      )}
    </div>
  );
}
