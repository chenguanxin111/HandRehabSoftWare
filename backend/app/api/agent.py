"""Cloud rehabilitation agent endpoints: status, prescription, confirmation, chat, voice."""

from __future__ import annotations

import base64
import binascii
import json
import time
from typing import AsyncIterator

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import ValidationError
from starlette.datastructures import UploadFile

from app.api.auth import resolve_authorized_user
from app.agent.triage import ACTIVITY_LIMIT, CARE, STOP, has_observation, has_pain_or_spasm_signal, limits
from app.agent.coach_service import coach_service
from app.agent.prescription_engine import prescription_engine
from app.agent.retriever import retriever
from app.agent.voice_service import voice_service
from app.config import load_settings
from app.db import db
from app.models.schemas import (
    AgentAsrJsonRequest,
    AgentAsrResponse,
    AgentChatRequest,
    AgentChatResponse,
    CoachPreferences,
    AgentConfirmRequest,
    AgentConfirmResponse,
    AgentPrescribeRequest,
    AgentStatusResponse,
    AgentTtsRequest,
    ChatThreadDetail,
    ChatThreadSummary,
    FiveDimAssessment,
    RehabPrescription,
    TrainingHandLiteral,
)

router = APIRouter(prefix="/api/agent", tags=["agent"])

# 30 秒 16kHz/16bit 单声道 WAV 的 base64 约 1.3MB，上限预留余量
_MAX_AUDIO_BYTES = 4 * 1024 * 1024

_ASR_READ_ERRORS: dict[str, tuple[int, str]] = {
    "audio_too_large": (413, "录音文件过大，请缩短后重试"),
    "unsupported_media_type": (415, "请上传 WAV 文件或 JSON audioBase64"),
    "invalid_request": (400, "请求格式不正确"),
    "invalid_audio": (400, "音频数据无法解码"),
}
_ASR_FAILURES: dict[str, str] = {
    "not_configured": "云端语音识别尚未配置",
    "empty_audio": "录音内容为空",
    "timeout": "云端语音识别超时",
    "network_error": "无法连接语音识别服务",
    "upstream_error": "云端语音识别服务返回错误",
    "no_speech": "没有识别到您说的话哦",
    "empty_transcript": "没有识别到您说的话哦",
    "internal_error": "云端语音识别发生内部错误",
}


def _voice_error(status_code: int, code: str, message: str) -> JSONResponse:
    """Stable error shape for voice endpoints so the app can switch to its fallback."""
    return JSONResponse(
        status_code=status_code, content={"code": code, "message": message}
    )


def _latest_observation(uid: str, hand: TrainingHandLiteral) -> FiveDimAssessment | None:
    """Include single finger fatigue for safety, even though scores are not comparable."""
    for row in db.list_sessions(user_id=uid, handedness=hand, limit=10):
        if row["source"] in ("vision_front", "vision_rear") and row.get("assessment"):
            result = FiveDimAssessment.model_validate(row["assessment"])
            if "mock_glove" not in result.dataHonesty.sourcesUsed:
                return result
    return None


