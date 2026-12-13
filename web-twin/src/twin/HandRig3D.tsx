/**
 * 15-DOF 3D anatomical bionic hand driven by the lightweight MIT-licensed W3C
 * WebXR `generic-hand` rigged GLB skeleton (~92 KB per hand, bundled locally).
 *
 * Features:
 * - Authentic human palm, thenar eminence, thumb saddle (CMC + 2 visible joints)
 *   and 4 articulated fingers (total 15-DOF flexion + natural thumb opposition)
 * - Accurate pad-to-pad pinch contact between thumb and index/middle/ring tips
 * - Dedicated anatomical `right.glb` and `left.glb` switching
 * - Distinct `variant` ("twin" pearl-silver vs "guide" holographic cyan-azure)
 * - Optional 21-landmark glowing joint keypoints & skeleton connector overlay
 * - 60fps damping & quaternion SLERP smoothing over 30Hz incoming frames
 * - Deterministic GPU resource disposal on unmount / hand switch
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";

import type {
  Angles15,
  FingerStatus,
  Handedness,
  HandStateFrame,
  Quat4,
} from "../types/protocol";
import {
  computeDampingAlpha,
  createNeutralAngles15,
  slerpQuatArray,
} from "./handKinematics";
import {
  applyAngles15ToWebXRSkeleton,
  applyLandmarksToWebXRSkeleton,
  buildWebXRSkeletonRig,
  computePalmQuatFromLandmarks,
  disposeObject3DResources,
  FINGER_STATUS_COLORS,
  getWebXRDisplayEuler,
  STATUS_RING_SPECS,
  type WebXRSkeletonRig,
} from "./webxrHandRig";
import { webLog } from "../adapters/webLog";

/** 丢手后保持上一个姿势的时长；短暂单帧抖动不弹回，抽手后很快回到静置。 */
const HOLD_POSE_MS = 450;

/**
 * 30Hz -> 60fps 帧间插值速率（1/s）：
 * Android 端 One Euro Filter 已完成自适应去抖，网页端不再叠加低截止二次滤波，
 * 仅做轻量帧间补帧（tau ≈ 25–35ms），兼顾 60fps 顺滑与即时跟手。
 */
const LANDMARK_INTERP_LAMBDA = 80;
const DEFAULT_ANGLE_LAMBDA = 48;

/** 训练页里模型手的固定落点：手腕根节点站在舞台圆盘中间（圆盘样式见 .p2-base）。 */
export const STAGE_LOCK_POSITION: readonly [number, number, number] = [0, 0.4, 0];

/** 手部位置通道 [-1, 1] 到舞台世界坐标的缩放（仅实验室页使用）：左右活动范围大，上下、前后较小。 */
const POS_SCALE: readonly [number, number, number] = [1.0, 0.5, 0.3];

interface RigDiagnostics {
  lastLogMs: number;
  frames: number;
  dtSumSec: number;
  dtMaxSec: number;
}

export interface HandRig3DProps {
  frameRef: MutableRefObject<HandStateFrame>;
  handedness: Handedness;
  fingerStatus: readonly [
    FingerStatus,
    FingerStatus,
    FingerStatus,
    FingerStatus,
    FingerStatus,
  ];
  dampingLambda?: number;
  /** 为 true 时模型手固定站在舞台圆盘中间，只随视觉识别调整姿态（训练页）。 */
  lockToStage?: boolean;
  /** 需要高亮的目标手指下标（对指训练），为空时按临床状态着色。 */
  highlightFinger?: number | null;
  /** 区分实时“孪生手”(pearl-silver) 与“指导模型”(holographic cyan-azure)。 */
  variant?: "twin" | "guide";
  /** 是否在手模上叠标 21 个手部关键点与骨骼连线（用于规范示例手）。 */
  showKeypoints?: boolean;
}

const HAND_SCALE = 11.5;
const HIGHLIGHT_COLOR = "#00e5ff";
const RING_BASE_EMISSIVE = 0.9;
const RING_DIM_EMISSIVE = 0.3;

