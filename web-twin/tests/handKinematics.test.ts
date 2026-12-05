import { describe, expect, it } from "vitest";
import * as THREE from "three";

import type { Angles15, Handedness } from "../src/types/protocol";
import {
  FINGER_GEOMETRY_SPECS,
  getFingerBaseOffset,
} from "../src/twin/handGeometrySpec";
import {
  applyAngles15ToWebXRSkeleton,
  applyLandmarksToWebXRSkeleton,
  buildWebXRSkeletonRig,
  computePalmQuatFromLandmarks,
  getWebXRDisplayEuler,
} from "../src/twin/webxrHandRig";
import {
  clampAngle,
  clampAngles15,
  computeDampingAlpha,
  computeFingerBoneRotations,
  createNeutralAngles15,
  degToRad,
  FINGER_ANGLE_LIMITS,
  generateMockPatternAngles,
  getHandMirrorSign,
  lerpAngles15,
  normalizeQuat,
  PINCH_TARGET_POSES,
  radToDeg,
  slerpQuatArray,
} from "../src/twin/handKinematics";

function computeThumbJointWorldPositions(
  angles15: Angles15,
  handedness: Handedness
) {
  const spec = FINGER_GEOMETRY_SPECS[0];
  const rot = computeFingerBoneRotations(angles15, handedness)[0];
  const base = new THREE.Vector3(...getFingerBaseOffset(spec, handedness));

  const qCmc = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(
      rot.proximal.x,
      rot.proximal.y,
      rot.proximal.z,
      rot.proximal.order ?? "XYZ"
    )
  );
  const qMcp = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(rot.middle.x, rot.middle.y, rot.middle.z, "XYZ")
  );
  const qIp = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(rot.distal.x, rot.distal.y, rot.distal.z, "XYZ")
  );

  const qWorldMcp = qCmc.clone().multiply(qMcp);
  const qWorldIp = qWorldMcp.clone().multiply(qIp);

  const mcpPos = base
    .clone()
    .add(new THREE.Vector3(0, spec.lengths[0], 0).applyQuaternion(qCmc));
  const ipPos = mcpPos
    .clone()
    .add(new THREE.Vector3(0, spec.lengths[1], 0).applyQuaternion(qWorldMcp));
  const tipPos = ipPos
    .clone()
    .add(new THREE.Vector3(0, spec.lengths[2], 0).applyQuaternion(qWorldIp));

  return { base, mcpPos, ipPos, tipPos };
}

describe("handKinematics angle conversions and clamping", () => {
  it("converts degrees and radians accurately", () => {
    expect(degToRad(0)).toBe(0);
    expect(degToRad(90)).toBeCloseTo(Math.PI / 2, 6);
    expect(degToRad(180)).toBeCloseTo(Math.PI, 6);
    expect(radToDeg(Math.PI)).toBeCloseTo(180, 6);
  });

  it("clamps single angles and handles non-finite values safely", () => {
    expect(clampAngle(-15, 0, 90)).toBe(0);
    expect(clampAngle(120, 0, 90)).toBe(90);
    expect(clampAngle(45, 0, 90)).toBe(45);
    expect(clampAngle(Number.NaN, 0, 90)).toBe(0);
    expect(clampAngle(Number.POSITIVE_INFINITY, 0, 90)).toBe(0);
  });

  it("clamps 5x3 angles15 strictly within per-finger anatomical bounds", () => {
    const extreme: Angles15 = [
      [-10, 120, 140],
      [-5, 150, 99],
      [200, -2, 85],
      [45, 60, 30],
      [95, 110, 80],
    ];
    const clamped = clampAngles15(extreme);

    // Thumb bounds: [0,70], [0,80], [0,90]
    expect(clamped[0]).toEqual([0, 80, 90]);
    // Index bounds: [0,95], [0,110], [0,80]
    expect(clamped[1]).toEqual([0, 110, 80]);
    // Middle bounds
    expect(clamped[2]).toEqual([95, 0, 80]);
    // Ring unchanged
    expect(clamped[3]).toEqual([45, 60, 30]);
    // Pinky at max bounds
    expect(clamped[4]).toEqual([95, 110, 80]);
  });
});

