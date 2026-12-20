/**
 * G61 `TrainingControls`: docked compact training control bar for `guided` and `orchard`.
 * - Pause and End are ALWAYS visible directly (no submenu, no voice dependency).
 * - Waiting for receipt NEVER blocks Pause or End.
 * - `request_resume` and `change_hand` require explicit inline confirmation.
 * - Under `safety_paused`, hides `request_resume` and blocks everything except `end`.
 * - Strictly emits C00 `IntentEvent` with current `sessionId` and `revision`.
 */

import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Pause,
  Play,
  Repeat2,
  ShieldAlert,
  Square,
  SwitchCamera,
  X,
} from "lucide-react";

import type { Intent, TrainingViewProps } from "../../../types/experience";
import { buildIntentEvent } from "../trainingCardModel";
import {
  deriveTrainingControlsModel,
  type G61ControlItem,
} from "./trainingControlsModel";
import "./training.css";

export type TrainingControlsProps = TrainingViewProps &
  Readonly<{
    /** 紧凑模式，适合果园游戏与横屏保留画布空间。 */
    compact?: boolean;
    /** 外部宿主若正在等待某项意图回执，可显式传入（不阻塞暂停/结束）。 */
    awaitingIntent?: Intent | null;
    /** 渲染形态：docked 为底部条，topbar 为顶栏紧凑胶囊组。 */
    variant?: "docked" | "topbar";
    /** 由外部全屏暂停遮罩接管恢复/安全提示时，隐藏顶栏浮动确认框并直接触发继续。 */
    hideConfirmPopover?: boolean;
  }>;

