"""Declarative Intelligent UI protocol parser, stream splitter, hydrator, and anti-abuse gate.

Keeps prose streaming & TTS latency untouched by stripping the optional trailing
`<<<UI_BLOCKS>>> ... <<<END_UI_BLOCKS>>>` JSON payload before it ever reaches
the user bubble or speech synthesizer.
"""

from __future__ import annotations

import json
import re
from typing import Any, Sequence

from pydantic import TypeAdapter, ValidationError

from app.models.schemas import (
    AgentChatRequest,
    GuidedStepTimerBlock,
    MetricHighlight,
    MetricSpotlightBlock,
    QuickCheckinBlock,
    SingleFingerSpotlight,
    UiBlock,
    VisualExplainerBlock,
    VisualParams,
)

UI_START_MARKER = "<<<UI_BLOCKS>>>"
UI_END_MARKER = "<<<END_UI_BLOCKS>>>"

_FINGER_NAMES_ZH = ("拇指", "食指", "中指", "无名指", "小指")
_GREETING_ONLY_RE = re.compile(
    r"^(你好|您好|哈喽|嗨|在吗|早上好|中午好|晚上好|下午好|谢谢|多谢|拜拜|再见|好的|好哒|嗯|哦)[呀啊啦呢！!。,.，~\s]*$"
)
_EXPLICIT_VISUAL_RE = re.compile(r"再看|重看|图示|看图|画个图|图解|再来一次")
_UI_BLOCK_LIST_ADAPTER = TypeAdapter(list[UiBlock])

PRIMARY_BLOCK_TYPES = frozenset(
    {"visual_explainer", "metric_spotlight", "guided_step_timer"}
)


def _longest_marker_prefix_len(text: str, marker: str) -> int:
    """Length of the longest suffix of `text` that matches a prefix of `marker`."""
    max_len = min(len(text), len(marker) - 1)
    for size in range(max_len, 0, -1):
        if text.endswith(marker[:size]):
            return size
    return 0


class UiBlockStreamSplitter:
    """Stateful stream filter yielding prose before `UI_START_MARKER` and capturing JSON."""

    def __init__(self) -> None:
        self._pending = ""
        self._capturing = False
        self._raw_block_parts: list[str] = []

    def push(self, delta: str) -> str:
        """Consume a streamed text delta and return safe prose ready for display/TTS."""
        if not delta:
            return ""
        if self._capturing:
            self._raw_block_parts.append(delta)
            return ""

        buf = self._pending + delta
        marker_idx = buf.find(UI_START_MARKER)
        if marker_idx != -1:
            prose = buf[:marker_idx]
            tail = buf[marker_idx + len(UI_START_MARKER) :]
            self._pending = ""
            self._capturing = True
            if tail:
                self._raw_block_parts.append(tail)
            return prose

        hold = _longest_marker_prefix_len(buf, UI_START_MARKER)
        if hold > 0:
            self._pending = buf[-hold:]
            return buf[:-hold]
        self._pending = ""
        return buf

    def finish(self) -> tuple[str, str | None]:
        """Flush remaining buffered text and extract raw JSON inside markers if present."""
        if not self._capturing:
            rem = self._pending
            self._pending = ""
            return rem, None

        raw = "".join(self._raw_block_parts)
        self._raw_block_parts.clear()
        end_idx = raw.find(UI_END_MARKER)
        if end_idx != -1:
            raw = raw[:end_idx]
        # Strip optional markdown code fences around JSON payload
        raw = raw.strip()
        raw = re.sub(r"^```(?:json)?\s*", "", raw, flags=re.IGNORECASE)
        raw = re.sub(r"\s*```$", "", raw)
        return "", raw.strip() or None


def extract_ui_blocks_from_text(full_text: str) -> tuple[str, str | None]:
    """Split a complete non-streamed LLM output into `(clean_prose, raw_json)`."""
    splitter = UiBlockStreamSplitter()
    prose = splitter.push(full_text)
    rem, raw_json = splitter.finish()
    return (prose + rem).strip(), raw_json


class UiBlockCooldownTracker:
    """In-memory 2-turn per-thread cooldown preventing repetitive card spam."""

    def __init__(self, window_turns: int = 2) -> None:
        self._window = window_turns
        self._history: dict[str, list[set[tuple[str, str | None]]]] = {}

    def filter_and_record(
        self,
        thread_id: str | None,
        blocks: list[UiBlock],
        *,
        allow_repeat: bool = False,
    ) -> list[UiBlock]:
        if not blocks:
            return []
        if not thread_id:
            return blocks

        recent_turns = self._history.get(thread_id, [])[-self._window :]
        seen_recent: set[tuple[str, str | None]] = set()
        for turn_keys in recent_turns:
            seen_recent.update(turn_keys)

        kept: list[UiBlock] = []
        emitted_keys: set[tuple[str, str | None]] = set()
        for block in blocks:
            visual_id = getattr(block, "visualId", None)
            key = (block.type, visual_id)
            if not allow_repeat and key in seen_recent:
                continue
            kept.append(block)
            emitted_keys.add(key)

        updated = (recent_turns + [emitted_keys])[-self._window :]
        self._history[thread_id] = updated
        return kept

    def reset(self, thread_id: str | None = None) -> None:
        if thread_id is None:
            self._history.clear()
        else:
            self._history.pop(thread_id, None)


