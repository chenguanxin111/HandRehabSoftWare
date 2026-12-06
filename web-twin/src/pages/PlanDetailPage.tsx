/**
 * P05b 个性化康复方案详情页：
 * - 完整保留云端 RAG 处方（若由云端生成）的理由与文献依据；
 * - 支持自由切换轻柔/常规/进阶三档强度，并支持一键采纳落盘 + 异步回传云端确认。
 */

import { useMemo, useState } from "react";
import { Calendar, CheckCircle2, ChevronLeft, ShieldCheck, Sparkles } from "lucide-react";

import { confirmCloudPrescription } from "../adapters/backendClient";
import { generateOfflinePrescription } from "../offlineAgent/ruleAssistant";
import {
  loadAdoptedPrescription,
  loadSessionRecords,
  saveAdoptedPrescription,
} from "../storage/localArchive";
import { handLabelZh, loadBaseline } from "../training/baselineStore";
import type { RehabPrescription, TrainingHand } from "../types/protocol";

const DIFFICULTY_OPTIONS: readonly {
  level: 1 | 2 | 3;
  label: string;
  desc: string;
}[] = [
  { level: 1, label: "轻柔", desc: "48° · 10分" },
  { level: 2, label: "常规", desc: "60° · 15分" },
  { level: 3, label: "进阶", desc: "68° · 18分" },
];

const STAGES = [
  { week: "第 1-2 周", title: "关节唤醒与消僵", desc: "温水热敷配合五指伸展，建立稳定节奏" },
  { week: "第 3 周", title: "重点手指强化", desc: "加入抓取苹果巩固主动握持与松开" },
  { week: "第 4 周", title: "精细对指协同", desc: "强化四指顺序对指，减少非目标指代偿" },
] as const;

export function PlanDetailPage({
  draft,
  hand,
  onBack,
  onAdopted,
}: {
  draft?: RehabPrescription | null;
  hand: TrainingHand;
  onBack: () => void;
  onAdopted: () => void;
}) {
  const latestAssessment = useMemo(() => {
    const all = loadSessionRecords();
    return all.find((r) => r.handedness === hand)?.assessment ?? null;
  }, [hand]);
  const baseline = useMemo(() => loadBaseline(hand), [hand]);

  const initialPlan = useMemo(
    () =>
      draft ??
      loadAdoptedPrescription(hand) ??
      generateOfflinePrescription({ hand, latestAssessment, baseline }),
    [draft, hand, latestAssessment, baseline]
  );

  const [difficulty, setDifficulty] = useState<1 | 2 | 3>(initialPlan.difficulty);

  // 未改动档位时原样保留云端 RAG 处方，改动档位后按新档位即时重算
  const activePlan = useMemo(() => {
    if (difficulty === initialPlan.difficulty) return initialPlan;
    return generateOfflinePrescription({
      hand,
      latestAssessment,
      baseline,
      difficultyOverride: difficulty,
    });
  }, [hand, initialPlan, latestAssessment, baseline, difficulty]);

  const totalMin = activePlan.planSummary.durationMin;
  const extMin = Math.round(totalMin * 0.4);
  const gameMin = Math.round(totalMin * 0.35);
  const pinchMin = Math.max(2, totalMin - extMin - gameMin);
  const isCloudPlan = activePlan.generatedBy !== "offline_rules";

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
        <h1 className="p4-title">{handLabelZh(hand)}康复方案</h1>
        <span className="p4-spacer" />
      </header>

      <div className="p5b-scroll">
        {/* 方案总览卡 */}
        <section className="p5b-hero">
          <div className="p5b-pill-row">
            <span className="p5b-pill">
              <Calendar size={13} />4 周周期 · 每周 5 天
            </span>
            <span className="p5b-pill">
              <Sparkles size={13} />
              {isCloudPlan ? "云端智能体生成" : "端侧规则生成"}
            </span>
          </div>
          <h2>{activePlan.planSummary.title}</h2>
          <p>{activePlan.rationale}</p>
          <div className="p5b-kpis">
            <div>
              <strong>≥ {Math.round(activePlan.targetFlexionDeg)}°</strong>
              <span>目标弯曲角</span>
            </div>
            <div>
              <strong>{activePlan.planSummary.cycles} 组</strong>
              <span>每日推荐</span>
            </div>
            <div>
              <strong>{totalMin} 分钟</strong>
              <span>预计时长</span>
            </div>
          </div>
        </section>

        {/* 用户可控：自主调节强度档位 */}
        <section className="p4-card" aria-label="自主调节训练强度">
          <div className="p4-card-head">
            <h2>训练强度（可随时下调）</h2>
          </div>
          <div className="p5b-diff-row">
            {DIFFICULTY_OPTIONS.map((opt) => (
              <button
                key={opt.level}
                type="button"
                className={`p5b-diff-btn ${difficulty === opt.level ? "is-active" : ""}`}
                onClick={() => setDifficulty(opt.level)}
              >
                <strong>{opt.label}</strong>
                <span>{opt.desc}</span>
              </button>
            ))}
          </div>
        </section>

        {/* 每日训练时间分配条 */}
        <section className="p4-card" aria-label="每日训练分配">
          <div className="p4-card-head">
            <h2>每日训练节奏（约 {totalMin} 分钟）</h2>
          </div>
          <div className="p5b-bar" aria-hidden="true">
            <i style={{ flex: extMin, background: "#1E6BFF" }} />
            <i style={{ flex: gameMin, background: "#EF4444" }} />
            <i style={{ flex: pinchMin, background: "#10B981" }} />
          </div>
          <div className="p5b-legend">
            <span>
              <i style={{ background: "#1E6BFF" }} />
              五指伸展 {extMin}分
            </span>
            <span>
              <i style={{ background: "#EF4444" }} />
              抓取苹果 {gameMin}分
            </span>
            <span>
              <i style={{ background: "#10B981" }} />
              拇指对指 {pinchMin}分
            </span>
          </div>
        </section>

        {/* 阶段目标与知识库依据 */}
        <section className="p4-card" aria-label="四周阶段目标">
          <div className="p4-card-head">
            <h2>四周阶段目标</h2>
          </div>
          <ol className="p5b-stages">
            {STAGES.map((st) => (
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
    </div>
  );
}
