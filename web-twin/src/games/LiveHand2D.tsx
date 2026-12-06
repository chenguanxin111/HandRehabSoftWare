/**
 * 实时 2D 有机解剖小手（P03 抓取苹果专用，60/120fps 高刷 Canvas 2D）：
 *
 * - 精准外公切线锥形指骨（`acos((rA - rB)/d)`）：任意透视缩短下绝不产生领结/凹槽畸变；
 * - 真实 3D 深度分层（利用 MediaPipe `landmarks21` 真实 Z 深度）：
 *   1) 伸展态：五指平滑连续衔接在手掌后层，与 P05b 方案动图风格一致；
 *   2) 握拳卷曲态：按真实 Z 深度从后到前逐节独立绘制并叠加柔和立体明暗与外轮廓，
 *      指节之间边界分明、拇指自然叠在食指前方，彻底杜绝握拳时糊成一团；
 * - 100% 遵循实时手部姿态，零 React 逐帧重渲染。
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

const INTERP_LAMBDA = 56;

const LM_FINGER_CHAINS: readonly (readonly [number, number, number, number])[] = [
  [1, 2, 3, 4], // 拇指
  [5, 6, 7, 8], // 食指
  [9, 10, 11, 12], // 中指
  [13, 14, 15, 16], // 无名指
  [17, 18, 19, 20], // 小指
];

const PALM_CENTER_INDICES = [0, 5, 9, 13, 17] as const;

const FINGER_RADII_RATIO: readonly (readonly [number, number, number, number])[] = [
  [0.122, 0.112, 0.100, 0.088], // 拇指
  [0.106, 0.095, 0.084, 0.074], // 食指
  [0.110, 0.098, 0.086, 0.076], // 中指
  [0.104, 0.094, 0.083, 0.072], // 无名指
  [0.092, 0.082, 0.073, 0.064], // 小指
];

interface FingerRig2D {
  index: number;
  mcp: Vec2;
  dir: Vec2;
  curlTarget: Vec2;
  lengths: readonly [number, number, number];
  radii: readonly [number, number, number, number];
  openOffsetDeg: number;
  fullSpanDeg: number;
}

const FINGERS_2D: readonly FingerRig2D[] = [
  {
    index: 0,
    mcp: { x: 58, y: 146 },
    dir: { x: -0.74, y: -0.67 },
    curlTarget: { x: 102, y: 124 },
    lengths: [24, 20, 15],
    radii: [9.0, 8.2, 7.4, 6.5],
    openOffsetDeg: 18,
    fullSpanDeg: 52,
  },
  {
    index: 1,
    mcp: { x: 70, y: 104 },
    dir: { x: -0.22, y: -0.975 },
    curlTarget: { x: 78, y: 128 },
    lengths: [29, 21, 15],
    radii: [7.8, 7.0, 6.2, 5.4],
    openOffsetDeg: 10,
    fullSpanDeg: 68,
  },
  {
    index: 2,
    mcp: { x: 94, y: 97 },
    dir: { x: 0.0, y: -1 },
    curlTarget: { x: 96, y: 127 },
    lengths: [33, 23, 16],
    radii: [8.1, 7.3, 6.4, 5.6],
    openOffsetDeg: 10,
    fullSpanDeg: 68,
  },
  {
    index: 3,
    mcp: { x: 117, y: 102 },
    dir: { x: 0.19, y: -0.982 },
    curlTarget: { x: 112, y: 129 },
    lengths: [30, 21, 15],
    radii: [7.7, 6.9, 6.1, 5.3],
    openOffsetDeg: 10,
    fullSpanDeg: 68,
  },
  {
    index: 4,
    mcp: { x: 136, y: 115 },
    dir: { x: 0.38, y: -0.925 },
    curlTarget: { x: 126, y: 136 },
    lengths: [24, 17, 12],
    radii: [6.8, 6.1, 5.4, 4.7],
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

function dist2(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * 精确欧氏外公切线锥形胶囊路径：
 * 当两圆包含（指节正对镜头强烈缩短）时平滑退化为单圆，彻底消除领结/凹槽畸变。
 */
