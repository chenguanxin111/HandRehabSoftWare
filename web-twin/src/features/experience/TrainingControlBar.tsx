/**
 * Accessible thumb-zone control bar driven exclusively by C00 `TrainingView.allowed`.
 * Emits read-only `IntentEvent` notifications; never mutates session or device state.
 */

import {
  CheckCircle2,
  Mic,
  MicOff,
  Pause,
  Play,
  Repeat2,
  ShieldAlert,
  Square,
  SwitchCamera,
} from "lucide-react";

import type { TrainingView, IntentEvent } from "../../types/experience";
import {
  buildIntentEvent,
  type ControlDescriptor,
  type TrainingCardModel,
} from "./trainingCardModel";

export interface TrainingControlBarProps {
  snapshot: TrainingView;
  model: TrainingCardModel;
  onIntent: (event: IntentEvent) => void;
  lastSentLabel?: string | null;
}

export function TrainingControlBar({
  snapshot,
  model,
  onIntent,
  lastSentLabel = null,
}: TrainingControlBarProps) {
  const dispatchControl = (ctrl: ControlDescriptor) => {
    if (!ctrl.enabled) return;
    switch (ctrl.intent) {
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
      case "calibrate":
        onIntent(buildIntentEvent(snapshot, "calibrate"));
        return;
      case "start":
        onIntent(buildIntentEvent(snapshot, "start"));
        return;
      case "pause":
        onIntent(buildIntentEvent(snapshot, "pause"));
        return;
      case "request_resume":
        onIntent(buildIntentEvent(snapshot, "request_resume"));
        return;
      case "end":
        onIntent(buildIntentEvent(snapshot, "end"));
        return;
      case "mute":
        onIntent(buildIntentEvent(snapshot, "mute"));
        return;
      case "unmute":
        onIntent(buildIntentEvent(snapshot, "unmute"));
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

  const renderIcon = (ctrl: ControlDescriptor) => {
    switch (ctrl.intent) {
      case "pause":
        return model.isSafetyPaused ? (
          <ShieldAlert size={20} aria-hidden="true" />
        ) : (
          <Pause size={20} aria-hidden="true" />
        );
      case "end":
        return <Square size={18} aria-hidden="true" />;
      case "start":
      case "request_resume":
      case "calibrate":
        return <Play size={20} aria-hidden="true" />;
      case "repeat_demo":
        return <Repeat2 size={18} aria-hidden="true" />;
      case "mute":
        return <MicOff size={18} aria-hidden="true" />;
      case "unmute":
        return <Mic size={18} aria-hidden="true" />;
      case "change_hand":
        return <SwitchCamera size={18} aria-hidden="true" />;
      case "feedback":
        return <CheckCircle2 size={19} aria-hidden="true" />;
      default:
        return null;
    }
  };

  return (
    <div className="exp-controls" aria-label="训练控制区">
      {/* 1. 核心主按钮（校准 / 演示 / 反馈 / 开始） */}
      {model.primaryControl && (
        <button
          type="button"
          data-control-role="primary"
          data-intent={model.primaryControl.intent}
          className={`exp-btn exp-btn-primary is-${model.primaryControl.variant}`}
          disabled={!model.primaryControl.enabled}
          aria-disabled={!model.primaryControl.enabled}
          onClick={() => dispatchControl(model.primaryControl!)}
        >
          {renderIcon(model.primaryControl)}
          <span>{model.primaryControl.label}</span>
        </button>
      )}

      {/* 2. 常驻高可触达双按钮：暂停与结束（不依赖二级菜单或语音听写） */}
      <div className="exp-critical-row">
        <button
          type="button"
          data-control-role="pause"
          data-intent={model.pauseControl.intent}
          className={`exp-btn exp-btn-pause ${model.isSafetyPaused ? "is-locked" : ""}`}
          disabled={!model.pauseControl.enabled}
          aria-disabled={!model.pauseControl.enabled}
          onClick={() => dispatchControl(model.pauseControl)}
        >
          {renderIcon(model.pauseControl)}
          <span>{model.pauseControl.label}</span>
        </button>

        <button
          type="button"
          data-control-role="end"
          data-intent={model.endControl.intent}
          className={`exp-btn exp-btn-end is-${model.endControl.variant}`}
          disabled={!model.endControl.enabled}
          aria-disabled={!model.endControl.enabled}
          onClick={() => dispatchControl(model.endControl)}
        >
          {renderIcon(model.endControl)}
          <span>{model.endControl.label}</span>
        </button>
      </div>

      {/* 3. 次级操作（仅渲染 allowed 内允许的项，保持克制清晰） */}
      {model.secondaryControls.length > 0 && (
        <div className="exp-secondary-row">
          {model.secondaryControls.map((ctrl) => (
            <button
              key={ctrl.id}
              type="button"
              data-control-role="secondary"
              data-intent={ctrl.intent}
              className="exp-btn exp-btn-secondary"
              disabled={!ctrl.enabled}
              aria-disabled={!ctrl.enabled}
              onClick={() => dispatchControl(ctrl)}
            >
              {renderIcon(ctrl)}
              <span>{ctrl.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* 4. 不可点击控件原因明示（面向用户与审校清晰交代） */}
      {model.disabledReasons.length > 0 && (
        <div className="exp-reason-box" role="note">
          {model.disabledReasons.map((item) => (
            <p key={item.controlLabel} className="exp-reason-line">
              <strong>{item.controlLabel}：</strong>
              <span>{item.reason}</span>
            </p>
          ))}
        </div>
      )}

      {/* 5. 状态回执提示（组件绝不本地伪造成功状态） */}
      {lastSentLabel && (
        <p className="exp-receipt-hint" role="status">
          已上报「{lastSentLabel}」意图，等待宿主状态回执
        </p>
      )}
    </div>
  );
}
