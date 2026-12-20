import { isTennis, type ArchiveEntry, type TennisResult } from "../storage/tennisRounds";
/**
 * 端云协同 HTTP 客户端（默认直连云服务器，保留 USB adb reverse `http://127.0.0.1:8000` 与局域网手动覆盖）：
 * - 所有云端调用均带超时与异常兜底，断网/未启动后端时返回 null，绝不阻塞端侧主流程；
 * - 严格按左右手 `handedness` 传递档案与处方；
 * - 语音链路（`/api/agent/asr`、`/api/agent/tts`）失败时返回带错误码的结果，供端侧切换离线方案。
 */

import {
  getActiveUserId,
  loadAuthSession,
  type AuthUserProfile,
} from "../storage/authStore";
import type {
  FiveDimAssessment,
  HandStateFrame,
  KnowledgeCitation,
  RehabPrescription,
  TrainingHand,
} from "../types/protocol";

const SERVER_URL_KEY = "handrehab2027.server_url.v1";
/** 显式自定义覆盖标识：仅当用户主动保存了非默认地址时写入，旧缓存迁移以它为准。 */
const SERVER_URL_CUSTOM_KEY = "handrehab2027.server_url.custom.v1";
const USER_ID_KEY = "handrehab2027.user_id.v1";
export const DEFAULT_SERVER_URL = "https://134.175.40.66:8443/handrehab";
/** USB 本地调试地址（`adb reverse tcp:8000 tcp:8000`），作为备用快捷选项保留。 */
export const USB_DEBUG_SERVER_URL = "http://127.0.0.1:8000";
/** 旧版本默认地址：覆盖安装后若无显式自定义标识，自动升级为默认云服务器。 */
const LEGACY_SERVER_URLS: ReadonlySet<string> = new Set([
  USB_DEBUG_SERVER_URL,
  "http://134.175.40.66/handrehab",
  "http://134.175.40.66:8090",
]);

export interface BackendHealthStatus {
  reachable: boolean;
  serverUrl: string;
  llmMode: string;
  llmProvider: string;
  llmModel: string;
  llmConfigured: boolean;
  /** 云端语音（百炼 ASR/TTS）是否已配置；旧版后端不返回时为 undefined。 */
  voiceConfigured?: boolean;
  voiceRealtimeConfigured?: boolean;
  voiceCompanionMode?: "auto" | "realtime" | "cascade";
  voiceAsrModel?: string;
  voiceTtsModel?: string;
  voiceTtsVoice?: string;
}

/** 云端 ASR 结果：成功返回文本，失败返回稳定错误码供端侧降级。 */
export type CloudAsrResult =
  | { ok: true; text: string; model: string | null }
  | { ok: false; code: string; message: string };

/** 云端 TTS 结果：成功返回音频 Blob，失败返回错误码（调用方切换系统 TTS）。 */
export type CloudTtsResult = { ok: true; blob: Blob } | { ok: false; code: string };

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
  card?: import("../types/experience").CoachCard;
  threadId?: string | null;
  reply: string;
  generatedBy: "llm_rag" | "offline_rules";
  model: string | null;
  citations: KnowledgeCitation[];
  prescriptionCard: RehabPrescription | null;
  guideCard: CloudGuideCard | null;
  uiBlocks?: import("../components/intelligentUi/types").UiBlock[];
  safetyTriggered: boolean;
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_SERVER_URL;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function hasExplicitCustomOverride(): boolean {
  try {
    return localStorage.getItem(SERVER_URL_CUSTOM_KEY) === "1";
  } catch {
    return false;
  }
}

export function loadServerUrl(): string {
  try {
    const saved = localStorage.getItem(SERVER_URL_KEY);
    if (!saved) return DEFAULT_SERVER_URL;
    const normalized = normalizeServerUrl(saved);
    if (LEGACY_SERVER_URLS.has(normalized) && !hasExplicitCustomOverride()) {
      // 兼容旧缓存迁移：老安装覆盖后无显式自定义标识，自动升级为默认云服务器
      localStorage.setItem(SERVER_URL_KEY, DEFAULT_SERVER_URL);
      return DEFAULT_SERVER_URL;
    }
    return normalized;
  } catch {
    return DEFAULT_SERVER_URL;
  }
}

