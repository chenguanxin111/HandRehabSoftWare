"""FastAPI entry point for HandRehab2027 central backend hub & cloud agent."""

from __future__ import annotations

import asyncio
from pathlib import Path
from fastapi.staticfiles import StaticFiles
from app.api.studio import router as studio_router
from contextlib import asynccontextmanager, suppress
from typing import AsyncIterator

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from app.agent.realtime_voice import realtime_endpoint
from app.api.agent import router as agent_router
from app.api.care import router as care_router
from app.api.cohort import router as cohort_router
from app.api.auth import router as auth_router
from app.api.baseline import router as baseline_router
from app.api.pairing import router as pairing_router
from app.api.sessions import router as sessions_router
from app.config import load_settings, settings
from app.db import db
from app.models.schemas import HealthResponse
from app.ws.room_hub import room_hub


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Initialize SQLite schema on startup and release hub resources on shutdown."""
    db.init_db()
    from app.agent.worker import worker
    background = asyncio.create_task(worker())
    try:
        yield
    finally:
        background.cancel()
        with suppress(asyncio.CancelledError):
            await background
        await room_hub.shutdown()


app = FastAPI(
    title="HandRehab2027 Backend Hub & Cloud Agent",
    version=settings.app_version,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_private_network_header(request, call_next):
    """Allow Android WebView HTTPS virtual origin to reach local USB/LAN HTTP backend (PNA)."""
    response = await call_next(request)
    response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response

app.include_router(auth_router)
app.include_router(pairing_router)
app.include_router(sessions_router)
app.include_router(baseline_router)
app.include_router(agent_router)
app.include_router(care_router)
app.include_router(cohort_router)
app.include_router(studio_router)
app.mount("/studio", StaticFiles(directory=Path(__file__).parent / "studio", html=True), name="studio")
app.websocket("/ws/agent/realtime")(realtime_endpoint)


@app.get("/health", response_model=HealthResponse, tags=["system"])
def health_check() -> HealthResponse:
    """Service liveness and cloud LLM configuration status (never leaks API key)."""
    cfg = load_settings()
    return HealthResponse(
        status="ok",
        llmMode=cfg.llm_mode,
        llmProvider=cfg.llm_provider,
        llmModel=cfg.llm_model,
        llmConfigured=cfg.llm_configured,
        voiceConfigured=cfg.voice_configured,
        voiceRealtimeConfigured=cfg.realtime_configured,
        voiceCompanionMode=cfg.voice_companion_mode,
        voiceAsrModel=cfg.voice_asr_model,
        voiceTtsModel=cfg.voice_tts_model,
        voiceTtsVoice=cfg.voice_tts_voice,
        version=cfg.app_version,
    )


@app.websocket("/ws/device/{room_id}")
async def ws_device_endpoint(websocket: WebSocket, room_id: str) -> None:
    """Device publisher WebSocket channel for 30Hz HandStateFrame streaming."""
    await room_hub.connect_device(room_id, websocket)
    try:
        while True:
            raw_text = await websocket.receive_text()
            await room_hub.handle_device_message(room_id, websocket, raw_text)
    except WebSocketDisconnect:
        pass
    finally:
        room_hub.disconnect_device(room_id, websocket)


@app.websocket("/ws/viewer/{room_id}")
async def ws_viewer_endpoint(websocket: WebSocket, room_id: str) -> None:
    """Viewer subscriber WebSocket channel receiving frames and telemetry."""
    await room_hub.connect_viewer(room_id, websocket)
    try:
        while True:
            raw_text = await websocket.receive_text()
            await room_hub.handle_viewer_message(room_id, websocket, raw_text)
    except WebSocketDisconnect:
        pass
    finally:
        room_hub.disconnect_viewer(room_id, websocket)
