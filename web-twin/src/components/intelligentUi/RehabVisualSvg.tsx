/**
 * Pre-built parameterized medical-illustration SVG library for Intelligent UI.
 * Every visual stays airy, high-contrast, and readable (no crowded micro-labels).
 */

import type { VisualId, VisualParams } from "./types";

const FINGER_NAMES = ["拇指", "食指", "中指", "无名指", "小指"] as const;

function polarPoint(cx: number, cy: number, r: number, degFromRight: number) {
  const rad = (degFromRight * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy - r * Math.sin(rad) };
}

function FingerRomArcSvg({ params }: { params: VisualParams }) {
  const fingerIdx = params.finger ?? 1;
  const fingerName = FINGER_NAMES[fingerIdx] ?? "食指";
  const current = Math.max(0, Math.min(95, Math.round(params.currentDeg ?? params.maxFlexDeg ?? 46)));
  const target = Math.max(15, Math.min(95, Math.round(params.targetDeg ?? Math.max(current + 8, 55))));
  const cx = 112;
  const cy = 112;
  const r = 72;
  // Angle goes upward (90 deg) when open, swinging toward right (90 - deg) as it flexes
  const curEnd = polarPoint(cx, cy, r, 90 - current);
  const tgtEnd = polarPoint(cx, cy, r, 90 - target);
  const arcPath = `M ${cx} ${cy - r} A ${r} ${r} 0 0 1 ${curEnd.x.toFixed(1)} ${curEnd.y.toFixed(1)}`;
  const tgtLineEnd = polarPoint(cx, cy, r + 10, 90 - target);
  const curArmEnd = polarPoint(cx, cy, 56, 90 - current);

  return (
    <svg viewBox="0 0 320 144" className="iui-svg" role="img" aria-label={`${fingerName}弯曲角度示意`}>
      <rect x="0" y="0" width="320" height="144" rx="14" fill="#f4f8ff" />
      {/* Base wrist / palm anchor */}
      <line x1="68" y1="112" x2="176" y2="112" stroke="#cbd5e1" strokeWidth="3" strokeLinecap="round" />
      {/* Full 90-degree subtle track */}
      <path d="M 112 40 A 72 72 0 0 1 184 112" fill="none" stroke="#dde7f8" strokeWidth="10" strokeLinecap="round" />
      {/* Active current flexion arc */}
      <path d={arcPath} fill="none" stroke="#2563eb" strokeWidth="10" strokeLinecap="round" />
      {/* Target dashed marker */}
      <line
        x1={cx}
        y1={cy}
        x2={tgtLineEnd.x}
        y2={tgtLineEnd.y}
        stroke="#059669"
        strokeWidth="2.5"
        strokeDasharray="5 4"
        strokeLinecap="round"
      />
      <circle cx={tgtEnd.x} cy={tgtEnd.y} r="5.5" fill="#059669" stroke="#ffffff" strokeWidth="2" />
      {/* Stylized finger segment */}
      <line x1={cx} y1={cy} x2={curArmEnd.x} y2={curArmEnd.y} stroke="#1d4ed8" strokeWidth="9" strokeLinecap="round" opacity="0.22" />
      <circle cx={cx} cy={cy} r="6.5" fill="#1e3a8a" />
      <circle cx={curEnd.x} cy={curEnd.y} r="6" fill="#2563eb" stroke="#ffffff" strokeWidth="2" />

      {/* Right-side clean numeric pills */}
      <rect x="206" y="28" width="94" height="36" rx="10" fill="#ffffff" stroke="#dbe6fa" />
      <text x="218" y="51" fontSize="13.5" fontWeight="700" fill="#1d4ed8">
        {fingerName} {current}°
      </text>
      <rect x="206" y="74" width="94" height="36" rx="10" fill="#ecfdf5" stroke="#bbf7d0" />
      <text x="218" y="97" fontSize="13.5" fontWeight="700" fill="#047857">
        目标 {target}°
      </text>
    </svg>
  );
}

