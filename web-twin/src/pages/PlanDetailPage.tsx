import type { DynamicTaskKind } from "../training/planTasks";
import { Gamepad2 } from "lucide-react";
import { actionContext } from "../offlineAgent/cardActions";
import { readMemory } from "../storage/coachMemory";
/**
 * P05b 个性化康复方案详情页（图形化 + 精细矢量循环动图演示 + 竖排四周目标）：
 * 1. 顶部精简蓝卡：左/右手高亮小图 + 当前角度→渐进目标进度条（去冗长文本）；
 * 2. 强度三档切换（轻柔 / 常规 / 进阶）+ 一键「云端定制」联动 LongCat-2.5 重生成；
 * 3. 核心区「今日训练清单」：3 项精细 60fps 矢量循环动图（五指伸展 / 抓取苹果 / 拇指对指），
 *    自动适配左右手与重点弱指，点击可放大慢看并一键直达该项训练；
 * 4. 保留竖排「方案依据与使用说明」，并动态结合用户的左右手与重点弱指。
 */

import { useMemo, useState } from "react";
import {
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Play,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

import {
  requestCloudPrescription,
} from "../adapters/backendClient";
import { adoptPlan } from "../storage/cloudSync";
import { BottomSheet } from "../components/BottomSheet";
import { HandIllustration } from "../components/HandIllustration";
import {
  RehabMotionDemo,

} from "../components/RehabMotionDemo";
import { generateOfflinePrescription } from "../offlineAgent/ruleAssistant";
import { readMinutes } from "../storage/coachPreferences";
import {
  loadAdoptedPrescription,
  loadSessionRecords,
} from "../storage/localArchive";
import { handLabelZh, loadBaseline } from "../training/baselineStore";
import {
  buildTodayPlanState,
  computePlanDiffRows,
} from "../training/planTasks";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import type { RehabPrescription, TrainingHand } from "../types/protocol";

interface DrillCardItem {
  kind: DynamicTaskKind;
  title: string;
  minutes: number;
  cue: string;
  steps: readonly string[];
  accent: "blue" | "rose" | "emerald";
}

export function PlanDetailPage({
  draft,
  hand,
  onBack,
  onAdopted,
  onStartActivity,
}: {
  draft?: RehabPrescription | null;
  hand: TrainingHand;
  onBack: () => void;
  onAdopted: () => void;
  onStartActivity?: (kind: DynamicTaskKind) => void;
}) {
  const allRecords = useMemo(() => loadSessionRecords(), []);
  const handRecords = useMemo(
    () => allRecords.filter((r) => r.handedness === hand),
    [allRecords, hand]
  );
  const latestAssessment = handRecords.find(r => r.mode !== "twin_single_finger" && r.mode !== "game_orchard")?.assessment ?? null;
  const baseline = useMemo(() => loadBaseline(hand), [hand]);
  const adoptedPlan = useMemo(() => loadAdoptedPrescription(hand), [hand]);
  const preferredMinutes = useMemo(() => readMinutes(hand), [hand]);
  const handZh = handLabelZh(hand);
  const [openedContext] = useState(() => actionContext(hand));
  const canPlan = readMemory(hand).reason !== "discomfort" && Boolean((latestAssessment?.fingerRom ?? baseline?.fingerRom)?.some(v => v > 0)) &&
    (handRecords[0]?.assessment.userFeedback.fatigue ?? 0) < 4;

  const initialPlan = useMemo(
    () =>
      draft ??
      adoptedPlan ??
      generateOfflinePrescription({
        hand,
        latestAssessment,
        baseline,
        availableMinutes: preferredMinutes,
      }),
    [draft, adoptedPlan, hand, latestAssessment, baseline, preferredMinutes]
  );

  const [difficulty, setDifficulty] = useState<1 | 2 | 3>(initialPlan.difficulty);
  const [cloudPlanOverride, setCloudPlanOverride] =
    useState<RehabPrescription | null>(null);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudTip, setCloudTip] = useState<string | null>(null);
  const [previewDrill, setPreviewDrill] = useState<DrillCardItem | null>(null);

  // 为三档强度实时算出真实渐进目标角，按钮上直接显示
  const tierPreviews = useMemo(
    () =>
      ([1, 2, 3] as const).map((level) => {
        const rx = generateOfflinePrescription({
          hand,
          latestAssessment,
          baseline,
          availableMinutes: preferredMinutes,
          difficultyOverride: level,
        });
        return {
          level,
          label: level === 1 ? "轻柔" : level === 2 ? "常规" : "进阶",
          deg: Math.round(rx.targetFlexionDeg),
          min: rx.planSummary.durationMin,
        };
      }),
    [hand, latestAssessment, baseline, preferredMinutes]
  );

  const activePlan = useMemo(() => {
    if (cloudPlanOverride && cloudPlanOverride.difficulty === difficulty) {
      return cloudPlanOverride;
    }
    if (difficulty === initialPlan.difficulty) return initialPlan;
    return generateOfflinePrescription({
      hand,
      latestAssessment,
      baseline,
      availableMinutes: preferredMinutes,
      difficultyOverride: difficulty,
    });
  }, [cloudPlanOverride, difficulty, initialPlan, hand, latestAssessment, baseline, preferredMinutes]);

  const focusFinger =
    activePlan.focusFingers[0] ??
    (latestAssessment && latestAssessment.weakestFinger >= 0
      ? latestAssessment.weakestFinger
      : baseline && baseline.weakestFinger >= 0
        ? baseline.weakestFinger
        : -1);
  const focusName = focusFinger >= 0 ? FINGER_NAMES_ZH[focusFinger] : null;

  const fingerRomArr = latestAssessment?.fingerRom ?? baseline?.fingerRom ?? null;
  const currentFingerDeg =
    focusFinger >= 0 && fingerRomArr
      ? Math.round(fingerRomArr[focusFinger])
      : fingerRomArr
        ? Math.round(
            (fingerRomArr[1] + fingerRomArr[2] + fingerRomArr[3] + fingerRomArr[4]) /
              4
          )
        : null;
  const targetDeg = activePlan.targetFlexionDeg;
  const progressPct =
    currentFingerDeg !== null && targetDeg > 0
      ? Math.max(0, Math.min(100, Math.round((currentFingerDeg / targetDeg) * 100)))
      : 0;

  const totalMin = activePlan.planSummary.durationMin;
  const isCloudPlan = activePlan.generatedBy !== "offline_rules";

  const planState = useMemo(
    () =>
      buildTodayPlanState({
        hand,
        baseline,
        adoptedPrescription: adoptedPlan,
        handRecords,
        todayRecords: [],
        preferredMinutes,
        previewCandidate: activePlan,
      }),
    [hand, baseline, adoptedPlan, handRecords, preferredMinutes, activePlan]
  );

  const diffRows = useMemo(
    () =>
      adoptedPlan ? computePlanDiffRows(adoptedPlan, activePlan) : [],
    [adoptedPlan, activePlan]
  );
  const hasDiff = diffRows.some((r) => r.changed);

  const drills: DrillCardItem[] = useMemo(
    () =>
      planState.tasks.map((task) => ({
        kind: task.kind,
        title: task.title,
        minutes: task.estMinutes,
        cue: task.cue,
        steps: task.steps,
        accent: task.accent,
      })),
    [planState.tasks]
  );

  const stages = [
    { week: "依据", title: handZh + "记录", desc: activePlan.rationale },
    { week: "确认", title: "先确认目标", desc: "采纳后，开合训练按这里的目标角度、保持时长和组数计次。时间为估计值。" },
    { week: "结束", title: "记录感受", desc: "如果出现不适，请停止练习。下次可以根据反馈重新选择。" },
  ];

  const handleCloudRefresh = async () => {
    setCloudBusy(true);
    setCloudTip(null);
    const rx = await requestCloudPrescription({
      handedness: hand,
      latestAssessment,
      fingerRom: fingerRomArr ? [...fingerRomArr] : null,
      fatigue: latestAssessment?.userFeedback.fatigue ?? 0,
      availableMinutes: Math.min(20, initialPlan.planSummary.durationMin),
      difficultyOverride: difficulty,
      userNote: `用户在方案详情页选择${tierPreviews[difficulty - 1].label}档重新定制${handZh}方案`,
    });
    setCloudBusy(false);
    if (rx) {
      setCloudPlanOverride(rx);
      setCloudTip("已由云端智能体重新定制");
    } else {
      setCloudTip("暂未连上云端，已使用端侧方案");
    }
  };

  const handleAdopt = async () => {
    if (cloudBusy || !canPlan) return;
    if (openedContext !== actionContext(hand)) {
      setCloudTip("档案或方案已变化，请重新打开确认");
      return;
    }
    setCloudBusy(true);
    const result = await adoptPlan(hand, activePlan);
    setCloudBusy(false);
    if (result === "synced" || result === "pending") onAdopted();
    else if (result !== "changed") setCloudTip(result === "revoked"
      ? "该方案已撤回或被替代，请刷新方案" : "无法确认方案，请检查登录状态后重试");
  };

  return (
    <div className="p5b">
      <header className="p4-topbar">
        <button
          type="button"
          className="p4-back"
          aria-label="返回"
          onClick={onBack}
        >
          <ChevronLeft size={22} />
        </button>
        <h1 className="p4-title">{handZh}康复方案</h1>
        <button
          type="button"
          className="p5b-cloud-btn"
          disabled={cloudBusy || !canPlan}
          onClick={() => void handleCloudRefresh()}
        >
          {cloudBusy ? (
            <Loader2 size={14} className="p5a-spin" />
          ) : (
            <Sparkles size={14} />
          )}
          <span>云端定制</span>
        </button>
      </header>

      <div className="p5b-scroll">
        {/* 精简可视化总览蓝卡：手掌高亮 + 当前→目标进度 */}
        <section className="p5b-hero">
          <div className="p5b-pill-row">
            <span className="p5b-pill">
              <Calendar size={12} />本次候选
            </span>
            <span className="p5b-pill">
              <Sparkles size={12} />
              {isCloudPlan ? "云端智能体生成" : "端侧规则生成"}
            </span>
          </div>

          <div className="p5b-hero-main">
            <div className="p5b-hero-hand" aria-hidden="true">
              <HandIllustration
                hand={hand}
                highlightFinger={focusFinger >= 0 ? focusFinger : null}
                size={74}
              />
            </div>
            <div className="p5b-hero-info">
              <h2>{activePlan.planSummary.title}</h2>
              <div className="p5b-hero-chips">
                <span>预计 {totalMin} 分钟</span>
                <span>{activePlan.planSummary.cycles} 组</span>
                <span>{activePlan.planSummary.intensityLabel}档</span>
              </div>
              <div className="p5b-goal-bar">
                <div className="p5b-goal-labels">
                  <span>
                    {focusName ? `${focusName}当前` : "当前均值"}{" "}
                    <strong>
                      {currentFingerDeg !== null ? `${currentFingerDeg}°` : "待测"}
                    </strong>
                  </span>
                  <span>
                    目标 <strong>≥ {targetDeg}°</strong>
                  </span>
                </div>
                <div className="p5b-goal-track" aria-hidden="true">
                  <i style={{ width: `${progressPct}%` }} />
                </div>
              </div>
            </div>
          </div>

          {cloudTip && <div className="p5b-cloud-tip">{cloudTip}</div>}
        </section>

        {/* 与当前生效版对比（存在差异时明示变更项） */}
        {adoptedPlan && hasDiff && (
          <section className="p4-card" aria-label="与当前生效方案对比">
            <div className="p4-card-head">
              <h2>与当前生效版差异</h2>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
              {diffRows
                .filter((r) => r.changed)
                .map((row) => (
                  <div
                    key={row.key}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "6px 10px",
                      borderRadius: 10,
                      background: "#eff6ff",
                      color: "#1e3a8a",
                    }}
                  >
                    <span>{row.label}</span>
                    <strong>
                      {row.currentValue} → {row.candidateValue}
                    </strong>
                  </div>
                ))}
            </div>
          </section>
        )}

        {/* 训练强度三档调节 */}
        <section className="p4-card" aria-label="自主调节训练强度">
          <div className="p4-card-head">
            <h2>训练强度（随时可调）</h2>
          </div>
          <div className="p5b-diff-row">
            {tierPreviews.map((opt) => (
              <button
                key={opt.level}
                type="button"
                className={`p5b-diff-btn ${difficulty === opt.level ? "is-active" : ""}`}
                onClick={() => {
                  setDifficulty(opt.level);
                  setCloudTip(null);
                }}
              >
                <strong>{opt.label}</strong>
                <span>
                  {opt.deg}° · {opt.min}分
                </span>
              </button>
            ))}
          </div>
        </section>

        {/* 今日训练清单（精细矢量循环动图演示） */}
        <section className="p4-card" aria-label="今日训练清单与动作演示">
          <div className="p4-card-head">
            <h2>今日训练清单（约 {totalMin} 分钟）</h2>
            <span className="p5b-sub-hint">点动图看大图</span>
          </div>
          <div className="p5b-drill-list">
            {drills.map((drill, idx) => (
              <button
                key={drill.kind}
                type="button"
                className={`p5b-drill-card is-${drill.accent}`}
                onClick={() => setPreviewDrill(drill)}
              >
                {drill.kind==="games" ? <Gamepad2 size={48}/> : <RehabMotionDemo
                  kind={drill.kind}
                  hand={hand}
                  focusFinger={focusFinger}
                  size={80}
                />}
                <div className="p5b-drill-body">
                  <div className="p5b-drill-top">
                    <span className="p5b-drill-step">第 {idx + 1} 项</span>
                    <span className="p5b-drill-min">{drill.minutes} 分钟</span>
                  </div>
                  <strong>{drill.title}</strong>
                  <p>{drill.cue}</p>
                </div>
                <ChevronRight size={18} className="p5b-drill-arrow" />
              </button>
            ))}
          </div>
        </section>

        {/* 方案依据与确认步骤 */}
        <section className="p4-card" aria-label="方案依据与使用说明">
          <div className="p4-card-head">
            <h2>方案依据与使用说明</h2>
          </div>
          <ol className="p5b-stages">
            {stages.map((st) => (
              <li key={st.week}>
                <span className="p5b-week">{st.week}</span>
                <div>
                  <strong>{st.title}</strong>
                  <p>{st.desc}</p>
                </div>
              </li>
            ))}
          </ol>
          {activePlan.knowledgeCitations.length > 0 && (
            <div className="p5a-cites" style={{ marginTop: 8 }}>
              {activePlan.knowledgeCitations.map((c) => (
                <span key={c.docId} className="p5a-cite-pill">
                  依据 · {c.title}
                </span>
              ))}
            </div>
          )}
          <p className="p5b-safety">
            <ShieldCheck size={15} />
            {activePlan.safetyNotice}
          </p>
        </section>
      </div>

      <div className="p5b-footer" style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          className="sheet-btn"
          style={{ flex: "0 0 auto", minHeight: 48, padding: "0 14px" }}
          onClick={onBack}
        >
          暂不采纳
        </button>
        <button
          type="button"
          className="p1-btn p1-btn-primary"
          style={{ flex: 1 }}
          disabled={!canPlan || cloudBusy}
          onClick={() => void handleAdopt()}
        >
          <CheckCircle2 size={20} />
          {canPlan ? "采纳并同步至首页" : "请先确认体感并完成校准"}
        </button>
      </div>

      {/* 大号动作慢放示范弹窗 */}
      <BottomSheet
        open={previewDrill !== null}
        title={previewDrill ? `${handZh} · ${previewDrill.title}` : ""}
        onClose={() => setPreviewDrill(null)}
      >
        {previewDrill && (
          <div className="p5b-demo-modal">
            <div className="p5b-demo-stage">
              {previewDrill.kind==="games" ? <Gamepad2 size={95}/> : <RehabMotionDemo
                kind={previewDrill.kind}
                hand={hand}
                focusFinger={focusFinger}
                size={188}
                showPhasePill
              />}
            </div>
            <ol className="p5b-demo-steps">
              {previewDrill.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
            {onStartActivity && activePlan.userConfirmed && adoptedPlan?.prescriptionId === activePlan.prescriptionId && (
              <button
                type="button"
                className="p1-btn p1-btn-primary"
                onClick={() => {
                  const k = previewDrill.kind;
                  setPreviewDrill(null);
                  onStartActivity(k);
                }}
              >
                <Play size={18} />
                立即开始「{previewDrill.title}」
              </button>
            )}
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
