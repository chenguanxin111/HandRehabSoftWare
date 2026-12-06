"""Aliyun Bailian (DashScope) voice service: ASR transcription + TTS synthesis.

Bridges 16kHz mono WAV recorded on the phone to Bailian's official REST APIs:
- ASR: `qwen-audio-3.1-asr-flash` through multimodal-generation (Base64 Data URI input);
- TTS: `qwen-audio-3.1-tts-flash` through SpeechSynthesizer, which replies with a
  temporary audio URL that is downloaded server-side and streamed to the phone.

Never raises: a missing key, timeout, or HTTP error yields a typed failure so the
API layer can answer 503 and the app falls back to its offline / system voice path.
"""

from __future__ import annotations

import asyncio
import base64
import ipaddress
import logging
import re
from collections import OrderedDict
from typing import Any

import httpx

from app.config import Settings, load_settings

logger = logging.getLogger("handrehab.voice")

_ASR_PATH = "/api/v1/services/aigc/multimodal-generation/generation"
_TTS_PATH = "/api/v1/services/audio/tts/SpeechSynthesizer"

_CONTENT_TYPES = {
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
}

# 上游错误响应体只保留开头一小段用于排障，绝不记录密钥
_UPSTREAM_SNIPPET_LEN = 300
# 合成音频下载上限：600 字以内的短答远小于此值
_MAX_AUDIO_BYTES = 8 * 1024 * 1024
# 合成结果 LRU 缓存条数上限：同一句话重复播报不再调用百炼
_TTS_CACHE_MAX_ENTRIES = 128

_MD_LINK_RE = re.compile(r"!?\[([^\]]*)\]\([^)]*\)")
_HTML_TAG_RE = re.compile(r"<[^>]+>")
# 表格分隔行 | --- | --- | 与分隔线 ---
_MD_RULE_RE = re.compile(
    r"^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$", re.MULTILINE
)
# 行首列表符号：- * + • ·（后接空白或同类符号，避免误伤行首负数）、1. / 1)（后接空白）、1、
_BULLET_RE = re.compile(
    r"^\s*(?:[-*+•·](?=[\s*+•·])|\d+、|\d+[.)](?=\s|$)|[（(]\d+[)）])\s*",
    re.MULTILINE,
)
_MARKDOWN_CHARS_RE = re.compile(r"[*#>`_~|]+")
# 汉字与中文标点之间由 Markdown 清洗产生的空格应还原（否则 TTS 会出现停顿）
_CJK_GAP_RE = re.compile(
    r"(?<=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])\s+(?=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])"
)
# 两个汉字之间仅靠换行分隔（句末无标点）时读作一个逗号停顿
_CJK_LINE_BREAK_RE = re.compile(
    r"(?<=[\u4e00-\u9fff])[ \t]*\n[ \t]*(?=[\u4e00-\u9fff])"
)


def clean_text_for_speech(raw: str) -> str:
    """Strip Markdown / HTML markup so TTS reads only the spoken words."""
    text = _MD_LINK_RE.sub(r"\1", raw)
    text = _HTML_TAG_RE.sub("", text)
    text = _MD_RULE_RE.sub("", text)
    text = _BULLET_RE.sub("", text)
    text = _MARKDOWN_CHARS_RE.sub(" ", text)
    # 列表项之间原本靠换行分隔：补一个逗号，避免 TTS 把相邻两句连读
    text = _CJK_LINE_BREAK_RE.sub("，", text)
    text = re.sub(r"\s+", " ", text)
    text = _CJK_GAP_RE.sub("", text)
    return text.strip()


def _safe_audio_url(url: str) -> str | None:
    """Normalize a provider audio URL to https on a public host, or None if unsafe.

    Bailian currently returns plain `http://` OSS links, so http is accepted here but
    always upgraded before download; loopback/private targets are always rejected.
    """
    try:
        candidate = httpx.URL(url)
        host = candidate.host
    except Exception:
        return None
    if candidate.scheme not in ("http", "https") or not host or host.lower() == "localhost":
        return None
    try:
        if not ipaddress.ip_address(host).is_global:
            return None
    except ValueError:
        pass  # 普通域名（非 IP 字面量）
    return str(candidate.copy_with(scheme="https"))


def _upstream_snippet(resp: httpx.Response) -> str:
    return resp.text[:_UPSTREAM_SNIPPET_LEN].replace("\n", " ")


