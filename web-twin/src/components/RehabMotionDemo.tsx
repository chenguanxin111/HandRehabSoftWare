/**
 * 精细矢量运动学循环动图组件（60fps rAF 驱动的多关节解剖手掌 SVG 动画）：
 * - 采用“外轮廓联合描边 + 无缝渐变填充 + 细微关节折痕 + 掌心投影”工艺，消除生硬分段感；
 * - 自动适配左手/右手镜像，动态高亮用户当前重点偏弱手指；
 * - 三种康复动作示范：
 *   1) extension（五指舒缓伸展）：远端→中端→近端生物力学顺序卷曲成柔和握拳，再匀速扇形舒展并伴指尖光晕；
 *   2) orchard（抓取苹果游戏）：手掌中心与苹果坐标数学对齐，掌背在后→苹果稳居掌心正中→五指环绕覆于苹果前方抓起并放入果篮；
 *   3) pinch（拇指对指练习）：拇指与目标指沿柔弧对触成“O”形并绽放翠绿涟漪，其余三指保持自然伸直。
 */

import { useEffect, useId, useState } from "react";

import type { TrainingHand } from "../types/protocol";

export type MotionDemoKind = "extension" | "orchard" | "pinch";

interface Pt {
  x: number;
  y: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(t: number): number {
  return Math.max(0, Math.min(1, t));
}

function easeInOutSine(t: number): number {
  const c = clamp01(t);
  return 0.5 - 0.5 * Math.cos(Math.PI * c);
}

function quadBezier(p0: Pt, p1: Pt, p2: Pt, t: number): Pt {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
}

/** 构造一根带圆润端帽与自然收窄的指节胶囊路径。 */
function capsuleSegmentPath(
  a: Pt,
  b: Pt,
  rStart: number,
  rEnd: number
): string {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.25) {
    const r = Math.max(rStart, rEnd);
    return `M ${(a.x - r).toFixed(2)} ${a.y.toFixed(2)} a ${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${(r * 2).toFixed(2)} 0 a ${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${(-r * 2).toFixed(2)} 0 Z`;
  }
  const nx = -dy / len;
  const ny = dx / len;

  const aL = { x: a.x + nx * rStart, y: a.y + ny * rStart };
  const aR = { x: a.x - nx * rStart, y: a.y - ny * rStart };
  const bL = { x: b.x + nx * rEnd, y: b.y + ny * rEnd };
  const bR = { x: b.x - nx * rEnd, y: b.y - ny * rEnd };

  return (
    `M ${aL.x.toFixed(2)} ${aL.y.toFixed(2)} ` +
    `L ${bL.x.toFixed(2)} ${bL.y.toFixed(2)} ` +
    `A ${rEnd.toFixed(2)} ${rEnd.toFixed(2)} 0 0 0 ${bR.x.toFixed(2)} ${bR.y.toFixed(2)} ` +
    `L ${aR.x.toFixed(2)} ${aR.y.toFixed(2)} ` +
    `A ${rStart.toFixed(2)} ${rStart.toFixed(2)} 0 0 0 ${aL.x.toFixed(2)} ${aL.y.toFixed(2)} Z`
  );
}

interface ArticulatedFinger {
  index: number;
  mcp: Pt;
  pip: Pt;
  dip: Pt;
  tip: Pt;
  widthBase: number;
  flex: number;
}

/** 局部手掌几何中心（120×120 画布，左手掌心朝前坐标系），用于苹果抓握精准居中对齐。 */
const PALM_CENTER_LOCAL: Pt = { x: 59, y: 74 };

