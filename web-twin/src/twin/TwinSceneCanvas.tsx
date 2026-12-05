/**
 * Calibrated studio 3D stage hosting HandRig3D and GhostHandOverlay.
 * Uses pure local Three.js studio lighting (zero external HDRI fetches) for
 * 100% offline compatibility in Android WebViewAssetLoader.
 *
 * Two presets:
 * - Studio (default): opaque dark backdrop with grid, used by the M1 dev lab.
 * - Immersive (`transparent`): clear canvas so the page's deep-space gradient
 *   and cyan aura show through, with a fixed front view for P02 on phones.
 */

import { useLayoutEffect, type MutableRefObject } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { ContactShadows, Grid, OrbitControls } from "@react-three/drei";

import type {
  Angles15,
  FingerStatus,
  Handedness,
  HandStateFrame,
} from "../types/protocol";
import { GhostHandOverlay } from "./GhostHandOverlay";
import { HandRig3D } from "./HandRig3D";

export interface TwinSceneCanvasProps {
  frameRef: MutableRefObject<HandStateFrame>;
  handedness: Handedness;
  fingerStatus: readonly [
    FingerStatus,
    FingerStatus,
    FingerStatus,
    FingerStatus,
    FingerStatus,
  ];
  ghostVisible: boolean;
  ghostTargetAngles: Angles15;
  highlightFinger?: number | null;
  /** 透明背景 + 固定正面视角（P02 沉浸舞台）。 */
  immersive?: boolean;
}

/**
 * 沉浸舞台固定机位。手模根节点在腕部、向上延伸约 2 个单位：
 * 相机距离 5.6 时竖向可见高度约 3.6 单位（手约占舞台高度 60%），
 * 视点抬到 0.85 对准手掌中心，使手落在舞台正中。
 */
const IMMERSIVE_CAMERA_POSITION: readonly [number, number, number] = [0, 0.85, 5.6];
const IMMERSIVE_CAMERA_TARGET: readonly [number, number, number] = [0, 0.85, 0];

/** R3F 默认让相机看向原点；沉浸舞台需要改为看向手掌中心。 */
function StageCameraRig({ target }: { target: readonly [number, number, number] }) {
  const camera = useThree((state) => state.camera);
  useLayoutEffect(() => {
    camera.lookAt(target[0], target[1], target[2]);
    camera.updateProjectionMatrix();
  }, [camera, target]);
  return null;
}

export function TwinSceneCanvas({
  frameRef,
  handedness,
  fingerStatus,
  ghostVisible,
  ghostTargetAngles,
  highlightFinger = null,
  immersive = false,
}: TwinSceneCanvasProps) {
  return (
    <Canvas
      shadows={!immersive}
      dpr={[1, 2]}
      gl={{ antialias: true, alpha: immersive }}
      camera={
        immersive
          ? { position: IMMERSIVE_CAMERA_POSITION, fov: 36 }
          : { position: [0.45, 0.55, 4.65], fov: 36 }
      }
      style={{ width: "100%", height: "100%" }}
    >
      {immersive && <StageCameraRig target={IMMERSIVE_CAMERA_TARGET} />}
      {!immersive && <color attach="background" args={["#0a111f"]} />}
      {!immersive && <fog attach="fog" args={["#0a111f", 8, 17]} />}

      {/* Three-point medical studio lighting */}
      <hemisphereLight args={["#dbeafe", "#0f172a", 0.65]} />
      <directionalLight
        position={[3.8, 5.2, 4.8]}
        intensity={1.5}
        color="#f8fafc"
        castShadow={!immersive}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
      />
      <directionalLight
        position={[-4.2, 2.4, -2.6]}
        intensity={0.7}
        color="#38bdf8"
      />
      <directionalLight
        position={[0.5, -2.0, 3.2]}
        intensity={0.45}
        color="#2dd4bf"
      />

      <HandRig3D
        frameRef={frameRef}
        handedness={handedness}
        fingerStatus={fingerStatus}
        highlightFinger={highlightFinger}
        lockToStage={immersive}
      />

      <GhostHandOverlay
        visible={ghostVisible}
        frameRef={frameRef}
        targetAngles15={ghostTargetAngles}
        handedness={handedness}
        lockToStage={immersive}
      />

      {!immersive && (
        <>
          <ContactShadows
            position={[0, -1.45, 0]}
            opacity={0.42}
            scale={5.5}
            blur={2.4}
            far={3.5}
          />
          <Grid
            position={[0, -1.46, 0]}
            args={[10, 10]}
            cellSize={0.45}
            cellThickness={0.45}
            cellColor="#172338"
            sectionSize={2.25}
            sectionThickness={0.9}
            sectionColor="#243550"
            fadeDistance={9}
            infiniteGrid
          />
          <OrbitControls
            enablePan={false}
            enableDamping
            dampingFactor={0.08}
            minDistance={2.4}
            maxDistance={7.5}
            target={[0, 0.28, 0]}
          />
        </>
      )}
    </Canvas>
  );
}
