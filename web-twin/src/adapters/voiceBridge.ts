/**
 * 端侧统一语音桥（M5）：
 *
 * - 说话（ASR）：Android 原生 `AudioRecord` 录 16kHz 单声道 WAV -> `POST /api/agent/asr`（后端转百炼）；
 *   无原生宿主时降级浏览器 SpeechRecognition，两者都不可用由页面提示使用「常问」快捷面板。
 * - 播报（TTS）：联网且后端可用时优先 `POST /api/agent/tts` 用 <audio> 播放；
 *   失败、超时或离线时秒级切换 `AndroidHost.speak`（系统离线 TTS），再降级浏览器 speechSynthesis。
 * - 对外暴露统一的 `speakText / stopSpeaking / isSpeaking`；每段播报带令牌，过期回调自动丢弃。
 */

import {
  androidHostActions,
  setBridgeVoiceHandlers,
  type BridgeVoiceHandlers,
} from "./androidBridge";
import { requestCloudAsr, requestCloudTtsAudio, type CloudAsrResult } from "./backendClient";
import { webLog } from "./webLog";

interface BrowserSpeechRecognitionEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((ev: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecCtor = new () => BrowserSpeechRecognition;

function getBrowserSpeechRecCtor(): SpeechRecCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecCtor;
    webkitSpeechRecognition?: SpeechRecCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

// ---------- 朗读文本清洗 ----------

const MD_LINK_RE = /!?\[([^\]]*)\]\([^)]*\)/g;
const HTML_TAG_RE = /<[^>]+>/g;
const MD_BULLET_RE = /^\s*(?:[-*+•·](?=[\s*+•·])|\d+、|\d+[.)](?=\s|$)|[（(]\d+[)）])\s*/gm;
// 表格分隔行 | --- | --- | 与分隔线 ---
const MD_RULE_RE = /^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/gm;
const MARKDOWN_CHARS_RE = /[*#>`_~|]+/g;
const CJK_CLASS = "\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef";
// 汉字之间仅靠换行分隔时读作一个逗号停顿
const CJK_LINE_BREAK_RE = /([\u4e00-\u9fff])[ \t]*\n[ \t]*(?=[\u4e00-\u9fff])/g;
const CJK_GAP_RE = new RegExp(`([${CJK_CLASS}])\\s+(?=[${CJK_CLASS}])`, "g");

/** 朗读前清理 Markdown / HTML 标记，只保留要念出来的字。 */
export function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(MD_LINK_RE, "$1")
    .replace(HTML_TAG_RE, "")
    .replace(MD_RULE_RE, "")
    .replace(MD_BULLET_RE, "")
    .replace(MARKDOWN_CHARS_RE, " ")
    .replace(CJK_LINE_BREAK_RE, "$1，")
    .replace(/\s+/g, " ")
    .replace(CJK_GAP_RE, "$1")
    .trim();
}

// ---------- TTS 状态 ----------

const CLOUD_TTS_TIMEOUT_MS = 6000;
/** 后端单次合成的文本上限为 600 字，超出直接走系统 TTS。 */
const CLOUD_TTS_MAX_CHARS = 560;
const CLOUD_TTS_RETRY_NETWORK_MS = 20_000;
const CLOUD_TTS_RETRY_UNAVAILABLE_MS = 60_000;
/** 已合成音频的本地缓存（按朗读文本）：重复播报同一句不再请求网络。 */
const TTS_CACHE_MAX_ENTRIES = 60;
const ttsCache = new Map<string, Blob>();

function takeCachedTts(key: string): Blob | undefined {
  const blob = ttsCache.get(key);
  if (blob) {
    ttsCache.delete(key);
    ttsCache.set(key, blob);
  }
  return blob;
}

/** 清空播报缓存（内存占用回收或切换音色后调用）。 */
export function clearTtsCache(): void {
  ttsCache.clear();
}

function rememberTts(key: string, blob: Blob): void {
  ttsCache.delete(key);
  ttsCache.set(key, blob);
  if (ttsCache.size > TTS_CACHE_MAX_ENTRIES) {
    const oldest = ttsCache.keys().next().value;
    if (oldest !== undefined) ttsCache.delete(oldest);
  }
}
/** 0.94 语速下中文约 4 字/秒，用于估算兜底复位时长。 */
const SPEECH_CHARS_PER_SEC = 4.0;

let speakToken = 0;
let speaking = false;
let currentText = "";
let currentOnEnd: (() => void) | null = null;
let currentFinish: (() => void) | null = null;
let safetyTimer: number | null = null;
let cloudAudio: HTMLAudioElement | null = null;
let cloudAudioUrl: string | null = null;
/** null = 尚未探测（乐观尝试一次）；false = 离线或未配置语音 Key。 */
let cloudTtsAvailable: boolean | null = null;
let cloudTtsBlockedUntil = 0;
const speakingListeners = new Set<(speaking: boolean) => void>();

