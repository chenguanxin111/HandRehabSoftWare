import { roundsKey, isTennis, isSynced, tennisSession, type ArchiveEntry, type TennisRound, type TennisSession } from "./tennisRounds";
/**
 * M3 纯单机本地档案与回放存储：
 * - LocalStorage：五维评估历史报告（LocalSessionRecord[]）、当前采纳处方（RehabPrescription）、
 *   以及训练结束跳转结算页时的暂存会话；
 * - IndexedDB：按 sessionId 持久化录制的关键帧序列（HandStateFrame[]），供 P06 3D 动作回放；
 *   在无 IndexedDB 环境（如 Vitest Node 测试）自动降级为内存 Map，保持接口完全一致。
 */

import type { UncountedReasonItem } from "../features/experience/report/reportTypes";
import type {
  FiveDimAssessment,
  HandStateFrame,
  LocalSessionRecord,
  RehabPrescription,
  TaskMode,
  TrainingHand,
} from "../types/protocol";
import { captureLogin, scopedStorageKey } from "./authStore";

const REPORTS_KEY = "handrehab.m3.reports";
const PRESCRIPTION_KEY = "handrehab.m3.prescription";
const MAX_LOCAL_REPORTS = 100;
const MAX_REPLAY_FRAMES = 600;

const DB_NAME = "handrehab_m3_db";
const DB_VERSION = 1;
const REPLAY_STORE = "replays";

export const TASK_MODE_LABELS_ZH: Record<TaskMode, string> = {
  baseline_rom: "手部评估",
  twin_extension: "五指伸展",
  twin_pinch: "拇指对指",
  twin_single_finger: "单指屈伸",
  game_orchard: "抓取苹果",
  free_twin: "自由孪生",
};

/** 训练刚结束、等待用户在 P04 结算页确认保存的临时上下文（仅会话内有效）。 */
export interface PendingSettlement {
  assessment: FiveDimAssessment;
  handedness: TrainingHand;
  completedReps: number;
  targetReps: number;
  frames: HandStateFrame[];
  createdAt: number;
  targetFinger?: 1 | 2 | 3 | 4 | null;
  uncountedReasons?: UncountedReasonItem[];
  singleFingerRom?: { minOpenDeg: number; maxFlexDeg: number } | null;
}

let settlementOwner = captureLogin();
let pendingSettlementRef: PendingSettlement | null = null;
const memoryReplayStore = new Map<string, HandStateFrame[]>();

export function setPendingSettlement(pending: PendingSettlement | null): void {
  settlementOwner = captureLogin();
  pendingSettlementRef = pending;
}

export function getPendingSettlement(): PendingSettlement | null {
  return settlementOwner() ? pendingSettlementRef : null;
}

/** 均匀降采样录制帧至最多 MAX_REPLAY_FRAMES，兼顾流畅回放与轻量存储。 */
export function downsampleFramesForReplay(
  frames: readonly HandStateFrame[],
  maxFrames = MAX_REPLAY_FRAMES
): HandStateFrame[] {
  if (frames.length <= maxFrames) return [...frames];
  const step = (frames.length - 1) / (maxFrames - 1);
  const out: HandStateFrame[] = [];
  for (let i = 0; i < maxFrames; i += 1) {
    out.push(frames[Math.round(i * step)]);
  }
  return out;
}

// ---------- LocalStorage：报告列表与处方（按登录用户分仓隔离） ----------

// Both games live in the same per-account session archive. Only assessed
// sessions are exposed to the clinical report / recommendation code.
function readStoredRecords(): ArchiveEntry[] {
  let entries: ArchiveEntry[] = [];
  try {
    const key = scopedStorageKey(REPORTS_KEY);
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    entries = parsed.map((item) => ({
      ...item,
      handedness: item.handedness === "left" ? "left" : "right",
    }));
    const legacy = window.localStorage.getItem(roundsKey());
    if (legacy) {
      const old: TennisRound[] = JSON.parse(legacy);
      const ids = new Set(entries.map((r) => r.sessionId));
      for (const row of old) {
        const item = tennisSession({
          ...row,
          sessionId: undefined,
          synced: false,
        });
        if (!ids.has(item.sessionId)) {
          entries.push(item);
          ids.add(item.sessionId);
        }
      }
      entries.sort((a, b) => b.createdAt - a.createdAt);
      window.localStorage.setItem(key, JSON.stringify(entries));
      window.localStorage.removeItem(roundsKey());
    }
  } catch {
    /* Never discard the old store on invalid data or quota exhaustion. */
  }
  return entries;
}

const isSimulation = (record: ArchiveEntry) =>
  !isTennis(record) &&
  record.assessment?.dataHonesty?.sourcesUsed?.includes("mock_glove") === true;

