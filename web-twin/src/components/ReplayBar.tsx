/**
 * Motion Replay Bar with scrubbing slider, playback speed controls,
 * live/replay toggle, and backend persisted session loader.
 */

import { useCallback, useEffect, useState } from "react";
import {
  CloudDownload,
  History,
  Pause,
  Play,
  Radio,
  Trash2,
} from "lucide-react";

import type {
  HandStateFrame,
  ReplayResponse,
  SessionSummary,
} from "../types/protocol";

export interface ReplayBarProps {
  frameCount: number;
  replayActive: boolean;
  replayPlaying: boolean;
  replayIndex: number;
  replaySpeed: number;
  onToggleReplayMode: (active: boolean) => void;
  onTogglePlay: () => void;
  onSeek: (index: number) => void;
  onSpeedChange: (speed: number) => void;
  onClearHistory: () => void;
  onLoadServerReplay: (frames: HandStateFrame[], label: string) => void;
}

const SPEED_OPTIONS = [0.25, 0.5, 1, 2] as const;

export function ReplayBar({
  frameCount,
  replayActive,
  replayPlaying,
  replayIndex,
  replaySpeed,
  onToggleReplayMode,
  onTogglePlay,
  onSeek,
  onSpeedChange,
  onClearHistory,
  onLoadServerReplay,
}: ReplayBarProps) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState("");
  const [loadingReplay, setLoadingReplay] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const refreshSessions = useCallback(async () => {
    try {
      const resp = await fetch("./api/sessions?limit=15");
      if (!resp.ok) return;
      const data = (await resp.json()) as SessionSummary[];
      setSessions(data);
      if (data.length > 0 && !selectedSessionId) {
        setSelectedSessionId(data[0].sessionId);
      }
    } catch {
      // Backend offline in standalone mode; silently ignore
    }
  }, [selectedSessionId]);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  const handleLoadSession = async () => {
    if (!selectedSessionId) return;
    setLoadingReplay(true);
    setStatusMsg(null);
    try {
      const resp = await fetch(
        `./api/sessions/${encodeURIComponent(selectedSessionId)}/replay`
      );
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as ReplayResponse;
      if (data.frames.length === 0) {
        setStatusMsg("该会话暂无录制帧");
      } else {
        onLoadServerReplay(data.frames, data.sessionId);
        setStatusMsg(`已加载 ${data.frames.length} 帧`);
      }
    } catch {
      setStatusMsg("加载云端回放失败");
    } finally {
      setLoadingReplay(false);
    }
  };

  const maxIndex = Math.max(0, frameCount - 1);
  const clampedIndex = Math.min(replayIndex, maxIndex);
  const hasFrames = frameCount > 0;

  return (
    <section className="replay-bar" aria-label="动作过程回放控制条">
      <div className="replay-left-controls">
        {replayActive ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => onToggleReplayMode(false)}
          >
            <Radio size={13} />
            返回实时
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!hasFrames}
            onClick={() => onToggleReplayMode(true)}
          >
            <History size={13} />
            进入回放 ({frameCount})
          </button>
        )}

        <button
          type="button"
          className="icon-btn"
          disabled={!hasFrames}
          onClick={() => {
            if (!replayActive) onToggleReplayMode(true);
            onTogglePlay();
          }}
          aria-label={replayPlaying ? "暂停回放" : "播放回放"}
        >
          {replayPlaying && replayActive ? (
            <Pause size={16} />
          ) : (
            <Play size={16} />
          )}
        </button>

        <div className="speed-group" aria-label="倍速选择">
          {SPEED_OPTIONS.map((sp) => (
            <button
              key={sp}
              type="button"
              className={`speed-btn ${replaySpeed === sp ? "active" : ""}`}
              onClick={() => onSpeedChange(sp)}
            >
              {sp}x
            </button>
          ))}
        </div>
      </div>

      <div className="replay-scrubber">
        <input
          type="range"
          min={0}
          max={maxIndex}
          value={replayActive ? clampedIndex : maxIndex}
          disabled={!hasFrames}
          onChange={(e) => {
            if (!replayActive) onToggleReplayMode(true);
            onSeek(Number(e.target.value));
          }}
          aria-label="回放时间轴"
        />
        <span className="frame-counter">
          {hasFrames
            ? `${(replayActive ? clampedIndex : maxIndex) + 1} / ${frameCount} 帧`
            : "暂无录制帧"}
        </span>
      </div>

      <div className="replay-right-controls">
        {sessions.length > 0 && (
          <div className="session-loader">
            <select
              className="select-input"
              value={selectedSessionId}
              onChange={(e) => setSelectedSessionId(e.target.value)}
              aria-label="选择已录制会话"
            >
              {sessions.map((s) => (
                <option key={s.sessionId} value={s.sessionId}>
                  {s.sessionId} ({s.frameCount}帧)
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={loadingReplay}
              onClick={() => void handleLoadSession()}
              title="从后端加载会话回放"
            >
              <CloudDownload size={14} />
              加载
            </button>
          </div>
        )}
        {statusMsg && <span className="replay-status-msg">{statusMsg}</span>}
        <button
          type="button"
          className="icon-btn"
          disabled={!hasFrames}
          onClick={onClearHistory}
          title="清空本地回放缓存"
        >
          <Trash2 size={15} />
        </button>
      </div>
    </section>
  );
}
