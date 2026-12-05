/**
 * Translucent holographic cyan-teal target pose guide hand using the exact same
 * lightweight W3C WebXR `generic-hand` skeleton, scale, and palm/wrist transform
 * as HandRig3D so the guide overlays with millimeter alignment.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";

import type {
  Angles15,
  Handedness,
  HandStateFrame,
  Quat4,
} from "../types/protocol";
import {
  computeDampingAlpha,
  createNeutralAngles15,
  lerpAngles15,
  slerpQuatArray,
} from "./handKinematics";
import { loadWebXRHandTemplate, STAGE_LOCK_POSITION } from "./HandRig3D";
import {
  applyAngles15ToWebXRSkeleton,
  buildWebXRSkeletonRig,
  disposeObject3DResources,
  getWebXRDisplayEuler,
  type WebXRSkeletonRig,
} from "./webxrHandRig";

export interface GhostHandOverlayProps {
  visible: boolean;
  frameRef: MutableRefObject<HandStateFrame>;
  targetAngles15: Angles15;
  handedness: Handedness;
  lockToStage?: boolean;
  opacity?: number;
  dampingLambda?: number;
}

const HAND_SCALE = 11.5;

interface LoadedGhostInstance {
  scene: THREE.Object3D;
  rig: WebXRSkeletonRig;
  side: "left" | "right";
}

export function GhostHandOverlay({
  visible,
  frameRef,
  targetAngles15,
  handedness,
  lockToStage = false,
  opacity = 0.28,
  dampingLambda = 28,
}: GhostHandOverlayProps) {
  const side: "left" | "right" = handedness === "left" ? "left" : "right";
  const rootRef = useRef<THREE.Group | null>(null);
  const [loaded, setLoaded] = useState<LoadedGhostInstance | null>(null);
  const currentAnglesRef = useRef<Angles15>(createNeutralAngles15());
  const smoothQuatRef = useRef<Quat4>([0, 0, 0, 1]);
  const smoothPosRef = useRef<[number, number, number]>([0, 0, 0]);

  useEffect(() => {
    let cancelled = false;
    let clonedScene: THREE.Object3D | null = null;
    let ghostMat: THREE.MeshPhysicalMaterial | null = null;

    loadWebXRHandTemplate(side)
      .then((template) => {
        if (cancelled) return;
        clonedScene = SkeletonUtils.clone(template);
        ghostMat = new THREE.MeshPhysicalMaterial({
          color: "#2dd4bf",
          emissive: "#0d9488",
          emissiveIntensity: 0.48,
          transparent: true,
          opacity,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          roughness: 0.2,
          metalness: 0.05,
        });

        clonedScene.traverse((obj) => {
          const mesh = obj as THREE.SkinnedMesh;
          if (mesh.isMesh) {
            mesh.material = ghostMat!;
            mesh.frustumCulled = false;
          }
        });

        const rig = buildWebXRSkeletonRig(clonedScene);
        setLoaded({ scene: clonedScene, rig, side });
      })
      .catch(() => {
        // Ignore load errors gracefully
      });

    return () => {
      cancelled = true;
      if (clonedScene) {
        disposeObject3DResources(clonedScene);
      }
      if (ghostMat) {
        ghostMat.dispose();
      }
    };
  }, [side, opacity]);

  useFrame((_, delta) => {
    if (!visible || !loaded) return;
    const targetFrame = frameRef.current;
    const poseAlpha = computeDampingAlpha(dampingLambda, delta);
    const angleAlpha = computeDampingAlpha(10, delta);

    smoothQuatRef.current = slerpQuatArray(
      smoothQuatRef.current,
      targetFrame.palmQuat,
      poseAlpha
    );
    if (rootRef.current) {
      const q = smoothQuatRef.current;
      rootRef.current.quaternion.set(q[0], q[1], q[2], q[3]);
      if (lockToStage) {
        const [lx, ly, lz] = STAGE_LOCK_POSITION;
        rootRef.current.position.set(lx, ly, lz);
      } else {
        const [tx, ty, tz] = targetFrame.wristPos;
        const pos = smoothPosRef.current;
        pos[0] += (tx * 1.0 - pos[0]) * poseAlpha;
        pos[1] += (ty * 0.5 - pos[1]) * poseAlpha;
        pos[2] += (tz * 0.3 - pos[2]) * poseAlpha;
        rootRef.current.position.set(pos[0], pos[1] - 0.15, pos[2]);
      }
    }

    currentAnglesRef.current = lerpAngles15(
      currentAnglesRef.current,
      targetAngles15,
      angleAlpha
    );
    applyAngles15ToWebXRSkeleton(
      loaded.rig,
      currentAnglesRef.current,
      loaded.side
    );
  });

  const displayEuler = useMemo(() => getWebXRDisplayEuler(side), [side]);

  if (!visible || !loaded) return null;

  return (
    <group ref={rootRef} name="ghost-hand-overlay">
      <group
        rotation={displayEuler}
        scale={[HAND_SCALE, HAND_SCALE, HAND_SCALE]}
      >
        <primitive object={loaded.scene} />
      </group>
    </group>
  );
}