export function isNativeTtsAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.AndroidHost?.speak === "function";
}

function isBrowserTtsAvailable(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function isTtsAvailable(): boolean {
  return isNativeTtsAvailable() || isBrowserTtsAvailable();
}

export function isSpeaking(): boolean {
  return speaking;
}

/** 订阅播报状态变化，返回取消订阅函数。 */
export function subscribeSpeaking(listener: (speaking: boolean) => void): () => void {
  speakingListeners.add(listener);
  return () => {
    speakingListeners.delete(listener);
  };
}

function setSpeaking(next: boolean): void {
  if (speaking === next) return;
  speaking = next;
  speakingListeners.forEach((listener) => listener(next));
}

function estimateSpeechMs(clean: string): number {
  return Math.max(2200, (clean.length / SPEECH_CHARS_PER_SEC) * 1000);
}

function clearSafetyTimer(): void {
  if (safetyTimer !== null) {
    window.clearTimeout(safetyTimer);
    safetyTimer = null;
  }
}

/** 系统或浏览器 TTS 可能收不到结束回调：按估算时长兜底复位。 */
function armSafetyTimer(clean: string): void {
  clearSafetyTimer();
  safetyTimer = window.setTimeout(() => {
    safetyTimer = null;
    currentFinish?.();
  }, estimateSpeechMs(clean) * 1.5 + 3000);
}

/** `<audio>` 元素兜底复位（防止 WebView 切换音频焦点时漏发 `onended` 导致永久锁死）。 */
function armDurationTimer(ms: number): void {
  clearSafetyTimer();
  safetyTimer = window.setTimeout(() => {
    safetyTimer = null;
    currentFinish?.();
  }, Math.max(2500, Math.min(25000, Math.round(ms))));
}

function stopCloudAudio(): void {
  const audio = cloudAudio;
  const url = cloudAudioUrl;
  cloudAudio = null;
  cloudAudioUrl = null;
  if (audio) {
    audio.onended = null;
    audio.onerror = null;
    try {
      audio.pause();
      audio.src = "";
      audio.load();
    } catch {
      // ignore
    }
  }
  if (url) URL.revokeObjectURL(url);
}

function stopBrowserTts(): void {
  if (!isBrowserTtsAvailable()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
}

function finishSpeak(token: number): void {
  if (token !== speakToken) return;
  const onEnd = currentOnEnd;
  currentOnEnd = null;
  currentFinish = null;
  currentText = "";
  clearSafetyTimer();
  stopCloudAudio();
  setSpeaking(false);
  onEnd?.();
}

/** 立即停止当前播报（云端音频 / 系统 TTS / 浏览器 TTS）。 */
export function stopSpeaking(): void {
  const interrupted = currentOnEnd;
  currentOnEnd = null;
  currentFinish = null;
  currentText = "";
  speakToken += 1;
  clearSafetyTimer();
  stopCloudAudio();
  stopBrowserTts();
  if (isNativeTtsAvailable()) {
    androidHostActions.stopSpeak();
  }
  setSpeaking(false);
  interrupted?.();
}

function speakNative(clean: string): boolean {
  if (!isNativeTtsAvailable()) return false;
  if (!androidHostActions.speak(clean)) return false;
  armSafetyTimer(clean);
  return true;
}

function speakBrowser(clean: string, onDone: () => void): boolean {
  if (!isBrowserTtsAvailable()) return false;
  try {
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = "zh-CN";
    utter.rate = 0.94;
    utter.pitch = 1.0;
    utter.onend = onDone;
    utter.onerror = onDone;
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}

/** 系统离线 TTS -> 浏览器 TTS；都不可用返回 false。 */
function startLocalSpeech(clean: string): boolean {
  if (speakNative(clean)) {
    setSpeaking(true);
    return true;
  }
  if (speakBrowser(clean, () => currentFinish?.())) {
    setSpeaking(true);
    return true;
  }
  return false;
}

function ensureVoiceBridge(): void {
  // 原生 TTS 状态与录音事件都经桥接回调进来：使用任何语音能力前先挂好处理器
  if (typeof window !== "undefined") setBridgeVoiceHandlers(nativeVoiceHandlers);
}

function beginUtterance(raw: string, onEnd: (() => void) | undefined): string | null {
  const clean = cleanTextForSpeech(raw);
  if (!clean) return null;
  ensureVoiceBridge();
  stopSpeaking();
  const token = speakToken;
  currentText = clean;
  currentOnEnd = onEnd ?? null;
  currentFinish = () => finishSpeak(token);
  return clean;
}

function abandonUtterance(): false {
  currentText = "";
  currentOnEnd = null;
  currentFinish = null;
  return false;
}

function playCloudAudio(blob: Blob, clean: string): void {
  const token = speakToken;
  stopCloudAudio();
  const fallbackToLocal = () => {
    if (token !== speakToken) return;
    stopCloudAudio();
    if (startLocalSpeech(clean)) return;
    currentFinish?.();
  };
  try {
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    cloudAudio = audio;
    cloudAudioUrl = url;
    audio.onloadedmetadata = () => {
      if (token === speakToken && Number.isFinite(audio.duration) && audio.duration > 0) {
        armDurationTimer(audio.duration * 1000 + 1500);
      }
    };
    audio.onended = () => {
      if (token === speakToken) currentFinish?.();
    };
    audio.onerror = fallbackToLocal;
    armSafetyTimer(clean);
    audio.play().catch(fallbackToLocal);
  } catch {
    fallbackToLocal();
  }
}

async function fetchAndPlayCloudTts(clean: string): Promise<void> {
  const token = speakToken;
  const cached = takeCachedTts(clean);
  if (cached) {
    playCloudAudio(cached, clean);
    return;
  }
  const result = await requestCloudTtsAudio(clean, CLOUD_TTS_TIMEOUT_MS);
  if (token !== speakToken) return;
  if (!result.ok) {
    // 失败后退避一段时间，避免每次播报都空等网络
    cloudTtsBlockedUntil =
      Date.now() +
      (result.code === "network_error"
        ? CLOUD_TTS_RETRY_NETWORK_MS
        : CLOUD_TTS_RETRY_UNAVAILABLE_MS);
    webLog.warn(`voiceBridge.cloudTts unavailable (${result.code}) -> system TTS`);
    if (startLocalSpeech(clean)) return;
    currentFinish?.();
    return;
  }
  rememberTts(clean, result.blob);
  playCloudAudio(result.blob, clean);
}

/**
 * 页面在后端健康探测后调用，告知云端 TTS 是否可用。
 * `false`（离线或未配置语音 Key）时直接走系统 TTS，不等待网络。
 */
export function setCloudTtsAvailable(available: boolean | null): void {
  cloudTtsAvailable = available;
  if (available === true) {
    cloudTtsBlockedUntil = 0;
  }
}

function shouldTryCloudTts(clean: string): boolean {
  if (cloudTtsAvailable === false) return false;
  if (clean.length > CLOUD_TTS_MAX_CHARS) return false;
  return Date.now() >= cloudTtsBlockedUntil;
}

/**
 * 朗读一段文本：联网时优先云端拟人 TTS，失败/超时/离线秒切系统 TTS。
 * 返回 false 表示当前设备没有任何可用的语音通道。
 */
export function speakText(raw: string, onEnd?: () => void): boolean {
  const clean = beginUtterance(raw, onEnd);
  if (clean === null) return false;
  if (shouldTryCloudTts(clean)) {
    setSpeaking(true);
    void fetchAndPlayCloudTts(clean);
    return true;
  }
  return startLocalSpeech(clean) || abandonUtterance();
}

/** 仅用端侧系统 TTS 播报（低延迟场景，如训练节拍与纠偏），不经过云端。 */
export function speakLocalText(raw: string, onEnd?: () => void): boolean {
  const clean = beginUtterance(raw, onEnd);
  if (clean === null) return false;
  return startLocalSpeech(clean) || abandonUtterance();
}

/**
 * 播放 App 内置的预制百炼暖声 MP3 语音包（`./audio/coach/{clipId}.mp3`）：
 * - 0ms 瞬时出声、零网络请求、离线也与云端回复 100% 同一音色；
 * - 若个别环境找不到本地音频文件，自动平滑回退到 `speakText(fallbackText, onEnd)`。
 */
export function playCoachClip(
  clipId: string,
  fallbackText: string,
  onEnd?: () => void
): boolean {
  const clean = beginUtterance(fallbackText, onEnd);
  if (clean === null) return false;

  const token = speakToken;
  if (typeof Audio !== "function") {
    return speakText(fallbackText, onEnd);
  }

  try {
    const audio = new Audio(`./audio/coach/${clipId}.mp3`);
    cloudAudio = audio;
    cloudAudioUrl = null;
    setSpeaking(true);
    audio.onloadedmetadata = () => {
      if (token === speakToken && Number.isFinite(audio.duration) && audio.duration > 0) {
        armDurationTimer(audio.duration * 1000 + 1500);
      }
    };
    audio.onended = () => {
      if (token === speakToken) currentFinish?.();
    };
    audio.onerror = () => {
      if (token !== speakToken) return;
      stopCloudAudio();
      // 本地 MP3 不可用时回退云端/系统播报
      const cb = currentOnEnd ?? undefined;
      currentOnEnd = null;
      currentFinish = null;
      setSpeaking(false);
      speakText(fallbackText, cb);
    };
    armSafetyTimer(clean);
    audio.play().catch(() => {
      if (token !== speakToken) return;
      stopCloudAudio();
      const cb = currentOnEnd ?? undefined;
      currentOnEnd = null;
      currentFinish = null;
      setSpeaking(false);
      speakText(fallbackText, cb);
    });
    return true;
  } catch {
    return speakText(fallbackText, onEnd);
  }
}

// ---------- 流式切片串行预取 TTS 管道（零并发限流 + 句间无缝衔接） ----------

const STREAM_FIRST_CHUNK_MIN_CHARS = 14;
const STREAM_NEXT_CHUNK_MIN_CHARS = 48;
const STREAM_SOFT_CLAUSE_CHARS = 42;

/**
 * 从流式累积缓冲中切出适合播报的自然语段，返回 `[待播语段列表, 剩余缓冲]`：
 * - 第一段达到 `minChars`（默认 14 字）遇句末标点立刻切出，缩短首字开口等待；
 * - 后续语段合并至 ~48 字再切，避免把一段话切太碎导致频繁请求与句间停顿。
 */
export function popStreamSentences(
  buffer: string,
  minChars = STREAM_FIRST_CHUNK_MIN_CHARS
): [string[], string] {
  const sentences: string[] = [];
  let rest = buffer;
  let currentMin = minChars;

  while (rest.length > 0) {
    let splitIdx = -1;
    for (let i = 0; i < rest.length; i += 1) {
      const ch = rest[i];
      const isStrong =
        ch === "。" ||
        ch === "！" ||
        ch === "？" ||
        ch === "!" ||
        ch === "?" ||
        ch === "；" ||
        ch === ";" ||
        ch === "\n";
      const isComma = ch === "，" || ch === ",";
      if (isStrong) {
        const cleanedLen = cleanTextForSpeech(rest.slice(0, i + 1)).length;
        if (cleanedLen >= currentMin) {
          splitIdx = i + 1;
          break;
        }
      } else if (isComma) {
        const cleanedLen = cleanTextForSpeech(rest.slice(0, i + 1)).length;
        if (cleanedLen >= Math.max(currentMin, STREAM_SOFT_CLAUSE_CHARS)) {
          splitIdx = i + 1;
          break;
        }
      }
    }
    if (splitIdx < 0) break;
    const cleaned = cleanTextForSpeech(rest.slice(0, splitIdx));
    rest = rest.slice(splitIdx);
    if (cleaned) {
      sentences.push(cleaned);
      currentMin = STREAM_NEXT_CHUNK_MIN_CHARS;
    }
  }

  return [sentences, rest];
}

/** 静默预热一条高频短语到内存缓存（如“好的，您稍等。”），让等待应答也用同一暖声 0ms 播放。 */
export function warmTtsPhrase(phrase: string): void {
  const clean = cleanTextForSpeech(phrase);
  if (!clean || !shouldTryCloudTts(clean) || takeCachedTts(clean)) return;
  void requestCloudTtsAudio(clean, CLOUD_TTS_TIMEOUT_MS).then((res) => {
    if (res.ok) rememberTts(clean, res.blob);
  });
}

export interface StreamingSpeaker {
  /** 喂入一段新生成的流式文本，满段自动入队串行预合成并无缝衔接播报。 */
  pushDelta: (delta: string) => void;
  /** 文本流结束，把剩余尾句合并/送入播报队列。 */
  finish: () => void;
  /** 立即取消整个流式播报队列。 */
  cancel: () => void;
}

export interface StreamingSpeakerCallbacks {
  /** 第一段音频真正开始发声时触发（仅一次），用于让缓冲文字与语音同步显现。 */
  onAudioStart?: () => void;
  /** 全部语段播报完毕（或取消/无音频可播）时触发。 */
  onAllDone?: () => void;
}

/**
 * 创建流式切片 TTS 播报器（严格单并发串行预取）：
 * - 同一时刻最多 1 个云端 TTS 请求在飞，彻底杜绝百炼 429 限流导致的“真人声/系统机械音交替”；
 * - 播报第 1 段的同时在后台预取并预解码第 2 段 `<audio>`，第 1 段播完瞬间 0ms 衔接第 2 段；
 * - 第 1 段真正开始发声时回调 `onAudioStart`，实现声画同步输出；
 * - 随时调用 `stopSpeaking()` 或 `cancel()` 可立即打断。
 */
export function createStreamingSpeaker(
  callbacksOrOnDone?: (() => void) | StreamingSpeakerCallbacks
): StreamingSpeaker {
  const callbacks: StreamingSpeakerCallbacks =
    typeof callbacksOrOnDone === "function"
      ? { onAllDone: callbacksOrOnDone }
      : (callbacksOrOnDone ?? {});
  const onAllDone = callbacks.onAllDone;

  interface ReadyAudio {
    text: string;
    blob: Blob | null;
    audio: HTMLAudioElement | null;
    url: string | null;
  }

  let buffer = "";
  let firstChunkEmitted = false;
  let audioStartNotified = false;
  let ended = false;
  let cancelled = false;
  let activeToken: number | null = null;
  let prefetchRunning = false;
  let playbackRunning = false;
  const pendingTexts: string[] = [];
  const readyQueue: ReadyAudio[] = [];

  const notifyAudioStartOnce = () => {
    if (audioStartNotified) return;
    audioStartNotified = true;
    callbacks.onAudioStart?.();
  };

  const disposeReady = (item: ReadyAudio) => {
    if (item.audio) {
      item.audio.onended = null;
      item.audio.onerror = null;
      try {
        item.audio.pause();
        item.audio.src = "";
      } catch {
        // ignore
      }
    }
    if (item.url) URL.revokeObjectURL(item.url);
  };

  const fetchOneBlob = async (text: string): Promise<Blob | null> => {
    if (!shouldTryCloudTts(text)) return null;
    const cached = takeCachedTts(text);
    if (cached) return cached;
    let res = await requestCloudTtsAudio(text, CLOUD_TTS_TIMEOUT_MS);
    // 在线模式下遇瞬时限流/抖动，自动退避重试一次，严禁用系统机械音顶包破坏音色一致
    if (!res.ok && res.code !== "network_error" && res.code !== "tts_not_configured" && !cancelled) {
      await new Promise((r) => window.setTimeout(r, 500));
      if (cancelled) return null;
      res = await requestCloudTtsAudio(text, CLOUD_TTS_TIMEOUT_MS);
    }
    if (!res.ok) {
      if (res.code === "network_error" || res.code === "tts_not_configured") {
        cloudTtsBlockedUntil =
          Date.now() +
          (res.code === "network_error"
            ? CLOUD_TTS_RETRY_NETWORK_MS
            : CLOUD_TTS_RETRY_UNAVAILABLE_MS);
      }
      webLog.warn(`voiceBridge.streamTts failed (${res.code})`);
      return null;
    }
    rememberTts(text, res.blob);
    return res.blob;
  };

  const prepareAudio = (text: string, blob: Blob | null): ReadyAudio => {
    if (!blob) return { text, blob: null, audio: null, url: null };
    try {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.preload = "auto";
      return { text, blob, audio, url };
    } catch {
      return { text, blob, audio: null, url: null };
    }
  };

  const playReadyAudio = (item: ReadyAudio, token: number): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      if (token !== speakToken || !item.audio) {
        disposeReady(item);
        resolve(false);
        return;
      }
      stopCloudAudio();
      cloudAudio = item.audio;
      cloudAudioUrl = item.url;
      item.audio.onended = () => {
        stopCloudAudio();
        resolve(true);
      };
      item.audio.onerror = () => {
        stopCloudAudio();
        resolve(false);
      };
      item.audio.play()
        .then(() => {
          notifyAudioStartOnce();
        })
        .catch(() => {
          stopCloudAudio();
          resolve(false);
        });
    });

  const playOneLocal = (text: string, token: number): Promise<void> =>
    new Promise<void>((resolve) => {
      if (token !== speakToken) {
        resolve();
        return;
      }
      currentText = text;
      currentFinish = () => {
        if (token === speakToken) {
          clearSafetyTimer();
          currentFinish = null;
          currentText = "";
        }
        resolve();
      };
      if (startLocalSpeech(text)) {
        notifyAudioStartOnce();
      } else {
        currentFinish = null;
        currentText = "";
        resolve();
      }
    });

  const ensureClaimed = (): number | null => {
    if (cancelled) return null;
    if (activeToken !== null) {
      return activeToken === speakToken ? activeToken : null;
    }
    ensureVoiceBridge();
    stopSpeaking();
    activeToken = speakToken;
    currentOnEnd = onAllDone ?? null;
    setSpeaking(true);
    return activeToken;
  };

  const maybeComplete = () => {
    if (
      ended &&
      !prefetchRunning &&
      !playbackRunning &&
      pendingTexts.length === 0 &&
      readyQueue.length === 0
    ) {
      notifyAudioStartOnce();
      if (activeToken !== null && activeToken === speakToken) {
        finishSpeak(activeToken);
      } else if (activeToken === null) {
        onAllDone?.();
      }
    }
  };

  const runPlaybackLoop = async () => {
    if (playbackRunning) return;
    playbackRunning = true;
    try {
      while (!cancelled) {
        const next = readyQueue.shift();
        if (!next) break;
        const token = ensureClaimed();
        if (token === null) {
          disposeReady(next);
          break;
        }
        const playedCloud = await playReadyAudio(next, token);
        if (cancelled || token !== speakToken) break;
        // 仅在真正离线/未配置云端语音时才使用系统 TTS，在线模式绝不用系统机械音顶包
        if (!playedCloud && cloudTtsAvailable === false) {
          await playOneLocal(next.text, token);
        }
        if (cancelled || token !== speakToken) break;
      }
    } finally {
      playbackRunning = false;
      maybeComplete();
    }
  };

  // 严格串行预取循环：同一时刻最多 1 个 TTS 请求在飞，防止触发百炼 QPS 429
  const runPrefetchLoop = async () => {
    if (prefetchRunning) return;
    prefetchRunning = true;
    try {
      while (!cancelled && pendingTexts.length > 0) {
        // 如果队列里已经积攒了多段尚未发起合成的文本，合并为一段更自然连贯（减少停顿与请求次数）
        let text = pendingTexts.shift()!;
        while (
          pendingTexts.length > 0 &&
          text.length + pendingTexts[0].length <= 85
        ) {
          text += pendingTexts.shift()!;
        }
        const blob = await fetchOneBlob(text);
        if (cancelled) break;
        if (activeToken !== null && activeToken !== speakToken) break;
        readyQueue.push(prepareAudio(text, blob));
        void runPlaybackLoop();
      }
    } finally {
      prefetchRunning = false;
      maybeComplete();
    }
  };

  const enqueueText = (cleanText: string) => {
    if (cancelled || !cleanText) return;
    pendingTexts.push(cleanText);
    void runPrefetchLoop();
  };

  return {
    pushDelta: (delta: string) => {
      if (cancelled || !delta) return;
      buffer += delta;
      const minChars = firstChunkEmitted
        ? STREAM_NEXT_CHUNK_MIN_CHARS
        : STREAM_FIRST_CHUNK_MIN_CHARS;
      const [ready, rest] = popStreamSentences(buffer, minChars);
      buffer = rest;
      for (const s of ready) {
        firstChunkEmitted = true;
        enqueueText(s);
      }
    },
    finish: () => {
      if (cancelled || ended) return;
      ended = true;
      const tail = cleanTextForSpeech(buffer);
      buffer = "";
      if (tail) {
        firstChunkEmitted = true;
        enqueueText(tail);
      } else {
        maybeComplete();
      }
    },
    cancel: () => {
      cancelled = true;
      ended = true;
      buffer = "";
      pendingTexts.length = 0;
      while (readyQueue.length > 0) {
        const item = readyQueue.shift();
        if (item) disposeReady(item);
      }
      if (activeToken !== null && activeToken === speakToken) {
        stopSpeaking();
      }
    },
  };
}

// ---------- 语音输入 ----------

export interface VoiceInputCallbacks {
  /** 麦克风已开始采集。 */
  onStart?: () => void;
  /** 浏览器识别的中间结果（原生录音链路无中间结果）。 */
  onPartial?: (text: string) => void;
  /** 原生录音音量（0~1，约 10Hz），用于声波动画。 */
  onLevel?: (rms: number) => void;
  /** 已停录，正在上传并识别。 */
  onTranscribing?: () => void;
  onResult: (finalText: string) => void;
  onError?: (reason: string) => void;
  /** 会话结束但没有结果（被打断或页面取消）。 */
  onEnd?: () => void;
  /** 没有检测到说话：录音已丢弃，未调用云端识别。 */
  onNoSpeech?: () => void;
}

type VoicePhase = "idle" | "opening" | "recording" | "transcribing";

/** 等待麦克风就绪（含系统权限弹窗）的兜底时长。 */
const VOICE_OPEN_TIMEOUT_MS = 60_000;

let voiceCallbacks: VoiceInputCallbacks | null = null;
let voiceSession = 0;
let voicePhase: VoicePhase = "idle";
let voiceStartTimer: number | null = null;
let activeBrowserRec: BrowserSpeechRecognition | null = null;

// ---------- P02 常开免提 VAD 监听 ----------

export interface HandsFreeCallbacks {
  /** 麦克风常开监听已就绪。 */
  onReady?: () => void;
  /** 实时音量（0~1，约 10Hz），用于驱动左上迷你声纹。 */
  onLevel?: (rms: number) => void;
  /** VAD 检测到用户开口说话。 */
  onSpeechStart?: () => void;
  /** 本句录音切分完成，正在上传云端识别。 */
  onTranscribing?: () => void;
  /** 成功识别出完整一句话。 */
  onSentence: (text: string) => void;
  /** 本句为静音或误触杂音，已忽略并继续监听。 */
  onIgnored?: () => void;
  /** 权限拒绝、麦克风不可用或识别异常。 */
  onError?: (reason: string) => void;
  /** 监听已停止（主动暂停或退到后台）。 */
  onStopped?: () => void;
}

let handsFreeCallbacks: HandsFreeCallbacks | null = null;
let handsFreeSession = 0;
let handsFreeActive = false;

export function isHandsFreeAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.AndroidHost?.startHandsFreeListening === "function"
  );
}

