/**
 * G61 `VoiceStatusBar`: compact read-only voice state & ephemeral caption bar.
 * - Independent microphone switch (`mute` / `unmute`), NEVER pauses training.
 * - Engine selector (`change_engine`) lives inside expandable `详情` panel.
 * - Never displays "正在聆听" when microphone is off/unavailable/connecting.
 * - Ephemeral `caption` prop is render-only and NEVER written to any storage.
 */

import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Loader2,
  Mic,
  MicOff,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  WifiOff,
} from "lucide-react";

import type { TrainingViewProps } from "../../../types/experience";
import { buildIntentEvent } from "../trainingCardModel";
import {
  deriveEngineChoices,
  deriveMicControl,
  deriveVoiceState,
  type VoiceEngineOption,
} from "./voiceStatusModel";
import "./training.css";

export type VoiceStatusBarProps = TrainingViewProps &
  Readonly<{
    /** 可选短字幕（仅渲染，严禁写入 localStorage / sessionStorage / IndexedDB）。 */
    caption?: string | null;
    /** 字幕说话人标签。 */
    captionSpeaker?: "ai" | "user" | "system";
    /** 紧凑模式（适合果园游戏与横屏，保留更多画布空间）。 */
    compact?: boolean;
    /** 预览调试时可默认展开详情抽屉。 */
    defaultDetailsOpen?: boolean;
    /** 极简单行模式：合并为一个开关按钮 + 同行提示/字幕，不显示详情与独立状态胶囊。 */
    singleRow?: boolean;
    /** 跟练预制动作语音播报开关（独立于麦克风录音）。 */
    coachAudioEnabled?: boolean;
    onToggleCoachAudio?: () => void;
    /** 播报期间轻点字幕条立即打断当前播报并恢复监听。 */
    onInterruptCoach?: () => void;
  }>;

