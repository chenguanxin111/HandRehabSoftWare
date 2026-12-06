/**
 * Unified frame ingestion adapter for Web-Twin.
 *
 * Source priority:
 * 1. Android WebView JS Bridge (`window.__HANDREHAB_BRIDGE__`) in standalone mode.
 * 2. Backend WebSocket Viewer (`/ws/viewer/{roomId}`) with auto-reconnect and RTT ping.
 * 3. Explicit Local Mock Demo (30Hz `mock_glove` frames, transparently badged as local demo).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";

import type {
  Angles15,
  BridgeConnectionState,
  CoachTip,
  ControlCommand,
  Handedness,
  HandStateFrame,
  TelemetryStats,
  TelemetryStatsMessage,
} from "../types/protocol";
import {
  createNeutralAngles15,
  generateMockPatternAngles,
  type MockPattern,
} from "../twin/handKinematics";
import {
  isAndroidHostAvailable,
  registerAndroidBridge,
} from "./androidBridge";
import { loadServerUrl } from "./backendClient";
import { webLog } from "./webLog";

export type TransportMode = "bridge" | "ws" | "local_mock" | "idle";

export type FrameListener = (frame: HandStateFrame) => void;

export interface FrameSourceOptions {
  /**
   * 是否尝试连接后端 WebSocket（M1 实验室 / M4 大屏）。
   * M2–M3 手机单机壳传 false，保证零后端依赖、不产生任何网络连接。
   */
  enableWebSocket?: boolean;
}

export interface FrameSourceState {
  transportMode: TransportMode;
  isAndroidHost: boolean;
  wsConnected: boolean;
  roomId: string;
  latestFrame: HandStateFrame | null;
  telemetry: TelemetryStats;
  bridgeState: BridgeConnectionState | null;
  coachTip: CoachTip | null;
  localMockEnabled: boolean;
  localMockPattern: MockPattern;
  recordedFrameCount: number;
}

export interface UseFrameSourceResult extends FrameSourceState {
  liveFrameRef: MutableRefObject<HandStateFrame>;
  historyRef: MutableRefObject<HandStateFrame[]>;
  setRoomId: (roomId: string) => void;
  setLocalMockEnabled: (enabled: boolean) => void;
  setLocalMockPattern: (pattern: MockPattern) => void;
  sendCommand: (
    cmd: ControlCommand["cmd"],
    payload?: Record<string, unknown>
  ) => boolean;
  clearHistory: () => void;
  loadHistoryFrames: (frames: HandStateFrame[]) => void;
  pushManualFrame: (angles15: Angles15, handedness: Handedness) => void;
  /** 订阅每一帧（30Hz，不经界面节流），返回取消订阅函数。训练判定使用该接口。 */
  subscribe: (listener: FrameListener) => () => void;
}

const MAX_LOCAL_HISTORY = 3600;
const WS_RECONNECT_MS = 2500;
const WS_PING_INTERVAL_MS = 2000;
const UI_REFRESH_INTERVAL_MS = 250;
const FRAME_STATS_INTERVAL_MS = 5000;

function resolveInitialRoomId(): string {
  if (typeof window === "undefined") return "DEMO";
  const params = new URLSearchParams(window.location.search);
  const fromUrl = params.get("room") || params.get("roomId");
  return fromUrl && /^[A-Za-z0-9_-]{2,32}$/.test(fromUrl) ? fromUrl : "DEMO";
}

/**
 * 默认 WebSocket Viewer 地址由 `loadServerUrl()` 自动推导，例如
 * `http://134.175.40.66/handrehab` -> `ws://134.175.40.66/handrehab/ws/viewer/{roomId}`，
 * `https://` 地址则推导为 `wss://`；URL 参数 `wsViewerUrl` 可显式覆盖。
 */
function buildViewerWsUrl(roomId: string): string {
  if (typeof window !== "undefined") {
    const explicitWs = new URLSearchParams(window.location.search).get("wsViewerUrl");
    if (explicitWs) return explicitWs;
  }
  try {
    const base = new URL(loadServerUrl());
    base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
    base.pathname = `${base.pathname.replace(/\/+$/, "")}/ws/viewer/${roomId}`;
    base.search = "";
    base.hash = "";
    return base.toString();
  } catch {
    return `ws://127.0.0.1:8000/ws/viewer/${roomId}`;
  }
}