function HandPostureCompareSvg() {
  return (
    <svg viewBox="0 0 320 144" className="iui-svg" role="img" aria-label="前臂靠桌与悬空甩腕对比">
      {/* Left: Good */}
      <rect x="4" y="6" width="150" height="132" rx="14" fill="#eefbf5" stroke="#bbf7d0" />
      <line x1="22" y1="98" x2="136" y2="98" stroke="#64748b" strokeWidth="4" strokeLinecap="round" />
      <rect x="30" y="84" width="58" height="12" rx="6" fill="#10b981" />
      <path d="M 88 89 Q 108 86 118 66 Q 124 54 128 60" fill="none" stroke="#059669" strokeWidth="8" strokeLinecap="round" />
      <circle cx="132" cy="28" r="11" fill="#10b981" />
      <path d="M 127 28 L 130.5 31.5 L 137 24.5" fill="none" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <text x="79" y="122" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#065f46">
        前臂靠桌
      </text>

      {/* Right: Avoid */}
      <rect x="166" y="6" width="150" height="132" rx="14" fill="#fff5f5" stroke="#fecaca" />
      <line x1="184" y1="100" x2="298" y2="100" stroke="#94a3b8" strokeWidth="3" strokeDasharray="4 4" strokeLinecap="round" />
      <g transform="rotate(-18 242 66)">
        <rect x="192" y="62" width="58" height="12" rx="6" fill="#f87171" />
        <path d="M 248 67 Q 268 58 282 44" fill="none" stroke="#ef4444" strokeWidth="8" strokeLinecap="round" />
      </g>
      <path d="M 218 42 Q 230 30 242 42" fill="none" stroke="#ef4444" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="294" cy="28" r="11" fill="#ef4444" />
      <path d="M 290 24 L 298 32 M 298 24 L 290 32" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
      <text x="241" y="122" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#991b1b">
        悬空甩腕
      </text>
    </svg>
  );
}

function PinchORingSvg({ params }: { params: VisualParams }) {
  const fingerIdx = params.finger && params.finger >= 1 && params.finger <= 4 ? params.finger : 1;
  const fingerName = FINGER_NAMES[fingerIdx];
  const mirror = params.hand === "left";

  return (
    <svg viewBox="0 0 320 144" className="iui-svg" role="img" aria-label={`拇指与${fingerName}对指示意`}>
      <rect x="0" y="0" width="320" height="144" rx="14" fill="#f4f8ff" />
      <g transform={mirror ? "translate(230 0) scale(-1 1)" : "translate(0 0)"}>
        {/* Palm */}
        <path d="M 88 122 L 88 86 Q 88 68 112 68 Q 134 68 134 88 L 134 122 Z" fill="#dbeafe" stroke="#60a5fa" strokeWidth="2" />
        {/* Relaxed background fingers */}
        <line x1="126" y1="70" x2="146" y2="34" stroke="#93c5fd" strokeWidth="9" strokeLinecap="round" />
        <line x1="112" y1="68" x2="118" y2="28" stroke="#93c5fd" strokeWidth="9" strokeLinecap="round" />
        {/* Active O-ring target finger + thumb */}
        <path d="M 96 74 Q 90 36 124 38 Q 146 40 152 60" fill="none" stroke="#2563eb" strokeWidth="9" strokeLinecap="round" />
        <path d="M 134 94 Q 160 88 156 64" fill="none" stroke="#0ea5e9" strokeWidth="10" strokeLinecap="round" />
        {/* Glowing fingertip touch ring */}
        <circle cx="155" cy="61" r="14" fill="#0ea5e9" opacity="0.2" />
        <circle cx="155" cy="61" r="6" fill="#0284c7" stroke="#ffffff" strokeWidth="2" />
      </g>
      <rect x="192" y="42" width="108" height="60" rx="14" fill="#ffffff" stroke="#dbe6fa" />
      <text x="246" y="68" textAnchor="middle" fontSize="14" fontWeight="700" fill="#1e3a8a">
        指腹轻触
      </text>
      <text x="246" y="88" textAnchor="middle" fontSize="13.5" fontWeight="600" fill="#0284c7">
        成小 O 形
      </text>
    </svg>
  );
}

