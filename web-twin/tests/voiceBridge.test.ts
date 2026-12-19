import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_SERVER_URL,
  loadServerUrl,
  normalizeServerUrl,
  saveServerUrl,
  USB_DEBUG_SERVER_URL,
} from "../src/adapters/backendClient";
import {
  cancelVoiceInput,
  cleanTextForSpeech,
  clearTtsCache,
  createStreamingSpeaker,
  finishVoiceInput,
  isSpeaking,
  popStreamSentences,
  setCloudTtsAvailable,
  speakLocalText,
  speakText,
  startVoiceInput,
  stopSpeaking,
  subscribeSpeaking,
} from "../src/adapters/voiceBridge";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

/** 最小 <audio> 替身：记录 play() 调用，由测试手动触发 onended。 */
class FakeAudio {
  static instances: FakeAudio[] = [];
  src: string;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  played = 0;
  constructor(src: string) {
    this.src = src;
    FakeAudio.instances.push(this);
  }
  play() {
    this.played += 1;
    return Promise.resolve();
  }
  pause() {}
  load() {}
}

type HostMocks = {
  speak: ReturnType<typeof vi.fn>;
  stopSpeak: ReturnType<typeof vi.fn>;
  startAudioRecord: ReturnType<typeof vi.fn>;
  stopAudioRecord: ReturnType<typeof vi.fn>;
  cancelAudioRecord: ReturnType<typeof vi.fn>;
};

function installHost(startStatus: string = "ok"): HostMocks {
  const host: HostMocks = {
    speak: vi.fn(() => true),
    stopSpeak: vi.fn(),
    startAudioRecord: vi.fn(() => startStatus),
    stopAudioRecord: vi.fn(() => "ok"),
    cancelAudioRecord: vi.fn(() => "ok"),
  };
  vi.stubGlobal("AndroidHost", host);
  return host;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function voiceCallbacks() {
  return {
    onStart: vi.fn(),
    onPartial: vi.fn(),
    onLevel: vi.fn(),
    onTranscribing: vi.fn(),
    onResult: vi.fn(),
    onError: vi.fn(),
    onEnd: vi.fn(),
  };
}

function bridge() {
  const b = window.__HANDREHAB_BRIDGE__;
  if (!b) throw new Error("voice bridge hooks were not installed");
  return b;
}

describe("cleanTextForSpeech", () => {
  it("strips markdown, links, bullets and rules but keeps numbers and units", () => {
    expect(
      cleanTextForSpeech(
        "## 热敷建议\n1. **温水** 40°C 泡 10 分钟\n- [详细说明](https://example.com/x)\n> 注意别烫伤"
      )
    ).toBe("热敷建议，温水 40°C 泡 10 分钟，详细说明，注意别烫伤");
    expect(cleanTextForSpeech("| 动作 | 次数 |\n| --- | --- |\n| 握拳 | 10 |")).toBe(
      "动作次数握拳 10"
    );
    expect(cleanTextForSpeech("标题\n---\n1.5 厘米，-5° 别动")).toBe("标题 1.5 厘米，-5° 别动");
    expect(cleanTextForSpeech("   ")).toBe("");
  });
});

describe("server url migration", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", new MemoryStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("defaults to the cloud server and normalises trailing slashes", () => {
    expect(DEFAULT_SERVER_URL).toBe("https://134.175.40.66:8443/handrehab");
    expect(loadServerUrl()).toBe(DEFAULT_SERVER_URL);
    expect(normalizeServerUrl(DEFAULT_SERVER_URL + "///")).toBe(DEFAULT_SERVER_URL);
  });

  it("upgrades legacy cached defaults when there is no explicit override", () => {
    for (const legacy of [USB_DEBUG_SERVER_URL, "http://134.175.40.66:8090", "http://134.175.40.66/handrehab"]) {
      localStorage.setItem("handrehab2027.server_url.v1", legacy);
      expect(loadServerUrl()).toBe(DEFAULT_SERVER_URL);
    }
  });

  it("respects an address the user explicitly saved", () => {
    expect(saveServerUrl(USB_DEBUG_SERVER_URL)).toBe(USB_DEBUG_SERVER_URL);
    expect(loadServerUrl()).toBe(USB_DEBUG_SERVER_URL);
    expect(saveServerUrl("192.168.1.8:8000/")).toBe("http://192.168.1.8:8000");
    expect(loadServerUrl()).toBe("http://192.168.1.8:8000");
  });

  it("clears the explicit override once the default is saved again", () => {
    saveServerUrl(USB_DEBUG_SERVER_URL);
    saveServerUrl(DEFAULT_SERVER_URL);
    expect(localStorage.getItem("handrehab2027.server_url.custom.v1")).toBeNull();
    localStorage.setItem("handrehab2027.server_url.v1", USB_DEBUG_SERVER_URL);
    expect(loadServerUrl()).toBe(DEFAULT_SERVER_URL);
  });
});

