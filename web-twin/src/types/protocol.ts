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

export type FingerStatus = "green" | "yellow" | "red";

/** 与 01-architecture-and-protocol.md §4.2 的 START_TASK 模式保持一致。 */
export type TaskMode =
  | "baseline_rom"
  | "game_orchard"
  | "twin_pinch"
  | "twin_extension"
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