export function createDefaultFrame(
  handedness: Handedness = "right"
): HandStateFrame {
  return {
    v: 1,
    type: "hand_frame",
    ts: Date.now(),
    seq: 0,
    sessionId: null,
    source: "mock_glove",
    handedness,
    confidence: 0,
    angles15: createNeutralAngles15(),
    palmQuat: [0, 0, 0, 1],
    wristPos: [0, 0, 0],
    landmarks21: null,
    tension5: null,
    imu: null,
  };
}

interface WsViewerOptions {
  enabled: boolean;
  roomId: string;
  wsRef: MutableRefObject<WebSocket | null>;
  lastRttMsRef: MutableRefObject<number>;
  onFrame: (frame: HandStateFrame) => void;
  onTelemetry: Dispatch<SetStateAction<TelemetryStats>>;
  onCoachTip: Dispatch<SetStateAction<CoachTip | null>>;
  onConnectedChange: Dispatch<SetStateAction<boolean>>;
}

function useWsViewerChannel(opts: WsViewerOptions): void {
  const {
    enabled,
    roomId,
    wsRef,
    lastRttMsRef,
    onFrame,
    onTelemetry,
    onCoachTip,
    onConnectedChange,
  } = opts;

  useEffect(() => {
    if (!enabled) {
      onConnectedChange(false);
      return undefined;
    }

    let disposed = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    const handleMessage = (rawData: string) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawData) as Record<string, unknown>;
      } catch {
        return;
      }

      if (parsed.type === "hand_frame") {
        onFrame(parsed as unknown as HandStateFrame);
      } else if (parsed.type === "telemetry_stats") {
        const stats = parsed as unknown as TelemetryStatsMessage;
        onTelemetry({
          fps: stats.fps,
          rttMs: stats.rttMs > 0 ? stats.rttMs : lastRttMsRef.current,
          uplinkKbps: stats.uplinkKbps,
          downlinkKbps: stats.downlinkKbps,
          dropRate: stats.dropRate,
          activeSource: stats.activeSource,
          roomId: stats.roomId,
        });
      } else if (parsed.type === "control_cmd") {
        const cmd = parsed as unknown as ControlCommand;
        if (cmd.cmd === "PONG" && typeof cmd.payload.clientTs === "number") {
          lastRttMsRef.current = Number(
            Math.max(0, Date.now() - cmd.payload.clientTs).toFixed(1)
          );
          onTelemetry((prev) => ({ ...prev, rttMs: lastRttMsRef.current }));
        } else if (
          cmd.cmd === "REALTIME_COACH_TIP" &&
          typeof cmd.payload.text === "string"
        ) {
          onCoachTip({
            level: cmd.payload.level === "warn" ? "warn" : "info",
            text: cmd.payload.text,
            speak: Boolean(cmd.payload.speak),
          });
        }
      }
    };

    const connect = () => {
      if (disposed) return;
      let socket: WebSocket;
      try {
        socket = new WebSocket(buildViewerWsUrl(roomId));
      } catch {
        reconnectTimer = window.setTimeout(connect, WS_RECONNECT_MS);
        return;
      }
      wsRef.current = socket;

      socket.onopen = () => {
        if (disposed) {
          socket.close();
          return;
        }
        onConnectedChange(true);
        onTelemetry((prev) => ({ ...prev, roomId }));
        pingTimer = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            const pingCmd: ControlCommand = {
              v: 1,
              type: "control_cmd",
              cmd: "PING",
              ts: Date.now(),
              payload: {
                clientTs: Date.now(),
                lastRttMs: lastRttMsRef.current,
              },
            };
            socket.send(JSON.stringify(pingCmd));
          }
        }, WS_PING_INTERVAL_MS);
      };

      socket.onmessage = (event) => {
        if (typeof event.data === "string") handleMessage(event.data);
      };
      socket.onerror = () => socket.close();
      socket.onclose = () => {
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (wsRef.current === socket) wsRef.current = null;
        onConnectedChange(false);
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, WS_RECONNECT_MS);
        }
      };
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pingTimer !== null) window.clearInterval(pingTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [
    enabled,
    lastRttMsRef,
    onCoachTip,
    onConnectedChange,
    onFrame,
    onTelemetry,
    roomId,
    wsRef,
  ]);
}

