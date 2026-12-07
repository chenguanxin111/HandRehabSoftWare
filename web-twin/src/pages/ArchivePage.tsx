/**
 * P06 本地康复档案与 3D 动作回放（对齐 ai_raozhirou_p06_archive.svg）：
 * 顶部 3 格汇总卡 + 康复趋势曲线（近4周/全部）+ 临床量表参考卡（Brunnstrom & FMA-UE）+
 * 近期训练列表（点击即可打开 IndexedDB 驱动的 3D 动作回放弹窗）。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Check,
  ChevronDown,
  Cloud,
  CloudOff,
  Info,
  LogOut,
  Play,
  RefreshCw,
  Trash2,
  TrendingUp,
  UserRound,
} from "lucide-react";

import {
  SessionReplayModal,
  TrendLineChart,
} from "../components/ArchiveVisuals";
import { BottomSheet, InfoList } from "../components/BottomSheet";
import {
  PRESET_ACCOUNTS,
  type AuthUserProfile,
} from "../storage/authStore";
import {
  hydrateReplayFrames,
  queueCloudDeleteAndFlush,
  syncAllForCurrentUser,
} from "../storage/cloudSync";
import {
  clearLocalArchive,
  computeArchiveSummary,
  deleteSessionRecord,
  formatShortDate,
  loadSessionRecords,
} from "../storage/localArchive";
import { clearPracticeRecords, handLabelZh } from "../training/baselineStore";
import { FINGER_REFERENCE_ROM_DEG } from "../training/fingerMetrics";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import type {
  HandStateFrame,
  LocalSessionRecord,
  TrainingHand,
} from "../types/protocol";

type HandFilter = "all" | TrainingHand;

export function ArchivePage({
  onStartTraining,
  currentUser,
  loginMode,
  onSwitchUser,
  onLogout,
}: {
  onStartTraining: () => void;
  currentUser?: AuthUserProfile;
  loginMode?: "cloud" | "offline";
  onSwitchUser?: (username: string) => Promise<void>;
  onLogout?: () => void;
}) {
  const [records, setRecords] = useState<LocalSessionRecord[]>(() =>
    loadSessionRecords()
  );
  const [handFilter, setHandFilter] = useState<HandFilter>("all");
  const [range, setRange] = useState<"4w" | "all">("4w");
  const [romFinger, setRomFinger] = useState(0);
  const [clinInfoOpen, setClinInfoOpen] = useState(false);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const [replaySession, setReplaySession] = useState<{
    record: LocalSessionRecord;
    frames: HandStateFrame[];
  } | null>(null);
  const [loadingReplayId, setLoadingReplayId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<
    null | { kind: "single"; record: LocalSessionRecord } | { kind: "all" }
  >(null);
  const [toast, setToast] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<"syncing" | "synced" | "offline">(
    "syncing"
  );

  const runSilentSync = useCallback(async (manual = false) => {
    setSyncState("syncing");
    const result = await syncAllForCurrentUser();
    setRecords(result.records);
    setSyncState(result.reachable ? "synced" : "offline");
    if (manual) {
      if (!result.reachable) {
        setToast("暂未连接云端，本地档案已安全保存");
      } else if (result.uploadedCount > 0 || result.pulledCount > 0) {
        setToast(
          `同步完成：上传 ${result.uploadedCount} 条，拉取 ${result.pulledCount} 条`
        );
      } else {
        setToast("已是最新云端档案");
      }
    }
  }, []);

  useEffect(() => {
    setRecords(loadSessionRecords());
    void runSilentSync(false);
  }, [runSilentSync]);

  useEffect(() => {
    if (!toast) return undefined;
    const t = window.setTimeout(() => setToast(null), 2000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});

  const filteredRecords = useMemo(
    () =>
      handFilter === "all"
        ? records
        : records.filter((r) => r.handedness === handFilter),
    [records, handFilter]
  );

  const dayGroups = useMemo(() => groupRecordsByDay(filteredRecords.slice(0, 60)), [filteredRecords]);

  const isDayExpanded = (key: string, index: number) =>
    expandedDays[key] ?? index === 0;

  const allDaysExpanded =
    dayGroups.length > 0 &&
    dayGroups.every((g, idx) => isDayExpanded(g.key, idx));

  const toggleDay = (key: string, index: number) => {
    setExpandedDays((prev) => ({
      ...prev,
      [key]: !(prev[key] ?? index === 0),
    }));
  };

  const toggleAllDays = () => {
    const nextState = !allDaysExpanded;
    const next: Record<string, boolean> = {};
    for (const g of dayGroups) {
      next[g.key] = nextState;
    }
    setExpandedDays(next);
  };

  const summary = useMemo(
    () => computeArchiveSummary(filteredRecords, range),
    [filteredRecords, range]
  );

  // 单指伸展角度随训练的变化（正向反馈用）
  const romSeries = useMemo(() => {
    const asc = [...filteredRecords]
      .filter((r) => Array.isArray(r.assessment.fingerRom))
      .sort((a, b) => a.createdAt - b.createdAt);
    return asc
      .map((r) => ({
        t: r.createdAt,
        v: (r.assessment.fingerRom as number[])[romFinger],
      }))
      .filter((p) => typeof p.v === "number" && Number.isFinite(p.v));
  }, [filteredRecords, romFinger]);

  const romDelta =
    romSeries.length >= 2
      ? Math.round(romSeries[romSeries.length - 1].v - romSeries[0].v)
      : null;

  const openReplay = async (record: LocalSessionRecord) => {
    setLoadingReplayId(record.sessionId);
    try {
      const frames = await hydrateReplayFrames(record.sessionId);
      if (frames.length === 0) {
        setToast("该条记录未包含可回放的动作帧");
        return;
      }
      setReplaySession({ record, frames });
    } finally {
      setLoadingReplayId(null);
    }
  };

  const confirmDelete = async () => {
    const target = deleteTarget;
    if (!target) return;
    setDeleteTarget(null);
    if (target.kind === "all") {
      const allIds = records.map((r) => r.sessionId);
      await clearLocalArchive();
      clearPracticeRecords();
      setRecords([]);
      void queueCloudDeleteAndFlush(allIds);
      setToast("已清空全部档案");
      return;
    }
    const deletedHand = target.record.handedness;
    const deletedId = target.record.sessionId;
    const remaining = await deleteSessionRecord(deletedId);
    if (
      !remaining.some(
        (r) => r.mode === "baseline_rom" && r.handedness === deletedHand
      )
    ) {
      clearPracticeRecords(deletedHand);
    }
    setRecords(remaining);
    void queueCloudDeleteAndFlush([deletedId]);
    setToast("已删除该条记录");
  };

  const pendingSyncCount = useMemo(
    () => records.filter((r) => r.assessment.syncStatus !== "synced").length,
    [records]
  );

  const latestClinical = summary.latestRecord?.assessment.clinicalRef ?? null;

  return (
    <div className="p6">
      <header className="p6-header">
        <h1>康复档案</h1>
        <div className="p6-header-right">
          {records.length > 0 && (
            <button
              type="button"
              className="p6-clear-btn"
              onClick={() => setDeleteTarget({ kind: "all" })}
            >
              <Trash2 size={13} />
              清空
            </button>
          )}
          <button
            type="button"
            className={`p6-sync-pill is-${syncState}`}
            disabled={syncState === "syncing"}
            onClick={() => void runSilentSync(true)}
          >
            {syncState === "syncing" ? (
              <RefreshCw size={12} className="p5a-spin" />
            ) : syncState === "synced" && pendingSyncCount === 0 ? (
              <Cloud size={12} />
            ) : (
              <CloudOff size={12} />
            )}
            <span>
              {syncState === "syncing"
                ? "同步中…"
                : pendingSyncCount > 0
                  ? `待同步 ${pendingSyncCount}`
                  : syncState === "synced"
                    ? "已同步"
                    : "点此同步"}
            </span>
          </button>
        </div>
      </header>

      {/* 左右手档案筛选栏 */}
      <div className="p6-hand-filter" role="tablist" aria-label="按手别筛选档案">
        {(
          [
            { key: "all", label: "全部" },
            { key: "left", label: "左手" },
            { key: "right", label: "右手" },
          ] as const
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={handFilter === item.key}
            className={handFilter === item.key ? "is-active" : ""}
            onClick={() => setHandFilter(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <section className="p6-stats" aria-label="累计统计">
        <div className="p6-stat">
          <strong>{summary.totalSessions}</strong>
          <span>累计训练(次)</span>
        </div>
        <div className="p6-stat">
          <strong>{summary.totalMinutes}</strong>
          <span>总时长(分)</span>
        </div>
        <div className="p6-stat is-accent">
          <strong>{summary.latestScore ?? "--"}</strong>
          <span>当前评分</span>
        </div>
      </section>

      <section className="p6-card" aria-label="康复评分趋势">
        <div className="p6-card-head">
          <div className="p6-head-left">
            <h2>康复趋势</h2>
            {summary.improvementPct !== null && (
              <span
                className={`p6-improve ${
                  summary.improvementPct >= 0 ? "is-up" : "is-down"
                }`}
              >
                <TrendingUp size={12} />
                {summary.improvementPct >= 0
                  ? `+${summary.improvementPct}%`
                  : `${summary.improvementPct}%`}
              </span>
            )}
          </div>
          <div className="p6-seg" role="tablist" aria-label="趋势时间范围">
            <button
              type="button"
              role="tab"
              aria-selected={range === "4w"}
              className={range === "4w" ? "is-active" : ""}
              onClick={() => setRange("4w")}
            >
              近4周
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={range === "all"}
              className={range === "all" ? "is-active" : ""}
              onClick={() => setRange("all")}
            >
              全部
            </button>
          </div>
        </div>

        <TrendLineChart points={summary.trendPoints} />
      </section>

      {/* 手指角度趋势：看到单指一点点变好（康复正向反馈） */}
      <section className="p6-card" aria-label="手指角度趋势">
        <div className="p6-card-head">
          <div className="p6-head-left">
            <h2>手指角度趋势</h2>
            {romDelta !== null && (
              <span className={`p6-improve ${romDelta >= 0 ? "is-up" : "is-down"}`}>
                <TrendingUp size={12} />
                {romDelta >= 0 ? `+${romDelta}°` : `${romDelta}°`}
              </span>
            )}
          </div>
        </div>
        <div className="p6-rom-seg" role="tablist" aria-label="选择手指">
          {FINGER_NAMES_ZH.map((name, idx) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={romFinger === idx}
              className={romFinger === idx ? "is-active" : ""}
              onClick={() => setRomFinger(idx)}
            >
              {name}
            </button>
          ))}
        </div>
        {romSeries.length >= 2 ? (
          <RomChart
            series={romSeries}
            refDeg={FINGER_REFERENCE_ROM_DEG[romFinger] ?? 75}
          />
        ) : (
          <div className="p6-trend-empty">
            完成几次训练后，这里会显示「{FINGER_NAMES_ZH[romFinger]}」角度随时间的进步曲线。
          </div>
        )}
        <p className="p6-sub-hint">
          数值为每次训练该手指的最大伸展角度（°），虚线为「{FINGER_NAMES_ZH[romFinger]}」健康参考{" "}
          {FINGER_REFERENCE_ROM_DEG[romFinger] ?? 75}°。坚持练习能看到它一点点变大。
        </p>
      </section>

      <section className="p6-card" aria-label="临床量表参考">
        <div className="p6-card-head">
          <div className="p6-head-left">
            <h2>临床量表参考</h2>
            <span className="p6-map-pill">智能映射</span>
          </div>
          <button
            type="button"
            className="p1-info"
            aria-label="量表映射说明"
            onClick={() => setClinInfoOpen(true)}
          >
            <Info size={17} />
          </button>
        </div>

        <div className="p6-clin-grid">
          <div className="p6-clin-box">
            <span className="p6-clin-label">Brunnstrom 分期</span>
            <strong className="p6-clin-val">
              {latestClinical ? latestClinical.brunnstromStage : "待评估"}
            </strong>
          </div>
          <div className="p6-clin-box">
            <span className="p6-clin-label">FMA-UE 参考</span>
            <strong className="p6-clin-val">
              {latestClinical ? (
                <>
                  {latestClinical.fmaUeEstimate}
                  <small> / {latestClinical.fmaUeMax}</small>
                </>
              ) : (
                "待评估"
              )}
            </strong>
          </div>
        </div>
      </section>

      <section className="p6-card" aria-label="近期训练记录">
        <div className="p6-card-head">
          <div className="p6-head-left">
            <h2>近期训练记录</h2>
            <span className="p6-sub-hint">点击可 3D 回放</span>
          </div>
          {dayGroups.length > 1 && (
            <button
              type="button"
              className="p6-collapse-all-btn"
              onClick={toggleAllDays}
            >
              {allDaysExpanded ? "全部收起" : "全部展开"}
            </button>
          )}
        </div>

        {filteredRecords.length === 0 ? (
          <div className="p6-empty">
            <Activity size={28} />
            <p>
              {handFilter === "all"
                ? "完成一次手部评估、五指伸展、对指或抓取苹果训练后，报告与 3D 动作录像将自动保存在这里。"
                : `暂无${handLabelZh(handFilter)}训练记录，可切换首页至${handLabelZh(handFilter)}开始训练。`}
            </p>
            <button
              type="button"
              className="p6-empty-btn"
              onClick={onStartTraining}
            >
              去开始首次训练
            </button>
          </div>
        ) : (
          <div className="p6-day-groups">
            {dayGroups.map((group, groupIdx) => {
              const open = isDayExpanded(group.key, groupIdx);
              return (
                <div
                  key={group.key}
                  className={`p6-day-group ${open ? "is-open" : ""}`}
                >
                  <button
                    type="button"
                    className="p6-day-head"
                    aria-expanded={open}
                    onClick={() => toggleDay(group.key, groupIdx)}
                  >
                    <div className="p6-day-head-left">
                      <strong className="p6-day-title">{group.title}</strong>
                      <span className="p6-day-date">{group.subDate}</span>
                    </div>
                    <div className="p6-day-head-right">
                      <span className="p6-day-stat">
                        {group.items.length} 次 · 均分 {group.avgScore} 分
                      </span>
                      <ChevronDown
                        size={16}
                        className={`p6-day-chevron ${open ? "is-open" : ""}`}
                      />
                    </div>
                  </button>

                  {open && (
                    <ul className="p6-list p6-day-list">
                      {group.items.map((rec) => {
                        const score = Math.round(rec.assessment.overall);
                        const durationMin = Math.max(
                          1,
                          Math.round(rec.assessment.durationSec / 60)
                        );
                        const isLoading = loadingReplayId === rec.sessionId;
                        return (
                          <li key={rec.sessionId} className="p6-row-item">
                            <button
                              type="button"
                              className="p6-row"
                              onClick={() => void openReplay(rec)}
                            >
                              <div className="p6-row-main">
                                <div className="p6-row-title-line">
                                  <span
                                    className={`p6-hand-badge is-${rec.handedness}`}
                                  >
                                    {handLabelZh(rec.handedness)}
                                  </span>
                                  <span className="p6-row-title">
                                    {formatTimeOnly(rec.createdAt)} · {rec.modeLabel}
                                  </span>
                                </div>
                                <span className="p6-row-meta">
                                  约 {durationMin} 分钟 · 达标 {rec.completedReps}/
                                  {rec.targetReps}
                                  {rec.hasReplay ? " · 含 3D 录像" : ""}
                                  {rec.assessment.syncStatus !== "synced"
                                    ? " · 待同步"
                                    : ""}
                                </span>
                              </div>
                              <div className="p6-row-right">
                                <span className="p6-row-score">{score} 分</span>
                                <span className="p6-play-chip">
                                  <Play size={12} />
                                  {isLoading ? "..." : "回放"}
                                </span>
                              </div>
                            </button>
                            <button
                              type="button"
                              className="p6-del-btn"
                              aria-label={`删除${handLabelZh(rec.handedness)} ${rec.modeLabel} 记录`}
                              onClick={() =>
                                setDeleteTarget({ kind: "single", record: rec })
                              }
                            >
                              <Trash2 size={15} />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {currentUser && onSwitchUser && onLogout && (
        <section className="p6-card" aria-label="账号管理与切换">
          <div className="p6-card-head">
            <div className="p6-head-left">
              <UserRound size={17} color="#1e6bff" />
              <h2>账号管理</h2>
            </div>
            <span className="p6-sub-hint">
              {loginMode === "cloud" ? "云端已登录" : "离线登录"}
            </span>
          </div>

          <div className="p1-account-sheet">
            <div className="p1-account-list">
              {PRESET_ACCOUNTS.map((acc) => {
                const isCurrent = acc.userId === currentUser.userId;
                return (
                  <button
                    key={acc.userId}
                    type="button"
                    disabled={switchingTo !== null}
                    className={`p1-account-item ${isCurrent ? "is-active" : ""}`}
                    onClick={async () => {
                      if (isCurrent) return;
                      setSwitchingTo(acc.username);
                      await onSwitchUser(acc.username);
                      setSwitchingTo(null);
                    }}
                  >
                    <div>
                      <strong>{acc.displayName}</strong>
                      <span>{acc.username}</span>
                    </div>
                    {isCurrent ? (
                      <span className="p1-account-badge">
                        <Check size={14} /> 当前
                      </span>
                    ) : (
                      <span className="p1-account-go">
                        {switchingTo === acc.username ? "切换中…" : "切换"}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className="p1-account-logout"
              onClick={onLogout}
            >
              <LogOut size={16} />
              退出登录
            </button>
          </div>
        </section>
      )}

      {toast && <div className="p2-toast is-visible">{toast}</div>}

      <BottomSheet
        open={clinInfoOpen}
        title="临床量表映射说明"
        onClose={() => setClinInfoOpen(false)}
      >
        <InfoList
          rows={[
            { label: "映射依据", value: "基于端侧五维运动学指标启发式推算" },
            { label: "缺失维度", value: "肌张力（Ashworth）与抗阻肌力未测" },
            { label: "存储方式", value: "本机离线优先，联网自动静默同步云端备份" },
          ]}
        />
        <p className="sheet-note">
          Brunnstrom 分期与 FMA-UE 参考分仅用于居家训练趋势观察与自我激励，不构成临床医疗诊断。
        </p>
      </BottomSheet>

      <BottomSheet
        open={deleteTarget !== null}
        title={deleteTarget?.kind === "all" ? "清空本地康复档案" : "删除训练记录"}
        onClose={() => setDeleteTarget(null)}
      >
        <p className="sheet-lead">
          {deleteTarget?.kind === "all"
            ? `确定要删除全部 ${records.length} 条记录及对应的 3D 动作回放吗？`
            : deleteTarget
              ? `确定删除「${formatShortDate(deleteTarget.record.createdAt)} · ${deleteTarget.record.modeLabel}」及其 3D 回放吗？`
              : ""}
        </p>
        <div className="sheet-actions">
          <button
            type="button"
            className="sheet-btn"
            onClick={() => setDeleteTarget(null)}
          >
            取消
          </button>
          <button
            type="button"
            className="sheet-btn is-danger"
            onClick={() => void confirmDelete()}
          >
            确认删除
          </button>
        </div>
      </BottomSheet>

      {replaySession && (
        <SessionReplayModal
          record={replaySession.record}
          frames={replaySession.frames}
          onClose={() => setReplaySession(null)}
        />
      )}
    </div>
  );
}

interface DayRecordGroup {
  key: string;
  title: string;
  subDate: string;
  avgScore: number;
  items: LocalSessionRecord[];
}

const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

function localDayKey(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDayHeading(ts: number, now = Date.now()): { title: string; subDate: string } {
  const d = new Date(ts);
  const n = new Date(now);
  const startOfDay = (x: Date) =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOfDay(n) - startOfDay(d)) / 86400000);
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  const wd = WEEKDAY_ZH[d.getDay()];

  if (diffDays === 0) return { title: "今天", subDate: `${md} ${wd}` };
  if (diffDays === 1) return { title: "昨天", subDate: `${md} ${wd}` };
  if (diffDays === 2) return { title: "前天", subDate: `${md} ${wd}` };
  if (d.getFullYear() === n.getFullYear()) return { title: md, subDate: wd };
  return { title: `${d.getFullYear()}年${md}`, subDate: wd };
}

function formatTimeOnly(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function groupRecordsByDay(records: LocalSessionRecord[]): DayRecordGroup[] {
  const sorted = [...records].sort((a, b) => b.createdAt - a.createdAt);
  const byKey = new Map<string, LocalSessionRecord[]>();
  for (const rec of sorted) {
    const key = localDayKey(rec.createdAt);
    const list = byKey.get(key);
    if (list) list.push(rec);
    else byKey.set(key, [rec]);
  }
  const now = Date.now();
  return Array.from(byKey.entries()).map(([key, items]) => {
    const { title, subDate } = formatDayHeading(items[0].createdAt, now);
    const avgScore = Math.round(
      items.reduce((sum, r) => sum + r.assessment.overall, 0) / items.length
    );
    return { key, title, subDate, avgScore, items };
  });
}

function RomChart({
  series,
  refDeg,
}: {
  series: { t: number; v: number }[];
  refDeg: number;
}) {
  const W = 280;
  const H = 96;
  const pad = 8;
  const vals = series.map((p) => p.v);
  const maxV = Math.max(90, refDeg + 10, ...vals);
  const minV = Math.min(0, ...vals);
  const n = series.length;
  const x = (i: number) => pad + (i * (W - 2 * pad)) / Math.max(1, n - 1);
  const y = (v: number) =>
    H - pad - ((v - minV) / Math.max(1, maxV - minV)) * (H - 2 * pad);
  const pts = series.map((p, i) => `${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const refY = y(refDeg);
  return (
    <svg
      className="p6-rom-chart"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label="手指角度趋势图"
    >
      <line
        x1={pad}
        y1={refY}
        x2={W - pad}
        y2={refY}
        stroke="#94a3b8"
        strokeWidth="1"
        strokeDasharray="4 4"
      />
      <text x={W - pad} y={refY - 4} textAnchor="end" fontSize="9" fill="#94a3b8">
        健康参考 {refDeg}°
      </text>
      <polyline
        points={pts}
        fill="none"
        stroke="#2563eb"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {series.map((p, i) => (
        <circle key={i} cx={x(i)} cy={y(p.v)} r="3" fill="#2563eb" />
      ))}
    </svg>
  );
}
