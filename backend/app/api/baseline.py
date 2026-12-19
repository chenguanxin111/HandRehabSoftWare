"""Per-hand baseline ROM persistence endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Header, HTTPException, Query

from app.api.auth import resolve_authorized_user
from app.db import db
from app.models.schemas import (
    BaselineRecord,
    BaselineUpsertRequest,
    TrainingHandLiteral,
)

router = APIRouter(prefix="/api/baseline", tags=["baseline"])


@router.get("", response_model=BaselineRecord | None)
def get_baseline(
    userId: str = Query(default="default_user"),
    handedness: TrainingHandLiteral = Query(default="right"),
    authorization: str | None = Header(default=None),
) -> BaselineRecord | None:
    """Fetch the latest ROM baseline for a given user and hand (or null if none)."""
    effective_uid = resolve_authorized_user(authorization, userId)
    row = db.get_latest_baseline(user_id=effective_uid, handedness=handedness)
    if row is None or row["source"] == "mock_glove":
        return None
    return BaselineRecord.model_validate(row)


@router.post("", response_model=BaselineRecord)
def upsert_baseline(
    payload: BaselineUpsertRequest,
    authorization: str | None = Header(default=None),
) -> BaselineRecord:
    """Save a new per-hand baseline ROM snapshot."""
    effective_uid = resolve_authorized_user(authorization, payload.userId)
    if payload.source == "mock_glove":
        raise HTTPException(422, "simulation_excluded")
    saved = db.save_baseline(
        user_id=effective_uid,
        handedness=payload.handedness,
        finger_rom=payload.fingerRom,
        finger_min_extension=payload.fingerMinExtension,
        source=payload.source,
        created_at=payload.capturedAt,
    )
    return BaselineRecord.model_validate(saved)
