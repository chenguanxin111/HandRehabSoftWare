"""Training session creation, listing, and recorded frame replay endpoints."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from app.db import db
from app.models.schemas import (
    CreateSessionRequest,
    CreateSessionResponse,
    HandStateFrame,
    ReplayEvent,
    ReplayResponse,
    SessionSummary,
)
from app.ws.room_hub import room_hub

router = APIRouter(prefix="/api/sessions", tags=["sessions"])


@router.post("", response_model=CreateSessionResponse)
def create_session(payload: CreateSessionRequest) -> CreateSessionResponse:
    """Create a new training session and optionally bind it to an active room."""
    session_id = db.create_session(
        user_id=payload.userId,
        mode=payload.mode,
        source=payload.source,
        prescription_id=payload.prescriptionId,
    )
    if payload.roomId:
        room_hub.bind_session(payload.roomId, session_id)
    return CreateSessionResponse(sessionId=session_id)


@router.get("", response_model=list[SessionSummary])
def list_sessions(
    userId: str | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=200),
) -> list[SessionSummary]:
    """List recent training sessions ordered newest first."""
    rows = db.list_sessions(user_id=userId, limit=limit)
    return [SessionSummary.model_validate(row) for row in rows]


@router.get("/{session_id}/replay", response_model=ReplayResponse)
def get_session_replay(
    session_id: str,
    limit: int = Query(default=10000, ge=1, le=50000),
) -> ReplayResponse:
    """Flush pending frames and return chronological replay data for a session."""
    room_hub.flush_session(session_id)
    session = db.get_session(session_id)
    if session is None:
        raise HTTPException(
            status_code=404, detail=f"Session '{session_id}' not found"
        )

    raw_frames = db.get_session_frames(session_id, limit=limit)
    validated_frames = [
        HandStateFrame.model_validate(item) for item in raw_frames
    ]
    events = _extract_key_events(validated_frames)

    return ReplayResponse(
        sessionId=session["sessionId"],
        mode=session["mode"],
        source=session["source"],
        frameCount=len(validated_frames),
        frames=validated_frames,
        events=events,
    )


def _extract_key_events(frames: list[HandStateFrame]) -> list[ReplayEvent]:
    """Build lightweight timeline markers (start, peak flexion, end)."""
    if not frames:
        return []
    events: list[ReplayEvent] = [
        ReplayEvent(
            ts=frames[0].ts,
            seq=frames[0].seq,
            label="start",
            detail="会话开始",
        )
    ]
    peak_frame = max(
        frames,
        key=lambda f: sum(sum(finger) for finger in f.angles15),
    )
    if peak_frame.seq != frames[0].seq and peak_frame.seq != frames[-1].seq:
        avg_flex = sum(sum(finger) for finger in peak_frame.angles15) / 15.0
        events.append(
            ReplayEvent(
                ts=peak_frame.ts,
                seq=peak_frame.seq,
                label="peak_flexion",
                detail=f"最大屈曲峰值 (均值 {avg_flex:.1f}°)",
            )
        )
    if len(frames) > 1:
        events.append(
            ReplayEvent(
                ts=frames[-1].ts,
                seq=frames[-1].seq,
                label="end",
                detail="会话结束",
            )
        )
    return events