describe("voiceBridge TTS", () => {
  let host: HostMocks;

  beforeEach(() => {
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("localStorage", new MemoryStorage());
    FakeAudio.instances = [];
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    setCloudTtsAvailable(false);
    clearTtsCache();
    host = installHost();
  });

  afterEach(() => {
    stopSpeaking();
    cancelVoiceInput();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("speaks cleaned text through the system TTS and resets on the native done event", () => {
    const onEnd = vi.fn();
    const states: boolean[] = [];
    subscribeSpeaking((next) => states.push(next));

    expect(speakText("**慢慢握紧**，保持一秒。", onEnd)).toBe(true);
    expect(host.speak).toHaveBeenCalledWith("慢慢握紧，保持一秒。");
    expect(isSpeaking()).toBe(true);

    bridge().onTtsState("start");
    bridge().onTtsState("done");
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(isSpeaking()).toBe(false);
    expect(states).toEqual([true, false]);

    // 迟到或重复的原生回调不会再次触发结束
    bridge().onTtsState("done");
    bridge().onTtsState("error");
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("ending a new utterance interrupts the previous one exactly once", () => {
    const first = vi.fn();
    const second = vi.fn();
    speakText("第一句", first);
    const stopsBefore = host.stopSpeak.mock.calls.length;
    speakText("第二句", second);
    // 新播报先打断上一句（每次 speak 都会先清场，再排队新句）
    expect(host.stopSpeak.mock.calls.length).toBe(stopsBefore + 1);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    bridge().onTtsState("done");
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledTimes(1);
  });

  it("stopSpeaking stops native playback and notifies the caller", () => {
    const onEnd = vi.fn();
    speakLocalText("你好", onEnd);
    const stopsBefore = host.stopSpeak.mock.calls.length;
    stopSpeaking();
    expect(host.stopSpeak.mock.calls.length).toBe(stopsBefore + 1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(isSpeaking()).toBe(false);
  });

  it("reports failure when the native engine rejects the utterance", () => {
    host.speak.mockReturnValue(false);
    const onEnd = vi.fn();
    expect(speakText("你好", onEnd)).toBe(false);
    expect(onEnd).not.toHaveBeenCalled();
    expect(isSpeaking()).toBe(false);
  });

  it("resets by itself when the native side never reports completion", () => {
    vi.useFakeTimers();
    const onEnd = vi.fn();
    speakText("慢慢握紧", onEnd);
    // 4 字约 1 秒：兜底时长 = 2200ms * 1.5 + 3000ms
    vi.advanceTimersByTime(6299);
    expect(onEnd).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(isSpeaking()).toBe(false);
  });

  it("plays cloud audio first when the backend voice service is available", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(new Blob([new Uint8Array([1, 2, 3])]), {
        status: 200,
        headers: { "Content-Type": "audio/mpeg" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    setCloudTtsAvailable(true);
    const onEnd = vi.fn();

    expect(speakText("慢慢握紧", onEnd)).toBe(true);
    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(1));
    expect(host.speak).not.toHaveBeenCalled();
    expect(FakeAudio.instances[0].played).toBe(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DEFAULT_SERVER_URL}/api/agent/tts`);
    expect(JSON.parse(String(init?.body))).toEqual({ text: "慢慢握紧" });

    FakeAudio.instances[0].onended?.();
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(isSpeaking()).toBe(false);
  });

  it("switches to system TTS when cloud TTS answers 503, then backs off", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(503, { code: "tts_not_configured" }));
    vi.stubGlobal("fetch", fetchMock);
    setCloudTtsAvailable(true);
    const onEnd = vi.fn();

    speakText("慢慢握紧", onEnd);
    await vi.waitFor(() => expect(host.speak).toHaveBeenCalledWith("慢慢握紧"));
    expect(isSpeaking()).toBe(true);
    bridge().onTtsState("done");
    expect(onEnd).toHaveBeenCalledTimes(1);

    // 退避期内不再请求云端，直接走系统 TTS
    speakText("再张开", vi.fn());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(host.speak).toHaveBeenLastCalledWith("再张开");
  });

  it("never calls the cloud when the backend reports voice unavailable", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    setCloudTtsAvailable(false);
    speakLocalText("走端侧", vi.fn());
    speakText("不联网", vi.fn());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(host.speak).toHaveBeenNthCalledWith(1, "走端侧");
    expect(host.speak).toHaveBeenNthCalledWith(2, "不联网");
  });

  it("ignores a cloud response that arrives after the utterance was stopped", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    vi.stubGlobal("fetch", async () =>
      new Response(new Blob([new Uint8Array([1])]), { status: 200 })
    );
    setCloudTtsAvailable(true);
    const onEnd = vi.fn();
    speakText("被打断的一句", onEnd);
    stopSpeaking();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(FakeAudio.instances).toHaveLength(0);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("slices streamed sentences and prefetches cloud TTS serially without bursting QPS", async () => {
    const [s1, rest1] = popStreamSentences("早上起来手指发僵先用温水泡手十分钟。再慢慢张开");
    expect(s1).toEqual(["早上起来手指发僵先用温水泡手十分钟。"]);
    expect(rest1).toBe("再慢慢张开");

    vi.stubGlobal("Audio", FakeAudio);
    const ttsTexts: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const body = JSON.parse(String(init?.body)) as { text: string };
      ttsTexts.push(body.text);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return new Response(new Blob([new Uint8Array([1, 2])]), {
        status: 200,
        headers: { "Content-Type": "audio/mpeg" },
      });
    });
    setCloudTtsAvailable(true);

    const onAudioStart = vi.fn();
    const onAllDone = vi.fn();
    const speaker = createStreamingSpeaker({ onAudioStart, onAllDone });
    speaker.pushDelta("早上起来手指发僵先用温水泡手十分钟。");
    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(1));
    await vi.waitFor(() => expect(onAudioStart).toHaveBeenCalledTimes(1));
    speaker.pushDelta("然后慢慢张开五指保持一秒再轻柔握拢，右手注意放稳前臂不要耸肩代偿。");
    speaker.finish();

    // 同一时刻最多 1 个 TTS 请求在飞（绝不触发 429 限流）
    await vi.waitFor(() => expect(ttsTexts).toHaveLength(2));
    expect(maxInFlight).toBe(1);
    FakeAudio.instances[0].onended?.();
    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(2));
    FakeAudio.instances[1].onended?.();
    await vi.waitFor(() => expect(onAllDone).toHaveBeenCalledTimes(1));
    expect(onAudioStart).toHaveBeenCalledTimes(1);
    expect(isSpeaking()).toBe(false);
  });
});

describe("voiceBridge ASR", () => {
  let host: HostMocks;

  beforeEach(() => {
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    setCloudTtsAvailable(false);
    host = installHost();
  });

  afterEach(() => {
    stopSpeaking();
    cancelVoiceInput();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("runs native recording -> cloud ASR -> onResult", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse(200, { text: "  早上手指发僵怎么办？ ", model: "asr-test" })
    );
    vi.stubGlobal("fetch", fetchMock);
    const callbacks = voiceCallbacks();

    expect(startVoiceInput(callbacks)).toBe(true);
    expect(host.startAudioRecord).toHaveBeenCalledTimes(1);
    expect(callbacks.onStart).not.toHaveBeenCalled();

    bridge().onAudioRecordStarted();
    expect(callbacks.onStart).toHaveBeenCalledTimes(1);
    bridge().onAudioRms(0.12);
    bridge().onAudioRms("0.3");
    expect(callbacks.onLevel.mock.calls).toEqual([[0.12], [0.3]]);

    finishVoiceInput();
    expect(host.stopAudioRecord).toHaveBeenCalledTimes(1);

    bridge().onAudioRecorded("UklGRw==");
    expect(callbacks.onTranscribing).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(callbacks.onResult).toHaveBeenCalledWith("早上手指发僵怎么办？")
    );
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DEFAULT_SERVER_URL}/api/agent/asr`);
    expect(JSON.parse(String(init?.body))).toEqual({ audioBase64: "UklGRw==" });
    expect(callbacks.onError).not.toHaveBeenCalled();
  });

  it("reports a friendly error when the cloud ASR is not configured", async () => {
    vi.stubGlobal("fetch", async () =>
      jsonResponse(503, { code: "asr_not_configured", message: "云端语音识别尚未配置" })
    );
    const callbacks = voiceCallbacks();
    startVoiceInput(callbacks);
    bridge().onAudioRecordStarted();
    bridge().onAudioRecorded("UklGRw==");
    await vi.waitFor(() => expect(callbacks.onError).toHaveBeenCalledTimes(1));
    expect(callbacks.onError).toHaveBeenCalledWith("云端语音识别尚未配置");
    expect(callbacks.onResult).not.toHaveBeenCalled();
  });

  it("passes the permission prompt through to onAudioRecordStarted", () => {
    host = installHost("pending_permission");
    const callbacks = voiceCallbacks();
    expect(startVoiceInput(callbacks)).toBe(true);
    expect(callbacks.onStart).not.toHaveBeenCalled();
    bridge().onAudioRecordStarted();
    expect(callbacks.onStart).toHaveBeenCalledTimes(1);
  });

  it("returns false when the native recorder is busy", () => {
    host = installHost("busy");
    expect(startVoiceInput(voiceCallbacks())).toBe(false);
  });

  it("cancelling drops the recording and releases a microphone that starts late", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const callbacks = voiceCallbacks();
    startVoiceInput(callbacks);
    cancelVoiceInput();
    expect(host.cancelAudioRecord).toHaveBeenCalledTimes(1);

    // 麦克风在页面取消后才就绪：立即再次释放，且录音结果全部丢弃
    bridge().onAudioRecordStarted();
    expect(host.cancelAudioRecord).toHaveBeenCalledTimes(2);
    expect(callbacks.onStart).not.toHaveBeenCalled();
    bridge().onAudioRecorded("UklGRw==");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(callbacks.onResult).not.toHaveBeenCalled();
  });

  it("forgets a session that is cancelled while transcribing", async () => {
    let resolveFetch: ((resp: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      () => new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      })
    );
    const callbacks = voiceCallbacks();
    startVoiceInput(callbacks);
    bridge().onAudioRecordStarted();
    bridge().onAudioRecorded("UklGRw==");
    cancelVoiceInput();
    resolveFetch?.(jsonResponse(200, { text: "迟到的结果" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(callbacks.onResult).not.toHaveBeenCalled();
  });

  it("routes silent cloud ASR responses to onNoSpeech instead of onError", async () => {
    vi.stubGlobal("fetch", async () =>
      jsonResponse(503, { code: "asr_no_speech", message: "没有识别到您说的话哦" })
    );
    const onNoSpeech = vi.fn();
    const callbacks = { ...voiceCallbacks(), onNoSpeech };
    startVoiceInput(callbacks);
    bridge().onAudioRecordStarted();
    bridge().onAudioRecorded("UklGRw==");
    await vi.waitFor(() => expect(onNoSpeech).toHaveBeenCalledTimes(1));
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onResult).not.toHaveBeenCalled();
  });

  it("surfaces a denied microphone permission as a friendly error", () => {
    const callbacks = voiceCallbacks();
    startVoiceInput(callbacks);
    bridge().onAudioRecordError("permission_denied");
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(callbacks.onError.mock.calls[0][0]).toContain("麦克风权限");
  });
});
