import { TrainingControls } from "../features/experience/training/TrainingControls";
import { VoiceStatusBar } from "../features/experience/training/VoiceStatusBar";
import type { TrainingView, IntentEvent } from "../types/experience";
import { useEffect, useRef, useState } from "react";
import { loadAuthSession } from "../storage/authStore";
import type { BackendHealthStatus } from "./backendClient";
import { stopSpeaking } from "./voiceBridge";
import { hasDiscomfort, wantsPause } from "../training/triage";
import type { TrainingHand } from "../types/protocol";

type Mode = "auto" | "cascade" | "realtime";
type Phase = "opening" | "listening" | "speaking_user" | "speaking_ai" | "unavailable";
type Context = {
  version?: number; holdMs?: number; restSec?: number; limitSec?: number;
  flexDeg?: number; openDeg?: number; resting?: boolean;
  stage?: string; angle?: number;
  hand: TrainingHand; mode: string; finger?: number; completed: number; target: number };
type Options = {
  enabled: boolean;
  context: Context;
  disable: () => void;
  phase: (value: Phase) => void;
  error: (value: string | null) => void;
  user: (text: string) => void;
  reply: (text: string) => void;
  pause: (risk: boolean) => void;
  onRealtimeStart?: () => void;
};
const KEY = "handrehab.voice.engine.v1";