describe("handKinematics left/right symmetry and bone rotations", () => {
  it("returns opposite mirror signs for right vs left hands", () => {
    expect(getHandMirrorSign("right")).toBe(1);
    expect(getHandMirrorSign("left")).toBe(-1);
    expect(getHandMirrorSign("unknown")).toBe(1);
  });

  it("mirrors thumb lateral/opposition axes symmetrically while preserving flexion sign", () => {
    const pose: Angles15 = [
      [35, 45, 50],
      [40, 60, 30],
      [30, 50, 25],
      [25, 45, 20],
      [20, 40, 15],
    ];
    const rightRot = computeFingerBoneRotations(pose, "right");
    const leftRot = computeFingerBoneRotations(pose, "left");

    // Thumb proximal X flexion is identical; Y and Z opposition mirror strictly
    expect(rightRot[0].proximal.x).toBeCloseTo(leftRot[0].proximal.x, 6);
    expect(rightRot[0].proximal.y).toBeCloseTo(-leftRot[0].proximal.y, 6);
    expect(rightRot[0].proximal.z).toBeCloseTo(-leftRot[0].proximal.z, 6);
    expect(rightRot[0].middle.x).toBeCloseTo(leftRot[0].middle.x, 6);
    expect(rightRot[0].distal.x).toBeCloseTo(leftRot[0].distal.x, 6);

    // Fingers 1..4 flexion around X matches exact radian conversion
    for (let f = 1; f < 5; f += 1) {
      expect(rightRot[f].proximal.x).toBeCloseTo(degToRad(pose[f][0]), 6);
      expect(rightRot[f].middle.x).toBeCloseTo(degToRad(pose[f][1]), 6);
      expect(rightRot[f].distal.x).toBeCloseTo(degToRad(pose[f][2]), 6);
      expect(leftRot[f].proximal.x).toBeCloseTo(rightRot[f].proximal.x, 6);
      // Natural Z splay mirrors across left/right
      expect(leftRot[f].proximal.z).toBeCloseTo(-rightRot[f].proximal.z, 6);
    }
  });

  it("curls thumb inward across the palm during flexion for both hands", () => {
    const open = createNeutralAngles15();
    const fist: Angles15 = [
      [58, 65, 70],
      [85, 95, 65],
      [85, 95, 65],
      [80, 90, 60],
      [75, 85, 58],
    ];

    // Right hand: open thumb points outward (+X); flexed thumb curls inward (-X) & forward (+Z)
    const rOpen = computeThumbJointWorldPositions(open, "right");
    const rFist = computeThumbJointWorldPositions(fist, "right");
    expect(rOpen.tipPos.x).toBeGreaterThan(rOpen.mcpPos.x);
    expect(rFist.tipPos.x).toBeLessThan(rFist.mcpPos.x);
    expect(rFist.tipPos.z).toBeGreaterThan(0.25);

    // Left hand: exact horizontal mirror — open points (-X); flexed curls inward (+X) & forward (+Z)
    const lOpen = computeThumbJointWorldPositions(open, "left");
    const lFist = computeThumbJointWorldPositions(fist, "left");
    expect(lOpen.tipPos.x).toBeLessThan(lOpen.mcpPos.x);
    expect(lFist.tipPos.x).toBeGreaterThan(lFist.mcpPos.x);
    expect(lFist.tipPos.x).toBeCloseTo(-rFist.tipPos.x, 5);
    expect(lFist.tipPos.z).toBeCloseTo(rFist.tipPos.z, 5);
  });
});