function NeighborTendonCouplingSvg({ params }: { params: VisualParams }) {
  const target = params.finger && params.finger >= 1 && params.finger <= 4 ? params.finger : 3;
  const xs = [92, 126, 160, 194];
  const tops = [42, 28, 34, 52];

  return (
    <svg viewBox="0 0 320 144" className="iui-svg" role="img" aria-label="邻指共用肌腱联动示意">
      <rect x="0" y="0" width="320" height="144" rx="14" fill="#f4f8ff" />
      {/* Palm base */}
      <rect x="78" y="80" width="132" height="50" rx="22" fill="#e2edff" stroke="#93c5fd" strokeWidth="2" />
      {/* Four fingers */}
      {xs.map((x, idx) => {
        const fingerNum = idx + 1;
        const isTarget = fingerNum === target;
        return (
          <line
            key={x}
            x1={x}
            y1="92"
            x2={x}
            y2={tops[idx]}
            stroke={isTarget ? "#2563eb" : "#94b8f0"}
            strokeWidth={isTarget ? "14" : "12"}
            strokeLinecap="round"
          />
        );
      })}
      {/* Shared intertendinous bridge */}
      <path d="M 126 78 Q 143 68 160 78 Q 177 68 194 78" fill="none" stroke="#f59e0b" strokeWidth="3.5" strokeLinecap="round" />
      <circle cx="160" cy="78" r="4.5" fill="#f59e0b" />
      <circle cx="194" cy="78" r="4.5" fill="#f59e0b" />
      {/* Clean legend pill */}
      <rect x="224" y="54" width="84" height="36" rx="10" fill="#fffbeb" stroke="#fde68a" />
      <text x="266" y="77" textAnchor="middle" fontSize="13" fontWeight="700" fill="#b45309">
        共用肌腱
      </text>
    </svg>
  );
}

function ExtensionFullCycleSvg() {
  return (
    <svg viewBox="0 0 320 144" className="iui-svg" role="img" aria-label="握拳到五指舒展两步循环">
      <rect x="0" y="0" width="320" height="144" rx="14" fill="#f4f8ff" />
      {/* Step 1: Fist */}
      <rect x="14" y="16" width="122" height="112" rx="16" fill="#ffffff" stroke="#dbe6fa" />
      <circle cx="75" cy="64" r="24" fill="#dbeafe" stroke="#2563eb" strokeWidth="2.5" />
      <path d="M 60 60 Q 75 50 90 60 M 62 72 Q 75 64 88 72" fill="none" stroke="#1d4ed8" strokeWidth="3" strokeLinecap="round" />
      <text x="75" y="112" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#1e3a8a">
        1 · 轻握停稳
      </text>

      {/* Arrow */}
      <path d="M 145 72 L 171 72 M 164 64 L 172 72 L 164 80" fill="none" stroke="#2563eb" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />

      {/* Step 2: Open hand */}
      <rect x="184" y="16" width="122" height="112" rx="16" fill="#ffffff" stroke="#bbf7d0" />
      <g stroke="#059669" strokeWidth="6" strokeLinecap="round">
        <line x1="223" y1="68" x2="213" y2="54" />
        <line x1="234" y1="60" x2="231" y2="36" />
        <line x1="245" y1="58" x2="245" y2="32" />
        <line x1="256" y1="60" x2="260" y2="36" />
        <line x1="266" y1="66" x2="275" y2="48" />
      </g>
      <rect x="229" y="60" width="33" height="28" rx="12" fill="#d1fae5" stroke="#059669" strokeWidth="2" />
      <text x="245" y="112" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#065f46">
        2 · 五指舒展
      </text>
    </svg>
  );
}

