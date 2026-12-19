/**
 * Android WebView JS Bridge adapter (01-architecture-and-protocol.md §5).
 *
 * Exposes `window.__HANDREHAB_BRIDGE__` for Android -> Web push callbacks and
 * wraps `window.AndroidHost` for safe Web -> Android native calls.
 *
 * Voice callbacks (recording + TTS state) are kept separate from the hand-frame
 * pipeline: they survive bridge re-registration and are always delivered immediately.
 */

import type {
  BridgeConnectionState,
  CoachTip,
  HandStateFrame,
} from "../types/protocol";
import { webLog } from "./webLog";

export type CameraFacingWire = "rear" | "front";
export type DataSourceWire = "vision" | "mock_glove" | "ble_glove";
export type OrientationModeWire = "auto" | "portrait" | "landscape";

/** `AndroidHost.startAudioRecord()` 的同步返回值。 */
export type StartAudioRecordStatus = "ok" | "pending_permission" | "busy";

export type NativeTtsState = "start" | "done" | "error";

/** `window.AndroidHost`（§5.2）。方法名与协议保持一致，未实现的宿主能力保持可选。 */
export interface AndroidHostApi {
  startRealtimeVoice?: (url: string, token: string, clientId: string) => string;
  sendRealtimeEvent?: (clientId: string, data: string) => void;
  stopRealtimeVoice?: (clientId: string) => void;
  setCaptureActive?: (active: boolean) => void;
  setCameraPreviewVisible?: (visible: boolean) => void;
  setCameraPreviewRect?: (left: number, top: number, width: number, height: number) => void;
  setOrientationMode?: (mode: OrientationModeWire) => void;
  switchCamera?: (facing: CameraFacingWire) => void;
  setDataSource?: (source: DataSourceWire) => void;
  connectBackend?: (serverUrl: string, roomId: string) => void;
  disconnectSync?: () => void;
  openQrScanner?: () => void;
  /** 原生同步返回 false 表示系统 TTS 引擎不可用；旧宿主返回 void 视为已受理。 */
  speak?: (text: string) => boolean | void;
  stopSpeak?: () => void;
  /** `holdMode=true` 为按住说话：不静音自动停录，由用户松手结束。 */
  startAudioRecord?: (holdMode?: boolean) => StartAudioRecordStatus;
  stopAudioRecord?: () => string;
  cancelAudioRecord?: () => string;
  /** Phase C：开启/停止 P02 常开免提 VAD 监听与防回声静音门控。 */
  startHandsFreeListening?: () => StartAudioRecordStatus;
  stopHandsFreeListening?: () => string;
  setHandsFreeMuted?: (muted: boolean) => string;
}

export interface HandRehabBridgeApi {
  onHandFrame: (frameOrJson: HandStateFrame | string) => void;
  onConnectionState: (stateOrJson: BridgeConnectionState | string) => void;
  onCoachTip: (tipOrJson: CoachTip | string) => void;
  onAudioRecordStarted: () => void;
  onAudioRms: (rms: number | string) => void;
  onAudioRecorded: (base64Wav: string) => void;
  onAudioRecordCancelled: () => void;
  onAudioRecordNoSpeech: () => void;
  onHandsFreeSpeechStart: () => void;
  onHandsFreeUtterance: (base64Wav: string) => void;
  onAudioRecordError: (reason: string) => void;
  onTtsState: (state: string) => void;
}

/** 原生 -> 网页的语音回调处理器，由 voiceBridge 注册。 */
export interface BridgeVoiceHandlers {
  onAudioRecordStarted: () => void;
  onAudioRms: (rms: number) => void;
  onAudioRecorded: (base64Wav: string) => void;
  onAudioRecordCancelled: () => void;
  onAudioRecordNoSpeech: () => void;
  onHandsFreeSpeechStart?: () => void;
  onHandsFreeUtterance?: (base64Wav: string) => void;
  onAudioRecordError: (reason: string) => void;
  onTtsState: (state: NativeTtsState) => void;
}

type VoiceHooks = Pick<
  HandRehabBridgeApi,
  | "onAudioRecordStarted"
  | "onAudioRms"
  | "onAudioRecorded"
  | "onAudioRecordCancelled"
  | "onAudioRecordNoSpeech"
  | "onHandsFreeSpeechStart"
  | "onHandsFreeUtterance"
  | "onAudioRecordError"
  | "onTtsState"
