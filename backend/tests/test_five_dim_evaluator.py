"""Unit tests for the deterministic Python/NumPy 5-dimensional evaluator."""

from __future__ import annotations

import math

from app.evaluator.five_dim import evaluate_five_dim
from app.models.schemas import HandStateFrame, UserFeedback


def _make_wave_frames(
    *,
    count: int = 90,
    finger_amplitudes: tuple[float, float, float, float, float] = (38.0, 68.0, 70.0, 66.0, 64.0),
    jitter_deg: float = 0.0,
    wrist_sway: float = 0.01,
    handedness: str = "right",
) -> list[HandStateFrame]:
    frames: list[HandStateFrame] = []
    base_ts = 1_760_000_000_000
    for i in range(count):
        t = i / 30.0
        wave = 0.5 * (1.0 - math.cos(2.0 * math.pi * 0.5 * t))  # smooth 0..1..0
        noise = jitter_deg * (1.0 if i % 2 == 0 else -1.0)
        angles15: list[list[float]] = []
        for amp in finger_amplitudes:
            val = max(0.0, min(120.0, 5.0 + amp * wave + noise))
            angles15.append([val, val, val])
        frames.append(
            HandStateFrame(
                ts=base_ts + int(t * 1000),
                seq=i,
                source="vision_rear",
                handedness=handedness,  # type: ignore[arg-type]
                confidence=0.95,
                angles15=angles15,
                palmQuat=[0.0, 0.0, 0.0, 1.0],
                wristPos=[0.5 + wrist_sway * math.sin(t * 4.0), 0.7, 0.0],
                tension5=None,
                imu=None,
            )
        )
    return frames


def test_healthy_smooth_extension_scores_high_and_discloses_vision_channels() -> None:
    frames = _make_wave_frames()
    report = evaluate_five_dim(
        session_id="sess_eval_healthy",
        mode="twin_extension",
        frames=frames,
        completed_reps=10,
        target_reps=10,
        user_feedback=UserFeedback(fatigue=2, mood="happy"),
    )

    assert report.overall >= 80.0
    assert report.dimensions.rom >= 80.0
    assert report.dimensions.smoothness >= 70.0
    assert report.dimensions.completion == 100.0
    assert report.fingerStatus == ["green", "green", "green", "green", "green"]
    assert report.weakestFinger == -1
    assert report.clinicalRef is not None
    assert report.clinicalRef.brunnstromStage in ("V", "VI")
    # Pure vision data honesty
    assert "tension5" in report.dataHonesty.missingChannels
    assert "imu" in report.dataHonesty.missingChannels


def test_weak_ring_pinky_and_jitter_lowers_rom_and_smoothness() -> None:
    frames = _make_wave_frames(
        finger_amplitudes=(35.0, 62.0, 64.0, 20.0, 14.0),
        jitter_deg=5.0,
        wrist_sway=0.35,
    )
    report = evaluate_five_dim(
        session_id="sess_eval_weak",
        mode="baseline_rom",
        frames=frames,
        completed_reps=4,
        target_reps=10,
    )

    assert report.weakestFinger in (3, 4)
    assert report.fingerStatus[4] == "red"
    assert report.dimensions.smoothness < 60.0
    assert report.dimensions.compensation < 85.0
    assert report.dimensions.completion == 40.0
    assert report.overall < 72.0


def test_pinch_mode_evaluates_index_individuation() -> None:
    # Only thumb + index move significantly; middle/ring/pinky remain quiet
    frames = _make_wave_frames(finger_amplitudes=(32.0, 62.0, 6.0, 5.0, 4.0))
    report = evaluate_five_dim(
        session_id="sess_eval_pinch",
        mode="twin_pinch",
        frames=frames,
        completed_reps=8,
        target_reps=8,
        pinch_focus_finger=1,
    )
    assert report.dimensions.synergy >= 80.0