export function setHandsFreeMuted(muted: boolean): void {
  if (isHandsFreeAvailable()) {
    androidHostActions.setHandsFreeMuted(muted);
  }
}

export function stopHandsFreeListening(): void {
  handsFreeSession += 1;
  const wasActive = handsFreeActive;
  handsFreeActive = false;
  handsFreeCallbacks = null;
  if (wasActive && isHandsFreeAvailable()) {
    androidHostActions.stopHandsFreeListening();
  }
}

export function startHandsFreeListening(callbacks: HandsFreeCallbacks): boolean {
  cancelVoiceInput();
  stopHandsFreeListening();
  if (!isHandsFreeAvailable()) return false;

  ensureVoiceBridge();
  const status = androidHostActions.startHandsFreeListening();
  if (status === null || status === "busy") return false;
  handsFreeActive = true;
  handsFreeCallbacks = callbacks;
  return true;
}

function isNativeRecorderAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.AndroidHost?.startAudioRecord === "function"
  );
}

export function isVoiceInputAvailable(): boolean {
  return isNativeRecorderAvailable() || getBrowserSpeechRecCtor() !== null;
}

function clearVoiceStartTimer(): void {
  if (voiceStartTimer !== null) {
    window.clearTimeout(voiceStartTimer);
    voiceStartTimer = null;
  }
}

