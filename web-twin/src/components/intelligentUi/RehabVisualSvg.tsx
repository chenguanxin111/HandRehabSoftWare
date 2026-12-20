/**
 * Editorial-grade parameterized medical-illustration SVG library (11 diagrams).
 * Reuses the anatomical 5-finger contours for realistic hands, soft multi-stop
 * gradients, subtle elevation, and crisp 13–14px labels with zero small-text clutter.
 */

import { useId } from "react";
import type { FingerStatus, TrainingHand } from "../../types/protocol";
import type { VisualId, VisualParams } from "./types";

const FINGER_NAMES = ["拇指", "食指", "中指", "无名指", "小指"] as const;

// Anatomical left-hand contours centered in a 220x156 box (mirrors horizontally for right hand)
const ANAT_FINGERS = [
  "M85 111 C79 105, 71 96, 66 87 C63.4 82.2, 66.2 77.4, 71.0 78.8 C76.0 80.2, 83.0 88.5, 89.0 96.5 Z",
  "M88.5 82.5 C86.2 70.5, 83.0 57.5, 82.0 49.0 C81.5 44.8, 84.4 42.2, 87.6 42.8 C90.8 43.4, 92.6 46.6, 93.4 51.2 C94.8 59.8, 96.6 71.2, 97.8 80.2 Z",
  "M100.8 78.5 C100.4 64.2, 100.5 48.8, 101.0 39.8 C101.3 35.6, 104.2 33.2, 107.4 33.4 C110.6 33.6, 112.8 36.4, 112.8 40.6 C112.8 49.8, 112.3 64.8, 111.6 78.2 Z",
  "M114.8 79.5 C116.5 67.2, 119.4 53.6, 121.4 45.6 C122.4 41.6, 125.5 39.8, 128.4 41.0 C131.3 42.2, 132.5 45.4, 131.6 49.6 C129.8 58.0, 127.2 70.8, 125.0 82.4 Z",
  "M127.8 86.5 C131.4 77.0, 136.0 66.4, 139.4 59.6 C141.2 56.0, 144.4 55.0, 147.0 56.6 C149.6 58.2, 150.0 61.6, 148.4 65.2 C145.2 72.6, 140.4 83.4, 136.8 92.8 Z",
] as const;

const ANAT_PALM =
  "M88 81 C98 76, 116 76, 128 82 C135 85.5, 139 91, 138.5 100 C138 110.5, 133.5 122, 127.5 129.5 C125.5 132, 124.5 135, 124.5 139.5 C124.5 141.2, 123 142.5, 121 142.5 L99 142.5 C97 142.5, 95.5 141.2, 95.5 139.5 C95.5 135, 94.5 132, 92.2 129 C85.5 120.5, 82.5 110.5, 83.5 99 C84.2 90.5, 85 84, 88 81 Z";

const STATUS_STYLE: Record<
  FingerStatus | "none",
  { top: string; bot: string; stroke: string }
> = {
  green: { top: "#D1FAE5", bot: "#6EE7B7", stroke: "#059669" },
  yellow: { top: "#FEF3C7", bot: "#FCD34D", stroke: "#D97706" },
  red: { top: "#FEE2E2", bot: "#FCA5A5", stroke: "#DC2626" },
  none: { top: "#EFF6FF", bot: "#BFDBFE", stroke: "#60A5FA" },
};

function polarPt(cx: number, cy: number, r: number, degFromRight: number) {
  const rad = (degFromRight * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy - r * Math.sin(rad) };
}

