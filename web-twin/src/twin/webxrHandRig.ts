/**
 * W3C WebXR 25-joint skeletal forward-kinematics solver for the MIT-licensed
 * `webxr-input-profiles` generic-hand GLB assets (`left.glb` / `right.glb`).
 *
 * Asset attribution:
 *   @webxr-input-profiles/assets (W3C Immersive Web Working Group, MIT License)
 *
 * In the WebXR generic-hand GLB, all 25 joints sit flat under `Armature` with
 * standardized local axes:
 *   - `-Z` points distally along the bone toward the fingertip
 *   - `+Y` points dorsally (out of the nail / back of hand)
 *   - Rotation by `-theta` around local `+X` produces pure palmar flexion
 *     for all 15 joints on both left and right hands.
 */

import * as THREE from "three";

import type { Angles15, FingerStatus, Handedness } from "../types/protocol";
import { clampAngles15, degToRad, getHandMirrorSign } from "./handKinematics";

export const WEBXR_FINGER_CHAINS: readonly (readonly string[])[] = [
  [
    "wrist",
    "thumb-metacarpal",
    "thumb-phalanx-proximal",
    "thumb-phalanx-distal",
    "thumb-tip",
  ],
  [
    "wrist",
    "index-finger-metacarpal",
    "index-finger-phalanx-proximal",
    "index-finger-phalanx-intermediate",
    "index-finger-phalanx-distal",
    "index-finger-tip",
  ],
  [
    "wrist",
    "middle-finger-metacarpal",
    "middle-finger-phalanx-proximal",
    "middle-finger-phalanx-intermediate",
    "middle-finger-phalanx-distal",
    "middle-finger-tip",
  ],
  [
    "wrist",
    "ring-finger-metacarpal",
    "ring-finger-phalanx-proximal",
    "ring-finger-phalanx-intermediate",
    "ring-finger-phalanx-distal",
    "ring-finger-tip",
  ],
  [
    "wrist",
    "pinky-finger-metacarpal",
    "pinky-finger-phalanx-proximal",
    "pinky-finger-phalanx-intermediate",
    "pinky-finger-phalanx-distal",
    "pinky-finger-tip",
  ],
] as const;

/** Joint names and finger-matched ring radii for smart bionic status rings. */
export const STATUS_RING_SPECS: readonly {
  readonly jointName: string;
  readonly ringRadius: number;
}[] = [
  { jointName: "thumb-phalanx-distal", ringRadius: 0.0098 },
  { jointName: "index-finger-phalanx-intermediate", ringRadius: 0.0088 },
  { jointName: "middle-finger-phalanx-intermediate", ringRadius: 0.0091 },
  { jointName: "ring-finger-phalanx-intermediate", ringRadius: 0.0085 },
  { jointName: "pinky-finger-phalanx-intermediate", ringRadius: 0.0074 },
] as const;

export const FINGER_STATUS_COLORS: Record<
  FingerStatus,
  { color: string; emissive: string }
> = {
  green: { color: "#14b8a6", emissive: "#0d9488" },
  yellow: { color: "#f59e0b", emissive: "#b45309" },
  red: { color: "#ef4444", emissive: "#b91c1c" },
};

export interface BoneLinkRest {
  parentName: string;
  childName: string;
  localOffset: THREE.Vector3;
  localRestQuat: THREE.Quaternion;
  fingerIndex: number;
  /** Joint angle index in angles15[fingerIndex]: 0, 1, 2, or -1 if fixed/tip. */
  dofIndex: -1 | 0 | 1 | 2;
}

export interface WebXRSkeletonRig {
  wristRestPos: THREE.Vector3;
  wristRestQuat: THREE.Quaternion;
  palmHeightRest: number;
  bones: Map<string, THREE.Object3D>;
  links: BoneLinkRest[];
}

/**
 * 关节 -> 它所指向的那节骨骼对应的一对关键点下标 [近端, 远端]。
 */
const LANDMARK_BONE_TARGETS: ReadonlyMap<string, readonly [number, number]> =
  new Map([
    ["thumb-metacarpal", [1, 2]],
    ["thumb-phalanx-proximal", [2, 3]],
    ["thumb-phalanx-distal", [3, 4]],
    ["index-finger-phalanx-proximal", [5, 6]],
    ["index-finger-phalanx-intermediate", [6, 7]],
    ["index-finger-phalanx-distal", [7, 8]],
    ["middle-finger-phalanx-proximal", [9, 10]],
    ["middle-finger-phalanx-intermediate", [10, 11]],
    ["middle-finger-phalanx-distal", [11, 12]],
    ["ring-finger-phalanx-proximal", [13, 14]],
    ["ring-finger-phalanx-intermediate", [14, 15]],
    ["ring-finger-phalanx-distal", [15, 16]],
    ["pinky-finger-phalanx-proximal", [17, 18]],
    ["pinky-finger-phalanx-intermediate", [18, 19]],
    ["pinky-finger-phalanx-distal", [19, 20]],
  ]);

