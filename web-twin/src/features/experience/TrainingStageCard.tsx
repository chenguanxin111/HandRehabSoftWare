/**
 * G00 reusable TrainingStageCard.
 * Pure display component: takes read-only `TrainingView` snapshot and emits `IntentEvent`.
 * Zero network, storage, camera, microphone, Bluetooth, or Android bridge calls.
 */

import {
  Activity,
  Info,
  Mic,
  MicOff,
  ShieldAlert,
  Smartphone,
  WifiOff,
} from "lucide-react";

import type { TrainingViewProps } from "../../types/experience";
import { FingerTargetVisual } from "./FingerTargetVisual";
import { TrainingControlBar } from "./TrainingControlBar";
import { deriveTrainingCardModel } from "./trainingCardModel";
import "./experience.css";

export interface TrainingStageCardProps extends TrainingViewProps {
  lastSentLabel?: string | null;
}

export function TrainingStageCard({
  snapshot,
  onIntent,
  lastSentLabel = null,
}: TrainingStageCardProps) {
  const model = deriveTrainingCardModel(snapshot);

  const renderVoiceIcon = () => {
    if (snapshot.voice === "unavailable") {
      return <WifiOff size={15} aria-hidden="true" />;
    }
    if (model.voiceStatus.isListening) {
      return <Mic size={15} aria-hidden="true" />;
    }
    return <MicOff size={15} aria-hidden="true" />;
  };

  return (
    <section
      className={`exp-root exp-card theme-${model.theme}`}
      data-phase={snapshot.phase}
      data-view={snapshot.view}
      aria-label="训练主卡"
    >
      {/* 顶栏：来源标签 + 状态徽章 */}
      <header className="exp-card-header">
        <div className="exp-source-pill">
          {model.isPreviewOnly ? (
            <Smartphone size={14} aria-hidden="true" />
          ) : (
            <Activity size={14} aria-hidden="true" />
          )}
          <span>{model.sourceLabel}</span>
        </div>

        <span
          className={`exp-badge tone-${model.phaseBadge.tone}`}
          data-testid="phase-badge"
        >
          {model.phaseBadge.label}
        </span>
      </header>

      {/* 语音与追踪状态条（未开麦绝不显示“正在聆听”） */}
      <div className="exp-status-strip">
        <span className={`exp-chip tone-${model.trackingBadge.tone}`}>
          <span className="exp-dot" aria-hidden="true" />
          {model.trackingBadge.label}
        </span>

        <span
          className={`exp-chip tone-${model.voiceStatus.tone}`}
          data-testid="voice-badge"
        >
          {renderVoiceIcon()}
          <span>
            {model.voiceStatus.label}
            {snapshot.engine !== "off" ? ` · ${model.voiceStatus.engineLabel}` : ""}
          </span>
        </span>
      </div>

      {/* 风险暂停置顶警示 */}
      {model.isSafetyPaused && (
        <div className="exp-safety-banner" role="alert">
          <ShieldAlert size={20} aria-hidden="true" />
          <div>
            <strong>已触发风险暂停</strong>
            <p>已冻结计时与计次，请先停止动作并休息，切勿硬撑继续。</p>
          </div>
        </div>
      )}

      {/* 主视觉舞台：标题 + 单一主提示 + 目标手指示意 */}
      <div className="exp-stage">
        <div className="exp-stage-copy">
          <span className="exp-target-tag">{model.handFingerLabel}</span>
          <h2 className="exp-title">{model.titleText}</h2>
          <p className="exp-subtitle">{model.subtitleText}</p>
        </div>

        <FingerTargetVisual
          hand={snapshot.hand}
          finger={snapshot.finger}
          previewOnly={model.isPreviewOnly}
          tone={model.theme}
        />
      </div>

      {/* 指标区：仅渲染真实存在的测量值；无数据时明示原因，不画假分数或假进度环 */}
      {model.metrics.length > 0 ? (
        <div className="exp-metrics" aria-label="本轮数据">
          {model.metrics.map((metric) => (
            <div key={metric.label} className="exp-metric-tile">
              <span className="exp-metric-label">{metric.label}</span>
              <strong className="exp-metric-value">
                {metric.value}
                {metric.sublabel && <small>{metric.sublabel}</small>}
              </strong>
            </div>
          ))}
        </div>
      ) : (
        model.emptyMetricNotice && (
          <div className="exp-empty-metrics" role="note">
            <Info size={16} aria-hidden="true" />
            <span>{model.emptyMetricNotice}</span>
          </div>
        )
      )}

      {/* 控制区：始终处于拇指易达区域，暂停与结束不折叠 */}
      <TrainingControlBar
        snapshot={snapshot}
        model={model}
        onIntent={onIntent}
        lastSentLabel={lastSentLabel}
      />

      {/* 底部透明页脚：标注会话修订号与非医疗声明 */}
      <footer className="exp-card-footer">
        <span>
          {snapshot.sessionId ? `会话 ${snapshot.sessionId}` : "无活动会话"} · v
          {snapshot.revision}
        </span>
        <span>仅供参考 · 非医疗诊断</span>
      </footer>
    </section>
  );
}
