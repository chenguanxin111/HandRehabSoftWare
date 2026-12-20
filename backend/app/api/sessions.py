"""Training session creation, offline batch sync, listing, deletion, and replay."""

from __future__ import annotations

from fastapi import APIRouter, Header, HTTPException, Query

from app.api.auth import resolve_authorized_user
from app.db import db
from app.evaluator.five_dim import evaluate_five_dim
from app.models.schemas import (
    CreateSessionRequest,
    CreateSessionResponse,
    GameHistoryPage,
    HandStateFrame,
    ReplayEvent,
    ReplayResponse,
    SessionSummary,
    SyncedSessionResult,
    SyncSessionsRequest,
    SyncSessionsResponse,
    TrainingHandLiteral,
)
from app.ws.room_hub import room_hub

router = APIRouter(prefix="/api/sessions", tags=["sessions"])


@router.post("", response_model=CreateSessionResponse)
def create_session(
    payload: CreateSessionRequest,
    authorization: str | None = Header(default=None),
) -> CreateSessionResponse:
    """Create a new training session and optionally bind it to an active room."""
    effective_uid = resolve_authorized_user(authorization, payload.userId)
    if payload.source == "mock_glove":
        raise HTTPException(422, "simulation_excluded")
    session_id = db.create_session(
        user_id=effective_uid,
        mode=payload.mode,
        source=payload.source,
        prescription_id=payload.prescriptionId,
        handedness=payload.handedness,
    )
    if payload.roomId:
        room_hub.bind_session(payload.roomId, session_id)
    return CreateSessionResponse(sessionId=session_id)


@router.post("/sync", response_model=SyncSessionsResponse)
def sync_sessions(
    payload: SyncSessionsRequest,
    authorization: str | None = Header(default=None),
) -> SyncSessionsResponse:
    """Idempotently sync offline mobile training sessions & frames to cloud SQLite.

    If a session arrives with frames but without an assessment (or needs server
    verification), runs the deterministic Python 5-dimensional evaluator.
    Baseline sessions (`mode == 'baseline_rom'`) also refresh the per-hand baseline.
    """
    top_uid = resolve_authorized_user(authorization, payload.userId)
    for entry in payload.sessions:
        if any(frame.source == "mock_glove" for frame in entry.frames or []) or (
            entry.assessment and "mock_glove" in entry.assessment.dataHonesty.sourcesUsed
        ):
            raise HTTPException(422, "simulation_excluded")
        if entry.userId != "default_user" and resolve_authorized_user(authorization, entry.userId) != top_uid:
            raise HTTPException(403, "cross_account_forbidden")
        if entry.assessment and (entry.assessment.sessionId != entry.sessionId or entry.assessment.mode != entry.mode):
            raise HTTPException(422, "assessment_mismatch")
        if entry.assessment and entry.assessment.execution:
            run = entry.assessment.execution
            sources = entry.assessment.dataHonesty.sourcesUsed
            if (len(sources) != 1 or sources[0] not in ("vision_front", "vision_rear")
                    or abs(entry.assessment.durationSec * 1000 - run.activeMs) > 51
                    or any(f.source != sources[0] or f.handedness != entry.handedness for f in entry.frames)):
                raise HTTPException(422, "invalid_execution_source")
        existing = db.get_session(entry.sessionId)
        if existing and existing["userId"] != top_uid:
            raise HTTPException(403, "cross_account_forbidden")
    results: list[SyncedSessionResult] = []
    for item in payload.sessions:
        uid = top_uid
        assessment = item.assessment
        re_evaluated = False

        if item.mode == "twin_single_finger":
            # Without the target and tracker metadata we cannot reconstruct a
            # single-finger assessment from a sparse replay. Never score a hand.
            if assessment:
                assessment = assessment.model_copy(update={
                    "mode": item.mode, "fingerStatus": None, "weakestFinger": -1, "clinicalRef": None,
                    "evidence": [e for e in assessment.evidence if e.dimension == "completion"],
                    "syncStatus": "synced",
                })
        elif assessment is None and item.frames:
            baseline = db.get_latest_baseline(uid, item.handedness)
            assessment = evaluate_five_dim(
                session_id=item.sessionId,
                mode=item.mode,
                frames=item.frames,
                completed_reps=item.completedReps,
                target_reps=item.targetReps,
                baseline_rom=baseline["fingerRom"] if baseline else None,
            )
            re_evaluated = True
        elif assessment is not None:
            assessment = assessment.model_copy(update={"syncStatus": "synced"})

        source = (
            item.frames[0].source
            if item.frames
            else (
                assessment.dataHonesty.sourcesUsed[0]
                if assessment and assessment.dataHonesty.sourcesUsed
                else "vision_rear"
            )
        )
        if item.game:
            # Older devices saved only visual game outcomes, not camera facing.
            source = "vision"
        # Older clients may still include replay frames and free text for numbered accounts.
        minimal = uid.startswith("hrp_")
        frames_dicts = [] if minimal else [f.model_dump() for f in item.frames]
        assessment_dict = assessment.model_dump() if assessment is not None else None
        if minimal and assessment_dict is not None:
            if source not in {"vision_rear", "vision_front", "ble_glove", "fusion"}:
                raise HTTPException(422, "invalid_source")
            assessment_dict.update(
                evidence=[], clinicalRef=None,
                userFeedback=dict(fatigue=assessment.userFeedback.fatigue, mood="unknown", note=""),
                dataHonesty=dict(
                    sourcesUsed=[s for s in assessment.dataHonesty.sourcesUsed
                                 if s in ("vision_rear", "vision_front", "ble_glove", "fusion")],
                    missingChannels=[s for s in assessment.dataHonesty.missingChannels
                                     if s in ("imu", "tension5")], note=""
                ),
            )
            if assessment_dict["singleFinger"]:
                assessment_dict["singleFinger"]["uncountedReasons"] = []

        try:
            status, frame_count = db.upsert_synced_session(
                session_id=item.sessionId,
                user_id=uid,
                mode=item.mode,
                handedness=item.handedness,
                source=source,
                created_at=item.createdAt,
                completed_reps=item.completedReps,
                target_reps=item.targetReps,
                assessment_dict=assessment_dict,
                frames=frames_dicts,
                game=item.game.model_dump() if item.game else None,
            )

        except ValueError as exc:
            raise HTTPException(409, "session_conflict") from exc
        except PermissionError as exc:
            raise HTTPException(403, "cross_account_forbidden") from exc

        if item.mode == "baseline_rom" and assessment is not None:
            db.save_baseline(
                user_id=uid,
                handedness=item.handedness,
                finger_rom=list(assessment.fingerRom),
                finger_min_extension=[0.0, 0.0, 0.0, 0.0, 0.0],
                source=source,
                created_at=item.createdAt,
            )

        results.append(
            SyncedSessionResult(
                sessionId=item.sessionId,
                status=status,  # type: ignore[arg-type]
                frameCount=frame_count,
                reEvaluated=re_evaluated,
                overallScore=assessment.overall if assessment and assessment.mode != "twin_single_finger" else None,
            )
        )

    return SyncSessionsResponse(syncedCount=sum(r.status != "deleted" for r in results), results=results)


