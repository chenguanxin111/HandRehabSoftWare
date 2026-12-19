/**
 * HandRehab 2.0C 3D tendon-driven glove model renderer (G81 / C82).
 *
 * Loads extracted `public/glove-20c.json` (11 keyframes + decimated CAD finger rings,
 * wrist plate, 50mm cuff, palmar/dorsal tendons, PTFE short tubes, and fabric stitch guides).
 * - Smoothly interpolates per-finger kinematics (`1..4` or `"all4"`), thumb excluded.
 * - Driven by shared `actionStartMs` so upper Guide Hand & lower Glove stay phase-locked.
 * - Supports interactive drag rotation and `palm` / `back` / `iso` view presets.
 * - Zero connection to BLE, FrameSourceContext, storage, or cloud sync.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";

import { FingerTargetVisual } from "../../features/experience/FingerTargetVisual";
import type { Hand } from "../../types/experience";
import {
  computeGloveSequenceState,
  computeSingleFingerProgress,
  type GlovePreviewAction,
  type GlovePreviewTarget,
} from "./singleFingerMotion";

export type GloveViewPreset = "palm" | "back" | "iso";

export interface GloveModel20CCanvasProps {
  hand: Hand;
  target: GlovePreviewTarget;
  action: GlovePreviewAction;
  actionStartMs: number;
  viewPreset: GloveViewPreset;
  /** Optional external clock (seconds) for sequential 4-finger × 2 preview lockstep. */
  sequenceElapsedRef?: React.MutableRefObject<number>;
  prefer2dFallback?: boolean;
}

interface RawMeshAsset {
  xyz: string;
  ix: string;
  vCount: number;
  tCount: number;
}

interface RawFrameAsset {
  angle: [number, number, number];
  skin: string;
  transform: number[][];
  paths: number[][][];
  lines: number[][][];
}

interface RawGloveAsset {
  version: string;
  cuff: number[];
  skinIx: string;
  skinFingerMap: number[];
  models: RawMeshAsset[];
  wrist: RawMeshAsset;
  frames: RawFrameAsset[];
}

interface DecodedXform {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  scale: THREE.Vector3;
}

interface DecodedFrame {
  skin: Float32Array;
  xforms: DecodedXform[];
  paths: THREE.Vector3[][];
  lines: THREE.Vector3[][];
}

interface DecodedGloveAsset {
  cuffMatrix: THREE.Matrix4;
  skinIx: Uint16Array;
  skinFingerMap: Int8Array;
  models: Array<{ pos: Float32Array; ix: Uint16Array }>;
  wrist: { pos: Float32Array; ix: Uint16Array };
  frames: DecodedFrame[];
}

function decodeBase64Bytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeMesh(asset: RawMeshAsset): { pos: Float32Array; ix: Uint16Array } {
  const xyzBytes = decodeBase64Bytes(asset.xyz);
  const rawPos = new Int16Array(xyzBytes.buffer, xyzBytes.byteOffset, xyzBytes.byteLength / 2);
  const pos = new Float32Array(rawPos.length);
  for (let i = 0; i < rawPos.length; i += 1) pos[i] = rawPos[i] * 0.01;

  const ixBytes = decodeBase64Bytes(asset.ix);
  const ix = new Uint16Array(ixBytes.buffer, ixBytes.byteOffset, ixBytes.byteLength / 2).slice();
  return { pos, ix };
}

