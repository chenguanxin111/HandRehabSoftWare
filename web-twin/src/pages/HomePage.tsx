/**
 * P01 康复首页（对齐 `AI绕指柔_P01_康复首页.svg`，390×844 移动优先）。
 * 浅色医疗清新风格：#F4F7FC 底 + 白色卡片 + #1E6BFF 主蓝。
 * 主视图只保留大号核心信息；数据来源、免责声明等收纳在标题旁 `ⓘ` 弹窗。
 */

import { useEffect, useRef, useState } from "react";
import {
  Clock3,
  Hand,
  Info,
  Play,
  SignalHigh,
  Sparkles,
} from "lucide-react";

import { navigate } from "../app/routes";
import { BottomSheet, InfoList } from "../components/BottomSheet";
import { HandIllustration } from "../components/HandIllustration";
import { generateOfflinePrescription } from "../offlineAgent/ruleAssistant";
import {
  clearLocalArchive,
  loadAdoptedPrescription,
  loadSessionRecords,
} from "../storage/localArchive";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import {
  clearPracticeRecords,
  handLabelZh,
  loadBaseline,
  type HandBaseline,
} from "../training/baselineStore";
import type { TwinMode } from "../training/twinTypes";
import type { RehabPrescription, TrainingHand } from "../types/protocol";

/** 离线默认处方的目标角度（度），与 P02 伸展训练阈值一致。 */
export const PLAN_TARGET_DEG = 65;