/** Exact W3C WebXR right.glb rest transforms for thumb, index, and middle chains. */
const WEBXR_RIGHT_REST_NODES: readonly [
  string,
  [number, number, number],
  [number, number, number, number],
][] = [
  ["wrist", [0.0391, 0.0558, 0.0092], [-0.5, -0.5, -0.5, 0.5]],
  ["thumb-metacarpal", [0.02, 0.0198, -0.0189], [-0.4643, 0.1583, -0.2094, 0.8459]],
  ["thumb-phalanx-proximal", [0.0048, -0.0034, -0.0358], [-0.4183, 0.0352, -0.2559, 0.8708]],
  ["thumb-phalanx-distal", [-0.0046, -0.0273, -0.0578], [-0.345, 0.1087, -0.2086, 0.9087]],
  ["thumb-tip", [-0.0098, -0.0359, -0.0687], [-0.3435, 0.1142, -0.2148, 0.9071]],
  ["index-finger-metacarpal", [0.0321, 0.0266, -0.001], [-0.4802, -0.4549, -0.5219, 0.5386]],
  ["index-finger-phalanx-proximal", [0.0318, -0.0328, -0.0144], [-0.5426, -0.4637, -0.5029, 0.4875]],
  ["index-finger-phalanx-intermediate", [0.0286, -0.078, -0.0129], [-0.5373, -0.487, -0.5076, 0.4653]],
  ["index-finger-phalanx-distal", [0.0264, -0.1021, -0.0115], [-0.5076, -0.5423, -0.4631, 0.4835]],
  ["index-finger-tip", [0.027, -0.1136, -0.0103], [-0.5125, -0.5477, -0.458, 0.477]],
  ["middle-finger-metacarpal", [0.0331, 0.0267, 0.0057], [-0.4623, -0.5136, -0.5418, 0.4785]],
  ["middle-finger-phalanx-proximal", [0.0366, -0.0359, 0.0074], [-0.5452, -0.5015, -0.5052, 0.4428]],
  ["middle-finger-phalanx-intermediate", [0.0321, -0.0823, 0.0118], [-0.5477, -0.5186, -0.496, 0.4301]],
  ["middle-finger-phalanx-distal", [0.0293, -0.1096, 0.0148], [-0.4841, -0.5787, -0.4641, 0.4641]],
  ["middle-finger-tip", [0.0304, -0.1216, 0.0165], [-0.4804, -0.5764, -0.469, 0.4658]],
  ["ring-finger-metacarpal", [0.0331, 0.0288, 0.0173], [-0.4707, -0.5854, -0.5307, 0.3925]],
  ["ring-finger-phalanx-proximal", [0.0326, -0.0289, 0.0266], [-0.5545, -0.5538, -0.4881, 0.3842]],
  ["ring-finger-phalanx-intermediate", [0.0282, -0.0705, 0.0359], [-0.546, -0.5786, -0.4913, 0.3546]],
  ["ring-finger-phalanx-distal", [0.025, -0.0961, 0.0423], [-0.5122, -0.5766, -0.5031, 0.3899]],
  ["ring-finger-tip", [0.0242, -0.1078, 0.0447], [-0.5107, -0.5773, -0.5058, 0.3875]],
  ["pinky-finger-metacarpal", [0.0297, 0.0217, 0.0322], [-0.4594, -0.643, -0.5348, 0.2993]],
  ["pinky-finger-phalanx-proximal", [0.0254, -0.0181, 0.0442], [-0.518, -0.5807, -0.5245, 0.3454]],
  ["pinky-finger-phalanx-intermediate", [0.021, -0.0516, 0.0515], [-0.516, -0.6264, -0.4996, 0.3029]],
  ["pinky-finger-phalanx-distal", [0.0182, -0.0706, 0.0581], [-0.4844, -0.6212, -0.5096, 0.3461]],
  ["pinky-finger-tip", [0.0174, -0.0821, 0.0611], [-0.4981, -0.6316, -0.4963, 0.3266]],
];

function createWebXRRightSceneStub(): THREE.Group {
  const group = new THREE.Group();
  for (const [name, t, r] of WEBXR_RIGHT_REST_NODES) {
    const bone = new THREE.Object3D();
    bone.name = name;
    bone.position.set(t[0], t[1], t[2]);
    bone.quaternion.set(r[0], r[1], r[2], r[3]);
    group.add(bone);
  }
  return group;
}

