/**
 * G72 `PlanReview`: side-by-side comparison between active plan and candidate plan.
 * Supports: confirm (`adopt`), lighter request, decline (`decline`),
 * `pending_sync`, `conflict`, and `revoked` without locally mutating authoritative state.
 */

import {
  AlertTriangle,
  Check,
  Clock,
  SlidersHorizontal,
  X,
} from "lucide-react";

import { HAND_LABEL_ZH } from "../trainingCardModel";
import type { PlanReviewProps } from "./homePlanTypes";
import "./homePlan.css";

export function PlanReview({
  data,
  onIntent,
  onRequestLighter,
}: PlanReviewProps) {
  const isRevoked = data.status === "revoked";
  const isConflict = data.status === "conflict";
  const isPendingSync = data.status === "pending_sync";
  const isDeclined = data.status === "declined";
  const canAdopt =
    !isRevoked && !isDeclined && data.status !== "adopted";

  return (
    <section
      className={`exp-g72-card ${isRevoked ? "tone-danger" : isConflict || isPendingSync ? "tone-warn" : "tone-info"}`}
      data-testid="g72-plan-review"
      data-status={data.status}
      aria-label="方案对比与确认"
    >
      <header className="exp-g72-head">
        <div>
          <span className="exp-g72-source">
            {HAND_LABEL_ZH[data.hand]} · {data.sourceLabel}
          </span>
          <h3 className="exp-g72-title">
            候选方案对比（v{data.currentVersion ?? "—"} → v{data.candidateVersion}）
          </h3>
        </div>
        <span
          className={`exp-g72-badge ${
            isRevoked
              ? "tone-danger"
              : isConflict || isPendingSync
                ? "tone-warn"
                : isDeclined
                  ? "tone-neutral"
                  : "tone-info"
          }`}
        >
          {isRevoked
            ? "已撤回"
            : isConflict
              ? "版本冲突"
              : isPendingSync
                ? "待同步"
                : isDeclined
                  ? "已暂不采纳"
                  : "待确认"}
        </span>
      </header>

      <p className="exp-g72-reason">{data.reasonText}</p>

      {data.preferredMinutes !== null && (
        <div className="exp-g72-pref-row">
          <Clock size={14} aria-hidden="true" />
          <span>依据常用时间偏好：预计约 {data.preferredMinutes} 分钟</span>
        </div>
      )}

      {/* 当前生效版 vs 候选版 并列对比 */}
      <div className="exp-g72-diff-table" role="table" aria-label="方案差异对比">
        <div className="exp-g72-diff-head" role="row">
          <span>参数</span>
          <span>当前生效</span>
          <span>新候选</span>
        </div>
        {data.fields.map((field) => (
          <div
            key={field.key}
            role="row"
            className={`exp-g72-diff-row ${field.changed ? "is-changed" : ""}`}
          >
            <span className="exp-g72-diff-label">{field.label}</span>
            <span className="exp-g72-diff-cur">{field.currentValue}</span>
            <strong className="exp-g72-diff-next">{field.candidateValue}</strong>
          </div>
        ))}
      </div>

      {data.evidenceLabel && (
        <p className="exp-g72-evidence">依据：{data.evidenceLabel}</p>
      )}

      {(isRevoked || isConflict || isPendingSync) && (
        <div
          className={`exp-g72-note ${isRevoked ? "tone-danger" : "tone-warn"}`}
          role="note"
        >
          <AlertTriangle size={16} aria-hidden="true" />
          <span>
            {isRevoked
              ? "该建议已被撤回，仅作历史只读查看，不可再采纳或启动。"
              : isConflict
                ? "云端存在更新版本，请先核对最新差异后再决定是否采纳。"
                : "已在本机记录你的选择，联网后自动幂等同步。"}
          </span>
        </div>
      )}

      {/* 操作区：确认采纳 / 调轻一档 / 暂不采纳 */}
      <div className="exp-g72-actions">
        <button
          type="button"
          className="exp-g72-btn is-primary"
          data-testid="g72-adopt-btn"
          disabled={!canAdopt}
          onClick={() =>
            onIntent({
              sessionId: null,
              revision: data.candidateVersion,
              intent: "adopt",
              payload: {
                planId: data.planId,
                version: data.candidateVersion,
              },
            })
          }
        >
          <Check size={17} aria-hidden="true" />
          <span>
            {isRevoked
              ? "已撤回"
              : isPendingSync
                ? "已选待同步"
                : isDeclined
                  ? "未采纳"
                  : isConflict
                    ? "以最新版为准"
                    : "确认采纳"}
          </span>
        </button>

        <div className="exp-g72-btn-row">
          {onRequestLighter && !isRevoked && (
            <button
              type="button"
              className="exp-g72-btn is-secondary"
              data-testid="g72-lighter-btn"
              onClick={onRequestLighter}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              <span>减少一点</span>
            </button>
          )}
          <button
            type="button"
            className="exp-g72-btn is-secondary"
            data-testid="g72-decline-btn"
            disabled={isRevoked || isDeclined}
            onClick={() =>
              onIntent({
                sessionId: null,
                revision: data.candidateVersion,
                intent: "decline",
                payload: {
                  planId: data.planId,
                  version: data.candidateVersion,
                },
              })
            }
          >
            <X size={15} aria-hidden="true" />
            <span>暂不采纳</span>
          </button>
        </div>
      </div>
    </section>
  );
}