export function HomePage({
  activeSource,
  cameraFacing,
  selectedHand,
  onSelectHand,
  onStartTraining,
  onStartGame,
  onSelectVision,
  onPreviewMock,
}: {
  /** 当前采集源的 `HandStateFrame.source` 取值。 */
  activeSource: string;
  cameraFacing: "rear" | "front";
  selectedHand: TrainingHand;
  onSelectHand: (hand: TrainingHand) => void;
  onStartTraining: (mode: TwinMode) => void;
  onStartGame: () => void;
  onAssess?: () => void;
  onSelectVision: () => void;
  onPreviewMock: () => void;
}) {
  const [baseline, setBaseline] = useState<HandBaseline | null>(null);
  const [prescription, setPrescription] = useState<RehabPrescription | null>(
    null
  );
  const [assessedByHand, setAssessedByHand] = useState<{
    left: boolean;
    right: boolean;
  }>(() => {
    const records = loadSessionRecords();
    return {
      left: records.some((r) => r.mode === "baseline_rom" && r.handedness === "left"),
      right: records.some((r) => r.mode === "baseline_rom" && r.handedness === "right"),
    };
  });
  const [infoOpen, setInfoOpen] = useState(false);
  const [gloveOpen, setGloveOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const records = loadSessionRecords();
    const leftAssessed = records.some((r) => r.handedness === "left");
    const rightAssessed = records.some((r) => r.handedness === "right");
    setAssessedByHand({ left: leftAssessed, right: rightAssessed });
    setBaseline(loadBaseline(selectedHand));
    setPrescription(loadAdoptedPrescription(selectedHand));
  }, [selectedHand]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const handleTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (!t) return;
    swipeStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    const t = e.changedTouches[0];
    if (!start || !t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < 38 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
    // 左滑切右手，右滑切左手（与下方“左手 | 右手”排布方向一致）
    if (dx < 0 && selectedHand === "left") {
      onSelectHand("right");
    } else if (dx > 0 && selectedHand === "right") {
      onSelectHand("left");
    }
  };

  const isMock = activeSource === "mock_glove";
  const handText = handLabelZh(selectedHand);
  const focusFinger =
    prescription && prescription.focusFingers.length === 1
      ? prescription.focusFingers[0]
      : baseline && baseline.weakestFinger >= 0
        ? baseline.weakestFinger
        : null;
  const focusLabel = prescription
    ? prescription.planSummary.title
    : focusFinger === null
      ? `${handText} · 伸展与对指`
      : `${handText} · ${FINGER_NAMES_ZH[focusFinger]}伸展`;
  const defaultRx = generateOfflinePrescription({
    hand: selectedHand,
    baseline,
  });
  const effectivePlan = prescription ?? defaultRx;
  const targetDeg = Math.round(effectivePlan.targetFlexionDeg);
  const planDurationMin = effectivePlan.planSummary.durationMin;
  const planIntensity = effectivePlan.planSummary.intensityLabel;

  const sourceLabel = isMock
    ? "仿真测试源"
    : `视觉 · ${cameraFacing === "front" ? "前置" : "后置"}摄像头`;

  return (
    <div className="p1">
      <header className="p1-header">
        <div className="p1-brand">
          <span className="p1-logo" aria-hidden="true">
            <BrandLogoIcon />
          </span>
          <h1 className="p1-title">AI 绕指柔</h1>
          <button
            type="button"
            className="p1-info"
            aria-label="数据来源与说明"
            onClick={() => setInfoOpen(true)}
          >
            <Info size={17} />
          </button>
        </div>
        <div className="p1-source" role="tablist" aria-label="采集模式">
          <button
            type="button"
            role="tab"
            aria-selected={!isMock}
            className={`p1-source-item ${!isMock ? "is-active" : ""}`}
            onClick={onSelectVision}
          >
            {!isMock && <span className="p1-source-dot" />}
            视觉
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isMock}
            className={`p1-source-item ${isMock ? "is-active" : ""}`}
            onClick={() => setGloveOpen(true)}
          >
            手套
          </button>
        </div>
      </header>

      {isMock && (
        <div className="p1-mock" role="status">
          <Sparkles size={15} />
          <span>仿真测试源运行中 · 非真实传感器</span>
          <button type="button" onClick={onSelectVision}>
            切回视觉
          </button>
        </div>
      )}

      <section
        className="p1-card"
        aria-label="今日康复方案"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        <div className="p1-card-head">
          <h2>今日{handText}方案</h2>
          <span className="p1-tag">{prescription ? "已同步方案" : "离线方案"}</span>
        </div>

        <div className="p1-focus" aria-label={`${handText}方案概览`}>
          <HandIllustration highlightFinger={focusFinger} hand={selectedHand} />
          <div className="p1-focus-info">
            <span className={`p1-focus-tag ${focusFinger !== null ? "is-weak" : ""}`}>
              {focusLabel}
            </span>
            <strong className="p1-target">目标 ≥ {targetDeg}°</strong>
          </div>
        </div>

        {/* 清晰有序的三步训练链路：1.五指伸展 3次 → 2.拇指对指 每指3次 → 3.抓取苹果游戏 */}
        <div className="p1-tasks">
          <button
            type="button"
            className="p1-task"
            onClick={() => onStartTraining("extension")}
          >
            <span className="p1-task-icon is-ext" aria-hidden="true">
              <Hand size={21} color="#1E6BFF" />
            </span>
            <span className="p1-task-name">1. 五指伸展</span>
            <span className="p1-task-meta">3 次</span>
          </button>
          <div className="p1-divider" />
          <button
            type="button"
            className="p1-task"
            onClick={() => onStartTraining("pinch")}
          >
            <span className="p1-task-icon is-pinch" aria-hidden="true">
              <PinchIcon />
            </span>
            <span className="p1-task-name">2. 拇指对指</span>
            <span className="p1-task-meta">每指 3 次</span>
          </button>
          <div className="p1-divider" />
          <button
            type="button"
            className="p1-task"
            onClick={onStartGame}
          >
            <span className="p1-task-icon is-apple" aria-hidden="true">
              <AppleIcon />
            </span>
            <span className="p1-task-name">3. 抓取苹果</span>
            <span className="p1-task-meta">游戏训练</span>
          </button>
        </div>

        <div className="p1-meta">
          <span>
            <Clock3 size={17} />
            约 {planDurationMin} 分钟
          </span>
          <span>
            <SignalHigh size={17} />
            {planIntensity}
          </span>
        </div>
      </section>

      {/* 左右手分侧滑动切换栏（支持点击或左右滑动切换） */}
      <div
        className="p1-hand-switch"
        role="tablist"
        aria-label="选择训练手别"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        <span
          className={`p1-hand-thumb ${selectedHand === "right" ? "is-right" : ""}`}
          aria-hidden="true"
        />
        <button
          type="button"
          role="tab"
          aria-selected={selectedHand === "left"}
          className={`p1-hand-tab ${selectedHand === "left" ? "is-active" : ""}`}
          onClick={() => onSelectHand("left")}
        >
          <strong>左手训练</strong>
          <span>{assessedByHand.left ? "已有记录" : "待训练"}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={selectedHand === "right"}
          className={`p1-hand-tab ${selectedHand === "right" ? "is-active" : ""}`}
          onClick={() => onSelectHand("right")}
        >
          <strong>右手训练</strong>
          <span>{assessedByHand.right ? "已有记录" : "待训练"}</span>
        </button>
      </div>

      <div className="p1-actions">
        <button
          type="button"
          className="p1-btn p1-btn-primary"
          onClick={() => onStartTraining("extension")}
        >
          <Play size={20} />
          开始{handText}训练
        </button>
      </div>

      {toast && <div className="p2-toast is-visible">{toast}</div>}

      <BottomSheet
        open={infoOpen}
        title="数据来源与说明"
        onClose={() => setInfoOpen(false)}
      >
        <InfoList
          rows={[
            { label: "数据来源", value: sourceLabel },
            { label: "采样频率", value: "30 Hz · 15 自由度关节角" },
            { label: "未接入通道", value: "张力、IMU（未连接实体手套）" },
            {
              label: "指标说明",
              value: "角度、协同与流畅度均由端侧关节角确定性计算",
            },
            { label: "方案来源", value: "离线默认方案，可由手部评估结果调整重点" },
          ]}
        />
        <p className="sheet-note">仅供居家康复参考，不构成医疗诊断；如有疼痛请立即停止。</p>
        <div className="sheet-footer-links">
          <button
            type="button"
            className="sheet-lab-link"
            onClick={() => {
              clearPracticeRecords();
              void clearLocalArchive();
              setBaseline(null);
              setPrescription(null);
              setAssessedByHand({ left: false, right: false });
              setInfoOpen(false);
              setToast("已重置评估与档案记录");
            }}
          >
            重置评估记录
          </button>
          <button
            type="button"
            className="sheet-lab-link"
            onClick={() => {
              setInfoOpen(false);
              navigate("/lab");
            }}
          >
            开发者实验室
          </button>
        </div>
      </BottomSheet>

      <BottomSheet
        open={gloveOpen}
        title="手套未连接"
        onClose={() => setGloveOpen(false)}
      >
        <p className="sheet-lead">当前未连接 BLE 手套</p>
        <div className="sheet-actions">
          <button
            type="button"
            className="sheet-btn"
            onClick={() => setGloveOpen(false)}
          >
            知道了
          </button>
          <button
            type="button"
            className="sheet-btn is-primary"
            onClick={() => {
              setGloveOpen(false);
              onPreviewMock();
            }}
          >
            预览仿真测试源
          </button>
        </div>
      </BottomSheet>
    </div>
  );
}

