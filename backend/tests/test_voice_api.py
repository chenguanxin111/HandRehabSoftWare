"""Tests for the Bailian voice proxy: /api/agent/asr, /api/agent/tts, and voiceMode chat."""

from __future__ import annotations

import asyncio
import base64
import json
import struct
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api import agent as agent_api
from app.agent.coach_service import RehabCoachService
from app.agent.llm_client import OpenAICompatLLMClient
from app.agent.retriever import KnowledgeRetriever
from app.agent.voice_service import DashScopeVoiceService, clean_text_for_speech
from app.config import Settings
from app.db import db
from app.main import app
from app.models.schemas import AgentChatRequest

FAKE_KEY = "unit-test-fake-dashscope-key"
PUBLIC_AUDIO_URL = "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/voice/test.mp3"
TRANSCRIPT = "早上起来手指发僵，训练前怎么热敷？"


def _wav_bytes(duration_sec: float = 0.5) -> bytes:
    """Minimal RIFF WAV: 16kHz mono 16-bit silence."""
    pcm = b"\x00\x01" * int(16000 * duration_sec)
    fmt = struct.pack("<IHHIIHH", 16, 1, 1, 16000, 32000, 2, 16)
    return (
        b"RIFF"
        + struct.pack("<I", 36 + len(pcm))
        + b"WAVEfmt "
        + fmt
        + b"data"
        + struct.pack("<I", len(pcm))
        + pcm
    )


def _b64_wav() -> str:
    return base64.b64encode(_wav_bytes()).decode("ascii")


def _use_voice_service(
    monkeypatch: pytest.MonkeyPatch, handler: Any
) -> None:
    monkeypatch.setattr(
        agent_api,
        "voice_service",
        DashScopeVoiceService(transport=httpx.MockTransport(handler)),
    )


class _VoiceApi:
    """TestClient plus every request captured by the mock Bailian transport."""

    def __init__(self, client: TestClient, requests: list[httpx.Request]) -> None:
        self.client = client
        self.requests = requests