const FINGER_SPECS = [
  // 0 拇指（自然外展 + 握拳时沿弧线轻搭在食指中指前方）
  {
    mcp: { x: 35, y: 79 },
    openPip: { x: 24.5, y: 69.5 },
    openDip: { x: 16.5, y: 60.5 },
    openTip: { x: 11.5, y: 53.5 },
    ctrlPip: { x: 32, y: 63 },
    ctrlTip: { x: 38, y: 54 },
    fistPip: { x: 43, y: 73 },
    fistDip: { x: 52, y: 70 },
    fistTip: { x: 59, y: 70.5 },
    widthBase: 5.3,
  },
  // 1 食指
  {
    mcp: { x: 43, y: 55.5 },
    openPip: { x: 39.2, y: 40.5 },
    openDip: { x: 36.2, y: 28.5 },
    openTip: { x: 34.0, y: 19.5 },
    ctrlPip: { x: 41.5, y: 45 },
    ctrlTip: { x: 40.5, y: 43 },
    fistPip: { x: 44.5, y: 55.5 },
    fistDip: { x: 46.2, y: 63.5 },
    fistTip: { x: 47.8, y: 70.0 },
    widthBase: 4.5,
  },
  // 2 中指
  {
    mcp: { x: 56, y: 51.5 },
    openPip: { x: 55.8, y: 34.5 },
    openDip: { x: 55.8, y: 21.5 },
    openTip: { x: 55.8, y: 11.8 },
    ctrlPip: { x: 56.0, y: 40.5 },
    ctrlTip: { x: 56.2, y: 39.0 },
    fistPip: { x: 56.2, y: 53.5 },
    fistDip: { x: 56.5, y: 62.5 },
    fistTip: { x: 56.8, y: 69.8 },
    widthBase: 4.7,
  },
  // 3 无名指
  {
    mcp: { x: 69, y: 54.0 },
    openPip: { x: 72.2, y: 38.8 },
    openDip: { x: 74.6, y: 27.0 },
    openTip: { x: 76.4, y: 18.2 },
    ctrlPip: { x: 70.5, y: 44.0 },
    ctrlTip: { x: 71.2, y: 42.5 },
    fistPip: { x: 67.8, y: 55.5 },
    fistDip: { x: 66.2, y: 63.8 },
    fistTip: { x: 65.0, y: 70.2 },
    widthBase: 4.5,
  },
  // 4 小指
  {
    mcp: { x: 80, y: 60.0 },
    openPip: { x: 85.4, y: 48.2 },
    openDip: { x: 89.6, y: 39.2 },
    openTip: { x: 92.8, y: 32.0 },
    ctrlPip: { x: 82.0, y: 52.0 },
    ctrlTip: { x: 83.2, y: 50.5 },
    fistPip: { x: 78.2, y: 60.5 },
    fistDip: { x: 75.8, y: 67.2 },
    fistTip: { x: 73.8, y: 72.5 },
    widthBase: 4.0,
  },
] as const;

/**
 * 生物力学顺序关节屈曲插值：
 * 远端指节（DIP/Tip）先卷曲，中端（PIP）次之，近端（MCP）随后收拢向掌心，
 * 避免僵硬等比缩短，呈现出真实流畅的逐节卷握与扇形展开。
 */
function computeArticulatedFinger(index: number, flex: number): ArticulatedFinger {
  const s = FINGER_SPECS[index];
  const f = clamp01(flex);

  // 远端先行、近端略滞后的级联节奏
  const fPip = easeInOutSine(clamp01((f - 0.12) / 0.88));
  const fDip = easeInOutSine(clamp01((f - 0.04) / 0.92));
  const fTip = easeInOutSine(clamp01(f / 0.92));

  const pip = quadBezier(s.openPip, s.ctrlPip, s.fistPip, fPip);
  const dip = {
    x: lerp(s.openDip.x, s.fistDip.x, fDip),
    y: lerp(s.openDip.y, s.fistDip.y, fDip),
  };
  const tip = quadBezier(s.openTip, s.ctrlTip, s.fistTip, fTip);

  return {
    index,
    mcp: s.mcp,
    pip,
    dip,
    tip,
    widthBase: s.widthBase,
    flex: f,
  };
}

