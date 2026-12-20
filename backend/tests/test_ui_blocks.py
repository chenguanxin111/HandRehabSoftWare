"""Unit tests for Intelligent UI stream splitter, anti-abuse gate, hydration, and service wiring."""

from __future__ import annotations

import asyncio
from typing import AsyncIterator

from app.agent.coach_service import RehabCoachService
from app.agent.ui_blocks import (
    UI_END_MARKER,
    UI_START_MARKER,
    UiBlockCooldownTracker,
    UiBlockStreamSplitter,
    extract_ui_blocks_from_text,
    parse_and_hydrate_ui_blocks,
)
from app.models.schemas import (
    AgentChatRequest,
    DataHonesty,
    FiveDimAssessment,
    FiveDimDimensions,
    UserFeedback,
)


def _sample_assessment() -> FiveDimAssessment:
    return FiveDimAssessment(
        sessionId="sess-ui-1",
        mode="twin_extension",
        durationSec=42,
        overall=80,
        dimensions=FiveDimDimensions(
            rom=78, smoothness=82, synergy=76, compensation=80, completion=100
        ),
        fingerRom=[22, 61, 67, 72, 63],
        fingerStatus=["yellow", "green", "green", "green", "green"],
        weakestFinger=0,
        evidence=[],
        userFeedback=UserFeedback(fatigue=1, mood="unknown"),
        dataHonesty=DataHonesty(
            sourcesUsed=["vision_rear"],
            missingChannels=["tension5", "imu"],
            note="vision",
        ),
    )


def test_stream_splitter_handles_split_markers_and_never_leaks_json() -> None:
    splitter = UiBlockStreamSplitter()
    chunks = [
        "练的时候手腕",
        "放稳就好 <<<UI_",
        "BLOCKS>>>",
        '[{"type":"visual_explainer","visualId":"hand_posture_compare","title":"手腕放稳","caption":"前臂轻靠桌面"}]',
        "<<<END_UI_BLOCKS>>>",
    ]
    out = "".join(splitter.push(c) for c in chunks)
    rem, raw = splitter.finish()
    assert (out + rem).strip() == "练的时候手腕放稳就好"
    assert "<<<UI" not in (out + rem)
    assert raw is not None and "hand_posture_compare" in raw

    # Plain prose without markers passes through intact
    prose, empty_raw = extract_ui_blocks_from_text("你好呀，今天感觉怎么样？")
    assert prose == "你好呀，今天感觉怎么样？"
    assert empty_raw is None


def test_gate_suppresses_greeting_voice_safety_unknown_and_enforces_quota_cooldown() -> None:
    cooldown = UiBlockCooldownTracker(window_turns=2)
    sample_json = (
        '[{"type":"visual_explainer","visualId":"hand_posture_compare","title":"稳腕","caption":"靠桌面"},'
        '{"type":"visual_explainer","visualId":"warm_soak_thermometer","title":"水温","caption":"40度以内"},'
        '{"type":"visual_explainer","visualId":"fake_svg","title":"坏图","caption":"应过滤"},'
        '{"type":"quick_checkin","prompt":"感觉如何","options":[{"label":"轻松","sendText":"感觉轻松"},{"label":"发紧","sendText":"有点发紧"}]}]'
    )

    # Greeting suppressed
    assert (
        parse_and_hydrate_ui_blocks(
            sample_json, AgentChatRequest(message="你好！", threadId="t1"), cooldown=cooldown
        )
        == []
    )
    # Voice mode suppressed
    assert (
        parse_and_hydrate_ui_blocks(
            sample_json,
            AgentChatRequest(message="手腕老晃", voiceMode=True, threadId="t1"),
            cooldown=cooldown,
        )
        == []
    )
    # Safety suppressed
    assert (
        parse_and_hydrate_ui_blocks(
            sample_json,
            AgentChatRequest(message="手腕疼怎么办", threadId="t1"),
            safety_triggered=True,
            cooldown=cooldown,
        )
        == []
    )

    # Normal turn: max 1 primary visual + 1 quick_checkin; fake_svg dropped
    blocks = parse_and_hydrate_ui_blocks(
        sample_json,
        AgentChatRequest(message="训练时手腕老晃", threadId="t1"),
        cooldown=cooldown,
    )
    assert len(blocks) == 2
    assert blocks[0].type == "visual_explainer"
    assert blocks[0].visualId == "hand_posture_compare"
    assert blocks[1].type == "quick_checkin"

    # Cooldown: same visualId & quick_checkin suppressed within next 2 turns
    repeated = parse_and_hydrate_ui_blocks(
        sample_json,
        AgentChatRequest(message="还是想问手腕怎么放", threadId="t1"),
        cooldown=cooldown,
    )
    assert all(b.type != "quick_checkin" for b in repeated)
    assert all(getattr(b, "visualId", None) != "hand_posture_compare" for b in repeated)

    # Explicit "再看" bypasses cooldown
    explicit = parse_and_hydrate_ui_blocks(
        sample_json,
        AgentChatRequest(message="再看一下那个图示", threadId="t1"),
        cooldown=cooldown,
    )
    assert any(getattr(b, "visualId", None) == "hand_posture_compare" for b in explicit)


