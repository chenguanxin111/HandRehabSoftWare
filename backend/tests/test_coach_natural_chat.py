"""Tests verifying natural LLM-led conversation alongside strict safety redlines."""

from __future__ import annotations

import asyncio
from typing import AsyncIterator

from app.agent.coach_service import RehabCoachService
from app.agent.triage import CARE_REPLY
from app.models.schemas import AgentChatRequest


class _FakeLLMClient:
    def __init__(self, *, configured: bool = True, reply: str = "你好呀，我是你的手部康复助手！") -> None:
        self.is_configured = configured
        self.model_name = "mock-longcat"
        self.reply = reply
        self.calls: list[list[dict[str, str]]] = []

    async def chat_text(self, messages: list[dict[str, str]], max_tokens: int = 1024) -> str | None:
        self.calls.append(messages)
        return self.reply if self.is_configured else None

    async def chat_text_stream(
        self, messages: list[dict[str, str]], max_tokens: int = 1024
    ) -> AsyncIterator[str]:
        self.calls.append(messages)
        if self.is_configured:
            yield self.reply


def test_greetings_reach_llm_and_render_plain_chat_without_knowledge_card() -> None:
    fake = _FakeLLMClient(reply="你好呀！有什么手部训练或日常放松的问题，随时跟我聊。")
    svc = RehabCoachService(client=fake)  # type: ignore[arg-type]

    for msg in ("你好", "回答你好"):
        res = asyncio.run(svc.chat(AgentChatRequest(message=msg, handedness="left")))
        assert res.generatedBy == "llm_rag"
        assert res.card is None
        assert "暂时缺少依据" not in res.reply
        assert res.reply == fake.reply

    assert len(fake.calls) == 2

    # Offline fallback should also stay warm instead of returning a bare disclaimer
    offline_svc = RehabCoachService(client=_FakeLLMClient(configured=False))  # type: ignore[arg-type]
    offline_res = asyncio.run(offline_svc.chat(AgentChatRequest(message="你好", handedness="left")))
    assert offline_res.generatedBy == "offline_rules"
    assert "你好" in offline_res.reply
    assert "暂时缺少依据" not in offline_res.reply


def test_non_pain_care_question_reaches_llm_instead_of_rigid_refusal() -> None:
    fake = _FakeLLMClient(reply="早上起来手发僵挺常见的，可以先用不超过40℃的温水泡泡手，有感觉减退要小心水温。")
    svc = RehabCoachService(client=fake)  # type: ignore[arg-type]

    res = asyncio.run(
        svc.chat(AgentChatRequest(message="早上起来手有点僵，能泡温水吗？", handedness="left"))
    )
    assert res.generatedBy == "llm_rag"
    assert res.reply != CARE_REPLY
    assert res.card is None
    assert len(fake.calls) == 1


def test_pain_and_numbness_still_trigger_safety_redline_without_calling_llm() -> None:
    fake = _FakeLLMClient(reply="should_not_be_called")
    svc = RehabCoachService(client=fake)  # type: ignore[arg-type]

    for msg in ("手麻，可以热敷吗？", "我手疼"):
        res = asyncio.run(svc.chat(AgentChatRequest(message=msg, handedness="left")))
        assert res.safetyTriggered is True
        assert res.card is not None and res.card.kind == "safety"
        assert "start" not in res.card.actions
        assert res.prescriptionCard is None

    assert len(fake.calls) == 0


def test_plan_request_with_configured_llm_returns_natural_reply_and_card() -> None:
    fake = _FakeLLMClient(reply="结合你左手最近的活动度，我先为你准备了一套轻柔舒缓的跟练方案，确认后才会生效。")
    svc = RehabCoachService(client=fake)  # type: ignore[arg-type]

    res = asyncio.run(
        svc.chat(
            AgentChatRequest(message="帮我调整训练方案", handedness="left"),
            baseline_rom=[30, 50, 48, 42, 38],
        )
    )
    assert res.generatedBy == "llm_rag"
    assert res.prescriptionCard is not None
    assert res.card is not None and res.card.kind == "task"
    assert "adopt" in res.card.actions
    assert res.reply == fake.reply
    assert len(fake.calls) == 1
