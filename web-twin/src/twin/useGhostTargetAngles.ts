/**
 * 幽灵手示范的目标姿态（M1 App 中的钩子，抽出供实验室与 P02 共用）。
 */

import { useEffect, useState } from "react";

import type { Angles15 } from "../types/protocol";
import {
  generateFingerPinchAngles,
  generateMockPatternAngles,
  type MockPattern,
} from "./handKinematics";

/** “张开 -> 握拳 / 对指”往复示范的刷新步长（ms）。 */
const GHOST_FRAMERATE_MS = 50;

export function useGhostTargetAngles(
  visible: boolean,
  pattern: MockPattern,
  pinchTargetFinger?: 1 | 2 | 3 | 4
): Angles15 {
  const sample = (elapsedSec: number) =>
    pattern === "pinch" && pinchTargetFinger
      ? generateFingerPinchAngles(pinchTargetFinger, elapsedSec)
      : generateMockPatternAngles(pattern, elapsedSec);

  const [angles, setAngles] = useState<Angles15>(() => sample(0));

  useEffect(() => {
    if (!visible) return undefined;
    if (pattern === "open") {
      setAngles(generateMockPatternAngles("open", 0));
      return undefined;
    }
    const startMs = performance.now();
    const timer = window.setInterval(() => {
      const elapsedSec = (performance.now() - startMs) / 1000;
      setAngles(sample(elapsedSec));
    }, GHOST_FRAMERATE_MS);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, pattern, pinchTargetFinger]);

  return angles;
}