export function saveServerUrl(url: string): string {
  const normalized = normalizeServerUrl(url);
  try {
    localStorage.setItem(SERVER_URL_KEY, normalized);
    if (normalized === DEFAULT_SERVER_URL) {
      localStorage.removeItem(SERVER_URL_CUSTOM_KEY);
    } else {
      localStorage.setItem(SERVER_URL_CUSTOM_KEY, "1");
    }
  } catch {
    // ignore storage failures
  }
  return normalized;
}

export function loadUserId(): string {
  const active = getActiveUserId();
  if (active && active !== "default_user") return active;
  try {
    return localStorage.getItem(USER_ID_KEY) || "default_user";
  } catch {
    return "default_user";
  }
}

export type CloudLoginResult =
  | { ok: true; token: string; user: AuthUserProfile }
  | { ok: false; reason: "invalid_credentials" | "network_error"; message: string };

/** 调用云端 POST /api/auth/login 校验账号密码并获取会话令牌。 */
export async function loginWithBackend(
  username: string,
  password: string
): Promise<CloudLoginResult> {
  const resp = await fetchRawWithTimeout(
    `${loadServerUrl()}/api/auth/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: username.trim(), password }),
    },
    6000
  );
  if (!resp) {
    return { ok: false, reason: "network_error", message: "暂未连接云端服务器" };
  }
  if (resp.status === 401 || resp.status === 400 || resp.status === 422) {
    return {
      ok: false,
      reason: "invalid_credentials",
      message: "账号或密码错误，请核对后重试",
    };
  }
  if (!resp.ok) {
    return { ok: false, reason: "network_error", message: "云端登录服务暂不可用" };
  }
  try {
    const data = (await resp.json()) as { token: string; user: AuthUserProfile };
    if (!data?.token || !data?.user?.userId) {
      return { ok: false, reason: "network_error", message: "登录响应异常" };
    }
    return { ok: true, token: data.token, user: data.user };
  } catch {
    return { ok: false, reason: "network_error", message: "登录响应异常" };
  }
}

/** 退出登录时静默吊销云端会话令牌。 */
export async function logoutFromBackend(token: string): Promise<void> {
  if (!token || token.startsWith("offline_")) return;
  await fetchRawWithTimeout(
    `${loadServerUrl()}/api/auth/logout`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    },
    3000
  );
}

/** 返回云端会话 Bearer 请求头；离线账号或未登录返回空对象。 */
export function getCloudAuthHeaders(): Record<string, string> {
  const session = loadAuthSession();
  if (session?.loginMode === "cloud" && session.token) {
    return { Authorization: `Bearer ${session.token}` };
  }
  return {};
}

/** 当前是否为仅本机离线登录账号（离线账号不向云端同步）。 */
export function isOfflineOnlySession(): boolean {
  const session = loadAuthSession();
  return Boolean(session && session.loginMode === "offline");
}

/** 带超时的原始请求；自动为 `/api/` 请求附带云端 Bearer Token。 */
async function fetchRawWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response | null> {
  if (isOfflineOnlySession() && /\/api\/(agent\/(chat|prescribe|threads|confirm|preferences|prescription)|sessions|baseline)/.test(url)) return null;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const authHeaders = url.includes("/api/") ? getCloudAuthHeaders() : {};
    const mergedHeaders: Record<string, string> = {
      ...authHeaders,
      ...(init.headers as Record<string, string> | undefined),
    };
    return await fetch(url, {
      ...init,
      headers: mergedHeaders,
      signal: controller.signal,
    });
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<T | null> {
  const resp = await fetchRawWithTimeout(url, init, timeoutMs);
  if (!resp || !resp.ok) return null;
  return (await resp.json()) as T;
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
    voiceConfigured?: boolean;
    voiceRealtimeConfigured?: boolean;
    voiceCompanionMode?: "auto" | "realtime" | "cascade";
    voiceAsrModel?: string;
    voiceTtsModel?: string;
    voiceTtsVoice?: string;
  }>(`${serverUrl}/health`, { method: "GET" }, 6000);

  if (!data || data.status !== "ok") {
    return {
      reachable: false,
      serverUrl,
      llmMode: "offline_rules",
      llmProvider: "offline",
      llmModel: "offline_rules",
      llmConfigured: false,
      voiceConfigured: false,
    };
  }

  return {
    reachable: true,
    serverUrl,
    llmMode: data.llmMode ?? "openai_compat",
    llmProvider: data.llmProvider ?? "longcat",
    llmModel: data.llmModel ?? "LongCat-2.5",
    llmConfigured: Boolean(data.llmConfigured),
    voiceConfigured: data.voiceConfigured,
    voiceRealtimeConfigured: data.voiceRealtimeConfigured,
    voiceCompanionMode: data.voiceCompanionMode,
    voiceAsrModel: data.voiceAsrModel,
    voiceTtsModel: data.voiceTtsModel,
    voiceTtsVoice: data.voiceTtsVoice,
  };
}

/**
 * 调用云端 ASR（后端转百炼）把 16kHz WAV 的 base64 转成带标点中文。
 * 失败返回带 `code` 的结果，由端侧切换离线方案。
 */
export async function requestCloudAsr(wavBase64: string): Promise<CloudAsrResult> {
  const resp = await fetchRawWithTimeout(
    `${loadServerUrl()}/api/agent/asr`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audioBase64: wavBase64 }),
    },
    15000
  );
  if (!resp) {
    return { ok: false, code: "network_error", message: "无法连接语音识别服务" };
  }
  const body = (await resp.json().catch(() => null)) as {
    text?: string;
    model?: string | null;
    code?: string;
    message?: string;
  } | null;
  if (resp.ok && typeof body?.text === "string") {
    return { ok: true, text: body.text, model: body.model ?? null };
  }
  return {
    ok: false,
    code: body?.code ?? `http_${resp.status}`,
    message: body?.message ?? "云端语音识别暂时不可用",
  };
}

/**
 * 拉取云端 TTS 音频；失败、超时、离线或未配置 Key 均返回错误码，
 * 由 voiceBridge 秒级切换系统 TTS。
 */
export async function requestCloudTtsAudio(
  text: string,
  timeoutMs: number
): Promise<CloudTtsResult> {
  const resp = await fetchRawWithTimeout(
    `${loadServerUrl()}/api/agent/tts`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    },
    timeoutMs
  );
  if (!resp) return { ok: false, code: "network_error" };
  if (!resp.ok) {
    const body = (await resp.json().catch(() => null)) as { code?: string } | null;
    return { ok: false, code: body?.code ?? `http_${resp.status}` };
  }
  return { ok: true, blob: await resp.blob() };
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
  availableMinutes?: number | null;
    memoryRevision?: number;
    calibratedFingers?: number[];
  /** 语音播报模式：约束云端回复为 50~90 字口语化短答。 */
  voiceMode?: boolean;
}): Promise<CloudChatResponse | null> {
  if (isOfflineOnlySession()) return null;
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
    latestAssessment: assessmentForCloud(params.latestAssessment),
    fatigue: params.fatigue ?? 0,
    availableMinutes: params.availableMinutes ?? null,
    memoryRevision: params.memoryRevision, calibratedFingers: params.calibratedFingers,
    voiceMode: params.voiceMode ?? false,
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

/**
 * 流式调用云端 RAG 对话（SSE `/api/agent/chat/stream`）：
 * 边生成边通过 `onDelta` 回调增量文本，供界面实时打字机展示与语音按句切片 TTS；
 * 结束时返回完整的 `CloudChatResponse`（含处方卡、指南卡、引用与会话 ID）。
 */
export async function requestCloudChatStream(
  params: {
    handedness: TrainingHand;
    threadId?: string | null;
    message: string;
    history?: CloudChatTurn[];
    rollingSummary?: string | null;
    activePlanSummary?: string | null;
    recentScores?: number[];
    latestAssessment?: FiveDimAssessment | null;
    fatigue?: number;
    availableMinutes?: number | null;
    memoryRevision?: number;
    calibratedFingers?: number[];
    voiceMode?: boolean;
  },
  callbacks: {
    onDelta: (delta: string) => void;
  }
): Promise<CloudChatResponse | null> {
  if (isOfflineOnlySession()) return null;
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
    latestAssessment: assessmentForCloud(params.latestAssessment),
    fatigue: params.fatigue ?? 0,
    availableMinutes: params.availableMinutes ?? null,
    memoryRevision: params.memoryRevision, calibratedFingers: params.calibratedFingers,
    voiceMode: params.voiceMode ?? false,
  };

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 45000);
  try {
    const resp = await fetch(`${serverUrl}/api/agent/chat/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getCloudAuthHeaders(),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!resp.ok || !resp.body) return null;

    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let finalResponse: CloudChatResponse | null = null;
    let accumulated = "";

    const handleBlock = (block: string) => {
      let eventName = "";
      const dataLines: string[] = [];
      for (const rawLine of block.split(/\r?\n/)) {
        if (rawLine.startsWith("event:")) {
          eventName = rawLine.slice(6).trim();
        } else if (rawLine.startsWith("data:")) {
          dataLines.push(rawLine.slice(5).trim());
        }
      }
      if (!dataLines.length) return;
      const jsonText = dataLines.join("\n");
      try {
        const parsed = JSON.parse(jsonText) as Record<string, unknown>;
        if (eventName === "delta" && typeof parsed.delta === "string" && parsed.delta) {
          accumulated += parsed.delta;
          callbacks.onDelta(parsed.delta);
        } else if (eventName === "done") {
          const doneObj = parsed as unknown as CloudChatResponse;
          finalResponse = {
            ...doneObj,
            reply: doneObj.reply || accumulated,
            prescriptionCard: doneObj.prescriptionCard
              ? normalizePrescription(doneObj.prescriptionCard)
              : null,
          };
        }
      } catch {
        // ignore malformed partial frame
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        if (block.trim()) handleBlock(block);
      }
    }
    if (buffer.trim()) handleBlock(buffer);
    return finalResponse;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/** 同步删除云端会话记录（静默忽略离线失败）。 */
export async function deleteCloudThread(threadId: string): Promise<boolean> {
  if (isOfflineOnlySession()) return false;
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
  availableMinutes?: number | null;
  difficultyOverride?: 1 | 2 | 3 | null;
  userNote?: string;
}): Promise<RehabPrescription | null> {
  const serverUrl = loadServerUrl();
  const payload = {
    userId: loadUserId(),
    handedness: params.handedness,
    latestAssessment: assessmentForCloud(params.latestAssessment),
    fingerRom: params.fingerRom ?? null,
    fatigue: params.fatigue ?? 0,
    availableMinutes: params.availableMinutes ?? null,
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

export type ConfirmPrescriptionResult =
  | { ok: true; adoptedAt: number; version: number; idempotentReplay: boolean }
  | { ok: false; reason: "network" | "revoked" | "unauthorized" | "error" };

/** 将用户确认采纳的方案回传云端落库（带幂等 clientEventId 与结构化失败原因）。 */
export async function confirmCloudPrescription(
  handedness: TrainingHand,
  prescription: RehabPrescription,
  clientEventId?: string
): Promise<ConfirmPrescriptionResult> {
  if (isOfflineOnlySession()) {
    return { ok: false, reason: "network" };
  }
  const serverUrl = loadServerUrl();
  const resp = await fetchRawWithTimeout(
    `${serverUrl}/api/agent/confirm`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: loadUserId(),
        handedness,
        prescription,
        clientEventId: clientEventId ?? null,
      }),
    },
    5000
  );
  if (!resp) return { ok: false, reason: "network" };
  if (resp.status === 409) return { ok: false, reason: "revoked" };
  if (resp.status === 401 || resp.status === 403) {
    return { ok: false, reason: "unauthorized" };
  }
  if (!resp.ok) return { ok: false, reason: "error" };
  const data = (await resp.json()) as {
    confirmed?: boolean;
    adoptedAt?: number;
    version?: number;
    idempotentReplay?: boolean;
  };
  if (!data?.confirmed) return { ok: false, reason: "error" };
  return {
    ok: true,
    adoptedAt: data.adoptedAt ?? Date.now(),
    version: data.version ?? 1,
    idempotentReplay: Boolean(data.idempotentReplay),
  };
}

