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
import { checkBackendHealth } from "../adapters/backendClient";
import { useTrainingVoice } from "../adapters/useTrainingVoice";
import { hasDiscomfort, wantsPause } from "../training/triage";
import {
  startHandsFreeListening,
  setHandsFreeMuted,
  speakLocalText,
  setCloudTtsAvailable,
  stopHandsFreeListening,
  stopSpeaking,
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
  const [voice, setVoice] = useState(false);
  const [phase, setPhase] = useState<string>("paused");
  const [caption, setCaption] = useState("");
  const [spoken, setSpoken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const desktop = useRef({ x: 0, y: 0, closed: false, power: 68 });
  const [understood, setUnderstood] = useState(false);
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
  const silence = useCallback(() => {
    setVoice(false);
    stopSpeaking();
    stopHandsFreeListening();
  }, []);
  const pause = useCallback(
    (risk: boolean) => {
      engineRef.current.pause(risk);
      desktop.current.closed = false;
      sync();
      silence();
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
  const { panel, setHealth, selector, cascade } = useTrainingVoice({
    enabled: voice && active && !s.paused,
    context: { hand, mode: "table_tennis", completed: s.played, target: BALLS },
    disable: () => setVoice(false),
    phase: setPhase,
    error: setError,
    pause,
    reply: setCaption,
    user: setSpoken,
  });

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
        if (hasDiscomfort(text) || wantsPause(text))
          return pause(hasDiscomfort(text));
        if (/关麦|安静|别说了/.test(text)) return silence();
        const state = engineRef.current.getRenderState();
        const tip = /力度|下网|出界|击飞|张多/.test(text)
          ? "张得越开，回球越远。下网就多张开一点，出界就少张开一点。"
          : /几球|成绩|几个|多少球/.test(text)
            ? "已经打了" +
              state.played +
              "球，其中好球" +
              state.counts.good +
              "个。"
            : /玩法|怎么玩|怎么打|怎么接/.test(text)
              ? "轻握拳，移到黄圈，等球落台再张开手掌。"
              : state.cueText;
        setCaption(tip);
        setPhase("speaking_ai");
        setHandsFreeMuted(true);
        if (!speakLocalText(tip, listen)) listen();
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
  }, [cascade, pause, silence]);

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
      setHealth(h);
      setCloudTtsAvailable(h.reachable && (h.voiceConfigured ?? true));
    });
    return () => {
      sound.dispose();
      stopSpeaking();
      stopHandsFreeListening();
    };
  }, [setHealth]);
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
        silence();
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

  const { controls, voiceBar } = panel({
    phase,
    paused: s.paused,
    risk: s.risk,
    tracked: s.tracked,
    wrongHand: s.wrongHand,
    source: isAndroidHost ? "相机" : "试玩",
    caption: error || (voice ? caption : ""),
    userCaption: spoken,
    resume: () => {
      engineRef.current.resume();
      sync();
    },
    enable: () => {
      setError(null);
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
                  : "仅记录游戏表现，击球力度不代表肌力"}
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
            {s.paused && (
              <div className="tt-overlay">
                <strong>{s.risk ? "风险暂停" : "已暂停"}</strong>
                <span>
                  {s.risk
                    ? "本轮已停止，请先休息。"
                    : "继续后，未完成的球会重新发。"}
                </span>
                {!s.risk && (
                  <button className="tt-secondary" onClick={reset}>
                    重新选择难度和落点
                  </button>
                )}
              </div>
            )}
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
