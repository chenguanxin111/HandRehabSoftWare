/**
 * Full-screen frosted blur pause / safety-pause overlay shared across
 * all training modes and rehab games.
 * - Normal pause: single prominent centered Resume button (no double confirm) + End.
 * - Safety pause: protective rest notice + single red End & Rest button.
 */

import { Pause, Play, RotateCcw, ShieldAlert, Square } from "lucide-react";
import "./training.css";

export interface TrainingPauseOverlayProps {
  open: boolean;
  risk: boolean;
  title?: string;
  subtitle?: string;
  resumeLabel?: string;
  endLabel?: string;
  extraActionLabel?: string;
  onExtraAction?: () => void;
  onResume: () => void;
  onEnd: () => void;
}

export function TrainingPauseOverlay({
  open,
  risk,
  title,
  subtitle,
  resumeLabel = "继续训练",
  endLabel,
  extraActionLabel,
  onExtraAction,
  onResume,
  onEnd,
}: TrainingPauseOverlayProps) {
  if (!open) return null;

  const heading = title ?? (risk ? "已为您安全暂停" : "训练已暂停");
  const desc =
    subtitle ??
    (risk
      ? "感觉到不适请先把手自然放平休息，安全第一。"
      : "休息好了，点下方按钮重新就位继续。");
  const finalEndLabel = endLabel ?? (risk ? "结束本轮并休息" : "结束本轮");

  return (
    <div
      className={`exp-g61-pause-overlay ${risk ? "is-risk" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={heading}
      data-testid="training-pause-overlay"
    >
      <div className="exp-g61-pause-card">
        <div className={`exp-g61-pause-icon ${risk ? "is-risk" : ""}`} aria-hidden="true">
          {risk ? <ShieldAlert size={30} /> : <Pause size={28} />}
        </div>
        <h2 className="exp-g61-pause-title">{heading}</h2>
        <p className="exp-g61-pause-subtitle">{desc}</p>

        <div className="exp-g61-pause-actions">
          {!risk && (
            <button
              type="button"
              className="exp-g61-pause-resume-btn"
              data-testid="pause-overlay-resume"
              onClick={onResume}
            >
              <Play size={20} fill="currentColor" aria-hidden="true" />
              <span>{resumeLabel}</span>
            </button>
          )}

          {!risk && extraActionLabel && onExtraAction && (
            <button
              type="button"
              className="exp-g61-pause-extra-btn"
              onClick={onExtraAction}
            >
              <RotateCcw size={16} aria-hidden="true" />
              <span>{extraActionLabel}</span>
            </button>
          )}

          <button
            type="button"
            className={`exp-g61-pause-end-btn ${risk ? "is-risk" : ""}`}
            data-testid="pause-overlay-end"
            onClick={onEnd}
          >
            <Square size={15} aria-hidden="true" />
            <span>{finalEndLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
