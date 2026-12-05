"""WebSocket Room Hub for real-time HandStateFrame fan-out and telemetry.

Manages isolated rooms (`rooms[roomId]`) with device publishers, viewer
subscribers, an in-memory ring buffer, batched SQLite recording, PING/PONG RTT
handling, and 1Hz TelemetryStats broadcasts.
"""

from __future__ import annotations

import asyncio
import json
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any

from fastapi import WebSocket
from pydantic import ValidationError

from app.db import DatabaseManager, db as default_db
from app.models.schemas import (
    ControlCommand,
    HandStateFrame,
    TelemetryStatsMessage,
)

MAX_RING_BUFFER_FRAMES = 3600
DB_FLUSH_BATCH_SIZE = 15


class RoomStatsTracker:
    """Computes real 1-second windowed FPS, bandwidth, and sequence drop rate."""

    def __init__(self, room_id: str) -> None:
        self.room_id = room_id
        self.active_source: str = "disconnected"
        self.latest_rtt_ms: float = 0.0
        self._window_start: float = time.monotonic()
        self._frames_in_window: int = 0
        self._uplink_bytes: int = 0
        self._downlink_bytes: int = 0
        self._last_seq: int | None = None
        self._expected_in_window: int = 0
        self._dropped_in_window: int = 0

    def record_uplink_frame(
        self, byte_count: int, seq: int, source: str
    ) -> None:
        self._frames_in_window += 1
        self._uplink_bytes += byte_count
        self.active_source = source
        if self._last_seq is not None and seq > self._last_seq:
            gap = seq - self._last_seq
            self._expected_in_window += gap
            if gap > 1:
                self._dropped_in_window += gap - 1
        else:
            self._expected_in_window += 1
        self._last_seq = seq

    def record_downlink_bytes(self, byte_count: int) -> None:
        self._downlink_bytes += byte_count

    def update_rtt(self, rtt_ms: float) -> None:
        if rtt_ms >= 0.0:
            self.latest_rtt_ms = round(rtt_ms, 2)

    def snapshot_and_reset(self) -> TelemetryStatsMessage:
        """Produce a 1Hz TelemetryStatsMessage and reset window counters."""
        now = time.monotonic()
        elapsed = max(now - self._window_start, 0.001)
        fps = round(self._frames_in_window / elapsed, 1)
        uplink_kbps = round((self._uplink_bytes / 1024.0) / elapsed, 2)
        downlink_kbps = round((self._downlink_bytes / 1024.0) / elapsed, 2)
        drop_rate = (
            round(self._dropped_in_window / self._expected_in_window, 4)
            if self._expected_in_window > 0
            else 0.0
        )

        self._window_start = now
        self._frames_in_window = 0
        self._uplink_bytes = 0
        self._downlink_bytes = 0
        self._expected_in_window = 0
        self._dropped_in_window = 0

        return TelemetryStatsMessage(
            fps=fps,
            rttMs=round(self.latest_rtt_ms, 2),
            uplinkKbps=uplink_kbps,
            downlinkKbps=downlink_kbps,
            dropRate=min(1.0, max(0.0, drop_rate)),
            activeSource=self.active_source,
            roomId=self.room_id,
        )


@dataclass
class RoomState:
    """Mutable state belonging to a single pairing room."""

    room_id: str
    devices: set[WebSocket] = field(default_factory=set)
    viewers: set[WebSocket] = field(default_factory=set)
    frame_buffer: deque[dict[str, Any]] = field(
        default_factory=lambda: deque(maxlen=MAX_RING_BUFFER_FRAMES)
    )
    pending_db_frames: dict[str, list[dict[str, Any]]] = field(
        default_factory=dict
    )
    active_session_id: str | None = None
    stats: RoomStatsTracker = field(init=False)
    telemetry_task: asyncio.Task[None] | None = None

    def __post_init__(self) -> None:
        self.stats = RoomStatsTracker(self.room_id)


