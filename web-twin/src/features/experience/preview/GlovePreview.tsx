/**
 * G81 / C82 `GlovePreview`: disconnected HandRehab 2.0C two-pane glove motion preview.
 *
 * - Reuses the clean `.p2v2` dark-stage two-pane layout (top/bottom in portrait, left/right in landscape).
 * - Upper / Left pane: 3D Guide Hand (`SingleFingerPreviewCanvas` with 5-color keypoints) + 目标指标.
 * - Lower / Right pane: Real HandRehab 2.0C tendon-driven glove model (`GloveModel20CCanvas`)
 *   with palm/back/iso camera presets, drag rotation, target selector (`四指` / `食指`..`小指`),
 *   and slow rehab-paced action controls with explicit holds (`完整屈伸` / `弯曲` / `伸展` / `停止`).
 * - Always displays "动作预览 · 未连接设备"; ZERO BLE, ZERO rep counting, ZERO storage/cloud writes.
 */

import { useEffect, useState } from "react";
import {
  ChevronLeft,
  MoveDown,
  MoveUp,
  Repeat2,
  RotateCw,
  Square,
} from "lucide-react";

import { androidHostActions } from "../../../adapters/androidBridge";
import {
  GloveModel20CCanvas,
  type GloveViewPreset,
} from "../../../twin/presentation/GloveModel20CCanvas";
import {
  describeGloveMotionPhase,
  GLOVE_PREVIEW_FINGERS,
  type GlovePreviewAction,
  type GlovePreviewTarget,
} from "../../../twin/presentation/singleFingerMotion";
import { SingleFingerPreviewCanvas } from "../../../twin/presentation/SingleFingerPreviewCanvas";
import type { Hand, TargetFinger } from "../../../types/experience";
import { FINGER_LABEL_ZH, HAND_LABEL_ZH } from "../trainingCardModel";
import "./glovePreview.css";

export interface GlovePreviewProps {
  initialHand?: Hand;
  initialFinger?: TargetFinger;
  initialTarget?: GlovePreviewTarget;
  onBack?: () => void;
  /** Forces 2D fallback SVG stage (for unit tests or environments without WebGL). */
  prefer2dFallback?: boolean;
}

const VIEW_OPTIONS: ReadonlyArray<{ id: GloveViewPreset; label: string }> = [
  { id: "palm", label: "掌心" },
  { id: "back", label: "手背" },
  { id: "iso", label: "斜视" },
];

function detectViewportLandscape(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth > window.innerHeight;
}

function targetLabelZh(target: GlovePreviewTarget): string {
  return target === "all4" ? "四指同步" : FINGER_LABEL_ZH[target];
}