function traceTaperedCapsule(
  ctx: CanvasRenderingContext2D,
  a: Vec2,
  b: Vec2,
  rA: number,
  rB: number
): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  ctx.beginPath();
  if (d <= Math.abs(rA - rB) + 0.6) {
    const cx = rA >= rB ? a.x : b.x;
    const cy = rA >= rB ? a.y : b.y;
    ctx.arc(cx, cy, Math.max(rA, rB), 0, Math.PI * 2);
    ctx.closePath();
    return;
  }
  const base = Math.atan2(dy, dx);
  const ratio = Math.max(-1, Math.min(1, (rA - rB) / d));
  const alpha = Math.acos(ratio);
  ctx.arc(a.x, a.y, rA, base + alpha, base - alpha, false);
  ctx.arc(b.x, b.y, rB, base - alpha, base + alpha, false);
  ctx.closePath();
}

interface HandPalette {
  outline: string;
  fingerTop: string;
  fingerMid: string;
  fingerBot: string;
  curledShade: string;
  palmTop: string;
  palmMid: string;
  palmBot: string;
  crease: string;
  auraRgb: string;
  ringColor: string;
}

function getHandPalette(grasping: boolean, wrongHand: boolean): HandPalette {
  if (wrongHand) {
    return {
      outline: "#D97706",
      fingerTop: "#FFFBEB",
      fingerMid: "#FEF3C7",
      fingerBot: "#FCD34D",
      curledShade: "#FDE68A",
      palmTop: "#FFFFFF",
      palmMid: "#FEF3C7",
      palmBot: "#FCD34D",
      crease: "rgba(217, 119, 6, 0.36)",
      auraRgb: "245, 158, 11",
      ringColor: "rgba(251, 191, 36, 0.35)",
    };
  }
  if (grasping) {
    return {
      outline: "#059669",
      fingerTop: "#ECFDF5",
      fingerMid: "#D1FAE5",
      fingerBot: "#6EE7B7",
      curledShade: "#A7F3D0",
      palmTop: "#FFFFFF",
      palmMid: "#D1FAE5",
      palmBot: "#A7F3D0",
      crease: "rgba(5, 150, 105, 0.34)",
      auraRgb: "16, 185, 129",
      ringColor: "rgba(52, 211, 153, 0.42)",
    };
  }
  return {
    outline: "#2563EB",
    fingerTop: "#F8FBFF",
    fingerMid: "#DBEAFE",
    fingerBot: "#93C5FD",
    curledShade: "#BFDBFE",
    palmTop: "#FFFFFF",
    palmMid: "#E0F2FE",
    palmBot: "#BFDBFE",
    crease: "rgba(37, 99, 235, 0.32)",
    auraRgb: "56, 189, 248",
    ringColor: "rgba(96, 165, 250, 0.32)",
  };
}

function drawAuraAndRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  palette: HandPalette,
  holdProgress: number
): void {
  const glow = ctx.createRadialGradient(cx, cy, radius * 0.08, cx, cy, radius * 1.15);
  glow.addColorStop(0, `rgba(${palette.auraRgb}, ${0.20 + holdProgress * 0.22})`);
  glow.addColorStop(1, "rgba(7, 20, 38, 0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 1.15, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.strokeStyle = palette.ringColor;
  ctx.lineWidth = 1.2;
  ctx.setLineDash([4, 5]);
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawJointCrease(
  ctx: CanvasRenderingContext2D,
  prev: Vec2,
  at: Vec2,
  halfWidth: number,
  color: string
): void {
  const dx = at.x - prev.x;
  const dy = at.y - prev.y;
  const len = Math.hypot(dx, dy);
  if (len < 3) return;
  const nx = (-dy / len) * halfWidth;
  const ny = (dx / len) * halfWidth;
  ctx.beginPath();
  ctx.moveTo(at.x - nx, at.y - ny);
  ctx.lineTo(at.x + nx, at.y + ny);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.05;
  ctx.lineCap = "round";
  ctx.stroke();
}

/** 伸展态手指：联合外轮廓 + 无缝柔和渐变填充（与 P05b 动图伸展态一致）。 */
function drawExtendedOrganicFinger(
  ctx: CanvasRenderingContext2D,
  chainPts: readonly [Vec2, Vec2, Vec2, Vec2],
  radii: readonly [number, number, number, number],
  palette: HandPalette,
  strokeWidth: number
): void {
  const grad = ctx.createLinearGradient(
    chainPts[3].x,
    chainPts[3].y,
    chainPts[0].x,
    chainPts[0].y
  );
  grad.addColorStop(0, palette.fingerTop);
  grad.addColorStop(0.55, palette.fingerMid);
  grad.addColorStop(1, palette.fingerBot);

  ctx.save();
  ctx.strokeStyle = palette.outline;
  ctx.fillStyle = palette.outline;
  ctx.lineWidth = strokeWidth;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (let s = 0; s < 3; s += 1) {
    traceTaperedCapsule(ctx, chainPts[s], chainPts[s + 1], radii[s], radii[s + 1]);
    ctx.stroke();
    ctx.fill();
  }
  ctx.restore();

  ctx.save();
  ctx.fillStyle = grad;
  for (let s = 0; s < 3; s += 1) {
    traceTaperedCapsule(ctx, chainPts[s], chainPts[s + 1], radii[s], radii[s + 1]);
    ctx.fill();
  }
  ctx.restore();

  drawJointCrease(ctx, chainPts[0], chainPts[1], radii[1] * 0.56, palette.crease);
  drawJointCrease(ctx, chainPts[1], chainPts[2], radii[2] * 0.52, palette.crease);

  ctx.save();
  ctx.beginPath();
  ctx.arc(
    chainPts[3].x - radii[3] * 0.2,
    chainPts[3].y - radii[3] * 0.2,
    radii[3] * 0.36,
    0,
    Math.PI * 2
  );
  ctx.fillStyle = "rgba(255, 255, 255, 0.62)";
  ctx.fill();
  ctx.restore();
}

/** 独立渲染一节带立体明暗与清晰边缘线的指骨（用于握拳/卷曲态按 Z 深度分层，绝不糊成一团）。 */
function drawSculptedPhalanx(
  ctx: CanvasRenderingContext2D,
  a: Vec2,
  b: Vec2,
  rA: number,
  rB: number,
  palette: HandPalette,
  lineWidth: number,
  isTipSegment: boolean,
  depthBright01: number
): void {
  // 1. 柔和底影，让前层指节和后层指节/掌面自然拉开层次
  ctx.save();
  ctx.shadowColor = "rgba(15, 23, 42, 0.22)";
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 2;

  const grad = ctx.createLinearGradient(
    a.x - rA * 0.6,
    a.y - rA * 0.8,
    b.x + rB * 0.6,
    b.y + rB * 0.8
  );
  // 离镜头更近（depthBright01 更高）的指节更亮白，靠后的略深蓝，模拟 3D 立体光照
  grad.addColorStop(0, depthBright01 > 0.5 ? "#FFFFFF" : palette.fingerTop);
  grad.addColorStop(0.58, depthBright01 > 0.5 ? palette.fingerMid : palette.curledShade);
  grad.addColorStop(1, palette.fingerBot);

  traceTaperedCapsule(ctx, a, b, rA, rB);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  // 2. 清晰利落的外轮廓描边（每节保留独立边缘线，握拳时四指并排粒粒分明）
  ctx.save();
  traceTaperedCapsule(ctx, a, b, rA, rB);
  ctx.strokeStyle = palette.outline;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = "round";
  ctx.stroke();

  if (isTipSegment) {
    ctx.beginPath();
    ctx.arc(b.x - rB * 0.2, b.y - rB * 0.2, rB * 0.34, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 255, 255, 0.68)";
    ctx.fill();
  }
  ctx.restore();
}

function traceAnatomicalPalmLocal(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(36, 56.5);
  ctx.bezierCurveTo(46, 49.5, 68, 49.5, 81, 57.5);
  ctx.bezierCurveTo(86, 61, 88, 67.5, 87, 76.5);
  ctx.bezierCurveTo(86, 86, 81, 94.5, 75, 100);
  ctx.bezierCurveTo(73, 102, 72, 104.5, 72, 108.5);
  ctx.bezierCurveTo(72, 110.5, 70.5, 112, 68.5, 112);
  ctx.lineTo(49.5, 112);
  ctx.bezierCurveTo(47.5, 112, 46, 110.5, 46, 108.5);
  ctx.bezierCurveTo(46, 104.5, 45, 102, 43, 99.6);
  ctx.bezierCurveTo(35.5, 92, 32.5, 82.5, 33, 71.5);
  ctx.bezierCurveTo(33.4, 64, 34, 59, 36, 56.5);
  ctx.closePath();
}

function drawAnatomicalPalmInFrame(
  ctx: CanvasRenderingContext2D,
  origin: Vec2,
  rotRad: number,
  scaleX: number,
  scaleY: number,
  flipX: boolean,
  palette: HandPalette,
  lineWidth: number
): void {
  ctx.save();
  ctx.translate(origin.x, origin.y);
  ctx.rotate(rotRad);
  ctx.scale(flipX ? -scaleX : scaleX, scaleY);
  ctx.translate(-59, -77);

  const grad = ctx.createLinearGradient(33, 50, 88, 112);
  grad.addColorStop(0, palette.palmTop);
  grad.addColorStop(0.5, palette.palmMid);
  grad.addColorStop(1, palette.palmBot);

  traceAnatomicalPalmLocal(ctx);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = palette.outline;
  ctx.lineWidth = lineWidth / Math.max(0.4, (scaleX + scaleY) * 0.5);
  ctx.lineJoin = "round";
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(41, 75);
  ctx.bezierCurveTo(51, 70, 67, 70, 78, 76);
  ctx.strokeStyle = palette.crease;
  ctx.lineWidth = 1.25;
  ctx.lineCap = "round";
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(39, 83.5);
  ctx.bezierCurveTo(47, 84, 52, 90.5, 51, 98.5);
  ctx.strokeStyle = palette.crease;
  ctx.lineWidth = 1.1;
  ctx.lineCap = "round";
  ctx.stroke();

  ctx.restore();
}

interface PhalanxDrawJob {
  fingerIdx: number;
  segIdx: number;
  a: Vec2;
  b: Vec2;
  rA: number;
  rB: number;
  zDepth: number;
}

/**
 * 基于真实 MediaPipe 21 点 (x, y, z) 绘制 3D 感清晰分层的有机解剖小手：
 * - 伸直手指走无缝平滑有机指（在手掌后层）；
 * - 卷曲手指（握拳）拆解为独立立体指节，按真实 3D Z 深度从后到前依次绘制，
 *   配合柔和投影与独立轮廓线，握拳时四指指节与搭在最前的拇指层次分明、绝不糊成一团。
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
  const pxPerMeter = handSize / 0.185;
  const scaleRatio = handSize / 200;
  const cx = (pos.xPct / 100) * width;
  const cy = (pos.yPct / 100) * height;

  let palmX = 0;
  let palmY = 0;
  let palmZ = 0;
  for (let i = 0; i < PALM_CENTER_INDICES.length; i += 1) {
    const idx = PALM_CENTER_INDICES[i];
    palmX += lm[idx][0];
    palmY += lm[idx][1];
    palmZ += lm[idx][2];
  }
  palmX /= PALM_CENTER_INDICES.length;
  palmY /= PALM_CENTER_INDICES.length;
  palmZ /= PALM_CENTER_INDICES.length;

  const pts: Vec2[] = new Array(21);
  for (let i = 0; i < 21; i += 1) {
    pts[i] = {
      x: cx + (lm[i][0] - palmX) * pxPerMeter,
      y: cy + (lm[i][1] - palmY) * pxPerMeter,
    };
  }

  const palette = getHandPalette(grasping, wrongHand);
  const wrist = pts[0];
  const indexMcp = pts[5];
  const midMcp = pts[9];
  const pinkyMcp = pts[17];

  const palmW = Math.max(42 * scaleRatio, dist2(indexMcp, pinkyMcp));
  const palmH = Math.max(46 * scaleRatio, dist2(midMcp, wrist));

  const upX = midMcp.x - wrist.x;
  const upY = midMcp.y - wrist.y;
  const rotRad = Math.atan2(upY, upX) + Math.PI / 2;

  const cross =
    (indexMcp.x - wrist.x) * (pinkyMcp.y - wrist.y) -
    (indexMcp.y - wrist.y) * (pinkyMcp.x - wrist.x);
  const flipX = cross < 0;

  const palmOrigin: Vec2 = {
    x: lerp(midMcp.x, wrist.x, 0.52),
    y: lerp(midMcp.y, wrist.y, 0.52),
  };
  const palmScaleX = (palmW * 1.24) / 54;
  const palmScaleY = (palmH * 1.06) / 55;
  const extendedStrokeW = Math.max(2.6, 3.1 * scaleRatio);
  const sculptedStrokeW = Math.max(1.35, 1.65 * scaleRatio);
  const palmStrokeW = Math.max(1.5, 1.85 * scaleRatio);

  // 1. 背景柔光环
  drawAuraAndRing(ctx, cx, cy, 74 * scaleRatio, palette, holdProgress);

  // 2. 区分伸展指与卷曲指：伸展指在掌后平滑渲染，卷曲指拆成独立 Z 深度立体指节
  const extendedFingers: number[] = [];
  const curledPhalanges: PhalanxDrawJob[] = [];

  for (let f = 0; f < LM_FINGER_CHAINS.length; f += 1) {
    const c = LM_FINGER_CHAINS[f];
    const r = FINGER_RADII_RATIO[f];
    const mcp = pts[c[0]];
    const pip = pts[c[1]];
    const dip = pts[c[2]];
    const tip = pts[c[3]];
    const fullLen = dist2(mcp, pip) + dist2(pip, dip) + dist2(dip, tip);
    const straightLen = dist2(mcp, tip);
    const foldRatio = fullLen > 1 ? straightLen / fullLen : 1;
    const closeToPalm =
      dist2(tip, palmOrigin) < dist2(mcp, palmOrigin) * (f === 0 ? 1.05 : 1.18);
    const isCurled = foldRatio < 0.78 || closeToPalm;

    if (!isCurled) {
      extendedFingers.push(f);
    } else {
      for (let s = 0; s < 3; s += 1) {
        const idxA = c[s];
        const idxB = c[s + 1];
        // MediaPipe Z 越小越靠近镜头；同深度下远端指节与拇指优先在最前
        const rawZ = (lm[idxA][2] + lm[idxB][2]) * 0.5 - palmZ;
        const bias = (f === 0 ? -0.012 : 0) - s * 0.004;
        curledPhalanges.push({
          fingerIdx: f,
          segIdx: s,
          a: pts[idxA],
          b: pts[idxB],
          rA: palmW * r[s],
          rB: palmW * r[s + 1],
          zDepth: rawZ + bias,
        });
      }
    }
  }

  // 后层：伸展手指（无缝平滑）
  for (const f of extendedFingers) {
    const c = LM_FINGER_CHAINS[f];
    const r = FINGER_RADII_RATIO[f];
    drawExtendedOrganicFinger(
      ctx,
      [pts[c[0]], pts[c[1]], pts[c[2]], pts[c[3]]],
      [palmW * r[0], palmW * r[1], palmW * r[2], palmW * r[3]],
      palette,
      extendedStrokeW
    );
  }

  // 中层：圆润解剖手掌 + 平底腕托
  drawAnatomicalPalmInFrame(
    ctx,
    palmOrigin,
    rotRad,
    palmScaleX,
    palmScaleY,
    flipX,
    palette,
    palmStrokeW
  );

  // 前层：按 3D 深度从远到近（zDepth 从大到小）独立绘制每个卷曲指节，粒粒分明不粘连
  if (curledPhalanges.length > 0) {
    curledPhalanges.sort((p, q) => q.zDepth - p.zDepth);
    const zMax = curledPhalanges[0].zDepth;
    const zMin = curledPhalanges[curledPhalanges.length - 1].zDepth;
    const zSpan = Math.max(0.001, zMax - zMin);

    for (const job of curledPhalanges) {
      // 越靠前 depthBright01 越接近 1（更亮白）
      const depthBright01 = (zMax - job.zDepth) / zSpan;
      drawSculptedPhalanx(
        ctx,
        job.a,
        job.b,
        job.rA,
        job.rB,
        palette,
        sculptedStrokeW,
        job.segIdx === 2,
        depthBright01
      );
    }
  }
}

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
  const palette = getHandPalette(grasping, false);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(mirror ? -scale : scale, scale);
  ctx.translate(-100, -132);

  drawAuraAndRing(ctx, 100, 122, 76, palette, holdProgress);

  const solved = FINGERS_2D.map((spec) => {
    const avg =
      (angles15[spec.index][0] + angles15[spec.index][1] + angles15[spec.index][2]) / 3;
    return {
      spec,
      pts: solveFinger2D(spec, angles15[spec.index]),
      curled: avg > 45,
    };
  });

  for (const item of solved) {
    if (!item.curled) {
      drawExtendedOrganicFinger(ctx, item.pts, item.spec.radii, palette, 3.0);
    }
  }

  drawAnatomicalPalmInFrame(
    ctx,
    { x: 100, y: 150 },
    0,
    1.78,
    1.85,
    false,
    palette,
    2.2
  );

  // 卷曲指：先四指再拇指，逐节清晰绘制
  const curledItems = solved
    .filter((i) => i.curled)
    .sort((a, b) => (a.spec.index === 0 ? 1 : b.spec.index === 0 ? -1 : a.spec.index - b.spec.index));
  for (const item of curledItems) {
    for (let s = 0; s < 3; s += 1) {
      drawSculptedPhalanx(
        ctx,
        item.pts[s],
        item.pts[s + 1],
        item.spec.radii[s],
        item.spec.radii[s + 1],
        palette,
        1.7,
        s === 2,
        s / 2
      );
    }
  }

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