function assessmentForCloud(a?: FiveDimAssessment | null) {
  if (!a) return null;
  return loadUserId().startsWith("hrp_") ? compactAssessment(a) : a;
}

/** 编号账号保留评估数值和方案执行参数，回放、自由文本及说明留在本机。 */
function compactAssessment(a: FiveDimAssessment): FiveDimAssessment {
  const { sessionId, mode, durationSec, overall, dimensions, fingerRom,
    fingerStatus, weakestFinger, execution, singleFinger, syncStatus } = a;
  return {
    sessionId, mode, durationSec, overall, dimensions, fingerRom, fingerStatus,
    weakestFinger, execution, syncStatus,
    singleFinger: singleFinger ? { ...singleFinger, uncountedReasons: [] } : null,
    evidence: [],
    userFeedback: { fatigue: a.userFeedback.fatigue, mood: "unknown", note: "" },
    dataHonesty: {
      sourcesUsed: a.dataHonesty.sourcesUsed.filter(s =>
        ["vision_rear", "vision_front", "ble_glove", "fusion", "mock_glove"].includes(s)),
      missingChannels: a.dataHonesty.missingChannels.filter(s => ["tension5", "imu"].includes(s)),
      note: "",
    },
  };
}

/** 批量同步本地未上传的训练档案（可选携带抽样 3D 关键帧）到云端（幂等）。 */
export async function syncLocalSessionsToCloud(
  records: readonly ArchiveEntry[],
  framesBySessionId?: ReadonlyMap<string, readonly HandStateFrame[]>,
): Promise<{ syncedIds: string[]; deletedIds: string[] } | null> {
  if (records.length === 0) return { syncedIds: [], deletedIds: [] };
  const serverUrl = loadServerUrl();
  const userId = loadUserId();

  // Keep the opaque account ID so the server rejects a missing/mismatched login.
  const minimal = userId.startsWith("hrp_");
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
      ...(isTennis(r)
        ? { game: r.game, frames: [] }
        : {
            assessment: minimal ? compactAssessment(r.assessment) : r.assessment,
            frames: minimal ? [] : framesBySessionId?.get(r.sessionId) ?? [],
          }),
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
    12000,
  );

  if (!Array.isArray(data?.results)) return null;
  const requested = new Set(payload.sessions.map((s) => s.sessionId));
  const results = data.results.filter((r) => requested.has(r.sessionId));
  return {
    syncedIds: results
      .filter((r) =>
        ["created", "already_synced", "updated"].includes(r.status),
      )
      .map((r) => r.sessionId),
    deletedIds: results
      .filter((r) => r.status === "deleted")
      .map((r) => r.sessionId),
  };
}

