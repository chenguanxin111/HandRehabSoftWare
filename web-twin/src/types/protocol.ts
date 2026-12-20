/**
 * Global TypeScript protocol definitions for HandRehab2027.
 * Strictly aligned with `handrehab2027/protocol/schema/*.json` and
 * `dev-docs/01-architecture-and-protocol.md` (v1.0).
 */

export type HandSource =
  | "vision_rear"
  | "vision_front"
  | "ble_glove"
  | "fusion"
  | "mock_glove";

export type Handedness = "left" | "right" | "unknown";

/** 用户明确选择的训练/评估手别（不含 unknown）。 */
export type TrainingHand = "left" | "right";

export type FingerStatus = "green" | "yellow" | "red";

/** 与 01-architecture-and-protocol.md §4.2 的 START_TASK 模式保持一致。 */
export type TaskMode =
  | "baseline_rom"
  | "game_orchard"
  | "twin_pinch"
  | "twin_extension"
  | "twin_single_finger"
  | "free_twin";

export type ControlCommandType =
  | "START_TASK"
  | "STOP_TASK"
  | "APPLY_PRESCRIPTION"
  | "REALTIME_COACH_TIP"
  | "SWITCH_CAMERA"
  | "PING"
  | "PONG";

export type FingerAngles = [number, number, number];
export type Angles15 = [
  FingerAngles,
  FingerAngles,
  FingerAngles,
  FingerAngles,
  FingerAngles,
];
export type Vec3 = [number, number, number];
export type Quat4 = [number, number, number, number];

export interface ImuData {
  acc: Vec3;
  gyro: Vec3;
}

export interface HandStateFrame {
  v: 1;
  type: "hand_frame";
  ts: number;
  seq: number;
  sessionId: string | null;
  source: HandSource;
  handedness: Handedness;
  confidence: number;
  angles15: Angles15;
  palmQuat: Quat4;
  wristPos: Vec3;
  landmarks21: Vec3[] | null;
  tension5: [number, number, number, number, number] | null;
  imu: ImuData | null;
}

export interface ControlCommand {
  v: 1;
  type: "control_cmd";
  cmd: ControlCommandType;
  ts: number;
  payload: Record<string, unknown>;
}

export interface TelemetryStats {
  fps: number;
  rttMs: number;
  uplinkKbps: number;
  downlinkKbps: number;
  dropRate: number;
  activeSource: string;
  roomId: string;
}

export interface TelemetryStatsMessage extends TelemetryStats {
  v: 1;
  type: "telemetry_stats";
}

export interface PairingInfo {
  roomId: string;
  wsDeviceUrl: string;
  wsViewerUrl: string;
  qrPayload: string;
}

export interface SessionSummary {
  sessionId: string;
  userId: string;
  mode: string;
  prescriptionId: string | null;
  source: string;
  status: string;
  createdAt: number;
  frameCount: number;
}

export interface ReplayEvent {
  ts: number;
  seq: number;
  label: string;
  detail: string;
}

export interface ReplayResponse {
  sessionId: string;
  mode: string;
  source: string;
  frameCount: number;
  frames: HandStateFrame[];
  events: ReplayEvent[];
}

export interface BridgeConnectionState {
  mode: "standalone" | "synced";
  wsConnected: boolean;
  serverUrl?: string | null;
  roomId?: string | null;
  cameraFacing: "rear" | "front";
  activeSource: string;
  captureActive: boolean;
}

export interface CoachTip {
  level: "info" | "warn";
  text: string;
  speak?: boolean;
}

/** 端侧 / 后端统一的五维生物力学评分（0~100）。 */
export interface FiveDimScores {
  rom: number;
  smoothness: number;
  synergy: number;
  compensation: number;
  completion: number;
}

export interface AssessmentEvidence {
  dimension: keyof FiveDimScores;
  summary: string;
  metrics: Record<string, number>;
}