class DashScopeVoiceService:
    """Thin async wrapper around Bailian voice REST APIs with safe failure modes."""

    def __init__(self, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._transport = transport
        self._tts_cache: OrderedDict[
            tuple[str, str, str, int, str], tuple[bytes, str]
        ] = OrderedDict()

    @property
    def cfg(self) -> Settings:
        return load_settings()

    def _build_client(self, cfg: Settings) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            timeout=httpx.Timeout(float(cfg.voice_timeout_sec), connect=5.0),
            transport=self._transport,
        )

    @staticmethod
    def _headers(cfg: Settings) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {cfg.dashscope_api_key.strip()}",
            "Content-Type": "application/json",
        }

    async def transcribe_wav(
        self, audio_bytes: bytes
    ) -> tuple[str | None, str | None]:
        """Transcribe a 16kHz mono WAV to punctuated Chinese text.

        Returns `(text, None)` on success, or `(None, error_code)` on failure.
        """
        cfg = self.cfg
        if not cfg.voice_configured:
            return None, "not_configured"
        if not audio_bytes:
            return None, "empty_audio"

        data_uri = "data:audio/wav;base64," + base64.b64encode(audio_bytes).decode(
            "ascii"
        )
        payload = {
            "model": cfg.voice_asr_model,
            "input": {
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {"type": "input_audio", "input_audio": {"data": data_uri}}
                        ],
                    }
                ]
            },
            "parameters": {"format": "wav", "sample_rate": "16000"},
        }
        try:
            async with self._build_client(cfg) as client:
                resp = await client.post(
                    f"{cfg.dashscope_base_url}{_ASR_PATH}",
                    json=payload,
                    headers=self._headers(cfg),
                )
        except httpx.TimeoutException:
            logger.warning("Voice ASR timeout (%s)", cfg.voice_asr_model)
            return None, "timeout"
        except httpx.HTTPError as exc:
            logger.warning("Voice ASR network failure: %s", type(exc).__name__)
            return None, "network_error"
        except Exception as exc:  # pragma: no cover - defensive catch
            logger.warning("Unexpected voice ASR error: %s", type(exc).__name__)
            return None, "internal_error"

        if resp.status_code != 200:
            snippet = _upstream_snippet(resp)
            if "ASR_RESPONSE_HAVE_NO_WORDS" in snippet:
                logger.info("Voice ASR detected silence / no words")
                return None, "no_speech"
            logger.warning(
                "Voice ASR upstream %s: %s", resp.status_code, snippet
            )
            return None, "upstream_error"

        text = self._extract_transcript(resp)
        if not text:
            logger.warning("Voice ASR returned an empty transcript")
            return None, "empty_transcript"
        return text, None

    @staticmethod
    def _extract_transcript(resp: httpx.Response) -> str | None:
        try:
            data: Any = resp.json()
            text = data["output"]["text"]
        except (ValueError, KeyError, TypeError):
            return None
        return text.strip() if isinstance(text, str) else None

    async def synthesize_speech(
        self, text: str, voice: str | None = None
    ) -> tuple[bytes, str] | None:
        """Synthesize clean spoken audio, returning `(audio_bytes, content_type)`.

        Returns None when the key is missing or any step fails.
        """
        cfg = self.cfg
        if not cfg.voice_configured:
            return None
        spoken = clean_text_for_speech(text)
        if not spoken:
            return None

        audio_format = cfg.voice_tts_format if cfg.voice_tts_format in _CONTENT_TYPES else "mp3"
        voice_name = (voice or cfg.voice_tts_voice).strip()
        cache_key = (
            cfg.voice_tts_model,
            voice_name,
            audio_format,
            cfg.voice_tts_sample_rate,
            spoken,
        )
        cached = self._tts_cache.get(cache_key)
        if cached is not None:
            self._tts_cache.move_to_end(cache_key)
            return cached
        payload = {
            "model": cfg.voice_tts_model,
            "input": {
                "text": spoken,
                "voice": voice_name,
                "format": audio_format,
                "sample_rate": cfg.voice_tts_sample_rate,
            },
        }
        try:
            async with self._build_client(cfg) as client:
                resp = await client.post(
                    f"{cfg.dashscope_base_url}{_TTS_PATH}",
                    json=payload,
                    headers=self._headers(cfg),
                )
                # 百炼 QPS 突发限流时短暂退避重试一次，避免单句突然掉回系统机械音
                if resp.status_code == 429:
                    await asyncio.sleep(0.45)
                    resp = await client.post(
                        f"{cfg.dashscope_base_url}{_TTS_PATH}",
                        json=payload,
                        headers=self._headers(cfg),
                    )
                if resp.status_code != 200:
                    logger.warning(
                        "Voice TTS upstream %s: %s",
                        resp.status_code,
                        _upstream_snippet(resp),
                    )
                    return None
                raw_url = self._extract_audio_url(resp)
                if not raw_url:
                    logger.warning("Voice TTS response missing output.audio.url")
                    return None
                audio_url = _safe_audio_url(raw_url)
                if not audio_url:
                    logger.warning(
                        "Voice TTS rejected a non-public audio URL host=%s",
                        httpx.URL(raw_url).host if raw_url.startswith(("http", "https")) else "?",
                    )
                    return None
                audio_resp = await client.get(audio_url)
        except httpx.TimeoutException:
            logger.warning("Voice TTS timeout (%s)", cfg.voice_tts_model)
            return None
        except httpx.HTTPError as exc:
            logger.warning("Voice TTS network failure: %s", type(exc).__name__)
            return None
        except Exception as exc:  # pragma: no cover - defensive catch
            logger.warning("Unexpected voice TTS error: %s", type(exc).__name__)
            return None

        audio = audio_resp.content
        if audio_resp.status_code != 200 or not audio:
            logger.warning(
                "Voice TTS audio download failed: %s (%d bytes)",
                audio_resp.status_code,
                len(audio),
            )
            return None
        if len(audio) > _MAX_AUDIO_BYTES:
            logger.warning("Voice TTS audio too large: %d bytes", len(audio))
            return None
        result = (audio, _CONTENT_TYPES[audio_format])
        self._tts_cache[cache_key] = result
        self._tts_cache.move_to_end(cache_key)
        while len(self._tts_cache) > _TTS_CACHE_MAX_ENTRIES:
            self._tts_cache.popitem(last=False)
        return result

    @staticmethod
    def _extract_audio_url(resp: httpx.Response) -> str | None:
        try:
            data: Any = resp.json()
            url = data["output"]["audio"]["url"]
        except (ValueError, KeyError, TypeError):
            return None
        return url.strip() if isinstance(url, str) and url.strip() else None


voice_service = DashScopeVoiceService()