/** 渲染单根“外轮廓联合描边 + 无缝渐变填充 + 细微折痕 + 握拳掌心投影”有机手指。 */
function OrganicFingerView({
  finger,
  uid,
  isFocus,
  isPinchActive,
  dimNonFocus,
  highlightOpenGlow,
}: {
  finger: ArticulatedFinger;
  uid: string;
  isFocus: boolean;
  isPinchActive: boolean;
  dimNonFocus: boolean;
  highlightOpenGlow: number;
}) {
  const useAccent = isFocus || isPinchActive;
  const fillId = isFocus
    ? `rmd-focus-${uid}`
    : isPinchActive
      ? `rmd-pinch-${uid}`
      : `rmd-finger-${uid}`;
  const stroke = isFocus ? "#EF4444" : isPinchActive ? "#059669" : "#3B82F6";
  const creaseColor = isFocus ? "#DC2626" : isPinchActive ? "#047857" : "#2563EB";
  const opacity = dimNonFocus && !useAccent ? 0.5 : 1;

  const r0 = finger.widthBase;
  const r1 = finger.widthBase * 0.9;
  const r2 = finger.widthBase * 0.82;
  const r3 = finger.widthBase * 0.74;

  const p1 = capsuleSegmentPath(finger.mcp, finger.pip, r0, r1);
  const p2 = capsuleSegmentPath(finger.pip, finger.dip, r1, r2);
  const p3 = capsuleSegmentPath(finger.dip, finger.tip, r2, r3);

  // 计算 PIP / DIP 垂直方向短折痕
  const creaseLine = (from: Pt, at: Pt, halfW: number) => {
    const dx = at.x - from.x;
    const dy = at.y - from.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * halfW;
    const ny = (dx / len) * halfW;
    return `M ${(at.x - nx).toFixed(2)} ${(at.y - ny).toFixed(2)} L ${(at.x + nx).toFixed(2)} ${(at.y + ny).toFixed(2)}`;
  };

  return (
    <g opacity={opacity}>
      {/* 握拳卷曲时，指腹落在掌心上方的柔和投影，增强立体纵深感 */}
      {finger.flex > 0.45 && (
        <ellipse
          cx={finger.tip.x}
          cy={finger.tip.y + 3.2}
          rx={r3 * 1.15}
          ry={r3 * 0.7}
          fill="#1E3A8A"
          opacity={((finger.flex - 0.45) / 0.55) * 0.16}
        />
      )}

      {/* Pass 1：联合外轮廓描边（合并三节指骨为一根连续圆润手指，无生硬横向接缝） */}
      <g
        fill={stroke}
        stroke={stroke}
        strokeWidth={useAccent ? 2.8 : 2.3}
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path d={p1} />
        <path d={p2} />
        <path d={p3} />
      </g>

      {/* Pass 2：无缝渐变填充覆盖内部接缝，形成光滑连续的解剖手指 */}
      <g fill={`url(#${fillId})`} stroke="none">
        <path d={p1} />
        <path d={p2} />
        <path d={p3} />
      </g>

      {/* Pass 3：精细关节微折痕（伸展时清淡，弯曲时柔和加深） */}
      {finger.flex < 0.78 && (
        <>
          <path
            d={creaseLine(finger.mcp, finger.pip, r1 * 0.56)}
            stroke={creaseColor}
            strokeWidth="0.95"
            strokeLinecap="round"
            opacity={0.22 + finger.flex * 0.25}
          />
          <path
            d={creaseLine(finger.pip, finger.dip, r2 * 0.52)}
            stroke={creaseColor}
            strokeWidth="0.85"
            strokeLinecap="round"
            opacity={0.2 + finger.flex * 0.25}
          />
        </>
      )}

      {/* 卷曲态下的圆润指节高光帽（清晰表现指腹扣向掌心） */}
      {finger.flex > 0.55 && (
        <circle
          cx={finger.tip.x}
          cy={finger.tip.y}
          r={r3 * 0.86}
          fill={`url(#${fillId})`}
          stroke={stroke}
          strokeWidth="1.05"
          opacity={clamp01((finger.flex - 0.55) / 0.35)}
        />
      )}

      {/* 指尖柔光高光点 */}
      <circle
        cx={finger.tip.x - 0.7}
        cy={finger.tip.y - 0.8}
        r={r3 * 0.36}
        fill="#FFFFFF"
        opacity={useAccent ? 0.65 : 0.48}
      />

      {/* 全张开到位光晕 / 重点偏弱手指呼吸环 */}
      {(highlightOpenGlow > 0.05 || (isFocus && highlightOpenGlow >= 0)) && (
        <circle
          cx={finger.tip.x}
          cy={finger.tip.y}
          r={r3 + 2.2 + highlightOpenGlow * 4.2}
          fill="none"
          stroke={isFocus ? "#EF4444" : "#38BDF8"}
          strokeWidth={isFocus ? 1.45 : 1.1}
          opacity={
            isFocus ? 0.32 + highlightOpenGlow * 0.48 : highlightOpenGlow * 0.58
          }
        />
      )}
    </g>
  );
}