interface GameHistoryPage {
  sessions: CloudSessionItem[];
  deleted: string[];
  nextCursor: string | null;
}
export async function fetchCloudGamesPage(
  after: string,
): Promise<GameHistoryPage | null> {
  const query = new URLSearchParams({ userId: loadUserId(), after });
  const page = await fetchJsonWithTimeout<GameHistoryPage>(
    `${loadServerUrl()}/api/sessions/games?${query}`,
    { method: "GET" },
    8000,
  );
  return Array.isArray(page?.sessions) && Array.isArray(page?.deleted)
    ? page
    : null;
}

export interface CloudSessionItem {
  game?: TennisResult | null;
  sessionId: string;
  userId: string;
  mode: string;
  handedness: TrainingHand;
  createdAt: number;
  frameCount: number;
  completedReps: number;
  targetReps: number;
  overallScore: number | null;
  assessment: FiveDimAssessment | null;
}

/** 拉取当前用户在云端的全部训练会话摘要（供换机恢复与双向合并）。 */
export async function fetchCloudSessions(
  limit = 60,
): Promise<CloudSessionItem[] | null> {
  const serverUrl = loadServerUrl();
  const userId = encodeURIComponent(loadUserId());
  return fetchJsonWithTimeout<CloudSessionItem[]>(
    `${serverUrl}/api/sessions?userId=${userId}&limit=${limit}&excludeGames=true`,
    { method: "GET" },
    8000,
  );
}

