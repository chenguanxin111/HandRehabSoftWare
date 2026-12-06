"""Tests for CloudPrescriptionEngine, safety guardrails, offline fallback, and /api/agent/*."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.agent.llm_client import OpenAICompatLLMClient
from app.agent.prescription_engine import CloudPrescriptionEngine
from app.agent.retriever import KnowledgeRetriever
from app.config import Settings
from app.db import db
from app.main import app
from app.models.schemas import AgentPrescribeRequest


class _MockLLMClient(OpenAICompatLLMClient):
    """Fake LLM client returning controlled JSON/text for deterministic tests."""

    def __init__(self, json_payload: dict[str, Any] | None, text_reply: str | None = None) -> None:
        super().__init__(
            Settings(
                llm_mode="openai_compat",
                llm_provider="longcat",
                llm_model="LongCat-2.5",
                llm_api_key="test-fake-key-for-unit-test-only",
            )
        )
        self._json_payload = json_payload
        self._text_reply = text_reply

    async def chat_json(self, messages: list[dict[str, str]], **kwargs: Any) -> dict[str, Any] | None:
        return self._json_payload

    async def chat_text(self, messages: list[dict[str, str]], **kwargs: Any) -> str | None:
        return self._text_reply


def test_offline_fallback_when_api_key_missing() -> None:
    offline_client = OpenAICompatLLMClient(
        Settings(llm_mode="openai_compat", llm_api_key="your_longcat_api_key_here")
    )
    assert offline_client.is_configured is False

    engine = CloudPrescriptionEngine(kb=KnowledgeRetriever(), client=offline_client)
    rx = asyncio.run(
        engine.generate(
            AgentPrescribeRequest(
                handedness="left",
                fingerRom=[36.0, 60.0, 62.0, 26.0, 22.0],
                fatigue=2,
            )
        )
    )
    assert rx.generatedBy == "offline_rules"
    assert rx.handedness == "left"
    assert 3 in rx.focusFingers or 4 in rx.focusFingers
    assert 20.0 <= rx.targetFlexionDeg <= 90.0
    assert len(rx.knowledgeCitations) >= 1
    assert rx.planSummary is not None


def test_safety_guard_clamps_unsafe_llm_output_and_strips_hallucinated_citations() -> None:
    unsafe_llm_json = {
        "targetMode": "game_orchard",
        "focusFingers": [3, 4, 99, 3],
        "targetFlexionDeg": 125.0,
        "holdMs": 6000,
        "difficulty": 3,
        "durationSec": 1800,
        "rationale": "加强高强度抓握训练",
        "knowledgeCitations": [
            {"docId": "kb_hallucinated_999", "title": "假文献", "snippet": "不存在"}
        ],
        "encouragement": "继续努力",
        "safetyNotice": "注意安全",
    }
    engine = CloudPrescriptionEngine(
        kb=KnowledgeRetriever(),
        client=_MockLLMClient(unsafe_llm_json),
    )

    # Fatigue >= 4 + pain keyword must force difficulty=1, flexion<=50, duration<=600, twin_extension
    rx = asyncio.run(
        engine.generate(
            AgentPrescribeRequest(
                handedness="right",
                fingerRom=[32.0, 58.0, 60.0, 34.0, 30.0],
                fatigue=5,
                userNote="今天练完无名指有点抽筋和刺痛",
            )
        )
    )

    assert rx.generatedBy == "llm_rag:LongCat-2.5"
    assert rx.difficulty == 1
    assert rx.targetFlexionDeg <= 50.0
    assert rx.durationSec <= 600
    assert rx.targetMode == "twin_extension"
    assert rx.focusFingers == [3, 4]
    assert rx.planSummary is not None
    assert rx.planSummary.intensityLabel == "轻柔"
    # Hallucinated docId must be stripped and replaced with real safety/rehab citations
    cited_ids = {c.docId for c in rx.knowledgeCitations}
    assert "kb_hallucinated_999" not in cited_ids
    assert "kb_safety_pain_stop_01" in cited_ids


def test_agent_http_endpoints_end_to_end(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # Ensure offline_rules mode for deterministic CI/local test without external network calls
    monkeypatch.setenv("LLM_MODE", "offline_rules")
    monkeypatch.setenv("LLM_API_KEY", "")

    db.set_db_path(tmp_path / "agent_api_test.db")
    db.init_db()

    with TestClient(app) as client:
        health = client.get("/health")
        assert health.status_code == 200
        assert health.json()["status"] == "ok"
        assert health.json()["llmConfigured"] is False

        status = client.get("/api/agent/status")
        assert status.status_code == 200
        assert status.json()["knowledgeDocCount"] >= 16

        # 1. Prescribe for LEFT hand
        rx_res = client.post(
            "/api/agent/prescribe",
            json={
                "userId": "user_agent",
                "handedness": "left",
                "fingerRom": [34.0, 56.0, 58.0, 28.0, 25.0],
                "fatigue": 2,
            },
        )
        assert rx_res.status_code == 200
        rx = rx_res.json()
        assert rx["handedness"] == "left"
        assert rx["generatedBy"] == "offline_rules"
        assert rx["userConfirmed"] is False

        # 2. Confirm prescription and fetch latest for LEFT vs RIGHT
        confirm_res = client.post(
            "/api/agent/confirm",
            json={"userId": "user_agent", "handedness": "left", "prescription": rx},
        )
        assert confirm_res.status_code == 200
        assert confirm_res.json()["confirmed"] is True

        left_latest = client.get(
            "/api/agent/prescription/latest",
            params={"userId": "user_agent", "handedness": "left"},
        )
        right_latest = client.get(
            "/api/agent/prescription/latest",
            params={"userId": "user_agent", "handedness": "right"},
        )
        assert left_latest.json()["prescriptionId"] == rx["prescriptionId"]
        assert left_latest.json()["userConfirmed"] is True
        assert right_latest.json() is None

        # 3. Chat: morning stiffness -> guideCard
        chat_stiff = client.post(
            "/api/agent/chat",
            json={
                "userId": "user_agent",
                "handedness": "left",
                "message": "早上起来手指晨僵怎么热敷缓解？",
            },
        )
        assert chat_stiff.status_code == 200
        stiff_body = chat_stiff.json()
        assert stiff_body["guideCard"] is not None
        assert stiff_body["guideCard"]["docId"] == "kb_tcm_warm_soak_01"
        assert stiff_body["safetyTriggered"] is False

        # 4. Chat: pain + plan request -> safetyTriggered + safe downgraded prescriptionCard
        chat_pain = client.post(
            "/api/agent/chat",
            json={
                "userId": "user_agent",
                "handedness": "left",
                "message": "今天太累了而且有点抽筋刺痛，帮我重新调整训练方案",
                "fatigue": 4,
            },
        )
        assert chat_pain.status_code == 200
        pain_body = chat_pain.json()
        assert pain_body["safetyTriggered"] is True
        assert pain_body["prescriptionCard"] is not None
        assert pain_body["prescriptionCard"]["difficulty"] == 1
        assert pain_body["prescriptionCard"]["targetFlexionDeg"] <= 50.0
        assert pain_body["threadId"]

        # 5. Multi-turn follow-up on the same thread + threads list/detail/delete
        tid = pain_body["threadId"]
        followup = client.post(
            "/api/agent/chat",
            json={
                "userId": "user_agent",
                "handedness": "left",
                "threadId": tid,
                "message": "那我明天热敷完再练可以吗？",
                "rollingSummary": "用户反馈左手抽筋刺痛，已切换1级轻柔档。",
                "activePlanSummary": "左手轻柔舒缓方案（目标48°，10分钟）",
                "recentScores": [72.0, 68.0, 64.0],
                "history": [
                    {"role": "user", "content": "今天太累了而且有点抽筋刺痛"},
                    {"role": "assistant", "content": pain_body["reply"]},
                ],
            },
        )
        assert followup.status_code == 200
        assert followup.json()["threadId"] == tid

        threads_res = client.get("/api/agent/threads", params={"userId": "user_agent"})
        assert threads_res.status_code == 200
        threads = threads_res.json()
        assert any(t["threadId"] == tid and t["messageCount"] == 4 for t in threads)

        detail_res = client.get(f"/api/agent/threads/{tid}")
        assert detail_res.status_code == 200
        assert len(detail_res.json()["messages"]) == 4

        del_res = client.delete(f"/api/agent/threads/{tid}")
        assert del_res.status_code == 200
        assert del_res.json()["deleted"] is True
        assert client.get(f"/api/agent/threads/{tid}").status_code == 404
