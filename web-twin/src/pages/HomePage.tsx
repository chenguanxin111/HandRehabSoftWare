import { readMinutes } from "../storage/coachPreferences";
import { buildTodayPlanState } from "../training/planTasks";
/**
 * P01 康复首页（UI v3，与方案详情/跟练共用同一套动态任务清单）
 * - 未校准账号只引导示范/校准，绝不展示默认 60°、12 分钟或假进度环；
 * - 已校准/有记录/已采纳方案按 `buildTodayPlanState()` 动态展示任务项与预计时长；
 * - 手套入口改为独立四指单指屈伸预览，不启用 mock_glove 数据源。
 */

import { useEffect, useId, useState } from "react";
import {
  Check,
  ChevronRight,
  Flame,
  Hand,
  Info,
  Play,
  Sparkles,
  Star,
} from "lucide-react";

import { navigate } from "../app/routes";
import { BottomSheet, InfoList } from "../components/BottomSheet";
import {
  clearLocalArchive,
  computeArchiveSummary,
  loadAdoptedPrescription,
  loadSessionRecords,
  type TrendPoint,
} from "../storage/localArchive";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import {
  clearPracticeRecords,
  handLabelZh,
  loadBaseline,
  type HandBaseline,
} from "../training/baselineStore";
import type { TwinMode } from "../training/twinTypes";
import type {
  LocalSessionRecord,
  RehabPrescription,
  TrainingHand,
} from "../types/protocol";

export const PLAN_TARGET_DEG = 65;

function timeGreeting(now = new Date()): string {
  const h = now.getHours();
  if (h >= 5 && h < 11) return "早上好";
  if (h >= 11 && h < 14) return "中午好";
  if (h >= 14 && h < 18) return "下午好";
  return "晚上好";
}