function CameraFramingGuideSvg({ params }: { params: VisualParams }) {
  const label =
    params.issue === "lighting"
      ? "顺光更清晰"
      : params.issue === "occlusion"
        ? "手掌不遮挡"
        : "距离 30~40cm";

  return (
    <svg viewBox="0 0 320 144" className="iui-svg" role="img" aria-label="摄像头取景指引">
      <rect x="0" y="0" width="320" height="144" rx="14" fill="#f4f8ff" />
      {/* Camera frame box */}
      <rect x="28" y="20" width="142" height="104" rx="16" fill="#ffffff" stroke="#2563eb" strokeWidth="2.2" strokeDasharray="7 5" />
      {/* Stylized hand inside frame */}
      <g stroke="#3b82f6" strokeWidth="6" strokeLinecap="round">
        <line x1="78" y1="78" x2="68" y2="62" />
        <line x1="88" y1="70" x2="86" y2="46" />
        <line x1="99" y1="68" x2="99" y2="42" />
        <line x1="110" y1="70" x2="113" y2="47" />
        <line x1="120" y1="76" x2="128" y2="57" />
      </g>
      <rect x="83" y="69" width="32" height="28" rx="12" fill="#dbeafe" stroke="#2563eb" strokeWidth="2" />
      {/* Subtle sun icon */}
      <circle cx="152" cy="38" r="7" fill="#fbbf24" />
      {/* Right pill */}
      <rect x="190" y="42" width="110" height="60" rx="14" fill="#ffffff" stroke="#dbe6fa" />
      <text x="245" y="68" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#1e3a8a">
        整手入框
      </text>
      <text x="245" y="88" textAnchor="middle" fontSize="13" fontWeight="600" fill="#2563eb">
        {label}
      </text>
    </svg>
  );
}

function WarmSoakThermometerSvg() {
  return (
    <svg viewBox="0 0 320 144" className="iui-svg" role="img" aria-label="温水放松安全温度区间">
      <rect x="0" y="0" width="320" height="144" rx="14" fill="#f4f8ff" />
      {/* Horizontal temperature bar */}
      <rect x="26" y="60" width="268" height="22" rx="11" fill="#e2e8f0" />
      {/* Cool zone */}
      <rect x="26" y="60" width="76" height="22" rx="11" fill="#93c5fd" />
      {/* Safe warm zone 38-40C */}
      <rect x="102" y="56" width="90" height="30" rx="10" fill="#10b981" stroke="#ffffff" strokeWidth="2.5" />
      {/* Hot warning zone */}
      <rect x="192" y="60" width="102" height="22" rx="11" fill="#f87171" />
      {/* Clean labels */}
      <text x="64" y="106" textAnchor="middle" fontSize="13" fontWeight="600" fill="#1d4ed8">
        偏凉
      </text>
      <text x="147" y="42" textAnchor="middle" fontSize="14" fontWeight="700" fill="#047857">
        38~40℃ 舒适
      </text>
      <text x="244" y="106" textAnchor="middle" fontSize="13" fontWeight="700" fill="#b91c1c">
        &gt;45℃ 过烫
      </text>
    </svg>
  );
}

export function RehabVisualSvg({
  visualId,
  params = {},
}: {
  visualId: VisualId;
  params?: VisualParams;
}) {
  switch (visualId) {
    case "finger_rom_arc":
      return <FingerRomArcSvg params={params} />;
    case "hand_posture_compare":
      return <HandPostureCompareSvg />;
    case "pinch_o_ring":
      return <PinchORingSvg params={params} />;
    case "neighbor_tendon_coupling":
      return <NeighborTendonCouplingSvg params={params} />;
    case "extension_full_cycle":
      return <ExtensionFullCycleSvg />;
    case "camera_framing_guide":
      return <CameraFramingGuideSvg params={params} />;
    case "warm_soak_thermometer":
      return <WarmSoakThermometerSvg />;
  }
}
