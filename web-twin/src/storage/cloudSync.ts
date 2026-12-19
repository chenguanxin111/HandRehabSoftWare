/**
 * P04 / P06 档案自动双向静默云端同步引擎（本地优先 + 墓碑防删除复活 + 换机秒恢复）：
 *
 * 1. 上行（Push）：将 `syncStatus !== "synced"` 的本地训练记录及抽样 3D 帧（<= 140 帧、去 landmarks21，~30KB）
 *    幂等推送至 `POST /api/sessions/sync`，同步推送左右手基线；
 * 2. 墓碑队列（Deletes）：删除记录时优先记入按账号隔离的待删队列并静默调 `DELETE /api/sessions/{id}`，
 *    断网时暂存待下次连网先删再拉，彻底防止已删记录“复活”；
 * 3. 下行（Pull）：拉取云端该账号的历史记录、左右手基线与最新采纳处方，自动合并到本机（换 OPPO 手机登录秒恢复）；
 * 4. 按需回放（Hydrate）：点击无本地帧的云端记录时才按需拉取 `/replay` 并缓存进 IndexedDB，省 4G 流量。
 */

import {
  confirmCloudPrescription,
  deleteCloudSession,
  fetchCloudBaseline,
  fetchCloudReplayFrames,
  fetchCloudSessions,
  fetchLatestCloudPrescription,
  isOfflineOnlySession,
  pushCloudBaseline,
  syncLocalSessionsToCloud,
  type CloudSessionItem,
} from "../adapters/backendClient";
import {
  buildBaseline,
  loadBaseline,
  saveBaseline,
} from "../training/baselineStore";
import type {
  HandStateFrame,
  LocalSessionRecord,
  RehabPrescription,
  TaskMode,
  TrainingHand,
} from "../types/protocol";
import { captureLogin, scopedStorageKey } from "./authStore";
import {
  discardPrescription,
  loadAdoptedPrescription,
  loadReplayFrames,
  loadSessionRecords,
  markSessionsSynced,
  mergeCloudSessionRecords,
  saveAdoptedPrescription,
  saveReplayFrames,
  TASK_MODE_LABELS_ZH,
} from "./localArchive";

const PENDING_DELETES_KEY = "handrehab2027.pending_deletes.v1";
const PENDING_CONFIRMS_KEY = "handrehab2027.pending_confirms.v1";
const CLOUD_MAX_FRAMES = 140;

export interface PendingPrescriptionConfirm {
  clientEventId: string;
  handedness: TrainingHand;
  prescription: RehabPrescription;
  queuedAt: number;
}

export function loadPendingPrescriptionConfirms(): PendingPrescriptionConfirm[] {
  try {
    const raw = window.localStorage.getItem(scopedStorageKey(PENDING_CONFIRMS_KEY));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is PendingPrescriptionConfirm =>
            Boolean(item && typeof item.clientEventId === "string" && item.prescription)
        )
      : [];
  } catch {
    return [];
  }
}

function savePendingPrescriptionConfirms(items: readonly PendingPrescriptionConfirm[]): void {
  try {
    if (items.length === 0) {
      window.localStorage.removeItem(scopedStorageKey(PENDING_CONFIRMS_KEY));
    } else {
      window.localStorage.setItem(
        scopedStorageKey(PENDING_CONFIRMS_KEY),
        JSON.stringify(items.slice(-20))
      );
    }
  } catch {
    // ignore storage errors
  }
}

/** 离线采纳方案时入队待同步（带唯一 clientEventId 实现幂等补传）。 */
export function queuePendingPrescriptionConfirm(
  handedness: TrainingHand,
  prescription: RehabPrescription,
  clientEventId: string
): void {
  const existing = loadPendingPrescriptionConfirms().filter(
    (item) => item.prescription.prescriptionId !== prescription.prescriptionId
  );
  existing.push({
    clientEventId,
    handedness,
    prescription,
    queuedAt: Date.now(),
  });
  savePendingPrescriptionConfirms(existing);
}