function startOfToday(now = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
function pickVariant(seed: number, variants: readonly string[]): string {
  return variants[Math.abs(seed) % variants.length];
}

function buildDailyCoachAdvice(params: {
  handText: string;
  handRecords: LocalSessionRecord[];
  todayRecords: LocalSessionRecord[];
  completedCount: number;
  currentKey: "ext" | "pinch" | "game" | "done";
  focusFinger: number | null;
  focusLabel: string;
  baseline: HandBaseline | null;
  prescription: RehabPrescription | null;
  improvement: number | null;
  streak: number;
  targetDeg: number;
  now?: Date;
}): { tag: string; text: string } {
  const {
    handText,
    handRecords,
    todayRecords,
    completedCount,
    currentKey,
    focusFinger,
    focusLabel,
    baseline,
    prescription,
    improvement,
    streak,
    targetDeg,
    now = new Date(),
  } = params;

  const hour = now.getHours();
  const daySeed =
    now.getFullYear() * 400 +
    now.getMonth() * 31 +
    now.getDate() +
    completedCount * 7 +
    (handText === "左手" ? 3 : 1);

  const avgOf = (list: LocalSessionRecord[]) =>
    list.length
      ? Math.round(
          list.reduce((sum, r) => sum + r.assessment.overall, 0) / list.length
        )
      : null;

  const todayAvg = avgOf(todayRecords);
  const latest = handRecords[0] ?? null;
  const daysSinceLast = latest
    ? Math.floor((startOfToday(now.getTime()) - startOfToday(latest.createdAt)) / 86400000)
    : null;

  const yesterdayStart = startOfToday(now.getTime()) - 86400000;
  const yesterdayRecords = handRecords.filter(
    (r) => r.createdAt >= yesterdayStart && r.createdAt < startOfToday(now.getTime())
  );
  const yesterdayAvg = avgOf(yesterdayRecords);

  const weakIdx =
    baseline && baseline.weakestFinger >= 0
      ? baseline.weakestFinger
      : latest && latest.assessment.weakestFinger >= 0
        ? latest.assessment.weakestFinger
        : focusFinger;
  const weakName = weakIdx !== null ? FINGER_NAMES_ZH[weakIdx] : null;
  const weakRom =
    weakIdx !== null
      ? Math.round(
          baseline?.fingerRom[weakIdx] ??
            latest?.assessment.fingerRom[weakIdx] ??
            0
        )
      : 0;

  // 1. 今日 3 关全部达标
  if (completedCount >= 3) {
    const scorePart = todayAvg !== null ? `今日均分 ${todayAvg} 分，` : "";
    const streakPart = streak >= 2 ? `已经连续坚持 ${streak} 天啦！` : "完成得非常漂亮！";
    return {
      tag: "今日已达标",
      text: pickVariant(daySeed, [
        `${scorePart}${streakPart}练完可以记录体感，休息一下。`,
        `${scorePart}${handText}三关都顺利拿下了，${streakPart}康复贵在细水长流，今天不用勉强加量哦。`,
      ]),
    };
  }

  // 2. 今日进行中：只差第 3 关（抓取苹果）
  if (completedCount === 2 && currentKey === "game") {
    const scorePart = todayAvg !== null ? `前两关均分 ${todayAvg} 分，状态很稳！` : "前两关已经顺利完成！";
    return {
      tag: "差最后一关",
      text: pickVariant(daySeed, [
        `${scorePart}最后来玩一局「抓取苹果」放松收尾，掌心对准苹果再慢慢张开手掌放进果篮。`,
        `${scorePart}就差第 3 关趣味抓握啦，跟着节奏自然握拳再完全舒展，顺便巩固刚才的手感。`,
      ]),
    };
  }

  // 3. 今日已完成第 1 关，准备第 2 关（拇指对指）
  if (completedCount === 1 && currentKey === "pinch") {
    const lastScore = todayRecords[0] ? Math.round(todayRecords[0].assessment.overall) : null;
    const prefix = lastScore !== null ? `第 1 关拿到 ${lastScore} 分，热身很充分！` : "五指伸展热身完成！";
    return {
      tag: "下一关提示",
      text: pickVariant(daySeed, [
        `${prefix}接下来做「拇指对指」时，其余三指尽量保持放松，指尖轻触停留 1 秒更精准。`,
        `${prefix}趁手指已经活动开了，接着练第 2 关对指，动作慢一点、每根手指依次对准就很好。`,
      ]),
    };
  }

  // 4. 今日尚未开练：完全新用户（该手尚无记录）
  if (handRecords.length === 0) {
    return {
      tag: "新手引导",
      text: pickVariant(daySeed, [
        `欢迎开始${handText}康复！先从第 1 关「五指伸展」轻松试 3 次，全程不痛优先，小绕会实时语音陪你。`,
        `第一次练${handText}不用紧张，把前臂稳稳靠在桌面上，慢慢握拳再尽力张开，跟着语音节奏来就行。`,
      ]),
    };
  }

  // 5. 间断 3 天以上回归
  if (daysSinceLast !== null && daysSinceLast >= 3) {
    return {
      tag: "欢迎回来",
      text: pickVariant(daySeed, [
        `距离上次练${handText}过了 ${daysSinceLast} 天，偶尔歇几天很正常。今天先活动下手腕，从第 1 关轻柔找回手感吧。`,
        `好久不见！重新开练不用急着追高分，先看动作示范，确认今天是否适合练习。`,
      ]),
    };
  }

  // 6. 晨间防僵提醒（早上 5:00 - 10:00）
  if (hour >= 5 && hour < 10) {
    const focusPart = weakName ? `，尤其帮${weakName}热热身` : "";
    return {
      tag: "晨间热身",
      text: pickVariant(daySeed, [
        `早上手指容易发紧，可以先看看第 1 关的示范${focusPart}，按自己的节奏决定是否练习。`,
        `早安！${yesterdayAvg !== null ? `昨天${handText}均分 ${yesterdayAvg} 分很稳，` : ""}今早开练前先轻揉指根放松一下，动作慢一点更舒服。`,
      ]),
    };
  }

  // 7. 已采纳 AI 个性化处方
  if (prescription) {
    const focusNote = weakName && weakRom > 0 ? `（当前${weakName}约 ${weakRom}°）` : "";
    return {
      tag: "专属方案提醒",
      text: pickVariant(daySeed, [
        `当前正在执行「${prescription.planSummary.title}」，屈曲目标 ≥ ${targetDeg}°${focusNote}，今天稳稳完成 3 关就行。`,
        `按你的 AI 方案，今天重点照顾「${focusLabel}」${focusNote}，练到微微有牵拉感、不痛就是最佳幅度。`,
      ]),
    };
  }

  // 8. 近期进步明显
  if (improvement !== null && improvement >= 5) {
    const bestHint = weakName && weakRom > 0 ? `，今天可以多留意让${weakName}再多舒展一点` : "";
    return {
      tag: "进步显著",
      text: pickVariant(daySeed, [
        `最近${handText}综合表现提升了 ${improvement}%，进步特别明显！保持这个节奏${bestHint}。`,
        `${yesterdayAvg !== null ? `昨天均分 ${yesterdayAvg} 分，` : ""}近期稳步涨了 ${improvement}%！今天可以先回看上次的动作。`,
      ]),
    };
  }

  // 9. 近期分数略有回落 -> 温和安抚
  if (improvement !== null && improvement <= -5) {
    return {
      tag: "轻松减压",
      text: pickVariant(daySeed, [
        `手部状态偶有起伏很正常，别太在意单次分数。今天放慢节奏、把每次张开停稳 2 秒，不痛就是胜利。`,
        `感觉累的话可以少做几组或点我去聊一聊，小绕随时帮你把目标调轻柔一点哦。`,
      ]),
    };
  }

  // 10. 存在明确弱指
  if (weakName && weakRom > 0) {
    const yestPart = yesterdayAvg !== null ? `昨天${handText}均分 ${yesterdayAvg} 分，` : "";
    return {
      tag: `重点 · ${weakName}`,
      text: pickVariant(daySeed, [
        `${yestPart}目前${weakName}伸展约 ${weakRom}° 相对偏弱，今天第 1 关张开手掌时可以刻意把${weakName}多撑开 2 秒。`,
        `数据显示${handText}${weakName}还有提升空间（约 ${weakRom}°），先从第 1 关慢慢拉伸，再做对指效果更好。`,
      ]),
    };
  }

  // 11. 昨日表现兜底 / 日常鼓励
  if (yesterdayAvg !== null) {
    return {
      tag: "今日节奏",
      text: pickVariant(daySeed, [
        `昨天${handText}练了 ${yesterdayRecords.length} 次、均分 ${yesterdayAvg} 分，手感正热！今天继续按 3 关稳步推进吧。`,
        `昨天表现很稳（均分 ${yesterdayAvg} 分），今天花几分钟把${handText} 3 关打个卡，进步会越来越明显。`,
      ]),
    };
  }

  return {
    tag: "每日陪伴",
    text: pickVariant(daySeed, [
      `今天花几分钟完成${handText} 3 关训练吧，动作不用快，每次尽量把五指完全张开，不痛优先。`,
      `康复重在每天一点点坚持，点上方按钮就能开始第 1 关，有任何不适随时喊小绕停下来。`,
    ]),
  };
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
  onAssess,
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
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    setRecords(loadSessionRecords());
    setBaseline(loadBaseline(selectedHand));
    const update = () => setPrescription(loadAdoptedPrescription(selectedHand));
    update();
    window.addEventListener("handrehab-plan-change", update);
    return () => window.removeEventListener("handrehab-plan-change", update);
  }, [selectedHand]);

  useEffect(() => {
    if (!toast) return undefined;
    const t = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(t);
  }, [toast]);

  const isMock = activeSource === "mock_glove";
  const handText = handLabelZh(selectedHand);

  // 真实档案派生数据
  const handRecords = records.filter((r) => r.handedness === selectedHand && r.mode !== "twin_single_finger");
  const todayStart = startOfToday();
  const todayRecords = handRecords.filter((r) => r.createdAt >= todayStart);
  const preferredMinutes = readMinutes(selectedHand);

  const planState = buildTodayPlanState({
    hand: selectedHand,
    baseline,
    adoptedPrescription: prescription,
    handRecords,
    todayRecords,
    preferredMinutes,
  });

  const focusFinger = planState.focusFinger;
  const focusLabel = planState.focusLabel;
  const targetDeg = planState.targetDeg ?? 0;
  const completedCount = planState.completedCount;
  const totalCount = planState.totalCount;
  const progressPct = planState.progressPct;
  const remaining = Math.max(0, totalCount - completedCount);
  const estMinutes = planState.remainingEstMinutes ?? 0;
  const streak = computeStreak(handRecords);
  const dayCount = new Set(handRecords.map((r) => dayKey(r.createdAt))).size;
  const summary = computeArchiveSummary(handRecords, "4w");
  const improvement = summary.improvementPct;

  const sevenDaysAgo = todayStart - 6 * 86400000;
  const recent7Records = handRecords.filter((r) => r.createdAt >= sevenDaysAgo);
  const recent7Avg = recent7Records.length
    ? Math.round(
        recent7Records.reduce((s, r) => s + r.assessment.overall, 0) /
          recent7Records.length
      )
    : null;
  const recent7Best = recent7Records.length
    ? Math.round(Math.max(...recent7Records.map((r) => r.assessment.overall)))
    : null;

  const currentKey: "ext" | "pinch" | "game" | "done" =
    planState.nextTask?.kind === "extension"
      ? "ext"
      : planState.nextTask?.kind === "pinch"
        ? "pinch"
        : planState.nextTask?.kind === "orchard"
          ? "game"
          : "done";

  const ctaText = planState.isUncalibrated
    ? "开始校准"
    : planState.nextTask
      ? `开始 · ${planState.nextTask.title}`
      : "今日已完成 · 再来一轮";
  const handleCta = () => {
    if (planState.isUncalibrated) {
      if (onAssess) onAssess();
      else onStartTraining("extension");
      return;
    }
    const kind = planState.nextTask?.kind ?? "extension";
    if (kind === "orchard") onStartGame();
    else onStartTraining(kind);
  };

  const coachAdvice = buildDailyCoachAdvice({
    handText,
    handRecords,
    todayRecords,
    completedCount,
    currentKey,
    focusFinger,
    focusLabel,
    baseline,
    prescription,
    improvement,
    streak,
    targetDeg,
  });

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

  return (
    <div className="p1">
      <header className="p1-top">
        <div className="p1-hi">
          <h1>{timeGreeting()} 👋</h1>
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
              onClick={onPreviewMock}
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
            <Info size={18} />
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

            {planState.isUncalibrated ? (
              <div className="p1-hero-body">
                <div className="p1-hero-info" style={{ width: "100%" }}>
                  <h2>
                    尚未建立 <em>{handText}校准</em>
                  </h2>
                  <p>
                    先看示范或完成一次轻量校准，不会展示默认角度、假进度或虚构评分。
                    {preferredMinutes !== null ? `（已记住常用时间约 ${preferredMinutes} 分钟）` : ""}
                  </p>
                </div>
              </div>
            ) : (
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
                      还有 <em>{remaining} 项</em> 待完成
                      <br />
                      预计约 <em>{estMinutes} 分钟</em>
                    </h2>
                  ) : (
                    <h2>
                      今日 <em>已达标</em>
                      <br />
                      做得很棒！
                    </h2>
                  )}
                  <p>
                    {handText} · {planState.sourceLabel}
                  </p>
                </div>
              </div>
            )}

            <button type="button" className="p1-cta" onClick={handleCta}>
              <Play size={18} /> {ctaText}
            </button>
          </div>

          {/* 动态训练任务清单（未校准时展示 v1.0 手套预览入口，绝不显示假 3 关） */}
          <div className="p1-sec-label">
            <h3>{planState.isUncalibrated ? "先看看动作" : "今日训练任务"}</h3>
            <span>
              {planState.isUncalibrated
                ? "待校准"
                : `${completedCount} / ${totalCount}`}
            </span>
          </div>
          {planState.isUncalibrated ? (
            <div className="p1-path">
              <button
                type="button"
                className="p1-node is-now"
                onClick={onPreviewMock}
              >
                <span className="p1-thumb is-now">
                  <Hand size={22} />
                </span>
                <span className="p1-node-main">
                  <span className="p1-nm">v1.0手套预览</span>
                  <span className="p1-sub">单指伸展示范（食指至小指各 2 次）</span>
                </span>
                <span className="p1-state is-now">
                  去体验 <ChevronRight size={13} />
                </span>
              </button>
            </div>
          ) : (
            <div className="p1-path">
              {planState.tasks.map((task, idx) => {
                const isNext = planState.nextTask?.id === task.id;
                const state = task.completed
                  ? "done"
                  : isNext
                    ? "now"
                    : "todo";
                const icon =
                  task.kind === "extension" ? (
                    <Hand size={22} />
                  ) : task.kind === "pinch" ? (
                    <PinchGlyph />
                  ) : (
                    <AppleGlyph />
                  );
                return (
                  <LevelRow
                    key={task.id}
                    no={idx + 1}
                    title={task.title}
                    sub={`${task.cue} · 预计 ${task.estMinutes} 分钟`}
                    state={state}
                    icon={icon}
                    badge={task.completed ? task.targetReps : undefined}
                    onClick={() =>
                      task.kind === "orchard"
                        ? onStartGame()
                        : onStartTraining(task.kind)
                    }
                  />
                );
              })}
            </div>
          )}
          <div className="p1-path">
              <button
                type="button"
                className="p1-node"
                onClick={() => {
                  const targetFinger =
                    focusFinger !== null && focusFinger >= 1 && focusFinger <= 4
                      ? focusFinger
                      : 1;
                  navigate(
                    `/twin?mode=single_finger&entry=train&hand=${selectedHand}&finger=${targetFinger}`
                  );
                }}
              >
                <span className="p1-thumb is-todo">
                  <Hand size={22} />
                </span>
                <span className="p1-node-main">
                  <span className="p1-nm">
                    单指屈伸 ·{" "}
                    {FINGER_NAMES_ZH[
                      focusFinger !== null && focusFinger >= 1 && focusFinger <= 4
                        ? focusFinger
                        : 1
                    ]}
                  </span>
                  <span className="p1-sub">视觉单指主动追踪与按指校准（四指可选）</span>
                </span>
                <span className="p1-state is-todo">
                  去训练 <ChevronRight size={13} />
                </span>
              </button>
              <button
                type="button"
                className="p1-node"
                onClick={() => {
                  const targetFinger =
                    focusFinger !== null && focusFinger >= 1 && focusFinger <= 4
                      ? focusFinger
                      : 1;
                  navigate(
                    `/table-tennis?hand=${selectedHand}&finger=${targetFinger}`
                  );
                }}
              >
                <span className="p1-thumb is-now">
                  <Sparkles size={20} />
                </span>
                <span className="p1-node-main">
                  <span className="p1-nm">
                    指尖乒乓 ·{" "}
                    {FINGER_NAMES_ZH[
                      focusFinger !== null && focusFinger >= 1 && focusFinger <= 4
                        ? focusFinger
                        : 1
                    ]}
                  </span>
                  <span className="p1-sub">3D 慢速固定落点回球 · 与单指跟练共享计数</span>
                </span>
                <span className="p1-state is-now">
                  去打球 <ChevronRight size={13} />
                </span>
              </button>
          </div>
        </div>

        <div className="p1-col-r">
          {/* 本周成长 */}
          <div className="p1-progress">
            <div className="p1-progress-head">
              <div className="p1-progress-title">
                <strong>本周进步</strong>
                <span className="p1-progress-sub">近 {Math.max(spark.length, 0)} 次综合评分</span>
              </div>
              {improvement !== null && improvement !== 0 ? (
                <span className={`p1-up ${improvement < 0 ? "is-down" : ""}`}>
                  {improvement > 0 ? "↑" : "↓"} {Math.abs(improvement)}%
                </span>
              ) : (
                <span className="p1-up is-flat">— 暂无</span>
              )}
            </div>
            {spark.length >= 2 ? (
              <WeeklyProgressChart points={spark} />
            ) : (
              <div className="p1-spark-empty">还没有足够数据，完成 2 次以上训练就能看到成长曲线</div>
            )}
            <div className="p1-kpis" aria-label="近 7 天核心指标">
              <div className="p1-kpi">
                <strong className="p1-kpi-val">
                  {recent7Records.length}
                  <small>次</small>
                </strong>
                <span className="p1-kpi-label">近 7 天训练</span>
              </div>
              <div className="p1-kpi">
                <strong className="p1-kpi-val is-brand">
                  {recent7Avg !== null ? (
                    <>
                      {recent7Avg}
                      <small>分</small>
                    </>
                  ) : (
                    "—"
                  )}
                </strong>
                <span className="p1-kpi-label">近 7 天均分</span>
              </div>
              <div className="p1-kpi">
                <strong className="p1-kpi-val is-success">
                  {recent7Best !== null ? (
                    <>
                      {recent7Best}
                      <small>分</small>
                    </>
                  ) : (
                    "—"
                  )}
                </strong>
                <span className="p1-kpi-label">近 7 天最高</span>
              </div>
            </div>
          </div>

          {/* 小绕今日建议（适老化大字 + 点击直达 AI 助手） */}
          <button
            type="button"
            className="p1-tip"
            onClick={() => navigate("/assistant")}
          >
            <div className="p1-tip-head">
              <div className="p1-tip-title">
                <Mascot />
                <strong>小绕今日建议</strong>
                <span className="p1-tip-tag">{coachAdvice.tag}</span>
              </div>
              <span className="p1-tip-go">
                去聊聊 <ChevronRight size={15} />
              </span>
            </div>
            <p className="p1-tip-body">{coachAdvice.text}</p>
          </button>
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
  state: "done" | "now" | "todo";
  icon: React.ReactNode;
  badge?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`p1-node ${state === "now" ? "is-now" : ""}`}
      onClick={onClick}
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
      ) : (
        <span className="p1-state is-todo">
          去训练 <ChevronRight size={13} />
        </span>
      )}
      {typeof badge === "number" && <span className="p1-badge-dot">{badge}</span>}
    </button>
  );
}

