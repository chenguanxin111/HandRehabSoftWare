/**
 * Streamlined top navigation bar with honest data-source disclosure and
 * compact live telemetry.
 */

import {
  QrCode,
  SlidersHorizontal,
  Sparkles,
  Wifi,
  WifiOff,
} from "lucide-react";

import type { HandStateFrame, TelemetryStats } from "../types/protocol";
import type { TransportMode } from "../adapters/frameSource";

export interface TopStatusBarProps {
  transportMode: TransportMode;
  wsConnected: boolean;
  roomId: string;
  latestFrame: HandStateFrame | null;
  telemetry: TelemetryStats;
  replayActive: boolean;
  drawerOpen: boolean;
  localMockEnabled: boolean;
  onOpenPairing: () => void;
  onToggleLocalMock: () => void;
  onToggleDrawer: () => void;
}

interface SourceDisclosure {
  label: string;
  tone: "vision" | "mock" | "glove" | "idle";
  tooltip: string;
}

function buildSourceDisclosure(
  transportMode: TransportMode,
  latestFrame: HandStateFrame | null,
  replayActive: boolean
): SourceDisclosure {
  if (replayActive) {
    return {
      label: "动作回放模式",
      tone: "vision",
      tooltip: "当前正在回放已录制的 15-DOF 关节角度序列",
    };
  }
  if (transportMode === "local_mock") {
    return {
      label: "本地演示数据 · 非真实传感器",
      tone: "mock",
      tooltip: "浏览器本地生成的 mock_glove 仿真测试流",
    };
  }
  const src = latestFrame?.source;
  if (src === "vision_rear" || src === "vision_front") {
    return {
      label:
        src === "vision_rear"
          ? "视觉后置 · 无张力/IMU"
          : "视觉前置 · 无张力/IMU",
      tone: "vision",
      tooltip: "纯视觉模式：tension5 与 imu 通道严格置为 null",
    };
  }
  if (src === "mock_glove") {
    return {
      label: "仿真测试流 (mock_glove)",
      tone: "mock",
      tooltip: "来自测试发包器的仿真手套数据流",
    };
  }
  if (src === "ble_glove" || src === "fusion") {
    return {
      label: src === "fusion" ? "视触融合手套" : "BLE 绳驱手套",
      tone: "glove",
      tooltip: "已接入绳驱手套张力与手腕 IMU 通道",
    };
  }
  return {
    label: "等待采集端接入",
    tone: "idle",
    tooltip: "尚未收到手部数据帧，可点击「本地演示」或「扫码配对」",
  };
}

export function TopStatusBar({
  transportMode,
  wsConnected,
  roomId,
  latestFrame,
  telemetry,
  replayActive,
  drawerOpen,
  localMockEnabled,
  onOpenPairing,
  onToggleLocalMock,
  onToggleDrawer,
}: TopStatusBarProps) {
  const disclosure = buildSourceDisclosure(
    transportMode,
    latestFrame,
    replayActive
  );

  return (
    <header className="top-bar">
      <div className="top-left">
        <div className="brand-block">
          <div className="brand-dot" />
          <h1 className="brand-title">AI 绕指柔</h1>
        </div>
        <span
          className={`source-badge tone-${disclosure.tone}`}
          title={disclosure.tooltip}
        >
          <span className="status-led" />
          {disclosure.label}
        </span>
      </div>

      <div
        className="telemetry-unified"
        title={`上行 ${telemetry.uplinkKbps.toFixed(1)} KB/s · 丢帧 ${(telemetry.dropRate * 100).toFixed(1)}%`}
      >
        {wsConnected || transportMode === "bridge" ? (
          <Wifi size={13} className="accent-teal" />
        ) : (
          <WifiOff size={13} className="muted-icon" />
        )}
        <span className="tele-room">
          {transportMode === "bridge" ? "单机" : roomId}
        </span>
        <span className="tele-sep">·</span>
        <span>{telemetry.fps.toFixed(1)} Hz</span>
        <span className="tele-sep hide-xs">·</span>
        <span className="hide-xs">{telemetry.rttMs.toFixed(1)} ms</span>
      </div>

      <div className="top-actions">
        <button
          type="button"
          className={`btn btn-sm ${localMockEnabled ? "btn-warn" : "btn-ghost"}`}
          onClick={onToggleLocalMock}
        >
          <Sparkles size={14} />
          <span className="hide-xs">
            {localMockEnabled ? "停止演示" : "本地演示"}
          </span>
        </button>

        <button
          type="button"
          className="btn btn-sm btn-secondary"
          onClick={onOpenPairing}
        >
          <QrCode size={14} />
          <span className="hide-xs">扫码配对</span>
        </button>

        <button
          type="button"
          className={`btn btn-sm ${drawerOpen ? "btn-primary" : "btn-ghost"}`}
          onClick={onToggleDrawer}
        >
          <SlidersHorizontal size={14} />
          <span className="hide-xs">控制面板</span>
        </button>
      </div>
    </header>
  );
}
