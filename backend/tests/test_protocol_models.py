"""Unit tests for protocol JSON Schemas and Pydantic v2 models."""

from __future__ import annotations

import copy
import json
from pathlib import Path

import jsonschema
import pytest
from pydantic import ValidationError

from app.models.schemas import (
    ControlCommand,
    HandStateFrame,
    RehabPrescription,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA_DIR = REPO_ROOT / "protocol" / "schema"
SAMPLE_PATH = REPO_ROOT / "protocol" / "samples" / "sample_hand_frame.json"


def _load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def test_sample_hand_frame_validates_against_schema_and_pydantic() -> None:
    schema = _load_json(SCHEMA_DIR / "hand_state_frame.schema.json")
    sample = _load_json(SAMPLE_PATH)

    jsonschema.validate(instance=sample, schema=schema)
    parsed = HandStateFrame.model_validate(sample)

    assert parsed.v == 1
    assert parsed.source == "vision_rear"
    assert parsed.tension5 is None
    assert parsed.imu is None
    assert len(parsed.angles15) == 5
    assert all(len(finger) == 3 for finger in parsed.angles15)


def test_vision_mode_rejects_fabricated_tension_and_imu() -> None:
    schema = _load_json(SCHEMA_DIR / "hand_state_frame.schema.json")
    sample = _load_json(SAMPLE_PATH)
    sample["tension5"] = [1.2, 2.3, 1.8, 1.5, 1.0]

    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(instance=sample, schema=schema)

    with pytest.raises(ValidationError, match="tension5 and imu must be null"):
        HandStateFrame.model_validate(sample)

    sample_imu = _load_json(SAMPLE_PATH)
    sample_imu["imu"] = {"acc": [0.0, 9.8, 0.0], "gyro": [0.0, 0.0, 0.0]}
    with pytest.raises(ValidationError, match="tension5 and imu must be null"):
        HandStateFrame.model_validate(sample_imu)


def test_mock_glove_allows_tension5_and_imu() -> None:
    schema = _load_json(SCHEMA_DIR / "hand_state_frame.schema.json")
    sample = _load_json(SAMPLE_PATH)
    sample["source"] = "mock_glove"
    sample["tension5"] = [1.5, 2.4, 2.1, 1.7, 1.3]
    sample["imu"] = {"acc": [0.0, 9.81, 0.0], "gyro": [0.01, -0.02, 0.0]}

    jsonschema.validate(instance=sample, schema=schema)
    frame = HandStateFrame.model_validate(sample)
    assert frame.source == "mock_glove"
    assert frame.tension5 == [1.5, 2.4, 2.1, 1.7, 1.3]
    assert frame.imu is not None


@pytest.mark.parametrize(
    "bad_angles",
    [
        [[0.0, 0.0, 0.0]] * 4,  # 4x3 instead of 5x3
        [[0.0, 0.0]] * 5,  # 5x2 instead of 5x3
        [[0.0, 0.0, 0.0, 0.0]] * 5,  # 5x4 instead of 5x3
        [[0.0, 0.0, 220.0]] + [[0.0, 0.0, 0.0]] * 4,  # out of bounds
    ],
)
def test_invalid_angles15_dimensions_or_range_rejected(
    bad_angles: list[list[float]],
) -> None:
    schema = _load_json(SCHEMA_DIR / "hand_state_frame.schema.json")
    sample = copy.deepcopy(_load_json(SAMPLE_PATH))
    sample["angles15"] = bad_angles

    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(instance=sample, schema=schema)

    with pytest.raises(ValidationError):
        HandStateFrame.model_validate(sample)


def test_control_command_schema_and_model() -> None:
    schema = _load_json(SCHEMA_DIR / "control_command.schema.json")
    payload = {
        "v": 1,
        "type": "control_cmd",
        "cmd": "APPLY_PRESCRIPTION",
        "ts": 1733315210000,
        "payload": {
            "prescriptionId": "rx_001",
            "targetMode": "game_orchard",
            "focusFingers": [3, 4],
            "targetFlexionDeg": 65,
            "holdMs": 800,
            "difficulty": 2,
        },
    }
    jsonschema.validate(instance=payload, schema=schema)
    cmd = ControlCommand.model_validate(payload)
    assert cmd.cmd == "APPLY_PRESCRIPTION"

    bad = copy.deepcopy(payload)
    bad["cmd"] = "UNKNOWN_OPCODE"
    with pytest.raises(ValidationError):
        ControlCommand.model_validate(bad)


def test_rehab_prescription_schema_and_model() -> None:
    schema = _load_json(SCHEMA_DIR / "rehab_prescription.schema.json")
    payload = {
        "prescriptionId": "rx_20261204_002",
        "targetMode": "game_pinch",
        "focusFingers": [3, 4],
        "targetFlexionDeg": 65.0,
        "holdMs": 800,
        "difficulty": 2,
        "durationSec": 90,
        "rationale": "无名指与小指主动屈曲幅度偏低，建议进行中低速对指捏合训练。",
        "knowledgeCitations": [
            {
                "docId": "kb_fma_pinch_02",
                "title": "手部精细捏合与指间分离训练指南",
                "snippet": "单指分离控制受限时，宜降低节拍速度并将保持时间控制在 600-1000ms。",
            }
        ],
        "encouragement": "你的食指和中指控制已经非常稳定了，今天我们温和地唤醒无名指和小指。",
        "safetyNotice": "本建议仅供居家康复参考，不构成医疗诊断。",
        "generatedBy": "offline_rules",
        "userConfirmed": False,
    }
    jsonschema.validate(instance=payload, schema=schema)
    rx = RehabPrescription.model_validate(payload)
    assert rx.targetFlexionDeg == 65.0

    # Safety guardrail: targetFlexionDeg > 95 must fail
    unsafe = copy.deepcopy(payload)
    unsafe["targetFlexionDeg"] = 120.0
    with pytest.raises(ValidationError):
        RehabPrescription.model_validate(unsafe)