/** 补传离线待同步的方案确认事件；revoked 时标记本地并移出队列。 */
export async function flushPendingPrescriptionConfirms(): Promise<{
  confirmed: number;
  revokedIds: string[];
}> {
  const pending = loadPendingPrescriptionConfirms();
  if (pending.length === 0 || isOfflineOnlySession()) {
    return { confirmed: 0, revokedIds: [] };
  }
  const current = captureLogin();
  let confirmed = 0;
  const revokedIds: string[] = [];
  for (const item of pending) {
    const res = await confirmCloudPrescription(
      item.handedness,
      item.prescription,
      item.clientEventId
    );
    if (!current()) break;
    const queue = loadPendingPrescriptionConfirms();
    if (!queue.some(q => q.clientEventId === item.clientEventId)) continue;
    if (res.ok) {
      savePendingPrescriptionConfirms(queue.filter(q => q.clientEventId !== item.clientEventId));
      if (loadAdoptedPrescription(item.handedness)?.prescriptionId !== item.prescription.prescriptionId) continue;
      confirmed += 1;
      saveAdoptedPrescription(
        {
          ...item.prescription,
          userConfirmed: true,
          adoptedAt: res.adoptedAt,
          version: res.version,
          status: "adopted",
        },
        item.handedness
      );
    } else if (res.reason === "revoked") {
      revokedIds.push(item.prescription.prescriptionId);
      savePendingPrescriptionConfirms(queue.filter(q => q.clientEventId !== item.clientEventId));
      discardPrescription(item.handedness, item.prescription.prescriptionId);
    }
  }
  return { confirmed, revokedIds };
}