export function loadArchiveEntries(): ArchiveEntry[] {
  return readStoredRecords().filter((r) => !isSimulation(r));
}

export function tennisRounds(): TennisRound[] {
  return loadArchiveEntries()
    .filter(isTennis)
    .map((r) => ({
      ...r.game,
      sessionId: r.sessionId,
      at: r.createdAt,
      hand: r.handedness,
      synced: isSynced(r),
    }));
}

export function saveRound(round: TennisRound): TennisSession | null {
  try {
    const record = tennisSession({ ...round, synced: false });
    const entries = loadArchiveEntries();
    writeEntries([
      record,
      ...entries.filter((r) => r.sessionId !== record.sessionId),
    ]);
    return record;
  } catch {
    return null;
  }
}

export function loadSessionRecords(): LocalSessionRecord[] {
  return loadArchiveEntries()
    .filter((r): r is LocalSessionRecord => !isTennis(r))
    .map((record) =>
      record.mode === "twin_single_finger"
        ? {
            ...record,
            assessment: {
              ...record.assessment,
              weakestFinger: -1,
              clinicalRef: null,
              fingerStatus: null,
              evidence: (record.assessment.evidence ?? []).filter(
                (e) => e.dimension === "completion",
              ),
            },
          }
        : record,
    );
}

function writeEntries(records: ArchiveEntry[]): void {
  const archived = readStoredRecords().filter(isSimulation);
  // The rolling cap applies to uploaded reports only. Keep all game rounds
  // for lifetime totals and never evict offline changes.
  let reports = 0;
  const kept = records.filter(
    (r) =>
      !isSimulation(r) &&
      (isTennis(r) ||
        r.mode === "game_orchard" ||
        !isSynced(r) ||
        ++reports <= MAX_LOCAL_REPORTS),
  );
  window.localStorage.setItem(
    scopedStorageKey(REPORTS_KEY),
    JSON.stringify([...kept, ...archived]),
  );
  window.dispatchEvent?.(new Event("handrehab-archive-change"));
}

/** An offline run retains its task values, only attach the verified server revision. */
export function bindPlanVersion(id: string, version: number) {
  const entries = loadArchiveEntries();
  let changed = false;
  for (const item of entries) {
    if (isTennis(item)) continue;
    const run = item.assessment.execution;
    if (run?.prescriptionId === id && run.version === null) {
      run.version = version;
      item.assessment.syncStatus = "local_only";
      changed = true;
    }
  }
  if (changed) writeEntries(entries);
}

export function markSessionsSynced(ids: readonly string[]) {
  const set = new Set(ids);
  const all = loadArchiveEntries();
  if (!all.some((r) => set.has(r.sessionId) && !isSynced(r))) return;
  writeEntries(
    all.map((r) =>
      !set.has(r.sessionId)
        ? r
        : isTennis(r)
          ? { ...r, syncStatus: "synced" }
          : { ...r, assessment: { ...r.assessment, syncStatus: "synced" } },
    ),
  );
}

export function mergeCloudSessionRecords(
  cloud: readonly ArchiveEntry[],
): LocalSessionRecord[] {
  const byId = new Map(loadArchiveEntries().map((r) => [r.sessionId, r]));
  let changed = false;
  for (const remote of cloud) {
    const local = byId.get(remote.sessionId);
    // A GET is not an acknowledgement for an unsent edit or a conflicting id.
    if (local) continue;
    byId.set(remote.sessionId, remote);
    changed = true;
  }
  if (changed)
    writeEntries([...byId.values()].sort((a, b) => b.createdAt - a.createdAt));
  return loadSessionRecords();
}

function prescriptionKeyFor(hand?: TrainingHand): string {
  const base = hand ? `${PRESCRIPTION_KEY}.${hand}` : PRESCRIPTION_KEY;
  return scopedStorageKey(base);
}

