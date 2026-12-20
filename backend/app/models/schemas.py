"""Pydantic v2 data contracts aligned strictly with protocol/schema/*.json.

All field names, types, units (degrees for angles, Newtons for tension), and
data-honesty constraints match 01-architecture-and-protocol.md v1.0.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

HandSourceLiteral = Literal[
    "vision_rear",
    "vision_front",
    "ble_glove",
    "fusion",
    "mock_glove",
]
HandednessLiteral = Literal["left", "right", "unknown"]
TrainingHandLiteral = Literal["left", "right"]
FingerStatusLiteral = Literal["green", "yellow", "red"]
TaskModeLiteral = Literal[
    "baseline_rom",
    "twin_extension",
    "twin_pinch",
    "twin_single_finger",
    "game_orchard",
    "game_pinch",
    "free_twin",
]
ControlCmdLiteral = Literal[
    "START_TASK",
    "STOP_TASK",
    "APPLY_PRESCRIPTION",
    "REALTIME_COACH_TIP",
    "SWITCH_CAMERA",
    "PING",
    "PONG",
]


class ImuData(BaseModel):
    """6-axis wrist IMU sample (only valid when physical or mock glove active)."""

    model_config = ConfigDict(extra="forbid")

    acc: list[float] = Field(..., min_length=3, max_length=3)
    gyro: list[float] = Field(..., min_length=3, max_length=3)


class HandStateFrame(BaseModel):
    """30Hz real-time 15-DOF hand state frame."""

    model_config = ConfigDict(extra="forbid")

    v: Literal[1] = 1
    type: Literal["hand_frame"] = "hand_frame"
    ts: int = Field(..., ge=0)
    seq: int = Field(..., ge=0)
    sessionId: str | None = Field(default=None, min_length=1, max_length=128)
    source: HandSourceLiteral
    handedness: HandednessLiteral
    confidence: float = Field(..., ge=0.0, le=1.0)
    angles15: list[list[float]]
    palmQuat: list[float] = Field(..., min_length=4, max_length=4)
    wristPos: list[float] = Field(..., min_length=3, max_length=3)
    landmarks21: list[list[float]] | None = None
    tension5: list[float] | None = None
    imu: ImuData | None = None

    @field_validator("angles15")
    @classmethod
    def validate_angles15_shape(
        cls, value: list[list[float]]
    ) -> list[list[float]]:
        if len(value) != 5:
            raise ValueError(f"angles15 must have 5 fingers, got {len(value)}")
        for idx, finger in enumerate(value):
            if len(finger) != 3:
                raise ValueError(
                    f"angles15[{idx}] must have 3 joint angles, got {len(finger)}"
                )
            for deg in finger:
                if not (-30.0 <= deg <= 180.0):
                    raise ValueError(
                        f"angles15[{idx}] angle {deg} out of bounds [-30, 180]"
                    )
        return value

    @field_validator("landmarks21")
    @classmethod
    def validate_landmarks21_shape(
        cls, value: list[list[float]] | None
    ) -> list[list[float]] | None:
        if value is None:
            return None
        if len(value) != 21:
            raise ValueError(
                f"landmarks21 must have 21 points, got {len(value)}"
            )
        for idx, pt in enumerate(value):
            if len(pt) != 3:
                raise ValueError(
                    f"landmarks21[{idx}] must have 3 coordinates, got {len(pt)}"
                )
        return value

    @field_validator("tension5")
    @classmethod
    def validate_tension5_shape(
        cls, value: list[float] | None
    ) -> list[float] | None:
        if value is None:
            return None
        if len(value) != 5:
            raise ValueError(
                f"tension5 must have 5 channels, got {len(value)}"
            )
        for ch, val in enumerate(value):
            if val < 0.0:
                raise ValueError(
                    f"tension5[{ch}] cannot be negative, got {val}"
                )
        return value

    @model_validator(mode="after")
    def enforce_vision_data_honesty(self) -> HandStateFrame:
        """Pure vision modes must never fabricate glove tension or IMU values."""
        if self.source in ("vision_rear", "vision_front"):
            if self.tension5 is not None or self.imu is not None:
                raise ValueError(
                    "tension5 and imu must be null in pure vision modes"
                )
        return self


class ControlCommand(BaseModel):
    """Bidirectional command exchanged across Device, Backend, and Viewer."""

    model_config = ConfigDict(extra="forbid")

    v: Literal[1] = 1
    type: Literal["control_cmd"] = "control_cmd"
    cmd: ControlCmdLiteral
    ts: int = Field(..., ge=0)
    payload: dict[str, Any] = Field(default_factory=dict)


class TelemetryStats(BaseModel):
    """Real-time room transport telemetry broadcast once per second."""

    model_config = ConfigDict(extra="forbid")

    fps: float = Field(..., ge=0.0)
    rttMs: float = Field(..., ge=0.0)
    uplinkKbps: float = Field(..., ge=0.0)
    downlinkKbps: float = Field(..., ge=0.0)
    dropRate: float = Field(..., ge=0.0, le=1.0)
    activeSource: str
    roomId: str


class TelemetryStatsMessage(TelemetryStats):
    """WebSocket envelope carrying TelemetryStats fields at top level."""

    v: Literal[1] = 1
    type: Literal["telemetry_stats"] = "telemetry_stats"


class EvidenceItem(BaseModel):
    """Explainable quantitative evidence entry for a biomechanical dimension."""

    model_config = ConfigDict(extra="forbid")

    dimension: Literal[
        "rom", "smoothness", "synergy", "compensation", "completion"
    ]
    summary: str
    metrics: dict[str, Any] = Field(default_factory=dict)


class UserFeedback(BaseModel):
    """User-submitted post-session fatigue and mood calibration input (0 = skipped)."""

    model_config = ConfigDict(extra="forbid")

    fatigue: int = Field(default=0, ge=0, le=5)
    mood: str = "calm"
    note: str = ""


class ClinicalRef(BaseModel):
    """Non-diagnostic kinematic heuristic mapping for home trend reference."""

    model_config = ConfigDict(extra="forbid")

    brunnstromStage: str = Field(..., min_length=1, max_length=16)
    fmaUeEstimate: int = Field(..., ge=0, le=66)
    fmaUeMax: int = Field(default=66, ge=1, le=66)


class PlanSummary(BaseModel):
    """Compact plan overview rendered on P01 Home & P05b Plan Detail."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(..., min_length=1)
    cycles: int = Field(..., ge=1, le=10)
    gamesIncluded: list[str] = Field(default_factory=list)
    durationMin: int = Field(..., ge=3, le=60)
    intensityLabel: str = Field(..., min_length=1)


