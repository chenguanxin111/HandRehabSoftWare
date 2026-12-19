"""Focused relay and assistant checks. No remote calls or real audio."""
import asyncio
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.agent.coach_service import coach_service
from app.agent.realtime_voice import Relay
from app.agent.triage import has_pain_or_spasm_signal, limits
from app.config import Settings
from app.main import app
from app.models.schemas import AgentChatRequest


def test_shared_risk_cases_and_sse():
    fixtures = Path(__file__).resolve().parents[2] / "protocol/samples/rehab-v2/risk.json"

    async def check():
        for case in json.loads(fixtures.read_text("utf8")):
            text = case["message"]
            assert has_pain_or_spasm_signal(text) is case["risk"]
            if case["risk"]:
                req = AgentChatRequest(message=text)
                result = await coach_service.chat(req)
                stream = [e async for e in coach_service.chat_stream(req)]
                for reply in [result, stream[-1]["response"]]:
                    assert reply.safetyTriggered and reply.card.kind == "safety"
                    assert not reply.prescriptionCard and not reply.guideCard
        assert limits("我只能练食指，只有十二分钟") == (1, 12)
        assert limits("两分钟") == (None, 2)

    asyncio.run(check())


def test_denies_missing_token():
    with pytest.raises(WebSocketDisconnect):
        with TestClient(app).websocket_connect("/ws/agent/realtime"):
            pytest.fail("anonymous connection")


@pytest.mark.parametrize("text,expected", [("我完成了几次", [b"ab"]), ("手疼", [])])
def test_done_before_asr(text, expected):
    class Peer:
        def __init__(self):
            self.audio, self.events = [], []

        async def send_json(self, event):
            self.events.append(event)
            if event["type"] == "ui_command":
                assert event["action"] == "emergency_stop"
                relay.pending[event["commandId"]].set_result("applied")

        async def send_bytes(self, data):
            self.audio.append(data)

        async def send(self, data):
            assert json.loads(data)["type"] == "session.update"

        async def __aiter__(self):
            for event in [
                {"type": "session.updated"},
                {"type": "input_audio_buffer.speech_started", "item_id": "current"},
                {"type": "response.created", "response": {"id": "r"}},
                {"type": "response.audio.delta", "response_id": "r", "delta": "YWI="},
                {"type": "response.done", "response": {"id": "r"}},
                {"type": "conversation.item.input_audio_transcription.completed",
                 "item_id": "old", "transcript": "旧的一轮"},
                {"type": "conversation.item.input_audio_transcription.completed",
                 "item_id": "current", "transcript": text},
            ]:
                assert not self.audio
                yield json.dumps(event)

    peer = Peer()
    relay = Relay(peer, "synthetic", Settings(realtime_turns=1))
    relay.configured = asyncio.Event()
    asyncio.run(relay.conversation(peer))
    assert peer.audio == expected
    assert peer.events[-1]["type"] == "done"
    assert (peer.events[-2]["type"] == "ui_command") == (not expected)
    assert not relay.pending