export function loadAdoptedPrescription(
  hand?: TrainingHand
): RehabPrescription | null {
  try {
    let raw = window.localStorage.getItem(prescriptionKeyFor(hand));
    if (!raw && hand === "right") {
      raw = window.localStorage.getItem(scopedStorageKey(PRESCRIPTION_KEY));
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RehabPrescription>;
    if (!parsed || typeof parsed.prescriptionId !== "string") return null;
    if (parsed.status === "revoked" || parsed.status === "superseded" || !parsed.userConfirmed) return null;
    if (!parsed.planSummary || !Array.isArray(parsed.focusFingers)) return null;
    return parsed as RehabPrescription;
  } catch {
    return null;
  }
}

export function discardPrescription(hand: TrainingHand, id: string) {
  if (loadAdoptedPrescription(hand)?.prescriptionId !== id) return;
  // A tombstone also shadows the legacy right-hand fallback.
  window.localStorage.setItem(prescriptionKeyFor(hand), JSON.stringify({ prescriptionId: id, status: "revoked" }));
  window.dispatchEvent?.(new Event("handrehab-plan-change"));
}

export function saveAdoptedPrescription(
  rx: RehabPrescription,
  hand?: TrainingHand
): RehabPrescription {
  const confirmed: RehabPrescription = {
    ...rx,
    status: "adopted",
    userConfirmed: true,
    adoptedAt: rx.adoptedAt ?? Date.now(),
  };
  try {
    window.localStorage.setItem(
      prescriptionKeyFor(hand),
      JSON.stringify(confirmed)
    );
  } catch {
    // 静默忽略
  }
  window.dispatchEvent?.(new Event("handrehab-plan-change"));
  return confirmed;
}

// ---------- IndexedDB：动作帧回放仓库 ----------

function hasIndexedDb(): boolean {
  return typeof globalThis !== "undefined" && "indexedDB" in globalThis && Boolean(globalThis.indexedDB);
}

function openReplayDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(REPLAY_STORE)) {
        db.createObjectStore(REPLAY_STORE, { keyPath: "sessionId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveReplayFrames(
  sessionId: string,
  frames: readonly HandStateFrame[]
): Promise<number> {
  const compact = downsampleFramesForReplay(frames);
  sessionId = scopedStorageKey(sessionId);
  memoryReplayStore.set(sessionId, compact);
  if (!hasIndexedDb()) return compact.length;
  try {
    const db = await openReplayDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(REPLAY_STORE, "readwrite");
      tx.objectStore(REPLAY_STORE).put({ sessionId, frames: compact });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // 回退到内存存储
  }
  return compact.length;
}

export async function loadReplayFrames(
  sessionId: string
): Promise<HandStateFrame[]> {
  sessionId = scopedStorageKey(sessionId);
  const cached = memoryReplayStore.get(sessionId);
  if (cached && cached.length > 0) return cached;
  if (!hasIndexedDb()) return [];
  try {
    const db = await openReplayDb();
    const frames = await new Promise<HandStateFrame[]>((resolve, reject) => {
      const tx = db.transaction(REPLAY_STORE, "readonly");
      const req = tx.objectStore(REPLAY_STORE).get(sessionId);
      req.onsuccess = () => {
        const result = req.result as
          | { sessionId: string; frames: HandStateFrame[] }
          | undefined;
        resolve(result?.frames ?? []);
      };
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (frames.length > 0) memoryReplayStore.set(sessionId, frames);
    return frames;
  } catch {
    return [];
  }
}

/** 原子保存一次完整训练：报告写入 LocalStorage（syncStatus: "local_only"），帧序列写入 IndexedDB。 */
export async function saveCompletedSession(params: {
  assessment: FiveDimAssessment;
  handedness?: TrainingHand;
  completedReps: number;
  targetReps: number;
  frames: readonly HandStateFrame[];
  createdAt?: number;
}): Promise<LocalSessionRecord> {
  const stillCurrent = captureLogin();
  const createdAt = params.createdAt ?? Date.now();
  const savedCount =
    params.frames.length > 0
      ? await saveReplayFrames(params.assessment.sessionId, params.frames)
      : 0;

  if (!stillCurrent()) throw new Error("login_changed");
  const normalizedAssessment: FiveDimAssessment = {
    ...params.assessment,
    syncStatus: "local_only",
  };

  const record: LocalSessionRecord = {
    sessionId: normalizedAssessment.sessionId,
    createdAt,
    mode: normalizedAssessment.mode,
    modeLabel: TASK_MODE_LABELS_ZH[normalizedAssessment.mode] ?? "手部训练",
    handedness: params.handedness === "left" ? "left" : "right",
    completedReps: params.completedReps,
    targetReps: params.targetReps,
    frameCount: savedCount,
    hasReplay: savedCount > 0,
    assessment: normalizedAssessment,
  };

  const existing=loadArchiveEntries().filter(item=>item.sessionId!==record.sessionId);
  writeEntries([record,...existing]);
  return record;
}

export async function deleteSessionRecord(
  sessionId: string
): Promise<LocalSessionRecord[]> {
  writeEntries(loadArchiveEntries().filter(item=>item.sessionId!==sessionId));
  sessionId = scopedStorageKey(sessionId);
  memoryReplayStore.delete(sessionId);
  if (hasIndexedDb()) {
    try {
      const db = await openReplayDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(REPLAY_STORE, "readwrite");
        tx.objectStore(REPLAY_STORE).delete(sessionId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // ignore IndexedDB error
    }
  }
  return loadSessionRecords();
}

export async function clearLocalArchive(): Promise<void> {
  pendingSettlementRef = null;
  const replayKeys = readStoredRecords().map(r => scopedStorageKey(r.sessionId));
  replayKeys.forEach(k => memoryReplayStore.delete(k));
  try {
    window.localStorage.removeItem(roundsKey());
    window.localStorage.removeItem(scopedStorageKey(REPORTS_KEY));
    window.localStorage.removeItem(scopedStorageKey(PRESCRIPTION_KEY));
    window.localStorage.removeItem(prescriptionKeyFor("left"));
    window.localStorage.removeItem(prescriptionKeyFor("right"));
  } catch {
    // ignore
  }
  if (!hasIndexedDb()) return;
  try {
    const db = await openReplayDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(REPLAY_STORE, "readwrite");
      for (const key of replayKeys) tx.objectStore(REPLAY_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

// ---------- P06 档案聚合指标 ----------

export interface TrendPoint {
  sessionId: string;
  label: string;
  /** 日期行（如 12/05），用于趋势图横轴第一行与跨日分隔。 */
  dateLabel: string;
  /** 时刻行（如 19:00），用于趋势图横轴第二行，支持单日多次清晰展示。 */
  timeLabel: string;
  modeLabel: string;
  handedness: TrainingHand;
  score: number;
  createdAt: number;
}

export interface ArchiveSummary {
  totalSessions: number;
  totalMinutes: number;
  latestScore: number | null;
  trendPoints: TrendPoint[];
  /** 相比首条趋势记录的变化百分比（如 +14），不足两条为 null。 */
  improvementPct: number | null;
  latestRecord: LocalSessionRecord | null;
}

const FOUR_WEEKS_MS = 28 * 24 * 60 * 60 * 1000;

export function formatShortDate(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const n = new Date(now);
  const sameDay =
    d.getFullYear() === n.getFullYear() &&
    d.getMonth() === n.getMonth() &&
    d.getDate() === n.getDate();
  if (sameDay) return "今日";
  const yesterday = new Date(now - 24 * 60 * 60 * 1000);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return "昨日";
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function formatMonthDay(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
}

export function formatHourMinute(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function computeArchiveSummary(
  records: readonly LocalSessionRecord[],
  range: "4w" | "all" = "4w",
  now = Date.now()
): ArchiveSummary {
  const sortedDesc = [...records].sort((a, b) => b.createdAt - a.createdAt);
  const totalSessions = sortedDesc.length;
  const totalSec = sortedDesc.reduce(
    (acc, r) => acc + Math.max(0, r.assessment.durationSec),
    0
  );
  const totalMinutes = totalSessions === 0 ? 0 : Math.max(1, Math.round(totalSec / 60));
  const latestRecord = sortedDesc[0] ?? null;
  const latestScore = latestRecord && latestRecord.mode !== "twin_single_finger" ? Math.round(latestRecord.assessment.overall) : null;

  const cutoff = range === "4w" ? now - FOUR_WEEKS_MS : 0;
  // 保留时间范围内全部记录，配合趋势图横向滚动查看单日多次及多日变化
  const filteredAsc = sortedDesc
    .filter((r) => r.createdAt >= cutoff && r.mode !== "twin_single_finger")
    .reverse();

  const trendPoints: TrendPoint[] = filteredAsc.map((r) => ({
    sessionId: r.sessionId,
    label: formatShortDate(r.createdAt, now),
    dateLabel: formatMonthDay(r.createdAt),
    timeLabel: formatHourMinute(r.createdAt),
    modeLabel: r.modeLabel,
    handedness: r.handedness,
    score: Math.round(r.assessment.overall),
    createdAt: r.createdAt,
  }));

  let improvementPct: number | null = null;
  if (trendPoints.length >= 2 && trendPoints[0].score > 0) {
    const first = trendPoints[0].score;
    const last = trendPoints[trendPoints.length - 1].score;
    improvementPct = Math.round(((last - first) / first) * 100);
  }

  return {
    totalSessions,
    totalMinutes,
    latestScore,
    trendPoints,
    improvementPct,
    latestRecord,
  };
}

export function singleFingerKey(a: FiveDimAssessment): string | null {
  const m = a.singleFinger;
  return m && a.mode === "twin_single_finger" && a.dataHonesty.sourcesUsed.length === 1
    ? [m.algorithm, m.targetFinger, m.flexTargetDeg, m.openMaxDeg, m.holdMs, a.dataHonesty.sourcesUsed[0]].join("/")
    : null;
}