>;

declare global {
  interface Window {
    AndroidHost?: AndroidHostApi;
    __HANDREHAB_BRIDGE__?: HandRehabBridgeApi;
  }
}

export interface BridgeHandlers {
  onHandFrame: (frame: HandStateFrame) => void;
  onConnectionState: (state: BridgeConnectionState) => void;
  onCoachTip: (tip: CoachTip) => void;
}

let voiceHandlers: BridgeVoiceHandlers | null = null;

export function isAndroidHostAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.AndroidHost === "object" && window.AndroidHost !== null;
}

function parseMaybeJson<T>(input: T | string): T | null {
  if (typeof input === "string") {
    try {
      return JSON.parse(input) as T;
    } catch {
      return null;
    }
  }
  return input && typeof input === "object" ? input : null;
}

/** 原生传入的字符串实参可能是 JSON 引号字符串（含转义）或裸字符串。 */
function parseBridgeString(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "string") return parsed;
  } catch {
    // 裸字符串，原样返回
  }
  return raw;
}

function isNativeTtsState(value: string): value is NativeTtsState {
  return value === "start" || value === "done" || value === "error";
}

function createVoiceHooks(): VoiceHooks {
  return {
    onAudioRecordStarted: () => voiceHandlers?.onAudioRecordStarted(),
    onAudioRms: (rms) => {
      const value = typeof rms === "number" ? rms : Number(parseBridgeString(rms));
      if (Number.isFinite(value)) voiceHandlers?.onAudioRms(value);
    },
    onAudioRecorded: (base64Wav) => {
      const wav = parseBridgeString(base64Wav);
      if (wav) voiceHandlers?.onAudioRecorded(wav);
    },
    onAudioRecordCancelled: () => voiceHandlers?.onAudioRecordCancelled(),
    onAudioRecordNoSpeech: () => voiceHandlers?.onAudioRecordNoSpeech(),
    onHandsFreeSpeechStart: () => voiceHandlers?.onHandsFreeSpeechStart?.(),
    onHandsFreeUtterance: (base64Wav) => {
      const wav = parseBridgeString(base64Wav);
      if (wav) voiceHandlers?.onHandsFreeUtterance?.(wav);
    },
    onAudioRecordError: (reason) => voiceHandlers?.onAudioRecordError(parseBridgeString(reason)),
    onTtsState: (state) => {
      const parsed = parseBridgeString(state);
      if (isNativeTtsState(parsed)) voiceHandlers?.onTtsState(parsed);
    },
  };
}

/** 保证当前桥接对象带有语音钩子；帧通道尚未注册时先建一个仅含语音钩子的对象。 */
function ensureVoiceBridgeHooks(): void {
  if (typeof window === "undefined") return;
  if (window.__HANDREHAB_BRIDGE__) {
    Object.assign(window.__HANDREHAB_BRIDGE__, createVoiceHooks());
    return;
  }
  window.__HANDREHAB_BRIDGE__ = {
    onHandFrame: () => {},
    onConnectionState: () => {},
    onCoachTip: () => {},
    ...createVoiceHooks(),
  };
}

/** 注册原生语音回调（录音与 TTS 状态）；传 null 注销。 */
export function setBridgeVoiceHandlers(handlers: BridgeVoiceHandlers | null): void {
  voiceHandlers = handlers;
  if (handlers) ensureVoiceBridgeHooks();
}

/**
 * Registers global `window.__HANDREHAB_BRIDGE__` hooks and returns an unregister
 * cleanup callback.
 */