@router.get("", response_model=list[SessionSummary])
def list_sessions(
    userId: str | None = Query(default=None),
    handedness: TrainingHandLiteral | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=200),
    excludeGames: bool = Query(default=False),
    authorization: str | None = Header(default=None),
) -> list[SessionSummary]:
    """List recent training sessions ordered newest first with optional hand filter."""
    effective_uid = resolve_authorized_user(authorization, userId)
    rows = db.list_sessions(user_id=effective_uid, handedness=handedness, limit=limit, exclude_games=excludeGames)
    return [SessionSummary.model_validate(row) for row in rows]


@router.get("/games", response_model=GameHistoryPage)
def game_history(
    userId: str | None = Query(default=None),
    after: str = Query(default="", max_length=128),
    limit: int = Query(default=80, ge=1, le=100),
    authorization: str | None = Header(default=None),
) -> GameHistoryPage:
    uid = resolve_authorized_user(authorization, userId)
    return GameHistoryPage.model_validate(db.game_history(uid, after, limit))


@router.delete("/{session_id}")
def delete_session(
    session_id: str,
    game: bool = Query(default=False),
    authorization: str | None = Header(default=None),
) -> dict[str, object]:
    """Delete a persisted training session and its frames (owner-checked)."""
    session = db.get_session(session_id)
    if session is None:
        if game and authorization:
            uid = resolve_authorized_user(authorization)
            db.delete_session(session_id, uid, game=True)
            return {"deleted": True, "sessionId": session_id}
        raise HTTPException(
            status_code=404, detail=f"Session '{session_id}' not found"
        )
    owner = str(session.get("userId") or "")
    resolve_authorized_user(authorization, owner)
    db.delete_session(session_id, owner)
    return {"deleted": True, "sessionId": session_id}


@router.get("/{session_id}/replay", response_model=ReplayResponse)
def get_session_replay(
    session_id: str,
    limit: int = Query(default=10000, ge=1, le=50000),
    authorization: str | None = Header(default=None),
) -> ReplayResponse:
    """Flush pending frames and return chronological replay data for a session."""
    room_hub.flush_session(session_id)
    session = db.get_session(session_id)
    if session is None:
        raise HTTPException(
            status_code=404, detail=f"Session '{session_id}' not found"
        )
    owner = str(session.get("userId") or "")
    resolve_authorized_user(authorization, owner)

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