function decodeGloveAsset(raw: RawGloveAsset): DecodedGloveAsset {
  const skinIxBytes = decodeBase64Bytes(raw.skinIx);
  const skinIx = new Uint16Array(
    skinIxBytes.buffer,
    skinIxBytes.byteOffset,
    skinIxBytes.byteLength / 2
  ).slice();

  const skinFingerMap = Int8Array.from(raw.skinFingerMap);
  const models = raw.models.map(decodeMesh);
  const wrist = decodeMesh(raw.wrist);
  const cuffMatrix = new THREE.Matrix4().fromArray(raw.cuff);

  const tmpMat = new THREE.Matrix4();
  const frames: DecodedFrame[] = raw.frames.map((fr) => {
    const sBytes = decodeBase64Bytes(fr.skin);
    const rawSkin = new Int16Array(sBytes.buffer, sBytes.byteOffset, sBytes.byteLength / 2);
    const skin = new Float32Array(rawSkin.length);
    for (let i = 0; i < rawSkin.length; i += 1) skin[i] = rawSkin[i] * 0.01;

    const xforms: DecodedXform[] = fr.transform.map((m) => {
      tmpMat.fromArray(m);
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      tmpMat.decompose(pos, quat, scale);
      return { pos, quat, scale };
    });

    const paths = fr.paths.map((arr) => arr.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
    const lines = fr.lines.map((arr) => arr.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
    return { skin, xforms, paths, lines };
  });

  return { cuffMatrix, skinIx, skinFingerMap, models, wrist, frames };
}

let cachedAssetPromise: Promise<DecodedGloveAsset> | null = null;

function loadGlove20CAsset(): Promise<DecodedGloveAsset> {
  if (!cachedAssetPromise) {
    const url =
      typeof document !== "undefined"
        ? new URL("glove-20c.json", document.baseURI).toString()
        : "./glove-20c.json";
    cachedAssetPromise = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<RawGloveAsset>;
      })
      .then(decodeGloveAsset)
      .catch((err) => {
        cachedAssetPromise = null;
        throw err;
      });
  }
  return cachedAssetPromise;
}

function canUseWebGL(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function buildBufferGeometry(pos: Float32Array, ix: Uint16Array): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(ix, 1));
  geo.computeVertexNormals();
  return geo;
}

function buildCuffGeometry(): THREE.BufferGeometry {
  const half: Array<[number, number]> = [
    [0, 60.3],
    [10, 59.4],
    [21.8, 55.5],
    [24, 55.9],
    [26, 59.1],
    [28.8, 59.2],
    [34, 55.4],
    [36, 48],
    [34, 29],
    [27, 19],
    [16, 14],
    [0, 12],
  ];
  const poly = half.concat(half.slice(1, -1).reverse().map(([a, b]) => [-a, b]));
  const shape = new THREE.Shape();
  poly.forEach(([x, y], idx) => {
    if (idx === 0) shape.moveTo(y, -x);
    else shape.lineTo(y, -x);
  });
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 49,
    bevelThickness: 0.5,
    bevelSize: 0.35,
    bevelSegments: 2,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 41.5, 10);
  geo.computeVertexNormals();
  return geo;
}

const VIEW_ANGLES: Record<GloveViewPreset, { yaw: number; pitch: number }> = {
  // yaw=0 -> (-1, 0, 0) 掌心朝向镜头
  palm: { yaw: 0, pitch: 0.04 },
  back: { yaw: Math.PI, pitch: 0.04 },
  iso: { yaw: -0.74, pitch: -0.18 },
};

const ORBIT_TARGET = new THREE.Vector3(24, -22, 4);
const ORBIT_RADIUS = 385;
const UP_VEC = new THREE.Vector3(0, 1, 0);

