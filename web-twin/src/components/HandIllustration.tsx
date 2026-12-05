/**
 * 首页手掌示意精绘插图（对齐 P01 浅色医疗清新风格）：
 * 正常手指呈清透医疗蓝与运动学关节节点，重点训练手指以珊瑚红光晕高亮。
 * 下标与协议一致：0 拇指、1 食指、2 中指、3 无名指、4 小指。
 */

import { useId } from "react";

interface JointPt {
  readonly x: number;
  readonly y: number;
}

interface FingerSpec {
  readonly index: number;
  readonly path: string;
  readonly joints: readonly JointPt[];
}

const WRIST_CENTER: JointPt = { x: 56, y: 98 };

const FINGERS: readonly FingerSpec[] = [
  {
    index: 0, // 拇指（自然外展）
    path: "M31 85 C25 79, 17 70, 12 61 C9.4 56.2, 12.2 51.4, 17.0 52.8 C22.0 54.2, 29.0 62.5, 35.0 70.5 Z",
    joints: [
      { x: 32, y: 78 },
      { x: 23.5, y: 67.5 },
      { x: 16, y: 58 },
    ],
  },
  {
    index: 1, // 食指（微向外展）
    path: "M34.5 56.5 C32.2 44.5, 29.0 31.5, 28.0 23.0 C27.5 18.8, 30.4 16.2, 33.6 16.8 C36.8 17.4, 38.6 20.6, 39.4 25.2 C40.8 33.8, 42.6 45.2, 43.8 54.2 Z",
    joints: [
      { x: 39, y: 53.5 },
      { x: 35.8, y: 38.5 },
      { x: 33.3, y: 24.5 },
    ],
  },
  {
    index: 2, // 中指（最高居中）
    path: "M46.8 52.5 C46.4 38.2, 46.5 22.8, 47.0 13.8 C47.3 9.6, 50.2 7.2, 53.4 7.4 C56.6 7.6, 58.8 10.4, 58.8 14.6 C58.8 23.8, 58.3 38.8, 57.6 52.2 Z",
    joints: [
      { x: 52.4, y: 50.8 },
      { x: 52.6, y: 33.5 },
      { x: 52.8, y: 17.5 },
    ],
  },
  {
    index: 3, // 无名指（微向尺侧倾斜）
    path: "M60.8 53.5 C62.5 41.2, 65.4 27.6, 67.4 19.6 C68.4 15.6, 71.5 13.8, 74.4 15.0 C77.3 16.2, 78.5 19.4, 77.6 23.6 C75.8 32.0, 73.2 44.8, 71.0 56.4 Z",
    joints: [
      { x: 66.2, y: 53.2 },
      { x: 69.8, y: 37.8 },
      { x: 72.5, y: 23.2 },
    ],
  },
  {
    index: 4, // 小指（短且自然外倾）
    path: "M73.8 60.5 C77.4 51.0, 82.0 40.4, 85.4 33.6 C87.2 30.0, 90.4 29.0, 93.0 30.6 C95.6 32.2, 96.0 35.6, 94.4 39.2 C91.2 46.6, 86.4 57.4, 82.8 66.8 Z",
    joints: [
      { x: 78.6, y: 61.5 },
      { x: 84.4, y: 49.0 },
      { x: 89.2, y: 38.0 },
    ],
  },
];