export function GlovePreview({
  initialHand = "right",
  initialFinger,
  initialTarget,
  onBack,
  prefer2dFallback = false,
}: GlovePreviewProps) {
  const [hand, setHand] = useState<Hand>(initialHand);
  const [target, setTarget] = useState<GlovePreviewTarget>(
    initialTarget ?? initialFinger ?? "all4"
  );
  const [action, setAction] = useState<GlovePreviewAction>("idle");
  const [actionStartMs, setActionStartMs] = useState<number>(() =>
    typeof performance !== "undefined" ? performance.now() : 0
  );
  const [viewPreset, setViewPreset] = useState<GloveViewPreset>("palm");
  const [orientationPref, setOrientationPref] = useState<"auto" | "portrait" | "landscape">("auto");
  const [viewportLandscape, setViewportLandscape] = useState<boolean>(detectViewportLandscape);
  const [nowMs, setNowMs] = useState<number>(() =>
    typeof performance !== "undefined" ? performance.now() : 0
  );

  const isLandscape =
    orientationPref === "landscape" ||
    (orientationPref === "auto" && viewportLandscape);

  useEffect(() => {
    androidHostActions.setOrientationMode("auto");
    const onResize = () => setViewportLandscape(detectViewportLandscape());
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
      androidHostActions.setOrientationMode("portrait");
    };
  }, []);

  // 低频更新右侧“动作阶段 / 参考屈曲角”文案与进度条（3D 画布内部仍保持 60fps 平滑插值）
  useEffect(() => {
    if (action === "idle") {
      setNowMs(actionStartMs);
      return undefined;
    }
    const timer = window.setInterval(() => {
      setNowMs(performance.now());
    }, 100);
    return () => window.clearInterval(timer);
  }, [action, actionStartMs]);

  // 退出页面时强制回到中性状态
  useEffect(() => {
    return () => {
      setAction("idle");
    };
  }, []);

  const elapsedSec = action === "idle" ? 0 : Math.max(0, (nowMs - actionStartMs) / 1000);
  const phaseInfo = describeGloveMotionPhase(action, elapsedSec);

  const handleSelectHand = (nextHand: Hand) => {
    if (nextHand === hand) return;
    setHand(nextHand);
    setAction("idle");
  };

  const handleSelectTarget = (nextTarget: GlovePreviewTarget) => {
    if (nextTarget === target) return;
    setTarget(nextTarget);
    setAction("idle");
  };

  const handleStartAction = (nextAction: Exclude<GlovePreviewAction, "idle">) => {
    const ts = typeof performance !== "undefined" ? performance.now() : Date.now();
    setActionStartMs(ts);
    setNowMs(ts);
    setAction(nextAction);
  };

  const handleStop = () => {
    setAction("idle");
  };

  const handleBack = () => {
    setAction("idle");
    onBack?.();
  };

  const toggleOrientation = () => {
    const next = isLandscape ? "portrait" : "landscape";
    setOrientationPref(next);
    androidHostActions.setOrientationMode(next);
  };

  return (
    <section
      className={`p2 p2v2 exp-g81-root ${isLandscape ? "is-landscape" : "is-portrait"}`}
      data-testid="g81-glove-preview"
      data-hand={hand}
      data-finger={String(target)}
      data-action={action}
      aria-label="手套动作预览"
    >
      {/* 极简顶栏 */}
      <header className="p2v2-topbar exp-g81-topbar">
        <div className="p2v2-top-left">
          {onBack && (
            <button
              type="button"
              className="p2v2-iconbtn"
              aria-label="返回"
              onClick={handleBack}
            >
              <ChevronLeft size={20} />
            </button>
          )}
          <div className="p2v2-title-wrap">
            <h1 className="p2v2-title">手套动作预览</h1>
            <span
              className="exp-g81-status-chip"
              data-testid="g81-disconnected-badge"
            >
              动作预览 · 未连接设备
            </span>
          </div>
        </div>

        <div className="p2v2-top-actions">
          <div className="exp-g81-hand-seg" role="group" aria-label="选择预览手别">
            {(["left", "right"] as const).map((h) => (
              <button
                key={h}
                type="button"
                className={`exp-g81-seg-btn ${hand === h ? "is-active" : ""}`}
                aria-pressed={hand === h}
                data-testid={`g81-hand-${h}`}
                onClick={() => handleSelectHand(h)}
              >
                {HAND_LABEL_ZH[h]}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`p2v2-iconbtn ${isLandscape ? "is-on" : ""}`}
            aria-label={isLandscape ? "切回竖屏" : "切为横屏"}
            onClick={toggleOrientation}
          >
            <RotateCw size={15} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* 主体两栏：竖屏上下，横屏左右 */}
      <main className="p2v2-split">
        {/* 上半区 / 左半区：规范指导区 */}
        <section className="p2v2-pane is-guide" aria-label="规范指导区">
          <div className="p2v2-pane-body">
            <div className="p2v2-model-stage is-guide">
              <span className="p2v2-stage-tag">指导模型</span>
              <div className="p2v2-guide-aura" aria-hidden="true" />
              <SingleFingerPreviewCanvas
                hand={hand}
                target={target}
                action={action}
                actionStartMs={actionStartMs}
                prefer2dFallback={prefer2dFallback}
              />
            </div>

            <aside className="p2v2-side-col" aria-label="目标指标">
              <div className="p2v2-col-box is-target">
                <span className="p2v2-col-title">目标指标</span>
                <div className="p2v2-stat">
                  <span>目标</span>
                  <strong>{targetLabelZh(target)}</strong>
                </div>
                <div className="p2v2-stat">
                  <span>阶段</span>
                  <strong className="exp-g81-stat-phase" data-testid="g81-phase-label">
                    {phaseInfo.stageLabel}
                  </strong>
                </div>
                <div className="p2v2-stat tone-sky">
                  <span>参考角</span>
                  <strong>{phaseInfo.refMcpDeg}°</strong>
                </div>
              </div>
            </aside>
          </div>

          <div className="p2v2-guide-text">
            <span>
              {phaseInfo.cueText}
              {action === "idle" ? "（拇指不参与）" : ""}
            </span>
            <div className="p2v2-guide-bar" aria-hidden="true">
              <i style={{ width: `${Math.round(phaseInfo.progress * 100)}%` }} />
            </div>
          </div>
        </section>

        <div className="p2v2-divider" aria-hidden="true" />

        {/* 下半区 / 右半区：手套 2.0C 3D 模型区 + 动作控制 */}
        <section className="p2v2-pane is-twin" aria-label="手套模型区">
          <div className="p2v2-pane-body">
            <div className="p2v2-model-stage is-twin exp-g81-glove-stage">
              <span className="p2v2-stage-tag is-twin">手套 2.0C</span>

              <div className="exp-g81-view-pills" role="group" aria-label="视角切换">
                {VIEW_OPTIONS.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    className={`exp-g81-view-pill ${viewPreset === v.id ? "is-active" : ""}`}
                    aria-pressed={viewPreset === v.id}
                    onClick={() => setViewPreset(v.id)}
                  >
                    {v.label}
                  </button>
                ))}
              </div>

              <GloveModel20CCanvas
                hand={hand}
                target={target}
                action={action}
                actionStartMs={actionStartMs}
                viewPreset={viewPreset}
                prefer2dFallback={prefer2dFallback}
              />

              <span className="exp-g81-stage-foot">
                不连接蓝牙 · 不计次 · 不保存记录 · 无张力/IMU 传感器数据
              </span>
            </div>

            <aside className="p2v2-side-col exp-g81-ctrl-col" aria-label="手套预览控制">
              <div className="p2v2-col-box is-realtime exp-g81-ctrl-box">
                <span className="p2v2-col-title">目标指</span>
                <div className="exp-g81-chip-grid" role="group" aria-label="选择目标手指">
                  <button
                    type="button"
                    className={`exp-g81-mini-btn is-wide ${target === "all4" ? "is-active" : ""}`}
                    aria-pressed={target === "all4"}
                    data-testid="g81-finger-all4"
                    onClick={() => handleSelectTarget("all4")}
                  >
                    四指
                  </button>
                  {GLOVE_PREVIEW_FINGERS.map((f) => (
                    <button
                      key={f}
                      type="button"
                      className={`exp-g81-mini-btn ${target === f ? "is-active" : ""}`}
                      aria-pressed={target === f}
                      data-testid={`g81-finger-${f}`}
                      onClick={() => handleSelectTarget(f)}
                    >
                      {FINGER_LABEL_ZH[f].replace("指", "")}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p2v2-col-box exp-g81-ctrl-box">
                <span className="p2v2-col-title">慢速动作</span>
                <div className="exp-g81-action-stack">
                  <button
                    type="button"
                    className={`exp-g81-act-btn ${action === "cycle" ? "is-active" : ""}`}
                    data-testid="g81-action-cycle"
                    aria-pressed={action === "cycle"}
                    onClick={() => handleStartAction("cycle")}
                  >
                    <Repeat2 size={13} aria-hidden="true" />
                    <span>完整屈伸</span>
                  </button>
                  <button
                    type="button"
                    className={`exp-g81-act-btn ${action === "flex" ? "is-active" : ""}`}
                    data-testid="g81-action-flex"
                    aria-pressed={action === "flex"}
                    onClick={() => handleStartAction("flex")}
                  >
                    <MoveDown size={13} aria-hidden="true" />
                    <span>弯曲</span>
                  </button>
                  <button
                    type="button"
                    className={`exp-g81-act-btn ${action === "extend" ? "is-active" : ""}`}
                    data-testid="g81-action-extend"
                    aria-pressed={action === "extend"}
                    onClick={() => handleStartAction("extend")}
                  >
                    <MoveUp size={13} aria-hidden="true" />
                    <span>伸展</span>
                  </button>
                  <button
                    type="button"
                    className="exp-g81-act-btn is-stop"
                    data-testid="g81-action-stop"
                    disabled={action === "idle"}
                    onClick={handleStop}
                  >
                    <Square size={12} aria-hidden="true" />
                    <span>停止预览</span>
                  </button>
                </div>
              </div>
            </aside>
          </div>
        </section>
      </main>
    </section>
  );
}