function GloveCameraRig({
  viewPreset,
  hand,
  orbitRef,
}: {
  viewPreset: GloveViewPreset;
  hand: Hand;
  orbitRef: React.MutableRefObject<{ yaw: number; pitch: number }>;
}) {
  const { camera, size } = useThree();

  useEffect(() => {
    const preset = VIEW_ANGLES[viewPreset];
    orbitRef.current = { yaw: preset.yaw, pitch: preset.pitch };
  }, [viewPreset, orbitRef]);

  useFrame(() => {
    const aspect = size.width / Math.max(1, size.height);
    // 缩小约 28% 并居中，避免与顶部标签或边缘组件碰撞
    const halfH = Math.max(176, 134 / aspect);
    const ortho = camera as THREE.OrthographicCamera;
    if (ortho.isOrthographicCamera) {
      ortho.left = -halfH * aspect;
      ortho.right = halfH * aspect;
      ortho.top = halfH;
      ortho.bottom = -halfH;
      ortho.updateProjectionMatrix();
    }
    const { yaw, pitch } = orbitRef.current;
    const mirrorZ = hand === "left" ? -1 : 1;
    const cx = -Math.cos(pitch) * Math.cos(yaw);
    const cy = Math.sin(pitch);
    const cz = -Math.cos(pitch) * Math.sin(yaw) * mirrorZ;
    const targetZ = ORBIT_TARGET.z * mirrorZ;
    camera.position.set(
      ORBIT_TARGET.x + cx * ORBIT_RADIUS,
      ORBIT_TARGET.y + cy * ORBIT_RADIUS,
      targetZ + cz * ORBIT_RADIUS
    );
    camera.up.set(0, -1, 0);
    camera.lookAt(ORBIT_TARGET.x, ORBIT_TARGET.y, targetZ);
  });

  return null;
}

interface SegmentPool {
  meshes: THREE.Mesh[];
  count: number;
}

