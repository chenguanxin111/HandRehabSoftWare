/**
 * Isolated 3D guide hand preview canvas (G81 / C82).
 *
 * - Reuses `HandRig3D` and local W3C WebXR GLB hand templates with 5-color keypoints.
 * - Drives ONLY the selected finger (1..4) or all four ("all4"); thumb always stays at 0°.
 * - Syncs phase with the lower 2.0C glove canvas via shared `actionStartMs`.
 * - Gracefully falls back to 2D `FingerTargetVisual` when WebGL is unavailable (SSR / headless).
 */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type MutableRefObject,
} from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";

import { FingerTargetVisual } from "../../features/experience/FingerTargetVisual";
import type { Hand } from "../../types/experience";
import type { FingerStatus, HandStateFrame } from "../../types/protocol";
import { HandRig3D } from "../HandRig3D";
import { createNeutralAngles15 } from "../handKinematics";
import {
  computeGloveSequenceState,
  computeGloveTargetAngles,
  describeGloveMotionPhase,
  type GlovePreviewAction,
  type GlovePreviewTarget,
} from "./singleFingerMotion";

export interface SingleFingerPreviewCanvasProps {
  hand: Hand;
  target: GlovePreviewTarget;
  action: GlovePreviewAction;
  /** Shared start timestamp (`performance.now()`) to phase-lock Guide Hand & Glove 2.0C. */
  actionStartMs?: number;
  /** Optional external clock (seconds) for sequential 4-finger × 2 preview lockstep. */
  sequenceElapsedRef?: MutableRefObject<number>;
  /** Forces lightweight 2D SVG fallback (useful in automated tests / low-end GPUs). */
  prefer2dFallback?: boolean;
}

const PREVIEW_CAMERA_POSITION: readonly [number, number, number] = [0, 0.85, 5.45];
const PREVIEW_CAMERA_TARGET: readonly [number, number, number] = [0, 0.85, 0];
const NEUTRAL_RING_STATUS: readonly [
  FingerStatus,
  FingerStatus,
  FingerStatus,
  FingerStatus,
  FingerStatus,
] = ["green", "green", "green", "green", "green"];

function canUseWebGL(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    return Boolean(
      canvas.getContext("webgl2") || canvas.getContext("webgl")
    );
  } catch {
    return false;
  }
}

function PreviewCameraRig({ target }: { target: readonly [number, number, number] }) {
  const camera = useThree((state) => state.camera);
  useLayoutEffect(() => {
    camera.lookAt(target[0], target[1], target[2]);
    camera.updateProjectionMatrix();
  }, [camera, target]);
  return null;
}

function createNeutralPreviewFrame(hand: Hand): HandStateFrame {
  return {
    v: 1,
    type: "hand_frame",
    ts: Date.now(),
    seq: 1,
    sessionId: null,
    source: "mock_glove",
    handedness: hand,
    confidence: 1,
    angles15: createNeutralAngles15(),
    palmQuat: [0, 0, 0, 1],
    wristPos: [0, 0, 0],
    landmarks21: null,
    tension5: null,
    imu: null,
  };
}

function SingleFingerMotionDriver({
  frameRef,
  hand,
  target,
  action,
  actionStartMs,
  sequenceElapsedRef,
}: {
  frameRef: MutableRefObject<HandStateFrame>;
  hand: Hand;
  target: GlovePreviewTarget;
  action: GlovePreviewAction;
  actionStartMs?: number;
  sequenceElapsedRef?: MutableRefObject<number>;
}) {
  const localStartRef = useRef<number>(performance.now());
  const seqRef = useRef<number>(1);

  useEffect(() => {
    localStartRef.current = actionStartMs ?? performance.now();
    if (action === "idle" && !sequenceElapsedRef) {
      seqRef.current += 1;
      frameRef.current = {
        ...frameRef.current,
        ts: Date.now(),
        seq: seqRef.current,
        handedness: hand,
        angles15: createNeutralAngles15(),
      };
    }
    return () => {
      frameRef.current = {
        ...frameRef.current,
        ts: Date.now(),
        handedness: hand,
        angles15: createNeutralAngles15(),
      };
    };
  }, [frameRef, hand, target, action, actionStartMs, sequenceElapsedRef]);

  useFrame(() => {
    const angles15 = sequenceElapsedRef
      ? computeGloveSequenceState(sequenceElapsedRef.current).angles15
      : computeGloveTargetAngles(
          target,
          action,
          Math.max(0, (performance.now() - (actionStartMs ?? localStartRef.current)) / 1000)
        );
    seqRef.current += 1;
    frameRef.current = {
      ...frameRef.current,
      ts: Date.now(),
      seq: seqRef.current,
      handedness: hand,
      confidence: 1,
      angles15,
    };
  });

  return null;
}

export function SingleFingerPreviewCanvas({
  hand,
  target,
  action,
  actionStartMs,
  sequenceElapsedRef,
  prefer2dFallback = false,
}: SingleFingerPreviewCanvasProps) {
  const webglReady = useMemo(
    () => !prefer2dFallback && canUseWebGL(),
    [prefer2dFallback]
  );
  const frameRef = useRef<HandStateFrame>(createNeutralPreviewFrame(hand));

  useEffect(() => {
    return () => {
      frameRef.current = createNeutralPreviewFrame(hand);
    };
  }, [hand]);

  if (!webglReady) {
    const phase = describeGloveMotionPhase(action, 0);
    return (
      <div
        className="exp-g81-fallback-stage"
        data-testid="g81-2d-fallback"
        data-action={action}
      >
        <FingerTargetVisual
          hand={hand}
          finger={target === "all4" ? null : target}
          previewOnly
          tone="dark"
        />
        <span className="exp-g81-fallback-phase">{phase.stageLabel}</span>
      </div>
    );
  }

  return (
    <Canvas
      shadows={false}
      dpr={[1, 1.5]}
      gl={{ antialias: true, alpha: true }}
      camera={{ position: PREVIEW_CAMERA_POSITION, fov: 36 }}
      style={{ width: "100%", height: "100%" }}
    >
      <PreviewCameraRig target={PREVIEW_CAMERA_TARGET} />
      <SingleFingerMotionDriver
        frameRef={frameRef}
        hand={hand}
        target={target}
        action={action}
        actionStartMs={actionStartMs}
        sequenceElapsedRef={sequenceElapsedRef}
      />

      <hemisphereLight args={["#e0f2fe", "#0f172a", 0.78]} />
      <directionalLight position={[3.6, 5.0, 4.6]} intensity={1.45} color="#f8fafc" />
      <directionalLight position={[-4.0, 2.2, -2.5]} intensity={0.75} color="#38bdf8" />

      <HandRig3D
        frameRef={frameRef}
        handedness={hand}
        fingerStatus={NEUTRAL_RING_STATUS}
        highlightFinger={target === "all4" ? null : target}
        lockToStage
        variant="guide"
        showKeypoints
      />
    </Canvas>
  );
}