/** 渲染解剖手掌，可选在手掌与前层卷曲手指之间插入物体（如掌心正中的红苹果！）。 */
function LayeredArticulatedHand({
  uid,
  flex5,
  focusFinger,
  highlightOpenGlow = 0,
  customFingers,
  dimNonFocus = false,
  palmPayload,
}: {
  uid: string;
  flex5: [number, number, number, number, number];
  focusFinger: number;
  highlightOpenGlow?: number;
  customFingers?: Partial<Record<number, ArticulatedFinger>>;
  dimNonFocus?: boolean;
  /** 可选：嵌入掌心与前层抓握手指之间的物体（例如抓取苹果时的苹果）。 */
  palmPayload?: React.ReactNode;
}) {
  const fingers = [0, 1, 2, 3, 4].map(
    (idx) => customFingers?.[idx] ?? computeArticulatedFinger(idx, flex5[idx])
  );

  // 伸直手指在掌背层，高屈曲手指（含握拳时的拇指）自然覆于掌心与掌中苹果前方
  const backFingers = fingers.filter((f) => f.flex < 0.48);
  const frontFingers = fingers.filter((f) => f.flex >= 0.48);
  // 拇指放最后渲染，使其自然轻搭在其余四指指节前方
  frontFingers.sort((a, b) => (a.index === 0 ? 1 : b.index === 0 ? -1 : a.index - b.index));

  const renderFinger = (f: ArticulatedFinger) => {
    const isFocus = f.index === focusFinger;
    const isPinchActive =
      dimNonFocus &&
      (f.index === 0 || f.index === (focusFinger > 0 ? focusFinger : 1));
    return (
      <OrganicFingerView
        key={`of-${f.index}`}
        finger={f}
        uid={uid}
        isFocus={isFocus}
        isPinchActive={isPinchActive}
        dimNonFocus={dimNonFocus}
        highlightOpenGlow={highlightOpenGlow}
      />
    );
  };

  return (
    <g>
      {backFingers.map(renderFinger)}

      {/* 精细手掌与腕部轮廓 */}
      <path
        d="M36 56.5 C46 49.5, 68 49.5, 81 57.5 C86 61, 88 67.5, 87 76.5 C86 86, 81 94.5, 75 100 C73 102, 72 104.5, 72 108.5 C72 110.5, 70.5 112, 68.5 112 L49.5 112 C47.5 112, 46 110.5, 46 108.5 C46 104.5, 45 102, 43 99.6 C35.5 92, 32.5 82.5, 33 71.5 C33.4 64, 34 59, 36 56.5 Z"
        fill={`url(#rmd-palm-${uid})`}
        stroke="#3B82F6"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      {/* 掌心柔和解剖纹路 */}
      <path
        d="M41 75 C51 70, 67 70, 78 76"
        fill="none"
        stroke="#60A5FA"
        strokeWidth="1.05"
        strokeLinecap="round"
        opacity="0.48"
      />
      <path
        d="M39 83.5 C47 84, 52 90.5, 51 98.5"
        fill="none"
        stroke="#60A5FA"
        strokeWidth="1.0"
        strokeLinecap="round"
        opacity="0.4"
      />

      {/* 掌心中间层：用于承载正中抓握的苹果 */}
      {palmPayload}

      {/* 前层卷曲手指：自然包覆在掌心与苹果前方 */}
      {frontFingers.map(renderFinger)}
    </g>
  );
}