function GloveModel20CScene({
  asset,
  hand,
  target,
  action,
  actionStartMs,
  viewPreset,
  sequenceElapsedRef,
  orbitRef,
}: {
  asset: DecodedGloveAsset;
  hand: Hand;
  target: GlovePreviewTarget;
  action: GlovePreviewAction;
  actionStartMs: number;
  viewPreset: GloveViewPreset;
  sequenceElapsedRef?: React.MutableRefObject<number>;
  orbitRef: React.MutableRefObject<{ yaw: number; pitch: number }>;
}) {
  const rootRef = useRef<THREE.Group | null>(null);
  const segGroupRef = useRef<THREE.Group | null>(null);
  const ringRefs = useRef<Array<THREE.Mesh | null>>([]);

  // Reuse geometries & materials across frames
  const resources = useMemo(() => {
    const skinPositions = asset.frames[0].skin.slice();
    const skinGeo = buildBufferGeometry(skinPositions, asset.skinIx);
    const skinMat = new THREE.MeshStandardMaterial({
      color: 0xc2b39f,
      roughness: 0.68,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });

    const ringGeos = asset.models.map((m) => buildBufferGeometry(m.pos, m.ix));
    const ringMatBase = new THREE.MeshStandardMaterial({
      color: 0x3879ab,
      roughness: 0.56,
      metalness: 0.14,
      side: THREE.DoubleSide,
    });
    const ringMatTip = new THREE.MeshStandardMaterial({
      color: 0x577fc0,
      roughness: 0.52,
      metalness: 0.16,
      side: THREE.DoubleSide,
    });
    const ringMatActive = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: 0x0e7490,
      emissiveIntensity: 0.35,
      roughness: 0.4,
      metalness: 0.2,
      side: THREE.DoubleSide,
    });
    const ringMatDim = new THREE.MeshStandardMaterial({
      color: 0x33536d,
      roughness: 0.65,
      metalness: 0.1,
      transparent: true,
      opacity: 0.58,
      side: THREE.DoubleSide,
    });

    const wristGeo = buildBufferGeometry(asset.wrist.pos, asset.wrist.ix);
    const wristMat = new THREE.MeshStandardMaterial({
      color: 0x438eb5,
      roughness: 0.58,
      metalness: 0.18,
      side: THREE.DoubleSide,
    });

    const cuffGeo = buildCuffGeometry();
    const cuffMat = new THREE.MeshStandardMaterial({
      color: 0x35485a,
      roughness: 0.72,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });

    const cylGeo = new THREE.CylinderGeometry(1, 1, 1, 10);
    const sphGeo = new THREE.SphereGeometry(1, 10, 8);

    // 0=palmar rope, 1=dorsal rope, 2=PTFE tube, 3=stitch guide, 4=anchor ring, 5=dim rope
    const lineMats = [
      new THREE.MeshBasicMaterial({ color: 0xffb83c }),
      new THREE.MeshBasicMaterial({ color: 0x35e4ed }),
      new THREE.MeshBasicMaterial({
        color: 0xe1f2fc,
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      new THREE.MeshBasicMaterial({ color: 0xa4d965 }),
      new THREE.MeshBasicMaterial({ color: 0xfcee6d }),
      new THREE.MeshBasicMaterial({
        color: 0x64748b,
        transparent: true,
        opacity: 0.28,
      }),
    ];

    return {
      skinGeo,
      skinMat,
      ringGeos,
      ringMatBase,
      ringMatTip,
      ringMatActive,
      ringMatDim,
      wristGeo,
      wristMat,
      cuffGeo,
      cuffMat,
      cylGeo,
      sphGeo,
      lineMats,
    };
  }, [asset]);

  useEffect(() => {
    return () => {
      resources.skinGeo.dispose();
      resources.skinMat.dispose();
      resources.ringGeos.forEach((g) => g.dispose());
      resources.ringMatBase.dispose();
      resources.ringMatTip.dispose();
      resources.ringMatActive.dispose();
      resources.ringMatDim.dispose();
      resources.wristGeo.dispose();
      resources.wristMat.dispose();
      resources.cuffGeo.dispose();
      resources.cuffMat.dispose();
      resources.cylGeo.dispose();
      resources.sphGeo.dispose();
      resources.lineMats.forEach((m) => m.dispose());
    };
  }, [resources]);

  // Pre-allocated math temporaries & segment pool (zero GC in useFrame)
  const poolRef = useRef<SegmentPool>({ meshes: [], count: 0 });
  const tmpRef = useRef({
    a: new THREE.Vector3(),
    b: new THREE.Vector3(),
    d: new THREE.Vector3(),
    mid: new THREE.Vector3(),
    pLerp: new THREE.Vector3(),
    qLerp: new THREE.Quaternion(),
    sLerp: new THREE.Vector3(),
  });
  const normFrameCounterRef = useRef(0);

  const allocSeg = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    pos: THREE.Vector3,
    scale: number,
    order: number
  ): THREE.Mesh | null => {
    const group = segGroupRef.current;
    if (!group) return null;
    const pool = poolRef.current;
    let mesh = pool.meshes[pool.count++];
    if (!mesh) {
      mesh = new THREE.Mesh(geo, mat);
      pool.meshes.push(mesh);
      group.add(mesh);
    } else {
      if (mesh.geometry !== geo) mesh.geometry = geo;
      if (mesh.material !== mat) mesh.material = mat;
    }
    mesh.visible = true;
    mesh.position.copy(pos);
    mesh.scale.setScalar(scale);
    mesh.quaternion.identity();
    mesh.renderOrder = order;
    return mesh;
  };

  const addTube = (
    p1: THREE.Vector3,
    p2: THREE.Vector3,
    matIdx: number,
    radius: number,
    capEnd = false
  ) => {
    const t = tmpRef.current;
    t.d.subVectors(p2, p1);
    const len = t.d.length();
    if (len < 0.02) return;
    t.mid.copy(p1).lerp(p2, 0.5);
    const mat = resources.lineMats[matIdx];
    const order = matIdx === 2 ? 4 : 3;
    const mesh = allocSeg(resources.cylGeo, mat, t.mid, radius, order);
    if (!mesh) return;
    mesh.scale.y = len;
    mesh.quaternion.setFromUnitVectors(UP_VEC, t.d.normalize());
    if (capEnd) {
      allocSeg(resources.sphGeo, mat, p2, radius, order);
    }
  };

  const addGuideRing = (p1: THREE.Vector3, p2: THREE.Vector3, radius: number, matIdx: number) => {
    const t = tmpRef.current;
    t.d.subVectors(p2, p1);
    if (t.d.lengthSq() < 1e-6) return;
    t.d.normalize().multiplyScalar(0.55);
    t.a.copy(p1).sub(t.d);
    t.b.copy(p1).add(t.d);
    addTube(t.a, t.b, matIdx, radius, false);
  };

  useFrame(() => {
    const frames = asset.frames;
    const maxIdx = frames.length - 1;

    // 1. Per-finger progress (0=食指, 1=中指, 2=无名指, 3=小指)
    const activeMask = [false, false, false, false];
    const fProg = [0, 0, 0, 0];
    let isSingleMode = target !== "all4";

    if (sequenceElapsedRef) {
      const seq = computeGloveSequenceState(sequenceElapsedRef.current);
      isSingleMode = true;
      for (let f = 0; f < 4; f += 1) {
        activeMask[f] = !seq.finished && f === seq.fingerIdx;
        fProg[f] = seq.fingerProgresses[f];
      }
    } else {
      const elapsedSec = Math.max(0, (performance.now() - actionStartMs) / 1000);
      const baseProgress = computeSingleFingerProgress(action, elapsedSec);
      for (let f = 0; f < 4; f += 1) {
        const targetMatch = target === "all4" || target === f + 1;
        activeMask[f] = targetMatch;
        fProg[f] = targetMatch ? baseProgress : 0;
      }
    }

    // 2. Blend skin vertices per finger map
    const posAttr = resources.skinGeo.attributes.position as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const fMap = asset.skinFingerMap;
    const s0 = frames[0].skin;
    const loArr = [0, 0, 0, 0];
    const hiArr = [0, 0, 0, 0];
    const alphaArr = [0, 0, 0, 0];
    for (let f = 0; f < 4; f += 1) {
      const k = fProg[f] * maxIdx;
      loArr[f] = Math.min(maxIdx, Math.floor(k));
      hiArr[f] = Math.min(maxIdx, loArr[f] + 1);
      alphaArr[f] = k - loArr[f];
    }

    for (let v = 0; v < fMap.length; v += 1) {
      const group = fMap[v];
      const o = v * 3;
      if (group < 0) {
        arr[o] = s0[o];
        arr[o + 1] = s0[o + 1];
        arr[o + 2] = s0[o + 2];
      } else {
        const a = alphaArr[group];
        const sLo = frames[loArr[group]].skin;
        const sHi = frames[hiArr[group]].skin;
        arr[o] = sLo[o] + (sHi[o] - sLo[o]) * a;
        arr[o + 1] = sLo[o + 1] + (sHi[o + 1] - sLo[o + 1]) * a;
        arr[o + 2] = sLo[o + 2] + (sHi[o + 2] - sLo[o + 2]) * a;
      }
    }
    posAttr.needsUpdate = true;
    // 每 2 帧重算法线，兼顾质感与移动端流畅度
    if ((normFrameCounterRef.current++ & 1) === 0) {
      resources.skinGeo.computeVertexNormals();
    }

    // 3. Interpolate 12 CAD finger rings/caps
    const t = tmpRef.current;
    for (let r = 0; r < 12; r += 1) {
      const mesh = ringRefs.current[r];
      if (!mesh) continue;
      const f = Math.floor(r / 3);
      const xLo = frames[loArr[f]].xforms[r];
      const xHi = frames[hiArr[f]].xforms[r];
      const a = alphaArr[f];
      t.pLerp.copy(xLo.pos).lerp(xHi.pos, a);
      t.qLerp.copy(xLo.quat).slerp(xHi.quat, a);
      t.sLerp.copy(xLo.scale).lerp(xHi.scale, a);
      mesh.position.copy(t.pLerp);
      mesh.quaternion.copy(t.qLerp);
      mesh.scale.copy(t.sLerp);

      const nextMat = activeMask[f]
        ? isSingleMode
          ? resources.ringMatActive
          : r % 3 === 2
            ? resources.ringMatTip
            : resources.ringMatBase
        : resources.ringMatDim;
      if (mesh.material !== nextMat) mesh.material = nextMat;
    }

    // 4. Update tendons, PTFE short tubes, and fabric stitch guides
    const pool = poolRef.current;
    pool.count = 0;

    for (let ch = 0; ch < 12; ch += 1) {
      const f = Math.floor(ch / 3);
      const isPalmar = ch % 3 !== 2;
      const isActive = activeMask[f];
      const a = alphaArr[f];
      const frLo = frames[loArr[f]];
      const frHi = frames[hiArr[f]];
      const pLo = frLo.paths[ch];
      const pHi = frHi.paths[ch];
      const ropeMatIdx = isSingleMode && !isActive ? 5 : isPalmar ? 0 : 1;
      const ropeRadius = isPalmar ? 0.72 : 0.85;

      // 主拉绳段（仅绘制关键节点连线，移动端性能极佳）
      for (let i = 1; i < pLo.length; i += 1) {
        t.a.copy(pLo[i - 1]).lerp(pHi[i - 1], a);
        t.b.copy(pLo[i]).lerp(pHi[i], a);
        addTube(t.a, t.b, ropeMatIdx, ropeRadius, isActive);
      }

      if (!isSingleMode || isActive) {
        // 指节导向线（取前 7 段，省略指尖绕圈细节降低 drawcall）
        const lLo = frLo.lines[ch];
        const lHi = frHi.lines[ch];
        const lineEnd = Math.min(7, lLo.length, lHi.length);
        for (let i = 1; i < lineEnd; i += 1) {
          t.a.copy(lLo[i - 1]).lerp(lHi[i - 1], a);
          t.b.copy(lLo[i]).lerp(lHi[i], a);
          addTube(t.a, t.b, ropeMatIdx, isPalmar ? 0.56 : 0.7, false);
        }

        // PTFE 短管
        const tubeIndices = isPalmar ? [0] : [2, 4];
        for (const ti of tubeIndices) {
          if (ti + 1 >= pLo.length) continue;
          t.a.copy(pLo[ti]).lerp(pHi[ti], a);
          t.b.copy(pLo[ti + 1]).lerp(pHi[ti + 1], a);
          addTube(t.a, t.b, 2, isPalmar ? 1.45 : 1.7, false);
        }

        // 绿色布袢导向环
        const stitchStart = isPalmar ? 2 : 6;
        for (let si = stitchStart; si < pLo.length - 1; si += 1) {
          t.a.copy(pLo[si]).lerp(pHi[si], a);
          t.b.copy(pLo[si + 1]).lerp(pHi[si + 1], a);
          addGuideRing(t.a, t.b, 1.38, 3);
        }

        // 背侧挂柱圆环指示
        if (!isPalmar && pLo.length >= 2) {
          t.a.copy(pLo[0]).lerp(pHi[0], a);
          t.b.copy(pLo[1]).lerp(pHi[1], a);
          addTube(t.a, t.b, 4, 0.9, true);
        }
      }
    }

    for (let i = pool.count; i < pool.meshes.length; i += 1) {
      pool.meshes[i].visible = false;
    }
  });

  return (
    <>
      <GloveCameraRig viewPreset={viewPreset} hand={hand} orbitRef={orbitRef} />
      <hemisphereLight args={[0xeef6ff, 0x334155, 1.55]} />
      <directionalLight position={[-110, -85, 65]} intensity={1.8} color={0xfff5e6} />
      <directionalLight position={[120, -70, -80]} intensity={1.4} color={0xcbe8ff} />
      <directionalLight position={[0, 120, 80]} intensity={0.65} color={0x38bdf8} />

      <group ref={rootRef} scale={[1, 1, hand === "left" ? -1 : 1]}>
        <mesh geometry={resources.skinGeo} material={resources.skinMat} frustumCulled={false} />
        <mesh
          geometry={resources.wristGeo}
          material={resources.wristMat}
          matrixAutoUpdate={false}
          matrix={asset.cuffMatrix}
        />
        <mesh geometry={resources.cuffGeo} material={resources.cuffMat} />
        {Array.from({ length: 12 }, (_, r) => (
          <mesh
            key={r}
            ref={(el) => {
              ringRefs.current[r] = el;
            }}
            geometry={resources.ringGeos[r % 3]}
            material={r % 3 === 2 ? resources.ringMatTip : resources.ringMatBase}
            frustumCulled={false}
          />
        ))}
        <group ref={segGroupRef} />
      </group>
    </>
  );
}