describe("WebXR 25-joint skeletal FK solver", () => {
  it("converges all 4 sequential finger pinches to clean 15-22mm non-clipping gap and clears fist", () => {
    const root = createWebXRRightSceneStub();
    const rig = buildWebXRSkeletonRig(root);
    const tipNames = [
      "",
      "index-finger-tip",
      "middle-finger-tip",
      "ring-finger-tip",
      "pinky-finger-tip",
    ];

    // 1. All 4 fingers (Index, Middle, Ring, Pinky) align strictly in the same
    //    palmar-depth & lateral plane (<= 3mm) with a clean vertical tip gap (14-22mm)
    for (const target of PINCH_TARGET_POSES) {
      const pose: Angles15 = [
        target.thumb,
        [8, 10, 6],
        [8, 10, 6],
        [10, 12, 6],
        [12, 14, 8],
      ];
      pose[target.fingerIndex] = target.finger;

      applyAngles15ToWebXRSkeleton(rig, pose, "right");
      const thumbTip = rig.bones.get("thumb-tip")!.position;
      const fingerTip = rig.bones.get(tipNames[target.fingerIndex])!.position;
      const depthErr = Math.abs(thumbTip.x - fingerTip.x);
      const lateralErr = Math.abs(thumbTip.z - fingerTip.z);
      const verticalGap = thumbTip.y - fingerTip.y; // right.glb: -Y is up

      expect(depthErr).toBeLessThanOrEqual(0.003);
      expect(lateralErr).toBeLessThanOrEqual(0.003);
      expect(verticalGap).toBeGreaterThanOrEqual(0.014);
      expect(verticalGap).toBeLessThanOrEqual(0.022);
    }

    // 2. Fist palmar clearance: in right.glb, more negative X = further in front of palm
    const fistPeak: Angles15 = [
      [48, 34, 42],
      [84, 96, 62],
      [86, 98, 64],
      [82, 94, 60],
      [78, 90, 56],
    ];
    applyAngles15ToWebXRSkeleton(rig, fistPeak, "right");
    const fingerFrontX = Math.min(
      rig.bones.get("index-finger-phalanx-distal")!.position.x,
      rig.bones.get("middle-finger-phalanx-distal")!.position.x
    );
    const thumbBackX = Math.max(
      rig.bones.get("thumb-phalanx-distal")!.position.x,
      rig.bones.get("thumb-tip")!.position.x
    );
    expect(fingerFrontX - thumbBackX).toBeGreaterThan(0.012);
  });

  it("retargets 21 MediaPipe worldLandmarks cleanly without double palmQuat rotation", () => {
    const root = createWebXRRightSceneStub();
    const rig = buildWebXRSkeletonRig(root);
    const displayQuat = new THREE.Quaternion().setFromEuler(
      getWebXRDisplayEuler("right")
    );

    // Helper: build a synthetic MediaPipe right hand (camera coords: +X right, +Y down, +Z away)
    // and optionally rotate the ENTIRE hand in stage space by `stageRot`!
    function makeMediaPipeRightHand(
      stageRot: THREE.Quaternion,
      curlRad = 0,
      splayRad = 0,
      pipLateralNoise = 0
    ): [number, number, number][] {
      const stagePts: THREE.Vector3[] = new Array(21);
      stagePts[0] = new THREE.Vector3(0, -0.08, 0); // wrist
      // Thumb (right hand palm facing viewer: thumb on +X)
      stagePts[1] = new THREE.Vector3(0.025, -0.045, 0.01);
      stagePts[2] = new THREE.Vector3(0.045, -0.015, 0.025);
      stagePts[3] = new THREE.Vector3(0.068, 0.01, 0.035);
      stagePts[4] = new THREE.Vector3(0.085, 0.03, 0.04);

      // 4 fingers: index (+X), middle (0), ring (-X), pinky (-2X)
      const mcpXs = [0.028, 0.0, -0.024, -0.046];
      const mcpBases = [5, 9, 13, 17];
      const lens = [0.045, 0.026, 0.02];

      for (let f = 0; f < 4; f += 1) {
        const base = mcpBases[f];
        const mcp = new THREE.Vector3(mcpXs[f], 0.0, 0.0);
        stagePts[base] = mcp;

        // Finger direction in stage space: straight = (0, 1, 0), flexion curls toward +Z (palm)
        // Splay rotates the entire finger's flexion plane around stage Z (palm normal)
        const fingerSplay = f === 0 ? splayRad : 0;
        const qSplay = new THREE.Quaternion().setFromAxisAngle(
          new THREE.Vector3(0, 0, -1),
          fingerSplay
        );
        const dir1 = new THREE.Vector3(
          0,
          Math.cos(curlRad),
          Math.sin(curlRad)
        ).applyQuaternion(qSplay);
        const pip = mcp.clone().addScaledVector(dir1, lens[0]);
        stagePts[base + 1] = pip;

        const dir2 = new THREE.Vector3(
          pipLateralNoise,
          Math.cos(curlRad * 2),
          Math.sin(curlRad * 2)
        )
          .normalize()
          .applyQuaternion(qSplay);
        const dip = pip.clone().addScaledVector(dir2, lens[1]);
        stagePts[base + 2] = dip;

        const dir3 = new THREE.Vector3(
          0,
          Math.cos(curlRad * 2.6),
          Math.sin(curlRad * 2.6)
        ).applyQuaternion(qSplay);
        stagePts[base + 3] = dip.clone().addScaledVector(dir3, lens[2]);
      }

      // Rotate all 21 points in stage space, then convert back to MediaPipe camera space (x, -y, -z)
      return stagePts.map((p) => {
        const r = p.clone().applyQuaternion(stageRot);
        return [r.x, -r.y, -r.z] as [number, number, number];
      });
    }

    // Test 1: Arbitrary 3D hand rotations (identity, 90° roll, 60° yaw, 180° back-of-hand flip)
    const testRotations = [
      new THREE.Quaternion(),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 3),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI),
    ];

    for (const stageRot of testRotations) {
      const lm = makeMediaPipeRightHand(stageRot, 0.65, 0.2);
      const palmQuat = computePalmQuatFromLandmarks(lm, "right")!;
      expect(palmQuat).not.toBeNull();

      // Verify palmQuat matches stageRot accurately (no double rotation!)
      const qPalm = new THREE.Quaternion(...palmQuat);
      expect(qPalm.angleTo(stageRot)).toBeLessThan(0.02);

      applyLandmarksToWebXRSkeleton(rig, lm, palmQuat, displayQuat);

      // Wrist inside Armature must remain at rest pose (rootRef already holds palmQuat)
      expect(rig.bones.get("wrist")!.quaternion.angleTo(rig.wristRestQuat)).toBeLessThan(1e-5);

      // Check rendered world-space index proximal & intermediate bone directions
      const worldTransform = qPalm.clone().multiply(displayQuat);
      const idxMcp = rig.bones.get("index-finger-phalanx-proximal")!.position;
      const idxPip = rig.bones.get("index-finger-phalanx-intermediate")!.position;
      const idxDip = rig.bones.get("index-finger-phalanx-distal")!.position;

      const renderedProxDir = idxPip.clone().sub(idxMcp).applyQuaternion(worldTransform).normalize();
      const targetProxDir = new THREE.Vector3(
        lm[6][0] - lm[5][0],
        -(lm[6][1] - lm[5][1]),
        -(lm[6][2] - lm[5][2])
      ).normalize();
      expect(renderedProxDir.angleTo(targetProxDir)).toBeLessThan(0.08);

      const renderedInterDir = idxDip.clone().sub(idxPip).applyQuaternion(worldTransform).normalize();
      const targetInterDir = new THREE.Vector3(
        lm[7][0] - lm[6][0],
        -(lm[7][1] - lm[6][1]),
        -(lm[7][2] - lm[6][2])
      ).normalize();
      expect(renderedInterDir.angleTo(targetInterDir)).toBeLessThan(0.08);

      // Every single bone length must stay 100% rigid (zero crushed/telescoped skin!)
      for (const link of rig.links) {
        const p = rig.bones.get(link.parentName)!.position;
        const c = rig.bones.get(link.childName)!.position;
        expect(p.distanceTo(c)).toBeCloseTo(link.localOffset.length(), 4);
      }
    }

    // Test 2: PIP hinge strictly rejects sideways monocular Z-noise (zero weird twist!)
    const noisyLm = makeMediaPipeRightHand(new THREE.Quaternion(), 0.4, 0, 0.45);
    const qNoisy = computePalmQuatFromLandmarks(noisyLm, "right")!;
    applyLandmarksToWebXRSkeleton(rig, noisyLm, qNoisy, displayQuat, "right");
    const pipPos = rig.bones.get("middle-finger-phalanx-intermediate")!.position;
    const dipPos = rig.bones.get("middle-finger-phalanx-distal")!.position;
    const worldDir = dipPos
      .clone()
      .sub(pipPos)
      .applyQuaternion(new THREE.Quaternion(...qNoisy).multiply(displayQuat))
      .normalize();
    expect(Math.abs(worldDir.x)).toBeLessThan(0.12);

    // Test 3: Coplanar pinch-contact closure IK aligns thumb & index into the SAME palmar-depth plane
    const pinchLm = makeMediaPipeRightHand(new THREE.Quaternion(), 0.78, 0);
    pinchLm[4] = [pinchLm[8][0] + 0.012, pinchLm[8][1] + 0.022, pinchLm[8][2] + 0.008];
    pinchLm[3] = [pinchLm[4][0] + 0.015, pinchLm[4][1] + 0.015, pinchLm[4][2] + 0.006];
    const qPinch = computePalmQuatFromLandmarks(pinchLm, "right")!;
    applyLandmarksToWebXRSkeleton(rig, pinchLm, qPinch, displayQuat, "right");
    const thumbTipPos = rig.bones.get("thumb-tip")!.position;
    const indexTipPos = rig.bones.get("index-finger-tip")!.position;
    expect(thumbTipPos.distanceTo(indexTipPos)).toBeLessThan(0.018);
    expect(Math.abs(thumbTipPos.x - indexTipPos.x)).toBeLessThan(0.006);

    // Test 4: Fist thumb-on-top vs thumb-tucked-inside preserves clear 3D depth separation
    const fistLm = makeMediaPipeRightHand(new THREE.Quaternion(), 1.15, 0);
    const fistOver = fistLm.map((p) => [...p] as [number, number, number]);
    fistOver[2] = [0.02, -0.02, -0.04];
    fistOver[3] = [0.005, 0.005, -0.065];
    fistOver[4] = [-0.01, 0.01, -0.08]; // stage +Z (in front of curled fingers)
    const qOver = computePalmQuatFromLandmarks(fistOver, "right")!;
    applyLandmarksToWebXRSkeleton(rig, fistOver, qOver, displayQuat, "right");
    const worldOver = new THREE.Quaternion(...qOver).multiply(displayQuat);
    const thumbOverZ = rig.bones.get("thumb-tip")!.position.clone().applyQuaternion(worldOver).z;

    const fistUnder = fistLm.map((p) => [...p] as [number, number, number]);
    fistUnder[2] = [0.015, -0.03, -0.01];
    fistUnder[3] = [0.0, -0.01, -0.015];
    fistUnder[4] = [-0.015, 0.0, -0.01]; // stage +Z small (tucked deep inside palm)
    const qUnder = computePalmQuatFromLandmarks(fistUnder, "right")!;
    applyLandmarksToWebXRSkeleton(rig, fistUnder, qUnder, displayQuat, "right");
    const worldUnder = new THREE.Quaternion(...qUnder).multiply(displayQuat);
    const thumbUnderZ = rig.bones.get("thumb-tip")!.position.clone().applyQuaternion(worldUnder).z;
    expect(thumbOverZ).toBeGreaterThan(thumbUnderZ + 0.015);
  });
});