/** 按需拉取某条云端训练记录的 3D 动作回放帧序列。 */
export async function fetchCloudReplayFrames(
  sessionId: string,
): Promise<HandStateFrame[] | null> {
  const serverUrl = loadServerUrl();
  const data = await fetchJsonWithTimeout<{ frames?: HandStateFrame[] }>(
    `${serverUrl}/api/sessions/${encodeURIComponent(sessionId)}/replay`,
    { method: "GET" },
    10000,
  );
  if (!data || !Array.isArray(data.frames)) return null;
  return data.frames;
}

/** 删除云端训练记录；404 视为已删除返回 true，网络异常返回 false 保留墓碑重试。 */
export async function deleteCloudSession(sessionId: string): Promise<boolean> {
  const resp = await fetchRawWithTimeout(
    `${loadServerUrl()}/api/sessions/${encodeURIComponent(sessionId)}${/^(tennis-|orchard_)/.test(sessionId) ? "?game=true" : ""}`,
    { method: "DELETE" },
    5000,
  );
  if (!resp) return false;
  return resp.ok || resp.status === 404;
}

export interface CloudBaselinePayload {
  userId: string;
  handedness: TrainingHand;
  fingerRom: [number, number, number, number, number];
  fingerMinExtension: number[];
  source: string;
  createdAt: number;
}

