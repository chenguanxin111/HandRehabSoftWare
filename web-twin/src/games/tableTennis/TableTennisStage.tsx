/**
 * M10 · G101/G102 第一人称 3D 康复乒乓球馆舞台（Three.js + React Three Fiber）。
 *
 * 视觉与交互对标专业康复乒乓球产品：
 * - 明亮温暖的室内体育馆（浅桦木实木拼花地板、经典墨绿护墙板、暖白上墙与柔和顶光、
 *   暖橙弧形观众联排座椅、双层木质球具架与相邻训练球台）；
 * - 完整透视的比赛蓝 3D 乒乓球台（前端黑钢裙边与立体台腿、环境底影、高清白边线与中线、
 *   半透明编织网格球网、实时球影、固定落点发光靶环与弹跳涟漪）；
 * - 第一人称特写红胶皮原木柄 3D 球拍（左手/右手自动镜像），随目标指屈曲平滑后引蓄力、
 *   伸展瞬间挥拍过网击球；
 * - 右侧竖向实时屈伸能量条（标明蓄力阈值线与实时角度），兼顾横竖屏与手机视口；
 * - 所有游戏状态严格由只读快照与 `TableTennisEngine` 驱动，组件绝不自行写入训练次数。
 */

import { Component, useEffect, useMemo, useRef, type MutableRefObject, type ReactNode } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";

import {
  BALL_RADIUS,
  NET_HEIGHT,
  TABLE_LENGTH,
  TABLE_WIDTH,
  type TableTennisEngine,
  type TableTennisRenderState,
} from "./tableTennisEngine";
import type { GameOutcome, Hand } from "../../types/experience";
import type { RehabGameAudio } from "./gameAudio";

// ---------- 程序化轻量纹理（零外部网络/图片依赖，自动释放） ----------

function createWoodFloorTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = "#e6d2ad";
  ctx.fillRect(0, 0, 512, 512);

  const plankH = 32;
  for (let row = 0; row < 16; row += 1) {
    const y = row * plankH;
    const shift = ((row * 7) % 5 - 2) * 5;
    const r = Math.min(255, Math.max(0, 232 + shift));
    const g = Math.min(255, Math.max(0, 211 + shift));
    const b = Math.min(255, Math.max(0, 170 + shift));
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(0, y, 512, plankH - 1.2);

    // 细腻浅桦木纹丝
    ctx.strokeStyle = "rgba(165, 130, 82, 0.11)";
    ctx.lineWidth = 1;
    for (let k = 0; k < 3; k += 1) {
      ctx.beginPath();
      const ly = y + 6 + k * 9;
      ctx.moveTo(0, ly);
      ctx.bezierCurveTo(170, ly + 1.5, 340, ly - 1.5, 512, ly);
      ctx.stroke();
    }

    // 拼缝与错位端缝
    ctx.fillStyle = "rgba(148, 114, 70, 0.2)";
    ctx.fillRect(0, y + plankH - 1.2, 512, 1.2);
    const splitX = ((row * 197 + 84) % 410) + 48;
    ctx.fillRect(splitX, y, 1.4, plankH);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 7);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createNetMeshTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.clearRect(0, 0, 256, 64);
  // 顶部加厚白色包边网带
  ctx.fillStyle = "rgba(255,255,255,0.98)";
  ctx.fillRect(0, 0, 256, 11);

  // 细密柔和网格
  ctx.strokeStyle = "rgba(226, 232, 240, 0.72)";
  ctx.lineWidth = 1.2;
  for (let x = 0; x <= 256; x += 6) {
    ctx.beginPath();
    ctx.moveTo(x, 11);
    ctx.lineTo(x, 64);
    ctx.stroke();
  }
  for (let y = 11; y <= 64; y += 6) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(5, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTableApronLabelTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = "#141c28";
  ctx.fillRect(0, 0, 512, 64);
  ctx.fillStyle = "rgba(241, 245, 249, 0.9)";
  ctx.font = "700 30px 'Inter', 'PingFang SC', 'Microsoft YaHei', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("AI 绕指柔 · REHAB", 256, 34);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createFloorShadowTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const grad = ctx.createRadialGradient(128, 128, 18, 128, 128, 122);
  grad.addColorStop(0, "rgba(28, 25, 23, 0.34)");
  grad.addColorStop(0.65, "rgba(28, 25, 23, 0.16)");
  grad.addColorStop(1, "rgba(28, 25, 23, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(canvas);
  return tex;
}

// ---------- 响应视口宽高比自动微调相机（兼顾宽屏横板与手机竖屏 390×844） ----------

function ResponsiveCameraRig() {
  const { camera, size } = useThree();
  useEffect(() => {
    const aspect = size.width / Math.max(1, size.height);
    const persp = camera as THREE.PerspectiveCamera;
    if (aspect < 0.92) {
      // 手机竖屏：略微拉远相机并稍微抬高俯角，保证球台全宽与右侧球拍完整入镜
      persp.fov = 52;
      persp.position.set(0, 0.92, 3.05);
      persp.lookAt(0, -0.08, -0.18);
    } else {
      // 宽屏/横屏：复刻第一人称专业球馆透视，前端黑裙边与立体台腿清晰可见
      persp.fov = 40;
      persp.position.set(0, 0.72, 2.74);
      persp.lookAt(0, -0.05, -0.22);
    }
    persp.updateProjectionMatrix();
  }, [camera, size.width, size.height]);
  return null;
}

// ---------- 3D 乒乓球拍几何体（比赛红哑光胶皮 + 白护边 + 立体原木锥形手柄） ----------

function TableTennisPaddleMesh({
  isOpponent = false,
  mirrorX = 1,
}: {
  isOpponent?: boolean;
  mirrorX?: 1 | -1;
}) {
  const scale = isOpponent ? 0.78 : 1.24;
  return (
    <group scale={[scale, scale, scale]}>
      {/* 白色护边胶条 + 柔和木芯叠层 */}
      <mesh rotation={[Math.PI / 2, 0, 0]} castShadow>
        <cylinderGeometry args={[0.104, 0.104, 0.013, 44]} />
        <meshStandardMaterial color="#f1f5f9" roughness={0.45} metalness={0.05} />
      </mesh>
      {/* 外侧薄木夹层 */}
      <mesh rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.105, 0.105, 0.005, 44]} />
        <meshStandardMaterial color="#d8b07a" roughness={0.55} />
      </mesh>
      {/* 正面比赛红哑光橡胶皮 */}
      <mesh position={[0, 0, 0.0055]} rotation={[Math.PI / 2, 0, 0]} castShadow>
        <cylinderGeometry args={[0.099, 0.099, 0.0045, 44]} />
        <meshStandardMaterial
          color={isOpponent ? "#d43d33" : "#ba2c24"}
          roughness={0.72}
          metalness={0.03}
        />
      </mesh>
      {/* 背面深炭黑胶皮 */}
      <mesh position={[0, 0, -0.0055]} rotation={[Math.PI / 2, 0, 0]} castShadow>
        <cylinderGeometry args={[0.099, 0.099, 0.0045, 44]} />
        <meshStandardMaterial color="#1e2430" roughness={0.7} metalness={0.04} />
      </mesh>
      {/* 统一坐标轴的原木手柄组件（严丝合缝、无错位，复刻经典横握木柄质感） */}
      <group
        position={[-mirrorX * 0.082, -0.012, 0]}
        rotation={[0, 0, mirrorX * 1.44]}
      >
        {/* 拍肩过渡底板 */}
        <mesh position={[0, 0.014, 0]} castShadow>
          <boxGeometry args={[0.042, 0.048, 0.014]} />
          <meshStandardMaterial color="#dfb882" roughness={0.52} />
        </mesh>
        {/* 锥形原木手柄主体 */}
        <mesh position={[0, 0.072, 0]} castShadow>
          <cylinderGeometry args={[0.0195, 0.0165, 0.118, 22]} />
          <meshStandardMaterial color="#cfa066" roughness={0.46} metalness={0.04} />
        </mesh>
        {/* 中段深木装饰环 */}
        <mesh position={[0, 0.082, 0]}>
          <cylinderGeometry args={[0.0188, 0.0178, 0.032, 22]} />
          <meshStandardMaterial color="#4b3a2e" roughness={0.55} />
        </mesh>
        {/* 尾端圆润木帽 */}
        <mesh position={[0, 0.132, 0]}>
          <cylinderGeometry args={[0.0205, 0.0195, 0.012, 22]} />
          <meshStandardMaterial color="#b37b42" roughness={0.5} />
        </mesh>
      </group>
    </group>
  );
}

// ---------- 完整比赛级 3D 乒乓球台 + 室内康复球馆环境 ----------

