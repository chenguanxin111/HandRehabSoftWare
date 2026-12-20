/**
 * 规范示范 3D 指导模型手（P02 上/左半区「指导模型」）：
 * - 复用 HandRig3D 与共享 W3C GLB 缓存（零重复网络/资源下载）；
 * - 在 R3F useFrame 内直接以 60fps 驱动标准康复节拍（五指伸展 / 拇指对指），
 *   零 React 重渲染开销；
 * - 固定正面机位与 TwinSceneCanvas 保持一致，便于与下方/右侧「孪生手」直观对照。
 */

import { useLayoutEffect, useRef, type MutableRefObject } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";

import type { FourFinger } from "../training/fingerMetrics";
import type { TwinMode } from "../training/twinTypes";
import type {
  FingerStatus,
  HandStateFrame,
  TrainingHand,
} from "../types/protocol";
import { HandRig3D } from "./HandRig3D";
import {
  createNeutralAngles15,
  generateFingerPinchAngles,

} from "./handKinematics";

export interface GuideHandCanvasProps {
  handedness: TrainingHand;
  mode: TwinMode;
  pinchTarget: FourFinger;
  holdMs: number;
  flexDeg: number;
  frozen: boolean;
  resting: boolean;
}

const GUIDE_CAMERA_POSITION: readonly [number, number, number] = [0, 0.85, 5.45];
const GUIDE_CAMERA_TARGET: readonly [number, number, number] = [0, 0.85, 0];
const GUIDE_STATUS: readonly [
  FingerStatus,
  FingerStatus,
  FingerStatus,
  FingerStatus,
  FingerStatus,
] = ["green", "green", "green", "green", "green"];

function GuideCameraRig({ target }: { target: readonly [number, number, number] }) {
  const camera = useThree((state) => state.camera);
  useLayoutEffect(() => {
    camera.lookAt(target[0], target[1], target[2]);
    camera.updateProjectionMatrix();
  }, [camera, target]);
  return null;
}

function createInitialGuideFrame(handedness: TrainingHand): HandStateFrame {
  return {
    v: 1,
    type: "hand_frame",
    ts: Date.now(),
    seq: 1,
    sessionId: null,
    source: "mock_glove",
    handedness,
    confidence: 1,
    angles15: createNeutralAngles15(),
    palmQuat: [0, 0, 0, 1],
    wristPos: [0, 0, 0],
    landmarks21: null,
    tension5: null,
    imu: null,
  };
}

interface GuideMotionDriverProps {
  frameRef: MutableRefObject<HandStateFrame>;
  handedness: TrainingHand;
  mode: TwinMode;
  pinchTarget: FourFinger;
  holdMs: number;
  flexDeg: number;
  frozen: boolean;
  resting: boolean;
}

function GuideMotionDriver({
  frameRef,
  handedness,
  mode,
  pinchTarget, holdMs, flexDeg, frozen, resting,
}: GuideMotionDriverProps) {
  const elapsed = useRef(0);
  const seqRef = useRef<number>(1);

  useFrame((_, delta) => {
    if (frozen) return;
    elapsed.current = resting ? 0 : elapsed.current + Math.min(100, delta * 1000);
    const half = holdMs + 1000;
    const t = elapsed.current % (2 * half);
    const fraction = Math.min(1, Math.max(0, (t % half - holdMs) / 1000));
    const phase = t < half ? fraction : 1 - fraction;
    const angles15 = mode === "pinch"
      ? generateFingerPinchAngles(pinchTarget, phase)
      : createNeutralAngles15();
    if (mode === "extension") {
      const angle = flexDeg * (1 - Math.cos(Math.PI * phase)) / 2;
      for (let i = 0; i < 5; i++) {
        const d = i === 0 ? angle * 0.55 : angle;
        angles15[i] = [d, d * 1.1, d * 0.9];
      }
    }
    seqRef.current += 1;
    frameRef.current = {
      ...frameRef.current,
      ts: Date.now(),
      seq: seqRef.current,
      handedness,
      confidence: 1,
      angles15,
    };
  });

  return null;
}

export function GuideHandCanvas({
  handedness,
  mode,
  pinchTarget, holdMs, flexDeg, frozen, resting,
}: GuideHandCanvasProps) {
  const guideFrameRef = useRef<HandStateFrame>(createInitialGuideFrame(handedness));

  return (
    <Canvas
      shadows={false}
      dpr={[1, 1.5]}
      gl={{ antialias: true, alpha: true }}
      camera={{ position: GUIDE_CAMERA_POSITION, fov: 36 }}
      style={{ width: "100%", height: "100%" }}
    >
      <GuideCameraRig target={GUIDE_CAMERA_TARGET} />
      <GuideMotionDriver
        frameRef={guideFrameRef}
        handedness={handedness}
        mode={mode}
        pinchTarget={pinchTarget} holdMs={holdMs} flexDeg={flexDeg} frozen={frozen} resting={resting}
      />

      {/* 柔和青蓝参考光照，与下方孪生手舞台区分主次 */}
      <hemisphereLight args={["#e0f2fe", "#0f172a", 0.72]} />
      <directionalLight position={[3.6, 5.0, 4.6]} intensity={1.45} color="#f8fafc" />
      <directionalLight position={[-4.0, 2.2, -2.5]} intensity={0.75} color="#22d3ee" />
      <directionalLight position={[0.4, -2.0, 3.0]} intensity={0.4} color="#34d399" />

      <HandRig3D
        frameRef={guideFrameRef}
        handedness={handedness}
        fingerStatus={GUIDE_STATUS}
        highlightFinger={mode === "pinch" ? pinchTarget : null}
        lockToStage
        variant="guide"
        showKeypoints
      />
    </Canvas>
  );
}
