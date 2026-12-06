/**
 * 端云协同 HTTP 客户端（支持 USB adb reverse `http://127.0.0.1:8000` 与局域网 WiFi 地址）：
 * - 所有云端调用均带超时与异常兜底，断网/未启动后端时返回 null，绝不阻塞端侧主流程；
 * - 严格按左右手 `handedness` 传递档案与处方。
 */

import type {
  FiveDimAssessment,
  KnowledgeCitation,
  LocalSessionRecord,
  RehabPrescription,
  TrainingHand,
} from "../types/protocol";

const SERVER_URL_KEY = "handrehab2027.server_url.v1";
const USER_ID_KEY = "handrehab2027.user_id.v1";
export const DEFAULT_SERVER_URL = "http://127.0.0.1:8000";

export interface BackendHealthStatus {
  reachable: boolean;
  serverUrl: string;
  llmMode: string;
  llmProvider: string;
  llmModel: string;
  llmConfigured: boolean;
}

export interface CloudChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface CloudGuideCard {
  title: string;
  subtitle: string;
  bullets: string[];
  docId: string;
}

export interface CloudChatResponse {
  threadId?: string | null;
  reply: string;
  generatedBy: "llm_rag" | "offline_rules";
  model: string | null;
  citations: KnowledgeCitation[];
  prescriptionCard: RehabPrescription | null;
  guideCard: CloudGuideCard | null;
  safetyTriggered: boolean;
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_SERVER_URL;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function loadServerUrl(): string {
  try {
    const saved = localStorage.getItem(SERVER_URL_KEY);
    return saved ? normalizeServerUrl(saved) : DEFAULT_SERVER_URL;
  } catch {
    return DEFAULT_SERVER_URL;
  }
}

export function saveServerUrl(url: string): string {
  const normalized = normalizeServerUrl(url);
  try {
    localStorage.setItem(SERVER_URL_KEY, normalized);
  } catch {
    // ignore storage failures
  }
  return normalized;
}

export function loadUserId(): string {
  try {
    return localStorage.getItem(USER_ID_KEY) || "default_user";
  } catch {
    return "default_user";
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<T | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/** 规范化后端返回的 RehabPrescription，补齐前端必需的 planSummary 默认值。 */
function normalizePrescription(raw: RehabPrescription): RehabPrescription {
  const diff = (
    raw.difficulty === 1 || raw.difficulty === 2 || raw.difficulty === 3
      ? raw.difficulty
      : Math.max(1, Math.min(3, Math.round(raw.difficulty)))
  ) as 1 | 2 | 3;

  const planSummary = raw.planSummary ?? {
    title: "个性化手部康复方案",
    cycles: diff === 1 ? 1 : diff === 2 ? 2 : 3,
    gamesIncluded: ["五指舒缓开合", "果园丰收抓握"],
    durationMin: Math.max(5, Math.round(raw.durationSec / 60)),
    intensityLabel: diff === 1 ? "轻柔" : diff === 2 ? "常规" : "进阶",
  };

  return {
    ...raw,
    difficulty: diff,
    planSummary,
  };
}

/** 快速探测云端智能体可用性（3 秒超时）。 */
export async function checkBackendHealth(
  overrideUrl?: string
): Promise<BackendHealthStatus> {
  const serverUrl = normalizeServerUrl(overrideUrl ?? loadServerUrl());
  const data = await fetchJsonWithTimeout<{
    status: string;
    llmMode?: string;
    llmProvider?: string;
    llmModel?: string;
    llmConfigured?: boolean;
  }>(`${serverUrl}/health`, { method: "GET" }, 3000);

  if (!data || data.status !== "ok") {
    return {
      reachable: false,
      serverUrl,
      llmMode: "offline_rules",
      llmProvider: "offline",
      llmModel: "offline_rules",
      llmConfigured: false,
    };
  }

  return {
    reachable: true,
    serverUrl,
    llmMode: data.llmMode ?? "openai_compat",
    llmProvider: data.llmProvider ?? "longcat",
    llmModel: data.llmModel ?? "LongCat-2.5",
    llmConfigured: Boolean(data.llmConfigured),
  };
}

/** 调用云端 RAG 对话智能体（42 秒超时，携带三层上下文记忆与会话 ID）。 */
export async function requestCloudChat(params: {
  handedness: TrainingHand;
  threadId?: string | null;
  message: string;
  history?: CloudChatTurn[];
  rollingSummary?: string | null;
  activePlanSummary?: string | null;
  recentScores?: number[];
  latestAssessment?: FiveDimAssessment | null;
  fatigue?: number;
}): Promise<CloudChatResponse | null> {
  const serverUrl = loadServerUrl();
  const payload = {
    userId: loadUserId(),
    handedness: params.handedness,
    threadId: params.threadId ?? null,
    message: params.message,
    history: (params.history ?? []).slice(-10),
    rollingSummary: params.rollingSummary || null,
    activePlanSummary: params.activePlanSummary || null,
    recentScores: params.recentScores?.slice(0, 6) ?? null,
    latestAssessment: params.latestAssessment ?? null,
    fatigue: params.fatigue ?? 0,
  };

  const data = await fetchJsonWithTimeout<CloudChatResponse>(
    `${serverUrl}/api/agent/chat`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    42000
  );

  if (!data || typeof data.reply !== "string") return null;
  return {
    ...data,
    prescriptionCard: data.prescriptionCard
      ? normalizePrescription(data.prescriptionCard)
      : null,
  };
}

/** 同步删除云端会话记录（静默忽略离线失败）。 */
export async function deleteCloudThread(threadId: string): Promise<boolean> {
  const serverUrl = loadServerUrl();
  const res = await fetchJsonWithTimeout<{ deleted?: boolean }>(
    `${serverUrl}/api/agent/threads/${encodeURIComponent(threadId)}`,
    { method: "DELETE" },
    4000
  );
  return Boolean(res?.deleted);
}

/** 调用云端 RAG 处方引擎生成结构化方案。 */
export async function requestCloudPrescription(params: {
  handedness: TrainingHand;
  latestAssessment?: FiveDimAssessment | null;
  fingerRom?: number[] | null;
  fatigue?: number;
  difficultyOverride?: 1 | 2 | 3 | null;
  userNote?: string;
}): Promise<RehabPrescription | null> {
  const serverUrl = loadServerUrl();
  const payload = {
    userId: loadUserId(),
    handedness: params.handedness,
    latestAssessment: params.latestAssessment ?? null,
    fingerRom: params.fingerRom ?? null,
    fatigue: params.fatigue ?? 0,
    difficultyOverride: params.difficultyOverride ?? null,
    userNote: params.userNote ?? "",
  };

  const raw = await fetchJsonWithTimeout<RehabPrescription>(
    `${serverUrl}/api/agent/prescribe`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    42000
  );

  return raw ? normalizePrescription(raw) : null;
}

/** 将用户确认采纳的方案回传云端落库（失败不影响端侧采纳）。 */
export async function confirmCloudPrescription(
  handedness: TrainingHand,
  prescription: RehabPrescription
): Promise<boolean> {
  const serverUrl = loadServerUrl();
  const data = await fetchJsonWithTimeout<{ confirmed?: boolean }>(
    `${serverUrl}/api/agent/confirm`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: loadUserId(),
        handedness,
        prescription,
      }),
    },
    5000
  );
  return Boolean(data?.confirmed);
}

/** 批量同步本地未上传的训练档案摘要到云端（幂等，返回成功条数）。 */
export async function syncLocalSessionsToCloud(
  records: readonly LocalSessionRecord[]
): Promise<{ syncedIds: string[] } | null> {
  if (records.length === 0) return { syncedIds: [] };
  const serverUrl = loadServerUrl();
  const userId = loadUserId();

  const payload = {
    userId,
    sessions: records.slice(0, 30).map((r) => ({
      sessionId: r.sessionId,
      userId,
      mode: r.mode,
      handedness: r.handedness,
      createdAt: r.createdAt,
      completedReps: r.completedReps,
      targetReps: r.targetReps,
      assessment: r.assessment,
      frames: [],
    })),
  };

  const data = await fetchJsonWithTimeout<{
    syncedCount: number;
    results: { sessionId: string; status: string }[];
  }>(
    `${serverUrl}/api/sessions/sync`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    10000
  );

  if (!data) return null;
  return { syncedIds: data.results.map((item) => item.sessionId) };
}