function useLocalMockLoop(
  enabled: boolean,
  pattern: MockPattern,
  handedness: Handedness,
  seqRef: MutableRefObject<number>,
  onFrame: (frame: HandStateFrame) => void
): void {
  useEffect(() => {
    if (!enabled) return undefined;
    const startMs = performance.now();
    const timer = window.setInterval(() => {
      const elapsedSec = (performance.now() - startMs) / 1000;
      const angles15 = generateMockPatternAngles(pattern, elapsedSec);
      const sway = 0.06 * Math.sin(elapsedSec * 1.4);
      onFrame({
        v: 1,
        type: "hand_frame",
        ts: Date.now(),
        seq: seqRef.current++,
        sessionId: null,
        source: "mock_glove",
        handedness,
        confidence: 0.98,
        angles15,
        palmQuat: [0, 0, Math.sin(sway / 2), Math.cos(sway / 2)],
        wristPos: [0, 0, 0],
        landmarks21: null,
        tension5: angles15.map((f) =>
          Number(((f[0] + f[1] + f[2]) / 45).toFixed(2))
        ) as [number, number, number, number, number],
        imu: { acc: [0, 9.81, 0], gyro: [0, 0, 0] },
      });
    }, 33);
    return () => window.clearInterval(timer);
  }, [enabled, handedness, onFrame, pattern, seqRef]);
}