// A rejected confirmation never replaces the previous plan. Only transport
// failure is eligible for an offline adoption.
export async function adoptPlan(hand: TrainingHand, plan: RehabPrescription) {
  const current = captureLogin();
  if (plan.handedness !== hand || plan.status === "revoked" || plan.status === "superseded") return "revoked";
  const id = `confirm_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const res = await confirmCloudPrescription(hand, plan, id);
  if (!current()) return "changed";
  if (!res.ok && res.reason === "revoked") {
    discardPrescription(hand, plan.prescriptionId);
    return "revoked";
  }
  if (!res.ok && res.reason !== "network") return "error";
  savePendingPrescriptionConfirms(loadPendingPrescriptionConfirms().filter(q => q.handedness !== hand));
  const saved = saveAdoptedPrescription({
    ...plan, handedness: hand, adoptedAt: res.ok ? res.adoptedAt : Date.now(),
    version: res.ok ? res.version : undefined,
  }, hand);
  if (!res.ok) queuePendingPrescriptionConfirm(hand, saved, id);
  return res.ok ? "synced" : "pending";
}

let syncInFlight: { current: () => boolean; run: Promise<FullSyncResult> } | null = null;

export interface FullSyncResult {
  reachable: boolean;
  uploadedCount: number;
  pulledCount: number;
  pendingCount: number;
  records: LocalSessionRecord[];
}

export function loadPendingDeletes(): string[] {
  try {
    const raw = window.localStorage.getItem(scopedStorageKey(PENDING_DELETES_KEY));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.length > 0)
      : [];
  } catch {
    return [];
  }
}

function savePendingDeletes(ids: readonly string[]): void {
  try {
    const unique = Array.from(new Set(ids));
    if (unique.length === 0) {
      window.localStorage.removeItem(scopedStorageKey(PENDING_DELETES_KEY));
    } else {
      window.localStorage.setItem(
        scopedStorageKey(PENDING_DELETES_KEY),
        JSON.stringify(unique.slice(0, 200))
      );
    }
  } catch {
    // ignore storage errors
  }
}

/** 均匀抽样并裁剪 landmarks21，将单次 3D 回放帧上传体积压缩至 ~30KB，兼顾 4G 速度与 3D 流畅回放。 */
export function compactFramesForCloud(
  frames: readonly HandStateFrame[],
  maxFrames = CLOUD_MAX_FRAMES
): HandStateFrame[] {
  if (frames.length === 0) return [];
  const sampled: HandStateFrame[] = [];
  if (frames.length <= maxFrames) {
    for (const f of frames) {
      sampled.push({ ...f, landmarks21: null });
    }
    return sampled;
  }
  const step = (frames.length - 1) / (maxFrames - 1);
  for (let i = 0; i < maxFrames; i += 1) {
    const f = frames[Math.round(i * step)];
    sampled.push({ ...f, landmarks21: null });
  }
  return sampled;
}

function cloudItemToLocalRecord(item: CloudSessionItem): LocalSessionRecord | null {
  if (!item.assessment || item.assessment.dataHonesty.sourcesUsed.includes("mock_glove")) return null;
  const mode = item.mode as TaskMode;
  return {
    sessionId: item.sessionId,
    createdAt: item.createdAt,
    mode,
    modeLabel: TASK_MODE_LABELS_ZH[mode] ?? "手部训练",
    handedness: item.handedness === "left" ? "left" : "right",
    completedReps: item.completedReps ?? 0,
    targetReps: item.targetReps ?? 0,
    frameCount: item.frameCount ?? 0,
    hasReplay: (item.frameCount ?? 0) > 0,
    assessment: {
      ...item.assessment,
      syncStatus: "synced",
    },
  };
}

/** 清理待删墓碑队列，返回仍未成功删除的 sessionId 集合。 */
async function flushPendingDeletes(): Promise<Set<string>> {
  const pending = loadPendingDeletes();
  if (pending.length === 0) return new Set();
  const current = captureLogin();
  if (isOfflineOnlySession()) return new Set(pending);
  for (const sid of pending) {
    const ok = await deleteCloudSession(sid);
    if (!current()) return new Set();
    if (ok) savePendingDeletes(loadPendingDeletes().filter(id => id !== sid));
  }
  return new Set(loadPendingDeletes());
}

/** 记录删除墓碑并立即尝试静默删除云端记录（断网时留待下次重连补删）。 */
export async function queueCloudDeleteAndFlush(
  sessionIds: readonly string[]
): Promise<void> {
  if (sessionIds.length === 0) return;
  savePendingDeletes([...loadPendingDeletes(), ...sessionIds]);
  await flushPendingDeletes();
}

/** P04 保存后静默后台上云：上传单条记录 + 抽样关键帧 + 同步该手最新基线，永不抛错阻塞页面。 */
export async function syncSingleRecordInBackground(
  record: LocalSessionRecord,
  frames: readonly HandStateFrame[]
): Promise<boolean> {
  const current = captureLogin();
  if (isOfflineOnlySession()) return false;
  try {
    const compact = compactFramesForCloud(frames);
    const frameMap = new Map<string, readonly HandStateFrame[]>();
    if (compact.length > 0) frameMap.set(record.sessionId, compact);

    const res = await syncLocalSessionsToCloud([record], frameMap);
    if (!current() || !res) return false;
    markSessionsSynced(res.syncedIds);

    const localBase = loadBaseline(record.handedness);
    if (localBase) {
      void pushCloudBaseline(
        record.handedness,
        localBase.fingerRom,
        localBase.capturedAt
      );
    }
    return true;
  } catch {
    return false;
  }
}

/** 执行一次完整双向静默同步（带单飞并发锁）：清墓碑 -> 推本地未同步 -> 拉云端新增记录/基线/处方。 */
export function syncAllForCurrentUser(): Promise<FullSyncResult> {
  if (syncInFlight?.current()) return syncInFlight.run;
  const current = captureLogin();
  const run = performFullSync(current).finally(() => {
    if (syncInFlight?.run === run) syncInFlight = null;
  });
  syncInFlight = { current, run };
  return run;
}

async function performFullSync(current: () => boolean): Promise<FullSyncResult> {
  const stale: FullSyncResult = {reachable:false, uploadedCount:0, pulledCount:0, pendingCount:0, records:[]};
  if (isOfflineOnlySession()) {
    const localOnly = loadSessionRecords();
    return {
      reachable: false,
      uploadedCount: 0,
      pulledCount: 0,
      pendingCount: localOnly.filter((r) => r.assessment.syncStatus !== "synced").length,
      records: localOnly,
    };
  }
  let uploadedCount = 0;
  let pulledCount = 0;
  let reachable = false;

  // 1. 先执行待删墓碑与待同步方案确认，防已删记录“复活”或离线采纳丢失
  const stillPendingDeletes = await flushPendingDeletes();
  if (!current()) return stale;
  await flushPendingPrescriptionConfirms();
  if (!current()) return stale;

  // 2. 推送本地未同步记录（含抽样回放帧）
  const localRecords = loadSessionRecords();
  const unsynced = localRecords.filter(
    (r) =>
      r.assessment.syncStatus !== "synced" &&
      !stillPendingDeletes.has(r.sessionId)
  );
  if (unsynced.length > 0) {
    const frameMap = new Map<string, readonly HandStateFrame[]>();
    for (const rec of unsynced.slice(0, 10)) {
      if (rec.hasReplay) {
        const frames = await loadReplayFrames(rec.sessionId);
        if (!current()) return stale;
        if (frames.length > 0) {
          frameMap.set(rec.sessionId, compactFramesForCloud(frames));
        }
      }
    }
    const pushRes = await syncLocalSessionsToCloud(unsynced, frameMap);
    if (!current()) return stale;
    if (pushRes) {
      reachable = true;
      uploadedCount = pushRes.syncedIds.length;
      markSessionsSynced(pushRes.syncedIds);
    }
  }

  // 3. 拉取云端会话列表并合并（过滤尚未删掉的墓碑）
  const cloudList = await fetchCloudSessions(60);
  if (!current()) return stale;
  if (cloudList !== null) {
    reachable = true;
    const beforeIds = new Set(loadSessionRecords().map((r) => r.sessionId));
    const converted = cloudList
      .filter((item) => !stillPendingDeletes.has(item.sessionId))
      .map(cloudItemToLocalRecord)
      .filter((r): r is LocalSessionRecord => r !== null);
    pulledCount = converted.filter((r) => !beforeIds.has(r.sessionId)).length;
    mergeCloudSessionRecords(converted);
  }

  // 4. 双向同步左右手基线与已采纳处方（支撑换 OPPO 手机登录秒恢复）
  if (reachable) {
    const hands: readonly TrainingHand[] = ["left", "right"];
    for (const hand of hands) {
      const localBase = loadBaseline(hand);
      const cloudBase = await fetchCloudBaseline(hand);
      if (!current()) return stale;
      if (cloudBase && cloudBase.source !== "mock_glove" && (!localBase || cloudBase.createdAt > localBase.capturedAt)) {
        saveBaseline(
          buildBaseline(cloudBase.fingerRom, cloudBase.createdAt),
          hand
        );
      } else if (localBase && (!cloudBase || localBase.capturedAt > cloudBase.createdAt)) {
        void pushCloudBaseline(hand, localBase.fingerRom, localBase.capturedAt);
      }

      const before = loadAdoptedPrescription(hand);
      const cloudRx = await fetchLatestCloudPrescription(hand);
      if (!current()) return stale;
      const localRx = loadAdoptedPrescription(hand);
      if (cloudRx === undefined || loadPendingPrescriptionConfirms().some(q => q.handedness === hand) ||
          before?.prescriptionId !== localRx?.prescriptionId || before?.adoptedAt !== localRx?.adoptedAt) continue;
      if (cloudRx === null) {
        if (localRx) discardPrescription(hand, localRx.prescriptionId);
      } else if (!localRx || (cloudRx.version ?? 0) >= (localRx.version ?? 0)) {
        saveAdoptedPrescription(cloudRx, hand);
      }
    }
  }

  const finalRecords = loadSessionRecords();
  const pendingCount = finalRecords.filter(
    (r) => r.assessment.syncStatus !== "synced"
  ).length;
  return {
    reachable,
    uploadedCount,
    pulledCount,
    pendingCount,
    records: finalRecords,
  };
}

/** 优先读取本地 IndexedDB 回放帧；换机后本地缺失时自动按需从云端拉取并缓存。 */
export async function hydrateReplayFrames(
  sessionId: string
): Promise<HandStateFrame[]> {
  const current = captureLogin();
  const local = await loadReplayFrames(sessionId);
  if (!current()) return [];
  if (local.length > 0) return local;

  const remote = await fetchCloudReplayFrames(sessionId);
  if (current() && remote && remote.length > 0) {
    await saveReplayFrames(sessionId, remote);
    return current() ? remote : [];
  }
  return [];
}