@pytest.fixture
def voice_api(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> _VoiceApi:
    monkeypatch.setenv("DASHSCOPE_API_KEY", FAKE_KEY)
    monkeypatch.setenv("LLM_MODE", "offline_rules")
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path.endswith("/SpeechSynthesizer"):
            return httpx.Response(200, json={"output": {"audio": {"url": PUBLIC_AUDIO_URL}}})
        if request.url.path.endswith("/generation"):
            return httpx.Response(200, json={"output": {"text": TRANSCRIPT}})
        # Audio download of the provider URL
        return httpx.Response(200, content=b"ID3-fake-mp3-audio")

    _use_voice_service(monkeypatch, handler)
    db.set_db_path(tmp_path / "voice_api_test.db")
    db.init_db()
    return _VoiceApi(TestClient(app), requests)


def test_asr_transcribes_wav_via_bailian(voice_api: _VoiceApi) -> None:
    # multipart/form-data (WAV file)
    res = voice_api.client.post(
        "/api/agent/asr",
        files={"file": ("speech.wav", _wav_bytes(), "audio/wav")},
    )
    assert res.status_code == 200
    body = res.json()
    assert body == {
        "text": TRANSCRIPT,
        "model": "qwen-audio-3.1-asr-flash",
        "fallback": False,
    }

    # JSON base64 variant
    res_json = voice_api.client.post("/api/agent/asr", json={"audioBase64": _b64_wav()})
    assert res_json.status_code == 200
    assert res_json.json()["text"] == TRANSCRIPT

    # Any multipart field name carrying the WAV file is accepted
    res_field = voice_api.client.post(
        "/api/agent/asr", files={"audio": ("speech.wav", _wav_bytes(), "audio/wav")}
    )
    assert res_field.status_code == 200
    # multipart without a file part
    assert (
        voice_api.client.post(
            "/api/agent/asr", files={"file": ("empty.wav", b"", "audio/wav")}
        ).status_code
        == 400
    )

    assert len(voice_api.requests) == 3
    for req in voice_api.requests:
        assert req.method == "POST"
        assert req.url.path == "/api/v1/services/aigc/multimodal-generation/generation"
        assert req.headers["authorization"] == f"Bearer {FAKE_KEY}"
        payload = json.loads(req.content)
        assert payload["model"] == "qwen-audio-3.1-asr-flash"
        assert payload["parameters"] == {"format": "wav", "sample_rate": "16000"}
        audio = payload["input"]["messages"][-1]["content"][0]
        assert audio["type"] == "input_audio"
        assert audio["input_audio"]["data"].startswith("data:audio/wav;base64,UklGR")


def test_asr_rejects_bad_requests_before_calling_bailian(voice_api: _VoiceApi) -> None:
    assert voice_api.client.post("/api/agent/asr", content=b"raw").status_code == 415
    assert voice_api.client.post("/api/agent/asr", data={"x": "1"}).status_code == 415
    assert voice_api.client.post("/api/agent/asr", json={"nope": 1}).status_code == 400
    assert (
        voice_api.client.post("/api/agent/asr", json={"audioBase64": "!!!!"}).status_code
        == 400
    )
    assert (
        voice_api.client.post(
            "/api/agent/asr",
            headers={"content-length": str(5 * 1024 * 1024)},
            json={"audioBase64": _b64_wav()},
        ).status_code
        == 413
    )
    assert voice_api.requests == []


def test_asr_returns_503_with_stable_codes(
    monkeypatch: pytest.MonkeyPatch, voice_api: _VoiceApi
) -> None:
    wav = {"audioBase64": _b64_wav()}

    # Key missing -> 503 asr_not_configured, upstream never called
    monkeypatch.delenv("DASHSCOPE_API_KEY")
    res = voice_api.client.post("/api/agent/asr", json=wav)
    assert res.status_code == 503
    assert res.json()["code"] == "asr_not_configured"
    assert FAKE_KEY not in res.text
    assert voice_api.requests == []

    # Upstream HTTP error -> 503 asr_upstream_error
    monkeypatch.setenv("DASHSCOPE_API_KEY", FAKE_KEY)

    def failing(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"code": "InvalidParameter", "message": "bad audio"})

    _use_voice_service(monkeypatch, failing)
    res = voice_api.client.post("/api/agent/asr", json=wav)
    assert res.status_code == 503
    assert res.json()["code"] == "asr_upstream_error"

    # Bailian silent audio error -> 503 asr_no_speech
    def silent_audio(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400,
            json={"code": "CLIENT_ERROR", "message": "ASR_RESPONSE_HAVE_NO_WORDS"},
        )

    _use_voice_service(monkeypatch, silent_audio)
    res = voice_api.client.post("/api/agent/asr", json=wav)
    assert res.status_code == 503
    assert res.json()["code"] == "asr_no_speech"
    assert res.json()["message"] == "没有识别到您说的话哦"

    # Timeout -> 503 asr_timeout
    def timeouting(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    _use_voice_service(monkeypatch, timeouting)
    res = voice_api.client.post("/api/agent/asr", json=wav)
    assert res.status_code == 503
    assert res.json()["code"] == "asr_timeout"


def test_tts_streams_audio_and_strips_markdown(voice_api: _VoiceApi) -> None:
    res = voice_api.client.post(
        "/api/agent/tts",
        json={
            "text": (
                "## 热敷建议\n1. **温水** 40°C 泡 10 分钟\n- [详细说明](https://example.com/x)"
                "\n> 注意别烫伤"
            ),
            "voice": "longyue_v3.1",
        },
    )
    assert res.status_code == 200
    assert res.content == b"ID3-fake-mp3-audio"
    assert res.headers["content-type"].startswith("audio/mpeg")
    assert res.headers["x-voice-model"] == "qwen-audio-3.1-tts-flash"

    synth, download = voice_api.requests
    assert synth.method == "POST"
    assert synth.url.path == "/api/v1/services/audio/tts/SpeechSynthesizer"
    assert synth.headers["authorization"] == f"Bearer {FAKE_KEY}"
    body = json.loads(synth.content)
    assert body["model"] == "qwen-audio-3.1-tts-flash"
    assert body["input"]["voice"] == "longyue_v3.1"
    assert body["input"]["format"] == "mp3"
    assert body["input"]["text"] == "热敷建议，温水 40°C 泡 10 分钟，详细说明，注意别烫伤"
    # Provider audio is downloaded without forwarding the Bailian key
    assert download.method == "GET"
    assert str(download.url) == PUBLIC_AUDIO_URL
    assert "authorization" not in download.headers


def test_tts_upgrades_plain_http_provider_link_to_https(
    monkeypatch: pytest.MonkeyPatch, voice_api: _VoiceApi
) -> None:
    # 百炼实际返回的是明文 http 的 OSS 地址：必须升级为 https 再下载
    requests: list[httpx.Request] = []

    def http_link(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.method == "POST":
            return httpx.Response(
                200,
                json={
                    "output": {
                        "audio": {
                            "url": "http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/a.mp3"
                        }
                    }
                },
            )
        return httpx.Response(200, content=b"ID3-fake-mp3-audio")

    _use_voice_service(monkeypatch, http_link)
    res = voice_api.client.post("/api/agent/tts", json={"text": "慢慢握紧"})
    assert res.status_code == 200
    assert res.content == b"ID3-fake-mp3-audio"
    download = requests[-1]
    assert download.method == "GET"
    assert str(download.url) == (
        "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/a.mp3"
    )


def test_tts_returns_503_to_trigger_system_tts_fallback(
    monkeypatch: pytest.MonkeyPatch, voice_api: _VoiceApi
) -> None:
    payload = {"text": "慢慢握紧，保持一秒，再完全张开。"}

    # Key missing -> 503 tts_not_configured
    monkeypatch.delenv("DASHSCOPE_API_KEY")
    res = voice_api.client.post("/api/agent/tts", json=payload)
    assert res.status_code == 503
    assert res.json()["code"] == "tts_not_configured"
    assert FAKE_KEY not in res.text
    assert voice_api.requests == []

    monkeypatch.setenv("DASHSCOPE_API_KEY", FAKE_KEY)
    for unsafe_url in (
        "http://127.0.0.1:8000/secret.mp3",
        "https://10.0.0.5/a.mp3",
        "http://localhost:8000/x.mp3",
        "ftp://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/a.mp3",
    ):
        fetched: list[httpx.Request] = []

        def private_audio(request: httpx.Request) -> httpx.Response:
            fetched.append(request)
            return httpx.Response(200, json={"output": {"audio": {"url": unsafe_url}}})

        _use_voice_service(monkeypatch, private_audio)
        res = voice_api.client.post("/api/agent/tts", json=payload)
        assert res.status_code == 503
        assert res.json()["code"] == "tts_failed"
        # Only the synthesis call happened; the private address was never fetched
        assert len(fetched) == 1

    def upstream_error(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, text="engine error")

    _use_voice_service(monkeypatch, upstream_error)
    assert voice_api.client.post("/api/agent/tts", json=payload).status_code == 503


def test_clean_text_for_speech() -> None:
    raw = (
        "# 标题\n**第一步**：`握拳` 10 次。\n"
        "| 动作 | 次数 |\n| --- | --- |\n| 握拳 | 10 |\n"
        "- [热敷说明](https://x.y/z)\n* 休息 <b>一下</b>\n"
    )
    assert clean_text_for_speech(raw) == "标题，第一步：握拳 10 次。动作次数握拳 10 热敷说明，休息一下"
    # Decimals, ranges and units survive untouched
    assert (
        clean_text_for_speech("1.5 厘米，40°C，10-15 分钟，约 60°")
        == "1.5 厘米，40°C，10-15 分钟，约 60°"
    )


def test_health_reports_voice_status_without_leaking_key(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    db.set_db_path(tmp_path / "health_voice_test.db")
    db.init_db()
    with TestClient(app) as client:
        monkeypatch.setenv("DASHSCOPE_API_KEY", FAKE_KEY)
        body = client.get("/health").json()
        assert body["voiceConfigured"] is True
        assert body["voiceAsrModel"] == "qwen-audio-3.1-asr-flash"
        assert body["voiceTtsModel"] == "qwen-audio-3.1-tts-flash"
        assert body["voiceTtsVoice"] == "longanlingxin_v3.1"
        assert FAKE_KEY not in str(body)

        monkeypatch.setenv("DASHSCOPE_API_KEY", "your_dashscope_api_key_here")
        assert client.get("/health").json()["voiceConfigured"] is False


def test_chat_stream_emits_sse_deltas_and_persists_thread(
    voice_api: _VoiceApi,
) -> None:
    res = voice_api.client.post(
        "/api/agent/chat/stream",
        json={
            "userId": "stream_user",
            "handedness": "right",
            "message": "早上起来手指晨僵怎么放松？",
            "voiceMode": True,
        },
    )
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("text/event-stream")
    assert res.headers.get("x-accel-buffering") == "no"

    deltas: list[str] = []
    done_payload: dict[str, Any] | None = None
    event_name = ""
    for line in res.text.splitlines():
        if line.startswith("event: "):
            event_name = line[7:].strip()
        elif line.startswith("data: "):
            data = json.loads(line[6:])
            if event_name == "delta":
                deltas.append(data["delta"])
            elif event_name == "done":
                done_payload = data

    assert deltas
    assert done_payload is not None
    assert done_payload["threadId"]
    assert done_payload["reply"] == "".join(deltas)
    assert done_payload["guideCard"] is None
    assert done_payload["card"]["kind"] == "knowledge"
    assert "咨询" in done_payload["reply"]
    thread = voice_api.client.get(f"/api/agent/threads/{done_payload['threadId']}")
    assert thread.status_code == 200
    assert len(thread.json()["messages"]) == 2


class _CapturingLLMClient(OpenAICompatLLMClient):
    """Fake LLM client that records prompts/kwargs and returns a canned reply."""

    def __init__(self, reply: str = "好的，慢慢来。") -> None:
        super().__init__(Settings(llm_api_key="test-fake-key-for-unit-test-only"))
        self.calls: list[tuple[list[dict[str, str]], dict[str, Any]]] = []
        self._reply = reply

    async def chat_text(
        self, messages: list[dict[str, str]], **kwargs: Any
    ) -> str | None:
        self.calls.append((messages, kwargs))
        return self._reply


def test_voice_mode_constrains_llm_reply_and_offline_fallback() -> None:
    client = _CapturingLLMClient()
    service = RehabCoachService(kb=KnowledgeRetriever(), client=client)

    voice_req = AgentChatRequest(
        message="我无名指怎么弯不过去", handedness="left", voiceMode=True
    )
    text_req = AgentChatRequest(message="我无名指怎么弯不过去", handedness="left")

    voice_resp = asyncio.run(service.chat(voice_req))
    text_resp = asyncio.run(service.chat(text_req))

    assert voice_resp.reply == "好的，慢慢来。"
    assert text_resp.reply == "好的，慢慢来。"
    (voice_msgs, voice_kwargs), (text_msgs, text_kwargs) = client.calls
    voice_system = voice_msgs[0]["content"]
    text_system = text_msgs[0]["content"]
    assert "50~90 字的口语化短句" in voice_system
    assert "不要使用表格、编号列表、Markdown 符号" in voice_system
    assert voice_kwargs["max_tokens"] == 280
    assert "120-260字" in text_system
    assert "50~90 字" not in text_system
    assert text_kwargs["max_tokens"] == 2048


def test_voice_mode_offline_reply_is_short_and_spoken() -> None:
    offline = RehabCoachService(
        kb=KnowledgeRetriever(),
        client=OpenAICompatLLMClient(Settings(llm_api_key="")),
    )
    message = "早上起来手指晨僵怎么热敷缓解？"
    spoken = asyncio.run(
        offline.chat(
            AgentChatRequest(message=message, handedness="right", voiceMode=True)
        )
    ).reply
    written = asyncio.run(
        offline.chat(AgentChatRequest(message=message, handedness="right"))
    ).reply

    assert len(spoken) < len(written)
    assert len(spoken) <= 200
    assert not any(ch in spoken for ch in "*#`>|")
    assert spoken.endswith("以上仅供参考，不能替代医生诊断。")
    # Safety guidance still leads the spoken reply
    pain = asyncio.run(
        offline.chat(
            AgentChatRequest(
                message="训练时有点疼", handedness="right", voiceMode=True
            )
        )
    ).reply
    assert pain.startswith("请先停止练习") and "就医" in pain


def test_voice_mode_accepted_over_http(voice_api: _VoiceApi) -> None:
    res = voice_api.client.post(
        "/api/agent/chat",
        json={
            "userId": "user_voice",
            "handedness": "left",
            "message": "我无名指怎么弯不过去",
            "voiceMode": True,
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["threadId"]
    assert body["generatedBy"] == "offline_rules"
    assert body["reply"].endswith("以上仅供参考，不能替代医生诊断。")
