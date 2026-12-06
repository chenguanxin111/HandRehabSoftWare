/**
 * P01 康复首页（UI v3）——"今天只需完成这一件事"
 * 结构：问候 → 连续打卡(streak) → 今日进度环+单一 CTA → 训练关卡路径 → 本周成长+成就 → 小绕建议
 * 数据：连续天数 / 今日关卡完成 / 本周进步 均来自本地档案（loadSessionRecords + computeArchiveSummary）。
 */

import { useEffect, useState } from "react";
import {
  Activity,
  Bot,
  Check,
  ChevronRight,
  Clock3,
  Flame,
  Hand,
  Info,
  Lock,
  Play,
  Sparkles,
  Star,
  Trophy,
} from "lucide-react";

import { navigate } from "../app/routes";
import { BottomSheet, InfoList } from "../components/BottomSheet";
import { HandIllustration } from "../components/HandIllustration";
import { generateOfflinePrescription } from "../offlineAgent/ruleAssistant";
import {
  clearLocalArchive,
  computeArchiveSummary,
  loadAdoptedPrescription,
  loadSessionRecords,
  type LocalSessionRecord,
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

export const PLAN_TARGET_DEG = 65;

function startOfToday(now = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
function computeStreak(records: LocalSessionRecord[]): number {
  const days = new Set(records.map((r) => dayKey(r.createdAt)));
  if (days.size === 0) return 0;
  const now = new Date();
  let cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!days.has(dayKey(cursor.getTime()))) {
    cursor = new Date(cursor.getTime() - 86400000);
  }
  let streak = 0;
  while (days.has(dayKey(cursor.getTime()))) {
    streak += 1;
    cursor = new Date(cursor.getTime() - 86400000);
  }
  return streak;
}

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
  const [records, setRecords] = useState<LocalSessionRecord[]>(() =>
    loadSessionRecords()
  );
  const [baseline, setBaseline] = useState<HandBaseline | null>(null);
  const [prescription, setPrescription] = useState<RehabPrescription | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [gloveOpen, setGloveOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    setRecords(loadSessionRecords());
    setBaseline(loadBaseline(selectedHand));
    setPrescription(loadAdoptedPrescription(selectedHand));
  }, [selectedHand]);

  useEffect(() => {
    if (!toast) return undefined;
    const t = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(t);
  }, [toast]);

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
      ? "伸展与对指"
      : `${FINGER_NAMES_ZH[focusFinger]}伸展`;

  const defaultRx = generateOfflinePrescription({ hand: selectedHand, baseline });
  const effectivePlan = prescription ?? defaultRx;
  const targetDeg = Math.round(effectivePlan.targetFlexionDeg);

  // 真实档案派生数据
  const handRecords = records.filter((r) => r.handedness === selectedHand);
  const todayStart = startOfToday();
  const todayModes = new Set(
    handRecords.filter((r) => r.createdAt >= todayStart).map((r) => r.mode)
  );
  const doneExt = todayModes.has("twin_extension");
  const donePinch = todayModes.has("twin_pinch");
  const doneGame = todayModes.has("game_orchard");
  const completedCount = [doneExt, donePinch, doneGame].filter(Boolean).length;
  const progressPct = Math.round((completedCount / 3) * 100);
  const streak = computeStreak(handRecords);
  const dayCount = new Set(handRecords.map((r) => dayKey(r.createdAt))).size;
  const summary = computeArchiveSummary(handRecords, "4w");
  const improvement = summary.improvementPct;
  const latestScore = summary.latestScore;

  const currentKey: "ext" | "pinch" | "game" | "done" = !doneExt
    ? "ext"
    : !donePinch
      ? "pinch"
      : !doneGame
        ? "game"
        : "done";
  const remaining = 3 - completedCount;
  const estMinutes = remaining <= 0 ? 0 : remaining * 4;

  const ctaText =
    completedCount === 0
      ? "开始第 1 关 · 五指伸展"
      : currentKey === "pinch"
        ? "继续第 2 关 · 拇指对指"
        : currentKey === "game"
          ? "继续第 3 关 · 抓取苹果"
          : "今日已完成 · 再来一轮";
  const handleCta = () => {
    if (currentKey === "ext") onStartTraining("extension");
    else if (currentKey === "pinch") onStartTraining("pinch");
    else if (currentKey === "game") onStartGame();
    else onStartTraining("extension");
  };

  const tipText =
    completedCount === 0
      ? "小绕陪你从第 1 关开始，慢慢来，不痛优先。"
      : improvement && improvement > 0
        ? `拇指对指进步明显，今天试试把幅度加到 ${targetDeg + 5}°？`
        : "保持节奏，完成今天 3 关就达标啦。";

  const sourceLabel = isMock
    ? "仿真测试源"
    : `视觉 · ${cameraFacing === "front" ? "前置" : "后置"}摄像头`;

  const weekLabels = ["一", "二", "三", "四", "五", "六", "日"];
  const weekDays = (() => {
    const now = new Date();
    const dow = (now.getDay() + 6) % 7; // 周一=0
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow);
    return weekLabels.map((label, i) => {
      const day = new Date(monday.getTime() + i * 86400000);
      const key = dayKey(day.getTime());
      const done = new Set(handRecords.map((r) => dayKey(r.createdAt))).has(key);
      const isToday = dayKey(now.getTime()) === key;
      return { label, done, isToday };
    });
  })();

  const spark = summary.trendPoints.slice(-7);
  const sparkMax = Math.max(1, ...spark.map((p) => p.score));
  const sparkMin = Math.min(...spark.map((p) => p.score), 0);

  return (
    <div className="p1">
      <header className="p1-top">
        <div className="p1-hi">
          <h1>下午好 👋</h1>
          <p>
            {handText}康复第 {Math.max(1, dayCount)} 天 · 已完成{" "}
            {handRecords.length} 次训练
          </p>
        </div>
        <div className="p1-top-right">
          <div className="p1-source" role="tablist" aria-label="采集模式">
            <button
              type="button"
              className={`p1-source-btn ${!isMock ? "is-active" : ""}`}
              onClick={onSelectVision}
            >
              视觉
            </button>
            <button
              type="button"
              className={`p1-source-btn ${isMock ? "is-active" : ""}`}
              onClick={() => setGloveOpen(true)}
            >
              手套
            </button>
          </div>
          <button
            type="button"
            className="p1-avatar"
            aria-label="数据来源与说明"
            onClick={() => setInfoOpen(true)}
          >
            王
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

      <div className="p1-cols">
        <div className="p1-col-l">
          {/* 连续打卡 */}
          <div className="p1-streak">
            <div className="p1-flame">
              <Flame size={20} />
            </div>
            <div className="p1-streak-txt">
              <strong>连续 {streak} 天</strong>
              <span>{streak > 0 ? "保持得很好，别断哦" : "今天开始第 1 天"}</span>
            </div>
            <div className="p1-week">
              {weekDays.map((d) => (
                <div
                  key={d.label}
                  className={`p1-day ${d.done ? "is-done" : ""} ${d.isToday ? "is-today" : ""}`}
                >
                  <i />
                  {d.label}
                </div>
              ))}
            </div>
          </div>

          {/* 今日进度 + 主行动 */}
          <div className="p1-hero">
            <div className="p1-hero-head">
              <span className="p1-tag">今日{handText}方案</span>
              <div className="p1-handseg">
                <button
                  type="button"
                  className={`p1-handseg-btn ${selectedHand === "left" ? "is-active" : ""}`}
                  onClick={() => onSelectHand("left")}
                >
                  左手
                </button>
                <button
                  type="button"
                  className={`p1-handseg-btn ${selectedHand === "right" ? "is-active" : ""}`}
                  onClick={() => onSelectHand("right")}
                >
                  右手
                </button>
              </div>
            </div>

            <div className="p1-hero-body">
              <div className="p1-ring">
                <svg width="92" height="92" aria-hidden="true">
                  <circle cx="46" cy="46" r="39" fill="none" stroke="var(--ui-line-2)" strokeWidth="8" />
                  <circle
                    cx="46"
                    cy="46"
                    r="39"
                    fill="none"
                    stroke="var(--ui-brand)"
                    strokeWidth="8"
                    strokeLinecap="round"
                    strokeDasharray={`${(progressPct / 100) * 245} 245`}
                    transform="rotate(-90 46 46)"
                  />
                </svg>
                <div className="p1-ring-c">
                  <b>{progressPct}%</b>
                  <small>今日进度</small>
                </div>
              </div>
              <div className="p1-hero-info">
                {remaining > 0 ? (
                  <h2>
                    还有 <em>{remaining} 关</em> 就完成
                    <br />
                    今天只需 <em>{estMinutes} 分钟</em>
                  </h2>
                ) : (
                  <h2>
                    今日 <em>已达标</em>
                    <br />
                    做得很棒！
                  </h2>
                )}
                <p>
                  {handText} · 重点：{focusLabel}
                </p>
              </div>
            </div>

            <button type="button" className="p1-cta" onClick={handleCta}>
              <Play size={18} /> {ctaText}
            </button>
          </div>

          {/* 训练关卡 */}
          <div className="p1-sec-label">
            <h3>今日训练关卡</h3>
            <span>{completedCount} / 3</span>
          </div>
          <div className="p1-path">
            <LevelRow
              no={1}
              title="五指伸展"
              sub={`目标 ≥ ${targetDeg}° · 3 次`}
              state={doneExt ? "done" : currentKey === "ext" ? "now" : "todo"}
              icon={<Hand size={22} />}
              badge={doneExt ? 3 : undefined}
              onClick={() => onStartTraining("extension")}
            />
            <LevelRow
              no={2}
              title="拇指对指"
              sub="每指 3 次 · 推荐难度 中"
              state={donePinch ? "done" : currentKey === "pinch" ? "now" : "todo"}
              icon={<PinchGlyph />}
              badge={donePinch ? 3 : undefined}
              onClick={() => onStartTraining("pinch")}
            />
            <LevelRow
              no={3}
              title="抓取苹果"
              sub="游戏训练 · 完成前两关解锁"
              state={doneGame ? "done" : currentKey === "game" ? "now" : "lock"}
              icon={<AppleGlyph />}
              badge={doneGame ? 3 : undefined}
              onClick={onStartGame}
            />
          </div>
        </div>

        <div className="p1-col-r">
          {/* 本周成长 */}
          <div className="p1-progress">
            <div className="p1-progress-head">
              <strong>本周进步</strong>
              {improvement !== null && improvement !== 0 ? (
                <span className={`p1-up ${improvement < 0 ? "is-down" : ""}`}>
                  {improvement > 0 ? "↑" : "↓"} {Math.abs(improvement)}%
                </span>
              ) : (
                <span className="p1-up is-flat">— 暂无</span>
              )}
            </div>
            {spark.length >= 2 ? (
              <svg
                className="p1-spark"
                width="100%"
                height="70"
                viewBox="0 0 280 70"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <polyline
                  points={spark
                    .map((p, i) => {
                      const x = 6 + (i * 268) / (spark.length - 1);
                      const y = 62 - ((p.score - sparkMin) / Math.max(1, sparkMax - sparkMin)) * 50;
                      return `${x.toFixed(1)},${y.toFixed(1)}`;
                    })
                    .join(" ")}
                  fill="none"
                  stroke="var(--ui-brand)"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ) : (
              <div className="p1-spark-empty">还没有足够数据，完成几次训练就能看到成长曲线</div>
            )}
            <div className="p1-badges">
              <Badge on={streak >= 7} label="持之以恒" icon={<Flame size={15} />} tone="warn" />
              <Badge on={handRecords.length >= 10} label="坚持达标" icon={<Activity size={15} />} tone="brand" />
              <Badge on={(latestScore ?? 0) >= 80} label="精准达人" icon={<Trophy size={15} />} tone="rose" />
            </div>
          </div>

          {/* 小绕建议 */}
          <div className="p1-tip">
            <Mascot />
            <p>
              <b>小绕建议：</b>
              {tipText}
            </p>
          </div>
        </div>
      </div>

      {toast && <div className="p2-toast is-visible">{toast}</div>}

      <BottomSheet open={infoOpen} title="数据来源与说明" onClose={() => setInfoOpen(false)}>
        <InfoList
          rows={[
            { label: "数据来源", value: sourceLabel },
            { label: "采样频率", value: "30 Hz · 15 自由度关节角" },
            { label: "未接入通道", value: "张力、IMU（未连接实体手套）" },
            { label: "指标说明", value: "角度、协同与流畅度均由端侧关节角确定性计算" },
            { label: "方案来源", value: "支持 AI 康复管家个性化定制与云端同步" },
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
              setRecords([]);
              setBaseline(null);
              setPrescription(null);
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

      <BottomSheet open={gloveOpen} title="手套未连接" onClose={() => setGloveOpen(false)}>
        <p className="sheet-lead">当前未连接 BLE 手套</p>
        <div className="sheet-actions">
          <button type="button" className="sheet-btn" onClick={() => setGloveOpen(false)}>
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

function LevelRow({
  no,
  title,
  sub,
  state,
  icon,
  badge,
  onClick,
}: {
  no: number;
  title: string;
  sub: string;
  state: "done" | "now" | "todo" | "lock";
  icon: React.ReactNode;
  badge?: number;
  onClick: () => void;
}) {
  const locked = state === "lock";
  return (
    <button
      type="button"
      className={`p1-node ${locked ? "is-lock" : ""} ${state === "now" ? "is-now" : ""}`}
      onClick={locked ? undefined : onClick}
      disabled={locked}
    >
      <span className={`p1-thumb is-${state}`}>{icon}</span>
      <span className="p1-node-main">
        <span className="p1-nm">
          第 {no} 关 · {title}
        </span>
        <span className="p1-sub">{sub}</span>
        {state === "done" && (
          <span className="p1-stars">
            {[0, 1, 2].map((i) => (
              <Star key={i} size={11} fill="var(--ui-warning)" color="var(--ui-warning)" />
            ))}
          </span>
        )}
      </span>
      {state === "done" ? (
        <span className="p1-state is-done">
          <Check size={13} strokeWidth={3} /> 已完成
        </span>
      ) : state === "now" ? (
        <span className="p1-state is-now">
          进行中 <ChevronRight size={13} />
        </span>
      ) : locked ? (
        <span className="p1-state is-lock">
          <Lock size={12} /> 未解锁
        </span>
      ) : (
        <span className="p1-state is-todo">待训练</span>
      )}
      {typeof badge === "number" && <span className="p1-badge-dot">{badge}</span>}
    </button>
  );
}

function Badge({
  on,
  label,
  icon,
  tone,
}: {
  on: boolean;
  label: string;
  icon: React.ReactNode;
  tone: "warn" | "brand" | "rose";
}) {
  return (
    <div className={`p1-badge ${on ? "is-on" : ""} tone-${tone}`}>
      <span className="p1-badge-ico">{icon}</span>
      <span className="p1-badge-label">{label}</span>
    </div>
  );
}

function Mascot() {
  return (
    <svg className="p1-tip-mascot" viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="12" r="3" fill="#2563eb" />
      <rect x="30" y="14" width="4" height="7" rx="2" fill="#c7d7ff" />
      <rect x="10" y="22" width="44" height="33" rx="14" fill="#fff" stroke="#c7d7ff" strokeWidth="2" />
      <circle cx="24" cy="36" r="3.6" fill="#2563eb" />
      <circle cx="40" cy="36" r="3.6" fill="#2563eb" />
      <circle cx="25.2" cy="34.8" r="1.2" fill="#fff" />
      <circle cx="41.2" cy="34.8" r="1.2" fill="#fff" />
      <path d="M25 45 Q32 49 39 45" stroke="#2563eb" strokeWidth="2.2" fill="none" strokeLinecap="round" />
    </svg>
  );
}

function PinchGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9" cy="12" r="3" />
      <circle cx="16" cy="9" r="2.4" />
      <path d="M6 20c0-3 2-5 5-5" />
    </svg>
  );
}
function AppleGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="14" r="6" />
      <path d="M12 8c0-2 1-3 3-3" />
      <path d="M12 8c-1.5-.5-2.5-1-3-2" />
    </svg>
  );
}