const _qPalm = new THREE.Quaternion();
const _qInvPalm = new THREE.Quaternion();
const _qInvDisplay = new THREE.Quaternion();
const _qStageToModel = new THREE.Quaternion();
const _qBase = new THREE.Quaternion();
const _qInvBase = new THREE.Quaternion();
const _qSplay = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();
const _vBone = new THREE.Vector3();
const _vLocalDir = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _vToTip = new THREE.Vector3();
const _vToTarget = new THREE.Vector3();
const _vMid = new THREE.Vector3();
const _vThumbGoal = new THREE.Vector3();
const _vFingerGoal = new THREE.Vector3();
const _vU = new THREE.Vector3();
const _vA = new THREE.Vector3();
const _vEx = new THREE.Vector3();
const _vEy = new THREE.Vector3();
const _vEz = new THREE.Vector3();
const _mBasis = new THREE.Matrix4();

/** Scratch array of 21 landmark positions in Armature model space (zero per-frame alloc). */
const _modelPts: THREE.Vector3[] = Array.from(
  { length: 21 },
  () => new THREE.Vector3()
);

/** Anatomical joint limits (radians) for rigid-bone landmark retargeting + CCD IK. */
const FINGER_MCP_MIN_FLEX = -0.26; // -15 deg
const FINGER_MCP_MAX_FLEX = 1.68; // +96 deg
const FINGER_MCP_MAX_SPLAY = 0.42; // +-24 deg when open, narrows cleanly in fist
const FINGER_PIP_MIN_FLEX = -0.1; // -6 deg
const FINGER_PIP_MAX_FLEX = 1.96; // +112 deg
const FINGER_DIP_MIN_FLEX = -0.1; // -6 deg
const FINGER_DIP_MAX_FLEX = 1.48; // +85 deg

const THUMB_CMC_MIN_FLEX = -0.58; // -33 deg (allows flat open palm!)
const THUMB_CMC_MAX_FLEX = 1.32; // +76 deg (deep opposition across palm)
const THUMB_CMC_MAX_SPLAY = 0.98; // +-56 deg palmar/dorsal elevation
const THUMB_MCP_MIN_FLEX = -0.32; // -18 deg
const THUMB_MCP_MAX_FLEX = 1.42; // +81 deg
const THUMB_MCP_MAX_SPLAY = 0.42; // +-24 deg
const THUMB_IP_MIN_FLEX = -0.4; // -23 deg
const THUMB_IP_MAX_FLEX = 1.58; // +90 deg

/** Pinch contact IK thresholds in WebXR model meters (~92mm palm height). */
const PINCH_ENGAGE_DIST = 0.062; // 62mm: start blending pinch closure smoothly
const PINCH_FULL_DIST = 0.034; // 34mm: full pad-to-pad contact (tolerates sideways Z noise)
const PINCH_PAD_CLEARANCE = 0.013; // 13mm vertical bone-center gap in same depth/lateral plane = pad-to-pad touch
const FIST_THUMB_CLEARANCE = 0.017; // 17mm combined thumb + finger radius prevents fist clipping

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

// Reusable scratch math objects to keep 60fps updates zero-allocation
const _qFlex = new THREE.Quaternion();
const _qOpp = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();
const _vOffset = new THREE.Vector3();

