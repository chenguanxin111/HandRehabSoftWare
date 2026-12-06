"""Deterministic 5-dimensional biomechanical evaluator (Python / NumPy).

Matches the mathematical definitions of `web-twin/src/evaluator/fiveDimEvaluator.ts`:
1. ROM (30%): ASSH TAM / AAOS per-finger total active flexion range.
2. Smoothness (20%): LDLJ-inspired dimensionless jerk over mean flexion velocity.
3. Synergy (20%): Inter-finger synchrony (extension/orchard) or individuation (pinch).
4. Compensation (15%): Wrist sway, palm tilt jitter, and high-frequency micro-tremor.
5. Completion (15%): Rep/task achievement ratio.

Clinical references (Brunnstrom & FMA-UE) are strictly non-diagnostic kinematic
heuristics and disclose missing channels honestly in pure vision modes.
"""

from __future__ import annotations

from typing import Sequence

import numpy as np

from app.models.schemas import (
    ClinicalRef,
    DataHonesty,
    EvidenceItem,
    FingerStatusLiteral,
    FiveDimAssessment,
    FiveDimDimensions,
    HandStateFrame,
    TaskModeLiteral,
    UserFeedback,
)

# ASSH TAM / AAOS reference mean-joint active ROM per finger (deg):
# thumb [120/3=40], index [210/3=70], middle [220/3=73], ring [210/3=70], pinky [200/3=67]
FINGER_REFERENCE_ROM_DEG = np.array([40.0, 70.0, 73.0, 70.0, 67.0], dtype=np.float64)
FINGER_NAMES_ZH = ("拇指", "食指", "中指", "无名指", "小指")