/** 计算当前动作循环的实时阶段提示语，用于大号弹窗或卡片副标签。 */
export function getDemoPhaseLabel(kind: MotionDemoKind, phase01: number): string {
  if (kind === "extension") {
    if (phase01 < 0.34) return "缓慢张开五指";
    if (phase01 < 0.56) return "张开到位 · 停 1 秒";
    if (phase01 < 0.86) return "逐节匀速握拢";
    return "放松准备下一拍";
  }
  if (kind === "orchard") {
    if (phase01 < 0.24) return "掌心对准苹果";
    if (phase01 < 0.46) return "五指环绕抓稳";
    if (phase01 < 0.74) return "平稳移至果篮";
    if (phase01 < 0.90) return "张开手松放落篮";
    return "准备摘下一颗";
  }
  if (phase01 < 0.36) return "拇指与指腹靠拢";
  if (phase01 < 0.62) return "轻触成 O 形 · 停 1 秒";
  if (phase01 < 0.88) return "缓慢打开放松";
  return "其余三指保持伸直";
}

/** 精致红苹果小部件（含高光、果蒂、绿叶与抓握金光圈）。 */
function GlossyApple({
  uid,
  x,
  y,
  scale = 1,
  graspBurst = 0,
}: {
  uid: string;
  x: number;
  y: number;
  scale?: number;
  graspBurst?: number;
}) {
  return (
    <g transform={`translate(${x.toFixed(1)}, ${y.toFixed(1)}) scale(${scale.toFixed(2)})`}>
      <circle cx="0" cy="0" r="11.5" fill={`url(#rmd-apple-${uid})`} />
      <ellipse
        cx="-3.8"
        cy="-4.2"
        rx="3.2"
        ry="2.0"
        transform="rotate(-28 -3.8 -4.2)"
        fill="#FFFFFF"
        opacity="0.58"
      />
      <path
        d="M0 -11 Q1.2 -16.5, 3.5 -17.5"
        fill="none"
        stroke="#78350F"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <ellipse
        cx="5.0"
        cy="-13.6"
        rx="4.2"
        ry="2.2"
        transform="rotate(-22 5.0 -13.6)"
        fill="#22C55E"
      />
      {graspBurst > 0.05 && (
        <circle
          cx="0"
          cy="0"
          r={13 + graspBurst * 9}
          fill="none"
          stroke="#F59E0B"
          strokeWidth="2.1"
          opacity={graspBurst * 0.85}
        />
      )}
    </g>
  );
}