/** 拉取指定手别的最新云端基线。 */
export async function fetchCloudBaseline(
  handedness: TrainingHand
): Promise<CloudBaselinePayload | null> {
  const serverUrl = loadServerUrl();
  const userId = encodeURIComponent(loadUserId());
  return fetchJsonWithTimeout<CloudBaselinePayload | null>(
    `${serverUrl}/api/baseline?userId=${userId}&handedness=${handedness}`,
    { method: "GET" },
    6000
  );
}

/** 上传指定手别的本地基线到云端。 */
export async function pushCloudBaseline(
  handedness: TrainingHand,
  fingerRom: readonly [number, number, number, number, number],
  capturedAt: number
): Promise<boolean> {
  const data = await fetchJsonWithTimeout<CloudBaselinePayload>(
    `${loadServerUrl()}/api/baseline`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: loadUserId(),
        handedness,
        fingerRom: [...fingerRom],
        fingerMinExtension: [0, 0, 0, 0, 0],
        source: "vision_rear",
        capturedAt,
      }),
    },
    6000
  );
  return data !== null;
}

/** 拉取指定手别最新确认的云端处方。 */
// undefined = unavailable. Only an explicit JSON null means no active plan.
export async function fetchLatestCloudPrescription(
  handedness: TrainingHand
): Promise<RehabPrescription | null | undefined> {
  const serverUrl = loadServerUrl();
  const userId = encodeURIComponent(loadUserId());
  const response = await fetchRawWithTimeout(
    `${serverUrl}/api/agent/prescription/latest?userId=${userId}&handedness=${handedness}`,
    { method: "GET" }, 6000
  );
  if (!response?.ok) return undefined;
  const raw = await response.json().catch(() => undefined);
  if (raw === null) return null;
  if (!raw?.userConfirmed || !raw.prescriptionId || raw.handedness !== handedness ||
      (raw.status && raw.status !== "adopted")) return undefined;
  return raw ? normalizePrescription(raw) : null;
}

export async function careRequest<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  if (isOfflineOnlySession()) throw Error("请联网登录后使用");
  const response = await fetchRawWithTimeout(loadServerUrl() + "/api/" + path, {
    method, headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, path.endsWith("/analyze") ? 22000 : 6500);
  if (!response?.ok) {
    const reason = await response?.json().catch(() => ({}));
    const messages: Record<string, string> = {
      history_changed: "档案已更新，请重新分析", grant_required: "未获患者授权",
      pending_delivery: "已有待采纳方案，请先处理或撤回", safety_review_required: "请先完成安全复核或校准",
      state_conflict: "状态已变更，请刷新", insufficient_time: "任务时长不足以完成保持要求",
      pilot_blocked: "已有试点或样本已变化，请刷新核对", reviewer_not_found: "未找到对应的复核人员，请核对账号类型",
    };
    throw Error(messages[reason?.detail] ?? (response?.status === 422 ? "请检查输入范围" : "暂无法处理，请检查登录、网络与授权"));
  }
  return response.json();
}
