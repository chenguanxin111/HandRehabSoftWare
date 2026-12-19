"""Unit tests for Aliyun primary -> DeepSeek fallback and non-thinking LLM params."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
from openai import APIStatusError, BadRequestError

from app.agent.llm_client import OpenAICompatLLMClient
from app.config import Settings


def _make_completion(text: str):
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=text))]
    )


def _make_chunk(delta_text: str):
    return SimpleNamespace(
        choices=[SimpleNamespace(delta=SimpleNamespace(content=delta_text))]
    )


def _status_err(cls, code: int = 500):
    req = httpx.Request("POST", "https://example.com/v1/chat/completions")
    resp = httpx.Response(code, request=req)
    return cls("upstream error", response=resp, body=None)


def test_primary_dashscope_reuses_dashscope_key_and_disables_thinking() -> None:
    cfg = Settings(
        llm_mode="openai_compat",
        llm_provider="dashscope",
        llm_base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
        llm_model="deepseek-v4.1-flash-1017",
        llm_api_key="",
        dashscope_api_key="sk-dash-test-key",
        llm_enable_thinking=False,
        llm_fallback_provider="deepseek",
        llm_fallback_base_url="https://api.deepseek.com/v1",
        llm_fallback_model="deepseek-flash",
        llm_fallback_api_key="sk-ds-test-key",
    )
    assert cfg.llm_configured is True
    assert cfg.effective_primary_llm_api_key == "sk-dash-test-key"

    calls: list[tuple[str, str, dict]] = []
    client = OpenAICompatLLMClient(cfg)

    def fake_build(ep, *, min_timeout: float = 0.0):
        async def create(**kwargs):
            calls.append((ep.provider, ep.api_key, kwargs))
            return _make_completion("<think>hidden</think>请放慢动作，匀速伸直手指。")

        return SimpleNamespace(
            chat=SimpleNamespace(completions=SimpleNamespace(create=create)),
            close=AsyncMock(),
        )

    client._build_client = fake_build  # type: ignore[method-assign]
    reply = asyncio.run(client.chat_text([{"role": "user", "content": "你好"}]))

    assert reply == "请放慢动作，匀速伸直手指。"
    assert len(calls) == 1
    assert calls[0][0] == "dashscope"
    assert calls[0][1] == "sk-dash-test-key"
    assert calls[0][2]["model"] == "deepseek-v4.1-flash-1017"
    assert calls[0][2]["extra_body"] == {"enable_thinking": False}
    assert client.model_name == "deepseek-v4.1-flash-1017"


def test_primary_failure_falls_back_to_deepseek_flash_non_thinking() -> None:
    cfg = Settings(
        llm_mode="openai_compat",
        llm_provider="dashscope",
        llm_base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
        llm_model="deepseek-v4.1-flash-1017",
        dashscope_api_key="sk-dash-test-key",
        llm_enable_thinking=False,
        llm_fallback_provider="deepseek",
        llm_fallback_base_url="https://api.deepseek.com/v1",
        llm_fallback_model="deepseek-flash",
        llm_fallback_api_key="sk-ds-test-key",
    )
    calls: list[tuple[str, dict]] = []
    client = OpenAICompatLLMClient(cfg)

    def fake_build(ep, *, min_timeout: float = 0.0):
        async def create(**kwargs):
            calls.append((ep.provider, kwargs))
            if ep.provider == "dashscope":
                raise _status_err(APIStatusError, 503)
            return _make_completion('{"ok": true}')

        return SimpleNamespace(
            chat=SimpleNamespace(completions=SimpleNamespace(create=create)),
            close=AsyncMock(),
        )

    client._build_client = fake_build  # type: ignore[method-assign]
    data = asyncio.run(client.chat_json([{"role": "user", "content": "json"}]))

    assert data == {"ok": True}
    assert len(calls) == 2
    assert calls[0][0] == "dashscope"
    assert calls[1][0] == "deepseek"
    assert calls[1][1]["model"] == "deepseek-flash"
    assert calls[1][1]["extra_body"] == {"thinking": {"type": "disabled"}}
    assert client.provider_name == "deepseek"
    assert client.model_name == "deepseek-flash"


def test_stream_falls_back_to_deepseek_and_strips_think_tags() -> None:
    cfg = Settings(
        llm_mode="openai_compat",
        llm_provider="dashscope",
        llm_base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
        llm_model="deepseek-v4.1-flash-1017",
        dashscope_api_key="sk-dash-test-key",
        llm_enable_thinking=False,
        llm_fallback_provider="deepseek",
        llm_fallback_base_url="https://api.deepseek.com/v1",
        llm_fallback_model="deepseek-flash",
        llm_fallback_api_key="sk-ds-test-key",
    )
    client = OpenAICompatLLMClient(cfg)

    def fake_build(ep, *, min_timeout: float = 0.0):
        async def create(**kwargs):
            if ep.provider == "dashscope":
                raise _status_err(BadRequestError, 400)

            async def gen():
                yield _make_chunk("<think>internal")
                yield _make_chunk("</think>保持呼吸，")
                yield _make_chunk("缓慢握拳。")

            return gen()

        return SimpleNamespace(
            chat=SimpleNamespace(completions=SimpleNamespace(create=create)),
            close=AsyncMock(),
        )

    client._build_client = fake_build  # type: ignore[method-assign]

    async def collect():
        return [c async for c in client.chat_text_stream([{"role": "user", "content": "hi"}])]

    chunks = asyncio.run(collect())
    assert "".join(chunks) == "保持呼吸，缓慢握拳。"
    assert client.model_name == "deepseek-flash"


def test_both_endpoints_fail_returns_none() -> None:
    cfg = Settings(
        llm_mode="openai_compat",
        llm_provider="dashscope",
        llm_base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
        llm_model="deepseek-v4.1-flash-1017",
        dashscope_api_key="sk-dash-test-key",
        llm_fallback_provider="deepseek",
        llm_fallback_base_url="https://api.deepseek.com/v1",
        llm_fallback_model="deepseek-flash",
        llm_fallback_api_key="sk-ds-test-key",
    )
    client = OpenAICompatLLMClient(cfg)

    def fake_build(ep, *, min_timeout: float = 0.0):
        async def create(**kwargs):
            raise _status_err(APIStatusError, 502)

        return SimpleNamespace(
            chat=SimpleNamespace(completions=SimpleNamespace(create=create)),
            close=AsyncMock(),
        )

    client._build_client = fake_build  # type: ignore[method-assign]
    assert asyncio.run(client.chat_text([{"role": "user", "content": "hi"}])) is None


def test_primary_longcat_26_disables_thinking_and_strips_fenced_json() -> None:
    cfg = Settings(
        llm_mode="openai_compat",
        llm_provider="LongCat",
        llm_base_url="https://api.longcat.chat/openai/v1",
        llm_model="LongCat-2.6-Flash-Preview",
        llm_api_key="sk-longcat-test-key",
        llm_enable_thinking=False,
        llm_fallback_provider="deepseek",
        llm_fallback_base_url="https://api.deepseek.com/v1",
        llm_fallback_model="deepseek-flash",
        llm_fallback_api_key="sk-ds-test-key",
    )
    assert cfg.llm_configured is True
    assert cfg.effective_primary_llm_api_key == "sk-longcat-test-key"

    calls: list[tuple[str, dict]] = []
    client = OpenAICompatLLMClient(cfg)

    def fake_build(ep, *, min_timeout: float = 0.0):
        async def create(**kwargs):
            calls.append((ep.provider, kwargs))
            return _make_completion('```json\n{"status": "ok", "model": "longcat"}\n```')

        return SimpleNamespace(
            chat=SimpleNamespace(completions=SimpleNamespace(create=create)),
            close=AsyncMock(),
        )

    client._build_client = fake_build  # type: ignore[method-assign]
    data = asyncio.run(client.chat_json([{"role": "user", "content": "json"}]))

    assert data == {"status": "ok", "model": "longcat"}
    assert len(calls) == 1
    assert calls[0][0] == "LongCat"
    assert calls[0][1]["model"] == "LongCat-2.6-Flash-Preview"
    assert calls[0][1]["extra_body"] == {"thinking": {"type": "disabled"}}
    assert client.provider_name == "LongCat"
    assert client.model_name == "LongCat-2.6-Flash-Preview"


def test_longcat_failure_falls_back_to_deepseek_flash() -> None:
    cfg = Settings(
        llm_mode="openai_compat",
        llm_provider="longcat",
        llm_base_url="https://api.longcat.chat/openai/v1",
        llm_model="LongCat-2.6-Flash-Preview",
        llm_api_key="sk-longcat-test-key",
        llm_enable_thinking=False,
        llm_fallback_provider="deepseek",
        llm_fallback_base_url="https://api.deepseek.com/v1",
        llm_fallback_model="deepseek-flash",
        llm_fallback_api_key="sk-ds-test-key",
    )
    calls: list[tuple[str, dict]] = []
    client = OpenAICompatLLMClient(cfg)

    def fake_build(ep, *, min_timeout: float = 0.0):
        async def create(**kwargs):
            calls.append((ep.provider, kwargs))
            if ep.provider == "longcat":
                raise _status_err(APIStatusError, 503)
            return _make_completion("请放松手腕，慢握慢张。")

        return SimpleNamespace(
            chat=SimpleNamespace(completions=SimpleNamespace(create=create)),
            close=AsyncMock(),
        )

    client._build_client = fake_build  # type: ignore[method-assign]
    reply = asyncio.run(client.chat_text([{"role": "user", "content": "你好"}]))

    assert reply == "请放松手腕，慢握慢张。"
    assert len(calls) == 2
    assert calls[0][0] == "longcat"
    assert calls[0][1]["extra_body"] == {"thinking": {"type": "disabled"}}
    assert calls[1][0] == "deepseek"
    assert calls[1][1]["model"] == "deepseek-flash"
    assert calls[1][1]["extra_body"] == {"thinking": {"type": "disabled"}}
    assert client.provider_name == "deepseek"
    assert client.model_name == "deepseek-flash"
