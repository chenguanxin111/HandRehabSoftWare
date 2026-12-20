/**
 * Clean, airy Intelligent UI renderer (ChatGPT-inspired, zero small-text clutter).
 */

import { useEffect, useState } from "react";
import { Check, ChevronRight, Pause, Play, RotateCcw } from "lucide-react";

import { HandStatusMiniSvg, RehabVisualSvg } from "./RehabVisualSvg";
import type { FingerStatus, TrainingHand } from "../../types/protocol";
import type {
  GuidedStepTimerBlock,
  MetricSpotlightBlock,
  QuickCheckinBlock,
  UiBlock,
  VisualExplainerBlock,
} from "./types";

const FINGER_NAMES = ["拇指", "食指", "中指", "无名指", "小指"] as const;
const FINGER_REF = [40, 70, 73, 70, 67] as const;

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function VisualExplainerCard({ block }: { block: VisualExplainerBlock }) {
  return (
    <section className="iui-card" aria-label={block.title}>
      <h3 className="iui-title">{block.title}</h3>
      <RehabVisualSvg visualId={block.visualId} params={block.params} />
      <p className="iui-caption">{block.caption}</p>
    </section>
  );
}

function MetricSpotlightCard({
  block,
  fallbackHand,
  fallbackFingerStatus,
  onCta,
}: {
  block: MetricSpotlightBlock;
  fallbackHand?: TrainingHand;
  fallbackFingerStatus?: readonly (FingerStatus | "none")[] | null;
  onCta?: (cta: "archive" | "single_finger" | "calibrate", finger?: 1 | 2 | 3 | 4) => void;
}) {
  const [selectedFinger, setSelectedFinger] = useState<number | null>(null);
  const hand = block.hand ?? fallbackHand ?? "right";
  const statusList = block.fingerStatus ?? fallbackFingerStatus ?? null;
  const ctaLabel =
    block.cta === "single_finger"
      ? "去练这根手指"
      : block.cta === "calibrate"
        ? "去做小校准"
        : "查看完整档案";

  return (
    <section className="iui-card" aria-label={block.title}>
      <h3 className="iui-title">{block.title}</h3>

      {block.highlights && block.highlights.length > 0 && (
        <div className="iui-metrics">
          {block.highlights.slice(0, 3).map((item) => (
            <div key={item.label} className="iui-metric-tile">
              <strong>{item.value}</strong>
              <span>{item.label}</span>
            </div>
          ))}
        </div>
      )}

      {block.fingerRom && block.fingerRom.length === 5 && (
        <>
          <HandStatusMiniSvg
            hand={hand}
            fingerStatus={statusList}
            activeFinger={selectedFinger}
            onSelectFinger={(idx) =>
              setSelectedFinger((prev) => (prev === idx ? null : idx))
            }
          />
          <div className="iui-bars">
            {block.fingerRom.map((deg, idx) => {
              const pct = Math.max(6, Math.min(100, Math.round((deg / FINGER_REF[idx]) * 100)));
              const st = statusList?.[idx] ?? "none";
              return (
                <div
                  key={FINGER_NAMES[idx]}
                  className={`iui-bar-row ${selectedFinger === idx ? "is-selected" : ""}`}
                >
                  <span className="iui-bar-name">{FINGER_NAMES[idx]}</span>
                  <div className="iui-bar-track">
                    <i className={`is-${st}`} style={{ width: `${pct}%` }} />
                  </div>
                  <span className="iui-bar-val">{Math.round(deg)}°</span>
                </div>
              );
            })}
          </div>
        </>
      )}

      {block.singleFinger && (
        <div className="iui-single-range">
          <span>{FINGER_NAMES[block.singleFinger.targetFinger]}</span>
          <strong>
            {Math.round(block.singleFinger.minOpenDeg)}° → {Math.round(block.singleFinger.maxFlexDeg)}°
          </strong>
        </div>
      )}

      {block.cta && onCta && (
        <button
          type="button"
          className="iui-cta"
          onClick={() => onCta(block.cta!, block.ctaFinger ?? undefined)}
        >
          <span>{ctaLabel}</span>
          <ChevronRight size={16} />
        </button>
      )}
    </section>
  );
}

