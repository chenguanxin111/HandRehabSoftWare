/**
 * Anatomical dimensional specification for the sculpted 15-DOF bionic hand.
 *
 * Anatomy alignment:
 * - Thumb (id 0): 1st metacarpal is embedded in the sculpted thenar base
 *   (driven by CMC), followed by ONLY 2 free phalanges (proximal after MCP,
 *   distal after IP) — matching real human hand anatomy while keeping all 3 DOFs.
 * - Fingers 1..4: 3 free phalanges driven by MCP, PIP, DIP.
 */

import type { FingerStatus, Handedness, Vec3 } from "../types/protocol";
import { getHandMirrorSign } from "./handKinematics";

export interface FingerGeometrySpec {
  readonly id: number;
  readonly name: string;
  /** True when segment 0 is the palm-embedded metacarpal/thenar base (thumb). */
  readonly isThumb: boolean;
  /** Anchor offset on the sculpted palm in right-hand coords (X mirrored for left). */
  readonly baseOffsetRight: Vec3;
  /** Segment lengths: thumb [metacarpal, proximal, distal]; others [proximal, middle, distal]. */
  readonly lengths: readonly [number, number, number];
  /** Segment cross-section radii. */
  readonly radii: readonly [number, number, number];
  /** Flush joint sphere radii. */
  readonly jointRadii: readonly [number, number, number];
}

export const PALM_SPEC = {
  depth: 0.21,
  bevelThickness: 0.065,
  bevelSize: 0.055,
  wristHeight: 0.5,
  hypothenarOffsetRight: [-0.33, -0.18, 0.05] as Vec3,
} as const;

export const FINGER_GEOMETRY_SPECS: readonly [
  FingerGeometrySpec,
  FingerGeometrySpec,
  FingerGeometrySpec,
  FingerGeometrySpec,
  FingerGeometrySpec,
] = [
  {
    id: 0,
    name: "thumb",
    isThumb: true,
    // CMC anchored inside lower-radial palm corner; metacarpal forms the thenar pad
    baseOffsetRight: [0.24, -0.34, 0.05],
    lengths: [0.46, 0.34, 0.26],
    radii: [0.15, 0.098, 0.086],
    jointRadii: [0.12, 0.102, 0.09],
  },
  {
    id: 1,
    name: "index",
    isThumb: false,
    baseOffsetRight: [0.35, 0.54, 0.0],
    lengths: [0.46, 0.3, 0.23],
    radii: [0.086, 0.078, 0.068],
    jointRadii: [0.091, 0.081, 0.071],
  },
  {
    id: 2,
    name: "middle",
    isThumb: false,
    baseOffsetRight: [0.11, 0.59, 0.0],
    lengths: [0.51, 0.34, 0.24],
    radii: [0.089, 0.08, 0.07],
    jointRadii: [0.094, 0.083, 0.073],
  },
  {
    id: 3,
    name: "ring",
    isThumb: false,
    baseOffsetRight: [-0.13, 0.55, 0.0],
    lengths: [0.46, 0.31, 0.23],
    radii: [0.084, 0.076, 0.066],
    jointRadii: [0.089, 0.079, 0.069],
  },
  {
    id: 4,
    name: "pinky",
    isThumb: false,
    baseOffsetRight: [-0.36, 0.46, 0.0],
    lengths: [0.36, 0.24, 0.2],
    radii: [0.075, 0.068, 0.059],
    jointRadii: [0.079, 0.071, 0.062],
  },
] as const;

export function getFingerBaseOffset(
  spec: FingerGeometrySpec,
  handedness: Handedness
): Vec3 {
  const mirror = getHandMirrorSign(handedness);
  return [
    spec.baseOffsetRight[0] * mirror,
    spec.baseOffsetRight[1],
    spec.baseOffsetRight[2],
  ];
}

export function mirrorVec3(v: Vec3, handedness: Handedness): Vec3 {
  const mirror = getHandMirrorSign(handedness);
  return [v[0] * mirror, v[1], v[2]];
}

export const FINGER_STATUS_COLORS: Record<
  FingerStatus,
  { segment: string; joint: string; emissive: string }
> = {
  green: {
    segment: "#dfe7f0",
    joint: "#14b8a6",
    emissive: "#0d9488",
  },
  yellow: {
    segment: "#fde68a",
    joint: "#f59e0b",
    emissive: "#b45309",
  },
  red: {
    segment: "#fecaca",
    joint: "#ef4444",
    emissive: "#b91c1c",
  },
};