function stopBrowserRecognition(): void {
  if (activeBrowserRec) {
    try {
      activeBrowserRec.abort();
    } catch {
      // ignore
    }
    activeBrowserRec = null;
  }
}

function settleVoice(
  deliver: (callbacks: VoiceInputCallbacks) => void
): void {
  const callbacks = voiceCallbacks;
  voiceSession += 1;
  clearVoiceStartTimer();
  voicePhase = "idle";
  voiceCallbacks = null;
  deliver(callbacks ?? { onResult: () => {} });
}

function describeAsrFailure(result: Extract<CloudAsrResult, { ok: false }>): string {
  switch (result.code) {
    case "asr_no_speech":
    case "asr_empty_transcript":
      return "没有识别到您说的话哦";
    case "asr_timeout":
      return "语音识别超时，请再说一次";
    case "network_error":
      return "网络未连接，请直接点选下方常问问题";
    default:
      return result.message || "语音识别暂时不可用，请点选下方常问问题";
  }
}

function describeRecordError(reason: string): string {
  if (reason === "permission_denied") {
    return "需要麦克风权限才能语音提问，请在系统设置中允许后重试";
  }
  if (reason === "mic_unavailable") {
    return "麦克风暂时无法使用，请稍后再试或点选常问问题";
  }
  return "录音出现问题，请再试一次";
}