class DataHonesty(BaseModel):
    """Explicit disclosure of active sources and unavailable sensor channels."""

    model_config = ConfigDict(extra="forbid")

    sourcesUsed: list[str]
    missingChannels: list[str]
    note: str


class FiveDimDimensions(BaseModel):
    """Normalized [0, 100] scores across the 5 biomechanical dimensions."""

    model_config = ConfigDict(extra="forbid")

    rom: float = Field(..., ge=0.0, le=100.0)
    smoothness: float = Field(..., ge=0.0, le=100.0)
    synergy: float = Field(..., ge=0.0, le=100.0)
    compensation: float = Field(..., ge=0.0, le=100.0)
    completion: float = Field(..., ge=0.0, le=100.0)


class FingerRange(BaseModel):
    minOpenDeg: float
    maxFlexDeg: float


class RejectionCount(BaseModel):
    code: str
    label: str
    count: int = Field(ge=0)


class SingleFingerMeasurement(BaseModel):
    targetFinger: Literal[1, 2, 3, 4]
    range: FingerRange | None = None
    uncountedReasons: list[RejectionCount] = Field(default_factory=list)
    algorithm: Literal["single-v1"]
    flexTargetDeg: float
    openMaxDeg: float
    holdMs: int


class TaskExecution(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    algorithm: Literal["twin-v2"]
    calibrationAt: int | None = Field(None, ge=0)
    prescriptionId: str = Field(min_length=1, max_length=128)
    version: int | None = Field(ge=1)
    totalSec: int = Field(ge=20, le=1800)
    limitMs: int = Field(gt=0, le=1800000)
    activeMs: int = Field(ge=0)
    holdMs: int = Field(ge=200, le=3000)
    restMs: int = Field(ge=0, le=120000)
    sets: int = Field(ge=1, le=5)
    reps: int = Field(ge=1, le=12)
    flexDeg: float | None = Field(None, ge=20, le=90)
    openDeg: float | None = Field(None, ge=0, le=30)
    pinchRatio: float | None = Field(None, gt=0, le=1)
    releaseRatio: float | None = Field(None, gt=0, le=1)
    interruptions: int = Field(ge=0)
    stop: Literal["target", "timeout", "manual", "revoked", "discomfort"]
    next: Literal["pinch", "games"] | None


class FiveDimAssessment(BaseModel):
    """Complete deterministic 5-dimensional biomechanical assessment report."""

    model_config = ConfigDict(extra="forbid")

    sessionId: str
    mode: TaskModeLiteral
    durationSec: float = Field(..., ge=0.0)
    overall: float = Field(..., ge=0.0, le=100.0)
    dimensions: FiveDimDimensions
    fingerRom: list[float] = Field(..., min_length=5, max_length=5)
    fingerStatus: list[FingerStatusLiteral] | None = Field(
        ..., min_length=5, max_length=5
    )
    weakestFinger: int | None = Field(default=None, ge=-1, le=4)
    execution: TaskExecution | None = None
    singleFinger: SingleFingerMeasurement | None = None
    clinicalRef: ClinicalRef | None = None
    evidence: list[EvidenceItem]
    userFeedback: UserFeedback
    dataHonesty: DataHonesty
    syncStatus: Literal["local_only", "synced"] | None = None


class KnowledgeCitation(BaseModel):
    """RAG knowledge snippet cited by a training prescription."""

    model_config = ConfigDict(extra="forbid")

    docId: str = Field(..., min_length=1)
    source: str | None = None
    version: str | None = None
    title: str = Field(..., min_length=1)
    snippet: str = Field(..., min_length=1)


class RehabPrescription(BaseModel):
    """Structured training prescription with safety boundaries and citations."""

    model_config = ConfigDict(extra="forbid")

    prescriptionId: str = Field(..., min_length=1, max_length=128)
    handedness: TrainingHandLiteral | None = None
    targetMode: TaskModeLiteral
    focusFingers: list[int] = Field(..., min_length=1, max_length=5)
    targetFlexionDeg: float = Field(..., ge=15.0, le=95.0)
    holdMs: int = Field(..., ge=200, le=5000)
    difficulty: int = Field(..., ge=1, le=5)
    durationSec: int = Field(..., ge=20, le=1800)
    restSec: int = Field(15, ge=0, le=120)
    repsPerSet: int = Field(3, ge=1, le=12)
    extensionOnly: bool = False
    planSummary: PlanSummary | None = None
    rationale: str = Field(..., min_length=1)
    knowledgeCitations: list[KnowledgeCitation]
    encouragement: str = Field(..., min_length=1)
    safetyNotice: str = Field(..., min_length=1)
    generatedBy: str = Field(..., min_length=1)
    userConfirmed: bool = False
    adoptedAt: int | None = None
    version: int | None = Field(default=None, ge=1)
    status: Literal["candidate", "adopted", "revoked", "superseded"] | None = None

    @field_validator("focusFingers")
    @classmethod
    def validate_focus_fingers(cls, value: list[int]) -> list[int]:
        if len(set(value)) != len(value):
            raise ValueError("focusFingers must not contain duplicates")
        for finger_idx in value:
            if not (0 <= finger_idx <= 4):
                raise ValueError(
                    f"finger index must be in [0, 4], got {finger_idx}"
                )
        return value


class HealthResponse(BaseModel):
    """Health check response payload."""

    status: Literal["ok"] = "ok"
    llmMode: str
    llmProvider: str = "longcat"
    llmModel: str = "LongCat-2.5"
    llmConfigured: bool = False
    voiceConfigured: bool = False
    voiceRealtimeConfigured: bool = False
    voiceCompanionMode: str = "cascade"
    voiceAsrModel: str = "qwen-audio-3.1-asr-flash"
    voiceTtsModel: str = "qwen-audio-3.1-tts-flash"
    voiceTtsVoice: str = "longanyan_v3.1"
    version: str


class PairingInfoResponse(BaseModel):
    """LAN pairing details rendered as a QR code for Android scanning."""

    roomId: str
    wsDeviceUrl: str
    wsViewerUrl: str
    qrPayload: str


class CreateSessionRequest(BaseModel):
    """Request body for POST /api/sessions."""

    userId: str = Field(default="default_user", min_length=1, max_length=64)
    mode: TaskModeLiteral = "free_twin"
    handedness: TrainingHandLiteral = "right"
    prescriptionId: str | None = None
    source: HandSourceLiteral = "vision_rear"
    roomId: str | None = None


class CreateSessionResponse(BaseModel):
    """Response body for POST /api/sessions."""

    sessionId: str


class TennisCounts(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    good: int = Field(ge=0, le=5)
    net: int = Field(ge=0, le=5)
    out: int = Field(ge=0, le=5)
    miss: int = Field(ge=0, le=5)


class TennisResult(BaseModel):
    """A saved game carries no inferred clinical scores or camera frames."""
    model_config = ConfigDict(extra="forbid", strict=True)
    difficulty: Literal["easy", "normal", "hard"]
    landing: Literal["fixed", "random"]
    activeMs: float = Field(gt=0, allow_inf_nan=False)
    counts: TennisCounts


class SessionSummary(BaseModel):
    """Summary row for GET /api/sessions."""

    sessionId: str
    userId: str
    mode: str
    handedness: TrainingHandLiteral = "right"
    prescriptionId: str | None
    source: str
    status: str
    createdAt: int
    frameCount: int
    completedReps: int = 0
    targetReps: int = 0
    overallScore: float | None = None
    assessment: FiveDimAssessment | None = None
    game: TennisResult | None = None


class GameHistoryPage(BaseModel):
    sessions: list[SessionSummary]
    deleted: list[str]
    nextCursor: str | None


class SyncSessionItem(BaseModel):
    """One offline training/assessment session uploaded via POST /api/sessions/sync."""

    sessionId: str = Field(..., min_length=1, max_length=128)
    userId: str = Field(default="default_user", min_length=1, max_length=64)
    mode: TaskModeLiteral | Literal["game_table_tennis"]
    handedness: TrainingHandLiteral = "right"
    createdAt: int = Field(..., ge=0)
    completedReps: int = Field(default=0, ge=0)
    targetReps: int = Field(default=0, ge=0)
    assessment: FiveDimAssessment | None = None
    frames: list[HandStateFrame] = Field(default_factory=list)
    game: TennisResult | None = None

    @model_validator(mode="after")
    def validate_game(self):
        if self.mode == "game_table_tennis":
            if self.game is None or self.frames or self.assessment is not None:
                raise ValueError("invalid_game_payload")
            played = sum(self.game.counts.model_dump().values())
            if not (1 <= played <= 5 and self.completedReps == played and self.targetReps == 5):
                raise ValueError("invalid_game_counts")
        elif self.game is not None:
            raise ValueError("unexpected_game_payload")
        return self


class SyncSessionsRequest(BaseModel):
    """Batch offline-to-cloud sync request payload."""

    userId: str = Field(default="default_user", min_length=1, max_length=64)
    sessions: list[SyncSessionItem] = Field(..., min_length=1, max_length=100)


class SyncedSessionResult(BaseModel):
    """Per-session outcome returned by POST /api/sessions/sync."""

    sessionId: str
    status: Literal["created", "updated", "already_synced", "deleted"]
    frameCount: int
    reEvaluated: bool = False
    overallScore: float | None = None


class SyncSessionsResponse(BaseModel):
    """Batch sync summary."""

    syncedCount: int
    results: list[SyncedSessionResult]


class BaselineUpsertRequest(BaseModel):
    """Request body for POST /api/baseline."""

    userId: str = Field(default="default_user", min_length=1, max_length=64)
    handedness: TrainingHandLiteral = "right"
    fingerRom: list[float] = Field(..., min_length=5, max_length=5)
    fingerMinExtension: list[float] = Field(
        default_factory=lambda: [0.0, 0.0, 0.0, 0.0, 0.0],
        min_length=5,
        max_length=5,
    )
    source: HandSourceLiteral = "vision_rear"
    capturedAt: int | None = None


class BaselineRecord(BaseModel):
    """Persisted per-hand baseline ROM record."""

    userId: str
    handedness: TrainingHandLiteral
    fingerRom: list[float] = Field(..., min_length=5, max_length=5)
    fingerMinExtension: list[float] = Field(..., min_length=5, max_length=5)
    source: str
    createdAt: int


class AgentPrescribeRequest(BaseModel):
    """Request body for POST /api/agent/prescribe."""

    userId: str = Field(default="default_user", min_length=1, max_length=64)
    handedness: TrainingHandLiteral = "right"
    latestAssessment: FiveDimAssessment | None = None
    fingerRom: list[float] | None = Field(default=None, min_length=5, max_length=5)
    availableMinutes: int | None = Field(default=None, ge=3, le=20)
    fatigue: int = Field(default=0, ge=0, le=5)
    difficultyOverride: Literal[1, 2, 3] | None = None
    userNote: str = Field(default="", max_length=1000)


class AgentConfirmRequest(BaseModel):
    """Request body for POST /api/agent/confirm."""

    userId: str = Field(default="default_user", min_length=1, max_length=64)
    handedness: TrainingHandLiteral = "right"
    prescription: RehabPrescription
    clientEventId: str | None = Field(default=None, min_length=1, max_length=128)


class AgentConfirmResponse(BaseModel):
    """Response body for POST /api/agent/confirm."""

    confirmed: bool = True
    prescriptionId: str
    handedness: TrainingHandLiteral
    adoptedAt: int
    version: int = 1
    status: Literal["adopted", "revoked"] = "adopted"
    idempotentReplay: bool = False


class AgentChatTurn(BaseModel):
    """One prior conversation turn for multi-turn context."""

    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=2000)


class CoachPreferences(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(default=0, ge=0)
    updatedAt: int = Field(default=0, ge=0)
    enabled: bool = True
    minutes: Literal[3, 5, 10, 15] | None = None
    view: Literal["guided", "table_tennis"] | None = None
    reason: Literal["pace", "tracking", "time", "discomfort"] | None = None
    finger: Literal[1, 2, 3, 4] | None = None
    source: Literal["chat", "settings", "feedback"] | None = None


class AgentChatRequest(BaseModel):
    """Request body for POST /api/agent/chat."""

    userId: str = Field(default="default_user", min_length=1, max_length=64)
    handedness: TrainingHandLiteral = "right"
    threadId: str | None = Field(default=None, max_length=128)
    message: str = Field(..., min_length=1, max_length=1000)
    history: list[AgentChatTurn] = Field(default_factory=list, max_length=20)
    rollingSummary: str | None = Field(default=None, max_length=600)
    activePlanSummary: str | None = Field(default=None, max_length=300)
    recentScores: list[float] | None = Field(default=None, max_length=10)
    latestAssessment: FiveDimAssessment | None = None
    availableMinutes: int | None = Field(default=None, ge=3, le=20)
    fatigue: int = Field(default=0, ge=0, le=5)
    # 语音播报模式：约束大模型输出 50~90 字口语化短答（无表格/冗长列表）
    voiceMode: bool = False
    memoryRevision: int | None = Field(default=None, ge=0)
    calibratedFingers: list[Literal[1, 2, 3, 4]] = Field(default_factory=list, max_length=4)
    # Set by the API from authenticated storage, never accepted as evidence from free text.
    preferences: CoachPreferences | None = Field(default=None, exclude=True)
    review: FiveDimAssessment | None = Field(default=None, exclude=True)


class AgentGuideCard(BaseModel):
    """Structured knowledge guide card (e.g., morning stiffness warm soak)."""

    title: str
    subtitle: str
    bullets: list[str]
    docId: str


class CoachCard(BaseModel):
    cardId: str
    kind: Literal["safety", "calibration", "task", "knowledge", "review"]
    title: str
    summary: str
    evidence: list[str] = Field(default_factory=list)
    actions: list[Literal["calibrate", "feedback", "pause", "change_hand", "adopt", "decline", "start", "archive"]] = Field(default_factory=list)
    hand: TrainingHandLiteral | None = None
    finger: Literal[1, 2, 3, 4] | None = None
    view: Literal["guided", "table_tennis"] | None = None
    basis: str | None = None
    expiresAt: int | None = None


VisualIdLiteral = Literal[
    "finger_rom_arc",
    "hand_posture_compare",
    "pinch_o_ring",
    "neighbor_tendon_coupling",
    "extension_full_cycle",
    "camera_framing_guide",
    "warm_soak_thermometer",
]


class VisualParams(BaseModel):
    """Typed dynamic parameters passed into pre-built parameterized SVG visuals."""

    model_config = ConfigDict(extra="ignore")

    hand: TrainingHandLiteral | None = None
    finger: Literal[0, 1, 2, 3, 4] | None = None
    currentDeg: float | None = Field(default=None, ge=0.0, le=120.0)
    minOpenDeg: float | None = Field(default=None, ge=0.0, le=120.0)
    maxFlexDeg: float | None = Field(default=None, ge=0.0, le=120.0)
    targetDeg: float | None = Field(default=None, ge=0.0, le=120.0)
    issue: Literal["distance", "lighting", "occlusion"] | None = None


class MetricHighlight(BaseModel):
    """One concise numeric highlight chip inside `metric_spotlight`."""

    model_config = ConfigDict(extra="ignore")

    label: str = Field(..., min_length=1, max_length=10)
    value: str = Field(..., min_length=1, max_length=12)


class SingleFingerSpotlight(BaseModel):
    """Hydrated real single-finger range summary for `metric_spotlight`."""

    model_config = ConfigDict(extra="ignore")

    targetFinger: Literal[1, 2, 3, 4]
    minOpenDeg: float
    maxFlexDeg: float


class CheckinOption(BaseModel):
    """One tap-to-answer pill option inside `quick_checkin`."""

    model_config = ConfigDict(extra="ignore")

    label: str = Field(..., min_length=1, max_length=12)
    sendText: str = Field(..., min_length=1, max_length=80)


class VisualExplainerBlock(BaseModel):
    """Parameterized medical illustration card with one short crisp caption."""

    model_config = ConfigDict(extra="ignore")

    type: Literal["visual_explainer"]
    visualId: VisualIdLiteral
    title: str = Field(..., min_length=1, max_length=20)
    caption: str = Field(..., min_length=1, max_length=40)
    params: VisualParams = Field(default_factory=VisualParams)


class MetricSpotlightBlock(BaseModel):
    """Hydrated real-data training spotlight card."""

    model_config = ConfigDict(extra="ignore")

    type: Literal["metric_spotlight"]
    title: str = Field(..., min_length=1, max_length=20)
    hand: TrainingHandLiteral | None = None
    highlights: list[MetricHighlight] = Field(default_factory=list, max_length=3)
    fingerRom: list[float] | None = Field(default=None, min_length=5, max_length=5)
    singleFinger: SingleFingerSpotlight | None = None
    cta: Literal["archive", "single_finger", "calibrate"] | None = None
    ctaFinger: Literal[1, 2, 3, 4] | None = None


class QuickCheckinBlock(BaseModel):
    """Zero-typing tap-to-reply option chips."""

    model_config = ConfigDict(extra="ignore")

    type: Literal["quick_checkin"]
    prompt: str = Field(..., min_length=1, max_length=24)
    options: list[CheckinOption] = Field(..., min_length=2, max_length=4)


class GuidedStepTimerBlock(BaseModel):
    """Checkable 2-3 step guidance card with optional gentle countdown timer."""

    model_config = ConfigDict(extra="ignore")

    type: Literal["guided_step_timer"]
    title: str = Field(..., min_length=1, max_length=20)
    steps: list[str] = Field(..., min_length=2, max_length=3)
    timerSec: int | None = Field(default=None, ge=30, le=900)
    visualId: VisualIdLiteral | None = None
    params: VisualParams = Field(default_factory=VisualParams)


UiBlock = Annotated[
    VisualExplainerBlock
    | MetricSpotlightBlock
    | QuickCheckinBlock
    | GuidedStepTimerBlock,
    Field(discriminator="type"),
]


class AgentChatResponse(BaseModel):
    card: CoachCard | None = None
    """Structured response for POST /api/agent/chat."""

    threadId: str | None = None
    reply: str
    generatedBy: Literal["llm_rag", "offline_rules"]
    model: str | None = None
    citations: list[KnowledgeCitation] = Field(default_factory=list)
    prescriptionCard: RehabPrescription | None = None
    guideCard: AgentGuideCard | None = None
    uiBlocks: list[UiBlock] = Field(default_factory=list)
    safetyTriggered: bool = False


class AgentAsrJsonRequest(BaseModel):
    """JSON body variant for POST /api/agent/asr: base64-encoded 16kHz mono WAV."""

    audioBase64: str = Field(..., min_length=16, max_length=4_000_000)


class AgentAsrResponse(BaseModel):
    """Transcript returned by POST /api/agent/asr."""

    text: str
    model: str | None = None
    fallback: bool = False


class AgentTtsRequest(BaseModel):
    """Request body for POST /api/agent/tts."""

    text: str = Field(..., min_length=1, max_length=600)
    voice: str | None = Field(
        default=None, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$"
    )


class ChatThreadSummary(BaseModel):
    """Metadata row for GET /api/agent/threads."""

    threadId: str
    userId: str
    handedness: TrainingHandLiteral
    title: str
    summary: str = ""
    messageCount: int = 0
    createdAt: int
    updatedAt: int


class ChatThreadMessage(BaseModel):
    """One stored message inside a chat thread."""

    role: Literal["user", "assistant"]
    content: str
    createdAt: int
    meta: dict[str, Any] | None = None


class ChatThreadDetail(ChatThreadSummary):
    """Full persisted conversation thread with messages."""

    messages: list[ChatThreadMessage] = Field(default_factory=list)


class AgentStatusResponse(BaseModel):
    """Runtime status of the cloud agent (never leaks API keys)."""

    llmMode: str
    llmProvider: str
    llmModel: str
    llmConfigured: bool
    knowledgeDocCount: int


class AuthUser(BaseModel):
    """Public profile for an authenticated rehabilitation user."""

    userId: str
    username: str
    displayName: str
    role: Literal["patient", "reviewer", "demo_reviewer"] = "patient"


class AuthLoginRequest(BaseModel):
    """Request body for POST /api/auth/login."""

    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=128)


class AuthLoginResponse(BaseModel):
    """Response body for POST /api/auth/login."""

    token: str
    user: AuthUser


class ReplayEvent(BaseModel):
    """Key event marker along a recorded session replay timeline."""

    ts: int
    seq: int
    label: str
    detail: str = ""


class ReplayResponse(BaseModel):
    """Recorded time-series frames for 3D playback and future evaluation."""

    sessionId: str
    mode: str
    source: str
    frameCount: int
    frames: list[HandStateFrame]
    events: list[ReplayEvent] = Field(default_factory=list)