function WeeklyProgressChart({ points }: { points: TrendPoint[] }) {
  const uid = useId().replace(/:/g, "");
  const W = 300;
  const H = 112;
  const padL = 30;
  const padR = 16;
  const padT = 22;
  const padB = 14;

  const scores = points.map((p) => p.score);
  const rawMin = Math.min(...scores);
  const rawMax = Math.max(...scores);
  const span = Math.max(20, rawMax - rawMin + 14);
  const mid = (rawMin + rawMax) / 2;
  let yMin = Math.max(0, Math.floor((mid - span / 2) / 5) * 5);
  let yMax = Math.min(100, Math.ceil((mid + span / 2) / 5) * 5);
  if (yMax - yMin < 20) {
    yMin = Math.max(0, yMax - 20);
    yMax = Math.min(100, yMin + 20);
  }
  const yMid = Math.round((yMin + yMax) / 2);

  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xAt = (i: number) =>
    padL + (i * plotW) / Math.max(1, points.length - 1);
  const yAt = (v: number) =>
    padT + plotH - ((v - yMin) / Math.max(1, yMax - yMin)) * plotH;

  const coords = points.map((p, i) => ({
    x: xAt(i),
    y: yAt(p.score),
    score: p.score,
  }));
  const linePts = coords
    .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");
  const areaPath =
    `M ${coords[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} ` +
    coords.map((c) => `L ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(" ") +
    ` L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

  const last = coords[coords.length - 1];
  const firstPt = points[0];
  const lastPt = points[points.length - 1];

  return (
    <div className="p1-spark-wrap">
      <svg
        className="p1-spark"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`近 ${points.length} 次康复综合分曲线，最新 ${last.score} 分`}
      >
        <defs>
          <linearGradient id={`p1-area-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2563eb" stopOpacity="0.20" />
            <stop offset="100%" stopColor="#2563eb" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {[yMax, yMid, yMin].map((tick) => {
          const ty = yAt(tick);
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={ty}
                x2={W - padR}
                y2={ty}
                stroke="#e5e7eb"
                strokeWidth="1"
                strokeDasharray={tick === yMin ? undefined : "3 3"}
              />
              <text
                x={padL - 6}
                y={ty + 3.5}
                textAnchor="end"
                fontSize="10"
                fill="#94a3b8"
              >
                {tick}
              </text>
            </g>
          );
        })}

        <path d={areaPath} fill={`url(#p1-area-${uid})`} />

        <polyline
          points={linePts}
          fill="none"
          stroke="var(--ui-brand)"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {coords.map((c, i) => {
          const isLast = i === coords.length - 1;
          return (
            <g key={i}>
              {isLast && (
                <circle
                  cx={c.x}
                  cy={c.y}
                  r="8"
                  fill="rgba(37, 99, 235, 0.16)"
                />
              )}
              <circle
                cx={c.x}
                cy={c.y}
                r={isLast ? 4.2 : 3.2}
                fill={isLast ? "#2563eb" : "#ffffff"}
                stroke="#2563eb"
                strokeWidth={isLast ? 2 : 2.2}
              />
            </g>
          );
        })}

        <text
          x={Math.min(W - padR, last.x)}
          y={Math.max(12, last.y - 10)}
          textAnchor="end"
          fontSize="11"
          fontWeight="700"
          fill="#2563eb"
        >
          最新 {last.score}分
        </text>
      </svg>

      <div className="p1-spark-axis">
        <span>{firstPt.dateLabel}</span>
        <span>
          {firstPt.score}分 → {lastPt.score}分
        </span>
        <span>
          {lastPt.dateLabel} {lastPt.timeLabel}
        </span>
      </div>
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
