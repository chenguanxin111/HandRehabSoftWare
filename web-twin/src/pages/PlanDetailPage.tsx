/**
 * P05b 个性化康复方案详情页（图形化 + 精细矢量循环动图演示 + 竖排四周目标）：
 * 1. 顶部精简蓝卡：左/右手高亮小图 + 当前角度→渐进目标进度条（去冗长文本）；
 * 2. 强度三档切换（轻柔 / 常规 / 进阶）+ 一键「云端定制」联动 LongCat-2.5 重生成；
 * 3. 核心区「今日训练清单」：3 项精细 60fps 矢量循环动图（五指伸展 / 抓取苹果 / 拇指对指），
 *    自动适配左右手与重点弱指，点击可放大慢看并一键直达该项训练；
 * 4. 保留竖排「四周阶段目标」，并动态结合用户的左右手与重点弱指。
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
  confirmCloudPrescription,
  requestCloudPrescription,
} from "../adapters/backendClient";
import { BottomSheet } from "../components/BottomSheet";
import { HandIllustration } from "../components/HandIllustration";
import {
  RehabMotionDemo,
  type MotionDemoKind,
} from "../components/RehabMotionDemo";
import { generateOfflinePrescription } from "../offlineAgent/ruleAssistant";
import {
  loadAdoptedPrescription,
  loadSessionRecords,
  saveAdoptedPrescription,
} from "../storage/localArchive";
import { handLabelZh, loadBaseline } from "../training/baselineStore";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import type { RehabPrescription, TrainingHand } from "../types/protocol";

interface DrillCardItem {
  kind: MotionDemoKind;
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
  onStartActivity?: (kind: MotionDemoKind) => void;
}) {
  const latestAssessment = useMemo(() => {
    const all = loadSessionRecords();
    return all.find((r) => r.handedness === hand)?.assessment ?? null;
  }, [hand]);
  const baseline = useMemo(() => loadBaseline(hand), [hand]);
  const handZh = handLabelZh(hand);

  const initialPlan = useMemo(
    () =>
      draft ??
      loadAdoptedPrescription(hand) ??
      generateOfflinePrescription({ hand, latestAssessment, baseline }),
    [draft, hand, latestAssessment, baseline]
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
          difficultyOverride: level,
        });
        return {
          level,
          label: level === 1 ? "轻柔" : level === 2 ? "常规" : "进阶",
          deg: Math.round(rx.targetFlexionDeg),
          min: rx.planSummary.durationMin,
        };
      }),
    [hand, latestAssessment, baseline]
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
      difficultyOverride: difficulty,
    });
  }, [cloudPlanOverride, difficulty, initialPlan, hand, latestAssessment, baseline]);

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
  const targetDeg = Math.round(activePlan.targetFlexionDeg);
  const progressPct =
    currentFingerDeg !== null && targetDeg > 0
      ? Math.max(14, Math.min(100, Math.round((currentFingerDeg / targetDeg) * 100)))
      : 50;

  const totalMin = activePlan.planSummary.durationMin;
  const extMin = Math.round(totalMin * 0.4);
  const gameMin = Math.round(totalMin * 0.35);
  const pinchMin = Math.max(2, totalMin - extMin - gameMin);
  const isCloudPlan = activePlan.generatedBy !== "offline_rules";

  const drills: DrillCardItem[] = useMemo(
    () => [
      {
        kind: "extension",
        title: "五指舒缓伸展",
        minutes: extMin,
        cue: focusName ? `慢张停 1 秒，重点唤醒${focusName}` : "缓慢全张开，停顿 1 秒再轻握",
        accent: "blue",
        steps: [
          "前臂轻靠桌面，保持手腕稳定不借力。",
          `匀速张开${handZh}五指到微酸不痛，停留 1 秒。`,
          "慢慢握拢放松，重复 8~10 次为 1 组。",
        ],
      },
      {
        kind: "orchard",
        title: "抓取苹果游戏",
        minutes: gameMin,
        cue: "稳稳握住苹果，移到果篮松开",
        accent: "rose",
        steps: [
          "张开手掌靠近果园中的红苹果。",
          "五指平稳合拢抓住苹果，避免甩腕代偿。",
          "轻移至下方果篮处完全松手释放。",
        ],
      },
      {
        kind: "pinch",
        title: "拇指对指练习",
        minutes: pinchMin,
        cue: "指腹轻触成“O”形，其余三指伸直",
        accent: "emerald",
        steps: [
          `用${handZh}拇指与${focusFinger >= 1 ? FINGER_NAMES_ZH[focusFinger] : "食指"}指腹轻轻对触成“O”形。`,
          "保持 1 秒后缓慢张开，其余手指尽量自然伸直。",
          "若感到发酸或抖动，放慢节拍即可。",
        ],
      },
    ],
    [extMin, gameMin, pinchMin, focusName, focusFinger, handZh]
  );

  // 保留竖排四周阶段目标，并动态融入当前左右手与弱指
  const stages = useMemo(
    () => [
      {
        week: "第 1-2 周",
        title: "关节唤醒与消僵",
        desc: focusName
          ? `温水放松配合${handZh}五指伸展，先温和唤醒${focusName}建立节奏`
          : `温水热敷配合${handZh}五指舒缓开合，建立平稳呼吸与节拍`,
      },
      {
        week: "第 3 周",
        title: focusName ? `${focusName}与抓握强化` : "重点抓握强化",
        desc: `结合《抓取苹果》巩固${handZh}主动握持与完全松开能力`,
      },
      {
        week: "第 4 周",
        title: "精细对指协同",
        desc: "强化四指顺序对指控制，减少非目标指伴随弯曲与手腕代偿",
      },
    ],
    [focusName, handZh]
  );

  const handleCloudRefresh = async () => {
    setCloudBusy(true);
    setCloudTip(null);
    const rx = await requestCloudPrescription({
      handedness: hand,
      latestAssessment,
      fingerRom: fingerRomArr ? [...fingerRomArr] : null,
      fatigue: difficulty === 1 ? 3 : 2,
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

  const handleAdopt = () => {
    const saved = saveAdoptedPrescription(activePlan, hand);
    void confirmCloudPrescription(hand, saved);
    onAdopted();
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
          disabled={cloudBusy}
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
              <Calendar size={12} />4 周 · 每周 5 天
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
                <span>每日 {totalMin} 分钟</span>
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
                <RehabMotionDemo
                  kind={drill.kind}
                  hand={hand}
                  focusFinger={focusFinger}
                  size={80}
                />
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

        {/* 竖排四周阶段目标（按用户要求保留竖排） */}
        <section className="p4-card" aria-label="四周阶段目标">
          <div className="p4-card-head">
            <h2>四周阶段目标</h2>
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

      <div className="p5b-footer">
        <button
          type="button"
          className="p1-btn p1-btn-primary"
          onClick={handleAdopt}
        >
          <CheckCircle2 size={20} />
          采纳并同步至首页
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
              <RehabMotionDemo
                kind={previewDrill.kind}
                hand={hand}
                focusFinger={focusFinger}
                size={188}
                showPhasePill
              />
            </div>
            <ol className="p5b-demo-steps">
              {previewDrill.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
            {onStartActivity && (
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
