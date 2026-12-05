/**
 * 实时 2D 运动学小手（P03 抓取苹果专用，沿用首页 HandIllustration 的轮廓+骨架连线+传感节点风格）：
 *
 * - 真实关键点优先：当帧携带 MediaPipe 21 点 `landmarks21`（相机系 x 向右、y 向下，与 Canvas 2D 完全一致）时，
 *   直接以 21 个真实关节坐标绘制手掌轮廓、五指胶囊、骨架连线与白芯传感节点，
 *   实现与 `HandRehab_version2026` 同等的 1:1 真实张开度、手指外展与手腕倾角，彻底杜绝指尖粘连/未张开；
 * - 仿真回退：在 `mock_glove` 无 `landmarks21` 时，自动回退至 15-DOF 2D 运动学骨架；
 * - 性能设计：高 DPI `<canvas>` + `requestAnimationFrame` 直接读取 `frameRef.current`，
 *   零 React 逐帧重渲染、零布局回流，60/120fps 轻量帧间插值（tau ≈ 18ms）。
 */

import { useEffect, useRef, type MutableRefObject } from "react";

import { createNeutralAngles15 } from "../twin/handKinematics";
import type { Angles15, HandStateFrame } from "../types/protocol";

interface Vec2 {
  x: number;
  y: number;
}

export interface StagePos {
  xPct: number;
  yPct: number;
}

export interface LiveHand2DVisualState {
  tracked: boolean;
  grasping: boolean;
  wrongHand: boolean;
  holdProgress: number;
  stage: "hanging" | "held" | "falling";
}

const WRIST: Vec2 = { x: 100, y: 186 };

/** 30Hz -> 60/120fps 轻量补帧系数（1/s，tau ≈ 18ms，顺滑且不拖泥带水）。 */
const INTERP_LAMBDA = 56;

/** MediaPipe 21 点五指链（每条链 4 段骨骼：腕/根部 -> 指尖）。 */
const LM_FINGER_CHAINS: readonly (readonly [number, number, number, number, number])[] = [
  [0, 1, 2, 3, 4], // 拇指
  [0, 5, 6, 7, 8], // 食指
  [0, 9, 10, 11, 12], // 中指
  [0, 13, 14, 15, 16], // 无名指
  [0, 17, 18, 19, 20], // 小指
];

/** 掌心轮廓顶点（用于绘制半透明医疗手掌底座）。 */
const PALM_HULL_INDICES = [0, 1, 2, 5, 9, 13, 17] as const;

/** 掌心几何中心采样点（与 Android PalmPositionTracker 一致）。 */
const PALM_CENTER_INDICES = [0, 5, 9, 13, 17] as const;

/** 各指近/中/远三节指骨的胶囊视觉宽度比例（基于 200px 标准手宽）。 */
const FINGER_CAPSULE_WIDTHS: readonly (readonly [number, number, number])[] = [
  [16, 14, 12], // 拇指
  [14.5, 12.5, 10.5], // 食指
  [15, 13, 11], // 中指
  [14, 12, 10], // 无名指
  [12.5, 10.5, 9], // 小指
];

interface FingerRig2D {
  index: number;
  mcp: Vec2;
  dir: Vec2;
  curlTarget: Vec2;
  lengths: readonly [number, number, number];
  widths: readonly [number, number, number];
  openOffsetDeg: number;
  fullSpanDeg: number;
}