export function registerAndroidBridge(handlers: BridgeHandlers): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  webLog.info("bridge registered: window.__HANDREHAB_BRIDGE__");
  window.__HANDREHAB_BRIDGE__ = {
    onHandFrame: (frameOrJson) => {
      const parsed = parseMaybeJson<HandStateFrame>(frameOrJson);
      if (parsed && parsed.type === "hand_frame" && Array.isArray(parsed.angles15)) {
        handlers.onHandFrame(parsed);
      } else {
        webLog.warn("bridge.onHandFrame rejected malformed payload");
      }
    },
    onConnectionState: (stateOrJson) => {
      const parsed = parseMaybeJson<BridgeConnectionState>(stateOrJson);
      if (parsed) {
        webLog.info("bridge.onConnectionState", parsed);
        handlers.onConnectionState(parsed);
      } else {
        webLog.warn("bridge.onConnectionState rejected malformed payload");
      }
    },
    onCoachTip: (tipOrJson) => {
      const parsed = parseMaybeJson<CoachTip>(tipOrJson);
      if (parsed && typeof parsed.text === "string") {
        webLog.info("bridge.onCoachTip", parsed);
        handlers.onCoachTip(parsed);
      } else {
        webLog.warn("bridge.onCoachTip rejected malformed payload");
      }
    },
    ...createVoiceHooks(),
  };

  return () => {
    webLog.info("bridge unregistered");
    delete window.__HANDREHAB_BRIDGE__;
    // 语音通道独立于帧通道：仍有语音会话在用时保留仅含语音钩子的桥接对象
    if (voiceHandlers) ensureVoiceBridgeHooks();
  };
}

/** 调用宿主方法并返回其同步返回值；宿主或方法不存在时返回 null。 */
function callHostValue<K extends keyof AndroidHostApi>(
  method: K,
  ...args: Parameters<NonNullable<AndroidHostApi[K]>>
): unknown {
  const host = window.AndroidHost;
  const fn = host?.[method] as ((...a: unknown[]) => unknown) | undefined;
  if (!host || typeof fn !== "function") {
    webLog.warn(`AndroidHost.${method} unavailable`, args);
    return null;
  }
  webLog.info(`AndroidHost.${method}`, args);
  return fn.apply(host, args);
}

export const androidHostActions = {
  /** 仅在进入 P02/P03 采集页面时开启，回到静态页必须关闭以省电。 */
  setCaptureActive(active: boolean): boolean {
    return callHost("setCaptureActive", active);
  },
  setCameraPreviewVisible(visible: boolean): boolean {
    return callHost("setCameraPreviewVisible", visible);
  },
  setCameraPreviewRect(left: number, top: number, width: number, height: number): boolean {
    return callHost("setCameraPreviewRect", left, top, width, height);
  },
  clearCameraPreviewRect(): boolean {
    return callHost("setCameraPreviewRect", 0, 0, 0, 0);
  },
  setOrientationMode(mode: OrientationModeWire): boolean {
    return callHost("setOrientationMode", mode);
  },
  switchCamera(facing: CameraFacingWire): boolean {
    return callHost("switchCamera", facing);
  },
  setDataSource(source: DataSourceWire): boolean {
    return callHost("setDataSource", source);
  },
  connectBackend(serverUrl: string, roomId: string): boolean {
    return callHost("connectBackend", serverUrl, roomId);
  },
  openQrScanner(): boolean {
    return callHost("openQrScanner");
  },
  disconnectSync(): boolean {
    return callHost("disconnectSync");
  },
  /** 原生系统 TTS；引擎不可用时返回 false，由调用方降级。 */
  speak(text: string): boolean {
    const result = callHostValue("speak", text);
    return result !== null && result !== false;
  },
  stopSpeak(): boolean {
    return callHost("stopSpeak");
  },
  startAudioRecord(holdMode = false): StartAudioRecordStatus | null {
    const status = callHostValue("startAudioRecord", holdMode);
    return status === "ok" || status === "pending_permission" || status === "busy"
      ? status
      : null;
  },
  stopAudioRecord(): void {
    callHost("stopAudioRecord");
  },
  cancelAudioRecord(): void {
    callHost("cancelAudioRecord");
  },
  startHandsFreeListening(): StartAudioRecordStatus | null {
    const status = callHostValue("startHandsFreeListening");
    return status === "ok" || status === "pending_permission" || status === "busy"
      ? status
      : null;
  },
  stopHandsFreeListening(): void {
    callHost("stopHandsFreeListening");
  },
  setHandsFreeMuted(muted: boolean): void {
    callHost("setHandsFreeMuted", muted);
  },
};

/** 调用宿主方法并记录日志；宿主或方法不存在时返回 false。 */
function callHost<K extends keyof AndroidHostApi>(
  method: K,
  ...args: Parameters<NonNullable<AndroidHostApi[K]>>
): boolean {
  return callHostValue(method, ...args) !== null;
}
