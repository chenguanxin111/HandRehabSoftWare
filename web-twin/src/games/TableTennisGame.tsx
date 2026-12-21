import { useTeachingStudy } from "./tableTennis/useTeachingStudy";
import { TennisTutorial } from "./tableTennis/TennisTutorial";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  ChevronLeft,
  RotateCcw,
  ArrowRight,
  Volume2,
  VolumeX,
} from "lucide-react";
import { androidHostActions } from "../adapters/androidBridge";
import {
  checkBackendHealth,
  requestCloudChat,
  requestCloudChatStream,
} from "../adapters/backendClient";
import { useTrainingVoice } from "../adapters/useTrainingVoice";
import { TrainingPauseOverlay } from "../features/experience/training/TrainingPauseOverlay";
import { hasDiscomfort, pauseReply } from "../training/triage";
import { routeVoiceUtterance } from "../training/voiceIntentRouter";
import {
  createStreamingSpeaker,
  playCoachClip,
  speakText,
  startHandsFreeListening,
  setHandsFreeMuted,
  setCloudTtsAvailable,
  stopHandsFreeListening,
  stopSpeaking,
  type StreamingSpeaker,
} from "../adapters/voiceBridge";
import { useFrameSourceApi } from "../app/FrameSourceContext";
import { FlipCameraIcon } from "../components/TwinTrainingWidgets";
import { getActiveUserId, scopedStorageKey } from "../storage/authStore";
import { saveRound } from "../storage/localArchive";
import { syncSingleRecordInBackground } from "../storage/cloudSync";
import { handLabelZh } from "../training/baselineStore";
import { getActiveSharedSingleFingerSession } from "../training/sharedSingleFingerSession";
import type { TrainingHand } from "../types/protocol";
import {
  BALLS,
  levels,
  readPalm,
  RehabGameAudio,
  TableTennisEngine,
  TableTennisStage,
  type Difficulty,
  type Landing,
} from "./tableTennis";
import "./tableTennis/tableTennis.css";

interface Preferences {
  difficulty: Difficulty;
  landing: Landing;
  sound: boolean;
  reducedMotion: boolean;
}
const key = () => scopedStorageKey("handrehab.tennis.options.v2");
function readPrefs(): Preferences {
  const defaults: Preferences = {
    difficulty: "easy",
    landing: "fixed",
    sound: true,
    reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)")
      .matches,
  };
  try {
    const p = JSON.parse(localStorage.getItem(key()) ?? "{}");
    return {
      difficulty: Object.hasOwn(levels, p.difficulty) ? p.difficulty : "easy",
      landing: p.landing === "random" ? "random" : "fixed",
      sound: p.sound !== false,
      reducedMotion: p.reducedMotion ?? defaults.reducedMotion,
    };
  } catch {
    return defaults;
  }
}

function PowerMeter({
  power,
  difficulty,
  example = false,
}: {
  power: number;
  difficulty: Difficulty;
  example?: boolean;
}) {
  const { low, high } = levels[difficulty];
  return (
    <div className="tt-power">
      <div>
        <strong>击球力度{example ? "示例" : ""}</strong>
        <b>{power}%</b>
        <small>
          好球区 {low}–{high}%
        </small>
      </div>
      <div
        className="tt-scale"
        style={{
          background: `linear-gradient(to right,#f9bf62 ${low}%,#37d8ac ${low}% ${high}%,#ff8276 ${high}%)`,
        }}
      >
        <i style={{ left: power + "%" }} />
      </div>
      <div>
        <span>下网</span>
        <span
          style={{
            position: "absolute",
            left: (low + high) / 2 + "%",
            transform: "translateX(-50%)",
          }}
        >
          好球
        </span>
        <span>出界</span>
      </div>
    </div>
  );
}

export interface TableTennisGameProps {
  expectedHand: TrainingHand;
  onSwitchExpectedHand: (hand: TrainingHand) => void;
  onBack: () => void;
}

