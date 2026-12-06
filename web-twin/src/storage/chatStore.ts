/**
 * AI 康复管家本地持久化会话仓库（LocalStorage）：
 * - 保存最近 24 条咨询会话（含完整消息、方案卡、热敷卡与引用），切 Tab 或重启 App 均不丢失；
 * - 按左/右手独立记住当前活跃会话，切手后自动恢复各自进度；
 * - 超过 8 条消息自动对较早对话生成滚动摘要（rollingSummary），保持长期上下文不爆 Token。
 */

import type { AssistantMessage } from "../offlineAgent/ruleAssistant";
import type { TrainingHand } from "../types/protocol";
import { scopedStorageKey } from "./authStore";

const THREADS_KEY = "handrehab2027.chat_threads.v1";
const ACTIVE_KEY = "handrehab2027.chat_active.v1";
const MAX_THREADS = 24;
const MAX_MESSAGES_PER_THREAD = 60;
const SLIDING_WINDOW_MESSAGES = 10;

export interface ChatThread {
  id: string;
  handedness: TrainingHand;
  title: string;
  createdAt: number;
  updatedAt: number;
  rollingSummary: string;
  messages: AssistantMessage[];
}

type ActiveThreadMap = Partial<Record<TrainingHand, string>>;

function readActiveMap(): ActiveThreadMap {
  try {
    const raw = window.localStorage.getItem(scopedStorageKey(ACTIVE_KEY));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as ActiveThreadMap;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeActiveMap(map: ActiveThreadMap): void {
  try {
    window.localStorage.setItem(scopedStorageKey(ACTIVE_KEY), JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export function isThreadEmpty(thread: Pick<ChatThread, "messages">): boolean {
  return !thread.messages.some((m) => m.role === "user" && m.text.trim().length > 0);
}

/** 清理同一手别下的重复空白会话，每只手最多保留 1 条空会话。 */
function dedupeEmptyThreads(threads: ChatThread[]): ChatThread[] {
  const seenEmptyHand = new Set<TrainingHand>();
  const out: ChatThread[] = [];
  for (const t of threads) {
    if (isThreadEmpty(t)) {
      if (seenEmptyHand.has(t.handedness)) continue;
      seenEmptyHand.add(t.handedness);
    }
    out.push(t);
  }
  return out;
}

export function loadChatThreads(): ChatThread[] {
  try {
    const raw = window.localStorage.getItem(scopedStorageKey(THREADS_KEY));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = (parsed as ChatThread[])
      .filter((t) => t && typeof t.id === "string" && Array.isArray(t.messages))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const cleaned = dedupeEmptyThreads(valid);
    if (cleaned.length !== valid.length) {
      writeChatThreads(cleaned);
    }
    return cleaned;
  } catch {
    return [];
  }
}

function writeChatThreads(threads: ChatThread[]): void {
  try {
    const trimmed = [...threads]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_THREADS)
      .map((t) => ({
        ...t,
        messages: t.messages.slice(-MAX_MESSAGES_PER_THREAD),
      }));
    window.localStorage.setItem(
      scopedStorageKey(THREADS_KEY),
      JSON.stringify(trimmed)
    );
  } catch {
    // ignore storage quota failures
  }
}

/** 根据首条用户消息提炼简洁可读的会话标题。 */
export function deriveThreadTitle(
  messages: readonly AssistantMessage[],
  hand: TrainingHand
): string {
  const firstUser = messages.find((m) => m.role === "user" && m.text.trim());
  if (!firstUser) {
    return hand === "left" ? "左手新咨询" : "右手新咨询";
  }
  const clean = firstUser.text
    .replace(/\s+/g, " ")
    .replace(/^[，。？！、\s]+/, "")
    .trim();
  return clean.length > 16 ? `${clean.slice(0, 16)}…` : clean;
}

/** 将滑动窗口之外的较早消息压缩为简洁事实摘要，避免长对话丢前提。 */
export function buildRollingSummary(
  messages: readonly AssistantMessage[]
): string {
  // 排除系统开场白，仅针对真正对话轮次做摘要
  const dialog = messages.filter((m) => !m.id.startsWith("msg_welcome"));
  if (dialog.length <= SLIDING_WINDOW_MESSAGES) return "";

  const older = dialog.slice(0, dialog.length - SLIDING_WINDOW_MESSAGES);
  const snippets: string[] = [];
  for (const m of older) {
    const plain = m.text.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
    if (!plain) continue;
    if (m.role === "user") {
      snippets.push(`用户曾问：${plain.slice(0, 34)}`);
    } else if (m.safetyTriggered) {
      snippets.push("曾触发疼痛/疲劳安全提醒");
    } else if (m.planCard) {
      snippets.push(`曾生成方案「${m.planCard.planSummary.title}」`);
    }
  }
  const joined = snippets.slice(-5).join("；");
  return joined.length > 220 ? `${joined.slice(0, 220)}…` : joined;
}

export function getActiveThreadId(hand: TrainingHand): string | null {
  return readActiveMap()[hand] ?? null;
}

export function setActiveThreadId(hand: TrainingHand, threadId: string): void {
  const map = readActiveMap();
  map[hand] = threadId;
  writeActiveMap(map);
}

/** 创建一条新会话并设为当前手别的活跃会话；若该手别已有空白会话则直接复用，绝不重复堆叠空会话。 */
export function createChatThread(
  hand: TrainingHand,
  initialMessages: AssistantMessage[]
): ChatThread {
  const existing = loadChatThreads();
  const reusableEmpty = existing.find(
    (t) => t.handedness === hand && isThreadEmpty(t)
  );
  if (reusableEmpty) {
    const refreshed: ChatThread = {
      ...reusableEmpty,
      updatedAt: Date.now(),
      messages: initialMessages,
    };
    writeChatThreads([
      refreshed,
      ...existing.filter((t) => t.id !== reusableEmpty.id),
    ]);
    setActiveThreadId(hand, refreshed.id);
    return refreshed;
  }

  const now = Date.now();
  const thread: ChatThread = {
    id: `thr_${hand}_${now}_${Math.random().toString(36).slice(2, 6)}`,
    handedness: hand,
    title: deriveThreadTitle(initialMessages, hand),
    createdAt: now,
    updatedAt: now,
    rollingSummary: "",
    messages: initialMessages,
  };
  writeChatThreads([thread, ...existing]);
  setActiveThreadId(hand, thread.id);
  return thread;
}

/** 获取指定手别的当前活跃会话；若不存在则自动新建。 */
export function getOrCreateActiveThread(
  hand: TrainingHand,
  createInitial: () => AssistantMessage[]
): { active: ChatThread; threads: ChatThread[] } {
  const threads = loadChatThreads();
  const preferredId = getActiveThreadId(hand);
  const found =
    (preferredId ? threads.find((t) => t.id === preferredId) : undefined) ??
    threads.find((t) => t.handedness === hand);

  if (found) {
    setActiveThreadId(hand, found.id);
    return { active: found, threads };
  }

  const created = createChatThread(hand, createInitial());
  return { active: created, threads: loadChatThreads() };
}

/** 更新某个会话的消息列表，自动刷新标题、滚动摘要与排序时间。 */
export function saveThreadMessages(
  threadId: string,
  hand: TrainingHand,
  messages: AssistantMessage[]
): { updated: ChatThread; threads: ChatThread[] } {
  const now = Date.now();
  const threads = loadChatThreads();
  const idx = threads.findIndex((t) => t.id === threadId);
  const title = deriveThreadTitle(messages, hand);
  const rollingSummary = buildRollingSummary(messages);

  const updated: ChatThread =
    idx >= 0
      ? {
          ...threads[idx],
          handedness: hand,
          title,
          rollingSummary,
          updatedAt: now,
          messages: messages.slice(-MAX_MESSAGES_PER_THREAD),
        }
      : {
          id: threadId,
          handedness: hand,
          title,
          createdAt: now,
          updatedAt: now,
          rollingSummary,
          messages: messages.slice(-MAX_MESSAGES_PER_THREAD),
        };

  const nextThreads =
    idx >= 0
      ? [updated, ...threads.filter((t) => t.id !== threadId)]
      : [updated, ...threads];

  writeChatThreads(nextThreads);
  setActiveThreadId(hand, updated.id);
  return { updated, threads: loadChatThreads() };
}

export function deleteChatThread(threadId: string): ChatThread[] {
  const remaining = loadChatThreads().filter((t) => t.id !== threadId);
  writeChatThreads(remaining);
  const activeMap = readActiveMap();
  if (activeMap.left === threadId) delete activeMap.left;
  if (activeMap.right === threadId) delete activeMap.right;
  writeActiveMap(activeMap);
  return remaining;
}

export function clearAllChatThreads(): void {
  writeChatThreads([]);
  writeActiveMap({});
}

/** 提取用于发送给云端的短期多轮窗口（过滤欢迎语，保留最近 10 条）。 */
export function extractRecentHistoryTurns(
  messages: readonly AssistantMessage[]
): { role: "user" | "assistant"; content: string }[] {
  return messages
    .filter((m) => !m.id.startsWith("msg_welcome") && m.text.trim().length > 0)
    .slice(-SLIDING_WINDOW_MESSAGES)
    .map((m) => ({
      role: m.role,
      content: m.text.slice(0, 1200),
    }));
}

/** 格式化适老化友好时间（今天 10:15 / 昨天 18:30 / 12/05）。 */
export function formatThreadTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");

  const startToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();
  const startYesterday = startToday - 86_400_000;

  if (ts >= startToday) return `今天 ${hh}:${mm}`;
  if (ts >= startYesterday) return `昨天 ${hh}:${mm}`;
  const mon = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${mon}/${day} ${hh}:${mm}`;
}