export function GloveModel20CCanvas({
  hand,
  target,
  action,
  actionStartMs,
  viewPreset,
  sequenceElapsedRef,
  prefer2dFallback = false,
}: GloveModel20CCanvasProps) {
  const webglReady = useMemo(
    () => !prefer2dFallback && canUseWebGL(),
    [prefer2dFallback]
  );
  const [asset, setAsset] = useState<DecodedGloveAsset | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const orbitRef = useRef<{ yaw: number; pitch: number }>({
    yaw: VIEW_ANGLES[viewPreset].yaw,
    pitch: VIEW_ANGLES[viewPreset].pitch,
  });
  const dragRef = useRef<{ active: boolean; x: number; y: number }>({
    active: false,
    x: 0,
    y: 0,
  });

  useEffect(() => {
    if (!webglReady) return undefined;
    let alive = true;
    loadGlove20CAsset()
      .then((loaded) => {
        if (alive) setAsset(loaded);
      })
      .catch(() => {
        if (alive) setLoadFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [webglReady]);

  if (!webglReady || loadFailed) {
    return (
      <div
        className="exp-g81-fallback-stage"
        data-testid="g81-glove-fallback"
        data-action={action}
      >
        <FingerTargetVisual
          hand={hand}
          finger={target === "all4" ? null : target}
          previewOnly
          tone="dark"
        />
        <span className="exp-g81-fallback-phase">
          {loadFailed ? "手套 2.0C 模型加载失败，已切换示意" : "手套 2.0C 示意预览"}
        </span>
      </div>
    );
  }

  return (
    <div
      className="exp-g81-glove-canvas-wrap"
      onPointerDown={(e) => {
        dragRef.current = { active: true, x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!dragRef.current.active) return;
        const dx = e.clientX - dragRef.current.x;
        const dy = e.clientY - dragRef.current.y;
        dragRef.current.x = e.clientX;
        dragRef.current.y = e.clientY;
        const nextYaw = orbitRef.current.yaw - dx * 0.012;
        const nextPitch = Math.max(-1.05, Math.min(1.05, orbitRef.current.pitch + dy * 0.01));
        orbitRef.current = { yaw: nextYaw, pitch: nextPitch };
      }}
      onPointerUp={(e) => {
        dragRef.current.active = false;
        e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onPointerCancel={() => {
        dragRef.current.active = false;
      }}
    >
      {!asset ? (
        <div className="exp-g81-loading">正在加载手套 2.0C 模型…</div>
      ) : (
        <Canvas
          orthographic
          shadows={false}
          dpr={[1, 1.5]}
          gl={{ antialias: true, alpha: true }}
          camera={{ position: [-360, -18, 12], zoom: 1, near: 0.5, far: 1500 }}
          style={{ width: "100%", height: "100%" }}
        >
          <GloveModel20CScene
            asset={asset}
            hand={hand}
            target={target}
            action={action}
            actionStartMs={actionStartMs}
            viewPreset={viewPreset}
            sequenceElapsedRef={sequenceElapsedRef}
            orbitRef={orbitRef}
          />
        </Canvas>
      )}
    </div>
  );
}