/** MediaPipe 21 个关键点顺序对应的 W3C WebXR 骨骼名称。 */
const KEYPOINT_BONE_NAMES: readonly string[] = [
  "wrist",
  "thumb-metacarpal",
  "thumb-phalanx-proximal",
  "thumb-phalanx-distal",
  "thumb-tip",
  "index-finger-phalanx-proximal",
  "index-finger-phalanx-intermediate",
  "index-finger-phalanx-distal",
  "index-finger-tip",
  "middle-finger-phalanx-proximal",
  "middle-finger-phalanx-intermediate",
  "middle-finger-phalanx-distal",
  "middle-finger-tip",
  "ring-finger-phalanx-proximal",
  "ring-finger-phalanx-intermediate",
  "ring-finger-phalanx-distal",
  "ring-finger-tip",
  "pinky-finger-phalanx-proximal",
  "pinky-finger-phalanx-intermediate",
  "pinky-finger-phalanx-distal",
  "pinky-finger-tip",
];

const FINGERTIP_INDEX_SET = new Set([4, 8, 12, 16, 20]);

const WRIST_KEYPOINT_COLOR = "#f8fafc";
/** 五指关键点分色（拇/食/中/无/小），与半透明全息蓝绿手模形成高对比区分。 */
const FINGER_KEYPOINT_PALETTE: readonly { joint: string; tip: string }[] = [
  { joint: "#ff5c7c", tip: "#ff8fa3" }, // 拇指：珊瑚玫瑰
  { joint: "#fb923c", tip: "#fdba74" }, // 食指：亮橙
  { joint: "#facc15", tip: "#fef08a" }, // 中指：明金黄
  { joint: "#22c55e", tip: "#4ade80" }, // 无名指：翡翠绿
  { joint: "#d946ef", tip: "#f0abfc" }, // 小指：电光紫红
];

function edgeVertexColorHex(kIdx: number, peerIdx: number): string {
  if (kIdx === 0 && peerIdx > 0) {
    const fg = Math.floor((peerIdx - 1) / 4);
    return FINGER_KEYPOINT_PALETTE[fg]?.joint ?? "#e2e8f0";
  }
  if (kIdx === 0) return "#e2e8f0";
  const fg = Math.floor((kIdx - 1) / 4);
  return FINGER_KEYPOINT_PALETTE[fg]?.joint ?? "#e2e8f0";
}

/** 20 条手部骨骼连线（5 指链 + 掌部弓形连接）。 */
const SKELETON_EDGES: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
];

const gltfCache = new Map<string, Promise<THREE.Group>>();
const sharedLoader = new GLTFLoader();

export function loadWebXRHandTemplate(side: "left" | "right"): Promise<THREE.Group> {
  const url = `./models/webxr-hand/${side}.glb`;
  let pending = gltfCache.get(url);
  if (!pending) {
    pending = new Promise<THREE.Group>((resolve, reject) => {
      sharedLoader.load(
        url,
        (gltf) => resolve(gltf.scene),
        undefined,
        (err) => reject(err)
      );
    });
    gltfCache.set(url, pending);
  }
  return pending;
}

interface LoadedHandInstance {
  scene: THREE.Object3D;
  rig: WebXRSkeletonRig;
  side: "left" | "right";
}