const nativeVoiceHandlers: BridgeVoiceHandlers = {
  onTtsState: (state) => {
    // 真正开口时按实际起点重置兜底计时
    if (state === "start") {
      if (currentText) armSafetyTimer(currentText);
      return;
    }
    currentFinish?.();
  },
  onAudioRecordStarted: () => {
    if (handsFreeActive && handsFreeCallbacks) {
      handsFreeCallbacks.onReady?.();
      return;
    }
    if (voicePhase !== "opening") {
      // 页面已取消或离开后麦克风才就绪：立即释放，不留后台录音
      androidHostActions.cancelAudioRecord();
      return;
    }
    clearVoiceStartTimer();
    voicePhase = "recording";
    voiceCallbacks?.onStart?.();
  },
  onAudioRms: (rms) => {
    if (handsFreeActive && handsFreeCallbacks) {
      handsFreeCallbacks.onLevel?.(rms);
      return;
    }
    if (voicePhase === "recording") voiceCallbacks?.onLevel?.(rms);
  },
  onHandsFreeSpeechStart: () => {
    if (handsFreeActive && handsFreeCallbacks) {
      handsFreeCallbacks.onSpeechStart?.();
    }
  },
  onHandsFreeUtterance: (base64Wav) => {
    if (!handsFreeActive || !handsFreeCallbacks) return;
    const session = handsFreeSession;
    const cb = handsFreeCallbacks;
    cb.onTranscribing?.();
    void requestCloudAsr(base64Wav).then((result) => {
      if (session !== handsFreeSession || !handsFreeActive) return;
      const text = result.ok ? result.text.trim() : "";
      if (result.ok && text) {
        cb.onSentence(text);
        return;
      }
      const isNoSpeech =
        (result.ok && !text) ||
        (!result.ok &&
          (result.code === "asr_no_speech" ||
            result.code === "asr_empty_transcript"));
      if (isNoSpeech) {
        cb.onIgnored?.();
      } else {
        cb.onError?.(result.ok ? "未识别到语音" : describeAsrFailure(result));
      }
    });
  },
  onAudioRecorded: (base64Wav) => {
    // onAudioRecordStarted 极少数情况下可能先于网页注册而丢失，opening 状态也接受录音结果
    if (voicePhase !== "recording" && voicePhase !== "opening") return;
    const session = voiceSession;
    voicePhase = "transcribing";
    voiceCallbacks?.onTranscribing?.();
    void requestCloudAsr(base64Wav).then((result) => {
      if (session !== voiceSession) return;
      const text = result.ok ? result.text.trim() : "";
      if (result.ok && text) {
        settleVoice((callbacks) => callbacks.onResult(text));
        return;
      }
      const isNoSpeech =
        (result.ok && !text) ||
        (!result.ok &&
          (result.code === "asr_no_speech" ||
            result.code === "asr_empty_transcript"));
      if (isNoSpeech) {
        settleVoice((callbacks) => {
          if (callbacks.onNoSpeech) {
            callbacks.onNoSpeech();
          } else {
            callbacks.onError?.("没有识别到您说的话哦");
          }
        });
        return;
      }
      settleVoice((callbacks) =>
        callbacks.onError?.(
          result.ok ? "没有识别到您说的话哦" : describeAsrFailure(result)
        )
      );
    });
  },
  onAudioRecordCancelled: () => {
    if (handsFreeActive) {
      const cb = handsFreeCallbacks;
      handsFreeActive = false;
      handsFreeCallbacks = null;
      cb?.onStopped?.();
      return;
    }
    if (voicePhase !== "idle") settleVoice((callbacks) => callbacks.onEnd?.());
  },
  onAudioRecordNoSpeech: () => {
    if (handsFreeActive && handsFreeCallbacks) {
      handsFreeCallbacks.onIgnored?.();
      return;
    }
    if (voicePhase !== "idle") settleVoice((callbacks) => callbacks.onNoSpeech?.());
  },
  onAudioRecordError: (reason) => {
    if (handsFreeActive) {
      const cb = handsFreeCallbacks;
      handsFreeActive = false;
      handsFreeCallbacks = null;
      cb?.onError?.(describeRecordError(reason));
      cb?.onStopped?.();
      return;
    }
    settleVoice((callbacks) => callbacks.onError?.(describeRecordError(reason)));
  },
};

