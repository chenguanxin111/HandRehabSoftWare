/**
 * G71 `SessionSummary`: honest read-only session settlement & optional feedback form.
 * - Handles 5 states: `valid`, `empty`, `simulation`, `insufficient`, `incomparable`.
 * - Displays actual completed reps, uncounted reasons, duration, stop reason, source.
 * - NEVER renders clinical scores, Brunnstrom/FMA-UE stages, health bands, or inferred mood.
 * - Feedback strictly uses C00 `Feedback` fields and emits `IntentEvent` (`intent: "feedback"`).
 *   Every feedback item is independent and skippable.
 */

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Info,
  Send,
  Sparkles,
} from "lucide-react";

import type { Feedback } from "../../../types/experience";
import { FINGER_LABEL_ZH, HAND_LABEL_ZH } from "../trainingCardModel";
import {
  PREFERRED_VIEW_OPTIONS,
  type SessionRecordKind,
  type SessionSummaryProps,
} from "./reportTypes";
import "./report.css";

function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "未记录";
  const sec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}分${String(s).padStart(2, "0")}秒` : `${s}秒`;
}

function getKindMeta(kind: SessionRecordKind): {
  badge: string;
  tone: "ok" | "neutral" | "warn" | "sim";
  notice: string | null;
} {
  switch (kind) {
    case "valid":
      return { badge: "有效记录", tone: "ok", notice: null };
    case "empty":
      return {
        badge: "暂无记录",
        tone: "neutral",
        notice: "还没有可展示的训练结算记录，完成一次真实跟练后会显示在这里。",
      };
    case "simulation":
      return {
        badge: "仿真 / 预览",
        tone: "sim",
        notice: "当前为仿真或预览样本，不会写入个人基线、档案或云端推荐。",
      };
    case "insufficient":
      return {
        badge: "数据不足",
        tone: "warn",
        notice: "本轮可用画面或动作样本不足，仅保留事实记录，不生成评分或趋势。",
      };
    case "incomparable":
      return {
        badge: "条件不可比",
        tone: "warn",
        notice: "本轮手别、任务或采集条件与历史不一致，请勿直接与上次结果对比。",
      };
  }
}

export function SessionSummary({
  data,
  canSubmitFeedback = data.kind === "valid" || data.kind === "insufficient" || data.kind === "incomparable",
  onIntent,
}: SessionSummaryProps) {
  const initial = data.initialFeedback ?? {};
  const [fatigue, setFatigue] = useState<number | null>(initial.fatigue ?? null);
  const [discomfort, setDiscomfort] = useState<boolean | null>(
    initial.discomfort ?? null
  );
  const [wantsAgain, setWantsAgain] = useState<boolean | null>(
    initial.wantsAgain ?? null
  );
  const [preferredView, setPreferredView] = useState<
    Feedback["preferredView"]
  >(initial.preferredView ?? null);
  const [note, setNote] = useState<string>(initial.note ?? "");
  const [submitted, setSubmitted] = useState(false);

  const meta = getKindMeta(data.kind);
  const hasMeasurements =
    data.kind !== "empty" &&
    (data.completedReps !== null ||
      data.targetReps !== null ||
      data.activeDurationMs !== null);

  const handFingerLabel =
    data.hand === null
      ? "未指定手别"
      : `${HAND_LABEL_ZH[data.hand]}${
          data.finger !== null ? FINGER_LABEL_ZH[data.finger] : "整手"
        }`;

  const handleSubmit = () => {
    if (!canSubmitFeedback) return;
    const payload: Feedback = {
      fatigue,
      discomfort,
      wantsAgain,
      preferredView,
      note: note.trim() ? note.trim() : undefined,
    };
    setSubmitted(true);
    onIntent({
      sessionId: data.sessionId,
      revision: data.revision,
      intent: "feedback",
      payload,
    });
  };

  return (
    <section
      className={`exp-g71-card tone-${meta.tone}`}
      data-testid="g71-session-summary"
      data-kind={data.kind}
      aria-label="本轮结算摘要"
    >
      {/* 头部：来源与记录状态 */}
      <header className="exp-g71-head">
        <div className="exp-g71-head-left">
          <span className="exp-g71-source">{data.sourceLabel}</span>
          <h2 className="exp-g71-title">
            {data.taskLabel ?? `${handFingerLabel} · 结算摘要`}
          </h2>
        </div>
        <span
          className={`exp-g71-badge tone-${meta.tone}`}
          data-testid="g71-summary-badge"
        >
          {meta.badge}
        </span>
      </header>

      {/* 状态提示（仿真/空/数据不足/不可比均诚实明示，不画分数或健康色带） */}
      {meta.notice && (
        <div className={`exp-g71-notice tone-${meta.tone}`} role="note">
          {meta.tone === "warn" ? (
            <AlertTriangle size={16} aria-hidden="true" />
          ) : meta.tone === "sim" ? (
            <Sparkles size={16} aria-hidden="true" />
          ) : (
            <Info size={16} aria-hidden="true" />
          )}
          <span>{meta.notice}</span>
        </div>
      )}

      {/* 事实指标区（仅显示外部提供的实测数值） */}
      {hasMeasurements ? (
        <div className="exp-g71-facts">
          <div className="exp-g71-fact">
            <span className="exp-g71-fact-label">已完成次数</span>
            <strong className="exp-g71-fact-val" data-testid="g71-completed-reps">
              {data.completedReps ?? "--"}
              {data.targetReps !== null && <small>/ {data.targetReps} 次</small>}
            </strong>
          </div>
          <div className="exp-g71-fact">
            <span className="exp-g71-fact-label">有效时长</span>
            <strong className="exp-g71-fact-val">
              {formatDurationMs(data.activeDurationMs)}
            </strong>
          </div>
          <div className="exp-g71-fact is-wide">
            <span className="exp-g71-fact-label">停止原因</span>
            <strong className="exp-g71-fact-text">
              {data.stopReason ?? "未记录"}
            </strong>
          </div>
          {data.qualityNote && (
            <div className="exp-g71-fact is-wide">
              <span className="exp-g71-fact-label">画面质量</span>
              <span className="exp-g71-fact-sub">{data.qualityNote}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="exp-g71-empty-box" data-testid="g71-no-measurements">
          <ClipboardList size={20} aria-hidden="true" />
          <span>未产生有效计数，不展示评分或健康色带。</span>
        </div>
      )}

      {/* 未计次原因明细 */}
      {data.uncountedReasons.length > 0 && (
        <div className="exp-g71-uncounted" aria-label="未计次原因">
          <span className="exp-g71-sec-title">未计原因</span>
          <ul className="exp-g71-reason-list">
            {data.uncountedReasons.map((item) => (
              <li key={item.code}>
                <span>{item.label}</span>
                <strong>{item.count} 次</strong>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 本人反馈区（全部独立可选可跳过，绝不从疲劳推算心情） */}
      {canSubmitFeedback && data.kind !== "empty" && data.kind !== "simulation" && (
        <div className="exp-g71-feedback" data-testid="g71-feedback-form">
          <div className="exp-g71-feedback-head">
            <span className="exp-g71-sec-title">本人感受（均可跳过）</span>
            {data.syncStatusLabel && (
              <span className="exp-g71-sync-tag">{data.syncStatusLabel}</span>
            )}
          </div>

          <div className="exp-g71-field">
            <span className="exp-g71-field-label">疲劳程度（1 轻松 ~ 5 很累）</span>
            <div className="exp-g71-chip-group">
              {[1, 2, 3, 4, 5].map((level) => {
                const active = fatigue === level;
                return (
                  <button
                    key={level}
                    type="button"
                    className={`exp-g71-chip ${active ? "is-active" : ""}`}
                    aria-pressed={active}
                    onClick={() => setFatigue(active ? null : level)}
                  >
                    {level}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="exp-g71-field">
            <span className="exp-g71-field-label">是否有疼痛、麻木等不适？</span>
            <div className="exp-g71-chip-group">
              <button
                type="button"
                className={`exp-g71-chip ${discomfort === false ? "is-active" : ""}`}
                aria-pressed={discomfort === false}
                onClick={() =>
                  setDiscomfort(discomfort === false ? null : false)
                }
              >
                无不适
              </button>
              <button
                type="button"
                className={`exp-g71-chip is-warn ${discomfort === true ? "is-active" : ""}`}
                aria-pressed={discomfort === true}
                onClick={() => setDiscomfort(discomfort === true ? null : true)}
              >
                有不适
              </button>
            </div>
          </div>

          <div className="exp-g71-field">
            <span className="exp-g71-field-label">下次还想继续练吗？</span>
            <div className="exp-g71-chip-group">
              <button
                type="button"
                className={`exp-g71-chip ${wantsAgain === true ? "is-active" : ""}`}
                aria-pressed={wantsAgain === true}
                onClick={() => setWantsAgain(wantsAgain === true ? null : true)}
              >
                愿意
              </button>
              <button
                type="button"
                className={`exp-g71-chip ${wantsAgain === false ? "is-active" : ""}`}
                aria-pressed={wantsAgain === false}
                onClick={() =>
                  setWantsAgain(wantsAgain === false ? null : false)
                }
              >
                先休息
              </button>
            </div>
          </div>

          <div className="exp-g71-field">
            <span className="exp-g71-field-label">下次偏好的方式</span>
            <div className="exp-g71-chip-group">
              {PREFERRED_VIEW_OPTIONS.map((opt) => {
                const active = preferredView === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    className={`exp-g71-chip ${active ? "is-active" : ""}`}
                    aria-pressed={active}
                    onClick={() =>
                      setPreferredView(active ? null : opt.value)
                    }
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <textarea
            className="exp-g71-note-input"
            rows={2}
            placeholder="补充一句话感受（选填）"
            aria-label="补充感受"
            value={note}
            onChange={(e) => {
              setSubmitted(false);
              setNote(e.target.value);
            }}
          />

          <button
            type="button"
            className="exp-g71-submit-btn"
            data-testid="g71-feedback-submit"
            onClick={handleSubmit}
          >
            {submitted ? (
              <CheckCircle2 size={18} aria-hidden="true" />
            ) : (
              <Send size={17} aria-hidden="true" />
            )}
            <span>{submitted ? "已上报反馈意图（等待回执）" : "保存本次反馈"}</span>
          </button>
        </div>
      )}

      <footer className="exp-g71-footer">
        <span>{handFingerLabel}</span>
        <span>仅作练习记录 · 非医疗诊断</span>
      </footer>
    </section>
  );
}
