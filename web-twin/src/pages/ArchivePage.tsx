import { captureLogin } from "../storage/authStore";
import { collectGames, gameCatalog, gameDuration, gameStats } from "../storage/gameActivity";
import { GameStats } from "./GamesPage";
import { singleFingerKey } from "../storage/localArchive";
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

import { ProgressTrend } from "../features/experience/report/ProgressTrend";
import { SessionReplayModal } from "../components/ArchiveVisuals";
import { BottomSheet, InfoList } from "../components/BottomSheet";
import {
  PRESET_ACCOUNTS,
  type AuthUserProfile,
} from "../storage/authStore";
import {
  hydrateReplayFrames,
  queueCloudDeleteAndFlush,
  pendingArchiveCount,
  syncAllForCurrentUser,
} from "../storage/cloudSync";
import {
  clearLocalArchive,
  computeArchiveSummary,
  deleteSessionRecord,
  formatShortDate, formatHourMinute,
  loadSessionRecords,
  tennisRounds,
  loadArchiveEntries,
} from "../storage/localArchive";
import { clearPracticeRecords, handLabelZh } from "../training/baselineStore";
import { FINGER_REFERENCE_ROM_DEG } from "../training/fingerMetrics";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import type {
  HandStateFrame,
  LocalSessionRecord,
  TaskMode,
  TrainingHand,
} from "../types/protocol";

type HandFilter = "all" | TrainingHand;
type ModeFilter = "all" | "games" | TaskMode;

const MODE_FILTER_OPTIONS: ReadonlyArray<{ key: ModeFilter; label: string }> = [
  { key: "all", label: "全部项目" },
  { key: "twin_extension", label: "五指伸展" },
  { key: "twin_pinch", label: "拇指对指" },
  { key: "twin_single_finger", label: "单指屈伸" },
  { key: "games", label: "趣味游戏" },
];

