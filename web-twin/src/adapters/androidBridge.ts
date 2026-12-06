/**
 * Android WebView JS Bridge adapter (01-architecture-and-protocol.md §5).
 *
 * Exposes `window.__HANDREHAB_BRIDGE__` for Android -> Web push callbacks and
 * wraps `window.AndroidHost` for safe Web -> Android native calls.
 */

import type {
  BridgeConnectionState,
  CoachTip,
  HandStateFrame,
} from "../types/protocol";
import { webLog } from "./webLog";

export type CameraFacingWire = "rear" | "front";
export type DataSourceWire = "vision" | "mock_glove" | "ble_glove";

/** `window.AndroidHost`（§5.2）。方法名与协议保持一致，未实现的宿主能力保持可选。 */
export interface AndroidHostApi {
  setCaptureActive?: (active: boolean) => void;
  setCameraPreviewVisible?: (visible: boolean) => void;
  switchCamera?: (facing: CameraFacingWire) => void;
  setDataSource?: (source: DataSourceWire) => void;
  connectBackend?: (serverUrl: string, roomId: string) => void;
  disconnectSync?: () => void;
  openQrScanner?: () => void;
  speak?: (text: string) => void;
  stopSpeak?: () => void;
  startListening?: () => void;
  stopListening?: () => void;
}

export interface NativeVoiceEvent {
  state: "listening" | "partial" | "result" | "error" | "ended";
  text?: string;
  error?: string;
}

export interface HandRehabBridgeApi {
  onHandFrame: (frameOrJson: HandStateFrame | string) => void;
  onConnectionState: (stateOrJson: BridgeConnectionState | string) => void;
  onCoachTip: (tipOrJson: CoachTip | string) => void;
  onVoiceInput?: (eventOrJson: NativeVoiceEvent | string) => void;
}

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
  };

  return () => {
    webLog.info("bridge unregistered");
    delete window.__HANDREHAB_BRIDGE__;
  };
}

export const androidHostActions = {
  /** 仅在进入 P02/P03 采集页面时开启，回到静态页必须关闭以省电。 */
  setCaptureActive(active: boolean): boolean {
    return callHost("setCaptureActive", active);
  },
  setCameraPreviewVisible(visible: boolean): boolean {
    return callHost("setCameraPreviewVisible", visible);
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
  speak(text: string): boolean {
    return callHost("speak", text);
  },
  stopSpeak(): boolean {
    return callHost("stopSpeak");
  },
  startListening(): boolean {
    return callHost("startListening");
  },
  stopListening(): boolean {
    return callHost("stopListening");
  },
};

/** 调用宿主方法并记录日志；宿主或方法不存在时返回 false。 */
function callHost<K extends keyof AndroidHostApi>(
  method: K,
  ...args: Parameters<NonNullable<AndroidHostApi[K]>>
): boolean {
  const host = window.AndroidHost;
  const fn = host?.[method] as ((...a: unknown[]) => void) | undefined;
  if (!host || typeof fn !== "function") {
    webLog.warn(`AndroidHost.${method} unavailable`, args);
    return false;
  }
  webLog.info(`AndroidHost.${method}`, args);
  fn.apply(host, args);
  return true;
}
