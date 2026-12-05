/**
 * Pure 15-DOF hand kinematics mathematics:
 * - Degree/radian conversions & anatomical clamping
 * - 15-DOF flexion angles -> 3D hierarchical bone Euler rotations
 *   (accurate left/right mirroring, natural thumb outward abduction at rest,
 *   and palmar opposition sweeping inward across the palm on flexion)
 * - Frame-rate-independent damping & shortest-path quaternion SLERP
 * - Deterministic smooth motion pattern generators
 */

import type { Angles15, FingerAngles, Handedness, Quat4 } from "../types/protocol";

export interface JointLimit {
  readonly min: number;
  readonly max: number;
}

export type FingerAngleLimits = readonly [JointLimit, JointLimit, JointLimit];

/**
 * Reference anatomical flexion bounds in degrees (01-architecture-and-protocol.md §3.1):
 * - Thumb:  CMC [0, 70], MCP [0, 80], IP  [0, 90]
 * - Index..Pinky: MCP [0, 95], PIP [0, 110], DIP [0, 80]
 */
export const FINGER_ANGLE_LIMITS: readonly [
  FingerAngleLimits,
  FingerAngleLimits,
  FingerAngleLimits,
  FingerAngleLimits,
  FingerAngleLimits,
] = [
  [
    { min: 0, max: 70 },
    { min: 0, max: 80 },
    { min: 0, max: 90 },
  ],
  [
    { min: 0, max: 95 },
    { min: 0, max: 110 },
    { min: 0, max: 80 },
  ],
  [
    { min: 0, max: 95 },
    { min: 0, max: 110 },
    { min: 0, max: 80 },
  ],
  [
    { min: 0, max: 95 },
    { min: 0, max: 110 },
    { min: 0, max: 80 },
  ],
  [
    { min: 0, max: 95 },
    { min: 0, max: 110 },
    { min: 0, max: 80 },
  ],
] as const;

export const FINGER_NAMES_ZH = [
  "拇指",
  "食指",
  "中指",
  "无名指",
  "小指",
] as const;

export const FINGER_JOINT_LABELS: readonly [string, string, string][] = [
  ["CMC", "MCP", "IP"],
  ["MCP", "PIP", "DIP"],
  ["MCP", "PIP", "DIP"],
  ["MCP", "PIP", "DIP"],
  ["MCP", "PIP", "DIP"],
];

export interface EulerRotation {
  x: number;
  y: number;
  z: number;
  order?: "XYZ" | "ZXY";
}

export interface FingerBoneRotations {
  proximal: EulerRotation;
  middle: EulerRotation;
  distal: EulerRotation;
}

export type MockPattern = "open" | "fist" | "wave" | "pinch";

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function degToRad(deg: number): number {
  return deg * DEG_TO_RAD;
}

export function radToDeg(rad: number): number {
  return rad * RAD_TO_DEG;
}

export function clampAngle(deg: number, min: number, max: number): number {
  if (!Number.isFinite(deg)) return min;
  if (deg < min) return min;
  if (deg > max) return max;
  return deg;
}