/** The existing hands-free listener is mounted only while cascade is selected. */
export function useTrainingVoice(options: Options) {
  const [health, setHealth] = useState<BackendHealthStatus | null>(null);
  const [mode, setMode] = useState<Mode>(() => {
    const saved = localStorage.getItem(KEY);
    return saved === "cascade" || saved === "realtime" ? saved : "auto";
  });
  const [failed, setFailed] = useState(false);
  const [revision, advance] = useState(0);
  const [panelId] = useState(() => "training_" + Date.now());
  const latest = useRef(options);
  latest.current = options;
  const state = JSON.stringify({ type: "context_update", ...options.context });
  const send = useRef<((data: string) => void) | null>(null);
  const setRealtimeMuted = (muted: boolean) => {
    send.current?.(JSON.stringify({ type: "local_mute", muted }));
  };
  const flushRealtime = () => {
    send.current?.(JSON.stringify({ type: "flush" }));
  };
  const session = loadAuthSession();
  const token = session?.loginMode === "cloud" ? session.token : null;
  const host = window.AndroidHost;
  const canStream = Boolean(token && host?.startRealtimeVoice && health?.voiceRealtimeConfigured);
  const requested =
    mode === "auto"
      ? canStream
        ? "realtime"
        : health?.voiceCompanionMode
      : mode;
  const enabled = options.enabled;
  const duplex = Boolean(enabled && !failed && token && health?.voiceRealtimeConfigured &&
    requested && requested !== "cascade" && host?.startRealtimeVoice);
  const cascade = Boolean(enabled && !duplex && health?.reachable && health.voiceConfigured !== false);
  const label = !enabled ? "麦克风已关闭" : !health ? "连接中" :
    duplex ? "实时全双工" : cascade ? (failed ? "已回退到级联" : "级联语音") : "仅本地提示和触控";

  useEffect(() => { send.current?.(state); }, [state]);
  useEffect(() => {
    if (!enabled) setFailed(false);
    if (enabled && health && !cascade && !duplex) {
      latest.current.phase("unavailable");
      latest.current.error("语音服务不可用，可通过屏幕暂停");
    }
  }, [enabled, health, cascade, duplex]);

  useEffect(() => {
    if (!duplex || !host || !token || !health) return;
    const id = "rt_" + Date.now() + "_" + Math.random().toString(36).slice(2);
    const url = health.serverUrl.replace(/^http/, "ws").replace(/\/$/, "") + "/ws/agent/realtime";
    let sid = "";
    let timer = 0;
    let phaseTimer = 0;
    let closed = false;
    let answer = "";
    let turn = 0;
    const seen = new Set<string>();
    const post = (data: string) => host.sendRealtimeEvent?.(id, data);
    const clearPhaseTimeout = () => {
      window.clearTimeout(phaseTimer);
      phaseTimer = 0;
    };
    const armPhaseTimeout = (ms: number) => {
      clearPhaseTimeout();
      phaseTimer = window.setTimeout(() => {
        phaseTimer = 0;
        if (!closed) latest.current.phase("listening");
      }, ms);
    };
    const close = () => {
      closed = true;
      window.clearTimeout(timer);
      clearPhaseTimeout();
      send.current = null;
      host.stopRealtimeVoice?.(id);
    };
    const fallback = () => {
      if (closed) return;
      close();
      setFailed(true);
    };
    const begin = () => {
      if (closed) return;
      latest.current.phase("opening");
      latest.current.error(null);
      const result = host.startRealtimeVoice?.(url, token, id);
      if (result === "pending_permission") return;
      if (result !== "ok") return fallback();
      timer = window.setTimeout(fallback, 6000);
    };
    const permission = (event: Event) => {
      if ((event as CustomEvent).detail) begin();
      else { close(); latest.current.disable(); latest.current.error("未获得麦克风权限"); }
    };
    const handle = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (closed || data?.clientId !== id || (data.turn != null && data.turn < turn)) return;
      const ui = latest.current;
      switch (data.type) {
        case "ready":
          window.clearTimeout(timer);
          clearPhaseTimeout();
          sid = data.sessionId;
          send.current = post;
          post(JSON.stringify({ type: "context_update", ...ui.context }));
          ui.phase("listening");
          break;
        case "speech_started":
          turn = data.turn;
          answer = "";
          stopSpeaking();
          ui.onRealtimeStart?.();
          ui.user("");
          ui.reply("");
          ui.phase("speaking_user");
          armPhaseTimeout(7000);
          break;
        case "user_transcript":
          ui.user(data.text);
          armPhaseTimeout(8000);
          if (hasDiscomfort(data.text) || wantsPause(data.text)) ui.pause(hasDiscomfort(data.text));
          break;
        case "audio_start":
          stopSpeaking();
          ui.onRealtimeStart?.();
          ui.phase("speaking_ai");
          armPhaseTimeout(20000);
          break;
        case "ai_text_delta":
          if (!answer) {
            stopSpeaking();
            ui.onRealtimeStart?.();
          }
          answer = (answer + data.text).slice(-240);
          ui.phase("speaking_ai");
          ui.reply(answer);
          armPhaseTimeout(20000);
          break;
        case "ui_command": {
          if (data.sessionId !== sid || seen.has(data.commandId)) break;
          seen.add(data.commandId);
          if (data.text) ui.user(data.text);
          let status = "applied";
          if (data.action === "emergency_stop" || data.action === "pause") ui.pause(data.action === "emergency_stop");
          else if (data.action === "pause_companion") ui.disable();
          else status = "rejected";
          post(JSON.stringify({ type: "command_ack", sessionId: sid, commandId: data.commandId, status }));
          break;
        }
        case "notice":
          clearPhaseTimeout();
          ui.reply(data.text);
          ui.phase("listening");
          break;
        case "done":
          clearPhaseTimeout();
          ui.phase("listening");
          break;
        case "background": case "unauthorized":
          close();
          ui.disable();
          if (data.type === "unauthorized") ui.error("请重新登录后使用实时语音");
          break;
        case "fallback": fallback(); break;
      }
    };
    window.addEventListener("handrehab-voice", handle);
    window.addEventListener("handrehab-permission", permission);
    // Allow the previous recorder to release its audio device before switching.
    const startTimer = window.setTimeout(begin, 200);
    return () => {
      window.clearTimeout(startTimer);
      window.removeEventListener("handrehab-voice", handle);
      window.removeEventListener("handrehab-permission", permission);
      close();
    };
  }, [duplex, host, token, health]);

  const choose = (next: Mode) => {
    localStorage.setItem(KEY, next);
    setMode(next);
    setFailed(false);
  };

  function panel(input: {
    phase: string; paused: boolean; risk: boolean; tracked: boolean; wrongHand: boolean;
    source: string; caption: string; userCaption?: string; resume: () => void;
    enable: () => void; end: () => void;
    controlsVariant?: "docked" | "topbar";
    singleRowVoice?: boolean;
    coachAudioEnabled?: boolean;
    onToggleCoachAudio?: () => void;
    onInterruptCoach?: () => void;
    hideConfirmPopover?: boolean;
  }) {
    const { hand, mode: task, completed, target } = options.context;
    const { paused, risk, phase, tracked, wrongHand, source, caption, userCaption } = input;
    const snapshot: TrainingView = {
      sessionId: panelId, revision, hand, finger: null,
      view: task === "orchard" ? "orchard" : task === "table_tennis" ? "table_tennis" : "guided",
      phase: risk ? "safety_paused" : paused ? "paused" : !tracked || wrongHand ? "tracking_lost" : "running",
      tracking: wrongHand ? "wrong_hand" : tracked ? "ready" : "lost",
      sourceLabel: source, goalLabel: null, remainingMs: null, completedReps: completed, targetReps: target,
      engine: !enabled ? "off" : duplex ? "realtime" : cascade ? "cascade" : "local",
      voice: !enabled ? "off" : phase === "unavailable" ? "unavailable" :
        phase === "speaking_ai" ? "speaking" : failed && cascade ? "fallback" :
        phase === "listening" || phase === "speaking_user" ? "listening" : "connecting",
      hint: caption,
      allowed: risk ? ["end"] : paused ? ["request_resume", "end"] :
        ["pause", "end", enabled ? "mute" : "unmute", "change_engine"],
    };
    const onIntent = (event: IntentEvent) => {
      if (event.sessionId !== panelId || event.revision !== revision || !snapshot.allowed.includes(event.intent)) return;
      advance(v => v + 1);
      switch (event.intent) {
        case "pause": options.pause(false); break;
        case "request_resume": input.resume(); break;
        case "end": input.end(); break;
        case "mute": options.disable(); break;
        case "unmute": input.enable(); break;
        case "change_engine": {
          const next = event.payload.engine;
          if (next === "local" || next === "off") { options.disable(); break; }
          if (next === "realtime" && !canStream) {
            options.error("实时语音需要云端账号、联网和新版安卓客户端");
            break;
          }
          choose(next);
          break;
        }
      }
    };
    const showUser = !paused && !risk && enabled && !!userCaption &&
      (phase === "speaking_user" || phase === "transcribing" || phase === "thinking" || !caption);
    return {
      voiceBar: <VoiceStatusBar compact singleRow={input.singleRowVoice} snapshot={snapshot} onIntent={onIntent}
        coachAudioEnabled={input.coachAudioEnabled} onToggleCoachAudio={input.onToggleCoachAudio}
        onInterruptCoach={input.onInterruptCoach}
        caption={showUser ? userCaption : caption} captionSpeaker={showUser ? "user" : enabled ? "ai" : "system"} />,
      controls: <TrainingControls compact variant={input.controlsVariant} hideConfirmPopover={input.hideConfirmPopover} snapshot={snapshot} onIntent={onIntent} />,
    };
  }

  const selector = (
    <label className="sheet-note">语音引擎 · {label}{" "}
      <select aria-label="语音引擎" value={mode} onChange={e => {
        const next = e.target.value as Mode;
        choose(next);
      }}>
        <option value="auto">跟随服务配置</option>
        <option value="realtime" disabled={!token || !host?.startRealtimeVoice || !health?.voiceRealtimeConfigured}>实时全双工</option>
        <option value="cascade">级联语音</option>
      </select>
    </label>
  );
  return { setHealth, cascade, duplex, label, selector, panel, setRealtimeMuted, flushRealtime };
}