export interface ClinicalRef {
  brunnstromStage: string;
  fmaUeEstimate: number;
  fmaUeMax: number;
}

export interface UserFeedback {
  /** 主观疲劳度 1（轻松）~ 5（疲劳），0 表示跳过。 */
  fatigue: number;
  mood: "great" | "calm" | "tired" | "unknown";
  note: string;
}

export interface DataHonesty {
  sourcesUsed: string[];
  missingChannels: string[];
  note: string;
}

export type SyncStatus = "local_only" | "synced";

/** 对齐 01-architecture-and-protocol.md §4.4 的五维结算报告。 */
export interface SingleFingerMeasurement {
  targetFinger: 1 | 2 | 3 | 4;
  range: { minOpenDeg: number; maxFlexDeg: number } | null;
  uncountedReasons: { code: string; label: string; count: number }[];
  algorithm: "single-v1";
  flexTargetDeg: number;
  openMaxDeg: number;
  holdMs: number;
}

export interface TaskExecution {
  algorithm: "twin-v2";
  calibrationAt?: number | null;
  prescriptionId: string;
  version: number | null;
  totalSec: number;
  limitMs: number;
  activeMs: number;
  holdMs: number;
  restMs: number;
  sets: number;
  reps: number;
  flexDeg?: number | null;
  openDeg?: number | null;
  pinchRatio?: number | null;
  releaseRatio?: number | null;
  interruptions: number;
  stop: "target" | "timeout" | "manual" | "revoked" | "discomfort";
  next: "pinch" | "games" | null;
}

export interface FiveDimAssessment {
  execution?: TaskExecution | null;
  singleFinger?: SingleFingerMeasurement | null;
  sessionId: string;
  mode: TaskMode;
  durationSec: number;
  overall: number;
  dimensions: FiveDimScores;
  fingerRom: [number, number, number, number, number];
  fingerStatus: [FingerStatus, FingerStatus, FingerStatus, FingerStatus, FingerStatus] | null;
  /** 最弱手指下标（0~4），-1 表示五指均达标。 */
  weakestFinger: number;
  clinicalRef?: ClinicalRef | null;
  evidence: AssessmentEvidence[];
  userFeedback: UserFeedback;
  dataHonesty: DataHonesty;
  syncStatus: SyncStatus;
}

export interface KnowledgeCitation {
  source?: string | null;
  version?: string | null;
  docId: string;
  title: string;
  snippet: string;
}

export interface PlanSummary {
  title: string;
  cycles: number;
  gamesIncluded: string[];
  durationMin: number;
  intensityLabel: string;
}

/** 对齐 01-architecture-and-protocol.md §4.5 与 rehab_prescription.schema.json。 */
export interface RehabPrescription {
  prescriptionId: string;
  handedness?: TrainingHand;
  targetMode: TaskMode;
  restSec?: number;
  repsPerSet?: number;
  extensionOnly?: boolean;
  focusFingers: number[];
  targetFlexionDeg: number;
  holdMs: number;
  difficulty: 1 | 2 | 3;
  durationSec: number;
  planSummary: PlanSummary;
  rationale: string;
  knowledgeCitations: KnowledgeCitation[];
  encouragement: string;
  safetyNotice: string;
  generatedBy: "offline_rules" | "llm_rag" | (string & {});
  userConfirmed: boolean;
  adoptedAt?: number;
  version?: number;
  status?: "candidate" | "adopted" | "revoked" | "superseded";
}

/** 本地档案列表项（存在 LocalStorage，帧序列按 sessionId 存 IndexedDB）。 */
export interface LocalSessionRecord {
  sessionId: string;
  createdAt: number;
  mode: TaskMode;
  modeLabel: string;
  /** 本次训练/评估所对应的手别（左手 / 右手）。 */
  handedness: TrainingHand;
  completedReps: number;
  targetReps: number;
  frameCount: number;
  hasReplay: boolean;
  assessment: FiveDimAssessment;
}

