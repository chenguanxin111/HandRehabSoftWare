"""Per-hand baseline ROM persistence endpoints."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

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
) -> BaselineRecord | None:
    """Fetch the latest ROM baseline for a given user and hand (or null if none)."""
    row = db.get_latest_baseline(user_id=userId, handedness=handedness)
    if row is None or row["source"] == "mock_glove":
        return None
    return BaselineRecord.model_validate(row)


@router.post("", response_model=BaselineRecord)
def upsert_baseline(payload: BaselineUpsertRequest) -> BaselineRecord:
    """Save a new per-hand baseline ROM snapshot."""
    if payload.source == "mock_glove":
        raise HTTPException(422, "simulation_excluded")
    saved = db.save_baseline(
        user_id=payload.userId,
        handedness=payload.handedness,
        finger_rom=payload.fingerRom,
        finger_min_extension=payload.fingerMinExtension,
        source=payload.source,
        created_at=payload.capturedAt,
    )
    return BaselineRecord.model_validate(saved)