class RoomHub:
    """Central WebSocket hub orchestrating devices, viewers, and recording."""

    def __init__(self, database: DatabaseManager | None = None) -> None:
        self._db = database or default_db
        self.rooms: dict[str, RoomState] = {}

    def set_database(self, database: DatabaseManager) -> None:
        self._db = database

    def _get_or_create_room(self, room_id: str) -> RoomState:
        room = self.rooms.get(room_id)
        if room is None:
            room = RoomState(room_id=room_id)
            self.rooms[room_id] = room
        return room

    def _ensure_telemetry_loop(self, room: RoomState) -> None:
        if room.telemetry_task is None or room.telemetry_task.done():
            room.telemetry_task = asyncio.create_task(
                self._telemetry_loop(room.room_id)
            )

    def _cleanup_room_if_empty(self, room_id: str) -> None:
        room = self.rooms.get(room_id)
        if room is None:
            return
        if not room.devices and not room.viewers:
            self.flush_room(room_id)
            if room.telemetry_task and not room.telemetry_task.done():
                room.telemetry_task.cancel()
            room.telemetry_task = None
            self.rooms.pop(room_id, None)

    def bind_session(self, room_id: str, session_id: str | None) -> None:
        """Bind or clear an active recording session ID for a room."""
        room = self._get_or_create_room(room_id)
        self.flush_room(room_id)
        room.active_session_id = session_id

    def flush_room(self, room_id: str) -> int:
        """Persist all buffered session frames for a room into SQLite."""
        room = self.rooms.get(room_id)
        if room is None:
            return 0
        written = 0
        for sid, batch in list(room.pending_db_frames.items()):
            if batch:
                written += self._db.append_frames(sid, batch)
                batch.clear()
            room.pending_db_frames.pop(sid, None)
        return written

    def flush_session(self, session_id: str) -> int:
        """Flush buffered frames belonging to a specific session across all rooms."""
        written = 0
        for room in self.rooms.values():
            batch = room.pending_db_frames.pop(session_id, None)
            if batch:
                written += self._db.append_frames(session_id, batch)
        return written

    async def connect_device(self, room_id: str, ws: WebSocket) -> None:
        await ws.accept()
        room = self._get_or_create_room(room_id)
        room.devices.add(ws)
        self._ensure_telemetry_loop(room)

    def disconnect_device(self, room_id: str, ws: WebSocket) -> None:
        room = self.rooms.get(room_id)
        if room is None:
            return
        room.devices.discard(ws)
        self.flush_room(room_id)
        if not room.devices:
            room.stats.active_source = "disconnected"
        self._cleanup_room_if_empty(room_id)

    async def connect_viewer(self, room_id: str, ws: WebSocket) -> None:
        await ws.accept()
        room = self._get_or_create_room(room_id)
        room.viewers.add(ws)
        self._ensure_telemetry_loop(room)

    def disconnect_viewer(self, room_id: str, ws: WebSocket) -> None:
        room = self.rooms.get(room_id)
        if room is None:
            return
        room.viewers.discard(ws)
        self._cleanup_room_if_empty(room_id)

    async def handle_device_message(
        self, room_id: str, ws: WebSocket, raw_text: str
    ) -> None:
        """Process an incoming message from a capture device socket."""
        room = self.rooms.get(room_id)
        if room is None:
            return

        payload = _safe_parse_json(raw_text)
        if payload is None:
            await _send_error(ws, "invalid_json", "Message must be valid JSON")
            return

        msg_type = payload.get("type")
        if msg_type == "control_cmd":
            await self._handle_device_command(room, ws, payload)
            return

        if msg_type == "hand_frame":
            await self._handle_hand_frame(room, ws, payload, len(raw_text.encode("utf-8")))
            return

        await _send_error(ws, "unknown_type", f"Unsupported type: {msg_type}")

    async def handle_viewer_message(
        self, room_id: str, ws: WebSocket, raw_text: str
    ) -> None:
        """Process an incoming command or heartbeat from a viewer socket."""
        room = self.rooms.get(room_id)
        if room is None:
            return

        payload = _safe_parse_json(raw_text)
        if payload is None:
            await _send_error(ws, "invalid_json", "Message must be valid JSON")
            return

        try:
            cmd = ControlCommand.model_validate(payload)
        except ValidationError as exc:
            await _send_error(ws, "invalid_command", exc.errors()[0]["msg"])
            return

        if cmd.cmd == "PING":
            await self._reply_pong(ws, room, cmd)
            return

        if cmd.cmd == "PONG":
            _record_rtt_from_payload(room, cmd.payload)
            return

        if cmd.cmd == "START_TASK":
            session_id = cmd.payload.get("sessionId")
            if isinstance(session_id, str) and session_id:
                room.active_session_id = session_id
        elif cmd.cmd == "STOP_TASK":
            self.flush_room(room_id)
            room.active_session_id = None

        serialized = cmd.model_dump_json()
        await self._broadcast(room.devices, serialized, room)
        if cmd.cmd in ("APPLY_PRESCRIPTION", "REALTIME_COACH_TIP"):
            await self._broadcast(room.viewers, serialized, room, exclude=ws)

    async def _handle_device_command(
        self, room: RoomState, ws: WebSocket, payload: dict[str, Any]
    ) -> None:
        try:
            cmd = ControlCommand.model_validate(payload)
        except ValidationError as exc:
            await _send_error(ws, "invalid_command", exc.errors()[0]["msg"])
            return

        if cmd.cmd == "PING":
            await self._reply_pong(ws, room, cmd)
            return

        if cmd.cmd == "PONG":
            _record_rtt_from_payload(room, cmd.payload)
            return

        await self._broadcast(room.viewers, cmd.model_dump_json(), room)

    async def _handle_hand_frame(
        self,
        room: RoomState,
        ws: WebSocket,
        payload: dict[str, Any],
        byte_count: int,
    ) -> None:
        try:
            frame = HandStateFrame.model_validate(payload)
        except ValidationError as exc:
            await _send_error(ws, "invalid_frame", exc.errors()[0]["msg"])
            return

        if frame.sessionId is None and room.active_session_id is not None:
            frame = frame.model_copy(
                update={"sessionId": room.active_session_id}
            )

        frame_dict = frame.model_dump()
        room.stats.record_uplink_frame(byte_count, frame.seq, frame.source)
        room.frame_buffer.append(frame_dict)

        if frame.sessionId:
            batch = room.pending_db_frames.setdefault(frame.sessionId, [])
            batch.append(frame_dict)
            if len(batch) >= DB_FLUSH_BATCH_SIZE:
                self._db.append_frames(frame.sessionId, batch)
                batch.clear()

        if room.viewers:
            serialized = json.dumps(frame_dict, separators=(",", ":"))
            await self._broadcast(room.viewers, serialized, room)

    async def _reply_pong(
        self, ws: WebSocket, room: RoomState, ping_cmd: ControlCommand
    ) -> None:
        now_ms = int(time.time() * 1000)
        client_ts = ping_cmd.payload.get("clientTs", ping_cmd.ts)
        reported_rtt = ping_cmd.payload.get("lastRttMs")
        if isinstance(reported_rtt, (int, float)) and reported_rtt >= 0:
            room.stats.update_rtt(float(reported_rtt))

        pong = ControlCommand(
            cmd="PONG",
            ts=now_ms,
            payload={"clientTs": client_ts, "serverTs": now_ms},
        )
        encoded = pong.model_dump_json()
        room.stats.record_downlink_bytes(len(encoded.encode("utf-8")))
        await ws.send_text(encoded)

    async def _broadcast(
        self,
        targets: set[WebSocket],
        text: str,
        room: RoomState,
        exclude: WebSocket | None = None,
    ) -> None:
        if not targets:
            return
        recipients = [sock for sock in list(targets) if sock is not exclude]
        if not recipients:
            return
        byte_len = len(text.encode("utf-8"))
        results = await asyncio.gather(
            *(sock.send_text(text) for sock in recipients),
            return_exceptions=True,
        )
        for sock, result in zip(recipients, results):
            if isinstance(result, Exception):
                targets.discard(sock)
            else:
                room.stats.record_downlink_bytes(byte_len)

    async def _telemetry_loop(self, room_id: str) -> None:
        """Broadcast TelemetryStats to viewers in the room once per second."""
        try:
            while True:
                await asyncio.sleep(1.0)
                room = self.rooms.get(room_id)
                if room is None or (not room.devices and not room.viewers):
                    break
                stats_msg = room.stats.snapshot_and_reset()
                if room.viewers:
                    await self._broadcast(
                        room.viewers, stats_msg.model_dump_json(), room
                    )
        except asyncio.CancelledError:
            return

    async def shutdown(self) -> None:
        """Flush all pending recordings and cancel background telemetry tasks."""
        for room_id in list(self.rooms.keys()):
            self.flush_room(room_id)
            room = self.rooms[room_id]
            if room.telemetry_task and not room.telemetry_task.done():
                room.telemetry_task.cancel()
        self.rooms.clear()


def _safe_parse_json(raw_text: str) -> dict[str, Any] | None:
    try:
        parsed = json.loads(raw_text)
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, dict) else None


def _record_rtt_from_payload(room: RoomState, payload: dict[str, Any]) -> None:
    client_ts = payload.get("clientTs")
    if isinstance(client_ts, (int, float)):
        rtt = max(0.0, time.time() * 1000.0 - float(client_ts))
        room.stats.update_rtt(rtt)


async def _send_error(ws: WebSocket, code: str, message: str) -> None:
    await ws.send_text(
        json.dumps(
            {"v": 1, "type": "error", "code": code, "message": message},
            separators=(",", ":"),
        )
    )


room_hub = RoomHub()