def _load_hand_context(
    user_id: str, handedness: TrainingHandLiteral
) -> tuple[list[float] | None, list[float], FiveDimAssessment | None]:
    """Read per-hand baseline ROM, recent overall scores, and latest assessment."""
    baseline = db.get_latest_baseline(user_id=user_id, handedness=handedness)
    baseline_rom = baseline["fingerRom"] if baseline and baseline["source"] in ("vision_front", "vision_rear") else None

    recent = db.list_sessions(user_id=user_id, handedness=handedness, limit=6, exclude_games=True)
    recent = [row for row in recent if row["mode"] != "twin_single_finger" and row["source"] in ("vision_front", "vision_rear")
              and "mock_glove" not in ((row.get("assessment") or {}).get("dataHonesty") or {}).get("sourcesUsed", [])]
    # Historical rows do not carry a comparable scoring version. Never infer
    # recovery by aggregating different exercises.
    recent_scores: list[float] = []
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
    authorization: str | None = Header(default=None),
) -> RehabPrescription:
    """Generate a RAG-grounded, safety-guarded prescription for the active hand."""
    effective_uid = resolve_authorized_user(authorization, payload.userId)
    baseline_rom, recent_scores, stored_assessment = _load_hand_context(
        effective_uid, payload.handedness
    )
    enriched_req = (
        payload
        if (payload.latestAssessment is not None and payload.latestAssessment.mode not in ("twin_single_finger", "game_orchard", "game_table_tennis"))
        else payload.model_copy(update={"latestAssessment": stored_assessment})
    )

    finger, minutes = limits(payload.userNote)
    latest = _latest_observation(effective_uid, payload.handedness)
    if (ACTIVITY_LIMIT.search(payload.userNote) or STOP.search(payload.userNote)
            or (latest and latest.userFeedback.fatigue >= 4)
            or has_pain_or_spasm_signal(payload.userNote) or payload.fatigue >= 4 or CARE.search(payload.userNote)
            or (payload.latestAssessment and payload.latestAssessment.userFeedback.fatigue >= 4)
            or (authorization and db.coach_preferences(effective_uid, payload.handedness).get("reason") == "discomfort")):
        raise HTTPException(409, "safety_review_required")
    if (finger is not None or any(word in payload.userNote for word in ("单指", "打球", "乒乓", "手套"))
            or (minutes is not None and minutes < 3)):
        raise HTTPException(409, "unsupported_request")
    if enriched_req.latestAssessment and not has_observation(enriched_req.latestAssessment):
        raise HTTPException(409, "calibration_required")
    if not enriched_req.latestAssessment and not any(payload.fingerRom or baseline_rom or []):
        raise HTTPException(409, "calibration_required")
    prescription = await prescription_engine.generate(
        enriched_req,
        baseline_rom=baseline_rom,
        recent_scores=recent_scores,
    )
    saved_dict, _, _ = db.save_prescription(
        user_id=effective_uid,
        handedness=payload.handedness,
        prescription_dict=prescription.model_dump(),
        confirmed=False,
    )
    return RehabPrescription.model_validate(saved_dict)


@router.post("/confirm", response_model=AgentConfirmResponse)
def confirm_prescription(
    payload: AgentConfirmRequest,
    authorization: str | None = Header(default=None),
) -> AgentConfirmResponse:
    """Persist a user-confirmed prescription with monotonic versioning & idempotency."""
    effective_uid = resolve_authorized_user(authorization, payload.userId)
    rx = payload.prescription
    if (rx.handedness and rx.handedness != payload.handedness) or not rx.planSummary or not (
        20 <= rx.targetFlexionDeg <= 90 and rx.holdMs <= 3000 and rx.planSummary.cycles <= 5
    ):
        raise HTTPException(409, "invalid_task")
    adopted_at = int(time.time() * 1000)
    candidate = payload.prescription.model_copy(
        update={
            "handedness": payload.handedness,
            "userConfirmed": True,
            "adoptedAt": adopted_at,
        }
    )
    try:
        saved_dict, version, replayed = db.save_prescription(
            user_id=effective_uid,
            handedness=payload.handedness,
            prescription_dict=candidate.model_dump(),
            confirmed=True,
            adopted_at=adopted_at,
            client_event_id=payload.clientEventId,
        )
    except PermissionError:
        raise HTTPException(403, "cross_account_forbidden")
    except ValueError as exc:
        if str(exc) == "prescription_revoked":
            raise HTTPException(409, "prescription_revoked")
        raise HTTPException(400, str(exc))
    return AgentConfirmResponse(
        confirmed=True,
        prescriptionId=str(saved_dict["prescriptionId"]),
        handedness=payload.handedness,
        adoptedAt=int(saved_dict.get("adoptedAt") or adopted_at),
        version=version,
        status="adopted",
        idempotentReplay=replayed,
    )


@router.post("/prescription/{prescription_id}/revoke")
def revoke_prescription(
    prescription_id: str,
    userId: str = Query(default="default_user"),
    authorization: str | None = Header(default=None),
) -> dict[str, object]:
    """Revoke a previously issued or adopted prescription (owner-checked)."""
    effective_uid = resolve_authorized_user(authorization, userId)
    try:
        updated = db.revoke_prescription(
            user_id=effective_uid, prescription_id=prescription_id
        )
    except PermissionError:
        raise HTTPException(403, "cross_account_forbidden")
    if updated is None:
        raise HTTPException(404, "prescription_not_found")
    return {
        "revoked": True,
        "prescriptionId": updated["prescriptionId"],
        "version": updated["version"],
        "status": updated["status"],
    }


@router.get("/prescription/latest", response_model=RehabPrescription | None)
def get_latest_prescription(
    userId: str = Query(default="default_user"),
    handedness: TrainingHandLiteral = Query(default="right"),
    authorization: str | None = Header(default=None),
) -> RehabPrescription | None:
    """Return the latest active confirmed prescription for a user and hand."""
    effective_uid = resolve_authorized_user(authorization, userId)
    raw = db.get_latest_prescription(
        user_id=effective_uid, handedness=handedness, confirmed_only=True
    )
    if raw is None:
        return None
    return RehabPrescription.model_validate(raw)