export function useFrameSource(
  preferredHandedness: Handedness,
  options: FrameSourceOptions = {}
): UseFrameSourceResult {
  const enableWebSocket = options.enableWebSocket ?? true;
  const androidDetected = isAndroidHostAvailable();

  useEffect(() => {
    webLog.info(
      `frameSource init androidHost=${androidDetected} webSocket=${enableWebSocket} ` +
        `mode=${androidDetected ? "bridge" : enableWebSocket ? "ws" : "local"}`
    );
  }, [androidDetected, enableWebSocket]);
  const [roomId, setRoomId] = useState<string>(resolveInitialRoomId);
  const [wsConnected, setWsConnected] = useState(false);
  const [localMockEnabled, setLocalMockEnabled] = useState(false);
  const [localMockPattern, setLocalMockPattern] = useState<MockPattern>("wave");
  const [bridgeState, setBridgeState] = useState<BridgeConnectionState | null>(
    null
  );
  const [coachTip, setCoachTip] = useState<CoachTip | null>(null);
  const [latestFrame, setLatestFrame] = useState<HandStateFrame | null>(null);
  const [recordedFrameCount, setRecordedFrameCount] = useState(0);
  const [telemetry, setTelemetry] = useState<TelemetryStats>(() => ({
    fps: 0,
    rttMs: 0,
    uplinkKbps: 0,
    downlinkKbps: 0,
    dropRate: 0,
    activeSource: "disconnected",
    roomId: resolveInitialRoomId(),
  }));

  const liveFrameRef = useRef<HandStateFrame>(
    createDefaultFrame(preferredHandedness)
  );
  const historyRef = useRef<HandStateFrame[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const dirtyUiRef = useRef(false);
  const localFpsCountRef = useRef(0);
  const localFpsStampRef = useRef(performance.now());
  const mockSeqRef = useRef(1);
  const lastRttMsRef = useRef(0);
  const frameListenersRef = useRef(new Set<FrameListener>());
  const frameCountRef = useRef(0);
  const frameStatsStampRef = useRef(0);
  const frameAgeMaxRef = useRef(0);

  const isStandaloneBridge =
    androidDetected && (bridgeState === null || bridgeState.mode === "standalone");

  /** 首帧与之后每 5 秒输出一行帧流统计（含窗口内最大帧龄），便于真机确认数据是否及时到达。 */
  const logFrameStats = useCallback((frame: HandStateFrame) => {
    frameCountRef.current += 1;
    const now = performance.now();
    const first = frameCountRef.current === 1;
    const ageMs = Math.max(0, Date.now() - frame.ts);
    const maxAgeMs = Math.max(frameAgeMaxRef.current, ageMs);
    frameAgeMaxRef.current = maxAgeMs;
    if (!first && now - frameStatsStampRef.current < FRAME_STATS_INTERVAL_MS) return;
    frameStatsStampRef.current = now;
    frameAgeMaxRef.current = 0;
    const [a0, a1] = frame.angles15[2];
    webLog.info(
      `frame #${frameCountRef.current} src=${frame.source} seq=${frame.seq} ` +
        `conf=${frame.confidence.toFixed(2)} hand=${frame.handedness} ` +
        `middle=[${a0.toFixed(0)},${a1.toFixed(0)}] lm=${frame.landmarks21 ? "yes" : "none"} ` +
        `session=${frame.sessionId ?? "null"} ageMs=${ageMs} maxAgeMs=${maxAgeMs}`
    );
  }, []);

  const ingestFrame = useCallback(
    (frame: HandStateFrame, record = true) => {
      liveFrameRef.current = frame;
      dirtyUiRef.current = true;
      localFpsCountRef.current += 1;
      frameListenersRef.current.forEach((listener) => listener(frame));
      logFrameStats(frame);
      if (record) {
        const buf = historyRef.current;
        buf.push(frame);
        if (buf.length > MAX_LOCAL_HISTORY) {
          buf.splice(0, buf.length - MAX_LOCAL_HISTORY);
        }
      }
    },
    [logFrameStats]
  );

  const subscribe = useCallback((listener: FrameListener) => {
    frameListenersRef.current.add(listener);
    return () => {
      frameListenersRef.current.delete(listener);
    };
  }, []);

  const recordIncomingFrame = useCallback(
    (frame: HandStateFrame) => ingestFrame(frame, true),
    [ingestFrame]
  );

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (dirtyUiRef.current) {
        dirtyUiRef.current = false;
        setLatestFrame(liveFrameRef.current);
        setRecordedFrameCount(historyRef.current.length);
      }
      const now = performance.now();
      const elapsedSec = (now - localFpsStampRef.current) / 1000;
      if (elapsedSec >= 1.0) {
        const measuredFps = Number(
          (localFpsCountRef.current / elapsedSec).toFixed(1)
        );
        localFpsCountRef.current = 0;
        localFpsStampRef.current = now;
        if (localMockEnabled || isStandaloneBridge) {
          setTelemetry((prev) => ({
            ...prev,
            fps: measuredFps,
            rttMs: isStandaloneBridge ? 1.5 : 0,
            activeSource: localMockEnabled
              ? "local_mock"
              : liveFrameRef.current.source,
            roomId: isStandaloneBridge ? "STANDALONE" : prev.roomId,
          }));
        }
      }
    }, UI_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [isStandaloneBridge, localMockEnabled]);

  useEffect(() => {
    return registerAndroidBridge({
      onHandFrame: (frame) => {
        if (!localMockEnabled) ingestFrame(frame, true);
      },
      onConnectionState: (state) => {
        setBridgeState(state);
        if (state.roomId) setRoomId(state.roomId);
      },
      onCoachTip: (tip) => setCoachTip(tip),
    });
  }, [ingestFrame, localMockEnabled]);

  useWsViewerChannel({
    enabled: enableWebSocket && !isStandaloneBridge && !localMockEnabled,
    roomId,
    wsRef,
    lastRttMsRef,
    onFrame: recordIncomingFrame,
    onTelemetry: setTelemetry,
    onCoachTip: setCoachTip,
    onConnectedChange: setWsConnected,
  });

  useLocalMockLoop(
    localMockEnabled,
    localMockPattern,
    preferredHandedness,
    mockSeqRef,
    recordIncomingFrame
  );

  const sendCommand = useCallback(
    (cmd: ControlCommand["cmd"], payload: Record<string, unknown> = {}) => {
      const socket = wsRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) return false;
      const message: ControlCommand = {
        v: 1,
        type: "control_cmd",
        cmd,
        ts: Date.now(),
        payload,
      };
      socket.send(JSON.stringify(message));
      return true;
    },
    []
  );

  const clearHistory = useCallback(() => {
    historyRef.current = [];
    setRecordedFrameCount(0);
  }, []);

  const loadHistoryFrames = useCallback((frames: HandStateFrame[]) => {
    historyRef.current = frames.slice(-MAX_LOCAL_HISTORY);
    setRecordedFrameCount(historyRef.current.length);
  }, []);

  const pushManualFrame = useCallback(
    (angles15: Angles15, handedness: Handedness) => {
      ingestFrame(
        {
          v: 1,
          type: "hand_frame",
          ts: Date.now(),
          seq: mockSeqRef.current++,
          sessionId: null,
          source: "mock_glove",
          handedness,
          confidence: 1.0,
          angles15,
          palmQuat: [0, 0, 0, 1],
          wristPos: [0, 0, 0],
          landmarks21: null,
          tension5: null,
          imu: null,
        },
        false
      );
    },
    [ingestFrame]
  );

  const transportMode: TransportMode = localMockEnabled
    ? "local_mock"
    : isStandaloneBridge
      ? "bridge"
      : wsConnected
        ? "ws"
        : "idle";

  return {
    transportMode,
    isAndroidHost: androidDetected,
    wsConnected,
    roomId,
    latestFrame,
    telemetry,
    bridgeState,
    coachTip,
    localMockEnabled,
    localMockPattern,
    recordedFrameCount,
    liveFrameRef,
    historyRef,
    setRoomId,
    setLocalMockEnabled,
    setLocalMockPattern,
    sendCommand,
    clearHistory,
    loadHistoryFrames,
    pushManualFrame,
    subscribe,
  };
}
