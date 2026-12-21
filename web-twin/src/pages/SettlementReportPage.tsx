import { SessionSummary } from "../features/experience/report/SessionSummary";
import { ProgressTrend } from "../features/experience/report/ProgressTrend";
/**
 * P04 训练结算报告（对齐 AI绕指柔_P04_训练结算报告.svg，浅色医疗卡片风格）：
 * 顶卡大号综合分 + 五维生物力学雷达图 + 3 条精简建议 + 紧凑主观疲劳点选 +
 * 双操作按钮（问问 AI 助手 / 同步至康复档案）。
 */

import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Bot,
  Check,
  ChevronLeft,
  Heart,
  Info,
  RotateCcw,
  Volume2,
  VolumeX,
} from "lucide-react";

import { playCoachClip, speakText, stopSpeaking } from "../adapters/voiceBridge";
import { buildPostSessionEncouragement } from "../training/personalizedGreeting";
import { BottomSheet, InfoList } from "../components/BottomSheet";
import {
  buildShortRecommendations,
} from "../evaluator/fiveDimEvaluator";
import { syncSingleRecordInBackground } from "../storage/cloudSync";
import {
  getPendingSettlement,
  loadSessionRecords,
  saveCompletedSession,
  singleFingerKey,
  setPendingSettlement,
  TASK_MODE_LABELS_ZH,
} from "../storage/localArchive";
import {
  handLabelZh,
  loadSelectedHand,
  markFirstPracticeCompleted,
} from "../training/baselineStore";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import type {
  FiveDimAssessment,
  FiveDimScores,
  TrainingHand,
} from "../types/protocol";

const FATIGUE_OPTIONS = [
  { level: 1, label: "轻松", emoji: "😊" },
  { level: 2, label: "舒适", emoji: "🙂" },
  { level: 3, label: "微累", emoji: "😐" },
  { level: 4, label: "较累", emoji: "😓" },
  { level: 5, label: "疲劳", emoji: "🥵" },
] as const;

const RADAR_AXES: readonly { key: keyof FiveDimScores; label: string }[] = [
  { key: "rom", label: "活动度" },
  { key: "smoothness", label: "流畅度" },
  { key: "synergy", label: "协同性" },
  { key: "compensation", label: "抗代偿" },
  { key: "completion", label: "完成度" },
];

export type NextTrainingStep = "extension" | "pinch" | "games";

