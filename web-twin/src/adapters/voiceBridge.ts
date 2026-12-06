/**
 * 端侧统一语音桥接（Android 原生 TTS/STT 优先，浏览器 Web Speech API 优雅兜底）：
 * - 朗读前自动清理 Markdown 符号，保证朗读自然流畅；
 * - 无系统语音识别引擎时明确返回 unavailable，页面无缝降级为“适老大字常用语面板”。
 */

import { androidHostActions, type NativeVoiceEvent } from "./androidBridge";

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

export function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/[`#>*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isNativeTtsAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.AndroidHost?.speak === "function";
}

export function isTtsAvailable(): boolean {
  if (isNativeTtsAvailable()) return true;
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function stopSpeaking(): void {
  if (isNativeTtsAvailable()) {
    androidHostActions.stopSpeak();
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

/** 朗读一段中文文本；返回估算时长用于原生 TTS 自动恢复按钮状态。 */
export function speakText(raw: string, onEnd?: () => void): boolean {
  const clean = cleanTextForSpeech(raw);
  if (!clean) return false;

  stopSpeaking();

  if (isNativeTtsAvailable()) {
    const ok = androidHostActions.speak(clean);
    if (ok && onEnd) {
      // 原生 TTS 暂无逐句回调，按约 4.2 字/秒估算收尾以重置朗读图标
      const estMs = Math.min(25000, Math.max(2200, Math.round((clean.length / 4.2) * 1000)));
      window.setTimeout(onEnd, estMs);
    }
    return ok;
  }

  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      const utter = new SpeechSynthesisUtterance(clean);
      utter.lang = "zh-CN";
      utter.rate = 0.94;
      utter.pitch = 1.0;
      if (onEnd) {
        utter.onend = () => onEnd();
        utter.onerror = () => onEnd();
      }
      window.speechSynthesis.speak(utter);
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

export interface VoiceInputCallbacks {
  onStart?: () => void;
  onPartial?: (text: string) => void;
  onResult: (finalText: string) => void;
  onError?: (reason: string) => void;
  onEnd?: () => void;
}

let activeBrowserRec: BrowserSpeechRecognition | null = null;
let nativeVoiceCallbacks: VoiceInputCallbacks | null = null;

export function isVoiceInputAvailable(): boolean {
  if (
    typeof window !== "undefined" &&
    typeof window.AndroidHost?.startListening === "function"
  ) {
    return true;
  }
  return getBrowserSpeechRecCtor() !== null;
}

/** 供 AndroidHost 回调 `window.__HANDREHAB_BRIDGE__.onVoiceInput` 投递语音结果。 */
export function dispatchNativeVoiceEvent(ev: NativeVoiceEvent): void {
  const cb = nativeVoiceCallbacks;
  if (!cb) return;
  if (ev.state === "listening") {
    cb.onStart?.();
  } else if (ev.state === "partial" && ev.text) {
    cb.onPartial?.(ev.text);
  } else if (ev.state === "result" && ev.text) {
    cb.onResult(ev.text);
    nativeVoiceCallbacks = null;
    cb.onEnd?.();
  } else if (ev.state === "error") {
    cb.onError?.(ev.error ?? "未听清楚，请再试一次");
    nativeVoiceCallbacks = null;
    cb.onEnd?.();
  } else if (ev.state === "ended") {
    nativeVoiceCallbacks = null;
    cb.onEnd?.();
  }
}

export function stopVoiceInput(): void {
  if (
    typeof window !== "undefined" &&
    typeof window.AndroidHost?.stopListening === "function"
  ) {
    androidHostActions.stopListening();
    nativeVoiceCallbacks = null;
  }
  if (activeBrowserRec) {
    try {
      activeBrowserRec.stop();
    } catch {
      // ignore
    }
    activeBrowserRec = null;
  }
}

/** 启动一次语音识别；不可用时返回 false，由调用方降级展示常用语快捷面板。 */
export function startVoiceInput(callbacks: VoiceInputCallbacks): boolean {
  stopSpeaking();
  stopVoiceInput();

  if (
    typeof window !== "undefined" &&
    typeof window.AndroidHost?.startListening === "function"
  ) {
    nativeVoiceCallbacks = callbacks;
    if (window.__HANDREHAB_BRIDGE__) {
      window.__HANDREHAB_BRIDGE__.onVoiceInput = (eventOrJson) => {
        const parsed: NativeVoiceEvent | null =
          typeof eventOrJson === "string"
            ? (() => {
                try {
                  return JSON.parse(eventOrJson) as NativeVoiceEvent;
                } catch {
                  return null;
                }
              })()
            : eventOrJson;
        if (parsed) dispatchNativeVoiceEvent(parsed);
      };
    }
    const ok = androidHostActions.startListening();
    if (!ok) nativeVoiceCallbacks = null;
    return ok;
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

    rec.onstart = () => callbacks.onStart?.();
    rec.onresult = (ev) => {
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
        callbacks.onResult(trimmed);
      } else {
        callbacks.onPartial?.(trimmed);
      }
    };
    rec.onerror = (ev) => {
      const code = ev.error ?? "";
      const msg =
        code === "not-allowed"
          ? "麦克风权限未开启，请用下方常用问题或打字输入"
          : code === "no-speech"
            ? "没有听到声音，请靠近手机再说一次"
            : "语音识别暂时不可用，可直接点选常用问题";
      callbacks.onError?.(msg);
    };
    rec.onend = () => {
      activeBrowserRec = null;
      if (!delivered) {
        callbacks.onEnd?.();
      } else {
        callbacks.onEnd?.();
      }
    };
    activeBrowserRec = rec;
    rec.start();
    return true;
  } catch {
    activeBrowserRec = null;
    return false;
  }
}