describe("handKinematics interpolation and mock pattern generators", () => {
  it("interpolates angles15 smoothly and respects alpha clamping", () => {
    const a = createNeutralAngles15();
    const b: Angles15 = [
      [40, 60, 80],
      [50, 100, 60],
      [50, 100, 60],
      [50, 100, 60],
      [50, 100, 60],
    ];

    const half = lerpAngles15(a, b, 0.5);
    expect(half[0]).toEqual([20, 30, 40]);
    expect(half[1]).toEqual([25, 50, 30]);
    expect(lerpAngles15(a, b, 0)).toEqual(a);
    expect(lerpAngles15(a, b, 1.5)).toEqual(b);
  });

  it("performs shortest-path normalized quaternion SLERP", () => {
    const q0: [number, number, number, number] = [0, 0, 0, 1];
    // Antipodal representation of the same orientation
    const qSame: [number, number, number, number] = [0, 0, 0, -1];
    const midSame = slerpQuatArray(q0, qSame, 0.5);
    expect(Math.abs(midSame[3])).toBeCloseTo(1, 5);

    // 90-deg rotation around Z
    const q90 = normalizeQuat([0, 0, Math.SQRT1_2, Math.SQRT1_2]);
    const q45 = slerpQuatArray(q0, q90, 0.5);
    expect(q45[2]).toBeCloseTo(Math.sin(Math.PI / 8), 5);
    expect(q45[3]).toBeCloseTo(Math.cos(Math.PI / 8), 5);
  });

  it("computes bounded damping alpha for varying frame deltas", () => {
    expect(computeDampingAlpha(16, 0)).toBe(0);
    const a60 = computeDampingAlpha(16, 1 / 60);
    expect(a60).toBeGreaterThan(0.15);
    expect(a60).toBeLessThan(0.5);
  });

  it("generates anatomically bounded mock patterns at all timestamps", () => {
    for (const pattern of ["open", "fist", "wave", "pinch"] as const) {
      for (const t of [0, 0.5, 1.25, 3.7]) {
        const angles = generateMockPatternAngles(pattern, t);
        expect(angles).toHaveLength(5);
        angles.forEach((finger, fIdx) => {
          expect(finger).toHaveLength(3);
          finger.forEach((deg, jIdx) => {
            const lim = FINGER_ANGLE_LIMITS[fIdx][jIdx];
            expect(deg).toBeGreaterThanOrEqual(lim.min);
            expect(deg).toBeLessThanOrEqual(lim.max);
          });
        });
      }
    }
  });
});
