/**
 * G72 `TodayPlan`: honest home-screen task summary component.
 * - Uncalibrated: only Demo (`repeat_demo`) and Calibrate (`calibrate`), zero fake degrees/minutes.
 * - Calibrated / Adopted: shows hand, dynamic tasks, target vs completed reps, estimated minutes,
 *   source label, and optional game entry.
 * - Explicitly renders `pending_sync` and `revoked` without fabricating active records.
 */

import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Play,
  Repeat2,
  Sparkles,
} from "lucide-react";

import { FINGER_LABEL_ZH, HAND_LABEL_ZH } from "../trainingCardModel";
import type { PlanStatusKind, TodayPlanProps } from "./homePlanTypes";
import "./homePlan.css";

function getStatusBadge(status: PlanStatusKind): {
  label: string;
  tone: "neutral" | "ok" | "info" | "warn" | "danger";
} {
  switch (status) {
    case "uncalibrated":
      return { label: "待校准", tone: "neutral" };
    case "adopted":
      return { label: "已采纳生效", tone: "ok" };
    case "candidate_diff":
      return { label: "有新建议待确认", tone: "info" };
    case "declined":
      return { label: "已暂不采纳", tone: "neutral" };
    case "pending_sync":
      return { label: "待同步", tone: "warn" };
    case "conflict":
      return { label: "版本冲突", tone: "warn" };
    case "revoked":
      return { label: "已撤回", tone: "danger" };
  }
}

export function TodayPlan({ data, onIntent }: TodayPlanProps) {
  const badge = getStatusBadge(data.status);
  const handText = HAND_LABEL_ZH[data.hand];
  const fingerText =
    data.finger !== null ? FINGER_LABEL_ZH[data.finger] : "整手";
  const isBlocked = data.status === "revoked" || data.status === "conflict";
  const isUncalibrated = data.status === "uncalibrated";

  return (
    <section
      className={`exp-g72-card tone-${badge.tone}`}
      data-testid="g72-today-plan"
      data-status={data.status}
      aria-label="今日练习计划"
    >
      <header className="exp-g72-head">
        <div>
          <span className="exp-g72-source">{data.sourceLabel}</span>
          <h2 className="exp-g72-title">
            {handText}
            {fingerText} · {data.planTitle}
          </h2>
        </div>
        <span className={`exp-g72-badge tone-${badge.tone}`}>{badge.label}</span>
      </header>

      {data.note && (
        <div className={`exp-g72-note tone-${badge.tone}`} role="note">
          {badge.tone === "warn" || badge.tone === "danger" ? (
            <AlertTriangle size={16} aria-hidden="true" />
          ) : (
            <Sparkles size={16} aria-hidden="true" />
          )}
          <span>{data.note}</span>
        </div>
      )}

      {data.preferredMinutes !== null && (
        <div className="exp-g72-pref-row">
          <Clock size={14} aria-hidden="true" />
          <span>常用时间偏好：{data.preferredMinutes} 分钟（预计值）</span>
        </div>
      )}

      {isUncalibrated ? (
        <div className="exp-g72-uncal-box" data-testid="g72-uncalibrated-box">
          <p>尚无可用基线，先观看动作示范或完成一次轻量校准。不会展示默认角度或假进度。</p>
          <div className="exp-g72-btn-row">
            <button
              type="button"
              className="exp-g72-btn is-primary"
              data-testid="g72-calibrate-btn"
              onClick={() =>
                onIntent({
                  sessionId: data.sessionId,
                  revision: data.revision,
                  intent: "calibrate",
                })
              }
            >
              <Play size={17} aria-hidden="true" />
              <span>开始校准</span>
            </button>
            <button
              type="button"
              className="exp-g72-btn is-secondary"
              data-testid="g72-demo-btn"
              onClick={() =>
                onIntent({
                  sessionId: data.sessionId,
                  revision: data.revision,
                  intent: "repeat_demo",
                })
              }
            >
              <Repeat2 size={16} aria-hidden="true" />
              <span>先看示范</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* 动态任务清单（按方案生成，绝不写死 3 关或固定疗程） */}
          <div className="exp-g72-summary-bar">
            <span>
              任务数：<strong>{data.tasks.length} 项</strong>
            </span>
            <span>
              剩余预计：
              <strong>
                {data.remainingEstMinutes !== null
                  ? `约 ${data.remainingEstMinutes} 分钟`
                  : "未设置"}
              </strong>
            </span>
          </div>

          {data.tasks.length > 0 && (
            <ul className="exp-g72-task-list">
              {data.tasks.map((task) => {
                const done = task.completedReps >= task.targetReps;
                return (
                  <li
                    key={task.taskId}
                    className={`exp-g72-task-item ${done ? "is-done" : ""}`}
                  >
                    <div className="exp-g72-task-main">
                      <strong>{task.title}</strong>
                      <span>
                        {task.goalLabel} · 预计 {task.estMinutes} 分钟
                      </span>
                    </div>
                    <div className="exp-g72-task-meta">
                      {done && (
                        <CheckCircle2 size={15} aria-hidden="true" />
                      )}
                      <span>
                        {task.completedReps} / {task.targetReps} 次
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="exp-g72-btn-row">
            <button
              type="button"
              className="exp-g72-btn is-primary"
              data-testid="g72-start-btn"
              disabled={isBlocked}
              onClick={() =>
                onIntent({
                  sessionId: data.sessionId,
                  revision: data.revision,
                  intent: "start",
                })
              }
            >
              <Play size={17} aria-hidden="true" />
              <span>
                {data.status === "revoked"
                  ? "已撤回不可开始"
                  : data.status === "conflict"
                    ? "请先解决版本冲突"
                    : "按当前计划开始"}
              </span>
            </button>
          </div>
        </>
      )}
    </section>
  );
}
