"""Cloud rehabilitation agent endpoints: status, prescription, confirmation, chat."""

from __future__ import annotations

import time

from fastapi import APIRouter, HTTPException, Query

from app.agent.coach_service import coach_service
from app.agent.prescription_engine import prescription_engine
from app.agent.retriever import retriever
from app.config import load_settings
from app.db import db
from app.models.schemas import (
    AgentChatRequest,
    AgentChatResponse,
    AgentConfirmRequest,
    AgentConfirmResponse,
    AgentPrescribeRequest,
    AgentStatusResponse,
    ChatThreadDetail,
    ChatThreadSummary,
    FiveDimAssessment,
    RehabPrescription,
    TrainingHandLiteral,
)

router = APIRouter(prefix="/api/agent", tags=["agent"])


def _load_hand_context(
    user_id: str, handedness: TrainingHandLiteral
) -> tuple[list[float] | None, list[float], FiveDimAssessment | None]:
    """Read per-hand baseline ROM, recent overall scores, and latest assessment."""
    baseline = db.get_latest_baseline(user_id=user_id, handedness=handedness)
    baseline_rom = baseline["fingerRom"] if baseline else None

    recent = db.list_sessions(user_id=user_id, handedness=handedness, limit=6)
    recent_scores = [
        float(s["overallScore"])
        for s in recent
        if s.get("overallScore") is not None
    ]
    latest_assessment: FiveDimAssessment | None = None
    for s in recent:
        if s.get("assessment") is not None:
            latest_assessment = FiveDimAssessment.model_validate(s["assessment"])
            break

    return baseline_rom, recent_scores, latest_assessment


@router.get("/status", response_model=AgentStatusResponse)
def get_agent_status() -> AgentStatusResponse:
    """Return runtime status of the cloud agent without exposing secrets."""
    cfg = load_settings()
    return AgentStatusResponse(
        llmMode=cfg.llm_mode,
        llmProvider=cfg.llm_provider,
        llmModel=cfg.llm_model,
        llmConfigured=cfg.llm_configured,
        knowledgeDocCount=retriever.doc_count,
    )


@router.post("/prescribe", response_model=RehabPrescription)
async def generate_prescription(
    payload: AgentPrescribeRequest,
) -> RehabPrescription:
    """Generate a RAG-grounded, safety-guarded prescription for the active hand."""
    baseline_rom, recent_scores, stored_assessment = _load_hand_context(
        payload.userId, payload.handedness
    )
    enriched_req = (
        payload
        if payload.latestAssessment is not None or stored_assessment is None
        else payload.model_copy(update={"latestAssessment": stored_assessment})
    )

    prescription = await prescription_engine.generate(
        enriched_req,
        baseline_rom=baseline_rom,
        recent_scores=recent_scores,
    )
    db.save_prescription(
        user_id=payload.userId,
        handedness=payload.handedness,
        prescription_dict=prescription.model_dump(),
        confirmed=False,
    )
    return prescription


@router.post("/confirm", response_model=AgentConfirmResponse)
def confirm_prescription(payload: AgentConfirmRequest) -> AgentConfirmResponse:
    """Persist a user-confirmed prescription for the selected hand."""
    adopted_at = int(time.time() * 1000)
    confirmed_rx = payload.prescription.model_copy(
        update={
            "handedness": payload.handedness,
            "userConfirmed": True,
            "adoptedAt": adopted_at,
        }
    )
    db.save_prescription(
        user_id=payload.userId,
        handedness=payload.handedness,
        prescription_dict=confirmed_rx.model_dump(),
        confirmed=True,
        adopted_at=adopted_at,
    )
    return AgentConfirmResponse(
        confirmed=True,
        prescriptionId=confirmed_rx.prescriptionId,
        handedness=payload.handedness,
        adoptedAt=adopted_at,
    )


@router.get("/prescription/latest", response_model=RehabPrescription | None)
def get_latest_prescription(
    userId: str = Query(default="default_user"),
    handedness: TrainingHandLiteral = Query(default="right"),
) -> RehabPrescription | None:
    """Return the latest confirmed prescription for a user and hand."""
    raw = db.get_latest_prescription(
        user_id=userId, handedness=handedness, confirmed_only=True
    )
    if raw is None:
        return None
    return RehabPrescription.model_validate(raw)


@router.post("/chat", response_model=AgentChatResponse)
async def chat_with_coach(payload: AgentChatRequest) -> AgentChatResponse:
    """Conversational AI rehabilitation assistant with persistent thread & 3-layer context."""
    baseline_rom, recent_scores, stored_assessment = _load_hand_context(
        payload.userId, payload.handedness
    )
    enriched_req = (
        payload
        if payload.latestAssessment is not None or stored_assessment is None
        else payload.model_copy(update={"latestAssessment": stored_assessment})
    )
    response = await coach_service.chat(
        enriched_req,
        baseline_rom=baseline_rom,
        recent_scores=recent_scores,
    )
    thread_id = db.append_chat_exchange(
        thread_id=payload.threadId,
        user_id=payload.userId,
        handedness=payload.handedness,
        user_message=payload.message,
        assistant_reply=response.reply,
        rolling_summary=payload.rollingSummary,
        assistant_meta={
            "generatedBy": response.generatedBy,
            "model": response.model,
            "safetyTriggered": response.safetyTriggered,
        },
    )
    return response.model_copy(update={"threadId": thread_id})


@router.get("/threads", response_model=list[ChatThreadSummary])
def list_chat_threads(
    userId: str = Query(default="default_user"),
    handedness: TrainingHandLiteral | None = Query(default=None),
    limit: int = Query(default=30, ge=1, le=100),
) -> list[ChatThreadSummary]:
    """List saved conversation threads newest-first."""
    rows = db.list_chat_threads(
        user_id=userId, handedness=handedness, limit=limit
    )
    return [ChatThreadSummary.model_validate(row) for row in rows]


@router.get("/threads/{thread_id}", response_model=ChatThreadDetail)
def get_chat_thread(thread_id: str) -> ChatThreadDetail:
    """Return one conversation thread and all its messages."""
    detail = db.get_chat_thread(thread_id)
    if detail is None:
        raise HTTPException(
            status_code=404, detail=f"Chat thread '{thread_id}' not found"
        )
    return ChatThreadDetail.model_validate(detail)


@router.delete("/threads/{thread_id}")
def delete_chat_thread(thread_id: str) -> dict[str, object]:
    """Delete a saved conversation thread."""
    deleted = db.delete_chat_thread(thread_id)
    if not deleted:
        raise HTTPException(
            status_code=404, detail=f"Chat thread '{thread_id}' not found"
        )
    return {"deleted": True, "threadId": thread_id}