/** 结束本次说话并识别（用户点「结束」时调用）。 */
export function finishVoiceInput(): void {
  if (voicePhase === "recording") {
    androidHostActions.stopAudioRecord();
    return;
  }
  if (voicePhase === "opening") {
    cancelVoiceInput();
    return;
  }
  if (activeBrowserRec) {
    try {
      activeBrowserRec.stop();
    } catch {
      // ignore
    }
  }
}

/** 取消本次说话并丢弃录音（页面卸载或切换输入方式时调用）。 */
export function cancelVoiceInput(): void {
  voiceSession += 1;
  clearVoiceStartTimer();
  const wasActive = voicePhase !== "idle";
  voicePhase = "idle";
  voiceCallbacks = null;
  if (wasActive && isNativeRecorderAvailable()) {
    androidHostActions.cancelAudioRecord();
  }
  stopBrowserRecognition();
}

/**
 * 启动一次语音识别；不可用时返回 false，由调用方降级展示常用语快捷面板。
 *
 * 原生链路：`onStart` ->（`onLevel` 持续回调）-> `onTranscribing` -> `onResult` / `onError`。
 */
export function startVoiceInput(
  callbacks: VoiceInputCallbacks,
  options?: { hold?: boolean }
): boolean {
  stopSpeaking();
  cancelVoiceInput();

  if (isNativeRecorderAvailable()) {
    ensureVoiceBridge();
    const status = androidHostActions.startAudioRecord(options?.hold ?? false);
    if (status === null || status === "busy") return false;
    voiceCallbacks = callbacks;
    voicePhase = "opening";
    voiceStartTimer = window.setTimeout(() => {
      settleVoice((cb) => cb.onError?.("没有获得麦克风权限，请点选下方常问问题"));
    }, VOICE_OPEN_TIMEOUT_MS);
    return true;
  }

  const Ctor = getBrowserSpeechRecCtor();
  if (!Ctor) return false;

  try {
    const rec = new Ctor();
    rec.lang = "zh-CN";
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let delivered = false;
    voiceCallbacks = callbacks;
    voicePhase = "opening";

    rec.onstart = () => {
      if (voicePhase !== "opening") return;
      voicePhase = "recording";
      callbacks.onStart?.();
    };
    rec.onresult = (ev) => {
      if (voiceCallbacks !== callbacks) return;
      let transcript = "";
      let isFinal = false;
      for (let i = 0; i < ev.results.length; i += 1) {
        const seg = ev.results[i];
        if (seg?.[0]?.transcript) {
          transcript += seg[0].transcript;
        }
        if (seg?.isFinal) isFinal = true;
      }
      const trimmed = transcript.trim();
      if (!trimmed) return;
      if (isFinal) {
        delivered = true;
        settleVoice((cb) => cb.onResult(trimmed));
      } else {
        callbacks.onPartial?.(trimmed);
      }
    };
    rec.onerror = (ev) => {
      if (voiceCallbacks !== callbacks) return;
      const code = ev.error ?? "";
      const msg =
        code === "not-allowed"
          ? "麦克风权限未开启，请用下方常用问题或打字输入"
          : code === "no-speech"
            ? "没有听到声音，请靠近手机再说一次"
            : "语音识别暂时不可用，可直接点选常用问题";
      settleVoice((cb) => cb.onError?.(msg));
    };
    rec.onend = () => {
      activeBrowserRec = null;
      if (!delivered) settleVoice((cb) => cb.onEnd?.());
    };
    activeBrowserRec = rec;
    rec.start();
    return true;
  } catch {
    activeBrowserRec = null;
    voiceCallbacks = null;
    voicePhase = "idle";
    return false;
  }
}