/** 精细矢量循环动图舞台组件。 */
export function RehabMotionDemo({
  kind,
  hand,
  focusFinger = -1,
  size = 82,
  showPhasePill = false,
}: {
  kind: MotionDemoKind;
  hand: TrainingHand;
  focusFinger?: number;
  size?: number;
  showPhasePill?: boolean;
}) {
  const uid = useId().replace(/:/g, "");
  const [phase, setPhase] = useState(0);

  useEffect(() => {
    let rafId = 0;
    const cycleMs = kind === "orchard" ? 3600 : 3200;
    const start = performance.now();
    const tick = (now: number) => {
      setPhase(((now - start) % cycleMs) / cycleMs);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [kind]);

  const isRight = hand === "right";
  const phaseLabel = getDemoPhaseLabel(kind, phase);

  // ---------- 1. 五指舒缓伸展参数 ----------
  let extFlex = 0;
  let extGlow = 0;
  if (kind === "extension") {
    if (phase < 0.34) {
      extFlex = lerp(0.95, 0.0, easeInOutSine(phase / 0.34));
      extGlow = clamp01((phase - 0.24) / 0.1) * 0.6;
    } else if (phase < 0.56) {
      extFlex = 0.0;
      extGlow = 0.65 + 0.35 * Math.sin(((phase - 0.34) / 0.22) * Math.PI);
    } else if (phase < 0.86) {
      extFlex = lerp(0.0, 0.95, easeInOutSine((phase - 0.56) / 0.3));
      extGlow = 0;
    } else {
      extFlex = 0.95;
      extGlow = 0;
    }
  }

  // ---------- 2. 果园抓苹果参数（苹果严格对齐掌心正中） ----------
  const HAND_SCALE = 0.72;
  const TREE_APPLE: Pt = { x: 56, y: 40 };
  const BASKET_DROP: Pt = { x: 64, y: 74 };

  let palmWorldX = 50;
  let palmWorldY = 68;
  let orchardFlex = 0.06;
  let appleInHand = false;
  let freeAppleX = TREE_APPLE.x;
  let freeAppleY = TREE_APPLE.y;
  let appleScale = 1;
  let graspBurst = 0;
  let basketBounce = 0;

  if (kind === "orchard") {
    if (phase < 0.24) {
      // 张开手掌迎向树上苹果，使掌心精准对准苹果中心
      const k = easeInOutSine(phase / 0.24);
      palmWorldX = lerp(48, TREE_APPLE.x, k);
      palmWorldY = lerp(68, TREE_APPLE.y, k);
      orchardFlex = lerp(0.16, 0.02, k);
      appleInHand = false;
      freeAppleX = TREE_APPLE.x;
      freeAppleY = TREE_APPLE.y;
    } else if (phase < 0.46) {
      // 苹果已稳稳位于掌心正中，五指环绕包覆抓取
      const k = easeInOutSine((phase - 0.24) / 0.22);
      palmWorldX = TREE_APPLE.x;
      palmWorldY = TREE_APPLE.y;
      orchardFlex = lerp(0.02, 0.84, k);
      appleInHand = true;
      graspBurst = Math.sin(k * Math.PI);
    } else if (phase < 0.74) {
      // 带着掌心苹果平稳移至果篮正上方
      const k = easeInOutSine((phase - 0.46) / 0.28);
      palmWorldX = lerp(TREE_APPLE.x, BASKET_DROP.x, k);
      palmWorldY = lerp(TREE_APPLE.y, BASKET_DROP.y, k);
      orchardFlex = 0.84;
      appleInHand = true;
    } else if (phase < 0.9) {
      // 张开五指，苹果从掌心顺畅落入果篮
      const k = easeInOutSine((phase - 0.74) / 0.16);
      palmWorldX = BASKET_DROP.x;
      palmWorldY = lerp(BASKET_DROP.y, BASKET_DROP.y - 5, k);
      orchardFlex = lerp(0.84, 0.05, k);
      appleInHand = false;
      freeAppleX = BASKET_DROP.x;
      freeAppleY = lerp(BASKET_DROP.y, 92, k);
      appleScale = lerp(1.0, 0.86, k);
      basketBounce = Math.sin(k * Math.PI) * 2.4;
    } else {
      // 手掌回位，树枝长出新苹果
      const k = easeInOutSine((phase - 0.9) / 0.1);
      palmWorldX = lerp(BASKET_DROP.x, 48, k);
      palmWorldY = lerp(BASKET_DROP.y - 5, 68, k);
      orchardFlex = lerp(0.05, 0.16, k);
      appleInHand = false;
      freeAppleX = TREE_APPLE.x;
      freeAppleY = lerp(TREE_APPLE.y - 5, TREE_APPLE.y, k);
      appleScale = lerp(0.25, 1.0, k);
    }
  }

  // 由目标掌心坐标反算 SVG 平移量，确保掌心 (59, 74) 精确落在 (palmWorldX, palmWorldY)
  const handTx = palmWorldX - PALM_CENTER_LOCAL.x * HAND_SCALE;
  const handTy = palmWorldY - PALM_CENTER_LOCAL.y * HAND_SCALE;

  // ---------- 3. 拇指对指“O”形参数 ----------
  let pinchK = 0;
  let pinchRipple = 0;
  const pinchPartner = focusFinger >= 1 && focusFinger <= 4 ? focusFinger : 1;
  const pinchCustom: Partial<Record<number, ArticulatedFinger>> = {};

  if (kind === "pinch") {
    if (phase < 0.36) {
      pinchK = easeInOutSine(phase / 0.36);
    } else if (phase < 0.62) {
      pinchK = 1;
      pinchRipple = clamp01((phase - 0.36) / 0.26);
    } else if (phase < 0.88) {
      pinchK = 1 - easeInOutSine((phase - 0.62) / 0.26);
    } else {
      pinchK = 0;
    }

    const meetPt: Pt =
      pinchPartner === 1
        ? { x: 37, y: 41 }
        : pinchPartner === 2
          ? { x: 45, y: 39 }
          : pinchPartner === 3
            ? { x: 53, y: 41 }
            : { x: 59, y: 45 };

    const openThumb = computeArticulatedFinger(0, 0.03);
    const openPartner = computeArticulatedFinger(pinchPartner, 0.03);

    pinchCustom[0] = {
      index: 0,
      mcp: openThumb.mcp,
      pip: quadBezier(
        openThumb.pip,
        { x: 24, y: 61 },
        { x: meetPt.x - 11, y: meetPt.y + 19 },
        pinchK
      ),
      dip: quadBezier(
        openThumb.dip,
        { x: 22, y: 50 },
        { x: meetPt.x - 9, y: meetPt.y + 8 },
        pinchK
      ),
      tip: quadBezier(
        openThumb.tip,
        { x: 24, y: 43 },
        { x: meetPt.x - 2.1, y: meetPt.y + 1.4 },
        pinchK
      ),
      widthBase: openThumb.widthBase,
      flex: pinchK * 0.35,
    };

    pinchCustom[pinchPartner] = {
      index: pinchPartner,
      mcp: openPartner.mcp,
      pip: quadBezier(
        openPartner.pip,
        { x: meetPt.x + 12, y: meetPt.y - 4 },
        { x: meetPt.x + 10.5, y: meetPt.y - 2 },
        pinchK
      ),
      dip: quadBezier(
        openPartner.dip,
        { x: meetPt.x + 9, y: meetPt.y - 10 },
        { x: meetPt.x + 6.5, y: meetPt.y - 6.5 },
        pinchK
      ),
      tip: quadBezier(
        openPartner.tip,
        { x: meetPt.x + 5, y: meetPt.y - 7 },
        { x: meetPt.x + 2.1, y: meetPt.y - 1.1 },
        pinchK
      ),
      widthBase: openPartner.widthBase,
      flex: pinchK * 0.35,
    };
  }

  const stageBg =
    kind === "extension"
      ? ["#EFF6FF", "#DBEAFE"]
      : kind === "orchard"
        ? ["#FFFBEB", "#FEF3C7"]
        : ["#ECFDF5", "#D1FAE5"];

  return (
    <div
      className="rmd-wrap"
      style={{ width: size, minWidth: size }}
      aria-label={`${kind} 动作矢量演示：${phaseLabel}`}
    >
      <svg
        viewBox="0 0 120 120"
        width={size}
        height={size}
        className="rmd-svg"
        role="img"
      >
        <defs>
          <linearGradient id={`rmd-bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={stageBg[0]} />
            <stop offset="100%" stopColor={stageBg[1]} />
          </linearGradient>
          <linearGradient id={`rmd-palm-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="48%" stopColor="#E0F2FE" />
            <stop offset="100%" stopColor="#BFDBFE" />
          </linearGradient>
          <linearGradient id={`rmd-finger-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#F8FBFF" />
            <stop offset="55%" stopColor="#DBEAFE" />
            <stop offset="100%" stopColor="#93C5FD" />
          </linearGradient>
          <linearGradient id={`rmd-focus-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFF1F2" />
            <stop offset="55%" stopColor="#FECDD3" />
            <stop offset="100%" stopColor="#FCA5A5" />
          </linearGradient>
          <linearGradient id={`rmd-pinch-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#ECFDF5" />
            <stop offset="55%" stopColor="#A7F3D0" />
            <stop offset="100%" stopColor="#6EE7B7" />
          </linearGradient>
          <radialGradient id={`rmd-apple-${uid}`} cx="35%" cy="32%" r="65%">
            <stop offset="0%" stopColor="#FCA5A5" />
            <stop offset="38%" stopColor="#EF4444" />
            <stop offset="100%" stopColor="#B91C1C" />
          </radialGradient>
        </defs>

        {/* 圆角舞台背景 */}
        <rect
          x="1"
          y="1"
          width="118"
          height="118"
          rx="22"
          fill={`url(#rmd-bg-${uid})`}
          stroke="rgba(148, 163, 184, 0.25)"
          strokeWidth="1.2"
        />

        {/* 动作场景层（右手自动水平镜像） */}
        <g transform={isRight ? "translate(120, 0) scale(-1, 1)" : undefined}>
          {kind === "extension" && (
            <>
              <circle
                cx="60"
                cy="62"
                r={36 + extGlow * 9}
                fill="none"
                stroke="#60A5FA"
                strokeWidth="1.2"
                strokeDasharray="4 4"
                opacity={0.32 + extGlow * 0.45}
              />
              <LayeredArticulatedHand
                uid={uid}
                flex5={[extFlex, extFlex, extFlex, extFlex, extFlex]}
                focusFinger={focusFinger}
                highlightOpenGlow={extGlow}
              />
            </>
          )}

          {kind === "orchard" && (
            <>
              {/* 果园顶部枝叶 */}
              <path
                d="M12 18 Q44 10, 90 18"
                fill="none"
                stroke="#B45309"
                strokeWidth="3"
                strokeLinecap="round"
                opacity="0.45"
              />
              <ellipse
                cx="42"
                cy="13"
                rx="8"
                ry="4"
                transform="rotate(-18 42 13)"
                fill="#34D399"
                opacity="0.72"
              />
              <ellipse
                cx="76"
                cy="14"
                rx="7"
                ry="3.6"
                transform="rotate(20 76 14)"
                fill="#10B981"
                opacity="0.65"
              />

              {/* 底部编织果篮 */}
              <g transform={`translate(0, ${basketBounce.toFixed(1)})`}>
                <path
                  d="M42 89 L86 89 L80 108 Q64 112, 48 108 Z"
                  fill="#F59E0B"
                  stroke="#B45309"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                />
                <path
                  d="M45 96 L83 96 M47 102 L81 102"
                  stroke="#D97706"
                  strokeWidth="1.1"
                  opacity="0.7"
                />
                <rect
                  x="39"
                  y="86"
                  width="50"
                  height="5"
                  rx="2.5"
                  fill="#FBBF24"
                  stroke="#B45309"
                  strokeWidth="1.2"
                />
              </g>

              {/* 抓握手掌：当苹果被抓起时，精确嵌在掌心正中 (59, 74)，前层五指自然环绕包覆在苹果前方 */}
              <g
                transform={`translate(${handTx.toFixed(1)}, ${handTy.toFixed(1)}) scale(${HAND_SCALE})`}
              >
                <LayeredArticulatedHand
                  uid={uid}
                  flex5={[
                    orchardFlex,
                    orchardFlex,
                    orchardFlex,
                    orchardFlex,
                    orchardFlex,
                  ]}
                  focusFinger={focusFinger}
                  highlightOpenGlow={0}
                  palmPayload={
                    appleInHand ? (
                      <GlossyApple
                        uid={uid}
                        x={PALM_CENTER_LOCAL.x}
                        y={PALM_CENTER_LOCAL.y}
                        scale={1.32}
                        graspBurst={graspBurst}
                      />
                    ) : null
                  }
                />
              </g>

              {/* 未被抓起/已释放落篮时的自由状态苹果 */}
              {!appleInHand && (
                <GlossyApple
                  uid={uid}
                  x={freeAppleX}
                  y={freeAppleY}
                  scale={appleScale}
                />
              )}
            </>
          )}

          {kind === "pinch" && (
            <>
              <LayeredArticulatedHand
                uid={uid}
                flex5={[0.03, 0.03, 0.03, 0.03, 0.03]}
                focusFinger={focusFinger}
                customFingers={pinchCustom}
                dimNonFocus
              />
              {pinchRipple > 0.02 && (
                <g>
                  <circle
                    cx={pinchCustom[0]?.tip.x ?? 37}
                    cy={pinchCustom[0]?.tip.y ?? 41}
                    r={4 + pinchRipple * 11}
                    fill="none"
                    stroke="#10B981"
                    strokeWidth="2.1"
                    opacity={1 - pinchRipple * 0.85}
                  />
                  <circle
                    cx={pinchCustom[0]?.tip.x ?? 37}
                    cy={pinchCustom[0]?.tip.y ?? 41}
                    r={3.1}
                    fill="#10B981"
                    opacity="0.92"
                  />
                </g>
              )}
            </>
          )}
        </g>
      </svg>

      {showPhasePill && <span className="rmd-phase-pill">{phaseLabel}</span>}
    </div>
  );
}