default_cooldown_tracker = UiBlockCooldownTracker(window_turns=2)


def _clamp_str(text: str, max_len: int) -> str:
    cleaned = re.sub(r"\s+", " ", text).strip()
    if len(cleaned) <= max_len:
        return cleaned
    return cleaned[: max_len - 1].rstrip() + "…"


def _sanitize_raw_block_dict(item: dict[str, Any]) -> dict[str, Any] | None:
    btype = item.get("type")
    if not isinstance(btype, str):
        return None
    out = dict(item)
    if btype == "visual_explainer":
        if isinstance(out.get("title"), str):
            out["title"] = _clamp_str(out["title"], 20)
        if isinstance(out.get("caption"), str):
            out["caption"] = _clamp_str(out["caption"], 40)
    elif btype == "metric_spotlight":
        if isinstance(out.get("title"), str):
            out["title"] = _clamp_str(out["title"], 20)
        if isinstance(out.get("highlights"), list):
            hl = []
            for entry in out["highlights"][:3]:
                if isinstance(entry, dict) and entry.get("label") and entry.get("value"):
                    hl.append(
                        {
                            "label": _clamp_str(str(entry["label"]), 10),
                            "value": _clamp_str(str(entry["value"]), 12),
                        }
                    )
            out["highlights"] = hl
    elif btype == "quick_checkin":
        if isinstance(out.get("prompt"), str):
            out["prompt"] = _clamp_str(out["prompt"], 24)
        if isinstance(out.get("options"), list):
            opts = []
            for entry in out["options"][:4]:
                if isinstance(entry, dict) and entry.get("label") and entry.get("sendText"):
                    opts.append(
                        {
                            "label": _clamp_str(str(entry["label"]), 12),
                            "sendText": _clamp_str(str(entry["sendText"]), 80),
                        }
                    )
            out["options"] = opts
    elif btype == "guided_step_timer":
        if isinstance(out.get("title"), str):
            out["title"] = _clamp_str(out["title"], 20)
        if isinstance(out.get("steps"), list):
            out["steps"] = [
                _clamp_str(str(s), 36) for s in out["steps"][:3] if str(s).strip()
            ]
        if out.get("timerSec") is not None:
            try:
                t = int(out["timerSec"])
                out["timerSec"] = max(30, min(900, t))
            except (TypeError, ValueError):
                out["timerSec"] = None
    return out


def _hydrate_metric_spotlight(
    block: MetricSpotlightBlock,
    req: AgentChatRequest,
) -> MetricSpotlightBlock | None:
    result = req.review or req.latestAssessment
    if result is None:
        return None

    if result.mode == "twin_single_finger":
        sf = result.singleFinger
        if sf is None or sf.range is None:
            return None
        finger_name = _FINGER_NAMES_ZH[sf.targetFinger]
        span = max(0.0, sf.range.maxFlexDeg - sf.range.minOpenDeg)
        highlights = [
            MetricHighlight(label="目标指", value=finger_name),
            MetricHighlight(label="屈曲幅度", value=f"{span:.0f}°"),
            MetricHighlight(label="最大弯曲", value=f"{sf.range.maxFlexDeg:.0f}°"),
        ]
        return MetricSpotlightBlock(
            type="metric_spotlight",
            title=block.title,
            hand=req.handedness,
            highlights=highlights,
            fingerRom=None,
            singleFinger=SingleFingerSpotlight(
                targetFinger=sf.targetFinger,
                minOpenDeg=round(sf.range.minOpenDeg, 1),
                maxFlexDeg=round(sf.range.maxFlexDeg, 1),
            ),
            cta=block.cta or "archive",
            ctaFinger=sf.targetFinger,
        )

    valid_rom = [round(max(0.0, min(110.0, float(v))), 1) for v in result.fingerRom]
    if not any(v > 0 for v in valid_rom):
        return None
    best_idx = max(range(5), key=lambda i: valid_rom[i])
    highlights = [
        MetricHighlight(label="完成度", value=f"{result.dimensions.completion:.0f}%"),
        MetricHighlight(label="流畅度", value=f"{result.dimensions.smoothness:.0f}"),
        MetricHighlight(label="最舒展", value=_FINGER_NAMES_ZH[best_idx]),
    ]
    return MetricSpotlightBlock(
        type="metric_spotlight",
        title=block.title,
        hand=req.handedness,
        highlights=highlights,
        fingerRom=valid_rom,
        singleFinger=None,
        cta=block.cta or "archive",
        ctaFinger=None,
    )


