/**
 * P02 数字孪生训练页辅助子组件：
 * - FlipCameraIcon: 摄像头翻转图标
 * - ScreenRotateIcon: 手机 + 旋转箭头图标
 * - AiRobotAvatarIcon: 定制可爱陪伴小机器人 SVG 头像
 * - UserAvatarIcon: 简洁用户头像 SVG
 */

export function MetricCard({
  label,
  value,
  unit,
  tone,
}: {
  label: string;
  value: number | null;
  unit?: string;
  tone: "sky" | "cyan" | "green";
}) {
  return (
    <div className={`p2-metric tone-${tone}`}>
      <span className="p2-metric-label">{label}</span>
      <strong className="p2-metric-value">
        {value === null ? "--" : value}
        {value !== null && unit && <small>{unit}</small>}
      </strong>
    </div>
  );
}

export function FlipCameraIcon({ facing }: { facing: "rear" | "front" }) {
  return (
    <svg
      viewBox="0 0 22 22"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ transform: facing === "front" ? "scaleX(-1)" : undefined }}
    >
      <path d="M16.5 8.5 A6.5 6.5 0 0 0 5.3 5.5" />
      <polyline points="17 4.8 16.5 8.5 12.8 8" />
      <path d="M3.5 11.5 A6.5 6.5 0 0 0 14.7 14.5" />
      <polyline points="3 15.2 3.5 11.5 7.2 12" />
    </svg>
  );
}

/** 手机加旋转箭头图标，用于 P02 横竖屏切换。 */
export function ScreenRotateIcon({ landscape }: { landscape: boolean }) {
  const tilt = landscape ? "rotate(45 12 12)" : "rotate(-45 12 12)";
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* 倾斜的智能手机机身 */}
      <g transform={tilt}>
        <rect
          x="8.2"
          y="4.8"
          width="7.6"
          height="14.4"
          rx="1.7"
          fill="currentColor"
          fillOpacity="0.14"
        />
        <line x1="11" y1="16.9" x2="13" y2="16.9" strokeWidth="1.5" />
      </g>
      {/* 对称双外圈顺时针旋转箭头 */}
      <path d="M15.2 3.6 A9 9 0 0 1 20.8 9.2" />
      <polyline points="18.0 9.2 20.8 9.2 20.8 6.4" />
      <path d="M8.8 20.4 A9 9 0 0 1 3.2 14.8" />
      <polyline points="6.0 14.8 3.2 14.8 3.2 17.6" />
    </svg>
  );
}

/** 专属定制高对比 AI 陪伴小机器人 SVG 头像（冰蓝白亮外壳 + 深海蓝面罩 + 霓虹青双眸）。 */
export function AiRobotAvatarIcon({
  emergency = false,
  speaking = false,
}: {
  emergency?: boolean;
  speaking?: boolean;
}) {
  const accent = emergency ? "#ff5c7c" : "#00f5ff";
  const rimColor = emergency ? "#fda4af" : "#7dd3fc";
  const visor = emergency ? "#450a0a" : "#081b3a";
  const visorRim = emergency ? "#fb7185" : "#38bdf8";
  const smileColor = emergency ? "#fda4af" : "#38f9d7";
  return (
    <svg
      viewBox="0 0 32 32"
      width="28"
      height="28"
      fill="none"
      aria-hidden="true"
      className={speaking ? "p2v2-robot-speaking" : undefined}
    >
      <defs>
        <linearGradient id="p2v2RobotHead" x1="5" y1="7" x2="27" y2="27" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={emergency ? "#fff1f2" : "#ffffff"} />
          <stop offset="100%" stopColor={emergency ? "#fecdd3" : "#bae6fd"} />
        </linearGradient>
      </defs>
      {/* 天线与发光球 */}
      <line x1="16" y1="4.4" x2="16" y2="7.8" stroke={rimColor} strokeWidth="2.1" strokeLinecap="round" />
      <circle cx="16" cy="3.5" r="2.3" fill={accent} />
      <circle cx="15.3" cy="2.9" r="0.7" fill="#ffffff" />
      {/* 耳部传感器 */}
      <rect x="2.2" y="13.5" width="3.2" height="7" rx="1.6" fill={visorRim} />
      <rect x="26.6" y="13.5" width="3.2" height="7" rx="1.6" fill={visorRim} />
      {/* 高亮珠光头部外壳 */}
      <rect
        x="5"
        y="7.6"
        width="22"
        height="19.6"
        rx="7.6"
        fill="url(#p2v2RobotHead)"
        stroke={rimColor}
        strokeWidth="0.9"
      />
      {/* 深海蓝护目面罩 */}
      <rect
        x="7.8"
        y="11.4"
        width="16.4"
        height="10.8"
        rx="4.8"
        fill={visor}
        stroke={visorRim}
        strokeWidth="0.8"
      />
      {/* 发光双眸与高光 */}
      <circle cx="12.5" cy="15.8" r="2.0" fill={accent} />
      <circle cx="19.5" cy="15.8" r="2.0" fill={accent} />
      <circle cx="13.1" cy="15.2" r="0.65" fill="#ffffff" />
      <circle cx="20.1" cy="15.2" r="0.65" fill="#ffffff" />
      {/* 微笑弧 */}
      <path
        d={emergency ? "M13.0 19.9 Q16 18.4 19.0 19.9" : "M12.8 18.8 Q16 20.9 19.2 18.8"}
        stroke={smileColor}
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 简洁用户气泡头像 SVG。 */
export function UserAvatarIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true">
      <circle cx="12" cy="8.2" r="3.6" fill="#34d399" />
      <path
        d="M5.5 19.2c.6-3.2 3.2-5 6.5-5s5.9 1.8 6.5 5"
        stroke="#6ee7b7"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
    </svg>
  );
}