/** 无 `landmarks21` 时的回退运动学骨架（如桌面仿真流）。 */
const FINGERS_2D: readonly FingerRig2D[] = [
  {
    index: 0,
    mcp: { x: 56, y: 146 },
    dir: { x: -0.74, y: -0.67 },
    curlTarget: { x: 102, y: 124 },
    lengths: [24, 21, 16],
    widths: [17, 15, 13],
    openOffsetDeg: 18,
    fullSpanDeg: 52,
  },
  {
    index: 1,
    mcp: { x: 68, y: 104 },
    dir: { x: -0.22, y: -0.975 },
    curlTarget: { x: 76, y: 128 },
    lengths: [30, 22, 16],
    widths: [15.5, 13.5, 11.5],
    openOffsetDeg: 10,
    fullSpanDeg: 68,
  },
  {
    index: 2,
    mcp: { x: 93, y: 97 },
    dir: { x: 0.0, y: -1 },
    curlTarget: { x: 95, y: 127 },
    lengths: [34, 24, 17],
    widths: [16, 14, 12],
    openOffsetDeg: 10,
    fullSpanDeg: 68,
  },
  {
    index: 3,
    mcp: { x: 118, y: 102 },
    dir: { x: 0.19, y: -0.982 },
    curlTarget: { x: 113, y: 129 },
    lengths: [31, 22, 16],
    widths: [15, 13, 11],
    openOffsetDeg: 10,
    fullSpanDeg: 68,
  },
  {
    index: 4,
    mcp: { x: 139, y: 116 },
    dir: { x: 0.38, y: -0.925 },
    curlTarget: { x: 128, y: 136 },
    lengths: [25, 18, 13],
    widths: [13.5, 11.5, 10],
    openOffsetDeg: 10,
    fullSpanDeg: 66,
  },
];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/** 回退骨架：按余弦透视缩短 + 二次卷曲，避免轻度弯曲（如 15°）时指尖回缩压在 DIP 上。 */
function solveFinger2D(
  spec: FingerRig2D,
  jointsDeg: readonly [number, number, number]
): [Vec2, Vec2, Vec2, Vec2] {
  const norm = (deg: number) =>
    clamp01((deg - spec.openOffsetDeg) / spec.fullSpanDeg);

  const f1 = norm(jointsDeg[0]);
  const f2 = norm(jointsDeg[1]);
  const f3 = norm(jointsDeg[2]);

  const p0 = spec.mcp;

  const s1 = Math.cos(f1 * Math.PI * 0.44);
  const p1: Vec2 = {
    x: lerp(p0.x + spec.dir.x * spec.lengths[0] * s1, spec.curlTarget.x, f1 * f1 * 0.28),
    y: lerp(p0.y + spec.dir.y * spec.lengths[0] * s1, spec.curlTarget.y, f1 * f1 * 0.28),
  };

  const c2 = clamp01(f1 * 0.4 + f2 * 0.6);
  const s2 = Math.cos(c2 * Math.PI * 0.55);
  const p2: Vec2 = {
    x: lerp(p1.x + spec.dir.x * spec.lengths[1] * s2, spec.curlTarget.x, c2 * c2 * 0.62),
    y: lerp(p1.y + spec.dir.y * spec.lengths[1] * s2, spec.curlTarget.y, c2 * c2 * 0.62),
  };

  const c3 = clamp01(f1 * 0.25 + f2 * 0.45 + f3 * 0.3);
  const s3 = Math.cos(c3 * Math.PI * 0.62);
  const p3: Vec2 = {
    x: lerp(p2.x + spec.dir.x * spec.lengths[2] * s3, spec.curlTarget.x, c3 * c3 * 0.85),
    y: lerp(p2.y + spec.dir.y * spec.lengths[2] * s3, spec.curlTarget.y + 6, c3 * c3 * 0.85),
  };

  return [p0, p1, p2, p3];
}

function drawAuraAndRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  grasping: boolean,
  holdProgress: number
): void {
  const glow = ctx.createRadialGradient(cx, cy, radius * 0.08, cx, cy, radius * 1.16);
  glow.addColorStop(
    0,
    grasping
      ? `rgba(16, 185, 129, ${0.24 + holdProgress * 0.22})`
      : `rgba(0, 229, 255, ${0.22 + holdProgress * 0.18})`
  );
  glow.addColorStop(1, "rgba(7, 20, 38, 0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 1.16, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.strokeStyle = grasping ? "rgba(52, 211, 153, 0.34)" : "rgba(56, 189, 248, 0.28)";
  ctx.lineWidth = 1.25;
  ctx.setLineDash([4, 5]);
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/**
 * 基于真实 MediaPipe 21 关键点绘制 2D 科技小手：
 * 1:1 还原五指张开度、外展扇形与指尖间距，同时保留首页医疗科技手掌光效与节点风格。
 */
function drawLandmarksHand2D(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  pos: StagePos,
  lm: readonly [number, number, number][],
  grasping: boolean,
  wrongHand: boolean,
  holdProgress: number
): void {
  ctx.clearRect(0, 0, width, height);

  const handSize = Math.min(188, width * 0.52);
  // worldLandmarks 以米计，成人自然伸掌高度（腕到中指尖）约 0.185m
  const pxPerMeter = handSize / 0.185;
  const scaleRatio = handSize / 200;
  const cx = (pos.xPct / 100) * width;
  const cy = (pos.yPct / 100) * height;

  // 计算掌心质心，使掌心与舞台目标点 (cx, cy) 精确重合
  let palmX = 0;
  let palmY = 0;
  for (let i = 0; i < PALM_CENTER_INDICES.length; i += 1) {
    const idx = PALM_CENTER_INDICES[i];
    palmX += lm[idx][0];
    palmY += lm[idx][1];
  }
  palmX /= PALM_CENTER_INDICES.length;
  palmY /= PALM_CENTER_INDICES.length;

  const pts: Vec2[] = new Array(21);
  for (let i = 0; i < 21; i += 1) {
    pts[i] = {
      x: cx + (lm[i][0] - palmX) * pxPerMeter,
      y: cy + (lm[i][1] - palmY) * pxPerMeter,
    };
  }

  const primaryStroke = wrongHand
    ? "#F59E0B"
    : grasping
      ? "#34D399"
      : "#38BDF8";
  const accentStroke = wrongHand
    ? "#FBBF24"
    : grasping
      ? "#10B981"
      : "#00E5FF";
  const fingerFill = wrongHand
    ? "rgba(245, 158, 11, 0.22)"
    : grasping
      ? "rgba(16, 185, 129, 0.24)"
      : "rgba(56, 189, 248, 0.18)";

  // 1. 柔和扫描光晕与刻度虚线环
  drawAuraAndRing(ctx, cx, cy, 74 * scaleRatio, grasping && !wrongHand, holdProgress);

  // 2. 半透明渐变手掌多边形（0 -> 1 -> 2 -> 5 -> 9 -> 13 -> 17 -> 0）
  const palmGrad = ctx.createLinearGradient(
    cx - 50 * scaleRatio,
    cy - 50 * scaleRatio,
    cx + 50 * scaleRatio,
    cy + 65 * scaleRatio
  );
  palmGrad.addColorStop(
    0,
    wrongHand
      ? "rgba(245, 158, 11, 0.30)"
      : grasping
        ? "rgba(52, 211, 153, 0.34)"
        : "rgba(56, 189, 248, 0.28)"
  );
  palmGrad.addColorStop(
    1,
    wrongHand
      ? "rgba(217, 119, 6, 0.14)"
      : grasping
        ? "rgba(16, 185, 129, 0.15)"
        : "rgba(30, 107, 255, 0.18)"
  );

  ctx.save();
  ctx.beginPath();
  const pStart = pts[PALM_HULL_INDICES[0]];
  ctx.moveTo(pStart.x, pStart.y);
  for (let i = 1; i < PALM_HULL_INDICES.length; i += 1) {
    const p = pts[PALM_HULL_INDICES[i]];
    ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
  ctx.fillStyle = palmGrad;
  ctx.fill();
  ctx.strokeStyle = primaryStroke;
  ctx.lineWidth = 2.1 * scaleRatio;
  ctx.lineJoin = "round";
  ctx.stroke();

  // 3. 五指半透明胶囊轮廓 + 骨架连线
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (let f = 0; f < LM_FINGER_CHAINS.length; f += 1) {
    const chain = LM_FINGER_CHAINS[f];
    const widths = FINGER_CAPSULE_WIDTHS[f];

    // 粗胶囊轮廓（逐段按真实指骨端点绘制）
    ctx.strokeStyle = fingerFill;
    for (let seg = 0; seg < 3; seg += 1) {
      const a = pts[chain[seg + 1]];
      const b = pts[chain[seg + 2]];
      ctx.lineWidth = widths[seg] * scaleRatio;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    // 骨架连线（腕部 -> MCP -> PIP -> DIP -> TIP）
    ctx.strokeStyle = accentStroke;
    ctx.globalAlpha = 0.88;
    ctx.lineWidth = 1.9 * scaleRatio;
    ctx.beginPath();
    ctx.moveTo(pts[chain[0]].x, pts[chain[0]].y);
    for (let k = 1; k < chain.length; k += 1) {
      ctx.lineTo(pts[chain[k]].x, pts[chain[k]].y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // 掌指横弓连线（5 -> 9 -> 13 -> 17）
  ctx.strokeStyle = primaryStroke;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 1.5 * scaleRatio;
  ctx.beginPath();
  ctx.moveTo(pts[5].x, pts[5].y);
  ctx.lineTo(pts[9].x, pts[9].y);
  ctx.lineTo(pts[13].x, pts[13].y);
  ctx.lineTo(pts[17].x, pts[17].y);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // 4. 21 个白芯传感关节节点
  for (let i = 1; i < 21; i += 1) {
    const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
    const p = pts[i];
    ctx.beginPath();
    ctx.arc(p.x, p.y, (isTip ? 4.0 : 3.2) * scaleRatio, 0, Math.PI * 2);
    ctx.fillStyle = "#FFFFFF";
    ctx.fill();
    ctx.strokeStyle = accentStroke;
    ctx.lineWidth = 2.0 * scaleRatio;
    ctx.stroke();
  }

  // 5. 腕部基准传感点（0）
  const wrist = pts[0];
  ctx.beginPath();
  ctx.arc(wrist.x, wrist.y, 9.2 * scaleRatio, 0, Math.PI * 2);
  ctx.fillStyle = grasping ? "rgba(16, 185, 129, 0.24)" : "rgba(0, 229, 255, 0.22)";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(wrist.x, wrist.y, 4.9 * scaleRatio, 0, Math.PI * 2);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.strokeStyle = accentStroke;
  ctx.lineWidth = 2.3 * scaleRatio;
  ctx.stroke();

  ctx.restore();
}

function tracePalmPath(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(62, 106);
  ctx.bezierCurveTo(78, 96, 114, 96, 134, 108);
  ctx.bezierCurveTo(146, 115, 152, 128, 150, 146);
  ctx.bezierCurveTo(148, 164, 140, 182, 129, 194);
  ctx.bezierCurveTo(126, 198, 124, 202, 124, 208);
  ctx.bezierCurveTo(124, 211, 121, 213, 118, 213);
  ctx.lineTo(82, 213);
  ctx.bezierCurveTo(79, 213, 76, 211, 76, 208);
  ctx.bezierCurveTo(76, 202, 74, 198, 70, 193);
  ctx.bezierCurveTo(58, 179, 52, 162, 54, 142);
  ctx.bezierCurveTo(55, 125, 57, 112, 62, 106);
  ctx.closePath();
}

/** 无 `landmarks21` 时的回退绘制（未检测到手或桌面仿真流）。 */
function drawFallbackAnglesHand2D(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  pos: StagePos,
  angles15: Angles15,
  mirror: boolean,
  grasping: boolean,
  holdProgress: number
): void {
  ctx.clearRect(0, 0, width, height);

  const handWidth = Math.min(176, width * 0.52);
  const scale = handWidth / 200;
  const cx = (pos.xPct / 100) * width;
  const cy = (pos.yPct / 100) * height;

  const primaryStroke = grasping ? "#34D399" : "#38BDF8";
  const accentStroke = grasping ? "#10B981" : "#00E5FF";
  const fingerFill = grasping
    ? "rgba(16, 185, 129, 0.24)"
    : "rgba(56, 189, 248, 0.18)";

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(mirror ? -scale : scale, scale);
  ctx.translate(-100, -132);

  drawAuraAndRing(ctx, 100, 122, 76, grasping, holdProgress);

  const palmGrad = ctx.createLinearGradient(54, 96, 150, 213);
  palmGrad.addColorStop(
    0,
    grasping ? "rgba(52, 211, 153, 0.34)" : "rgba(56, 189, 248, 0.28)"
  );
  palmGrad.addColorStop(
    1,
    grasping ? "rgba(16, 185, 129, 0.16)" : "rgba(30, 107, 255, 0.18)"
  );
  tracePalmPath(ctx);
  ctx.fillStyle = palmGrad;
  ctx.fill();
  ctx.strokeStyle = primaryStroke;
  ctx.lineWidth = 2.1;
  ctx.lineJoin = "round";
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(68, 148);
  ctx.bezierCurveTo(86, 139, 114, 139, 134, 150);
  ctx.strokeStyle = grasping ? "rgba(52, 211, 153, 0.38)" : "rgba(56, 189, 248, 0.35)";
  ctx.lineWidth = 1.5;
  ctx.lineCap = "round";
  ctx.stroke();

  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (let i = 0; i < FINGERS_2D.length; i += 1) {
    const spec = FINGERS_2D[i];
    const [p0, p1, p2, p3] = solveFinger2D(spec, angles15[spec.index]);

    ctx.strokeStyle = fingerFill;
    ctx.lineWidth = spec.widths[0];
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.stroke();

    ctx.lineWidth = spec.widths[1];
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    ctx.lineWidth = spec.widths[2];
    ctx.beginPath();
    ctx.moveTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.stroke();

    ctx.strokeStyle = accentStroke;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1.85;
    ctx.beginPath();
    ctx.moveTo(WRIST.x, WRIST.y);
    ctx.lineTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.stroke();
    ctx.globalAlpha = 1;

    const pts = [p0, p1, p2, p3];
    for (let j = 0; j < pts.length; j += 1) {
      const pt = pts[j];
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, j === 3 ? 3.8 : 3.2, 0, Math.PI * 2);
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
      ctx.strokeStyle = accentStroke;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  ctx.beginPath();
  ctx.arc(WRIST.x, WRIST.y, 9, 0, Math.PI * 2);
  ctx.fillStyle = grasping ? "rgba(16, 185, 129, 0.22)" : "rgba(0, 229, 255, 0.2)";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(WRIST.x, WRIST.y, 4.8, 0, Math.PI * 2);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.strokeStyle = accentStroke;
  ctx.lineWidth = 2.4;
  ctx.stroke();

  ctx.restore();
}

export function LiveHand2DCanvas({
  frameRef,
  targetPosRef,
  visualStateRef,
  appleElRef,
}: {
  frameRef: MutableRefObject<HandStateFrame>;
  targetPosRef: MutableRefObject<StagePos>;
  visualStateRef: MutableRefObject<LiveHand2DVisualState>;
  /** 苹果 DOM 引用：抓取中由 RAF 直接同步其 transform，避免 React 重渲染与卡顿。 */
  appleElRef: MutableRefObject<HTMLDivElement | null>;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;

    let cssW = 340;
    let cssH = 340;
    let dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      cssW = rect.width;
      cssH = rect.height;
      dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    };
    resize();

    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);

    const smoothPos: StagePos = { ...targetPosRef.current };
    const smoothAngles: Angles15 = createNeutralAngles15();
    const neutralAngles: Angles15 = createNeutralAngles15();
    let smoothLandmarks: [number, number, number][] | null = null;
    let lastHandedness: "left" | "right" = "right";
    let prevMs = performance.now();
    let rafId = 0;

    const tick = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - prevMs) / 1000));
      prevMs = nowMs;
      const alpha = 1 - Math.exp(-INTERP_LAMBDA * dt);

      const frame = frameRef.current;
      const visual = visualStateRef.current;
      const targetPos = targetPosRef.current;

      if (frame.handedness === "left" || frame.handedness === "right") {
        lastHandedness = frame.handedness;
      }

      smoothPos.xPct += (targetPos.xPct - smoothPos.xPct) * alpha;
      smoothPos.yPct += (targetPos.yPct - smoothPos.yPct) * alpha;

      // 抓住苹果时，苹果直接用 GPU translate3d 紧贴掌心跟随
      const appleEl = appleElRef.current;
      if (appleEl && visual.stage === "held") {
        const ax = (smoothPos.xPct / 100) * cssW;
        const ay = (smoothPos.yPct / 100) * cssH;
        appleEl.style.left = "0px";
        appleEl.style.top = "0px";
        appleEl.style.transform = `translate3d(${ax.toFixed(1)}px, ${ay.toFixed(1)}px, 0) translate(-50%, -50%) scale(0.92)`;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const rawLm = visual.tracked ? frame.landmarks21 : null;
      if (rawLm && rawLm.length >= 21) {
        if (!smoothLandmarks) {
          smoothLandmarks = rawLm.slice(0, 21).map((p) => [p[0], p[1], p[2]]);
        } else {
          for (let i = 0; i < 21; i += 1) {
            const cur = smoothLandmarks[i];
            const tgt = rawLm[i];
            cur[0] += (tgt[0] - cur[0]) * alpha;
            cur[1] += (tgt[1] - cur[1]) * alpha;
            cur[2] += (tgt[2] - cur[2]) * alpha;
          }
        }
        drawLandmarksHand2D(
          ctx,
          cssW,
          cssH,
          smoothPos,
          smoothLandmarks,
          visual.grasping,
          visual.wrongHand,
          visual.holdProgress
        );
      } else {
        smoothLandmarks = null;
        const srcAngles = visual.tracked ? frame.angles15 : neutralAngles;
        for (let f = 0; f < 5; f += 1) {
          const cur = smoothAngles[f];
          const tgt = srcAngles[f];
          cur[0] += (tgt[0] - cur[0]) * alpha;
          cur[1] += (tgt[1] - cur[1]) * alpha;
          cur[2] += (tgt[2] - cur[2]) * alpha;
        }
        drawFallbackAnglesHand2D(
          ctx,
          cssW,
          cssH,
          smoothPos,
          smoothAngles,
          lastHandedness !== "left",
          visual.grasping,
          visual.holdProgress
        );
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [frameRef, targetPosRef, visualStateRef, appleElRef]);

  return (
    <canvas
      ref={canvasRef}
      className="p3-hand-canvas"
      aria-hidden="true"
    />
  );
}
