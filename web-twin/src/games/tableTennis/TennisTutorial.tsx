import { useEffect, useRef, useState } from "react";
import { ArrowRight, Pause, Play, RotateCcw } from "lucide-react";
import type { TrainingHand } from "../../types/protocol";
import { TableTennisEngine } from "./tableTennisEngine";
import { TableTennisStage } from "./TableTennisStage";

const duration = 6900;
const smooth = (x: number) =>
  0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(x, 1)));

// The demonstration has its own engine, clock and simulated input. It never
// subscribes to camera frames or writes game rounds.
function createDemo(hand: TrainingHand, right: boolean) {
  let axis = 0;
  const target = right ? [0.81, 0.94] : [0.19, 0.06];
  const engine = new TableTennisEngine(
    { hand, difficulty: "easy", landing: "random", reducedMotion: true },
    () => target[axis++ % 2],
  );
  engine.start();
  for (let i = 0; i < 21; i++) engine.step(100);
  return engine;
}
export function tutorialPose(t: number, right: boolean) {
  const move = smooth((t - 1550) / 1650);
  const curl = smooth((t - 480) / 880) * (1 - smooth((t - 4010) / 840));
  const direction = right ? 1 : -1;
  const step = t < 1550 ? 0 : t < 2850 ? 1 : t < 4010 ? 2 : 3;
  return {
    step,
    curl,
    sample: {
      x: direction * (move * 2 - 1) * 0.286,
      y: -direction * (move * 2 - 1) * 0.257,
      angle: 16 + 41 * curl,
      closed: curl >= 0.38,
    },
  };
}

export function TennisTutorial({
  hand,
  onNext,
  reducedMotion,
}: {
  hand: TrainingHand;
  onNext: () => void;
  reducedMotion: boolean;
}) {
  const [first] = useState(() => createDemo(hand, false));
  const engineRef = useRef(first);
  const clock = useRef(0);
  const curl = useRef(0);
  const [view, setView] = useState(() => ({
    t: 0,
    right: false,
    step: 0,
    state: first.getRenderState(),
  }));
  const [paused, setPaused] = useState(reducedMotion);
  useEffect(() => {
    if (paused) return;
    let last = performance.now(),
      hud = 0,
      id = 0;
    const tick = (now: number) => {
      let dt = Math.max(0, Math.min(75, now - last));
      last = now;
      if (!document.hidden) {
        while (dt > 0) {
          const d = Math.min(16, dt);
          const prev = Math.floor(clock.current / duration);
          clock.current += d;
          const cycle = Math.floor(clock.current / duration);
          const right = cycle % 2 === 1;
          if (cycle !== prev) engineRef.current = createDemo(hand, right);
          const pose = tutorialPose(clock.current % duration, right);
          curl.current = pose.curl;
          engineRef.current.input(pose.sample);
          engineRef.current.step(d);
          dt -= d;
        }
        if (now - hud >= 55) {
          const t = clock.current % duration;
          const right = Math.floor(clock.current / duration) % 2 === 1;
          setView({
            t,
            right,
            step: tutorialPose(t, right).step,
            state: engineRef.current.getRenderState(),
          });
          hud = now;
        }
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [hand, paused]);
  const cues = [
    "轻轻握拳",
    view.right ? "向右、向近处移动" : "向左、向远处移动",
    "对准绿圈，等球落台",
    "张开手掌，回球",
  ];
  return (
    <div className="tt-lesson">
      <div className="tt-scene">
        <TableTennisStage
          engineRef={engineRef}
          hand={hand}
          reducedMotion={reducedMotion}
          renderState={view.state}
          demoCurl={curl}
        />
        <div className="tt-live">
          动作示范 · {hand === "left" ? "左手" : "右手"}
        </div>
        <div className="tt-playback">
          <button
            aria-label="重新示范"
            onClick={() => {
              clock.current = 0;
              engineRef.current = createDemo(hand, false);
              setPaused(false);
            }}
          >
            <RotateCcw size={18} />
          </button>
          <button
            aria-label={paused ? "播放示范" : "暂停示范"}
            onClick={() => setPaused(!paused)}
          >
            {paused ? <Play size={18} /> : <Pause size={18} />}
          </button>
        </div>
      </div>
      <div className="tt-instruction">
        <div className="tt-steps">
          {["轻握", "移拍", "对准", "张掌"].map((label, i) => (
            <span
              key={label}
              aria-current={i === view.step ? "step" : undefined}
              className={i <= view.step ? "lit" : ""}
            >
              {label}
            </span>
          ))}
        </div>
        <h2 aria-live="polite">{cues[view.step]}</h2>
        <small>
          {view.step === 3
            ? "张得越开，回球越远"
            : view.step === 1
              ? "保持轻握，球拍跟着手走"
              : view.step === 2
                ? "黄圈变绿，准备张掌"
                : "手掌放在镜头里，四指自然弯起"}
        </small>
        <button className="tt-primary" onClick={onNext}>
          我明白了 <ArrowRight size={18} />
        </button>
      </div>
    </div>
  );
}