export function SettlementReportPage({
  onBack,
  onAskAssistant,
  onSavedToArchive,
  onSaveAndContinue,
}: {
  onBack: () => void;
  onAskAssistant: (hand: TrainingHand) => void;
  onSavedToArchive: () => void;
  onSaveAndContinue?: (next: NextTrainingStep, hand: TrainingHand) => void;
}) {
  const pending = useMemo(() => getPendingSettlement(), []);
  const existingRecords = useMemo(() => loadSessionRecords(), []);
  const fallbackRecord = existingRecords[0] ?? null;
  const initialSave = useMemo(() => ({ run: null as Promise<void> | null }), []);
  const [upload, setUpload] = useState("");
  useEffect(() => {
    if (!pending?.assessment.execution || !pending.frames.length ||
        pending.frames.some(f => !["vision_front", "vision_rear"].includes(f.source)) ||
        pending.assessment.dataHonesty.sourcesUsed.length !== 1 ||
        pending.assessment.dataHonesty.sourcesUsed.includes("mock_glove")) return;
    initialSave.run ??= saveCompletedSession(pending).then(async saved => {
      const synced = await syncSingleRecordInBackground(saved, pending.frames);
      setUpload(synced ? "已自动回传" : "已保存在本机，待同步");
    }).catch(() => setUpload("自动保存失败，请点击保存记录"));
  }, [pending, initialSave]);

  const baseAssessment: FiveDimAssessment | null =
    pending?.assessment ?? fallbackRecord?.assessment ?? null;
  const sessionHand: TrainingHand =
    pending?.handedness ?? fallbackRecord?.handedness ?? loadSelectedHand();

  const [fatigue, setFatigue] = useState<number>(
    baseAssessment?.userFeedback.fatigue ?? 0
  );
  const [honestyOpen, setHonestyOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [encouragementSpeaking, setEncouragementSpeaking] = useState(false);

  // 刚完成一个训练环节进入结算页时，按所处环节播报对应预制百炼暖声引导（避免最后一步还说“下一组”）
  useEffect(() => {
    if (!pending || !baseAssessment || !pending.frames.length || pending.completedReps < pending.targetReps ||
      pending.frames.some(f => f.source === "mock_glove") || !baseAssessment.dataHonesty.sourcesUsed.length ||
      baseAssessment.dataHonesty.sourcesUsed.includes("mock_glove")) return;
    if (baseAssessment.mode === "twin_single_finger" || baseAssessment.execution) return;
    let clipId: string;
    let fallbackText: string;
    if (
      baseAssessment.mode === "twin_extension" ||
      baseAssessment.mode === "baseline_rom"
    ) {
      clipId = "stage_done_ext";
      fallbackText =
        "五指伸展已完成，做得很好！您可以保存本次记录，或者点击下方继续拇指对指练习。";
    } else if (baseAssessment.mode === "twin_pinch") {
      clipId = "stage_done_pinch";
      fallbackText =
        "拇指对指已完成，真棒！您可以保存本次记录，或者点击下方进入趣味游戏。";
    } else {
      clipId = "stage_done_all";
      fallbackText =
        "今天的康复训练已经全部完成，做得非常棒！您可以保存查看报告，或者再继续训练一轮哦。";
    }
    const timer = window.setTimeout(() => {
      playCoachClip(clipId, fallbackText);
    }, 350);
    return () => {
      window.clearTimeout(timer);
      stopSpeaking();
    };
  }, [pending, baseAssessment]);

  if (!baseAssessment) {
    return (
      <div className="p4">
        <header className="p4-topbar">
          <button
            type="button"
            className="p4-back"
            aria-label="返回"
            onClick={onBack}
          >
            <ChevronLeft size={22} />
          </button>
          <h1 className="p4-title">训练结算报告</h1>
          <span className="p4-spacer" />
        </header>
        <div className="p4-empty">
          <p>暂无待结算的训练记录</p>
          <button
            type="button"
            className="p1-btn p1-btn-primary"
            onClick={onBack}
          >
            返回首页开始训练
          </button>
        </div>
      </div>
    );
  }

  const enrichedAssessment: FiveDimAssessment = {
    ...baseAssessment,
    userFeedback: {
      fatigue,
      mood: "unknown",
      note: "",
    },
  };

  const run = enrichedAssessment.execution;
  const stop = run && { timeout: "达到有效时长上限", target: "达到目标", manual: "提前结束",
    revoked: "方案已撤回或被替换", discomfort: "不适暂停" }[run.stop];
  const recommendations = run && ["discomfort", "revoked"].includes(run.stop)
    ? [] : buildShortRecommendations(enrichedAssessment);
  const focusLabel =
    enrichedAssessment.weakestFinger >= 0
      ? `重点：${FINGER_NAMES_ZH[enrichedAssessment.weakestFinger]}`
      : "五指表现均衡";
  const isMock = enrichedAssessment.dataHonesty.sourcesUsed.includes("mock_glove") ||
    Boolean(pending?.frames.some(frame => frame.source === "mock_glove"));
  if (isMock || (run && (enrichedAssessment.dataHonesty.sourcesUsed.length !== 1 || !["vision_rear", "vision_front"].includes(enrichedAssessment.dataHonesty.sourcesUsed[0]))) || (pending && !pending.frames.length) || !enrichedAssessment.dataHonesty.sourcesUsed.length) {
    return <div className="p4"><section className="p4-empty">
      <h2>{isMock ? "动作预览已结束" : "没有可用的运动记录"}</h2>
      <p>{isMock ? "仿真数据不计入评估、档案或个人训练进度。" : "请重新取景后再试，本次不生成评分。"}</p>
      <button type="button" className="p1-btn p1-btn-primary"
        onClick={() => { setPendingSettlement(null); onBack(); }}>返回首页</button>
    </section></div>;
  }

  const session = pending ?? fallbackRecord!;
  const { completedReps, targetReps } = session;
  const encouragement = buildPostSessionEncouragement({
    hand: sessionHand,
    assessment: enrichedAssessment,
    completedReps,
    targetReps,
    fatigue,
    stopReason: run?.stop,
    previousRecords: existingRecords.filter(
      (r) => r.sessionId !== enrichedAssessment.sessionId
    ),
  });
  const handleToggleEncouragementSpeak = () => {
    if (encouragementSpeaking) {
      stopSpeaking();
      setEncouragementSpeaking(false);
      return;
    }
    stopSpeaking();
    setEncouragementSpeaking(true);
    const started = speakText(encouragement.spokenText, () =>
      setEncouragementSpeaking(false)
    );
    if (!started) setEncouragementSpeaking(false);
  };
  const sources = enrichedAssessment.dataHonesty.sourcesUsed;
  const sourceLabel = sources.map(v => v === "vision_front" ? "前置摄像头" :
    v === "vision_rear" ? "后置摄像头" : "来源未核实").join("、");
  const taskLabel = TASK_MODE_LABELS_ZH[enrichedAssessment.mode] ?? "手部训练";
  const targetFinger = enrichedAssessment.singleFinger?.targetFinger ?? pending?.targetFinger;
  const measuredRange = enrichedAssessment.singleFinger?.range ?? pending?.singleFingerRom;
  const comparable = existingRecords.filter(r =>
    r.sessionId !== enrichedAssessment.sessionId && r.handedness === sessionHand &&
    (r.mode !== "twin_single_finger" || (!!singleFingerKey(r.assessment) &&
      singleFingerKey(r.assessment) === singleFingerKey(enrichedAssessment))) &&
    r.mode === enrichedAssessment.mode && r.targetReps === targetReps &&
    ((!run && !r.assessment.execution) || (run && run.prescriptionId === r.assessment.execution?.prescriptionId &&
      run.version === r.assessment.execution.version && run.algorithm === r.assessment.execution.algorithm && run.calibrationAt === r.assessment.execution.calibrationAt)) &&
    r.createdAt < session.createdAt && r.assessment.dataHonesty.sourcesUsed.length === 1 &&
    sources.length === 1 && sources[0] === r.assessment.dataHonesty.sourcesUsed[0] &&
    (sources[0] === "vision_front" || sources[0] === "vision_rear")
  ).slice(0, 6).reverse();
  const trend = [...comparable, session].map(r => ({
    id: r.assessment.sessionId, dateLabel: new Date(r.createdAt).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }),
    value: r.completedReps,
  }));
  const sameHandHistory = existingRecords.some(r => r.handedness === sessionHand && r.sessionId !== enrichedAssessment.sessionId);
  const persistIfNeeded = async () => {
    if (saving || !pending) return;
    setSaving(true);
    try {
      await initialSave.run;
      const frames = pending?.frames ?? [];
      const saved = await saveCompletedSession({
        assessment: enrichedAssessment,
        handedness: sessionHand,
        completedReps: pending?.completedReps ?? fallbackRecord?.completedReps ?? 0,
        targetReps: pending?.targetReps ?? fallbackRecord?.targetReps ?? 10,
        frames,
        createdAt: pending?.createdAt ?? fallbackRecord?.createdAt ?? Date.now(),
      });
      markFirstPracticeCompleted();
      setPendingSettlement(null);
      // 0ms 本地落盘后，静默在后台推送至云端（断网自动留待下次补传，不阻塞页面跳转）
      void syncSingleRecordInBackground(saved, frames);
    } finally {
      setSaving(false);
    }
  };

  // 按标准三步链路推导下一项：五指伸展 -> 拇指对指 -> 趣味游戏 -> 再练一轮
  const nextStepInfo: {
    step: NextTrainingStep;
    label: string;
    isRestart?: boolean;
  } =
    enrichedAssessment.mode === "twin_extension" ||
    enrichedAssessment.mode === "baseline_rom"
      ? { step: "pinch", label: "继续：拇指对指" }
      : enrichedAssessment.mode === "twin_pinch"
        ? { step: "games", label: "进入趣味游戏" }
        : { step: "extension", label: "再来一轮训练", isRestart: true };

  const handleSaveToArchive = async () => {
    await persistIfNeeded();
    setSavedToast("已保存至康复档案");
    window.setTimeout(() => {
      onSavedToArchive();
    }, 320);
  };

  const handleSaveAndContinue = async () => {
    if (fatigue >= 4) return;
    await persistIfNeeded();
    if (run && (!run.next || run.stop !== "target")) return onBack();
    if (onSaveAndContinue) {
      onSaveAndContinue(run?.next ?? nextStepInfo.step, sessionHand);
    } else {
      onSavedToArchive();
    }
  };

  const handleAskAssistant = async () => {
    await persistIfNeeded();
    onAskAssistant(sessionHand);
  };

  return (
    <div className="p4">
      <header className="p4-topbar">
        <button
          type="button"
          className="p4-back"
          aria-label="返回"
          onClick={onBack}
        >
          <ChevronLeft size={22} />
        </button>
        <h1 className="p4-title">训练结算报告</h1>
        <button
          type="button"
          className="p4-info-btn"
          aria-label="评估数据来源说明"
          onClick={() => setHonestyOpen(true)}
        >
          <Info size={19} />
        </button>
      </header>

      <div className="p4-scroll">
        {run && <section className="care-card">
          <strong>训练方案 V{run.version ?? "待同步"} · {upload}</strong>
          <div>{run.flexDeg ? "握拳 ≥" + run.flexDeg + "° / 张开 ≤" + run.openDeg + "°" :
            "对指距离比 ≤" + run.pinchRatio + " / 松开 ≥" + run.releaseRatio} · 保持 {run.holdMs/1000}s</div>
          <div>{run.flexDeg ? run.sets + " 组 × " + run.reps + " 次 · 组间 " + run.restMs/1000 + "s" : "每指 " + run.reps + " 次"}
           {" · "}有效上限 {run.limitMs/1000}s · 追踪中断 {run.interruptions} 次</div>
        </section>}
        <section
          className={`p4-care-banner is-${encouragement.tone}`}
          aria-label="AI 暖心鼓励"
        >
          <div className="p4-care-head">
            <span className="p4-care-tag">
              <Heart size={13} />
              {encouragement.tag}
            </span>
            <button
              type="button"
              className="p4-care-speak"
              onClick={handleToggleEncouragementSpeak}
              aria-label={encouragementSpeaking ? "停止朗读鼓励语" : "朗读鼓励语"}
            >
              {encouragementSpeaking ? <VolumeX size={13} /> : <Volume2 size={13} />}
              <span>{encouragementSpeaking ? "停止" : "朗读"}</span>
            </button>
          </div>
          <h3>{encouragement.title}</h3>
          <p>{encouragement.body}</p>
        </section>
        <SessionSummary data={{
          sessionId: enrichedAssessment.sessionId, revision: 1, kind: completedReps ? "valid" : "insufficient",
          hand: sessionHand, finger: targetFinger ?? null, taskLabel, sourceLabel, completedReps, targetReps,
          activeDurationMs: run?.activeMs ?? enrichedAssessment.durationSec * 1000,
          stopReason: stop ?? (completedReps >= targetReps ? "已达到本轮目标" : "本轮目标未完成"),
          qualityNote: null,
          uncountedReasons: pending?.uncountedReasons ?? enrichedAssessment.singleFinger?.uncountedReasons ?? [], syncStatusLabel: pending ? upload || (run ? "保存中" : "待保存") :
            enrichedAssessment.syncStatus === "synced" ? "已同步" : "本机记录",
        }} canSubmitFeedback={false} onIntent={() => undefined} />
        <ProgressTrend data={{
          comparability: comparable.length ? "comparable" : sameHandHistory ? "incomparable" : "insufficient",
          metricLabel: "完成次数", unit: "次", sourceLabel,
          scopeLabel: handLabelZh(sessionHand) + " · " + taskLabel + " · 目标 " + targetReps + " 次",
          reasonText: comparable.length ? "仅比较相同手别、任务、目标次数和镜头的完成量。角度和保持时间可能不同。" :
            "尚无同侧、同任务、同目标次数且镜头一致的历史记录。",
          points: comparable.length ? trend : [],
        }} />

        {/* 单指任务不凑齐五指雷达分，仅展示目标指实测行程范围 */}
        {enrichedAssessment.mode === "twin_single_finger" ? (
          <section className="p4-card" aria-label="单指实测范围">
            <div className="p4-card-head">
              <h2>
                {targetFinger
                  ? `${FINGER_NAMES_ZH[targetFinger]}实测范围`
                  : "单指实测范围"}
              </h2>
              <button
                type="button"
                className={`p4-source-pill ${isMock ? "is-mock" : ""}`}
                onClick={() => setHonestyOpen(true)}
              >
                {isMock ? "仿真评估" : "视觉评估"}
                <Info size={13} />
              </button>
            </div>
            {measuredRange ? (
              <div className="p4-card-foot">
                <span className="p4-focus-badge is-ok">
                  实测屈伸范围 {Math.round(measuredRange.minOpenDeg)}° ～{" "}
                  {Math.round(measuredRange.maxFlexDeg)}°（行程{" "}
                  {Math.round(
                    measuredRange.maxFlexDeg -
                      measuredRange.minOpenDeg
                  )}
                  °）
                </span>
              </div>
            ) : (
              <p className="p4-empty" style={{ padding: "12px 0" }}>
                有效单指帧不足，暂未计算活动范围。
              </p>
            )}
          </section>
        ) : (
          <section className="p4-card" aria-label="五维生物力学评估">
            <div className="p4-card-head">
              <h2>五维能力评估</h2>
              <button
                type="button"
                className={`p4-source-pill ${isMock ? "is-mock" : ""}`}
                onClick={() => setHonestyOpen(true)}
              >
                {isMock ? "仿真评估" : "视觉评估"}
                <Info size={13} />
              </button>
            </div>

            <FiveDimRadarSvg dimensions={enrichedAssessment.dimensions} />

            <div className="p4-card-foot">
              <span
                className={`p4-focus-badge ${
                  enrichedAssessment.weakestFinger >= 0 ? "is-weak" : "is-ok"
                }`}
              >
                {focusLabel}
              </span>

            </div>
          </section>
        )}

        {/* 康复建议卡（3 条精简短句 + 快捷问 AI 助手） */}
        <section className="p4-card" aria-label="康复建议">
          <div className="p4-card-head">
            <h2>本次康复建议</h2>
            <button
              type="button"
              className="p4-source-pill"
              disabled={saving}
              onClick={() => void handleAskAssistant()}
            >
              <Bot size={13} />
              问问 AI
            </button>
          </div>
          <ul className="p4-tips">
            {recommendations.map((tip, idx) => (
              <li key={idx}>
                <span className="p4-tip-num">{idx + 1}</span>
                <span>{tip}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* 轻量化主观疲劳校准（1 行点选，可跳过） */}
        <section className="p4-card p4-fatigue-card" aria-label="主观疲劳反馈">
          <div className="p4-card-head">
            <h2>本次体感疲劳（可选）</h2>
            {fatigue > 0 && (
              <span className="p4-fatigue-val">
                {FATIGUE_OPTIONS[fatigue - 1].label}
              </span>
            )}
          </div>
          <div className="p4-fatigue-row">
            {FATIGUE_OPTIONS.map((opt) => (
              <button
                key={opt.level}
                type="button"
                className={`p4-fatigue-btn ${fatigue === opt.level ? "is-active" : ""}`}
                onClick={() =>
                  setFatigue((cur) => (cur === opt.level ? 0 : opt.level))
                }
              >
                <span className="p4-fatigue-emoji">{opt.emoji}</span>
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        </section>
      </div>

      {/* 底部双操作按钮：仅保存记录 / 保存并继续下一项 */}
      <div className="p4-actions">
        <button
          type="button"
          className="p4-btn is-secondary"
          disabled={saving}
          onClick={() => void handleSaveToArchive()}
        >
          <Check size={18} />
          {saving ? "保存中…" : "保存记录"}
        </button>
        <button
          type="button"
          className="p4-btn is-primary"
          disabled={saving || fatigue >= 4}
          onClick={() => void (enrichedAssessment.mode === "twin_single_finger" ? handleAskAssistant() : handleSaveAndContinue())}
        >
          {nextStepInfo.isRestart ? (
            <RotateCcw size={18} />
          ) : (
            <ArrowRight size={18} />
          )}
          {fatigue >= 4 ? "请先休息" : enrichedAssessment.mode === "twin_single_finger" ? "保存并问助手" : run && (!run.next || run.stop !== "target") ? "返回首页" : nextStepInfo.label}
        </button>
      </div>

      {savedToast && <div className="p2-toast is-visible">{savedToast}</div>}

      <BottomSheet
        open={honestyOpen}
        title="评估口径与数据说明"
        onClose={() => setHonestyOpen(false)}
      >
        <InfoList
          rows={[
            {
              label: "数据来源",
              value: enrichedAssessment.dataHonesty.sourcesUsed.join(" / "),
            },
            {
              label: "未接入通道",
              value:
                enrichedAssessment.dataHonesty.missingChannels.length > 0
                  ? `${enrichedAssessment.dataHonesty.missingChannels.join("、")}（纯视觉模式）`
                  : "已全通道接入",
            },
            {
              label: "评估范围",
              value: "基于端侧视觉追踪实时记录动作表现",
            },
            {
              label: "同步状态",
              value: pending ? "待保存，云端账号联网后自动同步" :
                fallbackRecord?.assessment.syncStatus === "synced" ? "已同步" : "已保存在本机",
            },
          ]}
        />
        <p className="sheet-note">
          {enrichedAssessment.dataHonesty.note}
        </p>
      </BottomSheet>
    </div>
  );
}

function FiveDimRadarSvg({ dimensions }: { dimensions: FiveDimScores }) {
  const cx = 140;
  const cy = 112;
  const maxR = 72;
  const rings = [0.25, 0.5, 0.75, 1];

  const pointAt = (axisIdx: number, ratio: number): [number, number] => {
    const angle = -Math.PI / 2 + (axisIdx * 2 * Math.PI) / RADAR_AXES.length;
    return [cx + Math.cos(angle) * maxR * ratio, cy + Math.sin(angle) * maxR * ratio];
  };

  const dataPts = RADAR_AXES.map((axis, idx) =>
    pointAt(idx, Math.max(0.08, Math.min(1, dimensions[axis.key] / 100)))
  );
  const polygonStr = dataPts
    .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
    .join(" ");

  return (
    <svg viewBox="0 0 280 226" className="p4-radar" role="img" aria-label="五维生物力学雷达图">
      <defs>
        <linearGradient id="p4-radar-fill" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#1E6BFF" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#0EA5E9" stopOpacity="0.16" />
        </linearGradient>
      </defs>

      {/* 同心五边形网格 */}
      {rings.map((r) => {
        const ringPts = RADAR_AXES.map((_, idx) => pointAt(idx, r))
          .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
          .join(" ");
        return (
          <polygon
            key={r}
            points={ringPts}
            fill="none"
            stroke="#E2E8F0"
            strokeWidth={r === 1 ? 1.4 : 1}
          />
        );
      })}

      {/* 放射轴线 */}
      {RADAR_AXES.map((_, idx) => {
        const [x, y] = pointAt(idx, 1);
        return (
          <line
            key={idx}
            x1={cx}
            y1={cy}
            x2={x}
            y2={y}
            stroke="#E2E8F0"
            strokeWidth="1"
          />
        );
      })}

      {/* 能力多边形 */}
      <polygon
        points={polygonStr}
        fill="url(#p4-radar-fill)"
        stroke="#1E6BFF"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />

      {/* 顶点圆点 */}
      {dataPts.map(([x, y], idx) => (
        <circle
          key={idx}
          cx={x}
          cy={y}
          r="4"
          fill="#FFFFFF"
          stroke="#1E6BFF"
          strokeWidth="2.4"
        />
      ))}

      {/* 维度名称 + 数值标签 */}
      {RADAR_AXES.map((axis, idx) => {
        const [lx, ly] = pointAt(idx, 1.32);
        const val = Math.round(dimensions[axis.key]);
        return (
          <g key={axis.key} transform={`translate(${lx.toFixed(1)}, ${ly.toFixed(1)})`}>
            <text
              textAnchor="middle"
              y="-2"
              fill="#334155"
              fontSize="12"
              fontWeight="700"
            >
              {axis.label}
            </text>
            <text
              textAnchor="middle"
              y="13"
              fill="#1E6BFF"
              fontSize="12"
              fontWeight="800"
            >
              {val}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