export function HandRig3D({
  frameRef,
  handedness,
  fingerStatus,
  dampingLambda = DEFAULT_ANGLE_LAMBDA,
  highlightFinger = null,
  lockToStage = false,
  variant = "twin",
  showKeypoints = false,
}: HandRig3DProps) {
  const isGuide = variant === "guide";
  // 丢手帧的手别为 unknown：保持上一次的左右手，避免短暂丢失时模型闪成另一只手再换回来
  const [side, setSide] = useState<"left" | "right">(
    handedness === "left" ? "left" : "right"
  );
  useEffect(() => {
    if (handedness === "left" || handedness === "right") setSide(handedness);
  }, [handedness]);
  const rootRef = useRef<THREE.Group | null>(null);
  const stageGroupRef = useRef<THREE.Group | null>(null);
  const [loaded, setLoaded] = useState<LoadedHandInstance | null>(null);
  const ringRefs = useRef<(THREE.Mesh | null)[]>(
    STATUS_RING_SPECS.map(() => null)
  );
  const keypointRefs = useRef<(THREE.Mesh | null)[]>(
    KEYPOINT_BONE_NAMES.map(() => null)
  );
  const keypointTmpVec = useMemo(() => new THREE.Vector3(), []);
  const keypointCache = useMemo(
    () => KEYPOINT_BONE_NAMES.map(() => new THREE.Vector3()),
    []
  );

  const smoothAnglesRef = useRef<Angles15>(createNeutralAngles15());
  const smoothQuatRef = useRef<Quat4>([0, 0, 0, 1]);
  const smoothPosRef = useRef<[number, number, number]>([0, 0, 0]);
  const smoothLandmarksRef = useRef<[number, number, number][] | null>(null);
  const lastTrackedRef = useRef<HandStateFrame | null>(null);
  useEffect(() => {
    smoothLandmarksRef.current = null;
  }, [side]);
  const displayEuler = useMemo(() => getWebXRDisplayEuler(side), [side]);
  const displayQuat = useMemo(
    () => new THREE.Quaternion().setFromEuler(displayEuler),
    [displayEuler]
  );
  const diagRef = useRef<RigDiagnostics>({
    lastLogMs: 0,
    frames: 0,
    dtSumSec: 0,
    dtMaxSec: 0,
  });

  /** 轻量渲染统计（每 5 秒一行，不触发昂贵的 updateWorldMatrix 遍历）。 */
  function logRigDiagnostics(delta: number) {
    const diag = diagRef.current;
    diag.frames += 1;
    diag.dtSumSec += delta;
    diag.dtMaxSec = Math.max(diag.dtMaxSec, delta);
    const nowMs = Date.now();
    if (nowMs - diag.lastLogMs < 5000) return;
    const fps = diag.frames / Math.max(1e-3, diag.dtSumSec);
    const frame = frameRef.current;
    const q = smoothQuatRef.current;
    webLog.info(
      `rig.render fps=${fps.toFixed(1)} dtAvg=${((diag.dtSumSec / diag.frames) * 1000).toFixed(0)}ms ` +
        `dtMax=${(diag.dtMaxSec * 1000).toFixed(0)}ms frameAgeMs=${nowMs - frame.ts} side=${side} ` +
        `mode=${frame.landmarks21 ? "landmarks" : "angles15"} rootQ=[${q.map((v) => v.toFixed(2)).join(",")}]`
    );
    diag.lastLogMs = nowMs;
    diag.frames = 0;
    diag.dtSumSec = 0;
    diag.dtMaxSec = 0;
  }

  const ringGeos = useMemo(
    () =>
      STATUS_RING_SPECS.map(
        (spec) => new THREE.TorusGeometry(spec.ringRadius, 0.0014, 10, 28)
      ),
    []
  );
  const ringMats = useMemo(
    () =>
      STATUS_RING_SPECS.map(
        () =>
          new THREE.MeshStandardMaterial({
            color: FINGER_STATUS_COLORS.green.color,
            emissive: FINGER_STATUS_COLORS.green.emissive,
            emissiveIntensity: 0.9,
            roughness: 0.22,
            metalness: 0.35,
          })
      ),
    []
  );

  useEffect(() => {
    return () => {
      ringGeos.forEach((g) => g.dispose());
      ringMats.forEach((m) => m.dispose());
    };
  }, [ringGeos, ringMats]);

  const kpJointGeo = useMemo(() => new THREE.SphereGeometry(0.0044, 12, 12), []);
  const kpTipGeo = useMemo(() => new THREE.SphereGeometry(0.0058, 14, 14), []);
  const kpWristMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: WRIST_KEYPOINT_COLOR,
        depthTest: false,
        transparent: true,
        opacity: 0.96,
      }),
    []
  );
  const kpFingerJointMats = useMemo(
    () =>
      FINGER_KEYPOINT_PALETTE.map(
        (p) =>
          new THREE.MeshBasicMaterial({
            color: p.joint,
            depthTest: false,
            transparent: true,
            opacity: 0.96,
          })
      ),
    []
  );
  const kpFingerTipMats = useMemo(
    () =>
      FINGER_KEYPOINT_PALETTE.map(
        (p) =>
          new THREE.MeshBasicMaterial({
            color: p.tip,
            depthTest: false,
            transparent: true,
            opacity: 0.98,
          })
      ),
    []
  );
  const kpHighlightTipMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: "#00ffaa",
        depthTest: false,
      }),
    []
  );
  const skeletonLineGeo = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(SKELETON_EDGES.length * 2 * 3);
    const colors = new Float32Array(SKELETON_EDGES.length * 2 * 3);
    const tmpColor = new THREE.Color();
    for (let e = 0; e < SKELETON_EDGES.length; e += 1) {
      const [a, b] = SKELETON_EDGES[e];
      const off = e * 6;
      tmpColor.set(edgeVertexColorHex(a, b));
      colors[off] = tmpColor.r;
      colors[off + 1] = tmpColor.g;
      colors[off + 2] = tmpColor.b;
      tmpColor.set(edgeVertexColorHex(b, a));
      colors[off + 3] = tmpColor.r;
      colors[off + 4] = tmpColor.g;
      colors[off + 5] = tmpColor.b;
    }
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    return geo;
  }, []);
  const skeletonLineMat = useMemo(
    () =>
      new THREE.LineBasicMaterial({
        color: "#ffffff",
        vertexColors: true,
        transparent: true,
        opacity: 0.9,
        depthTest: false,
      }),
    []
  );

  useEffect(() => {
    return () => {
      kpJointGeo.dispose();
      kpTipGeo.dispose();
      kpWristMat.dispose();
      kpFingerJointMats.forEach((m) => m.dispose());
      kpFingerTipMats.forEach((m) => m.dispose());
      kpHighlightTipMat.dispose();
      skeletonLineGeo.dispose();
      skeletonLineMat.dispose();
    };
  }, [
    kpJointGeo,
    kpTipGeo,
    kpWristMat,
    kpFingerJointMats,
    kpFingerTipMats,
    kpHighlightTipMat,
    skeletonLineGeo,
    skeletonLineMat,
  ]);

  useEffect(() => {
    fingerStatus.forEach((st, idx) => {
      const palette = FINGER_STATUS_COLORS[st];
      const isHighlighted = highlightFinger === idx;
      ringMats[idx].color.set(isHighlighted ? HIGHLIGHT_COLOR : palette.color);
      ringMats[idx].emissive.set(isHighlighted ? HIGHLIGHT_COLOR : palette.emissive);
    });
  }, [fingerStatus, ringMats, highlightFinger]);

  useEffect(() => {
    let cancelled = false;
    let clonedScene: THREE.Object3D | null = null;
    let skinMaterial: THREE.MeshPhysicalMaterial | null = null;

    loadWebXRHandTemplate(side)
      .then((template) => {
        if (cancelled) return;
        clonedScene = SkeletonUtils.clone(template);
        skinMaterial = isGuide
          ? new THREE.MeshPhysicalMaterial({
              color: "#38bdf8",
              emissive: "#0369a1",
              emissiveIntensity: 0.28,
              roughness: 0.26,
              metalness: 0.14,
              clearcoat: 0.55,
              transparent: true,
              opacity: 0.72,
            })
          : new THREE.MeshPhysicalMaterial({
              color: "#dbe5f0",
              roughness: 0.36,
              metalness: 0.1,
              clearcoat: 0.32,
              clearcoatRoughness: 0.28,
            });

        clonedScene.traverse((obj) => {
          const mesh = obj as THREE.SkinnedMesh;
          if (mesh.isMesh) {
            mesh.material = skinMaterial!;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            mesh.frustumCulled = false;
          }
        });

        const rig = buildWebXRSkeletonRig(clonedScene);
        setLoaded({ scene: clonedScene, rig, side });
      })
      .catch(() => {
        // Asset load failure handled gracefully
      });

    return () => {
      cancelled = true;
      if (clonedScene) {
        disposeObject3DResources(clonedScene);
      }
      if (skinMaterial) {
        skinMaterial.dispose();
      }
    };
  }, [side, isGuide]);

  useFrame((state, delta) => {
    logRigDiagnostics(delta);

    // 短暂丢手保持上一帧姿态，避免 1–2 帧抖动弹回；超过 HOLD_POSE_MS 回到静置
    const frame = frameRef.current;
    if (frame.confidence > 0) lastTrackedRef.current = frame;
    const lastTracked = lastTrackedRef.current;
    const holding =
      frame.confidence <= 0 &&
      lastTracked !== null &&
      Date.now() - lastTracked.ts < HOLD_POSE_MS;
    const targetFrame = holding && lastTracked ? lastTracked : frame;

    const rawLandmarks = targetFrame.landmarks21;
    const useLandmarkMode =
      rawLandmarks !== null &&
      rawLandmarks !== undefined &&
      rawLandmarks.length >= 21;

    if (useLandmarkMode) {
      // 仅做轻量 30Hz->60fps 帧间补帧（不叠加二次重度滤波），并用同一份关键点计算手掌四元数
      // 保证手掌旋转与指骨朝向 0 毫秒相位差、无二次旋转
      const lmAlpha = computeDampingAlpha(LANDMARK_INTERP_LAMBDA, delta);
      let smoothLm = smoothLandmarksRef.current;
      if (!smoothLm) {
        smoothLm = rawLandmarks.slice(0, 21).map((p) => [p[0], p[1], p[2]]);
        smoothLandmarksRef.current = smoothLm;
      } else {
        for (let i = 0; i < 21; i += 1) {
          const cur = smoothLm[i];
          const tgt = rawLandmarks[i];
          cur[0] += (tgt[0] - cur[0]) * lmAlpha;
          cur[1] += (tgt[1] - cur[1]) * lmAlpha;
          cur[2] += (tgt[2] - cur[2]) * lmAlpha;
        }
      }

      const derivedQuat = computePalmQuatFromLandmarks(smoothLm, side);
      if (derivedQuat) {
        smoothQuatRef.current = derivedQuat;
      } else {
        smoothQuatRef.current = slerpQuatArray(
          smoothQuatRef.current,
          targetFrame.palmQuat,
          lmAlpha
        );
      }
    } else {
      smoothLandmarksRef.current = null;
      const alpha = computeDampingAlpha(dampingLambda, delta);
      const angles = smoothAnglesRef.current;
      const targetAngles = targetFrame.angles15;
      for (let f = 0; f < angles.length; f += 1) {
        const cur = angles[f];
        const tgt = targetAngles[f];
        cur[0] += (tgt[0] - cur[0]) * alpha;
        cur[1] += (tgt[1] - cur[1]) * alpha;
        cur[2] += (tgt[2] - cur[2]) * alpha;
      }
      smoothQuatRef.current = slerpQuatArray(
        smoothQuatRef.current,
        targetFrame.palmQuat,
        alpha
      );
    }

    if (rootRef.current) {
      const q = smoothQuatRef.current;
      rootRef.current.quaternion.set(q[0], q[1], q[2], q[3]);
      if (lockToStage) {
        // 训练页：模型手始终固定站在圆盘中间，只随视觉识别调整姿态
        const [lx, ly, lz] = STAGE_LOCK_POSITION;
        rootRef.current.position.set(lx, ly, lz);
      } else {
        // 实验室：位置随手部位置通道平移（x 左缘 -1 ~ 右缘 +1，y 下缘 -1 ~ 上缘 +1）
        const pos = smoothPosRef.current;
        const posAlpha = computeDampingAlpha(dampingLambda, delta);
        for (let j = 0; j < 3; j += 1) {
          pos[j] += (targetFrame.wristPos[j] * POS_SCALE[j] - pos[j]) * posAlpha;
        }
        rootRef.current.position.set(pos[0], pos[1] - 0.15, pos[2]);
      }
    }

    if (loaded) {
      if (useLandmarkMode && smoothLandmarksRef.current) {
        // 视觉识别带关键点：刚性骨长解剖 FK + 拇指追踪与对指闭合 IK
        applyLandmarksToWebXRSkeleton(
          loaded.rig,
          smoothLandmarksRef.current,
          smoothQuatRef.current,
          displayQuat,
          loaded.side
        );
      } else {
        applyAngles15ToWebXRSkeleton(
          loaded.rig,
          smoothAnglesRef.current,
          loaded.side
        );
      }

      // Sync slim sensor status rings tightly around each finger's joint axis (-Z)
      if (!isGuide) {
        for (let f = 0; f < STATUS_RING_SPECS.length; f += 1) {
          const ring = ringRefs.current[f];
          const bone = loaded.rig.bones.get(STATUS_RING_SPECS[f].jointName);
          if (ring && bone) {
            ring.position.copy(bone.position);
            ring.quaternion.copy(bone.quaternion);
            const isTarget = f === highlightFinger;
            ring.scale.setScalar(isTarget ? 1.3 : 1);
            ringMats[f].emissiveIntensity = isTarget
              ? RING_BASE_EMISSIVE + 0.45 * Math.sin(state.clock.elapsedTime * 6)
              : highlightFinger === null
                ? RING_BASE_EMISSIVE
                : RING_DIM_EMISSIVE;
          }
        }
      }

      // 实时将 21 个骨骼关键点与连接线同步至当前手部姿态（无需 React 重渲染）
      if (showKeypoints && stageGroupRef.current) {
        loaded.scene.updateMatrixWorld(true);
        const stageGroup = stageGroupRef.current;
        for (let i = 0; i < KEYPOINT_BONE_NAMES.length; i += 1) {
          const bone = loaded.rig.bones.get(KEYPOINT_BONE_NAMES[i]);
          const marker = keypointRefs.current[i];
          if (bone) {
            bone.getWorldPosition(keypointTmpVec);
            stageGroup.worldToLocal(keypointTmpVec);
            keypointCache[i].copy(keypointTmpVec);
            if (marker) marker.position.copy(keypointTmpVec);
          }
        }
        const posAttr = skeletonLineGeo.getAttribute(
          "position"
        ) as THREE.BufferAttribute;
        const arr = posAttr.array as Float32Array;
        for (let e = 0; e < SKELETON_EDGES.length; e += 1) {
          const [a, b] = SKELETON_EDGES[e];
          const pa = keypointCache[a];
          const pb = keypointCache[b];
          const off = e * 6;
          arr[off] = pa.x;
          arr[off + 1] = pa.y;
          arr[off + 2] = pa.z;
          arr[off + 3] = pb.x;
          arr[off + 4] = pb.y;
          arr[off + 5] = pb.z;
        }
        posAttr.needsUpdate = true;
      }
    }
  });

  return (
    <group ref={rootRef} name="hand-rig-root">
      {loaded && (
        <group
          ref={stageGroupRef}
          rotation={displayEuler}
          scale={[HAND_SCALE, HAND_SCALE, HAND_SCALE]}
        >
          <primitive object={loaded.scene} />

          {/* Slim per-finger status rings wrapped cleanly around finger shafts (孪生手专属) */}
          {!isGuide &&
            STATUS_RING_SPECS.map((spec, fIdx) => (
              <mesh
                key={spec.jointName}
                ref={(el) => {
                  ringRefs.current[fIdx] = el;
                }}
                geometry={ringGeos[fIdx]}
                material={ringMats[fIdx]}
              />
            ))}

          {/* 21 个手部关键点与骨骼连线（规范示范手专属） */}
          {showKeypoints && (
            <>
              <lineSegments
                geometry={skeletonLineGeo}
                material={skeletonLineMat}
                renderOrder={9}
              />
              {KEYPOINT_BONE_NAMES.map((boneName, kIdx) => {
                const isTip = FINGERTIP_INDEX_SET.has(kIdx);
                const fingerGroup = kIdx === 0 ? -1 : Math.floor((kIdx - 1) / 4);
                const isHighlightedTip =
                  isTip && highlightFinger !== null && fingerGroup === highlightFinger;
                const mat =
                  kIdx === 0
                    ? kpWristMat
                    : isHighlightedTip
                      ? kpHighlightTipMat
                      : isTip
                        ? kpFingerTipMats[fingerGroup]
                        : kpFingerJointMats[fingerGroup];
                return (
                  <mesh
                    key={boneName}
                    ref={(el) => {
                      keypointRefs.current[kIdx] = el;
                    }}
                    geometry={isTip ? kpTipGeo : kpJointGeo}
                    material={mat}
                    renderOrder={10}
                  />
                );
              })}
            </>
          )}
        </group>
      )}
    </group>
  );
}