def _memory_owner(authorization: str | None) -> str:
    if not authorization:
        raise HTTPException(401, "authentication_required")
    return resolve_authorized_user(authorization)


@router.get("/preferences/{hand}", response_model=CoachPreferences)
def get_preferences(hand: TrainingHandLiteral, authorization: str | None = Header(default=None)):
    return db.coach_preferences(_memory_owner(authorization), hand)


@router.put("/preferences/{hand}", response_model=CoachPreferences)
def put_preferences(hand: TrainingHandLiteral, payload: CoachPreferences,
                    authorization: str | None = Header(default=None)):
    try:
        return db.coach_preferences(_memory_owner(authorization), hand, payload.model_dump())
    except ValueError:
        raise HTTPException(409, "memory_conflict")


def _prepare_chat(payload: AgentChatRequest, uid: str, authorization: str | None):
    if payload.threadId and not db.thread_matches(payload.threadId, uid, payload.handedness):
        raise HTTPException(403, "thread_owner_mismatch")
    baseline, scores, whole = _load_hand_context(uid, payload.handedness)
    prefs = None
    if authorization:
        saved = CoachPreferences.model_validate(db.coach_preferences(uid, payload.handedness))
        if saved.enabled and (payload.memoryRevision is None or saved.revision == payload.memoryRevision):
            prefs = saved
    incoming = payload.latestAssessment
    if incoming and incoming.mode not in ("twin_single_finger", "game_orchard", "game_table_tennis") and has_observation(incoming):
        whole = incoming
    review = incoming if incoming and has_observation(incoming) else None
    latest = _latest_observation(uid, payload.handedness)
    if not review:
        review = latest
    fatigue = max(payload.fatigue, review.userFeedback.fatigue if review else 0,
                  latest.userFeedback.fatigue if latest else 0)
    req = payload.model_copy(update={
        "userId": uid, "recentScores": [], "latestAssessment": whole, "review": review, "preferences": prefs, "fatigue": fatigue,
        "availableMinutes": payload.availableMinutes or (prefs.minutes if prefs else None),
    })
    return req, baseline, scores