export function TrainingControls({
  snapshot,
  onIntent,
  compact = false,
  awaitingIntent = null,
  variant = "docked",
  hideConfirmPopover = false,
}: TrainingControlsProps) {
  const [confirmTarget, setConfirmTarget] = useState<
    null | "request_resume" | "change_hand"
  >(null);
  const [localPending, setLocalPending] = useState<{
    key: string;
    intent: Intent;
  } | null>(null);

  const snapshotKey = `${snapshot.sessionId ?? "none"}:${snapshot.revision}`;

  // 外部快照版本变化或进入风险暂停时，自动清理过期等待态与确认框
  useEffect(() => {
    setConfirmTarget(null);
    if (localPending && localPending.key !== snapshotKey) {
      setLocalPending(null);
    }
  }, [snapshotKey, snapshot.phase, localPending]);

  const effectiveAwaiting: Intent | null =
    awaitingIntent ??
    (localPending && localPending.key === snapshotKey
      ? localPending.intent
      : null);

  const model = deriveTrainingControlsModel(snapshot, effectiveAwaiting);

  const emitImmediate = (intent: Intent) => {
    setConfirmTarget(null);
    setLocalPending({ key: snapshotKey, intent });
    switch (intent) {
      case "pause":
        onIntent(buildIntentEvent(snapshot, "pause"));
        return;
      case "end":
        onIntent(buildIntentEvent(snapshot, "end"));
        return;
      case "request_resume":
        onIntent(buildIntentEvent(snapshot, "request_resume"));
        return;
      case "change_hand":
        onIntent(
          buildIntentEvent(snapshot, "change_hand", {
            hand: snapshot.hand === "right" ? "left" : "right",
          })
        );
        return;
      case "change_view":
        onIntent(
          buildIntentEvent(snapshot, "change_view", {
            view: snapshot.view === "guided" ? "table_tennis" : "guided",
          })
        );
        return;
      case "repeat_demo":
        onIntent(buildIntentEvent(snapshot, "repeat_demo"));
        return;
      case "feedback":
        onIntent(buildIntentEvent(snapshot, "feedback", {}));
        return;
      default:
        return;
    }
  };

  const handleControlClick = (item: G61ControlItem) => {
    if (!item.enabled) return;
    if (item.needsConfirm && !(hideConfirmPopover && item.intent === "request_resume")) {
      if (item.intent === "request_resume" || item.intent === "change_hand") {
        setConfirmTarget(item.intent);
      }
      return;
    }
    emitImmediate(item.intent);
  };

  const nextHandLabel = snapshot.hand === "right" ? "左手" : "右手";

  if (variant === "topbar") {
    return (
      <div
        className={`exp-g61-controls is-topbar ${model.isSafetyPaused ? "is-danger" : ""}`}
        data-testid="g61-training-controls"
        aria-label="训练控制"
      >
        {model.isSafetyPaused ? (
          <>
            <button
              type="button"
              className="exp-g61-topbar-btn is-danger"
              data-testid="g61-end-btn"
              data-intent="end"
              disabled={!model.end.enabled}
              onClick={() => handleControlClick(model.end)}
            >
              <Square size={12} aria-hidden="true" />
              <span>结束并休息</span>
            </button>
            {!hideConfirmPopover && (
              <div
                className="exp-g61-safety-float"
                role="alert"
                data-testid="g61-safety-banner"
              >
                <ShieldAlert size={14} aria-hidden="true" />
                <span>已安全暂停，请先休息</span>
              </div>
            )}
          </>
        ) : snapshot.phase === "paused" && model.resume ? (
          <>
            <button
              type="button"
              className="exp-g61-topbar-btn is-resume"
              data-testid="g61-resume-btn"
              data-intent="request_resume"
              disabled={!model.resume.enabled}
              onClick={() => handleControlClick(model.resume!)}
            >
              <Play size={12} aria-hidden="true" />
              <span>继续</span>
            </button>
            <button
              type="button"
              className="exp-g61-topbar-btn is-end"
              data-testid="g61-end-btn"
              data-intent="end"
              disabled={!model.end.enabled}
              onClick={() => handleControlClick(model.end)}
            >
              <Square size={11} aria-hidden="true" />
              <span>结束</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="exp-g61-topbar-btn is-pause"
              data-testid="g61-pause-btn"
              data-intent="pause"
              disabled={!model.pause.enabled}
              onClick={() => handleControlClick(model.pause)}
            >
              <Pause size={12} aria-hidden="true" />
              <span>暂停</span>
            </button>
            <button
              type="button"
              className="exp-g61-topbar-btn is-end"
              data-testid="g61-end-btn"
              data-intent="end"
              disabled={!model.end.enabled}
              onClick={() => handleControlClick(model.end)}
            >
              <Square size={11} aria-hidden="true" />
              <span>结束</span>
            </button>
          </>
        )}

        {confirmTarget && !model.isSafetyPaused && !hideConfirmPopover && (
          <div
            className="exp-g61-confirm is-floating"
            role="dialog"
            aria-label={confirmTarget === "request_resume" ? "确认恢复训练" : "确认切换手别"}
            data-testid="g61-confirm-bar"
          >
            <p className="exp-g61-confirm-text">
              {confirmTarget === "request_resume"
                ? "确认身体无不适并已重新就位，申请恢复训练？"
                : `确认切换为${nextHandLabel}？当前半次动作将重置。`}
            </p>
            <div className="exp-g61-confirm-actions">
              <button
                type="button"
                className="exp-g61-btn is-cancel"
                data-testid="g61-confirm-cancel"
                onClick={() => setConfirmTarget(null)}
              >
                <X size={15} aria-hidden="true" />
                <span>取消</span>
              </button>
              <button
                type="button"
                className="exp-g61-btn is-confirm"
                data-testid="g61-confirm-ok"
                onClick={() => emitImmediate(confirmTarget)}
              >
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>{confirmTarget === "request_resume" ? "确认恢复" : `确认换${nextHandLabel}`}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`exp-g61-controls ${compact ? "is-compact" : ""} ${model.isSafetyPaused ? "is-danger" : ""}`}
      data-testid="g61-training-controls"
      aria-label="训练控制栏"
    >
      {/* 确认条（仅恢复训练与切换手别触发，风险暂停下永不展示） */}
      {confirmTarget && !model.isSafetyPaused && (
        <div
          className="exp-g61-confirm"
          role="dialog"
          aria-label={confirmTarget === "request_resume" ? "确认恢复训练" : "确认切换手别"}
          data-testid="g61-confirm-bar"
        >
          <p className="exp-g61-confirm-text">
            {confirmTarget === "request_resume"
              ? "确认身体无不适并已重新就位，申请恢复训练？"
              : `确认切换为${nextHandLabel}？当前半次动作将重置。`}
          </p>
          <div className="exp-g61-confirm-actions">
            <button
              type="button"
              className="exp-g61-btn is-cancel"
              data-testid="g61-confirm-cancel"
              onClick={() => setConfirmTarget(null)}
            >
              <X size={15} aria-hidden="true" />
              <span>取消</span>
            </button>
            <button
              type="button"
              className="exp-g61-btn is-confirm"
              data-testid="g61-confirm-ok"
              onClick={() => emitImmediate(confirmTarget)}
            >
              <CheckCircle2 size={15} aria-hidden="true" />
              <span>{confirmTarget === "request_resume" ? "确认恢复" : `确认换${nextHandLabel}`}</span>
            </button>
          </div>
        </div>
      )}

      {/* 常驻主控制行：暂停 & 结束（任何等待态均不阻塞） */}
      <div className="exp-g61-critical-row">
        <button
          type="button"
          className={`exp-g61-btn is-pause ${model.isSafetyPaused ? "is-locked" : ""}`}
          data-testid="g61-pause-btn"
          data-intent="pause"
          disabled={!model.pause.enabled}
          onClick={() => handleControlClick(model.pause)}
        >
          {model.isSafetyPaused ? (
            <ShieldAlert size={18} aria-hidden="true" />
          ) : (
            <Pause size={18} aria-hidden="true" />
          )}
          <span>{model.pause.label}</span>
        </button>

        <button
          type="button"
          className={`exp-g61-btn is-end ${model.isSafetyPaused ? "is-danger" : ""}`}
          data-testid="g61-end-btn"
          data-intent="end"
          disabled={!model.end.enabled}
          onClick={() => handleControlClick(model.end)}
        >
          <Square size={16} aria-hidden="true" />
          <span>{model.end.label}</span>
        </button>
      </div>

      {/* 辅助操作行（仅展示 allowed 允许项；恢复训练需确认） */}
      {(model.resume || model.secondary.length > 0) && (
        <div className="exp-g61-sec-row">
          {model.resume && (
            <button
              type="button"
              className="exp-g61-chip-btn is-resume"
              data-testid="g61-resume-btn"
              data-intent="request_resume"
              disabled={!model.resume.enabled}
              onClick={() => handleControlClick(model.resume!)}
            >
              <Play size={14} aria-hidden="true" />
              <span>{model.resume.label}</span>
            </button>
          )}
          {model.secondary.map((item) => (
            <button
              key={item.intent}
              type="button"
              className="exp-g61-chip-btn"
              data-testid={`g61-sec-${item.intent}`}
              data-intent={item.intent}
              disabled={!item.enabled}
              onClick={() => handleControlClick(item)}
            >
              {item.intent === "repeat_demo" && (
                <Repeat2 size={14} aria-hidden="true" />
              )}
              {item.intent === "change_hand" && (
                <SwitchCamera size={14} aria-hidden="true" />
              )}
              {item.intent === "feedback" && (
                <CheckCircle2 size={14} aria-hidden="true" />
              )}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* 状态提示（仅说明等待回执或风险锁定，不伪造业务状态） */}
      {model.statusHint && (
        <p className="exp-g61-hint" role="status" data-testid="g61-controls-hint">
          {model.statusHint}
        </p>
      )}
    </div>
  );
}