def _clamp(val: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return float(max(lo, min(hi, val)))


def _finger_status(ratio: float) -> FingerStatusLiteral:
    if ratio >= 0.72:
        return "green"
    if ratio >= 0.45:
        return "yellow"
    return "red"


def _map_clinical_ref(
    rom_score: float,
    smooth_score: float,
    synergy_score: float,
    overall: float,
) -> ClinicalRef:
    """Heuristic non-diagnostic mapping to Brunnstrom hand stage & FMA-UE estimate."""
    composite = 0.45 * rom_score + 0.30 * synergy_score + 0.25 * smooth_score
    if composite >= 84:
        stage = "VI"
    elif composite >= 70:
        stage = "V"
    elif composite >= 55:
        stage = "IV"
    elif composite >= 38:
        stage = "III"
    elif composite >= 22:
        stage = "II"
    else:
        stage = "I"
    fma = int(round(_clamp((overall / 100.0) * 60.0 + 4.0, 6.0, 64.0)))
    return ClinicalRef(brunnstromStage=stage, fmaUeEstimate=fma, fmaUeMax=66)


def evaluate_five_dim(
    *,
    session_id: str,
    mode: TaskModeLiteral,
    frames: Sequence[HandStateFrame],
    duration_sec: float | None = None,
    completed_reps: int = 0,
    target_reps: int = 0,
    pinch_focus_finger: int | None = None,
    baseline_rom: Sequence[float] | None = None,
    user_feedback: UserFeedback | None = None,
) -> FiveDimAssessment:
    """Evaluate a recorded frame sequence deterministically across 5 dimensions."""
    valid = [f for f in frames if f.confidence > 0.05]
    feedback = user_feedback or UserFeedback(fatigue=0, mood="calm", note="")

    sources_used = sorted({f.source for f in valid}) or ["vision_rear"]
    has_tension = any(f.tension5 is not None for f in valid)
    has_imu = any(f.imu is not None for f in valid)
    missing_channels: list[str] = []
    if not has_tension:
        missing_channels.append("tension5")
    if not has_imu:
        missing_channels.append("imu")

    honesty_note = (
        "纯视觉模式未接入实体手套的肌张力与 IMU 通道，五维指标仅基于手部运动学关键点计算。"
        if missing_channels
        else "已融合全通道传感器数据完成评估。"
    )
    data_honesty = DataHonesty(
        sourcesUsed=sources_used,
        missingChannels=missing_channels,
        note=honesty_note,
    )

    if len(valid) < 2:
        actual_dur = max(1.0, float(duration_sec or 1.0))
        comp = (
            _clamp((completed_reps / target_reps) * 100.0)
            if target_reps > 0
            else 50.0
        )
        dims = FiveDimDimensions(
            rom=0.0,
            smoothness=0.0,
            synergy=0.0,
            compensation=75.0,
            completion=round(comp, 1),
        )
        overall = round(
            0.30 * dims.rom
            + 0.20 * dims.smoothness
            + 0.20 * dims.synergy
            + 0.15 * dims.compensation
            + 0.15 * dims.completion,
            1,
        )
        return FiveDimAssessment(
            sessionId=session_id,
            mode=mode,
            durationSec=round(actual_dur, 1),
            overall=overall,
            dimensions=dims,
            fingerRom=[0.0, 0.0, 0.0, 0.0, 0.0],
            fingerStatus=["red", "red", "red", "red", "red"],
            weakestFinger=1,
            clinicalRef=_map_clinical_ref(0.0, 0.0, 0.0, overall),
            evidence=[
                EvidenceItem(
                    dimension="rom",
                    summary="有效手部追踪帧不足，暂无法完整计算五指活动行程。",
                    metrics={"validFrames": len(valid)},
                )
            ],
            userFeedback=feedback,
            dataHonesty=data_honesty,
            syncStatus="synced",
        )

    # Shape: (N, 5, 3) -> per-finger mean flexion angle: (N, 5)
    angles = np.array([f.angles15 for f in valid], dtype=np.float64)
    finger_means = angles.mean(axis=2)  # (N, 5)
    ts_sec = np.array([f.ts for f in valid], dtype=np.float64) / 1000.0
    inferred_dur = max(0.5, float(ts_sec[-1] - ts_sec[0]))
    actual_dur = max(inferred_dur, float(duration_sec or 0.0))

    # 1. ROM (ASSH TAM / AAOS per-finger active range via 5th..95th percentile to reject 1-frame spikes)
    p95 = np.percentile(finger_means, 95, axis=0)
    p05 = np.percentile(finger_means, 5, axis=0)
    finger_rom = np.maximum(0.0, p95 - p05)
    ratios = finger_rom / FINGER_REFERENCE_ROM_DEG
    if baseline_rom is not None and len(baseline_rom) == 5:
        base_arr = np.array(baseline_rom, dtype=np.float64)
        for i in range(5):
            if base_arr[i] > 8.0:
                ratios[i] = min(ratios[i], finger_rom[i] / base_arr[i])

    statuses: list[FingerStatusLiteral] = [_finger_status(float(r)) for r in ratios]
    weakest_idx = -1
    worst_ratio = 1.0
    for i in range(5):
        if statuses[i] != "green" and (weakest_idx < 0 or ratios[i] < worst_ratio):
            weakest_idx = i
            worst_ratio = float(ratios[i])

    rom_score = _clamp(float(np.mean(np.minimum(1.0, ratios))) * 100.0)

    # 2. Smoothness (aligned with web-twin/src/evaluator/fiveDimEvaluator.ts:
    # amplitude-normalized RMS jerk + high-frequency velocity sign-flip rate)
    hand_flex = finger_means[:, 1:5].mean(axis=1)
    amplitude = max(12.0, float(np.percentile(hand_flex, 95) - np.percentile(hand_flex, 5)))
    dt = np.clip(np.diff(ts_sec), 0.012, 0.15)
    vel = np.diff(hand_flex) / dt
    if len(vel) >= 4:
        dt2 = np.clip(0.5 * (dt[:-1] + dt[1:]), 0.012, 0.15)
        acc = np.diff(vel) / dt2
        dt3 = np.clip(0.5 * (dt2[:-1] + dt2[1:]), 0.012, 0.15)
        jerk = np.diff(acc) / dt3
        total_dt = float(np.sum(dt3))
        rms_jerk = (
            float(np.sqrt(np.sum((jerk**2) * dt3) / total_dt))
            if total_dt > 1e-4
            else 0.0
        )
        log_jerk = float(np.log1p(rms_jerk / amplitude))
        sig_mask = (np.abs(vel[1:]) > 18.0) & (np.abs(vel[:-1]) > 18.0)
        sig_count = int(np.sum(sig_mask))
        flips = int(np.sum((vel[1:] * vel[:-1] < 0.0) & sig_mask))
        flip_rate = (flips / sig_count) if sig_count > 0 else 0.0
        jerk_penalty = max(0.0, log_jerk - 4.2) * 19.0
        flip_penalty = flip_rate * 42.0
        smooth_score = _clamp(97.0 - jerk_penalty - flip_penalty, 15.0, 100.0)
    else:
        smooth_score = 70.0

    # 3. Synergy / Individuation
    is_pinch = mode in ("twin_pinch", "game_pinch")
    if is_pinch:
        target = pinch_focus_finger if pinch_focus_finger in (1, 2, 3, 4) else 1
        others = [i for i in (1, 2, 3, 4) if i != target]
        target_span = float(finger_rom[target])
        other_span = float(np.mean([finger_rom[i] for i in others]))
        individuation = (
            _clamp((target_span - 0.65 * other_span) / max(15.0, target_span), 0.0, 1.0)
            if target_span > 5.0
            else 0.4
        )
        synergy_score = _clamp(individuation * 100.0, 20.0, 99.0)
    else:
        four = finger_means[:, 1:5]
        per_frame_std = np.std(four, axis=1)
        mean_std = float(np.mean(per_frame_std))
        synergy_score = _clamp(100.0 - mean_std * 2.1, 20.0, 99.0)

    # 4. Anti-compensation (2D wrist sway magnitude + palm orientation jitter)
    wrist = np.array([f.wristPos for f in valid], dtype=np.float64)
    wrist_xy_std = np.std(wrist[:, :2], axis=0)
    wrist_std = float(np.hypot(wrist_xy_std[0], wrist_xy_std[1]))
    quats = np.array([f.palmQuat for f in valid], dtype=np.float64)
    quat_dots = np.abs(np.sum(quats[:-1] * quats[1:], axis=1))
    quat_jitter = float(np.mean(1.0 - np.clip(quat_dots, 0.0, 1.0)))
    # Orchard harvest intentionally moves the palm to apples, so allow larger wrist travel
    sway_penalty = (
        max(0.0, wrist_std - 0.28) * 140.0
        if mode == "game_orchard"
        else max(0.0, wrist_std - 0.12) * 190.0
    )
    tilt_penalty = min(35.0, quat_jitter * 1200.0)
    comp_score = _clamp(96.0 - sway_penalty - tilt_penalty, 25.0, 99.0)

    # 5. Completion
    if target_reps > 0:
        completion_score = _clamp((completed_reps / target_reps) * 100.0)
    else:
        completion_score = _clamp(min(100.0, (actual_dur / 30.0) * 100.0), 40.0, 100.0)

    dims = FiveDimDimensions(
        rom=round(rom_score, 1),
        smoothness=round(smooth_score, 1),
        synergy=round(synergy_score, 1),
        compensation=round(comp_score, 1),
        completion=round(completion_score, 1),
    )
    overall = round(
        0.30 * dims.rom
        + 0.20 * dims.smoothness
        + 0.20 * dims.synergy
        + 0.15 * dims.compensation
        + 0.15 * dims.completion,
        1,
    )
    clinical_ref = _map_clinical_ref(
        dims.rom, dims.smoothness, dims.synergy, overall
    )

    weak_text = (
        f"{FINGER_NAMES_ZH[weakest_idx]}行程偏低（{finger_rom[weakest_idx]:.0f}°）"
        if weakest_idx >= 0
        else "五指主动屈伸行程均衡达标"
    )
    evidence = [
        EvidenceItem(
            dimension="rom",
            summary=weak_text,
            metrics={
                "meanRomDeg": round(float(np.mean(finger_rom)), 1),
                "weakestFinger": weakest_idx,
            },
        ),
        EvidenceItem(
            dimension="smoothness",
            summary=(
                "屈伸节奏平稳顺滑"
                if dims.smoothness >= 75
                else "动作存在轻微顿挫，建议放慢节拍"
            ),
            metrics={"score": dims.smoothness},
        ),
        EvidenceItem(
            dimension="synergy",
            summary=(
                "手指协同与分离控制良好"
                if dims.synergy >= 75
                else "非目标指略有联动，可加强单指放松意识"
            ),
            metrics={"score": dims.synergy},
        ),
        EvidenceItem(
            dimension="compensation",
            summary=(
                "腕部姿态稳定，代偿较少"
                if dims.compensation >= 75
                else "手腕晃动偏大，建议轻托前臂训练"
            ),
            metrics={"wristStd": round(wrist_std, 3)},
        ),
        EvidenceItem(
            dimension="completion",
            summary=(
                f"完成 {completed_reps}/{target_reps} 次目标动作"
                if target_reps > 0
                else f"持续训练 {actual_dur:.0f} 秒"
            ),
            metrics={"completedReps": completed_reps, "targetReps": target_reps},
        ),
    ]

    return FiveDimAssessment(
        sessionId=session_id,
        mode=mode,
        durationSec=round(actual_dur, 1),
        overall=overall,
        dimensions=dims,
        fingerRom=[round(float(x), 1) for x in finger_rom],
        fingerStatus=statuses,
        weakestFinger=weakest_idx,
        clinicalRef=clinical_ref,
        evidence=evidence,
        userFeedback=feedback,
        dataHonesty=data_honesty,
        syncStatus="synced",
    )