export function createNeutralAngles15(): Angles15 {
  return [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
}

export function cloneAngles15(angles: Angles15): Angles15 {
  return [
    [angles[0][0], angles[0][1], angles[0][2]],
    [angles[1][0], angles[1][1], angles[1][2]],
    [angles[2][0], angles[2][1], angles[2][2]],
    [angles[3][0], angles[3][1], angles[3][2]],
    [angles[4][0], angles[4][1], angles[4][2]],
  ];
}

export function clampAngles15(angles: Angles15): Angles15 {
  return angles.map((finger, fIdx) => {
    const limits = FINGER_ANGLE_LIMITS[fIdx];
    return [
      clampAngle(finger[0], limits[0].min, limits[0].max),
      clampAngle(finger[1], limits[1].min, limits[1].max),
      clampAngle(finger[2], limits[2].min, limits[2].max),
    ] as FingerAngles;
  }) as Angles15;
}

/**
 * Returns +1 for right hand (thumb on +X when palm faces +Z) and -1 for left hand.
 */
export function getHandMirrorSign(handedness: Handedness): 1 | -1 {
  return handedness === "left" ? -1 : 1;
}

/**
 * Maps 5x3 anatomical flexion angles (degrees) into local Three.js bone Euler
 * rotations (radians) for the procedural 15-DOF bionic hand.
 *
 * Coordinate convention (palm facing +Z, fingers pointing +Y):
 * - Fingers 1..4 curl forward (+Z) via positive rotation around local +X.
 * - Thumb CMC uses "ZXY" intrinsic rotation (`R_z * R_x * R_y`):
 *   1. `y` pronates the thumb so its local +Z flexion plane faces INWARD across
 *      the palm (`-X` for right hand, `+X` for left hand).
 *   2. `x` elevates the 1st metacarpal forward (`+Z`) during opposition.
 *   3. `z` abducts the thumb outward (`-0.64 * mirror`) at rest and sweeps it
 *      medially across the palm as CMC flexes.
 * - Thumb MCP & IP then act as pure anatomical hinge joints around local +X,
 *   curling the thumb inward across the palm toward the opposing fingertips.
 */
export function computeFingerBoneRotations(
  angles15: Angles15,
  handedness: Handedness
): [
  FingerBoneRotations,
  FingerBoneRotations,
  FingerBoneRotations,
  FingerBoneRotations,
  FingerBoneRotations,
] {
  const clamped = clampAngles15(angles15);
  const mirror = getHandMirrorSign(handedness);

  // Thumb: 1st metacarpal (CMC) + 2 free phalanges (MCP, IP)
  const [tCmc, tMcp, tIp] = clamped[0];
  const cmcRad = degToRad(tCmc);
  const mcpRad = degToRad(tMcp);
  const ipRad = degToRad(tIp);

  const thumbRotations: FingerBoneRotations = {
    proximal: {
      x: 0.16 + cmcRad * 0.68,
      y: -mirror * (1.08 + cmcRad * 0.34),
      z: -mirror * (0.64 - cmcRad * 0.54),
      order: "ZXY",
    },
    middle: {
      x: mcpRad,
      y: 0,
      z: 0,
      order: "XYZ",
    },
    distal: {
      x: ipRad,
      y: 0,
      z: 0,
      order: "XYZ",
    },
  };

  // Subtle natural radial-to-ulnar splay when extended, relaxing as fingers curl
  const baseSplays = [-0.075, -0.015, 0.03, 0.085];
  const fingerRotations = [1, 2, 3, 4].map((fIdx, arrIdx) => {
    const [mcp, pip, dip] = clamped[fIdx];
    const splayDecay = Math.max(0, 1 - mcp / 95);
    const zSplay = mirror * baseSplays[arrIdx] * splayDecay;
    return {
      proximal: {
        x: degToRad(mcp),
        y: 0,
        z: zSplay,
        order: "XYZ" as const,
      },
      middle: {
        x: degToRad(pip),
        y: 0,
        z: 0,
        order: "XYZ" as const,
      },
      distal: {
        x: degToRad(dip),
        y: 0,
        z: 0,
        order: "XYZ" as const,
      },
    };
  });

  return [
    thumbRotations,
    fingerRotations[0],
    fingerRotations[1],
    fingerRotations[2],
    fingerRotations[3],
  ];
}

export function computeDampingAlpha(lambda: number, deltaSec: number): number {
  const safeDt = Math.max(0, Math.min(deltaSec, 0.1));
  return 1 - Math.exp(-lambda * safeDt);
}

export function lerpAngles15(
  current: Angles15,
  target: Angles15,
  alpha: number
): Angles15 {
  const t = Math.max(0, Math.min(1, alpha));
  return current.map((finger, fIdx) => [
    finger[0] + (target[fIdx][0] - finger[0]) * t,
    finger[1] + (target[fIdx][1] - finger[1]) * t,
    finger[2] + (target[fIdx][2] - finger[2]) * t,
  ]) as Angles15;
}

export function slerpQuatArray(
  current: Quat4,
  target: Quat4,
  alpha: number
): Quat4 {
  const t = Math.max(0, Math.min(1, alpha));
  const a = normalizeQuat(current);
  let b = normalizeQuat(target);

  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (dot < 0) {
    dot = -dot;
    b = [-b[0], -b[1], -b[2], -b[3]];
  }

  if (dot > 0.9995) {
    return normalizeQuat([
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
      a[3] + (b[3] - a[3]) * t,
    ]);
  }

  const theta0 = Math.acos(Math.min(1, dot));
  const theta = theta0 * t;
  const sinTheta0 = Math.sin(theta0);
  const s0 = Math.cos(theta) - (dot * Math.sin(theta)) / sinTheta0;
  const s1 = Math.sin(theta) / sinTheta0;

  return normalizeQuat([
    s0 * a[0] + s1 * b[0],
    s0 * a[1] + s1 * b[1],
    s0 * a[2] + s1 * b[2],
    s0 * a[3] + s1 * b[3],
  ]);
}

export function normalizeQuat(q: Quat4): Quat4 {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (len < 1e-8) return [0, 0, 0, 1];
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

/**
 * Calibrated 4-finger sequential opposition pinch peak targets on the WebXR
 * skeleton. Each pair satisfies strict 3D coplanarity:
 *   - palmar depth error <= 0.2 mm (zero front-back crossing)
 *   - lateral error <= 1.2 mm (zero left-right crossing)
 *   - vertical tip-to-tip gap 15.6–17.3 mm (crisp visible air gap, zero clipping)
 */
export const PINCH_TARGET_POSES: readonly {
  readonly fingerIndex: 1 | 2 | 3 | 4;
  readonly thumb: FingerAngles;
  readonly finger: FingerAngles;
}[] = [
  { fingerIndex: 1, thumb: [41, 24, 44], finger: [54, 38, 45] }, // Index
  { fingerIndex: 2, thumb: [32, 52, 56], finger: [42, 82, 20] }, // Middle
  { fingerIndex: 3, thumb: [53, 56, 20], finger: [57, 54, 25] }, // Ring
  { fingerIndex: 4, thumb: [68, 60, 48], finger: [63, 58, 25] }, // Pinky
] as const;

export function generateFingerPinchAngles(
  fingerIndex: 1 | 2 | 3 | 4,
  timeSec: number
): Angles15 {
  const stepDuration = 2.0;
  const safeTime = Math.max(0, timeSec);
  const localT = (safeTime % stepDuration) / stepDuration;
  const rawPhase = 0.5 * (1 - Math.cos(2 * Math.PI * localT));
  const phase = Math.min(1, rawPhase * 1.15);

  const target =
    PINCH_TARGET_POSES.find((p) => p.fingerIndex === fingerIndex) ??
    PINCH_TARGET_POSES[0];
  const basePose: Angles15 = [
    [8, 6, 4],
    [8, 10, 6],
    [8, 10, 6],
    [10, 12, 6],
    [12, 14, 8],
  ];

  basePose[0] = [
    basePose[0][0] + (target.thumb[0] - basePose[0][0]) * phase,
    basePose[0][1] + (target.thumb[1] - basePose[0][1]) * phase,
    basePose[0][2] + (target.thumb[2] - basePose[0][2]) * phase,
  ];
  const fi = target.fingerIndex;
  basePose[fi] = [
    basePose[fi][0] + (target.finger[0] - basePose[fi][0]) * phase,
    basePose[fi][1] + (target.finger[1] - basePose[fi][1]) * phase,
    basePose[fi][2] + (target.finger[2] - basePose[fi][2]) * phase,
  ];

  return clampAngles15(basePose);
}

export function generateMockPatternAngles(
  pattern: MockPattern,
  timeSec: number
): Angles15 {
  if (pattern === "open") {
    return [
      [8, 6, 4],
      [6, 8, 4],
      [5, 7, 4],
      [6, 8, 4],
      [8, 10, 5],
    ];
  }

  if (pattern === "fist") {
    const phase = 0.5 * (1 - Math.cos(2 * Math.PI * 0.45 * timeSec));
    return clampAngles15([
      [8 + 40 * phase, 6 + 28 * phase, 6 + 36 * phase],
      [8 + 76 * phase, 10 + 88 * phase, 5 + 58 * phase],
      [8 + 78 * phase, 10 + 90 * phase, 5 + 60 * phase],
      [8 + 74 * phase, 10 + 86 * phase, 5 + 56 * phase],
      [8 + 70 * phase, 10 + 82 * phase, 5 + 54 * phase],
    ]);
  }

  if (pattern === "pinch") {
    // Sequential 4-finger opposition pinch: Index -> Middle -> Ring -> Pinky (2.0s each)
    const stepDuration = 2.0;
    const safeTime = Math.max(0, timeSec);
    const stepIdx = Math.floor(safeTime / stepDuration) % PINCH_TARGET_POSES.length;
    const localT = (safeTime % stepDuration) / stepDuration; // [0, 1)
    // Smooth cosine pulse with brief dwell at peak
    const rawPhase = 0.5 * (1 - Math.cos(2 * Math.PI * localT));
    const phase = Math.min(1, rawPhase * 1.15);

    const target = PINCH_TARGET_POSES[stepIdx];
    const basePose: Angles15 = [
      [8, 6, 4],
      [8, 10, 6],
      [8, 10, 6],
      [10, 12, 6],
      [12, 14, 8],
    ];

    basePose[0] = [
      basePose[0][0] + (target.thumb[0] - basePose[0][0]) * phase,
      basePose[0][1] + (target.thumb[1] - basePose[0][1]) * phase,
      basePose[0][2] + (target.thumb[2] - basePose[0][2]) * phase,
    ];
    const fi = target.fingerIndex;
    basePose[fi] = [
      basePose[fi][0] + (target.finger[0] - basePose[fi][0]) * phase,
      basePose[fi][1] + (target.finger[1] - basePose[fi][1]) * phase,
      basePose[fi][2] + (target.finger[2] - basePose[fi][2]) * phase,
    ];

    return clampAngles15(basePose);
  }

  const rows = [0, 1, 2, 3, 4].map((idx) => {
    const phase = 0.5 * (1 - Math.cos(2 * Math.PI * 0.6 * timeSec - idx * 0.65));
    if (idx === 0) {
      return [
        6 + 36 * phase,
        4 + 26 * phase,
        4 + 30 * phase,
      ] as FingerAngles;
    }
    return [
      6 + 74 * phase,
      8 + 84 * phase,
      4 + 56 * phase,
    ] as FingerAngles;
  }) as Angles15;
  return clampAngles15(rows);
}