function RehabGymEnvironment({
  woodTexture,
  netTexture,
  apronTexture,
  shadowTexture,
}: {
  woodTexture: THREE.CanvasTexture | null;
  netTexture: THREE.CanvasTexture | null;
  apronTexture: THREE.CanvasTexture | null;
  shadowTexture: THREE.CanvasTexture | null;
}) {
  const halfW = TABLE_WIDTH / 2;
  const halfL = TABLE_LENGTH / 2;
  const floorY = -0.76;

  return (
    <group>
      {/* 浅桦木体育馆木地板 */}
      <mesh
        position={[0, floorY, -0.4]}
        rotation={[-Math.PI / 2, 0, 0]}
        receiveShadow
      >
        <planeGeometry args={[18, 16]} />
        <meshStandardMaterial
          map={woodTexture ?? undefined}
          color={woodTexture ? "#ffffff" : "#e5d0aa"}
          roughness={0.42}
          metalness={0.05}
        />
      </mesh>

      {/* 主球台地面柔和环境遮蔽投影（大幅提升立体落地感） */}
      <mesh
        position={[0, floorY + 0.003, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
      >
        <planeGeometry args={[TABLE_WIDTH + 0.9, TABLE_LENGTH + 0.8]} />
        <meshBasicMaterial
          map={shadowTexture ?? undefined}
          color="#1c1917"
          transparent
          opacity={shadowTexture ? 0.9 : 0.16}
          depthWrite={false}
        />
      </mesh>

      {/* 远端体育馆墙面：温润暖白上墙 + 经典深绿护墙板 + 踢脚线 */}
      <mesh position={[0, 1.5, -4.55]}>
        <planeGeometry args={[18, 4.8]} />
        <meshStandardMaterial color="#f2f3ee" roughness={0.94} />
      </mesh>
      <mesh position={[0, -0.05, -4.52]}>
        <planeGeometry args={[18, 1.42]} />
        <meshStandardMaterial color="#2c5942" roughness={0.86} />
      </mesh>
      <mesh position={[0, 0.66, -4.5]}>
        <boxGeometry args={[18, 0.04, 0.03]} />
        <meshStandardMaterial color="#e5e7eb" roughness={0.7} />
      </mesh>
      <mesh position={[0, floorY + 0.045, -4.49]}>
        <boxGeometry args={[18, 0.09, 0.03]} />
        <meshStandardMaterial color="#3b2f26" roughness={0.75} />
      </mesh>

      {/* 顶棚柔和漫射灯带（仅增加空间通透感） */}
      {[-2.2, 0, 2.2].map((lx) => (
        <mesh key={lx} position={[lx, 2.9, -1.6]} rotation={[Math.PI / 2, 0, 0]}>
          <planeGeometry args={[1.4, 0.32]} />
          <meshBasicMaterial color="#ffffff" />
        </mesh>
      ))}

      {/* 左右侧墙 */}
      <mesh position={[-5.8, 1.1, -0.6]} rotation={[0, Math.PI / 2, 0]}>
        <planeGeometry args={[12, 5.2]} />
        <meshStandardMaterial color="#eceee8" roughness={0.92} />
      </mesh>
      <mesh position={[5.8, 1.1, -0.6]} rotation={[0, -Math.PI / 2, 0]}>
        <planeGeometry args={[12, 5.2]} />
        <meshStandardMaterial color="#eceee8" roughness={0.92} />
      </mesh>

      {/* 远端右侧暖橙色康复球馆联排观众座椅（6 座） */}
      <group position={[1.15, floorY, -4.05]}>
        {/* 金属联排横梁 */}
        <mesh position={[1.3, 0.34, 0.02]}>
          <boxGeometry args={[3.1, 0.045, 0.05]} />
          <meshStandardMaterial color="#334155" roughness={0.5} metalness={0.4} />
        </mesh>
        {[0, 0.52, 1.04, 1.56, 2.08, 2.6].map((ox) => (
          <group key={ox} position={[ox, 0, 0]}>
            <mesh position={[0, 0.42, 0.08]}>
              <boxGeometry args={[0.42, 0.055, 0.38]} />
              <meshStandardMaterial color="#d97230" roughness={0.58} />
            </mesh>
            <mesh position={[0, 0.72, -0.1]}>
              <boxGeometry args={[0.42, 0.52, 0.055]} />
              <meshStandardMaterial color="#cf6524" roughness={0.6} />
            </mesh>
            <mesh position={[-0.17, 0.21, 0]}>
              <cylinderGeometry args={[0.018, 0.018, 0.42, 8]} />
              <meshStandardMaterial color="#273244" roughness={0.5} />
            </mesh>
            <mesh position={[0.17, 0.21, 0]}>
              <cylinderGeometry args={[0.018, 0.018, 0.42, 8]} />
              <meshStandardMaterial color="#273244" roughness={0.5} />
            </mesh>
          </group>
        ))}
      </group>

      {/* 远端左侧木质多格球具与训练锥收纳架 */}
      <group position={[-2.55, floorY, -4.02]}>
        {[0.24, 0.56, 0.86].map((sy) => (
          <mesh key={sy} position={[0, sy, 0]}>
            <boxGeometry args={[1.28, 0.045, 0.36]} />
            <meshStandardMaterial color="#ba8550" roughness={0.68} />
          </mesh>
        ))}
        {[-0.6, 0, 0.6].map((lx) => (
          <mesh key={lx} position={[lx, 0.46, 0]}>
            <boxGeometry args={[0.055, 0.92, 0.34]} />
            <meshStandardMaterial color="#9c6a3b" roughness={0.72} />
          </mesh>
        ))}
        {[-0.44, -0.22, 0.22, 0.44].map((cx, idx) => (
          <mesh key={cx} position={[cx, 0.97, 0]}>
            <coneGeometry args={[0.052, 0.18, 12]} />
            <meshStandardMaterial
              color={idx % 2 === 0 ? "#ef4444" : "#f59e0b"}
              roughness={0.5}
            />
          </mesh>
        ))}
        {[-0.42, -0.18, 0.18, 0.42].map((cx) => (
          <mesh key={`b_${cx}`} position={[cx, 0.64, 0.04]}>
            <sphereGeometry args={[0.045, 10, 10]} />
            <meshStandardMaterial color="#fde047" roughness={0.4} />
          </mesh>
        ))}
      </group>

      {/* 左右相邻训练球台（距离适中，营造开阔专业球馆层次感） */}
      {[-3.45, 3.45].map((tx) => (
        <group key={tx} position={[tx, 0, -0.55]}>
          <mesh position={[0, -0.02, 0]}>
            <boxGeometry args={[TABLE_WIDTH, 0.04, TABLE_LENGTH]} />
            <meshStandardMaterial color="#4276c4" roughness={0.52} />
          </mesh>
          <mesh position={[0, -0.06, 0]}>
            <boxGeometry args={[TABLE_WIDTH - 0.06, 0.045, TABLE_LENGTH - 0.06]} />
            <meshStandardMaterial color="#182130" roughness={0.55} />
          </mesh>
          {[-0.56, 0.56].map((lx) =>
            [-0.95, 0.95].map((lz) => (
              <mesh key={`${lx}_${lz}`} position={[lx, floorY / 2 - 0.03, lz]}>
                <boxGeometry args={[0.045, Math.abs(floorY) - 0.05, 0.045]} />
                <meshStandardMaterial color="#182130" roughness={0.55} />
              </mesh>
            ))
          )}
        </group>
      ))}

      {/* ===== 主球台（比赛级立体建模） ===== */}
      {/* 经典哑光比赛蓝桌面 */}
      <mesh position={[0, -0.022, 0]} receiveShadow castShadow>
        <boxGeometry args={[TABLE_WIDTH, 0.044, TABLE_LENGTH]} />
        <meshStandardMaterial color="#4780d6" roughness={0.42} metalness={0.06} />
      </mesh>

      {/* 黑色金属围框裙边 + 正面清晰品牌标识 */}
      <mesh position={[0, -0.068, 0]} castShadow>
        <boxGeometry args={[TABLE_WIDTH - 0.02, 0.056, TABLE_LENGTH - 0.02]} />
        <meshStandardMaterial color="#141c28" roughness={0.48} metalness={0.35} />
      </mesh>
      {apronTexture && (
        <mesh position={[halfW - 0.25, -0.068, halfL - 0.008]}>
          <planeGeometry args={[0.38, 0.048]} />
          <meshBasicMaterial map={apronTexture} />
        </mesh>
      )}

      {/* 立体黑色钢架台腿、斜撑与底部横杠（在第一人称视角下完整可见） */}
      {[
        [-halfW + 0.14, halfL - 0.24],
        [halfW - 0.14, halfL - 0.24],
        [-halfW + 0.14, -halfL + 0.24],
        [halfW - 0.14, -halfL + 0.24],
      ].map(([lx, lz], i) => (
        <mesh key={i} position={[lx, floorY / 2 - 0.04, lz]} castShadow>
          <boxGeometry args={[0.052, Math.abs(floorY) - 0.06, 0.052]} />
          <meshStandardMaterial color="#121926" roughness={0.45} metalness={0.45} />
        </mesh>
      ))}
      {/* 前后横向拉杆 */}
      <mesh position={[0, -0.52, halfL - 0.24]}>
        <boxGeometry args={[TABLE_WIDTH - 0.28, 0.04, 0.04]} />
        <meshStandardMaterial color="#182130" roughness={0.5} metalness={0.4} />
      </mesh>
      <mesh position={[0, -0.52, -halfL + 0.24]}>
        <boxGeometry args={[TABLE_WIDTH - 0.28, 0.04, 0.04]} />
        <meshStandardMaterial color="#182130" roughness={0.5} metalness={0.4} />
      </mesh>
      {/* 中央折叠支撑双立柱与底轮 */}
      {[-0.36, 0.36].map((cx) => (
        <group key={cx}>
          <mesh position={[cx, floorY / 2 - 0.04, 0]}>
            <boxGeometry args={[0.044, Math.abs(floorY) - 0.08, 0.08]} />
            <meshStandardMaterial color="#182130" roughness={0.5} metalness={0.4} />
          </mesh>
          <mesh position={[cx, floorY + 0.045, 0]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.045, 0.045, 0.032, 16]} />
            <meshStandardMaterial color="#0f172a" roughness={0.6} />
          </mesh>
        </group>
      ))}

      {/* 高对比白色边线与中线 */}
      <mesh position={[0, 0.002, halfL - 0.012]}>
        <boxGeometry args={[TABLE_WIDTH, 0.002, 0.024]} />
        <meshBasicMaterial color="#ffffff" />
      </mesh>
      <mesh position={[0, 0.002, -halfL + 0.012]}>
        <boxGeometry args={[TABLE_WIDTH, 0.002, 0.024]} />
        <meshBasicMaterial color="#ffffff" />
      </mesh>
      <mesh position={[-halfW + 0.012, 0.002, 0]}>
        <boxGeometry args={[0.024, 0.002, TABLE_LENGTH]} />
        <meshBasicMaterial color="#ffffff" />
      </mesh>
      <mesh position={[halfW - 0.012, 0.002, 0]}>
        <boxGeometry args={[0.024, 0.002, TABLE_LENGTH]} />
        <meshBasicMaterial color="#ffffff" />
      </mesh>
      <mesh position={[0, 0.002, 0]}>
        <boxGeometry args={[0.016, 0.002, TABLE_LENGTH - 0.02]} />
        <meshBasicMaterial color="#ffffff" />
      </mesh>

      {/* 立体白色网格球网 + 金属夹具网柱 */}
      <mesh position={[0, NET_HEIGHT / 2 + 0.002, 0]}>
        <planeGeometry args={[TABLE_WIDTH + 0.14, NET_HEIGHT]} />
        <meshStandardMaterial
          map={netTexture ?? undefined}
          color="#ffffff"
          transparent
          opacity={0.93}
          side={THREE.DoubleSide}
          roughness={0.78}
        />
      </mesh>
      {[-halfW - 0.07, halfW + 0.07].map((px) => (
        <group key={px} position={[px, 0, 0]}>
          <mesh position={[0, NET_HEIGHT / 2, 0]} castShadow>
            <cylinderGeometry args={[0.011, 0.013, NET_HEIGHT + 0.04, 12]} />
            <meshStandardMaterial color="#1e293b" roughness={0.35} metalness={0.6} />
          </mesh>
          <mesh position={[px > 0 ? -0.02 : 0.02, -0.02, 0]}>
            <boxGeometry args={[0.06, 0.05, 0.04]} />
            <meshStandardMaterial color="#1e293b" roughness={0.4} metalness={0.5} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

// ---------- 动态 3D 演员：乒乓球 + 球影 + 尾迹 + 落点光环 + 双方球拍 ----------

function TableTennisActors({
  engineRef,
  audioRef,
  onOutcome,
  onHudSync,
  hand,
  reducedMotion,
}: {
  engineRef: MutableRefObject<TableTennisEngine>;
  audioRef: MutableRefObject<RehabGameAudio>;
  onOutcome: (outcome: GameOutcome) => void;
  onHudSync: (state: TableTennisRenderState) => void;
  hand: Hand;
  reducedMotion: boolean;
}) {
  const ballRef = useRef<THREE.Mesh | null>(null);
  const shadowRef = useRef<THREE.Mesh | null>(null);
  const playerPaddleRef = useRef<THREE.Group | null>(null);
  const opponentPaddleRef = useRef<THREE.Group | null>(null);
  const targetRingRef = useRef<THREE.Mesh | null>(null);
  const rippleMeshRef = useRef<THREE.Mesh | null>(null);
  const trailRefs = useRef<Array<THREE.Mesh | null>>([]);
  const lastHudMsRef = useRef(0);

  const mirrorX: 1 | -1 = hand === "left" ? -1 : 1;

  useFrame((clockState, deltaSec) => {
    const engine = engineRef.current;
    const stepRes = engine.step(deltaSec * 1000);
    if (stepRes.soundCue === "bounce") {
      audioRef.current.playBounce();
    } else if (stepRes.soundCue === "paddle_hit") {
      audioRef.current.playPaddleHit(false);
    } else if (stepRes.soundCue === "opponent_hit") {
      audioRef.current.playPaddleHit(true);
    }
    if (stepRes.outcome) {
      onOutcome(stepRes.outcome);
    }

    const s = engine.getRenderState();

    // 1. 更新乒乓球位置
    if (ballRef.current) {
      ballRef.current.position.set(s.ballPos.x, s.ballPos.y, s.ballPos.z);
    }

    // 2. 更新台面实时球影
    if (shadowRef.current) {
      const overTable =
        Math.abs(s.ballPos.x) <= TABLE_WIDTH * 0.52 &&
        Math.abs(s.ballPos.z) <= TABLE_LENGTH * 0.52 &&
        s.ballPos.y >= 0;
      shadowRef.current.visible = overTable;
      if (overTable) {
        shadowRef.current.position.set(s.ballPos.x, 0.004, s.ballPos.z);
        const hFactor = Math.max(0.42, 1 - s.ballPos.y * 1.15);
        shadowRef.current.scale.set(hFactor, hFactor, 1);
        const mat = shadowRef.current.material as THREE.MeshBasicMaterial;
        mat.opacity = 0.44 * hFactor;
      }
    }

    // 3. 更新玩家第一人称 3D 球拍（红胶皮清晰可见，弯曲后引、伸展挥拍过网）
    if (playerPaddleRef.current) {
      playerPaddleRef.current.position.set(
        s.playerPaddle.pos.x,
        s.playerPaddle.pos.y,
        s.playerPaddle.pos.z
      );
      const windup = s.playerPaddle.windup;
      const swing = s.playerPaddle.swing;
      playerPaddleRef.current.rotation.set(
        -0.06 - windup * 0.22 + swing * 0.48,
        mirrorX * (-0.28 - windup * 0.32 + swing * 0.46),
        mirrorX * (0.04 - windup * 0.12 + swing * 0.1)
      );
    }

    // 4. 更新远端对手球拍
    if (opponentPaddleRef.current) {
      opponentPaddleRef.current.position.set(
        s.opponentPaddle.pos.x,
        s.opponentPaddle.pos.y,
        s.opponentPaddle.pos.z
      );
      opponentPaddleRef.current.rotation.set(
        0.15 - s.opponentPaddle.swing * 0.4,
        0,
        0
      );
    }

    // 5. 更新台面固定落点引导靶环
    if (targetRingRef.current) {
      targetRingRef.current.position.set(
        s.targetBouncePos.x,
        0.005,
        s.targetBouncePos.z
      );
      const pulse =
        reducedMotion || s.phase === "frozen"
          ? 1
          : 1 + Math.sin(clockState.clock.elapsedTime * 4.5) * 0.07;
      targetRingRef.current.scale.set(pulse, pulse, 1);
      const mat = targetRingRef.current.material as THREE.MeshBasicMaterial;
      if (s.phase === "waiting_hit" && s.playerPaddle.windup > 0.75) {
        mat.color.set("#10b981");
        mat.opacity = 0.95;
      } else if (s.phase === "waiting_hit" || s.phase === "serving") {
        mat.color.set("#fde047");
        mat.opacity = 0.84;
      } else {
        mat.color.set("#e0f2fe");
        mat.opacity = 0.44;
      }
    }

    // 6. 更新碰台/击球瞬间涟漪
    if (rippleMeshRef.current) {
      const latestRipple = s.ripples[s.ripples.length - 1];
      if (latestRipple && !reducedMotion) {
        const p = Math.min(1, latestRipple.ageSec / latestRipple.maxAgeSec);
        rippleMeshRef.current.visible = true;
        rippleMeshRef.current.position.set(
          latestRipple.x,
          0.006,
          Math.min(TABLE_LENGTH * 0.49, Math.max(-TABLE_LENGTH * 0.49, latestRipple.z))
        );
        const sc = 0.55 + p * 1.9;
        rippleMeshRef.current.scale.set(sc, sc, 1);
        const mat = rippleMeshRef.current.material as THREE.MeshBasicMaterial;
        mat.opacity = (1 - p) * 0.78;
        mat.color.set(latestRipple.tone === "hit" ? "#34d399" : "#fde047");
      } else {
        rippleMeshRef.current.visible = false;
      }
    }

    // 7. 更新球尾迹点
    for (let i = 0; i < 8; i += 1) {
      const mesh = trailRefs.current[i];
      if (!mesh) continue;
      if (reducedMotion || i >= s.ballTrail.length) {
        mesh.visible = false;
      } else {
        const idx = s.ballTrail.length - 1 - i;
        const pt = s.ballTrail[idx];
        mesh.visible = true;
        mesh.position.set(pt.x, pt.y, pt.z);
        const ratio = Math.max(0.18, 1 - (i + 1) / 9);
        mesh.scale.setScalar(ratio * 0.75);
        const mat = mesh.material as THREE.MeshBasicMaterial;
        mat.opacity = ratio * 0.34;
      }
    }

    // ~10Hz 同步轻量 HUD
    const nowMs = performance.now();
    if (nowMs - lastHudMsRef.current >= 95) {
      lastHudMsRef.current = nowMs;
      onHudSync(s);
    }
  });

  return (
    <group>
      {/* 乒乓球（明黄色 40mm+ 比赛球） */}
      <mesh ref={ballRef} castShadow>
        <sphereGeometry args={[BALL_RADIUS, 24, 24]} />
        <meshStandardMaterial
          color="#fef08a"
          emissive="#eab308"
          emissiveIntensity={0.28}
          roughness={0.22}
          metalness={0.04}
        />
      </mesh>

      {/* 球体台面实时阴影 */}
      <mesh ref={shadowRef} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
        <circleGeometry args={[0.048, 24]} />
        <meshBasicMaterial color="#0f172a" transparent opacity={0.38} depthWrite={false} />
      </mesh>

      {/* 球体弧线尾迹 */}
      {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
        <mesh
          key={i}
          ref={(el) => {
            trailRefs.current[i] = el;
          }}
          visible={false}
        >
          <sphereGeometry args={[BALL_RADIUS * 0.85, 10, 10]} />
          <meshBasicMaterial color="#fef08a" transparent opacity={0.3} depthWrite={false} />
        </mesh>
      ))}

      {/* 本方固定落点引导靶环 */}
      <mesh ref={targetRingRef} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.068, 0.098, 36]} />
        <meshBasicMaterial color="#fde047" transparent opacity={0.8} depthWrite={false} />
      </mesh>

      {/* 碰台/击球瞬间涟漪 */}
      <mesh ref={rippleMeshRef} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
        <ringGeometry args={[0.06, 0.088, 32]} />
        <meshBasicMaterial color="#fde047" transparent opacity={0.6} depthWrite={false} />
      </mesh>

      {/* 玩家第一人称特写红胶皮木柄 3D 球拍 */}
      <group ref={playerPaddleRef}>
        <TableTennisPaddleMesh isOpponent={false} mirrorX={mirrorX} />
      </group>

      {/* 远端对手 3D 球拍 */}
      <group ref={opponentPaddleRef}>
        <TableTennisPaddleMesh isOpponent mirrorX={mirrorX === 1 ? -1 : 1} />
      </group>
    </group>
  );
}

// ---------- WebGL 异常降级保护 ----------

class CanvasErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function TableTennisSceneContent(props: {
  engineRef: MutableRefObject<TableTennisEngine>;
  audioRef: MutableRefObject<RehabGameAudio>;
  onOutcome: (outcome: GameOutcome) => void;
  onHudSync: (state: TableTennisRenderState) => void;
  hand: Hand;
  reducedMotion: boolean;
}) {
  const woodTexture = useMemo(() => createWoodFloorTexture(), []);
  const netTexture = useMemo(() => createNetMeshTexture(), []);
  const apronTexture = useMemo(() => createTableApronLabelTexture(), []);
  const shadowTexture = useMemo(() => createFloorShadowTexture(), []);

  useEffect(() => {
    return () => {
      woodTexture?.dispose();
      netTexture?.dispose();
      apronTexture?.dispose();
      shadowTexture?.dispose();
    };
  }, [woodTexture, netTexture, apronTexture, shadowTexture]);

  return (
    <>
      <ResponsiveCameraRig />
      <color attach="background" args={["#ecefe9"]} />
      <fog attach="fog" args={["#ecefe9", 6.8, 14]} />
      <hemisphereLight args={["#ffffff", "#d8be90", 1.24]} />
      <directionalLight
        position={[1.8, 4.6, 2.8]}
        intensity={1.32}
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-near={0.5}
        shadow-camera-far={12}
        shadow-camera-left={-2.8}
        shadow-camera-right={2.8}
        shadow-camera-top={2.8}
        shadow-camera-bottom={-2.8}
      />
      <directionalLight position={[-2.4, 2.6, -1.4]} intensity={0.46} color="#e0f2fe" />
      <RehabGymEnvironment
        woodTexture={woodTexture}
        netTexture={netTexture}
        apronTexture={apronTexture}
        shadowTexture={shadowTexture}
      />
      <TableTennisActors {...props} />
    </>
  );
}

export interface TableTennisStageProps {
  engineRef: MutableRefObject<TableTennisEngine>;
  audioRef: MutableRefObject<RehabGameAudio>;
  hand: Hand;
  fingerLabel: string;
  targetAngle: number | null;
  flexTargetDeg: number;
  openMaxDeg: number;
  completedReps: number;
  targetReps: number;
  renderState: TableTennisRenderState;
  reducedMotion: boolean;
  frozen: boolean;
  onOutcome: (outcome: GameOutcome) => void;
  onHudSync: (state: TableTennisRenderState) => void;
}

export function TableTennisStage({
  engineRef,
  audioRef,
  hand,
  fingerLabel,
  targetAngle,
  flexTargetDeg,
  openMaxDeg,
  completedReps,
  targetReps,
  renderState,
  reducedMotion,
  frozen,
  onOutcome,
  onHudSync,
}: TableTennisStageProps) {
  const flexSpan = Math.max(10, flexTargetDeg - openMaxDeg);
  const fillPct =
    targetAngle === null
      ? 0
      : Math.max(0, Math.min(100, ((targetAngle - openMaxDeg) / flexSpan) * 100));
  const flexReached = targetAngle !== null && targetAngle >= flexTargetDeg;

  const fallback2D = (
    <div className="tt-fallback-2d" role="img" aria-label="指尖乒乓球台平面视图">
      <div className="tt-fallback-table">
        <div className="tt-fallback-net" />
        <div className="tt-fallback-ball" />
        <div className="tt-fallback-paddle" />
      </div>
      <p>{renderState.cueText}</p>
    </div>
  );

  return (
    <div className={`tt-stage ${frozen ? "is-frozen" : ""}`}>
      <CanvasErrorBoundary fallback={fallback2D}>
        <Canvas
          shadows
          dpr={[1, 2]}
          camera={{ position: [0, 0.72, 2.74], fov: 40, near: 0.08, far: 25 }}
          gl={{ antialias: true, powerPreference: "high-performance" }}
        >
          <TableTennisSceneContent
            engineRef={engineRef}
            audioRef={audioRef}
            onOutcome={onOutcome}
            onHudSync={onHudSync}
            hand={hand}
            reducedMotion={reducedMotion}
          />
        </Canvas>
      </CanvasErrorBoundary>

      {/* 顶部居中轻量计分徽章（留出左上 AI 字幕与右上相机 PiP 安全区） */}
      <div className="tt-score-pill" aria-live="polite">
        <span className="tt-score-main">
          <strong>{completedReps}</strong>
          <small> / {targetReps} 次</small>
        </span>
        <span className="tt-score-sep" aria-hidden="true" />
        <span className="tt-score-hits">命中 {renderState.hitCount}</span>
      </div>

      {/* 底部偏左动作提示胶囊（绝不遮挡右侧近景红胶皮球拍与手柄） */}
      <div
        className={`tt-cue-pill ${
          renderState.phase === "returning"
            ? "is-hit"
            : flexReached
              ? "is-ready"
              : renderState.phase === "frozen"
                ? "is-frozen"
                : ""
        }`}
        role="status"
      >
        <span>{renderState.cueText}</span>
        {renderState.waitRemainingRatio !== null && (
          <i className="tt-wait-bar" aria-hidden="true">
            <b style={{ width: `${Math.round(renderState.waitRemainingRatio * 100)}%` }} />
          </i>
        )}
      </div>

      {/* 右侧竖向实时屈伸能量条（对标专业康复产品直观幅度反馈条） */}
      <div
        className={`tt-gauge ${flexReached ? "is-reached" : ""}`}
        aria-label={`${fingerLabel}弯曲幅度指示`}
      >
        <span className="tt-gauge-top">蓄力</span>
        <div className="tt-gauge-track">
          <div className="tt-gauge-target-line" title={`目标 ≥ ${flexTargetDeg}°`} />
          <div
            className="tt-gauge-fill"
            style={{ height: `${fillPct.toFixed(0)}%` }}
          />
        </div>
        <strong className="tt-gauge-deg">
          {targetAngle === null ? "--" : `${targetAngle}°`}
        </strong>
        <span className="tt-gauge-finger">{fingerLabel}</span>
      </div>

      {/* 冻结态柔和遮罩 */}
      {frozen && (
        <div className="tt-frozen-overlay" aria-live="polite">
          <div className="tt-frozen-card">
            <strong>球台已冻结</strong>
            <span>保持位置不扣分，恢复或重新就位后平滑继续</span>
          </div>
        </div>
      )}
    </div>
  );
}