def test_metric_spotlight_hydrates_real_data_and_drops_when_missing() -> None:
    raw = '[{"type":"metric_spotlight","title":"左手训练小结","fingerRom":[99,99,99,99,99],"cta":"archive"}]'
    # No assessment -> dropped cleanly (zero hallucinated bars)
    empty = parse_and_hydrate_ui_blocks(
        raw, AgentChatRequest(message="看看我的报告"), cooldown=UiBlockCooldownTracker()
    )
    assert empty == []

    # With real assessment -> real fingerRom overwrites LLM placeholder
    req = AgentChatRequest(
        message="看看我的左手报告",
        handedness="left",
        latestAssessment=_sample_assessment(),
    )
    blocks = parse_and_hydrate_ui_blocks(raw, req, cooldown=UiBlockCooldownTracker())
    assert len(blocks) == 1
    spot = blocks[0]
    assert spot.type == "metric_spotlight"
    assert spot.fingerRom == [22.0, 61.0, 67.0, 72.0, 63.0]
    assert spot.hand == "left"


class _MockUiStreamLLM:
    is_configured = True
    model_name = "mock-longcat"

    def __init__(self, chunks: list[str]) -> None:
        self._chunks = chunks

    async def chat_text(self, messages, max_tokens: int = 1024) -> str:
        return "".join(self._chunks)

    async def chat_text_stream(self, messages, max_tokens: int = 1024) -> AsyncIterator[str]:
        for ch in self._chunks:
            yield ch


def test_coach_service_stream_strips_markers_and_returns_hydrated_ui_blocks() -> None:
    llm = _MockUiStreamLLM(
        [
            "早上起来手发僵，可以先用不超过40℃的温水放松一下。",
            f"\n{UI_START_MARKER}\n",
            '[{"type":"visual_explainer","visualId":"warm_soak_thermometer","title":"安全温水温度","caption":"控制在38到40℃更舒适"}]',
            f"\n{UI_END_MARKER}",
        ]
    )
    svc = RehabCoachService(client=llm, ui_cooldown=UiBlockCooldownTracker())  # type: ignore[arg-type]

    async def collect():
        deltas = []
        done = None
        async for ev in svc.chat_stream(
            AgentChatRequest(message="早上起来手有点僵，能泡温水吗？", threadId="t_stream")
        ):
            if ev["event"] == "delta":
                deltas.append(ev["delta"])
            elif ev["event"] == "done":
                done = ev["response"]
        return "".join(deltas), done

    streamed_text, done_resp = asyncio.run(collect())
    assert UI_START_MARKER not in streamed_text
    assert "warm_soak_thermometer" not in streamed_text
    assert done_resp is not None
    assert done_resp.reply == "早上起来手发僵，可以先用不超过40℃的温水放松一下。"
    assert len(done_resp.uiBlocks) == 1
    assert done_resp.uiBlocks[0].visualId == "warm_soak_thermometer"
