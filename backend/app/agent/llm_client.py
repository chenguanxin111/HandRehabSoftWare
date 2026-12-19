"""OpenAI-compatible async LLM client with primary/fallback failover and non-thinking enforcement.

Supports primary `LongCat-2.6-Flash-Preview` (via `https://api.longcat.chat/openai/v1`)
or Aliyun DashScope with automatic fallback to official DeepSeek (`deepseek-flash`),
or any OpenAI-compatible gateway. Secrets are never hardcoded or logged. Any failure across
all configured endpoints returns None so callers degrade cleanly to offline rules.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from typing import Any, AsyncIterator

from openai import (
    APIConnectionError,
    APIError,
    APITimeoutError,
    AsyncOpenAI,
    BadRequestError,
)

from app.config import Settings, _is_real_secret, load_settings

logger = logging.getLogger("handrehab.llm")

_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)
_THINK_TAG_RE = re.compile(r"<think>.*?</think>\s*", re.DOTALL)


def _strip_think_tags(text: str) -> str:
    """Remove any accidental <think>...</think> blocks emitted by hybrid models."""
    return _THINK_TAG_RE.sub("", text).strip()


def extract_json_object(raw_text: str) -> dict[str, Any] | None:
    """Extract a top-level JSON object from plain JSON or fenced markdown output."""
    text = _strip_think_tags(raw_text)
    if not text:
        return None
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    fenced = _JSON_FENCE_RE.search(text)
    if fenced:
        try:
            parsed = json.loads(fenced.group(1))
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass

    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        try:
            parsed = json.loads(text[start : end + 1])
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            return None
    return None


@dataclass(frozen=True)
class _LLMEndpoint:
    provider: str
    base_url: str
    model: str
    api_key: str
    enable_thinking: bool
    timeout_sec: int


def _ordered_endpoints(cfg: Settings) -> list[_LLMEndpoint]:
    """Build ordered [primary, fallback] endpoints from Settings."""
    if cfg.llm_mode.strip().lower() != "openai_compat":
        return []

    endpoints: list[_LLMEndpoint] = []
    primary_key = cfg.effective_primary_llm_api_key
    if _is_real_secret(primary_key) and cfg.llm_base_url.strip() and cfg.llm_model.strip():
        endpoints.append(
            _LLMEndpoint(
                provider=cfg.llm_provider.strip() or "primary",
                base_url=cfg.llm_base_url.strip(),
                model=cfg.llm_model.strip(),
                api_key=primary_key,
                enable_thinking=cfg.llm_enable_thinking,
                timeout_sec=cfg.llm_timeout_sec,
            )
        )

    fb_key = cfg.llm_fallback_api_key.strip()
    if (
        _is_real_secret(fb_key)
        and cfg.llm_fallback_base_url.strip()
        and cfg.llm_fallback_model.strip()
    ):
        endpoints.append(
            _LLMEndpoint(
                provider=cfg.llm_fallback_provider.strip() or "fallback",
                base_url=cfg.llm_fallback_base_url.strip(),
                model=cfg.llm_fallback_model.strip(),
                api_key=fb_key,
                enable_thinking=cfg.llm_enable_thinking,
                timeout_sec=cfg.llm_timeout_sec,
            )
        )
    return endpoints


def _build_extra_body(ep: _LLMEndpoint) -> dict[str, Any] | None:
    """Return provider-specific extra_body to enforce non-thinking mode."""
    if ep.enable_thinking:
        return None
    prov = ep.provider.strip().lower()
    if prov in {"dashscope", "aliyun", "bailian"}:
        return {"enable_thinking": False}
    if prov in {"deepseek", "longcat"}:
        return {"thinking": {"type": "disabled"}}
    return None


class OpenAICompatLLMClient:
    """Thin async wrapper around `openai.AsyncOpenAI` with automatic fallback."""

    def __init__(self, cfg: Settings | None = None) -> None:
        self._override_cfg = cfg
        self._active_provider: str | None = None
        self._active_model: str | None = None

    @property
    def cfg(self) -> Settings:
        return self._override_cfg if self._override_cfg is not None else load_settings()

    @property
    def is_configured(self) -> bool:
        return self.cfg.llm_configured

    @property
    def model_name(self) -> str:
        return self._active_model or self.cfg.llm_model

    @property
    def provider_name(self) -> str:
        return self._active_provider or self.cfg.llm_provider

    def _build_client(self, ep: _LLMEndpoint, *, min_timeout: float = 0.0) -> AsyncOpenAI:
        return AsyncOpenAI(
            api_key=ep.api_key,
            base_url=ep.base_url,
            timeout=max(min_timeout, float(ep.timeout_sec)),
            max_retries=0,
        )

    def _mark_active(self, ep: _LLMEndpoint) -> None:
        self._active_provider = ep.provider
        self._active_model = ep.model

    async def _create_with_compat(
        self,
        client: AsyncOpenAI,
        ep: _LLMEndpoint,
        kwargs: dict[str, Any],
    ) -> Any:
        """Call chat.completions.create, retrying without extra_body/response_format on 400."""
        extra_body = _build_extra_body(ep)
        try:
            call_kwargs = dict(kwargs)
            if extra_body is not None:
                call_kwargs["extra_body"] = extra_body
            return await client.chat.completions.create(**call_kwargs)
        except BadRequestError:
            # Retry once without extra_body/response_format in case gateway rejects optional params
            fallback_kwargs = {
                k: v for k, v in kwargs.items() if k != "response_format"
            }
            if extra_body is None and fallback_kwargs == kwargs:
                raise
            return await client.chat.completions.create(**fallback_kwargs)

    async def chat_text(
        self,
        messages: list[dict[str, str]],
        *,
        temperature: float | None = None,
        max_tokens: int = 2048,
    ) -> str | None:
        """Send chat completion across [primary, fallback] and return trimmed text or None."""
        cfg = self.cfg
        endpoints = _ordered_endpoints(cfg)
        if not endpoints:
            return None

        temp = cfg.llm_temperature if temperature is None else temperature
        for ep in endpoints:
            client = self._build_client(ep, min_timeout=20.0)
            try:
                resp = await self._create_with_compat(
                    client,
                    ep,
                    {
                        "model": ep.model,
                        "messages": messages,
                        "temperature": temp,
                        "max_tokens": max_tokens,
                    },
                )
                choice = resp.choices[0] if resp.choices else None
                content = choice.message.content if choice and choice.message else None
                if content:
                    cleaned = _strip_think_tags(content)
                    if cleaned:
                        self._mark_active(ep)
                        return cleaned
            except (APITimeoutError, APIConnectionError, APIError) as exc:
                logger.warning(
                    "LLM chat_text failed (%s/%s): %s",
                    ep.provider,
                    ep.model,
                    type(exc).__name__,
                )
            except Exception as exc:  # pragma: no cover - defensive catch
                logger.warning(
                    "Unexpected LLM error (%s/%s): %s",
                    ep.provider,
                    ep.model,
                    type(exc).__name__,
                )
            finally:
                await client.close()
        return None

    async def chat_text_stream(
        self,
        messages: list[dict[str, str]],
        *,
        temperature: float | None = None,
        max_tokens: int = 2048,
    ) -> AsyncIterator[str]:
        """Stream deltas from primary; fail over to fallback if primary yields nothing."""
        cfg = self.cfg
        endpoints = _ordered_endpoints(cfg)
        if not endpoints:
            return

        temp = cfg.llm_temperature if temperature is None else temperature
        for ep in endpoints:
            client = self._build_client(ep, min_timeout=20.0)
            emitted = False
            in_think = False
            try:
                stream = await self._create_with_compat(
                    client,
                    ep,
                    {
                        "model": ep.model,
                        "messages": messages,
                        "temperature": temp,
                        "max_tokens": max_tokens,
                        "stream": True,
                    },
                )
                async for chunk in stream:
                    if not chunk.choices:
                        continue
                    delta = chunk.choices[0].delta
                    content = getattr(delta, "content", None) if delta else None
                    if not content:
                        continue
                    if "<think>" in content:
                        in_think = True
                        content = content.split("<think>", 1)[0]
                    if in_think:
                        if "</think>" in content:
                            in_think = False
                            content = content.split("</think>", 1)[1]
                        else:
                            continue
                    if content:
                        if not emitted:
                            self._mark_active(ep)
                        emitted = True
                        yield content
                if emitted:
                    return
            except (APITimeoutError, APIConnectionError, APIError) as exc:
                logger.warning(
                    "LLM chat_text_stream failed (%s/%s): %s",
                    ep.provider,
                    ep.model,
                    type(exc).__name__,
                )
            except Exception as exc:  # pragma: no cover - defensive catch
                logger.warning(
                    "Unexpected LLM stream error (%s/%s): %s",
                    ep.provider,
                    ep.model,
                    type(exc).__name__,
                )
            finally:
                await client.close()
            if emitted:
                return

    async def chat_json(
        self,
        messages: list[dict[str, str]],
        *,
        temperature: float | None = None,
        max_tokens: int = 2400,
    ) -> dict[str, Any] | None:
        """Request a structured JSON object across [primary, fallback]."""
        cfg = self.cfg
        endpoints = _ordered_endpoints(cfg)
        if not endpoints:
            return None

        temp = cfg.llm_temperature if temperature is None else temperature
        for ep in endpoints:
            client = self._build_client(ep, min_timeout=25.0)
            try:
                resp = await self._create_with_compat(
                    client,
                    ep,
                    {
                        "model": ep.model,
                        "messages": messages,
                        "temperature": temp,
                        "max_tokens": max_tokens,
                        "response_format": {"type": "json_object"},
                    },
                )
                choice = resp.choices[0] if resp.choices else None
                content = choice.message.content if choice and choice.message else None
                if content:
                    parsed = extract_json_object(content)
                    if parsed is not None:
                        self._mark_active(ep)
                        return parsed
            except (APITimeoutError, APIConnectionError, APIError) as exc:
                logger.warning(
                    "LLM chat_json failed (%s/%s): %s",
                    ep.provider,
                    ep.model,
                    type(exc).__name__,
                )
            except Exception as exc:  # pragma: no cover - defensive catch
                logger.warning(
                    "Unexpected LLM JSON error (%s/%s): %s",
                    ep.provider,
                    ep.model,
                    type(exc).__name__,
                )
            finally:
                await client.close()
        return None


llm_client = OpenAICompatLLMClient()
