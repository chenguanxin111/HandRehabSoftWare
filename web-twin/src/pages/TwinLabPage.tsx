/**
 * M1 数字孪生实验室（开发期工具）：完整保留 DebugDrawer、PairingModal、ReplayBar、
 * WebSocket 大屏订阅与本地演示流。M2 起不再作为默认主视图，仅经首页 `ⓘ` 弹窗进入。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";

import { androidHostActions } from "../adapters/androidBridge";
import { createDefaultFrame, useFrameSource } from "../adapters/frameSource";
import { DebugDrawer } from "../components/DebugDrawer";
import { PairingModal } from "../components/PairingModal";
import { ReplayBar } from "../components/ReplayBar";
import { TopStatusBar } from "../components/TopStatusBar";
import type {
  Angles15,
  FingerStatus,
  Handedness,
  HandStateFrame,
} from "../types/protocol";
import { FINGER_NAMES_ZH, type MockPattern } from "../twin/handKinematics";
import { TwinSceneCanvas } from "../twin/TwinSceneCanvas";
import { useGhostTargetAngles } from "../twin/useGhostTargetAngles";

type FingerStatusTuple = [
  FingerStatus,
  FingerStatus,
  FingerStatus,
  FingerStatus,
  FingerStatus,
];

const INITIAL_STATUS: FingerStatusTuple = [
  "green",
  "green",
  "green",
  "green",
  "green",
];

export function TwinLabPage({ onExit }: { onExit: () => void }) {
  const [handedness, setHandedness] = useState<Handedness>("right");
  const [fingerStatus, setFingerStatus] =
    useState<FingerStatusTuple>(INITIAL_STATUS);
  const [ghostVisible, setGhostVisible] = useState(false);
  const [ghostPattern, setGhostPattern] = useState<MockPattern>("pinch");
  const [pairingOpen, setPairingOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [replayActive, setReplayActive] = useState(false);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [replayIndex, setReplayIndex] = useState(0);
  const [replaySpeed, setReplaySpeed] = useState(1);

  const source = useFrameSource(handedness);
  const displayFrameRef = useRef<HandStateFrame>(createDefaultFrame(handedness));
  const ghostTargetAngles = useGhostTargetAngles(ghostVisible, ghostPattern);

  // 实验室内同样开启摄像头采集，退出时暂停
  useEffect(() => {
    androidHostActions.setCaptureActive(true);
    return () => {
      androidHostActions.setCaptureActive(false);
    };
  }, []);

  useEffect(() => {
    if (replayActive) return undefined;
    let rafId = 0;
    const tick = () => {
      displayFrameRef.current = source.liveFrameRef.current;
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [replayActive, source.liveFrameRef]);

  useEffect(() => {
    if (!replayActive) return;
    const frames = source.historyRef.current;
    if (frames.length === 0) return;
    const idx = Math.max(0, Math.min(replayIndex, frames.length - 1));
    displayFrameRef.current = frames[idx];
  }, [replayActive, replayIndex, source.historyRef, source.recordedFrameCount]);

  useEffect(() => {
    if (!replayActive || !replayPlaying) return undefined;
    const stepMs = Math.max(12, Math.round(33 / replaySpeed));
    const timer = window.setInterval(() => {
      const total = source.historyRef.current.length;
      if (total <= 1) {
        setReplayPlaying(false);
        return;
      }
      setReplayIndex((prev) => (prev + 1 >= total ? 0 : prev + 1));
    }, stepMs);
    return () => window.clearInterval(timer);
  }, [replayActive, replayPlaying, replaySpeed, source.historyRef]);

  const handleFingerStatusChange = useCallback(
    (fingerIdx: number, status: FingerStatus) => {
      setFingerStatus((prev) => {
        const next: FingerStatusTuple = [...prev] as FingerStatusTuple;
        next[fingerIdx] = status;
        return next;
      });
    },
    []
  );

  const handleManualAnglesChange = useCallback(
    (nextAngles: Angles15) => {
      if (replayActive) setReplayActive(false);
      if (source.localMockEnabled) source.setLocalMockEnabled(false);
      source.pushManualFrame(nextAngles, handedness);
      displayFrameRef.current = source.liveFrameRef.current;
    },
    [handedness, replayActive, source]
  );

  const handleLoadServerReplay = useCallback(
    (frames: HandStateFrame[]) => {
      source.setLocalMockEnabled(false);
      source.loadHistoryFrames(frames);
      setReplayIndex(0);
      setReplayActive(true);
      setReplayPlaying(true);
    },
    [source]
  );

  const activeFrame =
    replayActive && source.historyRef.current.length > 0
      ? source.historyRef.current[
          Math.min(replayIndex, source.historyRef.current.length - 1)
        ]
      : source.latestFrame ?? displayFrameRef.current;

  const effectiveHandedness: Handedness =
    activeFrame.handedness === "left" || activeFrame.handedness === "right"
      ? source.localMockEnabled || replayActive
        ? activeFrame.handedness
        : handedness
      : handedness;

  return (
    <div className="app-shell">
      <div className="lab-strip">
        <span>开发者实验室</span>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onExit}>
          <ArrowLeft size={13} />
          返回首页
        </button>
      </div>

      <TopStatusBar
        transportMode={source.transportMode}
        wsConnected={source.wsConnected}
        roomId={source.roomId}
        latestFrame={source.latestFrame}
        telemetry={source.telemetry}
        replayActive={replayActive}
        drawerOpen={drawerOpen}
        localMockEnabled={source.localMockEnabled}
        onOpenPairing={() => setPairingOpen(true)}
        onToggleLocalMock={() => {
          setReplayActive(false);
          source.setLocalMockEnabled(!source.localMockEnabled);
        }}
        onToggleDrawer={() => setDrawerOpen((v) => !v)}
      />

      <main className="workspace-main">
        <section className="stage-panel" aria-label="3D 数字孪生主舞台">
          <TwinSceneCanvas
            frameRef={displayFrameRef}
            handedness={effectiveHandedness}
            fingerStatus={fingerStatus}
            ghostVisible={ghostVisible}
            ghostTargetAngles={ghostTargetAngles}
          />

          {/* Compact floating angle summary strip */}
          <div className="stage-hud-overlay">
            <div className="hud-glass-card">
              {FINGER_NAMES_ZH.map((name, idx) => {
                const [a0, a1, a2] = activeFrame.angles15[idx];
                const avg = Math.round((a0 + a1 + a2) / 3);
                return (
                  <div
                    key={name}
                    className={`finger-metric status-${fingerStatus[idx]}`}
                  >
                    <span className="fm-name">{name}</span>
                    <strong className="fm-val">{avg}°</strong>
                  </div>
                );
              })}
            </div>

            {source.coachTip && (
              <div className={`coach-banner level-${source.coachTip.level}`}>
                {source.coachTip.text}
              </div>
            )}
          </div>
        </section>

        {drawerOpen && (
          <DebugDrawer
            angles15={activeFrame.angles15}
            handedness={handedness}
            fingerStatus={fingerStatus}
            ghostVisible={ghostVisible}
            ghostPattern={ghostPattern}
            localMockEnabled={source.localMockEnabled}
            localMockPattern={source.localMockPattern}
            onClose={() => setDrawerOpen(false)}
            onAnglesChange={handleManualAnglesChange}
            onHandednessChange={setHandedness}
            onFingerStatusChange={handleFingerStatusChange}
            onGhostVisibleChange={setGhostVisible}
            onGhostPatternChange={setGhostPattern}
            onLocalMockToggle={(enabled) => {
              if (enabled) setReplayActive(false);
              source.setLocalMockEnabled(enabled);
            }}
            onLocalMockPatternChange={source.setLocalMockPattern}
          />
        )}
      </main>

      <ReplayBar
        frameCount={source.recordedFrameCount}
        replayActive={replayActive}
        replayPlaying={replayPlaying}
        replayIndex={replayIndex}
        replaySpeed={replaySpeed}
        onToggleReplayMode={(active) => {
          setReplayActive(active);
          if (!active) {
            setReplayPlaying(false);
          } else {
            setReplayIndex(Math.max(0, source.recordedFrameCount - 1));
          }
        }}
        onTogglePlay={() => setReplayPlaying((p) => !p)}
        onSeek={(idx) => {
          setReplayPlaying(false);
          setReplayIndex(idx);
        }}
        onSpeedChange={setReplaySpeed}
        onClearHistory={() => {
          setReplayActive(false);
          setReplayPlaying(false);
          setReplayIndex(0);
          source.clearHistory();
        }}
        onLoadServerReplay={handleLoadServerReplay}
      />

      <PairingModal
        open={pairingOpen}
        currentRoomId={source.roomId}
        onClose={() => setPairingOpen(false)}
        onSelectRoom={(nextRoom) => {
          source.setLocalMockEnabled(false);
          setReplayActive(false);
          source.setRoomId(nextRoom);
        }}
      />
    </div>
  );
}
