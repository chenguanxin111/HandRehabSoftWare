/**
 * Compact, tabbed 15-DOF Control & Debug Drawer.
 * Organizes controls into two uncluttered tabs:
 * - "姿态与引导": handedness, local demo presets, and ghost hand guide.
 * - "关节微调": single-finger focus switcher with 3 joint sliders + status badge.
 */

import { useState } from "react";
import { Eye, Hand, Play, RotateCcw, Sliders, Square, X } from "lucide-react";

import type { Angles15, FingerStatus, Handedness } from "../types/protocol";
import {
  cloneAngles15,
  createNeutralAngles15,
  FINGER_ANGLE_LIMITS,
  FINGER_JOINT_LABELS,
  FINGER_NAMES_ZH,
  type MockPattern,
} from "../twin/handKinematics";

export interface DebugDrawerProps {
  angles15: Angles15;
  handedness: Handedness;
  fingerStatus: readonly [
    FingerStatus,
    FingerStatus,
    FingerStatus,
    FingerStatus,
    FingerStatus,
  ];
  ghostVisible: boolean;
  ghostPattern: MockPattern;
  localMockEnabled: boolean;
  localMockPattern: MockPattern;
  onClose: () => void;
  onAnglesChange: (next: Angles15) => void;
  onHandednessChange: (next: Handedness) => void;
  onFingerStatusChange: (fingerIndex: number, status: FingerStatus) => void;
  onGhostVisibleChange: (visible: boolean) => void;
  onGhostPatternChange: (pattern: MockPattern) => void;
  onLocalMockToggle: (enabled: boolean) => void;
  onLocalMockPatternChange: (pattern: MockPattern) => void;
}

const PATTERN_OPTIONS: { key: MockPattern; label: string }[] = [
  { key: "wave", label: "波浪伸展" },
  { key: "fist", label: "握拳张开" },
  { key: "pinch", label: "精细对指" },
  { key: "open", label: "自然平展" },
];

const STATUS_OPTIONS: { key: FingerStatus; label: string }[] = [
  { key: "green", label: "正常" },
  { key: "yellow", label: "偏弱" },
  { key: "red", label: "受限" },
];

export function DebugDrawer({
  angles15,
  handedness,
  fingerStatus,
  ghostVisible,
  ghostPattern,
  localMockEnabled,
  localMockPattern,
  onClose,
  onAnglesChange,
  onHandednessChange,
  onFingerStatusChange,
  onGhostVisibleChange,
  onGhostPatternChange,
  onLocalMockToggle,
  onLocalMockPatternChange,
}: DebugDrawerProps) {
  const [activeTab, setActiveTab] = useState<"guide" | "joints">("guide");
  const [selectedFinger, setSelectedFinger] = useState(0);

  const handleJointSlider = (
    fingerIdx: number,
    jointIdx: number,
    deg: number
  ) => {
    const next = cloneAngles15(angles15);
    next[fingerIdx][jointIdx] = deg;
    onAnglesChange(next);
  };

  return (
    <aside className="debug-drawer" aria-label="控制与调试面板">
      <div className="drawer-top-bar">
        <div className="drawer-tabs">
          <button
            type="button"
            className={`drawer-tab ${activeTab === "guide" ? "active" : ""}`}
            onClick={() => setActiveTab("guide")}
          >
            <Hand size={13} />
            姿态与引导
          </button>
          <button
            type="button"
            className={`drawer-tab ${activeTab === "joints" ? "active" : ""}`}
            onClick={() => setActiveTab("joints")}
          >
            <Sliders size={13} />
            15-DOF 微调
          </button>
        </div>
        <button
          type="button"
          className="icon-btn icon-btn-sm"
          onClick={onClose}
          aria-label="收起控制面板"
        >
          <X size={15} />
        </button>
      </div>

      {activeTab === "guide" ? (
        <div className="drawer-body">
          <div className="drawer-section">
            <span className="section-caption">左右手镜像</span>
            <div className="segmented-row">
              <button
                type="button"
                className={`seg-btn ${handedness !== "left" ? "active" : ""}`}
                onClick={() => onHandednessChange("right")}
              >
                右手 (Right)
              </button>
              <button
                type="button"
                className={`seg-btn ${handedness === "left" ? "active" : ""}`}
                onClick={() => onHandednessChange("left")}
              >
                左手 (Left)
              </button>
            </div>
          </div>

          <div className="drawer-section">
            <div className="section-title-row">
              <span className="section-caption">本地演示流 (30Hz)</span>
              <button
                type="button"
                className={`btn btn-xs ${localMockEnabled ? "btn-danger" : "btn-primary"}`}
                onClick={() => onLocalMockToggle(!localMockEnabled)}
              >
                {localMockEnabled ? <Square size={11} /> : <Play size={11} />}
                {localMockEnabled ? "停止" : "启动"}
              </button>
            </div>
            <div className="chip-grid">
              {PATTERN_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  className={`chip-btn ${localMockPattern === opt.key ? "active" : ""}`}
                  onClick={() => onLocalMockPatternChange(opt.key)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="drawer-section">
            <div className="section-title-row">
              <span className="section-caption">
                <Eye size={13} /> 幽灵手目标引导
              </span>
              <label className="switch-label">
                <input
                  type="checkbox"
                  checked={ghostVisible}
                  onChange={(e) => onGhostVisibleChange(e.target.checked)}
                />
                <span>{ghostVisible ? "显示" : "隐藏"}</span>
              </label>
            </div>
            <div className="chip-grid">
              {PATTERN_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  className={`chip-btn ${ghostPattern === opt.key ? "active" : ""}`}
                  onClick={() => onGhostPatternChange(opt.key)}
                  disabled={!ghostVisible}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="drawer-body">
          <div className="drawer-section">
            <div className="section-title-row">
              <span className="section-caption">选择手指</span>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => onAnglesChange(createNeutralAngles15())}
              >
                <RotateCcw size={11} />
                全部伸直
              </button>
            </div>

            <div className="finger-tab-strip">
              {FINGER_NAMES_ZH.map((name, idx) => (
                <button
                  key={name}
                  type="button"
                  className={`finger-tab-btn status-ring-${fingerStatus[idx]} ${selectedFinger === idx ? "active" : ""}`}
                  onClick={() => setSelectedFinger(idx)}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>

          <div className="drawer-section">
            <div className="section-title-row">
              <span className="section-caption">
                {FINGER_NAMES_ZH[selectedFinger]} · 状态着色
              </span>
              <div className="status-pills">
                {STATUS_OPTIONS.map((st) => (
                  <button
                    key={st.key}
                    type="button"
                    className={`status-dot-btn dot-${st.key} ${fingerStatus[selectedFinger] === st.key ? "selected" : ""}`}
                    onClick={() => onFingerStatusChange(selectedFinger, st.key)}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>

            {[0, 1, 2].map((jIdx) => {
              const limit = FINGER_ANGLE_LIMITS[selectedFinger][jIdx];
              const val = Math.round(angles15[selectedFinger][jIdx]);
              return (
                <label key={jIdx} className="joint-slider-row">
                  <span className="joint-tag">
                    {FINGER_JOINT_LABELS[selectedFinger][jIdx]}
                  </span>
                  <input
                    type="range"
                    min={limit.min}
                    max={limit.max}
                    step={1}
                    value={val}
                    onChange={(e) =>
                      handleJointSlider(
                        selectedFinger,
                        jIdx,
                        Number(e.target.value)
                      )
                    }
                  />
                  <span className="joint-deg">{val}°</span>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </aside>
  );
}