export function ArchivePage({
  initialGamesHand,
  onStartTraining,
  currentUser,
  loginMode,
  onSwitchUser,
  onLogout,
}: {
  initialGamesHand?: TrainingHand;
  onStartTraining: () => void;
  currentUser?: AuthUserProfile;
  loginMode?: "cloud" | "offline";
  onSwitchUser?: (username: string) => Promise<void>;
  onLogout?: () => void;
}) {
  const [records, setRecords] = useState<LocalSessionRecord[]>(() =>
    loadSessionRecords()
  );
  const [handFilter, setHandFilter] = useState<HandFilter>(initialGamesHand??"all");
  const [modeFilter, setModeFilter] = useState<ModeFilter>(initialGamesHand?"games":"all");
  const [gameLimit,setGameLimit]=useState(6);
  const localTennis = tennisRounds();
  const totalRecords = records.length+localTennis.length;
  const games=gameStats(collectGames(records,localTennis),handFilter);
  const showGames = modeFilter==="games" || (modeFilter==="all" && games.rounds.length>0);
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
    null | { kind: "single"; record: Pick<LocalSessionRecord,"handedness"|"createdAt"|"modeLabel"|"hasReplay"|"sessionId"> & {mode:string} } | { kind: "all" }
  >(null);
  const [toast, setToast] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<"syncing" | "synced" | "offline">(
    "syncing"
  );

  const runSilentSync = useCallback(async (manual = false) => {
    const current = captureLogin();
    setSyncState("syncing");
    const result = await syncAllForCurrentUser();
    if (!current()) return;
    setRecords(result.records);
    setSyncState(result.reachable ? "synced" : "offline");
    if (manual) {
      if (!result.reachable) {
        setToast("同步未完成，已保留本地档案");
      } else if (result.pendingCount) {
        setToast(`仍有 ${result.pendingCount} 条变更待同步`);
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
    const refresh = () => setRecords(loadSessionRecords());
    window.addEventListener("handrehab-archive-change", refresh);
    void runSilentSync(false);
    return () => window.removeEventListener("handrehab-archive-change", refresh);
  }, [runSilentSync]);

  useEffect(() => {
    if (!toast) return undefined;
    const t = window.setTimeout(() => setToast(null), 2000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});

  const filteredRecords = useMemo(
    () =>
      records.filter(
        (r) =>
          r.mode!=="game_orchard" && (handFilter === "all" || r.handedness === handFilter) &&
          (modeFilter === "all" || r.mode === modeFilter)
      ),
    [records, handFilter, modeFilter]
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

  // 统一解析「康复趋势」与「手指角度趋势」的同口径分组：
  // 绝不把左右手或不同训练项目混连成一条线；当用户停在「全部 / 全部项目」时，
  // 自动选取最近一次练满 >=2 条记录的同手别同项目分组，并清晰标出统计口径。
  const comparableSlice = useMemo(() => {
    const now = Date.now();
    const cutoff = range === "4w" ? now - 28 * 86400000 : 0;
    const pool = records.filter(
      (r) =>
        r.mode !== "game_orchard" &&
        r.createdAt >= cutoff &&
        !r.assessment.dataHonesty.sourcesUsed.includes("mock_glove") &&
        (handFilter === "all" || r.handedness === handFilter) &&
        (modeFilter === "all" || r.mode === modeFilter)
    );
    if (pool.length === 0) {
      return {
        records: [] as LocalSessionRecord[],
        effectiveHand: handFilter === "all" ? null : handFilter,
        effectiveMode: modeFilter === "all" || modeFilter === "games" ? null : modeFilter,
        autoSelected: false,
      };
    }
    const groupOf = (r: LocalSessionRecord) => {
      if (r.mode === "twin_single_finger") {
        return `${r.handedness}|${r.mode}|${singleFingerKey(r.assessment) ?? "legacy"}|${r.targetReps}`;
      }
      return `${r.handedness}|${r.mode}`;
    };

    const groups = new Map<string, LocalSessionRecord[]>();
    for (const r of pool) {
      const k = groupOf(r);
      const list = groups.get(k);
      if (list) list.push(r);
      else groups.set(k, [r]);
    }
    const sortedGroups = Array.from(groups.values()).map((list) =>
      [...list].sort((a, b) => b.createdAt - a.createdAt)
    );
    // 优先选 >=2 条记录里最近练过的同口径组；否则选最近 1 条所在组
    const comparableGroups = sortedGroups.filter((g) => g.length >= 2);
    const chosenPool = comparableGroups.length > 0 ? comparableGroups : sortedGroups;

    let chosen = chosenPool[0];
    if (modeFilter === "twin_single_finger") {
      // 若用户切到了单指屈伸，优先匹配当前选中的手指タブ
      const matchFinger = chosenPool.find(
        (g) => g[0].assessment.singleFinger?.targetFinger === romFinger
      );
      if (matchFinger) chosen = matchFinger;
    } else {
      chosenPool.sort((a, b) => b[0].createdAt - a[0].createdAt);
      chosen = chosenPool[0];
    }

    const sample = chosen[0];
    const autoSelected =
      handFilter === "all" ||
      modeFilter === "all" ||
      (modeFilter === "twin_single_finger" && groups.size > 1);
    return {
      records: chosen,
      effectiveHand: sample.handedness,
      effectiveMode: sample.mode,
      autoSelected,
    };
  }, [records, handFilter, modeFilter, range, romFinger]);

  // 单指伸展角度随训练的变化（与康复趋势同口径，不混手/不混项目）
  const romSeries = useMemo(() => {
    const scope = comparableSlice.records;
    if (scope.length === 0 || !comparableSlice.effectiveMode) return [];
    const key = singleFingerKey(scope[0].assessment);
    const asc = [...scope]
      .filter(
        (r) =>
          comparableSlice.effectiveMode !== "twin_single_finger" ||
          (key &&
            singleFingerKey(r.assessment) === key &&
            r.assessment.singleFinger?.targetFinger === romFinger &&
            r.assessment.singleFinger.range)
      )
      .filter((r) => Array.isArray(r.assessment.fingerRom))
      .sort((a, b) => a.createdAt - b.createdAt);
    return asc
      .map((r) => ({
        t: r.createdAt,
        v: (r.assessment.fingerRom as number[])[romFinger],
      }))
      .filter((p) => typeof p.v === "number" && Number.isFinite(p.v));
  }, [comparableSlice, romFinger]);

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
    const current = captureLogin();
    const target = deleteTarget;
    if (!target) return;
    setDeleteTarget(null);
    if (target.kind === "all") {
      const allIds = loadArchiveEntries().map((r) => r.sessionId);
      const sync = queueCloudDeleteAndFlush(allIds);
      await clearLocalArchive();
      if (!current()) return;
      clearPracticeRecords();
      setRecords([]);
      void sync.then(() => {
        if (current()) setRecords(loadSessionRecords());
      });
      setToast("已清空全部档案");
      return;
    }
    const deletedHand = target.record.handedness;
    const deletedId = target.record.sessionId;
    const sync = queueCloudDeleteAndFlush([deletedId]);
    const remaining = await deleteSessionRecord(deletedId);
    if (!current()) return;
    if (
      target.record.mode === "baseline_rom" &&
      !remaining.some(
        (r) => r.mode === "baseline_rom" && r.handedness === deletedHand,
      )
    ) {
      clearPracticeRecords(deletedHand);
    }
    setRecords(remaining);
    void sync.then(() => {
      if (current()) setRecords(loadSessionRecords());
    });
    setToast("已删除该条记录");
  };

  const pendingSyncCount = pendingArchiveCount();

  const visionSources = useMemo(() => {
    const s = new Set<string>();
    for (const r of filteredRecords) {
      for (const src of r.assessment.dataHonesty.sourcesUsed) {
        if (src !== "mock_glove") s.add(src);
      }
    }
    if (s.size === 0) return "暂无视觉记录";
    const labels: string[] = [];
    if (s.has("vision_rear")) labels.push("后置摄像头");
    if (s.has("vision_front")) labels.push("前置摄像头");
    return labels.join(" / ") || Array.from(s).join(" / ");
  }, [filteredRecords]);

  const trendData = useMemo(() => {
    const inScope = comparableSlice.records;
    const rangeLabel = range === "4w" ? "近4周" : "全部";
    const modeLabel =
      MODE_FILTER_OPTIONS.find((m) => m.key === (comparableSlice.effectiveMode ?? modeFilter))
        ?.label ??
      (comparableSlice.effectiveMode === "baseline_rom" ? "基线评估" : "全部项目");
    const handLabel = comparableSlice.effectiveHand
      ? handLabelZh(comparableSlice.effectiveHand)
      : handFilter === "all"
        ? "全部手别"
        : handLabelZh(handFilter);
    const scopeSuffix = comparableSlice.autoSelected ? "（按最近同口径展示）" : "";
    const scopeLabel = `${handLabel} · ${modeLabel} · ${rangeLabel}${scopeSuffix}`;

    if (inScope.length === 0) {
      return {
        comparability: "empty" as const,
        metricLabel: "完成次数",
        unit: "次",
        sourceLabel: visionSources,
        scopeLabel,
        reasonText: "当前筛选条件下暂无真实视觉训练记录。",
        points: [],
      };
    }

    if (
      comparableSlice.effectiveMode === "twin_single_finger" &&
      !singleFingerKey(inScope[0].assessment)
    ) {
      return {
        comparability: "incomparable" as const,
        metricLabel: "完成次数",
        unit: "次",
        sourceLabel: visionSources,
        scopeLabel,
        reasonText: "这条单指旧记录缺少目标指信息，暂不连线比较。",
        points: [],
      };
    }

    if (inScope.length < 2) {
      return {
        comparability: "insufficient" as const,
        metricLabel: "完成次数",
        unit: "次",
        sourceLabel: visionSources,
        scopeLabel,
        reasonText: "至少需要 2 次同手别、同项目的记录才能绘制趋势线。",
        points: [],
      };
    }

    const srcSet = new Set<string>();
    for (const r of inScope) {
      for (const src of r.assessment.dataHonesty.sourcesUsed) {
        if (src !== "mock_glove") srcSet.add(src);
      }
    }
    const srcLabels: string[] = [];
    if (srcSet.has("vision_rear")) srcLabels.push("后置摄像头");
    if (srcSet.has("vision_front")) srcLabels.push("前置摄像头");

    const asc = [...inScope].sort((a, b) => a.createdAt - b.createdAt).slice(-12);
    return {
      comparability: "comparable" as const,
      metricLabel: "完成次数",
      unit: "次",
      sourceLabel: srcLabels.join(" / ") || visionSources,
      scopeLabel,
      reasonText: "仅汇总同手别、同项目的真实视觉记录完成量。",
      points: asc.map((r) => ({
        id: r.sessionId,
        dateLabel: formatShortDate(r.createdAt),
        value: r.completedReps,
      })),
    };
  }, [comparableSlice, handFilter, modeFilter, range, visionSources]);

  const comparableDeltaPct = useMemo(() => {
    if (trendData.comparability !== "comparable" || comparableSlice.records.length < 2) {
      return null;
    }
    const asc = [...comparableSlice.records].sort((a, b) => a.createdAt - b.createdAt);
    const first = asc[0].assessment.overall;
    const last = asc[asc.length - 1].assessment.overall;
    if (!Number.isFinite(first) || first <= 0 || !Number.isFinite(last)) return null;
    return Math.round(((last - first) / first) * 100);
  }, [comparableSlice.records, trendData.comparability]);

  return (
    <div className="p6">
      <header className="p6-header">
        <h1>康复档案</h1>
        <div className="p6-header-right">
          {totalRecords > 0 && (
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
            disabled={syncState === "syncing" || loginMode === "offline"}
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
              {loginMode === "offline" ? "仅本机" : syncState === "syncing"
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

      {/* 项目筛选栏（同手 + 同项目才绘制可比趋势） */}
      <div className="p6-rom-seg" role="tablist" aria-label="按训练项目筛选" style={{ marginTop: 8 }}>
        {MODE_FILTER_OPTIONS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={modeFilter === item.key}
            className={modeFilter === item.key ? "is-active" : ""}
            onClick={() => setModeFilter(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {modeFilter!=="games" && <>
      <section className="p6-stats" aria-label="累计统计">
        <div className="p6-stat">
          <strong>{summary.totalSessions+(showGames?games.rounds.length:0)}</strong>
          <span>累计训练(次)</span>
        </div>
        <div className="p6-stat">
          <strong>{showGames ? Math.max(1,Math.round((games.seconds+filteredRecords.reduce((sum,r)=>sum+r.assessment.durationSec,0))/60)) : summary.totalMinutes}</strong>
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
            {comparableDeltaPct !== null && (
              <span
                className={`p6-improve ${
                  comparableDeltaPct >= 0 ? "is-up" : "is-down"
                }`}
              >
                <TrendingUp size={12} />
                {comparableDeltaPct >= 0
                  ? `+${comparableDeltaPct}%`
                  : `${comparableDeltaPct}%`}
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

        <ProgressTrend data={trendData} />
      </section>

      {/* 手指角度趋势：看到单指一点点变好（康复正向反馈） */}
      <section className="p6-card" aria-label="手指角度趋势">
        <div className="p6-card-head">
          <div className="p6-head-left">
            <h2>手指角度趋势</h2>
            {comparableSlice.autoSelected && comparableSlice.effectiveHand && comparableSlice.effectiveMode && (
              <span className="p6-map-pill">
                {handLabelZh(comparableSlice.effectiveHand)} ·{" "}
                {MODE_FILTER_OPTIONS.find((m) => m.key === comparableSlice.effectiveMode)?.label ??
                  (comparableSlice.effectiveMode === "baseline_rom" ? "基线评估" : "训练")}
              </span>
            )}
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

      <section className="p6-card" aria-label="数据来源与采集说明">
        <div className="p6-card-head">
          <div className="p6-head-left">
            <h2>数据来源与采集说明</h2>
            <span className="p6-map-pill">诚实口径</span>
          </div>
          <button
            type="button"
            className="p1-info"
            aria-label="数据来源说明"
            onClick={() => setClinInfoOpen(true)}
          >
            <Info size={17} />
          </button>
        </div>

        <div className="p6-clin-grid">
          <div className="p6-clin-box">
            <span className="p6-clin-label">当前筛选来源</span>
            <strong className="p6-clin-val" style={{ fontSize: 15 }}>
              {visionSources}
            </strong>
          </div>
          <div className="p6-clin-box">
            <span className="p6-clin-label">未采集通道</span>
            <strong className="p6-clin-val" style={{ fontSize: 15 }}>
              张力 / IMU
            </strong>
          </div>
        </div>
        <p className="p6-sub-hint" style={{ marginTop: 8 }}>
          仅统计真实视觉记录；不从总分反推临床分期或医疗量表分值。
        </p>
      </section>

      </>}
      {showGames && <section className="p6-card" aria-label="趣味游戏">
        <div className="p6-card-head"><h2>趣味游戏</h2><span className="p6-sub-hint">近七天局数</span></div>
        <GameStats stats={games}/>
        <p className="p6-sub-hint">所有玩法合并统计，游戏成绩不参与康复趋势。</p>
        {games.rounds.length===0 && <p>还没有保存过游戏记录。</p>}
        {games.rounds.slice(0,gameLimit).map(g=>{
          const rec=g.record;
          const name=gameCatalog.find(item=>item.id===g.game)?.name;
          return <article className="fun-round" key={g.id}>
            <div><strong>{name} · {handLabelZh(g.hand)}</strong><small>{formatShortDate(g.at)} {formatHourMinute(g.at)}</small></div>
            <p>{g.detail}</p>
            <div><small>{gameDuration(g.seconds)} · {g.synced?"已同步":loginMode==="offline"?"本机":"待同步"}</small>
              <span style={{flex:1}}/>
              {rec?.hasReplay && <button onClick={()=>void openReplay(rec)}><Play size={13}/>回放</button>}
              <button aria-label={"删除"+name+"记录"} onClick={()=>{
                if(rec) return setDeleteTarget({kind:"single",record:rec});
                setDeleteTarget({kind:"single",record:{sessionId:g.id,mode:"game_table_tennis",modeLabel:"掌控乒乓",createdAt:g.at,handedness:g.hand,hasReplay:false}});
              }}><Trash2 size={15}/></button>
            </div>
          </article>;
        })}
        {gameLimit<games.rounds.length && <button className="p6-collapse-all-btn" onClick={()=>setGameLimit(n=>n+10)}>查看更多</button>}
      </section>}
      {modeFilter!=="games" && (filteredRecords.length>0 || !showGames) &&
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
                ? "完成一次手部评估、五指伸展或对指训练后，报告与 3D 动作录像将自动保存在这里。"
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
                        {group.items.length} 次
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
                                  {rec.assessment.execution ? "V" + (rec.assessment.execution.version ?? "待同步") + " · 有效 " + rec.assessment.execution.activeMs/1000 + " 秒" : "约 " + durationMin + " 分钟"} · 达标 {rec.completedReps}/
                                  {rec.targetReps}
                                  {rec.hasReplay ? " · 含 3D 录像" : ""}
                                  {rec.assessment.syncStatus !== "synced"
                                    ? " · 待同步"
                                    : ""}
                                </span>
                              </div>
                              <div className="p6-row-right">
                                <span className="p6-row-score">{rec.mode === "twin_single_finger"
                                  ? (rec.assessment.singleFinger ? FINGER_NAMES_ZH[rec.assessment.singleFinger.targetFinger] : "单指") +
                                    " " + rec.completedReps + "/" + rec.targetReps + " 次"
                                  : score + " 分"}</span>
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
      </section>}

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
        title="数据来源与统计说明"
        onClose={() => setClinInfoOpen(false)}
      >
        <InfoList
          rows={[
            { label: "数据来源", value: visionSources },
            { label: "趋势口径", value: "仅同手别、同训练项目的真实视觉记录绘制趋势" },
            { label: "缺失通道", value: "张力、IMU（未连接实体传感手套）" },
            { label: "存储方式", value: "本机离线优先，云端账号联网自动幂等同步" },
          ]}
        />
        <p className="sheet-note">
          所有记录仅反映画面中的训练表现，不映射临床分期或医疗量表分值，不构成医疗诊断。
        </p>
      </BottomSheet>

      <BottomSheet
        open={deleteTarget !== null}
        title={deleteTarget?.kind === "all" ? "清空康复档案" : "删除训练记录"}
        onClose={() => setDeleteTarget(null)}
      >
        <p className="sheet-lead">
          {deleteTarget?.kind === "all"
            ? `确定要删除全部 ${totalRecords} 条记录（包括趣味游戏）及对应的 3D 动作回放吗？`
            : deleteTarget
              ? `确定删除「${formatShortDate(deleteTarget.record.createdAt)} · ${deleteTarget.record.modeLabel}」${deleteTarget.record.hasReplay?"及其 3D 回放":""}吗？`
              : ""}
          {loginMode==="cloud" && "联网后将同步删除此账号的云端记录。"}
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
    return { key, title, subDate, items };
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