function BrandLogoIcon() {
  return (
    <svg viewBox="0 0 28 28" width="24" height="24" aria-hidden="true">
      {/* 五指自然微张的医疗科技手掌剪影 */}
      <g fill="none" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round">
        <path d="M8.6 18.2 L5.1 13.4" strokeWidth="2.55" />
        <path d="M9.6 14.5 L8.8 7.8" strokeWidth="2.35" />
        <path d="M12.8 13.8 L12.8 5.4" strokeWidth="2.45" />
        <path d="M16.0 14.1 L16.6 6.8" strokeWidth="2.35" />
        <path d="M18.9 15.4 L20.0 9.6" strokeWidth="2.15" />
      </g>
      <path
        d="M8.2 14.2 C10.4 13.2, 17.6 13.2, 20.0 14.8 L20.0 17.8 C20.0 21.5, 17.4 23.8, 13.9 23.8 C10.6 23.8, 8.2 21.5, 8.2 18.0 Z"
        fill="#FFFFFF"
      />
      {/* 掌心柔和科技感知弧线与光点 */}
      <path
        d="M11.2 18.6 C12.4 17.2, 15.4 17.2, 16.8 18.6"
        fill="none"
        stroke="#2563EB"
        strokeWidth="1.35"
        strokeLinecap="round"
        opacity="0.72"
      />
      <circle cx="14" cy="20.4" r="1.45" fill="#38BDF8" />
    </svg>
  );
}