@router.post("/chat", response_model=AgentChatResponse)
async def chat_with_coach(
    payload: AgentChatRequest,
    authorization: str | None = Header(default=None),
) -> AgentChatResponse:
    """Conversational AI rehabilitation assistant with persistent thread & 3-layer context."""
    effective_uid = resolve_authorized_user(authorization, payload.userId)
    enriched_req, baseline_rom, recent_scores = _prepare_chat(payload, effective_uid, authorization)

    response = await coach_service.chat(
        enriched_req,
        baseline_rom=baseline_rom,
        recent_scores=recent_scores,
    )
    if response.prescriptionCard:
        db.save_prescription(user_id=effective_uid, handedness=payload.handedness,
                             prescription_dict=response.prescriptionCard.model_dump(), confirmed=False)
    thread_id = db.append_chat_exchange(
        thread_id=payload.threadId,
        user_id=effective_uid,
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


@router.post("/chat/stream")
async def chat_with_coach_stream(
    payload: AgentChatRequest,
    authorization: str | None = Header(default=None),
) -> StreamingResponse:
    """Server-Sent Events streaming chat endpoint for low-latency text + sentence-sliced TTS."""
    effective_uid = resolve_authorized_user(authorization, payload.userId)
    enriched_req, baseline_rom, recent_scores = _prepare_chat(payload, effective_uid, authorization)

    async def event_stream() -> AsyncIterator[str]:
        async for item in coach_service.chat_stream(
            enriched_req,
            baseline_rom=baseline_rom,
            recent_scores=recent_scores,
        ):
            ev = item["event"]
            if ev == "delta":
                data = json.dumps({"delta": item["delta"]}, ensure_ascii=False)
                yield f"event: delta\ndata: {data}\n\n"
            elif ev == "done":
                response: AgentChatResponse = item["response"]
                if response.prescriptionCard:
                    db.save_prescription(user_id=effective_uid, handedness=payload.handedness,
                                         prescription_dict=response.prescriptionCard.model_dump(), confirmed=False)
                thread_id = db.append_chat_exchange(
                    thread_id=payload.threadId,
                    user_id=effective_uid,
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
                final_payload = response.model_copy(
                    update={"threadId": thread_id}
                ).model_dump_json()
                yield f"event: done\ndata: {final_payload}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


async def _read_wav_upload(request: Request) -> tuple[bytes | None, str | None]:
    """Extract raw WAV bytes from a multipart file or JSON `audioBase64` body.

    Returns `(audio, None)` or `(None, error_code)`.
    """
    content_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    content_length = request.headers.get("content-length")
    if content_length and content_length.isdigit() and int(content_length) > _MAX_AUDIO_BYTES:
        return None, "audio_too_large"

    if content_type == "application/json":
        try:
            payload = AgentAsrJsonRequest.model_validate_json(await request.body())
        except ValidationError:
            return None, "invalid_request"
        try:
            audio = base64.b64decode(payload.audioBase64, validate=False)
        except (ValueError, binascii.Error):
            return None, "invalid_audio"
    elif content_type == "multipart/form-data":
        try:
            form = await request.form(max_files=1, max_fields=4)
            upload = next((v for v in form.values() if isinstance(v, UploadFile)), None)
            if upload is None:
                return None, "invalid_request"
            audio = await upload.read()
        except Exception:
            return None, "invalid_request"
    else:
        return None, "unsupported_media_type"

    if not audio:
        return None, "invalid_audio"
    if len(audio) > _MAX_AUDIO_BYTES:
        return None, "audio_too_large"
    return audio, None


@router.post("/asr", response_model=AgentAsrResponse)
async def transcribe_speech(request: Request) -> AgentAsrResponse | JSONResponse:
    """Transcribe a phone-recorded 16kHz mono WAV into punctuated Chinese text.

    Accepts `multipart/form-data` (WAV file) or JSON `{ "audioBase64": "..." }`.
    Failures answer 503 with a stable `code` so the app switches to its offline flow.
    """
    audio, read_error = await _read_wav_upload(request)
    if audio is None:
        status, message = _ASR_READ_ERRORS.get(read_error or "", (400, "请求格式不正确"))
        return _voice_error(status, f"asr_{read_error}", message)

    text, error = await voice_service.transcribe_wav(audio)
    if text is None:
        return _voice_error(
            503, f"asr_{error}", _ASR_FAILURES.get(error or "", "云端语音识别暂时不可用")
        )
    return AgentAsrResponse(text=text, model=load_settings().voice_asr_model)


@router.post("/tts")
async def synthesize_tts(payload: AgentTtsRequest) -> Response:
    """Stream synthesized speech (`audio/mpeg` or `audio/wav`); 503 triggers system TTS."""
    if not load_settings().voice_configured:
        return _voice_error(503, "tts_not_configured", "云端语音合成尚未配置")

    result = await voice_service.synthesize_speech(payload.text, payload.voice)
    if result is None:
        return _voice_error(503, "tts_failed", "云端语音合成暂时不可用")
    audio, content_type = result
    return Response(
        content=audio,
        media_type=content_type,
        headers={
            "Cache-Control": "no-store",
            "X-Voice-Model": load_settings().voice_tts_model,
        },
    )


@router.get("/threads", response_model=list[ChatThreadSummary])
def list_chat_threads(
    userId: str = Query(default="default_user"),
    handedness: TrainingHandLiteral | None = Query(default=None),
    limit: int = Query(default=30, ge=1, le=100),
    authorization: str | None = Header(default=None),
) -> list[ChatThreadSummary]:
    """List saved conversation threads newest-first."""
    effective_uid = resolve_authorized_user(authorization, userId)
    rows = db.list_chat_threads(
        user_id=effective_uid, handedness=handedness, limit=limit
    )
    return [ChatThreadSummary.model_validate(row) for row in rows]


@router.get("/threads/{thread_id}", response_model=ChatThreadDetail)
def get_chat_thread(
    thread_id: str,
    authorization: str | None = Header(default=None),
) -> ChatThreadDetail:
    """Return one conversation thread and all its messages (owner-checked)."""
    detail = db.get_chat_thread(thread_id)
    if detail is None:
        raise HTTPException(
            status_code=404, detail=f"Chat thread '{thread_id}' not found"
        )
    resolve_authorized_user(authorization, str(detail.get("userId") or ""))
    return ChatThreadDetail.model_validate(detail)


@router.delete("/threads/{thread_id}")
def delete_chat_thread(
    thread_id: str,
    authorization: str | None = Header(default=None),
) -> dict[str, object]:
    """Delete a saved conversation thread (owner-checked)."""
    detail = db.get_chat_thread(thread_id)
    if detail is None:
        raise HTTPException(
            status_code=404, detail=f"Chat thread '{thread_id}' not found"
        )
    resolve_authorized_user(authorization, str(detail.get("userId") or ""))
    db.delete_chat_thread(thread_id)
    return {"deleted": True, "threadId": thread_id}