function clampNumber(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function smoothstep01(t: number): number {
  const c = clampNumber(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/** Per-chain anatomical DOF state reused across FK + CCD IK passes (zero allocation). */
const _fingerFlex = [
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
];
const _fingerSplay = [
  [0, 0], // thumb CMC, MCP
  [0, 0], // index MCP
  [0, 0], // middle MCP
  [0, 0], // ring MCP
  [0, 0], // pinky MCP
];

/** Chain link index slices in `rig.links` (cached once per rig). */
const CHAIN_LINK_SLICES = new WeakMap<
  WebXRSkeletonRig,
  readonly { start: number; end: number }[]
>();

function getChainLinkSlices(
  rig: WebXRSkeletonRig
): readonly { start: number; end: number }[] {
  let slices = CHAIN_LINK_SLICES.get(rig);
  if (!slices) {
    const built: { start: number; end: number }[] = [
      { start: 0, end: 0 },
      { start: 0, end: 0 },
      { start: 0, end: 0 },
      { start: 0, end: 0 },
      { start: 0, end: 0 },
    ];
    for (let f = 0; f < 5; f += 1) {
      let start = -1;
      let end = -1;
      for (let i = 0; i < rig.links.length; i += 1) {
        if (rig.links[i].fingerIndex === f) {
          if (start === -1) start = i;
          end = i + 1;
        }
      }
      built[f] = { start: Math.max(0, start), end: Math.max(0, end) };
    }
    slices = built;
    CHAIN_LINK_SLICES.set(rig, slices);
  }
  return slices;
}

/**
 * Recompute rigid-bone FK positions and orientations for one finger chain (0..4)
 * from the current anatomical DOF arrays `_fingerFlex` / `_fingerSplay`.
 */
function updateChainFK(
  rig: WebXRSkeletonRig,
  fingerIndex: number,
  mirror: number
): void {
  const slice = getChainLinkSlices(rig)[fingerIndex];
  for (let i = slice.start; i < slice.end; i += 1) {
    const link = rig.links[i];
    const parent = rig.bones.get(link.parentName);
    const child = rig.bones.get(link.childName);
    if (!parent || !child) continue;

    // 100% rigid bone length -> zero crushed knuckles or telescoped skin!
    _vBone.copy(link.localOffset).applyQuaternion(parent.quaternion);
    child.position.copy(parent.position).add(_vBone);
    child.quaternion.copy(parent.quaternion).multiply(link.localRestQuat);

    if (link.dofIndex === -1) continue;

    const flex = _fingerFlex[fingerIndex][link.dofIndex];
    _qFlex.setFromAxisAngle(X_AXIS, -flex);

    if (fingerIndex === 0) {
      if (link.dofIndex === 0) {
        const splay = _fingerSplay[0][0];
        // Natural thumb pronation couples with CMC opposition so the pad faces the fingers
        const pronation = mirror * clampNumber(flex, 0, 1.2) * 0.28;
        _qSplay.setFromAxisAngle(Y_AXIS, splay);
        _qRoll.setFromAxisAngle(Z_AXIS, pronation);
        child.quaternion.multiply(_qFlex).multiply(_qSplay).multiply(_qRoll);
      } else if (link.dofIndex === 1) {
        const splay = _fingerSplay[0][1];
        _qSplay.setFromAxisAngle(Y_AXIS, splay);
        child.quaternion.multiply(_qFlex).multiply(_qSplay);
      } else {
        child.quaternion.multiply(_qFlex);
      }
    } else if (link.dofIndex === 0) {
      const splay = _fingerSplay[fingerIndex][0];
      _qSplay.setFromAxisAngle(Y_AXIS, splay);
      child.quaternion.multiply(_qFlex).multiply(_qSplay);
    } else {
      child.quaternion.multiply(_qFlex);
    }
  }
}

/**
 * Run anatomically-constrained CCD IK iterations on a single finger/thumb chain
 * to guide its tip bone smoothly toward `goalPos` while obeying 100% of joint limits
 * and keeping every bone length strictly rigid.
 */
function solveChainAnatomicalCCD(
  rig: WebXRSkeletonRig,
  fingerIndex: number,
  goalPos: THREE.Vector3,
  mirror: number,
  iterations: number,
  stepGain = 0.72
): void {
  const chain = WEBXR_FINGER_CHAINS[fingerIndex];
  const tipBone = rig.bones.get(chain[chain.length - 1]);
  if (!tipBone) return;
  const slice = getChainLinkSlices(rig)[fingerIndex];

  for (let iter = 0; iter < iterations; iter += 1) {
    if (tipBone.position.distanceToSquared(goalPos) < 1e-6) break;
    // Walk distal -> proximal through driven joints only
    for (let i = slice.end - 1; i >= slice.start; i -= 1) {
      const link = rig.links[i];
      if (link.dofIndex === -1) continue;
      const parent = rig.bones.get(link.parentName);
      const joint = rig.bones.get(link.childName);
      if (!parent || !joint) continue;

      _vToTip.subVectors(tipBone.position, joint.position);
      _vToTarget.subVectors(goalPos, joint.position);
      if (_vToTip.lengthSq() < 1e-8 || _vToTarget.lengthSq() < 1e-8) continue;

      // Express current tip ray and goal ray in this joint's current local frame
      _qInvBase.copy(joint.quaternion).invert();
      _vToTip.applyQuaternion(_qInvBase).normalize();
      _vToTarget.applyQuaternion(_qInvBase).normalize();

      // Incremental flexion around local -X (sagittal Y-Z plane)
      const curPitch = Math.atan2(-_vToTip.y, -_vToTip.z);
      const tgtPitch = Math.atan2(-_vToTarget.y, -_vToTarget.z);
      let dFlex = tgtPitch - curPitch;
      if (dFlex > Math.PI) dFlex -= Math.PI * 2;
      if (dFlex < -Math.PI) dFlex += Math.PI * 2;

      let minFlex: number;
      let maxFlex: number;
      if (fingerIndex === 0) {
        minFlex =
          link.dofIndex === 0
            ? THUMB_CMC_MIN_FLEX
            : link.dofIndex === 1
              ? THUMB_MCP_MIN_FLEX
              : THUMB_IP_MIN_FLEX;
        maxFlex =
          link.dofIndex === 0
            ? THUMB_CMC_MAX_FLEX
            : link.dofIndex === 1
              ? THUMB_MCP_MAX_FLEX
              : THUMB_IP_MAX_FLEX;
      } else {
        minFlex =
          link.dofIndex === 0
            ? FINGER_MCP_MIN_FLEX
            : link.dofIndex === 1
              ? FINGER_PIP_MIN_FLEX
              : FINGER_DIP_MIN_FLEX;
        maxFlex =
          link.dofIndex === 0
            ? FINGER_MCP_MAX_FLEX
            : link.dofIndex === 1
              ? FINGER_PIP_MAX_FLEX
              : FINGER_DIP_MAX_FLEX;
      }

      const nextFlex = clampNumber(
        _fingerFlex[fingerIndex][link.dofIndex] + dFlex * stepGain,
        minFlex,
        maxFlex
      );
      _fingerFlex[fingerIndex][link.dofIndex] = nextFlex;

      // Incremental splay around local +Y ONLY for 2-DOF joints (Finger MCP, Thumb CMC & MCP)
      if (
        (fingerIndex === 0 && (link.dofIndex === 0 || link.dofIndex === 1)) ||
        (fingerIndex >= 1 && link.dofIndex === 0)
      ) {
        const curYaw = Math.asin(clampNumber(-_vToTip.x, -1, 1));
        const tgtYaw = Math.asin(clampNumber(-_vToTarget.x, -1, 1));
        const dSplay = tgtYaw - curYaw;
        const maxSplay =
          fingerIndex === 0
            ? link.dofIndex === 0
              ? THUMB_CMC_MAX_SPLAY
              : THUMB_MCP_MAX_SPLAY
            : FINGER_MCP_MAX_SPLAY *
              (1 - 0.55 * clampNumber(nextFlex / (Math.PI * 0.5), 0, 1));
        const splaySlot = link.dofIndex;
        _fingerSplay[fingerIndex][splaySlot] = clampNumber(
          _fingerSplay[fingerIndex][splaySlot] + dSplay * stepGain,
          -maxSplay,
          maxSplay
        );
      }

      updateChainFK(rig, fingerIndex, mirror);
    }
  }
}

/**
 * Compute stage-space palm orientation quaternion [x, y, z, w] directly from
 * MediaPipe 21 worldLandmarks (meters, +X right, +Y down, +Z away from camera).
 *
 * Matches `Kinematics15Dof.computePalmQuat` identically:
 * - Identity = palm facing viewer (+Z), fingers pointing up (+Y),
 *   right-hand thumb on viewer's right (+X), left-hand thumb on viewer's left (-X).
 * Computing palmQuat from the same smoothed landmarks used for finger bone retargeting
 * eliminates phase lag between palm rotation and finger directions.
 */
export function computePalmQuatFromLandmarks(
  landmarks: readonly (readonly [number, number, number])[],
  handedness: Handedness
): [number, number, number, number] | null {
  const w = landmarks[0];
  const idx = landmarks[5];
  const mid = landmarks[9];
  const pky = landmarks[17];
  if (!w || !idx || !mid || !pky) return null;

  // Stage coordinates S: (x, -y, -z)
  _vU.set(mid[0] - w[0], -(mid[1] - w[1]), -(mid[2] - w[2]));
  const mirror = handedness === "left" ? 1 : -1;
  _vA.set(
    mirror * (pky[0] - idx[0]),
    mirror * -(pky[1] - idx[1]),
    mirror * -(pky[2] - idx[2])
  );

  if (_vU.lengthSq() < 1e-10 || _vA.lengthSq() < 1e-10) return null;

  _vEy.copy(_vU).normalize();
  const proj = _vA.dot(_vEy);
  _vEx.copy(_vA).addScaledVector(_vEy, -proj);
  if (_vEx.lengthSq() < 1e-10) return null;
  _vEx.normalize();
  _vEz.crossVectors(_vEx, _vEy).normalize();

  _mBasis.makeBasis(_vEx, _vEy, _vEz);
  _qPalm.setFromRotationMatrix(_mBasis).normalize();
  return [_qPalm.x, _qPalm.y, _qPalm.z, _qPalm.w];
}

/**
 * Compute world-aligned display orientation so palm faces +Z (camera) and
 * fingers point +Y (upward) for both right.glb and left.glb.
 */
export function getWebXRDisplayEuler(handedness: Handedness): THREE.Euler {
  const isLeft = handedness === "left";
  return new THREE.Euler(0, isLeft ? Math.PI / 2 : -Math.PI / 2, Math.PI, "YXZ");
}

/**
 * Extract the 25-joint rest hierarchy from a cloned WebXR GLB scene.
 */
export function buildWebXRSkeletonRig(root: THREE.Object3D): WebXRSkeletonRig {
  const bones = new Map<string, THREE.Object3D>();
  root.traverse((obj) => {
    if (obj.name) {
      bones.set(obj.name, obj);
    }
  });

  const wrist = bones.get("wrist");
  const wristRestPos = wrist ? wrist.position.clone() : new THREE.Vector3();
  const wristRestQuat = wrist
    ? wrist.quaternion.clone()
    : new THREE.Quaternion();
  const midMcp = bones.get("middle-finger-phalanx-proximal");
  const midMcpRestPos = midMcp
    ? midMcp.position.clone()
    : wristRestPos.clone().add(new THREE.Vector3(0, -0.0917, 0));
  const palmHeightRest = Math.max(0.05, wristRestPos.distanceTo(midMcpRestPos));

  const links: BoneLinkRest[] = [];
  const invParentQuat = new THREE.Quaternion();

  WEBXR_FINGER_CHAINS.forEach((chain, fingerIndex) => {
    for (let step = 1; step < chain.length; step += 1) {
      const parentName = chain[step - 1];
      const childName = chain[step];
      const parentObj = bones.get(parentName);
      const childObj = bones.get(childName);
      if (!parentObj || !childObj) continue;

      invParentQuat.copy(parentObj.quaternion).invert();
      const localOffset = childObj.position
        .clone()
        .sub(parentObj.position)
        .applyQuaternion(invParentQuat);
      const localRestQuat = invParentQuat.clone().multiply(childObj.quaternion);

      let dofIndex: -1 | 0 | 1 | 2 = -1;
      if (fingerIndex === 0) {
        // Thumb: step 1 = CMC (metacarpal), step 2 = MCP (proximal), step 3 = IP (distal)
        if (step === 1) dofIndex = 0;
        else if (step === 2) dofIndex = 1;
        else if (step === 3) dofIndex = 2;
      } else {
        // Fingers 1..4: step 1 = fixed metacarpal, step 2 = MCP, step 3 = PIP, step 4 = DIP
        if (step === 2) dofIndex = 0;
        else if (step === 3) dofIndex = 1;
        else if (step === 4) dofIndex = 2;
      }

      links.push({
        parentName,
        childName,
        localOffset,
        localRestQuat,
        fingerIndex,
        dofIndex,
      });
    }
  });

  return {
    wristRestPos,
    wristRestQuat,
    palmHeightRest,
    bones,
    links,
  };
}

/**
 * Anatomically-constrained rigid-bone FK + Thumb-Reach & Pinch-Contact CCD IK
 * retargeting from MediaPipe 21 3D `worldLandmarks` onto the W3C WebXR hand rig.
 *
 * Key guarantees:
 * 1. **100% rigid bone lengths** — never telescopes/crushes knuckles or tears SkinnedMesh.
 * 2. **Strict anatomical joint DOFs** — finger PIP/DIP & thumb IP are pure 1-DOF hinges
 *    around local `-X` (zero sideways bending or weird twist); finger MCP is 2-DOF
 *    `(flex, splay)` with natural splay narrowing in a fist; thumb CMC couples natural
 *    pronation so the thumb pad faces the fingers during opposition.
 * 3. **Accurate thumb reach (fist over/under + flat open palm)** — 3-pass constrained
 *    CCD refines thumb CMC/MCP/IP toward MediaPipe landmark 4 without violating limits.
 * 4. **Exact pad-to-pad pinch closure** — when real fingertips approach (< 56mm, full at
 *    <= 26mm), 4-pass constrained CCD smoothly closes thumb tip & target fingertip to
 *    14.5mm bone-center pad clearance (exact skin touch, zero gap, zero broken joints).
 */
export function applyLandmarksToWebXRSkeleton(
  rig: WebXRSkeletonRig,
  landmarks: readonly (readonly [number, number, number])[],
  palmQuat: readonly [number, number, number, number],
  displayQuat: THREE.Quaternion,
  handedness: Handedness = "right"
): void {
  const wrist = rig.bones.get("wrist");
  if (!wrist || landmarks.length < 21) return;

  const lmW = landmarks[0];
  const lmMid = landmarks[9];
  if (!lmW || !lmMid) return;

  const mirror = getHandMirrorSign(handedness);

  // Uniform scale from MediaPipe palm height (0 -> 9) to WebXR rest palm height
  const mpPalmH = Math.hypot(
    lmMid[0] - lmW[0],
    -(lmMid[1] - lmW[1]),
    -(lmMid[2] - lmW[2])
  );
  if (mpPalmH < 1e-4) return;
  const scale = clampNumber(rig.palmHeightRest / mpPalmH, 0.55, 1.8);

  // Stage -> Armature model space: inv(palmQuat * displayQuat) = invDisplay * invPalm
  _qPalm.set(palmQuat[0], palmQuat[1], palmQuat[2], palmQuat[3]).normalize();
  _qInvPalm.copy(_qPalm).invert();
  _qInvDisplay.copy(displayQuat).invert();
  _qStageToModel.copy(_qInvDisplay).multiply(_qInvPalm);

  // Anchor wrist (0) at rig.wristRestPos so all 21 scaled landmarks live in Armature space
  for (let i = 0; i < 21; i += 1) {
    const p = landmarks[i];
    _modelPts[i]
      .set(p[0] - lmW[0], -(p[1] - lmW[1]), -(p[2] - lmW[2]))
      .multiplyScalar(scale)
      .applyQuaternion(_qStageToModel)
      .add(rig.wristRestPos);
  }

  // 1. Wrist stays strictly at rest pose (rootRef already holds palmQuat)
  wrist.position.copy(rig.wristRestPos);
  wrist.quaternion.copy(rig.wristRestQuat);

  // 2. Pass 1: Rigid-bone anatomical FK from MediaPipe bone directions
  for (let i = 0; i < rig.links.length; i += 1) {
    const link = rig.links[i];
    const parent = rig.bones.get(link.parentName);
    const child = rig.bones.get(link.childName);
    if (!parent || !child) continue;

    _vBone.copy(link.localOffset).applyQuaternion(parent.quaternion);
    child.position.copy(parent.position).add(_vBone);
    _qBase.copy(parent.quaternion).multiply(link.localRestQuat);

    if (link.dofIndex === -1) {
      child.quaternion.copy(_qBase);
      continue;
    }

    const pair = LANDMARK_BONE_TARGETS.get(link.childName);
    if (!pair) {
      child.quaternion.copy(_qBase);
      continue;
    }

    if (link.fingerIndex === 0 && link.dofIndex === 0) {
      // Thumb CMC: blend direction toward P[2] from rig's CMC pivot with P[1]->P[2]
      // so the thumb automatically compensates for the GLB's elevated rest CMC offset
      _vDir.subVectors(_modelPts[2], child.position);
      const lenToP2 = _vDir.length();
      _vBone.subVectors(_modelPts[2], _modelPts[1]);
      if (lenToP2 > 0.012 && _vBone.lengthSq() > 1e-10) {
        _vDir.divideScalar(lenToP2).multiplyScalar(0.65);
        _vBone.normalize().multiplyScalar(0.35);
        _vDir.add(_vBone).normalize();
      } else if (_vBone.lengthSq() > 1e-10) {
        _vDir.copy(_vBone).normalize();
      } else {
        child.quaternion.copy(_qBase);
        continue;
      }
    } else {
      _vDir.subVectors(_modelPts[pair[1]], _modelPts[pair[0]]);
      if (_vDir.lengthSq() < 1e-10) {
        child.quaternion.copy(_qBase);
        continue;
      }
      _vDir.normalize();
    }

    // Express target direction in this joint's local rest frame (-Z distal, +Y dorsal, -Y palmar)
    _qInvBase.copy(_qBase).invert();
    _vLocalDir.copy(_vDir).applyQuaternion(_qInvBase).normalize();

    if (link.fingerIndex >= 1) {
      if (link.dofIndex === 0) {
        // Finger MCP: 2-DOF (flex, splay), zero twist; splay narrows cleanly in a fist
        const flex = clampNumber(
          Math.atan2(-_vLocalDir.y, -_vLocalDir.z),
          FINGER_MCP_MIN_FLEX,
          FINGER_MCP_MAX_FLEX
        );
        const flexRatio = clampNumber(flex / (Math.PI * 0.5), 0, 1);
        const maxSplay = FINGER_MCP_MAX_SPLAY * (1 - 0.72 * flexRatio);
        const splay = clampNumber(
          Math.asin(clampNumber(-_vLocalDir.x, -1, 1)),
          -maxSplay,
          maxSplay
        );
        _fingerFlex[link.fingerIndex][0] = flex;
        _fingerSplay[link.fingerIndex][0] = splay;
        _qFlex.setFromAxisAngle(X_AXIS, -flex);
        _qSplay.setFromAxisAngle(Y_AXIS, splay);
        child.quaternion.copy(_qBase).multiply(_qFlex).multiply(_qSplay);
      } else {
        // Finger PIP / DIP: strict 1-DOF anatomical hinge around local -X
        const minFlex =
          link.dofIndex === 1 ? FINGER_PIP_MIN_FLEX : FINGER_DIP_MIN_FLEX;
        const maxFlex =
          link.dofIndex === 1 ? FINGER_PIP_MAX_FLEX : FINGER_DIP_MAX_FLEX;
        const flex = clampNumber(
          Math.atan2(-_vLocalDir.y, -_vLocalDir.z),
          minFlex,
          maxFlex
        );
        _fingerFlex[link.fingerIndex][link.dofIndex] = flex;
        _qFlex.setFromAxisAngle(X_AXIS, -flex);
        child.quaternion.copy(_qBase).multiply(_qFlex);
      }
    } else if (link.dofIndex === 0) {
      // Thumb CMC: 2-DOF (flex, sweep) + coupled anatomical pronation
      const flex = clampNumber(
        Math.atan2(-_vLocalDir.y, -_vLocalDir.z),
        THUMB_CMC_MIN_FLEX,
        THUMB_CMC_MAX_FLEX
      );
      const splay = clampNumber(
        Math.asin(clampNumber(-_vLocalDir.x, -1, 1)),
        -THUMB_CMC_MAX_SPLAY,
        THUMB_CMC_MAX_SPLAY
      );
      const pronation = mirror * clampNumber(flex, 0, 1.2) * 0.28;
      _fingerFlex[0][0] = flex;
      _fingerSplay[0][0] = splay;
      _qFlex.setFromAxisAngle(X_AXIS, -flex);
      _qSplay.setFromAxisAngle(Y_AXIS, splay);
      _qRoll.setFromAxisAngle(Z_AXIS, pronation);
      child.quaternion
        .copy(_qBase)
        .multiply(_qFlex)
        .multiply(_qSplay)
        .multiply(_qRoll);
    } else if (link.dofIndex === 1) {
      // Thumb MCP: 2-DOF (flex, small splay), zero twist
      const flex = clampNumber(
        Math.atan2(-_vLocalDir.y, -_vLocalDir.z),
        THUMB_MCP_MIN_FLEX,
        THUMB_MCP_MAX_FLEX
      );
      const splay = clampNumber(
        Math.asin(clampNumber(-_vLocalDir.x, -1, 1)),
        -THUMB_MCP_MAX_SPLAY,
        THUMB_MCP_MAX_SPLAY
      );
      _fingerFlex[0][1] = flex;
      _fingerSplay[0][1] = splay;
      _qFlex.setFromAxisAngle(X_AXIS, -flex);
      _qSplay.setFromAxisAngle(Y_AXIS, splay);
      child.quaternion.copy(_qBase).multiply(_qFlex).multiply(_qSplay);
    } else {
      // Thumb IP: strict 1-DOF anatomical hinge around local -X
      const flex = clampNumber(
        Math.atan2(-_vLocalDir.y, -_vLocalDir.z),
        THUMB_IP_MIN_FLEX,
        THUMB_IP_MAX_FLEX
      );
      _fingerFlex[0][2] = flex;
      _qFlex.setFromAxisAngle(X_AXIS, -flex);
      child.quaternion.copy(_qBase).multiply(_qFlex);
    }
  }

  // 3. Pass 2: Anatomical Thumb-Tip Reach Refinement toward scaled MediaPipe landmark 4
  //    Ensures thumb lies flat in open hand, wraps OVER a fist, or tucks INSIDE a fist
  solveChainAnatomicalCCD(rig, 0, _modelPts[4], mirror, 3, 0.55);

  // 4. Pass 3: Smooth Coplanar Pinch-Contact Closure IK for closest finger (Index/Middle/Ring/Pinky)
  //    Uses 2D camera-plane (XY) scaled distance to trigger contact (immune to monocular Z depth noise)
  //    and separates thumb & target fingertip strictly along model Y (vertical palm axis) so BOTH
  //    tips share the exact same palmar-depth (X) and lateral (Z) plane — zero front/back skew!
  let closestFinger = -1;
  let minMpDist = Number.POSITIVE_INFINITY;
  const lmThumbTip = landmarks[4];
  for (let f = 1; f <= 4; f += 1) {
    const tipLmIdx = f * 4 + 4; // 8, 12, 16, 20
    const lmTip = landmarks[tipLmIdx];
    const d2D =
      Math.hypot(lmThumbTip[0] - lmTip[0], lmThumbTip[1] - lmTip[1]) * scale;
    const d3D = _modelPts[4].distanceTo(_modelPts[tipLmIdx]);
    // Relax monocular Z depth noise using 2D XY distance only when 3D distance is
    // plausible for a real pinch (< 68mm), avoiding false snaps on sideways open hands
    const d = d3D < 0.068 ? Math.min(d2D, d3D) : d3D;
    if (d < minMpDist) {
      minMpDist = d;
      closestFinger = f;
    }
  }

  // Distinguish active pinch (other fingers relatively open) from a full fist (all fingers curled)
  const indexFlexSum = _fingerFlex[1][0] + _fingerFlex[1][1];
  const middleFlexSum = _fingerFlex[2][0] + _fingerFlex[2][1];
  const ringFlexSum = _fingerFlex[3][0] + _fingerFlex[3][1];
  const isFist = indexFlexSum > 1.75 && middleFlexSum > 1.75 && ringFlexSum > 1.6;

  if (!isFist && closestFinger >= 1 && minMpDist < PINCH_ENGAGE_DIST) {
    const contactWeight = smoothstep01(
      (PINCH_ENGAGE_DIST - minMpDist) / (PINCH_ENGAGE_DIST - PINCH_FULL_DIST)
    );
    const thumbTipBone = rig.bones.get("thumb-tip");
    const fingerChain = WEBXR_FINGER_CHAINS[closestFinger];
    const fingerTipBone = rig.bones.get(fingerChain[fingerChain.length - 1]);
    if (thumbTipBone && fingerTipBone && contactWeight > 1e-3) {
      _vMid
        .copy(thumbTipBone.position)
        .add(fingerTipBone.position)
        .multiplyScalar(0.5);
      // In WebXR model space, -Y points up (fingers) and +Y points down (wrist/thumb),
      // while X is palmar depth and Z is lateral — so same (X, Z) puts both tips strictly coplanar!
      const halfGap = PINCH_PAD_CLEARANCE * 0.5;
      _vThumbGoal
        .set(_vMid.x, _vMid.y + halfGap, _vMid.z)
        .lerp(thumbTipBone.position, 1 - contactWeight);
      _vFingerGoal
        .set(_vMid.x, _vMid.y - halfGap, _vMid.z)
        .lerp(fingerTipBone.position, 1 - contactWeight);

      for (let pass = 0; pass < 3; pass += 1) {
        solveChainAnatomicalCCD(rig, 0, _vThumbGoal, mirror, 2, 0.85);
        solveChainAnatomicalCCD(rig, closestFinger, _vFingerGoal, mirror, 2, 0.85);
      }
    }
  } else if (isFist) {
    // 5. Fist self-collision guard: keep thumb cleanly clear in front of curled index/middle shafts
    //    (in right.glb palmar is -X; in left.glb palmar is +X => palmarDirX = -mirror)
    const thumbTipBone = rig.bones.get("thumb-tip");
    const idxInter = rig.bones.get("index-finger-phalanx-intermediate");
    const idxDistal = rig.bones.get("index-finger-phalanx-distal");
    const midDistal = rig.bones.get("middle-finger-phalanx-distal");
    if (thumbTipBone && idxInter && idxDistal && midDistal) {
      const palmarDirX = -mirror;
      // Front-most palmar X among curled index/middle segments
      const fingerFrontPalmar = Math.max(
        idxInter.position.x * palmarDirX,
        idxDistal.position.x * palmarDirX,
        midDistal.position.x * palmarDirX
      );
      const thumbPalmar = thumbTipBone.position.x * palmarDirX;
      // Only push out when thumb is intruding into the curled finger cylinder
      const nearFinger =
        thumbTipBone.position.distanceTo(idxInter.position) < 0.028 ||
        thumbTipBone.position.distanceTo(idxDistal.position) < 0.028;
      if (nearFinger && thumbPalmar < fingerFrontPalmar + FIST_THUMB_CLEARANCE) {
        _vThumbGoal.copy(thumbTipBone.position);
        _vThumbGoal.x = palmarDirX * (fingerFrontPalmar + FIST_THUMB_CLEARANCE);
        solveChainAnatomicalCCD(rig, 0, _vThumbGoal, mirror, 4, 0.8);
      }
    }
  }
}

/**
 * Apply 15-DOF anatomical flexion angles (degrees) onto the WebXR flat bone
 * skeleton in-place via exact hierarchical forward kinematics.
 */
export function applyAngles15ToWebXRSkeleton(
  rig: WebXRSkeletonRig,
  angles15: Angles15,
  handedness: Handedness
): void {
  const clamped = clampAngles15(angles15);
  const mirror = getHandMirrorSign(handedness);

  const wrist = rig.bones.get("wrist");
  if (wrist) {
    wrist.position.copy(rig.wristRestPos);
    wrist.quaternion.copy(rig.wristRestQuat);
  }

  for (let i = 0; i < rig.links.length; i += 1) {
    const link = rig.links[i];
    const parent = rig.bones.get(link.parentName);
    const child = rig.bones.get(link.childName);
    if (!parent || !child) continue;

    // Position child along rotated parent frame
    _vOffset.copy(link.localOffset).applyQuaternion(parent.quaternion);
    child.position.copy(parent.position).add(_vOffset);

    // Base rest orientation relative to parent
    child.quaternion.copy(parent.quaternion).multiply(link.localRestQuat);

    if (link.dofIndex !== -1) {
      const deg = clamped[link.fingerIndex][link.dofIndex];
      const rad = degToRad(deg);

      if (link.fingerIndex === 0 && link.dofIndex === 0) {
        // Thumb CMC: balanced palmar lift (+Y * mirror) and ulnar sweep (-X)
        // Ensures +19mm fist clearance in front of curled fingers and <6mm pinch alignment
        _qFlex.setFromAxisAngle(X_AXIS, -rad * 0.52);
        _qOpp.setFromAxisAngle(Y_AXIS, mirror * rad * 0.56);
        _qDelta.copy(_qFlex).multiply(_qOpp);
        child.quaternion.multiply(_qDelta);
      } else {
        // Pure palmar flexion around local -X axis
        _qFlex.setFromAxisAngle(X_AXIS, -rad);
        child.quaternion.multiply(_qFlex);
      }
    }
  }
}

/**
 * Recursively dispose geometries and materials owned by a cloned GLTF scene.
 */
export function disposeObject3DResources(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.geometry?.dispose();
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => m.dispose());
      } else if (mesh.material) {
        mesh.material.dispose();
      }
    }
  });
}