function AppleIcon() {
  return (
    <svg viewBox="0 0 28 28" width="24" height="24" aria-hidden="true">
      <defs>
        <linearGradient id="p1-apple-body" x1="20%" y1="10%" x2="85%" y2="95%">
          <stop offset="0%" stopColor="#FB7185" />
          <stop offset="45%" stopColor="#EF4444" />
          <stop offset="100%" stopColor="#DC2626" />
        </linearGradient>
      </defs>
      {/* 果蒂与嫩叶 */}
      <path
        d="M14 9.2 C14 6.6, 14.9 4.7, 16.5 3.8"
        fill="none"
        stroke="#92400E"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
      <path
        d="M14.8 7.0 C16.6 4.4, 20.1 4.0, 21.8 5.2 C20.6 7.8, 17.4 8.5, 14.8 7.0 Z"
        fill="#10B981"
      />
      <path
        d="M16.1 6.6 C17.6 5.9, 19.2 5.6, 20.5 5.6"
        fill="none"
        stroke="#A7F3D0"
        strokeWidth="0.9"
        strokeLinecap="round"
      />
      {/* 饱满红苹果主体 */}
      <path
        d="M14 9.2 C11.2 7.5, 6.2 8.4, 5.6 13.8 C5.0 19.4, 9.0 24.4, 12.1 24.4 C13.1 24.4, 13.6 23.7, 14 23.7 C14.4 23.7, 14.9 24.4, 15.9 24.4 C19.0 24.4, 23.0 19.4, 22.4 13.8 C21.8 8.4, 16.8 7.5, 14 9.2 Z"
        fill="url(#p1-apple-body)"
      />
      {/* 左上侧高光弧 */}
      <path
        d="M9.0 11.8 C8.1 13.0, 8.0 14.9, 8.6 16.4"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="1.7"
        strokeLinecap="round"
        opacity="0.58"
      />
      <circle cx="9.8" cy="18.3" r="0.85" fill="#FFFFFF" opacity="0.5" />
    </svg>
  );
}

function PinchIcon() {
  return (
    <svg viewBox="0 0 28 28" width="24" height="24" aria-hidden="true">
      {/* 后方自然舒展的辅助手指剪影（浅蓝，强化“手势”识别度） */}
      <path
        d="M17.2 11.2 L20.0 5.4 C20.5 4.4, 21.7 4.2, 22.4 4.9 C23.0 5.5, 23.0 6.5, 22.5 7.4 L20.2 12.2 Z"
        fill="#93C5FD"
      />
      <path
        d="M20.2 13.4 L23.5 8.8 C24.1 8.0, 25.2 8.0, 25.8 8.7 C26.3 9.4, 26.2 10.4, 25.6 11.1 L22.2 15.8 Z"
        fill="#BFDBFE"
      />
      {/* 手掌主轮廓 + 弯曲食指 + 上抬拇指（标准侧面捏合手势） */}
      <path
        d="M22.8 14.8 C24.2 16.5, 23.8 19.6, 21.6 21.6 C19.4 23.6, 15.4 23.8, 12.2 21.5 C10.4 20.2, 9.2 18.2, 9.3 16.5 C9.4 15.4, 10.4 14.8, 11.5 15.1 C12.5 15.4, 13.0 16.4, 13.6 17.4 C14.6 19.0, 16.8 19.4, 18.2 18.2 C19.3 17.2, 19.4 15.2, 18.5 13.8 C17.4 12.1, 15.6 10.6, 13.8 10.5 C12.6 10.4, 11.8 11.2, 11.4 12.0 C10.9 12.9, 9.8 13.1, 9.1 12.4 C8.4 11.7, 8.5 10.3, 9.3 9.2 C10.8 7.2, 13.6 6.4, 16.3 7.5 C18.9 8.5, 21.2 11.4, 22.8 14.8 Z"
        fill="#1E6BFF"
      />
      {/* 指腹接触高光点与对指触点波纹 */}
      <circle cx="9.6" cy="13.8" r="1.9" fill="#0EA5E9" />
      <circle cx="9.6" cy="13.8" r="0.8" fill="#E0F2FE" />
      <path
        d="M6.4 11.4 L4.7 10.3 M5.7 13.8 L3.7 13.8 M6.4 16.2 L4.7 17.3"
        stroke="#38BDF8"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