export function VoiceStatusBar({
  snapshot,
  onIntent,
  caption = null,
  captionSpeaker = "ai",
  compact = false,
  defaultDetailsOpen = false,
  singleRow = false,
  coachAudioEnabled = true,
  onToggleCoachAudio,
  onInterruptCoach,
}: VoiceStatusBarProps) {
  const [detailsOpen, setDetailsOpen] = useState(defaultDetailsOpen);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const inlineTextRef = useRef<HTMLSpanElement | null>(null);

  const trimmedCaption = caption?.trim() ? caption.trim() : null;
  useEffect(() => {
    if (inlineTextRef.current) inlineTextRef.current.scrollTop = 0;
  }, [trimmedCaption]);

  const snapshotKey = `${snapshot.sessionId ?? "none"}:${snapshot.revision}`;
  const isAwaiting = pendingKey === snapshotKey;

  useEffect(() => {
    if (pendingKey !== null && pendingKey !== snapshotKey) {
      setPendingKey(null);
    }
  }, [pendingKey, snapshotKey]);

  const voiceState = deriveVoiceState(snapshot);
  const micControl = deriveMicControl(snapshot);
  const engineChoices = deriveEngineChoices(snapshot);
  const canChangeEngine =
    snapshot.phase !== "safety_paused" &&
    snapshot.allowed.includes("change_engine");

  const renderStatusIcon = () => {
    if (snapshot.voice === "connecting") {
      return <Loader2 size={14} className="exp-g61-spin" aria-hidden="true" />;
    }
    if (snapshot.voice === "unavailable") {
      return <WifiOff size={14} aria-hidden="true" />;
    }
    if (voiceState.isSpeaking) {
      return <Volume2 size={14} aria-hidden="true" />;
    }
    if (voiceState.isListening) {
      return <Mic size={14} aria-hidden="true" />;
    }
    return <MicOff size={14} aria-hidden="true" />;
  };

  const handleMicToggle = () => {
    if (!micControl.enabled || micControl.intent === null) return;
    setPendingKey(snapshotKey);
    if (micControl.intent === "mute") {
      onIntent(buildIntentEvent(snapshot, "mute"));
    } else {
      onIntent(buildIntentEvent(snapshot, "unmute"));
    }
  };

  const handleEngineSelect = (engine: VoiceEngineOption) => {
    if (!canChangeEngine || engine === snapshot.engine) return;
    setPendingKey(snapshotKey);
    onIntent(buildIntentEvent(snapshot, "change_engine", { engine }));
  };

  const speakerTag =
    captionSpeaker === "user" ? "我" : captionSpeaker === "system" ? "提示" : "AI";

  if (singleRow) {
    const isOff = snapshot.voice === "off" || snapshot.engine === "off";
    const isUnavailable = snapshot.voice === "unavailable";
    const toggleLabel = isOff
      ? "开麦"
      : snapshot.voice === "connecting"
        ? "连接中"
        : voiceState.isListening
          ? snapshot.engine === "realtime"
            ? "全双工"
            : "聆听中"
          : voiceState.isSpeaking
            ? "播报中"
            : snapshot.voice === "fallback"
              ? "级联中"
              : isUnavailable
                ? "不可用"
                : "关麦";
    const renderToggleIcon = () => {
      if (isOff) return <MicOff size={13} aria-hidden="true" />;
      if (snapshot.voice === "connecting") {
        return <Loader2 size={13} className="exp-g61-spin" aria-hidden="true" />;
      }
      if (isUnavailable) return <WifiOff size={13} aria-hidden="true" />;
      if (voiceState.isSpeaking) return <Volume2 size={13} aria-hidden="true" />;
      return <Mic size={13} aria-hidden="true" />;
    };
    const isLive = !isOff && !isUnavailable;

    return (
      <div
        className={`exp-g61-voice is-single-row tone-${voiceState.tone}`}
        data-testid="g61-voice-bar"
        data-voice={snapshot.voice}
        data-engine={snapshot.engine}
      >
        <button
          type="button"
          className={`exp-g61-mic-toggle ${isLive ? "is-live" : "is-muted"}`}
          data-testid="g61-mic-btn"
          aria-label={micControl.ariaLabel}
          aria-pressed={isLive}
          disabled={!micControl.enabled}
          onClick={handleMicToggle}
        >
          {renderToggleIcon()}
          <span>{toggleLabel}</span>
        </button>

        {onToggleCoachAudio && (
          <button
            type="button"
            className={`exp-g61-coach-mute ${coachAudioEnabled ? "is-on" : "is-muted"}`}
            data-testid="g61-coach-audio-btn"
            aria-label={coachAudioEnabled ? "静音跟练播报" : "开启跟练播报"}
            aria-pressed={coachAudioEnabled}
            onClick={onToggleCoachAudio}
          >
            {coachAudioEnabled ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
          </button>
        )}

        {trimmedCaption && (
          <div
            className={`exp-g61-inline-caption is-${captionSpeaker}`}
            data-testid="g61-caption"
            role="status"
            aria-live="polite"
            onClick={() => {
              if (onInterruptCoach && voiceState.isSpeaking) {
                onInterruptCoach();
              }
            }}
          >
            {captionSpeaker !== "system" && (
              <span className="exp-g61-inline-speaker">{speakerTag}</span>
            )}
            <span ref={inlineTextRef} className="exp-g61-inline-text">{trimmedCaption}</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`exp-g61-voice ${compact ? "is-compact" : ""} tone-${voiceState.tone}`}
      data-testid="g61-voice-bar"
      data-voice={snapshot.voice}
      data-engine={snapshot.engine}
    >
      {/* 主条：语音状态 + 独立麦克风开关 + 详情折叠（引擎切换收在详情内） */}
      <div className="exp-g61-voice-row">
        <div className="exp-g61-voice-status" role="status" aria-live="polite">
          <span className={`exp-g61-voice-pill tone-${voiceState.tone}`}>
            {renderStatusIcon()}
            <span data-testid="g61-voice-label">{voiceState.label}</span>
          </span>
          {!compact && (
            <span className="exp-g61-engine-tag">{voiceState.engineLabel}</span>
          )}
        </div>

        <div className="exp-g61-voice-actions">
          <button
            type="button"
            className={`exp-g61-mic-btn ${micControl.isMutedVisual ? "is-muted" : "is-live"}`}
            data-testid="g61-mic-btn"
            aria-label={micControl.ariaLabel}
            aria-pressed={!micControl.isMutedVisual}
            disabled={!micControl.enabled}
            onClick={handleMicToggle}
          >
            {micControl.isMutedVisual ? (
              <MicOff size={15} aria-hidden="true" />
            ) : (
              <Mic size={15} aria-hidden="true" />
            )}
            <span>{micControl.label}</span>
          </button>

          <button
            type="button"
            className="exp-g61-details-btn"
            data-testid="g61-voice-details-btn"
            aria-expanded={detailsOpen}
            aria-label="语音引擎详情"
            onClick={() => setDetailsOpen((open) => !open)}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>详情</span>
            {detailsOpen ? (
              <ChevronUp size={13} aria-hidden="true" />
            ) : (
              <ChevronDown size={13} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* 临时短字幕（仅展示，不写入任何存储） */}
      {trimmedCaption && (
        <div
          className={`exp-g61-caption is-${captionSpeaker}`}
          data-testid="g61-caption"
        >
          <span className="exp-g61-caption-speaker">{speakerTag}</span>
          <p className="exp-g61-caption-text">{trimmedCaption}</p>
        </div>
      )}

      {/* 详情面板：语音引擎切换 + 回执/不可用原因说明 */}
      {detailsOpen && (
        <div className="exp-g61-details-panel" data-testid="g61-engine-panel">
          <div className="exp-g61-details-meta">
            <span>{voiceState.detailLabel}</span>
            {isAwaiting && (
              <span className="exp-g61-awaiting">等待状态回执…</span>
            )}
          </div>

          <div className="exp-g61-engine-grid" role="group" aria-label="语音引擎切换">
            {engineChoices.map((choice) => (
              <button
                key={choice.value}
                type="button"
                className={`exp-g61-engine-btn ${choice.active ? "is-active" : ""}`}
                data-engine-option={choice.value}
                aria-pressed={choice.active}
                disabled={!choice.enabled}
                onClick={() => handleEngineSelect(choice.value)}
              >
                {choice.label}
              </button>
            ))}
          </div>

          {!canChangeEngine && (
            <p className="exp-g61-details-note">
              {snapshot.phase === "safety_paused"
                ? "风险暂停期间已锁定语音引擎切换，请先结束休息。"
                : "当前状态未开放语音引擎切换，仅保留触控控制。"}
            </p>
          )}
          {!micControl.enabled && micControl.disabledReason && (
            <p className="exp-g61-details-note">{micControl.disabledReason}</p>
          )}
        </div>
      )}
    </div>
  );
}