/** Shared anatomical hand silhouette used inside report spotlight & hand map. */
export function HandStatusMiniSvg({
  hand = "right",
  fingerStatus,
  activeFinger,
  onSelectFinger,
}: {
  hand?: TrainingHand | null;
  fingerStatus?: readonly (FingerStatus | "none")[] | null;
  activeFinger?: number | null;
  onSelectFinger?: (idx: number) => void;
}) {
  const uid = useId().replace(/:/g, "");
  const isRight = hand !== "left";

  return (
    <div className="iui-hand-map-wrap">
      <svg
        viewBox="36 18 154 134"
        className="iui-hand-map-svg"
        role="img"
        aria-label={`${isRight ? "右手" : "左手"}五指状态示意`}
      >
        <defs>
          {(["green", "yellow", "red", "none"] as const).map((k) => (
            <linearGradient key={k} id={`hmap-${k}-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={STATUS_STYLE[k].top} />
              <stop offset="100%" stopColor={STATUS_STYLE[k].bot} />
            </linearGradient>
          ))}
          <linearGradient id={`hmap-palm-${uid}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="100%" stopColor="#DCEAFF" />
          </linearGradient>
          <radialGradient id={`hmap-glow-${uid}`} cx="50%" cy="50%" r="55%">
            <stop offset="0%" stopColor="#DBEAFE" stopOpacity="0.65" />
            <stop offset="100%" stopColor="#EFF6FF" stopOpacity="0" />
          </radialGradient>
        </defs>

        <ellipse cx="112" cy="90" rx="64" ry="56" fill={`url(#hmap-glow-${uid})`} />

        <g transform={isRight ? "translate(220, 0) scale(-1, 1)" : undefined}>
          {ANAT_FINGERS.map((d, idx) => {
            const st = fingerStatus?.[idx] ?? "none";
            const isSel = activeFinger === idx;
            return (
              <path
                key={idx}
                d={d}
                fill={`url(#hmap-${st}-${uid})`}
                stroke={isSel ? "#1D4ED8" : STATUS_STYLE[st].stroke}
                strokeWidth={isSel ? 2.4 : 1.4}
                strokeLinejoin="round"
                className={onSelectFinger ? "iui-hand-hit" : undefined}
                onClick={onSelectFinger ? () => onSelectFinger(idx) : undefined}
              />
            );
          })}
          <path
            d={ANAT_PALM}
            fill={`url(#hmap-palm-${uid})`}
            stroke="#93C5FD"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <path
            d="M93 105 C103 99, 118 100, 128 106"
            fill="none"
            stroke="#BFDBFE"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <path
            d="M96 116 C106 113, 116 115, 123 121"
            fill="none"
            stroke="#DCEAFF"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </g>
      </svg>
      <div className="iui-hand-legend">
        <span><i className="is-green" />舒展</span>
        <span><i className="is-yellow" />待加强</span>
        <span><i className="is-red" />需关注</span>
      </div>
    </div>
  );
}

/** 1. Side-view anatomical finger flexion arc vs target angle. */
function FingerRomArcSvg({ params }: { params: VisualParams }) {
  const uid = useId().replace(/:/g, "");
  const fingerIdx = params.finger ?? 1;
  const fingerName = FINGER_NAMES[fingerIdx] ?? "食指";
  const current = Math.max(0, Math.min(95, Math.round(params.currentDeg ?? params.maxFlexDeg ?? 46)));
  const target = Math.max(15, Math.min(95, Math.round(params.targetDeg ?? Math.max(current + 8, 55))));
  const cx = 104;
  const cy = 114;
  const r = 74;
  const curEnd = polarPt(cx, cy, r, 90 - current);
  const tgtEnd = polarPt(cx, cy, r, 90 - target);
  const sectorPath = `M ${cx} ${cy} L ${cx} ${cy - r} A ${r} ${r} 0 0 1 ${curEnd.x.toFixed(1)} ${curEnd.y.toFixed(1)} Z`;
  const arcPath = `M ${cx} ${cy - r} A ${r} ${r} 0 0 1 ${curEnd.x.toFixed(1)} ${curEnd.y.toFixed(1)}`;
  const tgtArm = polarPt(cx, cy, r + 6, 90 - target);
  const curMid = polarPt(cx, cy, 42, 90 - current * 0.6);
  const curTip = polarPt(cx, cy, 66, 90 - current);

  return (
    <svg viewBox="0 0 320 152" className="iui-svg" role="img" aria-label={`${fingerName}弯曲角度示意`}>
      <defs>
        <linearGradient id={`rom-bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#EFF5FF" />
          <stop offset="100%" stopColor="#F5F3FF" />
        </linearGradient>
        <linearGradient id={`rom-sector-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#3B82F6" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#60A5FA" stopOpacity="0.06" />
        </linearGradient>
        <linearGradient id={`rom-arc-${uid}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#60A5FA" />
          <stop offset="100%" stopColor="#1D4ED8" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="320" height="152" rx="16" fill={`url(#rom-bg-${uid})`} />
      {/* Base palm cushion */}
      <rect x="34" y="108" width="90" height="18" rx="9" fill="#DBEAFE" stroke="#93C5FD" strokeWidth="1.4" />
      {/* Protractor guide arc */}
      <path d="M 104 40 A 74 74 0 0 1 178 114" fill="none" stroke="#DCE7FA" strokeWidth="9" strokeLinecap="round" />
      <path d={sectorPath} fill={`url(#rom-sector-${uid})`} />
      <path d={arcPath} fill="none" stroke={`url(#rom-arc-${uid})`} strokeWidth="9" strokeLinecap="round" />
      {/* Open reference dashed line */}
      <line x1={cx} y1={cy} x2={cx} y2={cy - r} stroke="#94A3B8" strokeWidth="1.8" strokeDasharray="4 4" />
      {/* Target marker */}
      <line x1={cx} y1={cy} x2={tgtArm.x} y2={tgtArm.y} stroke="#059669" strokeWidth="2.2" strokeDasharray="5 4" strokeLinecap="round" />
      <circle cx={tgtEnd.x} cy={tgtEnd.y} r="6" fill="#10B981" stroke="#FFFFFF" strokeWidth="2.2" />
      {/* Stylized bent finger silhouette */}
      <path
        d={`M ${cx} ${cy} Q ${curMid.x.toFixed(1)} ${curMid.y.toFixed(1)} ${curTip.x.toFixed(1)} ${curTip.y.toFixed(1)}`}
        fill="none"
        stroke="#1E40AF"
        strokeWidth="12"
        strokeLinecap="round"
        opacity="0.2"
      />
      <circle cx={cx} cy={cy} r="7" fill="#1E3A8A" stroke="#FFFFFF" strokeWidth="2" />
      <circle cx={curEnd.x} cy={curEnd.y} r="6" fill="#2563EB" stroke="#FFFFFF" strokeWidth="2.2" />

      {/* Clean right metric cards */}
      <rect x="200" y="30" width="102" height="40" rx="12" fill="#FFFFFF" stroke="#D8E5FC" />
      <text x="251" y="55" textAnchor="middle" fontSize="14" fontWeight="700" fill="#1D4ED8">
        {fingerName} {current}°
      </text>
      <rect x="200" y="80" width="102" height="40" rx="12" fill="#ECFDF5" stroke="#A7F3D0" />
      <text x="251" y="105" textAnchor="middle" fontSize="14" fontWeight="700" fill="#047857">
        目标 {target}°
      </text>
    </svg>
  );
}

/** 2. Detailed side-profile posture comparison: forearm resting vs floating wrist wobble. */
function HandPostureCompareSvg() {
  const uid = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 320 156" className="iui-svg" role="img" aria-label="前臂靠桌与悬空甩腕对比">
      <defs>
        <linearGradient id={`pc-ok-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#F0FDF7" />
          <stop offset="100%" stopColor="#E1F8EE" />
        </linearGradient>
        <linearGradient id={`pc-no-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FFF7F6" />
          <stop offset="100%" stopColor="#FEECE9" />
        </linearGradient>
        <linearGradient id={`pc-arm-ok-${uid}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#6EE7B7" />
          <stop offset="100%" stopColor="#10B981" />
        </linearGradient>
        <linearGradient id={`pc-arm-no-${uid}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#FCA5A5" />
          <stop offset="100%" stopColor="#EF4444" />
        </linearGradient>
      </defs>

      {/* Left card: Good */}
      <rect x="3" y="4" width="152" height="148" rx="16" fill={`url(#pc-ok-${uid})`} stroke="#A7F3D0" strokeWidth="1.4" />
      {/* Table surface + subtle depth */}
      <rect x="16" y="102" width="126" height="8" rx="4" fill="#CBD5E1" />
      <rect x="16" y="100" width="126" height="4" rx="2" fill="#94A3B8" />
      {/* Soft cushion pad */}
      <rect x="24" y="92" width="58" height="10" rx="5" fill="#D1FAE5" stroke="#6EE7B7" strokeWidth="1" />
      {/* Sleeve + forearm resting flat + palm + fingers */}
      <path d="M22 72 L40 72 L40 94 L22 94 Z" fill="#059669" opacity="0.22" />
      <path
        d="M28 77 L82 78 C92 78, 99 75, 107 69 L123 56 C126 53.5, 130 56, 128 60 L114 77 C118 74, 127 68, 131 70 C134 72, 131 77, 126 81 L108 91 C101 94.5, 92 94.5, 82 94 L28 94 Z"
        fill={`url(#pc-arm-ok-${uid})`}
        stroke="#047857"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      {/* Support stability dots */}
      <circle cx="48" cy="100" r="3" fill="#059669" />
      <circle cx="72" cy="100" r="3" fill="#059669" />
      {/* Check badge */}
      <circle cx="133" cy="26" r="12" fill="#10B981" />
      <path d="M127.5 26 L131.5 30 L139 22.5" fill="none" stroke="#FFFFFF" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <text x="79" y="136" textAnchor="middle" fontSize="14" fontWeight="700" fill="#065F46">
        前臂靠桌
      </text>

      {/* Right card: Avoid */}
      <rect x="165" y="4" width="152" height="148" rx="16" fill={`url(#pc-no-${uid})`} stroke="#FECACA" strokeWidth="1.4" />
      {/* Dashed table line far below */}
      <line x1="178" y1="104" x2="304" y2="104" stroke="#94A3B8" strokeWidth="3" strokeDasharray="5 5" strokeLinecap="round" />
      {/* Floating rotated forearm + wrist */}
      <g transform="rotate(-17 238 72)">
        <path
          d="M190 66 L242 66 C252 66, 260 61, 268 54 L282 42 C285 39.5, 289 42.5, 287 46 L274 63 C280 59, 287 56, 290 59 C292 62, 288 67, 282 70 L264 78 C256 81.5, 248 82, 240 82 L190 82 Z"
          fill={`url(#pc-arm-no-${uid})`}
          stroke="#B91C1C"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      </g>
      {/* Motion wobble arcs */}
      <path d="M214 40 Q228 28 242 36" fill="none" stroke="#EF4444" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M242 30 L243 37 L236 37" fill="none" stroke="#EF4444" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M236 92 Q252 100 266 90" fill="none" stroke="#F87171" strokeWidth="2" strokeLinecap="round" strokeDasharray="3 3" />
      {/* Cross badge */}
      <circle cx="295" cy="26" r="12" fill="#EF4444" />
      <path d="M290.5 21.5 L299.5 30.5 M299.5 21.5 L290.5 30.5" stroke="#FFFFFF" strokeWidth="2.6" strokeLinecap="round" />
      <text x="241" y="136" textAnchor="middle" fontSize="14" fontWeight="700" fill="#991B1B">
        悬空甩腕
      </text>
    </svg>
  );
}

/** 3. Thumb-to-finger O-ring pinch with anatomical curves. */
function PinchORingSvg({ params }: { params: VisualParams }) {
  const uid = useId().replace(/:/g, "");
  const fingerIdx = params.finger && params.finger >= 1 && params.finger <= 4 ? params.finger : 1;
  const fingerName = FINGER_NAMES[fingerIdx];
  const mirror = params.hand === "left";

  return (
    <svg viewBox="0 0 320 152" className="iui-svg" role="img" aria-label={`拇指与${fingerName}对指示意`}>
      <defs>
        <linearGradient id={`po-bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#EFF6FF" />
          <stop offset="100%" stopColor="#ECFEFF" />
        </linearGradient>
        <linearGradient id={`po-palm-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#DBEAFE" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="320" height="152" rx="16" fill={`url(#po-bg-${uid})`} />

      <g transform={mirror ? "translate(206, 0) scale(-1, 1)" : undefined}>
        {/* Wrist & palm silhouette */}
        <path
          d="M52 132 L52 96 C52 80, 66 72, 84 72 C102 72, 114 82, 116 98 L116 132 Z"
          fill={`url(#po-palm-${uid})`}
          stroke="#93C5FD"
          strokeWidth="1.5"
        />
        {/* Relaxed background fingers */}
        <path d="M62 78 C58 58, 56 42, 60 30 C63 24, 70 25, 71 32 C72 44, 72 60, 74 74 Z" fill="#DBEAFE" stroke="#93C5FD" strokeWidth="1.3" />
        <path d="M76 74 C76 52, 78 36, 84 26 C88 21, 95 23, 94 31 C93 44, 90 60, 88 74 Z" fill="#BFDBFE" stroke="#60A5FA" strokeWidth="1.3" />
        {/* Target finger curving into O */}
        <path
          d="M90 76 C92 48, 108 32, 128 36 C146 40, 152 54, 146 66 C142 74, 134 72, 132 65 C135 55, 131 48, 122 47 C111 46, 103 58, 103 78 Z"
          fill="#60A5FA"
          stroke="#2563EB"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        {/* Thumb rising into O */}
        <path
          d="M110 104 C126 98, 140 86, 144 72 C146 65, 138 61, 132 66 C125 74, 115 84, 102 89 Z"
          fill="#38BDF8"
          stroke="#0284C7"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        {/* Gentle contact halo */}
        <circle cx="139" cy="66" r="15" fill="#0EA5E9" opacity="0.2" />
        <circle cx="139" cy="66" r="6" fill="#0284C7" stroke="#FFFFFF" strokeWidth="2.2" />
      </g>

      <rect x="184" y="42" width="116" height="68" rx="16" fill="#FFFFFF" stroke="#D5E6FC" />
      <text x="242" y="70" textAnchor="middle" fontSize="14.5" fontWeight="700" fill="#1E3A8A">
        拇指 · {fingerName}
      </text>
      <text x="242" y="93" textAnchor="middle" fontSize="13.5" fontWeight="600" fill="#0284C7">
        指腹轻触成 O
      </text>
    </svg>
  );
}

/** 4. Dorsal anatomical hand highlighting shared intertendinous bridges. */
function NeighborTendonCouplingSvg({ params }: { params: VisualParams }) {
  const uid = useId().replace(/:/g, "");
  const target = params.finger && params.finger >= 1 && params.finger <= 4 ? params.finger : 3;

  return (
    <svg viewBox="0 0 320 156" className="iui-svg" role="img" aria-label="邻指共用肌腱联动示意">
      <defs>
        <linearGradient id={`nt-bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#EFF5FF" />
          <stop offset="100%" stopColor="#FFFBEB" />
        </linearGradient>
        <linearGradient id={`nt-palm-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#DCEAFF" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="320" height="156" rx="16" fill={`url(#nt-bg-${uid})`} />

      <g transform="translate(-8, 2)">
        {ANAT_FINGERS.map((d, idx) => {
          const isTarget = idx === target;
          const isNeighbor = idx >= 1 && Math.abs(idx - target) === 1;
          return (
            <path
              key={idx}
              d={d}
              fill={isTarget ? "#93C5FD" : isNeighbor ? "#FDE68A" : "#E8F0FE"}
              stroke={isTarget ? "#2563EB" : isNeighbor ? "#D97706" : "#93C5FD"}
              strokeWidth={isTarget ? 2 : 1.3}
              strokeLinejoin="round"
            />
          );
        })}
        <path d={ANAT_PALM} fill={`url(#nt-palm-${uid})`} stroke="#93C5FD" strokeWidth="1.4" />
        {/* Tendon lines descending from 4 fingers */}
        <g stroke="#64748B" strokeWidth="1.8" strokeLinecap="round" opacity="0.4">
          <path d="M92 78 L98 134" />
          <path d="M107 76 L106 134" />
          <path d="M120 79 L113 134" />
          <path d="M133 88 L120 134" />
        </g>
        {/* Glowing intertendinous bridge */}
        <path
          d="M106 94 Q113 84 120 96 Q126 88 132 100"
          fill="none"
          stroke="#F59E0B"
          strokeWidth="4"
          strokeLinecap="round"
        />
        <circle cx="106" cy="94" r="4" fill="#D97706" stroke="#FFFFFF" strokeWidth="1.5" />
        <circle cx="120" cy="96" r="4.5" fill="#D97706" stroke="#FFFFFF" strokeWidth="1.5" />
        <circle cx="132" cy="100" r="4" fill="#D97706" stroke="#FFFFFF" strokeWidth="1.5" />
      </g>

      <rect x="176" y="42" width="124" height="72" rx="16" fill="#FFFFFF" stroke="#FDE68A" />
      <circle cx="196" cy="66" r="5" fill="#F59E0B" />
      <text x="208" y="71" fontSize="14" fontWeight="700" fill="#B45309">
        共用肌腱
      </text>
      <text x="238" y="96" textAnchor="middle" fontSize="13.5" fontWeight="500" fill="#475569">
        邻指微动很正常
      </text>
    </svg>
  );
}

/** 5. Two-stage extension full cycle with anatomical closed & open hands. */
function ExtensionFullCycleSvg() {
  const uid = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 320 154" className="iui-svg" role="img" aria-label="握拳到五指舒展两步循环">
      <defs>
        <linearGradient id={`ex-a-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#EFF6FF" />
          <stop offset="100%" stopColor="#E0ECFF" />
        </linearGradient>
        <linearGradient id={`ex-b-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ECFDF5" />
          <stop offset="100%" stopColor="#D8F8EA" />
        </linearGradient>
      </defs>

      {/* Stage 1: Gentle Fist */}
      <rect x="4" y="6" width="132" height="142" rx="16" fill={`url(#ex-a-${uid})`} stroke="#BFDBFE" strokeWidth="1.3" />
      <g transform="translate(26, 20)">
        <rect x="20" y="38" width="50" height="44" rx="18" fill="#FFFFFF" stroke="#3B82F6" strokeWidth="1.8" />
        <rect x="22" y="28" width="12" height="24" rx="6" fill="#93C5FD" stroke="#2563EB" strokeWidth="1.4" />
        <rect x="34" y="24" width="12" height="28" rx="6" fill="#93C5FD" stroke="#2563EB" strokeWidth="1.4" />
        <rect x="46" y="26" width="12" height="26" rx="6" fill="#93C5FD" stroke="#2563EB" strokeWidth="1.4" />
        <rect x="57" y="32" width="11" height="22" rx="5.5" fill="#93C5FD" stroke="#2563EB" strokeWidth="1.4" />
        <path d="M18 56 C24 44, 48 44, 54 54 C56 60, 48 64, 40 62 C30 60, 22 62, 18 56 Z" fill="#60A5FA" stroke="#1D4ED8" strokeWidth="1.4" />
      </g>
      <text x="70" y="128" textAnchor="middle" fontSize="14" fontWeight="700" fill="#1E3A8A">
        1 · 轻握停稳
      </text>

      {/* Connector arrow */}
      <path d="M144 74 L174 74" stroke="#2563EB" strokeWidth="3" strokeLinecap="round" />
      <path d="M167 66 L176 74 L167 82" fill="none" stroke="#2563EB" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />

      {/* Stage 2: Open anatomical hand */}
      <rect x="184" y="6" width="132" height="142" rx="16" fill={`url(#ex-b-${uid})`} stroke="#A7F3D0" strokeWidth="1.3" />
      <g transform="translate(174, -8) scale(0.7)">
        {ANAT_FINGERS.map((d, i) => (
          <path key={i} d={d} fill="#A7F3D0" stroke="#059669" strokeWidth="2" strokeLinejoin="round" />
        ))}
        <path d={ANAT_PALM} fill="#FFFFFF" stroke="#059669" strokeWidth="2" strokeLinejoin="round" />
      </g>
      <text x="250" y="128" textAnchor="middle" fontSize="14" fontWeight="700" fill="#065F46">
        2 · 五指舒展
      </text>
    </svg>
  );
}

/** 6. Camera framing guide with real anatomical hand inside a phone viewfinder. */
function CameraFramingGuideSvg({ params }: { params: VisualParams }) {
  const uid = useId().replace(/:/g, "");
  const issueText =
    params.issue === "lighting"
      ? "顺光更清晰"
      : params.issue === "occlusion"
        ? "掌心勿遮挡"
        : "距离 30~40cm";

  return (
    <svg viewBox="0 0 320 156" className="iui-svg" role="img" aria-label="摄像头取景指引">
      <defs>
        <linearGradient id={`cf-bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#EFF6FF" />
          <stop offset="100%" stopColor="#F5F3FF" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="320" height="156" rx="16" fill={`url(#cf-bg-${uid})`} />

      {/* Viewfinder outer rounded frame */}
      <rect x="20" y="18" width="144" height="120" rx="18" fill="#FFFFFF" stroke="#CBD9F5" strokeWidth="1.6" />
      {/* Corner brackets */}
      <g fill="none" stroke="#2563EB" strokeWidth="3" strokeLinecap="round">
        <path d="M32 42 L32 32 L44 32" />
        <path d="M152 42 L152 32 L140 32" />
        <path d="M32 114 L32 124 L44 124" />
        <path d="M152 114 L152 124 L140 124" />
      </g>
      {/* Anatomical hand inside viewfinder */}
      <g transform="translate(15, 16) scale(0.72)">
        {ANAT_FINGERS.map((d, i) => (
          <path key={i} d={d} fill="#DBEAFE" stroke="#2563EB" strokeWidth="1.8" strokeLinejoin="round" />
        ))}
        <path d={ANAT_PALM} fill="#EFF6FF" stroke="#2563EB" strokeWidth="1.8" strokeLinejoin="round" />
      </g>
      {/* Light sun icon */}
      <circle cx="136" cy="48" r="7" fill="#FBBF24" />
      <g stroke="#F59E0B" strokeWidth="1.8" strokeLinecap="round">
        <line x1="136" y1="36" x2="136" y2="38" />
        <line x1="136" y1="58" x2="136" y2="60" />
        <line x1="124" y1="48" x2="126" y2="48" />
        <line x1="146" y1="48" x2="148" y2="48" />
      </g>

      {/* Clean guidance pills */}
      <rect x="180" y="34" width="122" height="38" rx="12" fill="#FFFFFF" stroke="#D5E3FC" />
      <text x="241" y="58" textAnchor="middle" fontSize="14" fontWeight="700" fill="#1E3A8A">
        整手入框
      </text>
      <rect x="180" y="84" width="122" height="38" rx="12" fill="#EEF4FF" stroke="#BFDBFE" />
      <text x="241" y="108" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#2563EB">
        {issueText}
      </text>
    </svg>
  );
}

/** 7. Polished warm soak thermometer with safe 38-40C callout. */
function WarmSoakThermometerSvg() {
  const uid = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 320 152" className="iui-svg" role="img" aria-label="温水放松安全温度区间">
      <defs>
        <linearGradient id={`ws-bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ECFEFF" />
          <stop offset="100%" stopColor="#F0FDF4" />
        </linearGradient>
        <linearGradient id={`ws-bar-${uid}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#60A5FA" />
          <stop offset="36%" stopColor="#10B981" />
          <stop offset="62%" stopColor="#10B981" />
          <stop offset="100%" stopColor="#F87171" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="320" height="152" rx="16" fill={`url(#ws-bg-${uid})`} />

      {/* Warm water steam waves */}
      <g fill="none" stroke="#10B981" strokeWidth="2.2" strokeLinecap="round" opacity="0.55">
        <path d="M138 30 Q144 22 138 14" />
        <path d="M156 30 Q162 22 156 14" />
        <path d="M174 30 Q180 22 174 14" />
      </g>

      {/* Safe callout badge */}
      <rect x="98" y="36" width="118" height="34" rx="17" fill="#10B981" />
      <text x="157" y="58" textAnchor="middle" fontSize="14" fontWeight="700" fill="#FFFFFF">
        38~40℃ 舒适
      </text>
      <path d="M151 70 L157 78 L163 70 Z" fill="#10B981" />

      {/* Continuous rounded temperature spectrum */}
      <rect x="26" y="82" width="268" height="22" rx="11" fill={`url(#ws-bar-${uid})`} stroke="#FFFFFF" strokeWidth="2.5" />
      {/* Active zone highlight brackets */}
      <rect x="114" y="79" width="86" height="28" rx="12" fill="none" stroke="#047857" strokeWidth="2.5" />

      <text x="58" y="128" textAnchor="middle" fontSize="13.5" fontWeight="600" fill="#1D4ED8">
        偏凉
      </text>
      <text x="157" y="128" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#047857">
        温热不烫
      </text>
      <text x="258" y="128" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#B91C1C">
        &gt;45℃ 过烫
      </text>
    </svg>
  );
}

/** 8. NEW: 3-stage rehabilitation pathway flowchart for plan inquiries. */
function RehabPathwayFlowSvg({ params }: { params: VisualParams }) {
  const uid = useId().replace(/:/g, "");
  const active = params.stage ?? 2;
  const stages = [
    { num: 1, label: "热身唤醒", color: "#0EA5E9", bg: "#E0F2FE" },
    { num: 2, label: "专项跟练", color: "#2563EB", bg: "#DBEAFE" },
    { num: 3, label: "趣味巩固", color: "#10B981", bg: "#D1FAE5" },
  ] as const;

  return (
    <svg viewBox="0 0 320 144" className="iui-svg" role="img" aria-label="三阶段康复流程图">
      <defs>
        <linearGradient id={`rp-bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#F0F6FF" />
          <stop offset="100%" stopColor="#F3FAF7" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="320" height="144" rx="16" fill={`url(#rp-bg-${uid})`} />
      {/* Connecting baseline track */}
      <line x1="60" y1="58" x2="260" y2="58" stroke="#CBD9F5" strokeWidth="4" strokeLinecap="round" />

      {stages.map((st, i) => {
        const cx = 60 + i * 100;
        const isOn = active === st.num;
        return (
          <g key={st.num}>
            <rect
              x={cx - 42}
              y={22}
              width="84"
              height="98"
              rx="16"
              fill={isOn ? "#FFFFFF" : "rgba(255,255,255,0.68)"}
              stroke={isOn ? st.color : "#DDE6F7"}
              strokeWidth={isOn ? 2.2 : 1.3}
            />
            <circle cx={cx} cy={58} r="18" fill={isOn ? st.color : st.bg} />
            <text
              x={cx}
              y={64}
              textAnchor="middle"
              fontSize="15"
              fontWeight="800"
              fill={isOn ? "#FFFFFF" : st.color}
            >
              {st.num}
            </text>
            <text
              x={cx}
              y={102}
              textAnchor="middle"
              fontSize="13.5"
              fontWeight={isOn ? "700" : "600"}
              fill={isOn ? "#0F2447" : "#4A607E"}
            >
              {st.label}
            </text>
            {i < 2 && (
              <path
                d={`M ${cx + 46} 58 L ${cx + 54} 58 M ${cx + 51} 53 L ${cx + 56} 58 L ${cx + 51} 63`}
                fill="none"
                stroke="#64748B"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** 9. NEW: Proportional single-session training rhythm bar. */
function DailySessionRhythmSvg() {
  const uid = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 320 132" className="iui-svg" role="img" aria-label="单次训练时间节奏">
      <defs>
        <linearGradient id={`ds-bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#EFF6FF" />
          <stop offset="100%" stopColor="#F5F3FF" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="320" height="132" rx="16" fill={`url(#ds-bg-${uid})`} />
      {/* Proportional 3-segment capsule bar */}
      <rect x="18" y="42" width="70" height="32" rx="12" fill="#38BDF8" />
      <rect x="94" y="42" width="136" height="32" rx="12" fill="#2563EB" />
      <rect x="236" y="42" width="66" height="32" rx="12" fill="#10B981" />

      <text x="53" y="63" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#FFFFFF">
        放松
      </text>
      <text x="162" y="63" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#FFFFFF">
        核心跟练
      </text>
      <text x="269" y="63" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#FFFFFF">
        收尾
      </text>

      <text x="53" y="100" textAnchor="middle" fontSize="13.5" fontWeight="600" fill="#0369A1">
        20%
      </text>
      <text x="162" y="100" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#1D4ED8">
        60%
      </text>
      <text x="269" y="100" textAnchor="middle" fontSize="13.5" fontWeight="600" fill="#047857">
        20%
      </text>
    </svg>
  );
}

/** 10. NEW: Gentle recovery pacing wave contrasting activity vs rest. */
function RecoveryPacingRhythmSvg() {
  const uid = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 320 140" className="iui-svg" role="img" aria-label="练休平衡波浪节奏">
      <defs>
        <linearGradient id={`rr-bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#F0FDF9" />
          <stop offset="100%" stopColor="#EFF6FF" />
        </linearGradient>
        <linearGradient id={`rr-fill-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#10B981" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#10B981" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="320" height="140" rx="16" fill={`url(#rr-bg-${uid})`} />
      {/* Comfort ceiling */}
      <line x1="20" y1="40" x2="300" y2="40" stroke="#94A3B8" strokeWidth="1.6" strokeDasharray="5 5" />
      {/* Wave fill & stroke */}
      <path
        d="M24 98 C58 98, 66 46, 100 46 C134 46, 142 98, 176 98 C210 98, 218 52, 252 52 C276 52, 286 86, 298 94 L298 112 L24 112 Z"
        fill={`url(#rr-fill-${uid})`}
      />
      <path
        d="M24 98 C58 98, 66 46, 100 46 C134 46, 142 98, 176 98 C210 98, 218 52, 252 52 C276 52, 286 86, 298 94"
        fill="none"
        stroke="#059669"
        strokeWidth="3.5"
        strokeLinecap="round"
      />
      <circle cx="100" cy="46" r="5.5" fill="#2563EB" stroke="#FFFFFF" strokeWidth="2" />
      <circle cx="176" cy="98" r="5.5" fill="#10B981" stroke="#FFFFFF" strokeWidth="2" />
      <circle cx="252" cy="52" r="5.5" fill="#2563EB" stroke="#FFFFFF" strokeWidth="2" />

      <text x="100" y="31" textAnchor="middle" fontSize="13" fontWeight="700" fill="#1D4ED8">
        轻练微酸
      </text>
      <text x="176" y="126" textAnchor="middle" fontSize="13" fontWeight="700" fill="#047857">
        放松歇一歇
      </text>
      <text x="252" y="36" textAnchor="middle" fontSize="13" fontWeight="700" fill="#1D4ED8">
        循序再来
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
    case "rehab_pathway_flow":
      return <RehabPathwayFlowSvg params={params} />;
    case "daily_session_rhythm":
      return <DailySessionRhythmSvg />;
    case "recovery_pacing_rhythm":
      return <RecoveryPacingRhythmSvg />;
    case "five_finger_hand_map":
      return (
        <HandStatusMiniSvg
          hand={params.hand}
          fingerStatus={params.fingerStatus}
          activeFinger={params.finger}
        />
      );
  }
}
