"""OpenAI-compatible async LLM client supporting LongCat-2.5 and DeepSeek.

Configuration is injected purely via `backend/.env` (`LLM_PROVIDER`,
`LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`). Secrets are never hardcoded or
logged. Any network timeout, auth failure, or malformed output returns None so
callers degrade cleanly to deterministic offline rehabilitation rules.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any, AsyncIterator

from openai import (
    APIConnectionError,
    APIError,
    APITimeoutError,
    AsyncOpenAI,
    BadRequestError,
)

from app.config import Settings, load_settings

logger = logging.getLogger("handrehab.llm")

_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)


def extract_json_object(raw_text: str) -> dict[str, Any] | None:
    """Extract a top-level JSON object from plain JSON or fenced markdown output."""
    text = raw_text.strip()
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


class OpenAICompatLLMClient:
    """Thin async wrapper around `openai.AsyncOpenAI` for OpenAI-compatible APIs."""

    def __init__(self, cfg: Settings | None = None) -> None:
        self._override_cfg = cfg

    @property
    def cfg(self) -> Settings:
        return self._override_cfg if self._override_cfg is not None else load_settings()

    @property
    def is_configured(self) -> bool:
        return self.cfg.llm_configured

    @property
    def model_name(self) -> str:
        return self.cfg.llm_model

    @property
    def provider_name(self) -> str:
        return self.cfg.llm_provider

    def _build_client(self, cfg: Settings, *, min_timeout: float = 0.0) -> AsyncOpenAI:
        return AsyncOpenAI(
            api_key=cfg.llm_api_key.strip(),
            base_url=cfg.llm_base_url.strip(),
            timeout=max(min_timeout, float(cfg.llm_timeout_sec)),
            max_retries=0,
        )

    async def chat_text(
        self,
        messages: list[dict[str, str]],
        *,
        temperature: float | None = None,
        max_tokens: int = 2048,
    ) -> str | None:
        """Send a chat completion request and return trimmed assistant text or None."""
        cfg = self.cfg
        if not cfg.llm_configured:
            return None

        client = self._build_client(cfg, min_timeout=30.0)
        try:
            resp = await client.chat.completions.create(
                model=cfg.llm_model,
                messages=messages,  # type: ignore[arg-type]
                temperature=(
                    cfg.llm_temperature if temperature is None else temperature
                ),
                max_tokens=max_tokens,
            )
            choice = resp.choices[0] if resp.choices else None
            content = choice.message.content if choice and choice.message else None
            if not content:
                return None
            return content.strip()
        except (APITimeoutError, APIConnectionError, APIError) as exc:
            logger.warning(
                "LLM chat_text failed (%s/%s): %s",
                cfg.llm_provider,
                cfg.llm_model,
                type(exc).__name__,
            )
            return None
        except Exception as exc:  # pragma: no cover - defensive catch
            logger.warning("Unexpected LLM error: %s", type(exc).__name__)
            return None
        finally:
            await client.close()

    async def chat_text_stream(
        self,
        messages: list[dict[str, str]],
        *,
        temperature: float | None = None,
        max_tokens: int = 2048,
    ) -> AsyncIterator[str]:
        """Stream assistant content deltas token-by-token; yields nothing on failure."""
        cfg = self.cfg
        if not cfg.llm_configured:
            return

        client = self._build_client(cfg, min_timeout=35.0)
        try:
            stream = await client.chat.completions.create(
                model=cfg.llm_model,
                messages=messages,  # type: ignore[arg-type]
                temperature=(
                    cfg.llm_temperature if temperature is None else temperature
                ),
                max_tokens=max_tokens,
                stream=True,
            )
            async for chunk in stream:
                if not chunk.choices:
                    continue
                delta = chunk.choices[0].delta
                content = getattr(delta, "content", None) if delta else None
                if content:
                    yield content
        except (APITimeoutError, APIConnectionError, APIError) as exc:
            logger.warning(
                "LLM chat_text_stream failed (%s/%s): %s",
                cfg.llm_provider,
                cfg.llm_model,
                type(exc).__name__,
            )
        except Exception as exc:  # pragma: no cover - defensive catch
            logger.warning("Unexpected LLM stream error: %s", type(exc).__name__)
        finally:
            await client.close()

    async def chat_json(
        self,
        messages: list[dict[str, str]],
        *,
        temperature: float | None = None,
        max_tokens: int = 2400,
    ) -> dict[str, Any] | None:
        """Request a structured JSON object, gracefully tolerating providers without response_format."""
        cfg = self.cfg
        if not cfg.llm_configured:
            return None

        client = self._build_client(cfg, min_timeout=35.0)
        temp = cfg.llm_temperature if temperature is None else temperature
        try:
            try:
                resp = await client.chat.completions.create(
                    model=cfg.llm_model,
                    messages=messages,  # type: ignore[arg-type]
                    temperature=temp,
                    max_tokens=max_tokens,
                    response_format={"type": "json_object"},
                )
            except BadRequestError:
                # Some OpenAI-compatible gateways reject response_format; retry plain JSON prompt.
                resp = await client.chat.completions.create(
                    model=cfg.llm_model,
                    messages=messages,  # type: ignore[arg-type]
                    temperature=temp,
                    max_tokens=max_tokens,
                )

            choice = resp.choices[0] if resp.choices else None
            content = choice.message.content if choice and choice.message else None
            if not content:
                return None
            return extract_json_object(content)
        except (APITimeoutError, APIConnectionError, APIError) as exc:
            logger.warning(
                "LLM chat_json failed (%s/%s): %s",
                cfg.llm_provider,
                cfg.llm_model,
                type(exc).__name__,
            )
            return None
        except Exception as exc:  # pragma: no cover - defensive catch
            logger.warning("Unexpected LLM JSON error: %s", type(exc).__name__)
            return None
        finally:
            await client.close()


llm_client = OpenAICompatLLMClient()
