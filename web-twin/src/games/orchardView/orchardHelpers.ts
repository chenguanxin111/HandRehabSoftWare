/**
 * M10 · G103 抓取苹果果园体验增强纯逻辑（无 React/DOM 依赖，便于自动化测试）。
 *
 * - 苹果安全落点生成器：显式避开顶部 AI 字幕区、右上角相机 PiP 小窗与右下角果篮；
 * - 掌心磁吸反馈强度：计算平滑接近度 [0, 1]，驱动果园吸附光环与握持变色提示；
 * - 严守整手抓放语义，不接触单指训练任务计数。
 */

import type { StagePos } from "../LiveHand2D";

export interface OrchardSafeZoneOptions {
  /** 是否开启 Android 右上角相机小窗（开启时避开右上角安全区）。 */
  hasPip: boolean;
  /** 是否处于横屏宽舞台。 */
  isLandscape: boolean;
}

export interface MagnetFeedback {
  /** 是否进入抓取对准半径。 */
  aligned: boolean;
  /** 平滑磁吸强度 0..1（距离越近越强）。 */
  strength: number;
  /** 掌心到苹果中心距离（舞台百分比）。 */
  distancePct: number;
}

/** 校验一个候选落点是否位于不被字幕、相机小窗与果篮遮挡的安全区。 */
export function isApplePosSafe(
  pos: StagePos,
  opts: OrchardSafeZoneOptions
): boolean {
  const minX = 18;
  const maxX = 82;
  const minY = opts.isLandscape ? 26 : 32;
  const maxY = 66;

  if (pos.xPct < minX || pos.xPct > maxX || pos.yPct < minY || pos.yPct > maxY) {
    return false;
  }
  // 避开右上角相机 PiP 小窗安全区
  if (opts.hasPip && pos.xPct > 62 && pos.yPct < 48) {
    return false;
  }
  // 避开右下角果篮区域
  if (pos.xPct > 66 && pos.yPct > 60) {
    return false;
  }
  return true;
}

/**
 * 在不被相机与字幕遮挡的安全区内生成下一颗红苹果坐标，
 * 优先与上一颗保持足够空间距离以引导手掌平稳移动。
 */
export function spawnSafeApplePos(
  prev: StagePos | null,
  opts: OrchardSafeZoneOptions,
  rng: () => number = Math.random
): StagePos {
  const minY = opts.isLandscape ? 27 : 33;
  const maxY = 63;

  for (let attempt = 0; attempt < 24; attempt += 1) {
    const xPct = 22 + rng() * 54; // 22%..76%
    const yPct = minY + rng() * (maxY - minY);
    const candidate: StagePos = { xPct, yPct };
    if (!isApplePosSafe(candidate, opts)) continue;
    if (!prev || Math.hypot(xPct - prev.xPct, yPct - prev.yPct) >= 16) {
      return candidate;
    }
  }

  // 确定性安全兜底位置（始终在中央舒适区，避开右上 PiP 与右下果篮）
  const fallback: StagePos =
    prev && Math.abs(prev.xPct - 44) < 12
      ? { xPct: 30, yPct: 48 }
      : { xPct: 44, yPct: 46 };
  return fallback;
}

/** 计算掌心靠近苹果时的磁吸视觉反馈强度。 */
export function computeMagnetFeedback(
  handPos: StagePos,
  applePos: StagePos,
  alignRadiusPct: number
): MagnetFeedback {
  const distancePct = Math.hypot(
    handPos.xPct - applePos.xPct,
    handPos.yPct - applePos.yPct
  );
  const outerRadius = alignRadiusPct * 1.65;
  const aligned = distancePct <= alignRadiusPct;
  if (distancePct >= outerRadius) {
    return { aligned: false, strength: 0, distancePct };
  }
  const strength = Math.max(0, Math.min(1, 1 - distancePct / outerRadius));
  return { aligned, strength, distancePct };
}