export function HandIllustration({
  highlightFinger,
  hand = "right",
  size = 94,
}: {
  highlightFinger: number | null;
  hand?: "left" | "right";
  size?: number;
}) {
  const uid = useId().replace(/:/g, "");
  const palmGradId = `hi-palm-${uid}`;
  const fingerGradId = `hi-finger-${uid}`;
  const weakGradId = `hi-weak-${uid}`;
  const haloGradId = `hi-halo-${uid}`;

  return (
    <svg
      viewBox="0 0 112 122"
      width={size}
      height={Math.round((size * 122) / 112)}
      aria-hidden="true"
      className="hand-illustration"
      style={{
        transform: hand === "right" ? "scaleX(-1)" : undefined,
        transition: "transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)",
      }}
    >
      <defs>
        <radialGradient id={haloGradId} cx="52%" cy="54%" r="50%">
          <stop offset="0%" stopColor="#3B82F6" stopOpacity="0.14" />
          <stop offset="68%" stopColor="#60A5FA" stopOpacity="0.05" />
          <stop offset="100%" stopColor="#60A5FA" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={palmGradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#EFF6FF" />
          <stop offset="55%" stopColor="#DBEAFE" />
          <stop offset="100%" stopColor="#BFDBFE" />
        </linearGradient>
        <linearGradient id={fingerGradId} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#DBEAFE" />
          <stop offset="100%" stopColor="#BFDBFE" />
        </linearGradient>
        <linearGradient id={weakGradId} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#FEE2E2" />
          <stop offset="100%" stopColor="#FCA5A5" />
        </linearGradient>
      </defs>

      {/* 数字孪生底层柔和光晕与扫描刻度环 */}
      <circle cx="56" cy="64" r="48" fill={`url(#${haloGradId})`} />
      <circle
        cx="56"
        cy="64"
        r="45"
        fill="none"
        stroke="#BFDBFE"
        strokeWidth="1"
        strokeDasharray="3 4"
        opacity="0.85"
      />

      {/* 五根手指主体（绘制在手掌底座后方以自然衔接掌指关节） */}
      {FINGERS.map((f) => {
        const isWeak = highlightFinger === f.index;
        return (
          <g key={f.index} className={isWeak ? "hi-glow" : undefined}>
            <path
              d={f.path}
              fill={isWeak ? `url(#${weakGradId})` : `url(#${fingerGradId})`}
              stroke={isWeak ? "#EF4444" : "#3B82F6"}
              strokeWidth={isWeak ? 1.9 : 1.5}
              strokeLinejoin="round"
            />
          </g>
        );
      })}

      {/* 完整手掌与腕部轮廓 */}
      <path
        d="M34 55 C44 50, 62 50, 74 56 C81 59.5, 85 65, 84.5 74 C84 84.5, 79.5 96, 73.5 103.5 C71.5 106, 70.5 109, 70.5 113.5 C70.5 115.2, 69 116.5, 67 116.5 L45 116.5 C43 116.5, 41.5 115.2, 41.5 113.5 C41.5 109, 40.5 106, 38.2 103 C31.5 94.5, 28.5 84.5, 29.5 73 C30.2 64.5, 31 58, 34 55 Z"
        fill={`url(#${palmGradId})`}
        stroke="#3B82F6"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />

      {/* 掌心解剖弧线与大鱼际柔光 */}
      <path
        d="M37 78 C46 73, 62 73, 74 79"
        fill="none"
        stroke="#60A5FA"
        strokeWidth="1.2"
        strokeLinecap="round"
        opacity="0.55"
      />
      <path
        d="M34 86 C42 86, 48 93, 47 103"
        fill="none"
        stroke="#60A5FA"
        strokeWidth="1.1"
        strokeLinecap="round"
        opacity="0.45"
      />

      {/* 运动学骨架连线（腕心 -> MCP -> PIP -> DIP） */}
      {FINGERS.map((f) => {
        const isWeak = highlightFinger === f.index;
        const strokeColor = isWeak ? "#EF4444" : "#3B82F6";
        const [mcp, pip, dip] = f.joints;
        return (
          <g key={`skel-${f.index}`}>
            <path
              d={`M${WRIST_CENTER.x} ${WRIST_CENTER.y} L${mcp.x} ${mcp.y} L${pip.x} ${pip.y} L${dip.x} ${dip.y}`}
              fill="none"
              stroke={strokeColor}
              strokeWidth={isWeak ? 1.5 : 1.05}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={isWeak ? 0.85 : 0.4}
            />
            {f.joints.map((pt, jIdx) => (
              <g key={`${f.index}-${jIdx}`}>
                {isWeak && jIdx > 0 && (
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={5.4}
                    fill="#EF4444"
                    opacity="0.16"
                  />
                )}
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={isWeak ? 2.8 : 2.15}
                  fill="#FFFFFF"
                  stroke={strokeColor}
                  strokeWidth={isWeak ? 1.8 : 1.45}
                />
              </g>
            ))}
          </g>
        );
      })}

      {/* 腕部基准传感点 */}
      <circle cx={WRIST_CENTER.x} cy={WRIST_CENTER.y} r="5.5" fill="#1E6BFF" opacity="0.14" />
      <circle
        cx={WRIST_CENTER.x}
        cy={WRIST_CENTER.y}
        r="3"
        fill="#FFFFFF"
        stroke="#1E6BFF"
        strokeWidth="1.8"
      />
    </svg>
  );
}