function QuickCheckinCard({
  block,
  disabled,
  onQuickReply,
}: {
  block: QuickCheckinBlock;
  disabled?: boolean;
  onQuickReply: (sendText: string) => void;
}) {
  return (
    <section className="iui-checkin" aria-label={block.prompt}>
      <p className="iui-checkin-prompt">{block.prompt}</p>
      <div className="iui-checkin-opts">
        {block.options.slice(0, 4).map((opt) => (
          <button
            key={opt.label}
            type="button"
            className="iui-checkin-pill"
            disabled={disabled}
            onClick={() => onQuickReply(opt.sendText)}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </section>
  );
}

function GuidedStepTimerCard({ block }: { block: GuidedStepTimerBlock }) {
  const [doneSteps, setDoneSteps] = useState<number[]>([]);
  const totalSec = block.timerSec ?? 0;
  const [remaining, setRemaining] = useState(totalSec);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!running || remaining <= 0) return;
    const id = window.setInterval(() => {
      setRemaining((prev) => {
        if (prev <= 1) {
          setRunning(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [running, remaining]);

  const toggleStep = (idx: number) => {
    setDoneSteps((prev) =>
      prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx]
    );
  };

  return (
    <section className="iui-card" aria-label={block.title}>
      <h3 className="iui-title">{block.title}</h3>
      {block.visualId && (
        <RehabVisualSvg visualId={block.visualId} params={block.params} />
      )}
      <div className="iui-steps">
        {block.steps.slice(0, 3).map((step, idx) => {
          const checked = doneSteps.includes(idx);
          return (
            <button
              key={idx}
              type="button"
              className={`iui-step ${checked ? "is-done" : ""}`}
              onClick={() => toggleStep(idx)}
            >
              <span className="iui-step-dot">{checked ? <Check size={14} /> : idx + 1}</span>
              <span className="iui-step-text">{step}</span>
            </button>
          );
        })}
      </div>

      {totalSec > 0 && (
        <div className="iui-timer">
          <strong className="iui-timer-clock">{formatClock(remaining)}</strong>
          <div className="iui-timer-actions">
            <button
              type="button"
              className="iui-timer-btn is-primary"
              onClick={() => {
                if (remaining === 0) setRemaining(totalSec);
                setRunning((r) => !r);
              }}
            >
              {running ? <Pause size={15} /> : <Play size={15} />}
              <span>{running ? "暂停" : remaining === 0 ? "再来一次" : "开始计时"}</span>
            </button>
            <button
              type="button"
              className="iui-timer-btn"
              aria-label="重置计时"
              onClick={() => {
                setRunning(false);
                setRemaining(totalSec);
              }}
            >
              <RotateCcw size={15} />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export function IntelligentUiRenderer({
  blocks,
  busy,
  checkinAnswered,
  fallbackHand,
  fallbackFingerStatus,
  onQuickReply,
  onCta,
}: {
  blocks: readonly UiBlock[];
  busy?: boolean;
  checkinAnswered?: boolean;
  fallbackHand?: TrainingHand;
  fallbackFingerStatus?: readonly (FingerStatus | "none")[] | null;
  onQuickReply: (sendText: string) => void;
  onCta?: (cta: "archive" | "single_finger" | "calibrate", finger?: 1 | 2 | 3 | 4) => void;
}) {
  if (!blocks || blocks.length === 0) return null;

  return (
    <div className="iui-stack">
      {blocks.map((block, idx) => {
        const key = `${block.type}_${idx}`;
        switch (block.type) {
          case "visual_explainer":
            return <VisualExplainerCard key={key} block={block} />;
          case "metric_spotlight":
            return (
              <MetricSpotlightCard
                key={key}
                block={block}
                fallbackHand={fallbackHand}
                fallbackFingerStatus={fallbackFingerStatus}
                onCta={onCta}
              />
            );
          case "quick_checkin":
            return (
              <QuickCheckinCard
                key={key}
                block={block}
                disabled={busy || checkinAnswered}
                onQuickReply={onQuickReply}
              />
            );
          case "guided_step_timer":
            return <GuidedStepTimerCard key={key} block={block} />;
          default:
            return null;
        }
      })}
    </div>
  );
}