def _hydrate_visual_params(
    params: VisualParams,
    visual_id: str | None,
    req: AgentChatRequest,
    baseline_rom: Sequence[float] | None,
) -> VisualParams:
    hand = params.hand or req.handedness
    updated: dict[str, Any] = {"hand": hand}

    if visual_id == "finger_rom_arc":
        result = req.review or req.latestAssessment
        finger = params.finger if params.finger is not None else 1
        updated["finger"] = finger
        if result is not None and result.mode == "twin_single_finger" and result.singleFinger and result.singleFinger.range:
            sf = result.singleFinger
            updated["finger"] = sf.targetFinger
            updated["minOpenDeg"] = round(sf.range.minOpenDeg, 1)
            updated["maxFlexDeg"] = round(sf.range.maxFlexDeg, 1)
            updated["currentDeg"] = round(sf.range.maxFlexDeg, 1)
            if params.targetDeg is None:
                updated["targetDeg"] = round(sf.flexTargetDeg, 1)
        elif result is not None and len(result.fingerRom) == 5 and result.fingerRom[finger] > 0:
            deg = round(float(result.fingerRom[finger]), 1)
            updated["currentDeg"] = deg
            updated["maxFlexDeg"] = deg
        elif baseline_rom and len(baseline_rom) == 5 and baseline_rom[finger] > 0:
            deg = round(float(baseline_rom[finger]), 1)
            updated["currentDeg"] = deg
            updated["maxFlexDeg"] = deg

    return params.model_copy(update=updated)


def parse_and_hydrate_ui_blocks(
    raw_json: str | None,
    req: AgentChatRequest,
    *,
    baseline_rom: Sequence[float] | None = None,
    safety_triggered: bool = False,
    thread_id: str | None = None,
    cooldown: UiBlockCooldownTracker | None = None,
) -> list[UiBlock]:
    """Validate, gate, enforce quota/cooldown, and hydrate real data into `UiBlock`s."""
    if not raw_json or safety_triggered or req.voiceMode:
        return []
    stripped_msg = req.message.strip()
    if len(stripped_msg) <= 10 and _GREETING_ONLY_RE.match(stripped_msg):
        return []

    try:
        loaded = json.loads(raw_json)
    except ValueError:
        return []

    if isinstance(loaded, dict):
        loaded = [loaded]
    if not isinstance(loaded, list):
        return []

    validated: list[UiBlock] = []
    for raw_item in loaded:
        if not isinstance(raw_item, dict):
            continue
        sanitized = _sanitize_raw_block_dict(raw_item)
        if sanitized is None:
            continue
        try:
            parsed = _UI_BLOCK_LIST_ADAPTER.validate_python([sanitized])
            validated.extend(parsed)
        except ValidationError:
            continue

    if not validated:
        return []

    # Hydrate real data & enforce quota: max 1 primary card + at most 1 quick_checkin
    primary_block: UiBlock | None = None
    checkin_block: QuickCheckinBlock | None = None

    for block in validated:
        if block.type in PRIMARY_BLOCK_TYPES:
            if primary_block is not None:
                continue
            if isinstance(block, MetricSpotlightBlock):
                hydrated = _hydrate_metric_spotlight(block, req)
                if hydrated is None:
                    continue
                primary_block = hydrated
            elif isinstance(block, VisualExplainerBlock):
                primary_block = block.model_copy(
                    update={
                        "params": _hydrate_visual_params(
                            block.params, block.visualId, req, baseline_rom
                        )
                    }
                )
            elif isinstance(block, GuidedStepTimerBlock):
                primary_block = block.model_copy(
                    update={
                        "params": _hydrate_visual_params(
                            block.params, block.visualId, req, baseline_rom
                        )
                    }
                )
        elif isinstance(block, QuickCheckinBlock):
            if checkin_block is None:
                checkin_block = block

    final_blocks: list[UiBlock] = []
    if primary_block is not None:
        final_blocks.append(primary_block)
    if checkin_block is not None:
        final_blocks.append(checkin_block)

    tracker = cooldown if cooldown is not None else default_cooldown_tracker
    allow_repeat = bool(_EXPLICIT_VISUAL_RE.search(stripped_msg))
    return tracker.filter_and_record(
        thread_id or req.threadId,
        final_blocks,
        allow_repeat=allow_repeat,
    )