export function TableTennisGame({
  expectedHand: hand,
  onSwitchExpectedHand,
  onBack,
}: TableTennisGameProps) {
  const { isAndroidHost, subscribe, bridgeState, localMockEnabled } = useFrameSourceApi();
  const facing = bridgeState?.cameraFacing ?? "rear";
  const [prefs, setPrefs] = useState(readPrefs);
  const [initial] = useState(() => {
    const engine = new TableTennisEngine({ hand, ...prefs });
    const previous = getActiveSharedSingleFingerSession();
    if (
      previous?.userId === getActiveUserId() &&
      previous.getSnapshot().safetyLocked
    )
      engine.pause(true);
    return engine;
  });
  const engineRef = useRef(initial);
  const [s, setState] = useState(() => initial.getRenderState());
  const audio = useRef(new RehabGameAudio());
  const [pip, setPip] = useState(true);
  const [ended, setEnded] = useState(false);
  const [saved, setSaved] = useState<boolean | null>(null);
  const [voice, setVoice] = useState(true);
  const [coachAudioEnabled, setCoachAudioEnabled] = useState(true);
  const [phase, setPhase] = useState<string>("paused");
  const [caption, setCaption] = useState("");
  const [spoken, setSpoken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const desktop = useRef({ x: 0, y: 0, closed: false, power: 68 });
  const [understood, setUnderstood] = useState(false);
  const activeSpeechSourceRef = useRef<"none" | "coach" | "cloud_qa" | "pause">("none");
  const speechSeqRef = useRef(0);
  const streamSpeakerRef = useRef<StreamingSpeaker | null>(null);
  const echoTimerRef = useRef<number | null>(null);
  const revealTimerRef = useRef<number | null>(null);
  const releaseGuardRef = useRef<number | null>(null);
  const cloudOnlineRef = useRef(false);
  const coachAudioRef = useRef(coachAudioEnabled);
  coachAudioRef.current = coachAudioEnabled;
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const duplexRef = useRef(false);
  const setRealtimeMutedRef = useRef<(muted: boolean) => void>(() => {});
  const flushRealtimeRef = useRef<() => void>(() => {});
  const lastCoachPlayAtRef = useRef(0);
  const lastWrongVoiceAtRef = useRef(0);
  const introSpokenRef = useRef(false);
  const waitingSinceRef = useRef<number | null>(null);
  const waitNudgeBallRef = useRef<number>(-1);
  const prevPlayedRef = useRef<number>(0);
  const prevPhaseRef = useRef<string>("intro");
  const goodStreakRef = useRef<number>(0);
  const goodAltRef = useRef<number>(0);
  const streakAltRef = useRef<number>(0);
  const netAltRef = useRef<number>(0);
  const outAltRef = useRef<number>(0);
  const missAltRef = useRef<number>(0);
  const wrongAltRef = useRef<number>(0);
  const micBeforePauseRef = useRef<boolean>(true);
  const voiceGenerationRef = useRef(0);
  const intro = s.phase === "intro" && !s.risk;
  const {begin, hit, end, prompt} = useTeachingStudy(
    isAndroidHost && !localMockEnabled && bridgeState?.activeSource === "vision_" + facing,
    facing, intro, ["tennis", hand, prefs.difficulty, prefs.landing].join("-")
  );
  const summary = ended || s.phase === "done";
  const active = !intro && !summary;
  const sync = useCallback(
    () => setState(engineRef.current.getRenderState()),
    [],
  );
  const clearPlaybackTimers = useCallback(() => {
    if (echoTimerRef.current !== null) {
      window.clearTimeout(echoTimerRef.current);
      echoTimerRef.current = null;
    }
    if (revealTimerRef.current !== null) {
      window.clearInterval(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    if (releaseGuardRef.current !== null) {
      window.clearTimeout(releaseGuardRef.current);
      releaseGuardRef.current = null;
    }
  }, []);
  const releaseEchoGate = useCallback(() => {
    if (echoTimerRef.current !== null) {
      window.clearTimeout(echoTimerRef.current);
    }
    const tailMs = duplexRef.current ? 150 : 450;
    echoTimerRef.current = window.setTimeout(() => {
      echoTimerRef.current = null;
      activeSpeechSourceRef.current = "none";
      if (voiceRef.current) {
        if (duplexRef.current) {
          setRealtimeMutedRef.current(false);
        } else {
          setHandsFreeMuted(false);
        }
        setPhase("listening");
      } else {
        setPhase("paused");
      }
    }, tailMs);
  }, []);
  const speakTennis = useCallback(
    (
      text: string,
      options?: { clipId?: string; source?: "coach" | "cloud_qa" | "pause"; after?: () => void }
    ) => {
      const seq = ++speechSeqRef.current;
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      activeSpeechSourceRef.current = options?.source ?? "coach";
      if (voiceRef.current) {
        if (duplexRef.current) setRealtimeMutedRef.current(true);
        else setHandsFreeMuted(true);
      }
      setPhase("speaking_ai");
      const done = () => {
        if (seq !== speechSeqRef.current) return;
        if (options?.after) {
          activeSpeechSourceRef.current = "none";
          options.after();
          return;
        }
        releaseEchoGate();
      };
      const ok = options?.clipId
        ? playCoachClip(options.clipId, text, done)
        : speakText(text, done);
      if (!ok) done();
    },
    [clearPlaybackTimers, releaseEchoGate]
  );
  const deliverTennisCue = useCallback(
    (
      clipId: string,
      text: string,
      priority: "phase" | "correct" | "nudge" = "phase"
    ) => {
      if (!coachAudioRef.current) return;
      const curPhase = phaseRef.current;
      if (
        curPhase === "speaking_user" ||
        curPhase === "transcribing" ||
        curPhase === "thinking"
      ) {
        return;
      }
      const curSrc = activeSpeechSourceRef.current;
      if (curPhase === "speaking_ai" && curSrc !== "coach") return;
      if (curSrc === "cloud_qa" || curSrc === "pause") return;
      const nowMs = Date.now();
      if (curSrc === "coach") {
        if (priority !== "phase" || nowMs - lastCoachPlayAtRef.current < 1200) return;
      }
      lastCoachPlayAtRef.current = nowMs;
      setCaption(text);
      speakTennis(text, { clipId, source: "coach" });
    },
    [speakTennis]
  );
  const silence = useCallback(() => {
    voiceGenerationRef.current++;
    clearPlaybackTimers();
    streamSpeakerRef.current?.cancel();
    streamSpeakerRef.current = null;
    flushRealtimeRef.current();
    setRealtimeMutedRef.current(false);
    setVoice(false);
    stopSpeaking();
    stopHandsFreeListening();
    activeSpeechSourceRef.current = "none";
  }, [clearPlaybackTimers]);
  const pause = useCallback(
    (risk: boolean) => {
      micBeforePauseRef.current = !risk && voiceRef.current;
      engineRef.current.pause(risk);
      desktop.current.closed = false;
      sync();
      silence();
      const text = risk ? pauseReply : "已暂停，点继续后可以继续训练。";
      setCaption(text);
      activeSpeechSourceRef.current = "pause";
      const seq = ++speechSeqRef.current;
      playCoachClip(risk ? "emergency_stop" : "cmd_pause", text, () => {
        if (seq === speechSeqRef.current && activeSpeechSourceRef.current === "pause") {
          activeSpeechSourceRef.current = "none";
        }
      });
    },
    [silence, sync],
  );
  const finish = useCallback(() => {
    const state = engineRef.current.getRenderState();
    silence();
    end();
    if (state.risk || !state.played) return onBack();
    engineRef.current.pause();
    sync();
    setEnded(true);
  }, [onBack, silence, sync, end]);
  const { panel, setHealth, selector, cascade, duplex, setRealtimeMuted, flushRealtime } = useTrainingVoice({
    enabled: voice && active && !s.paused,
    context: { hand, mode: "table_tennis", stage: s.phase, completed: s.played, target: BALLS },
    disable: () => setVoice(false),
    phase: setPhase,
    error: setError,
    pause,
    reply: setCaption,
    user: setSpoken,
    onRealtimeStart: () => {
      speechSeqRef.current++;
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      stopSpeaking();
      flushRealtimeRef.current();
      activeSpeechSourceRef.current = "none";
      setRealtimeMutedRef.current(false);
    },
  });
  duplexRef.current = duplex;
  setRealtimeMutedRef.current = setRealtimeMuted;
  flushRealtimeRef.current = flushRealtime;

  const handleCloudQa = useCallback(
    async (question: string) => {
      const generation = voiceGenerationRef.current;
      const state = engineRef.current.getRenderState();
      setPhase("thinking");
      activeSpeechSourceRef.current = "cloud_qa";
      setHandsFreeMuted(true);
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      const summaryText = `正在进行${handLabelZh(hand)}《整手乒乓》（已打 ${state.played}/${BALLS} 球，好球 ${state.counts.good}，下网 ${state.counts.net}，出界 ${state.counts.out}，漏接 ${state.counts.miss}）`;
      let fullStreamed = "";
      let revealedLen = 0;
      let revealStarted = false;
      let streamDone = false;
      const stripMd = (raw: string) => raw.replace(/\*\*(.*?)\*\*/g, "$1").replace(/[`#>*_~]/g, "");
      const startReveal = () => {
        if (revealStarted) return;
        revealStarted = true;
        if (releaseGuardRef.current !== null) {
          window.clearTimeout(releaseGuardRef.current);
          releaseGuardRef.current = null;
        }
        setPhase("speaking_ai");
        revealedLen = Math.min(fullStreamed.length, 4);
        if (revealedLen > 0) setCaption(stripMd(fullStreamed.slice(0, revealedLen)));
        revealTimerRef.current = window.setInterval(() => {
          if (revealedLen < fullStreamed.length) {
            revealedLen = Math.min(fullStreamed.length, revealedLen + 1);
            setCaption(stripMd(fullStreamed.slice(0, revealedLen)));
          } else if (streamDone && revealTimerRef.current !== null) {
            window.clearInterval(revealTimerRef.current);
            revealTimerRef.current = null;
          }
        }, 135);
      };
      const speaker = createStreamingSpeaker({
        onAudioStart: startReveal,
        onAllDone: () => {
          if (revealTimerRef.current !== null) {
            window.clearInterval(revealTimerRef.current);
            revealTimerRef.current = null;
          }
          if (fullStreamed) setCaption(stripMd(fullStreamed));
          releaseEchoGate();
        },
      });
      streamSpeakerRef.current = speaker;
      let usedStream = false;
      let cloud = await requestCloudChatStream(
        { handedness: hand, message: question, activePlanSummary: summaryText, voiceMode: true },
        {
          onDelta: (delta) => {
            fullStreamed += delta;
            if (!usedStream) {
              usedStream = true;
              releaseGuardRef.current = window.setTimeout(startReveal, 4000);
            }
            speaker.pushDelta(delta);
          },
        }
      );
      if (cloud && usedStream) {
        fullStreamed = cloud.reply;
        streamDone = true;
        if (generation !== voiceGenerationRef.current) return;
        speaker.finish();
        streamSpeakerRef.current = null;
        return;
      }
      speaker.cancel();
      streamSpeakerRef.current = null;
      clearPlaybackTimers();
      if (!cloud && cloudOnlineRef.current) {
        cloud = await requestCloudChat({
          handedness: hand,
          message: question,
          activePlanSummary: summaryText,
          voiceMode: true,
        });
      }
      const reply = cloud?.reply
        ? stripMd(cloud.reply)
        : "轻握拳移到黄圈，等球落台再张开手掌击球；下网就多张开一点，出界就稍微收一点。";
      if (generation !== voiceGenerationRef.current) return;
      setCaption(reply);
      speakTennis(reply, { source: "cloud_qa" });
    },
    [clearPlaybackTimers, hand, releaseEchoGate, speakTennis]
  );

  useEffect(() => {
    if (!cascade) return;
    let live = true;
    const listen = () => {
      if (!live) return;
      setHandsFreeMuted(false);
      setPhase("listening");
    };
    setPhase("opening");
    const ok = startHandsFreeListening({
      onReady: listen,
      onSpeechStart: () => {
        setPhase("speaking_user");
        setError(null);
      },
      onTranscribing: () => setPhase("transcribing"),
      onIgnored: listen,
      onStopped: () => setVoice(false),
      onError: setError,
      onSentence: (text) => {
        if (!live) return;
        setSpoken(text);
        const decision = routeVoiceUtterance(text);
        if (decision.level === 0) return pause(hasDiscomfort(text));
        if (decision.level === 1 && decision.command === "pause_companion") {
          setCaption(decision.reply);
          speakTennis(decision.reply, {
            clipId: decision.clipId,
            source: "pause",
            after: () => silence(),
          });
          return;
        }
        if (decision.level === 1 && decision.command === "finish_report") {
          finish();
          return;
        }
        void handleCloudQa(text);
      },
    });
    if (!ok) {
      setVoice(false);
      setError("麦克风不可用，请使用屏幕按钮");
    }
    return () => {
      live = false;
      setHandsFreeMuted(false);
      stopHandsFreeListening();
      stopSpeaking();
    };
  }, [cascade, finish, handleCloudQa, pause, silence, speakTennis]);

  // 全场景预制百炼暖声 0ms 动作陪伴（开局/等待接球/好球连击/下网出界漏球/完赛/错手）
  useEffect(() => {
    if (s.paused || s.risk) {
      waitingSinceRef.current = null;
      return;
    }
    if (s.phase === "countdown" && prevPhaseRef.current === "intro" && !introSpokenRef.current) {
      introSpokenRef.current = true;
      deliverTennisCue(
        "tt_intro",
        "整手乒乓开始啦！轻握拳移到黄圈，等球落台再张开手掌击球。",
        "phase"
      );
    }
    if (s.phase === "done" && prevPhaseRef.current !== "done") {
      deliverTennisCue("tt_done", "五球打完啦，表现真棒，快看看本局成绩吧！", "phase");
    }
    if (s.played > prevPlayedRef.current && s.result && s.phase !== "done") {
      waitingSinceRef.current = null;
      if (s.result === "good") {
        goodStreakRef.current += 1;
        if (goodStreakRef.current >= 2) {
          const pool = [
            { id: "tt_streak", text: "连续好球！手感太棒了！" },
            { id: "tt_streak_2", text: "太厉害了，连着好几个好球！" },
          ];
          const pick = pool[streakAltRef.current++ % pool.length];
          deliverTennisCue(pick.id, pick.text, "phase");
        } else {
          const pool = [
            { id: "tt_good_1", text: "好球！回击得真漂亮！" },
            { id: "tt_good_2", text: "太棒了，这球力度刚刚好！" },
            { id: "tt_good_3", text: "漂亮！这球回得又稳又准！" },
            { id: "tt_good_4", text: "打得真好，继续保持这个节奏！" },
          ];
          const pick = pool[goodAltRef.current++ % pool.length];
          deliverTennisCue(pick.id, pick.text, "phase");
        }
      } else {
        goodStreakRef.current = 0;
        if (s.result === "net") {
          const pool = [
            { id: "tt_net", text: "差一点就过网啦，下一球手掌多张开一点点。" },
            { id: "tt_net_2", text: "稍微轻了一点点，下一球手掌多张开些。" },
          ];
          const pick = pool[netAltRef.current++ % pool.length];
          deliverTennisCue(pick.id, pick.text, "phase");
        } else if (s.result === "out") {
          const pool = [
            { id: "tt_out", text: "力气很足哦，下一球张开幅度稍微收一点。" },
            { id: "tt_out_2", text: "手掌张得很充分，下一球稍微轻一点就正好。" },
          ];
          const pick = pool[outAltRef.current++ % pool.length];
          deliverTennisCue(pick.id, pick.text, "phase");
        } else {
          const pool = [
            { id: "tt_miss", text: "没关系，等球落台再张开手掌，我们接下一球！" },
            { id: "tt_miss_2", text: "不着急，盯住黄圈等球落台再张开手掌。" },
          ];
          const pick = pool[missAltRef.current++ % pool.length];
          deliverTennisCue(pick.id, pick.text, "phase");
        }
      }
    }
    if (s.wrongHand && active) {
      const nowMs = Date.now();
      if (nowMs - lastWrongVoiceAtRef.current >= 10_000) {
        lastWrongVoiceAtRef.current = nowMs;
        const altW = wrongAltRef.current++ % 2 === 1;
        deliverTennisCue(
          altW ? "warn_wrong_hand_2" : "warn_wrong_hand",
          altW
            ? "咦，好像伸成另一只手啦，请换回目标手继续吧。"
            : "当前检测到另一只手，请换回目标手继续练习哦。",
          "correct"
        );
      }
    }
    if (s.phase === "waiting_hit" && !s.wrongHand) {
      const nowMs = Date.now();
      waitingSinceRef.current ??= nowMs;
      if (waitNudgeBallRef.current !== s.played && nowMs - waitingSinceRef.current >= 1400) {
        waitNudgeBallRef.current = s.played;
        if (s.aligned && s.closed) {
          deliverTennisCue("tt_hit_now", "球到啦，快张开手掌击球！", "nudge");
        } else {
          deliverTennisCue("tt_align", "把轻握的拳头移到黄圈里，准备接球哦。", "nudge");
        }
      }
    } else {
      waitingSinceRef.current = null;
    }
    prevPlayedRef.current = s.played;
    prevPhaseRef.current = s.phase;
  }, [s, active, deliverTennisCue]);

  useEffect(() => {
    engineRef.current.options = { hand, ...prefs };
    audio.current.setEnabled(prefs.sound);
    try {
      localStorage.setItem(key(), JSON.stringify(prefs));
    } catch {
      /* optional */
    }
  }, [prefs, hand]);
  useEffect(() => {
    const sound = new RehabGameAudio();
    sound.setEnabled(readPrefs().sound);
    audio.current = sound;
    void checkBackendHealth().then((h) => {
      cloudOnlineRef.current = h.reachable;
      setHealth(h);
      setCloudTtsAvailable(h.reachable && (h.voiceConfigured ?? true));
    });
    return () => {
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      sound.dispose();
      stopSpeaking();
      flushRealtimeRef.current();
      stopHandsFreeListening();
    };
  }, [setHealth, clearPlaybackTimers]);
  useEffect(() => {
    androidHostActions.setCaptureActive(active && !s.paused);
    return () => {
      androidHostActions.setCaptureActive(false);
    };
  }, [active, s.paused]);
  useEffect(() => {
    androidHostActions.setCameraPreviewVisible(active && pip && !s.paused);
    return () => {
      androidHostActions.setCameraPreviewVisible(false);
    };
  }, [active, pip, s.paused]);

  useEffect(() => {
    if (!active || s.paused) return;
    if (document.hidden) {
      pause(false);
      return;
    }
    let frameId = 0,
      last = performance.now(),
      hud = 0;
    const engine = engineRef.current;
    const onHide = () => {
      if (document.hidden) pause(false);
    };
    document.addEventListener("visibilitychange", onHide);
    const unsubscribe = isAndroidHost
      ? subscribe((frame) => {
          engine.input(
            readPalm(frame, hand),
            frame.confidence >= 0.5 && frame.handedness !== hand,
          );
        })
      : undefined;
    const tick = (now: number) => {
      if (!isAndroidHost) {
        const sim = desktop.current;
        engine.input({ ...sim, angle: sim.closed ? 44 : 38 - sim.power / 3 });
      }
      const cue = engine.step(now - last);
      last = now;
      if (cue === "paddle_hit") hit();
      if (cue === "paddle_hit" || cue === "opponent_hit")
        audio.current.playPaddleHit(cue === "opponent_hit");
      if (cue === "bounce") audio.current.playBounce();
      if (cue === "complete") {
        end(true);
        // 仅释放麦克风，绝不掐断即将播报的 tt_done 结算语音
        setVoice(false);
        stopHandsFreeListening();
        setRealtimeMutedRef.current(false);
        audio.current.playCompleteChime();
        sync();
        return;
      }
      if (cue || now - hud >= 50) {
        sync();
        hud = now;
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frameId);
      unsubscribe?.();
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [active, s.paused, hand, isAndroidHost, subscribe, sync, pause, silence, end, hit]);

  const handleResume = useCallback(() => {
    engineRef.current.resume();
    sync();
    if (micBeforePauseRef.current) setVoice(true);
    if (coachAudioRef.current) {
      const text = "好，我们继续加油！";
      setCaption(text);
      activeSpeechSourceRef.current = "coach";
      lastCoachPlayAtRef.current = Date.now();
      const seq = ++speechSeqRef.current;
      playCoachClip("cmd_resume_game", text, () => {
        if (seq === speechSeqRef.current && activeSpeechSourceRef.current === "coach") {
          activeSpeechSourceRef.current = "none";
        }
      });
    }
  }, [sync]);

  const { controls, voiceBar } = panel({
    phase,
    paused: s.paused,
    risk: s.risk,
    tracked: s.tracked,
    wrongHand: s.wrongHand,
    source: isAndroidHost ? "相机" : "试玩",
    caption: error || caption,
    userCaption: spoken,
    hideConfirmPopover: true,
    coachAudioEnabled,
    onToggleCoachAudio: () => {
      setCoachAudioEnabled((prev) => {
        const next = !prev;
        if (!next && activeSpeechSourceRef.current === "coach") {
          clearPlaybackTimers();
          stopSpeaking();
          activeSpeechSourceRef.current = "none";
        }
        return next;
      });
    },
    onInterruptCoach: () => {
      speechSeqRef.current++;
      clearPlaybackTimers();
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      stopSpeaking();
      flushRealtimeRef.current();
      activeSpeechSourceRef.current = "none";
      if (voiceRef.current) {
        if (duplexRef.current) setRealtimeMutedRef.current(false);
        else setHandsFreeMuted(false);
        setPhase("listening");
      }
    },
    resume: handleResume,
    enable: () => {
      setError(null);
      setCoachAudioEnabled(true);
      setVoice(true);
    },
    end: finish,
    singleRowVoice: true,
  });
  const reset = () => {
    if (engineRef.current.getRenderState().risk) return;
    end();
    engineRef.current = new TableTennisEngine({ hand, ...prefs });
    desktop.current.closed = false;
    introSpokenRef.current = false;
    waitingSinceRef.current = null;
    waitNudgeBallRef.current = -1;
    prevPlayedRef.current = 0;
    prevPhaseRef.current = "intro";
    goodStreakRef.current = 0;
    setCaption("");
    setError(null);
    setSpoken("");
    setSaved(null);
    setEnded(false);
    sync();
  };
  const level = levels[prefs.difficulty];
  const side = handLabelZh(hand);
  const handChoice = hand === "left" ? "right" : "left";
  const header = (
    <header className="tt-header">
      <button
        aria-label="返回"
        onClick={() =>
          intro && understood
            ? setUnderstood(false)
            : active && !s.paused
              ? pause(false)
              : onBack()
        }
      >
        <ChevronLeft />
      </button>
      <strong>掌控乒乓</strong>
      {intro ? (
        <button
          className="tt-side"
          onClick={() => onSwitchExpectedHand(handChoice)}
        >
          {side} · 切换
        </button>
      ) : (
        <small>
          {side} · {level.label} · {prefs.landing === "fixed" ? "固定" : "随机"}
        </small>
      )}
      <div />
      <button
        aria-label={prefs.sound ? "关闭音效" : "开启音效"}
        onClick={() => setPrefs({ ...prefs, sound: !prefs.sound })}
      >
        {prefs.sound ? <Volume2 /> : <VolumeX />}
      </button>
      {isAndroidHost && active && !s.paused && (
        <>
          <button
            aria-label="切换摄像头"
            onClick={() => {
              engineRef.current.input(null);
              androidHostActions.switchCamera(
                facing === "front" ? "rear" : "front",
              );
            }}
          >
            <FlipCameraIcon facing={facing} />
          </button>
          <button
            aria-label={pip ? "隐藏相机小窗" : "显示相机小窗"}
            onClick={() => setPip(!pip)}
          >
            {pip ? <Camera /> : <CameraOff />}
          </button>
        </>
      )}
    </header>
  );

  if (summary)
    return (
      <div className="tt-page">
        {header}
        <div className="tt-summary">
          <small>
            {side} · {s.played} 球 · {Math.round(s.activeMs / 1000)} 秒
          </small>
          <h1>
            本轮好球 <em>{s.counts.good}</em>
          </h1>
          <div className="tt-results">
            <span>下网 {s.counts.net}</span>
            <span>出界 {s.counts.out}</span>
            <span>漏接 {s.counts.miss}</span>
          </div>
          <p>
            {s.counts.good === s.played
              ? "每一球都落在了对方台面！"
              : s.counts.miss >= Math.max(s.counts.net, s.counts.out)
                ? "先轻握对准黄圈，看到提示再张开。"
                : s.counts.net === s.counts.out
                  ? "下一轮保持轻握，张开时留意绿色好球区。"
                  : s.counts.net > s.counts.out
                    ? "下一轮可以试试多张开一点。"
                    : "下一轮试着稍微收小张开的幅度。"}
          </p>
          <small>
            {!isAndroidHost
              ? "试玩成绩不计入档案"
              : saved
                ? "已保存到游戏档案"
                : saved === false
                  ? "保存失败，请检查存储空间"
                  : "本局游戏表现已统计，可保存到康复档案"}
          </small>
          {isAndroidHost && !saved && (
            <button
              className="tt-primary"
              onClick={() => {
                const record = saveRound({
                  at: Date.now(),
                  hand,
                  difficulty: prefs.difficulty,
                  landing: prefs.landing,
                  counts: s.counts,
                  activeMs: s.activeMs,
                });
                setSaved(!!record);
                if (record) void syncSingleRecordInBackground(record, []);
              }}
            >
              保存到游戏档案
            </button>
          )}
          <button className="tt-secondary" onClick={reset}>
            再来一局
          </button>
          <button className="tt-secondary" onClick={onBack}>
            返回
          </button>
        </div>
      </div>
    );

  return (
    <div className={"tt-page " + (intro ? "tt-intro" : "tt-playing")}>
      {header}
      {intro && !understood && (
        <TennisTutorial
          hand={hand}
          reducedMotion={prefs.reducedMotion}
          onNext={() => setUnderstood(true)}
        />
      )}
      {intro && understood && (
        <div className="tt-guide">
          <div className="tt-config-title">
            <h1>练习设置</h1>
            <button onClick={() => setUnderstood(false)}>
              <RotateCcw size={15} />
              再看示范
            </button>
          </div>
          <p>每局 {BALLS} 球 · 对方发球</p>
          <h2>难度</h2>
          <div className="tt-choices">
            {(Object.keys(levels) as Difficulty[]).map((d) => (
              <button
                key={d}
                aria-pressed={prefs.difficulty === d}
                onClick={() => setPrefs({ ...prefs, difficulty: d })}
              >
                {levels[d].label}
              </button>
            ))}
          </div>
          <p>
            落台后有 {level.window / 1000} 秒接球 ·{" "}
            {prefs.difficulty === "easy"
              ? "慢速大圈"
              : prefs.difficulty === "hard"
                ? "快速小圈"
                : "中速中圈"}
          </p>
          <h2>落点</h2>
          <div className="tt-choices">
            {(["fixed", "random"] as Landing[]).map((m) => (
              <button
                key={m}
                aria-pressed={prefs.landing === m}
                onClick={() => setPrefs({ ...prefs, landing: m })}
              >
                {m === "fixed" ? "固定在中间" : "随机落点"}
              </button>
            ))}
          </div>
          <svg
            className="tt-zones"
            aria-label={
              prefs.landing === "fixed"
                ? "固定中间落点示意"
                : "随机落点范围示意"
            }
            role="img"
            viewBox="0 0 300 88"
          >
            <path
              d="M49 12H251L280 79H20Z"
              fill="#185583"
              stroke="#bdd9e9"
              strokeWidth="1.5"
            />
            <path d="M150 13V79M39 38H261" stroke="#bbddee" />
            <path d="M38 37V28H262V37" fill="#0d223b" stroke="#c1e1ee" />
            {(prefs.landing === "fixed"
              ? [[150, 58]]
              : [
                  [88, 52],
                  [147, 65],
                  [212, 50],
                ]
            ).map(([x, y]) => (
              <g key={x}>
                <ellipse
                  cx={x}
                  cy={y}
                  rx="16"
                  ry="7.5"
                  fill="none"
                  stroke="#ffda55"
                  strokeWidth="2"
                />
                <circle cx={x} cy={y - 2} r="4" fill="#fff0a8" />
              </g>
            ))}
          </svg>
          <PowerMeter
            example
            power={Math.round((level.low + level.high) / 2)}
            difficulty={prefs.difficulty}
          />
          <details>
            <summary>更多设置</summary>
            <label>
              <input
                type="checkbox"
                checked={prefs.reducedMotion}
                onChange={(e) =>
                  setPrefs({ ...prefs, reducedMotion: e.target.checked })
                }
              />{" "}
              减少动画
            </label>
            {selector}
          </details>
        </div>
      )}
      {intro ? (
        understood && (
          <footer>
            <small>
              {prompt ?? (isAndroidHost ? "3 秒倒计时后发球" : "模拟试玩 · 3 秒倒计时")}
            </small>
            <button
              className="tt-primary"
              onClick={() => {
                audio.current.playBounce();
                begin();
                engineRef.current.start();
                sync();
              }}
            >
              开始练习 <ArrowRight size={18} />
            </button>
          </footer>
        )
      ) : (
        <>
          <div
            className={
              "tt-status " +
              (isAndroidHost && pip ? "tt-pip " : "") +
              (voice || error ? "tt-speaking" : "")
            }
          >
            <div>
              第 {Math.min(BALLS, s.played + (s.result ? 0 : 1))} / {BALLS} 球{" "}
              <b>好球 {s.counts.good}</b>
            </div>
            {isAndroidHost && voiceBar}
          </div>
          <div className="tt-court">
            <TableTennisStage
              engineRef={engineRef}
              hand={hand}
              reducedMotion={prefs.reducedMotion}
              renderState={s}
            />
            {s.phase === "countdown" && !s.paused && (
              <div className="tt-overlay">
                <b>{s.countdown}</b>准备好{side}，对方即将发球
              </div>
            )}
            <TrainingPauseOverlay
              open={s.paused}
              risk={s.risk}
              subtitle={s.risk ? undefined : "继续后，未完成的球会重新发。"}
              extraActionLabel="重新选择难度和落点"
              onExtraAction={reset}
              onResume={handleResume}
              onEnd={finish}
            />
            {!s.paused && s.phase !== "countdown" && (
              <div
                role="status"
                className={
                  "tt-hint " +
                  (s.phase === "returning"
                    ? ""
                    : (s.result ?? (s.aligned ? "aligned" : "")))
                }
              >
                {s.cueText}
                {s.waitRemainingRatio !== null && (
                  <i style={{ width: s.waitRemainingRatio * 100 + "%" }} />
                )}
              </div>
            )}
          </div>
          <footer>
            <PowerMeter power={s.power} difficulty={prefs.difficulty} />
            {!isAndroidHost && !s.paused && (
              <div className="tt-demo">
                <div
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    desktop.current.closed = true;
                  }}
                  onPointerUp={() => {
                    desktop.current.closed = false;
                  }}
                  onPointerCancel={() => {
                    desktop.current.closed = false;
                  }}
                  onPointerMove={(e) => {
                    if (!desktop.current.closed) return;
                    const r = e.currentTarget.getBoundingClientRect();
                    desktop.current.x =
                      ((e.clientX - r.left) / r.width - 0.5) * 1.25;
                    desktop.current.y =
                      (0.5 - (e.clientY - r.top) / r.height) * 1.1;
                  }}
                  onLostPointerCapture={() => {
                    desktop.current.closed = false;
                  }}
                >
                  按住握拳 · 拖动移拍 · 松开张掌
                </div>
                <label>
                  模拟张幅
                  <input
                    type="range"
                    min="28"
                    max="100"
                    defaultValue={desktop.current.power}
                    onChange={(e) => {
                      desktop.current.power = +e.target.value;
                    }}
                  />
                </label>
              </div>
            )}
            <div className="tt-controls-row">{controls}</div>
          </footer>
        </>
      )}
    </div>
  );
}
