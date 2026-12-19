"""Integration tests for REST endpoints, WebSocket Room Hub, and session replay."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Iterator

import pytest
from fastapi.testclient import TestClient

from app.api.pairing import select_best_lan_ipv4
from app.db import db
from app.main import app
from app.ws.room_hub import room_hub


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Provide a TestClient backed by an isolated temporary SQLite database."""
    test_db_path = tmp_path / "test_handrehab.db"
    db.set_db_path(test_db_path)
    db.init_db()
    room_hub.set_database(db)
    with TestClient(app) as test_client:
        yield test_client


def _make_frame(
    seq: int,
    session_id: str | None = None,
    source: str = "vision_rear",
    flex: float = 40.0,
) -> dict:
    return {
        "v": 1,
        "type": "hand_frame",
        "ts": 1733315200000 + seq * 33,
        "seq": seq,
        "sessionId": session_id,
        "source": source,
        "handedness": "right",
        "confidence": 0.95,
        "angles15": [
            [18.0, 22.0, 12.0],
            [flex, flex + 15.0, flex * 0.6],
            [flex, flex + 12.0, flex * 0.55],
            [flex * 0.9, flex + 8.0, flex * 0.5],
            [flex * 0.8, flex + 5.0, flex * 0.45],
        ],
        "palmQuat": [0.0, 0.0, 0.0, 1.0],
        "wristPos": [0.0, 0.0, 0.0],
        "landmarks21": None,
        "tension5": None if source.startswith("vision") else [1.0, 1.5, 1.4, 1.2, 1.1],
        "imu": None,
    }


def test_lan_ipv4_priority_prefers_rfc1918_over_tun() -> None:
    selected = select_best_lan_ipv4(
        ["127.0.0.1", "169.254.38.4", "198.18.0.1", "192.168.1.42"]
    )
    assert selected == "192.168.1.42"
    assert select_best_lan_ipv4(["127.0.0.1", "169.254.1.2"]) == "127.0.0.1"


def test_health_and_pairing_info(client: TestClient) -> None:
    health_resp = client.get("/health")
    assert health_resp.status_code == 200
    health = health_resp.json()
    assert health["status"] == "ok"
    assert health["version"] == "1.0.0"

    pair_resp = client.get("/api/pairing/info")
    assert pair_resp.status_code == 200
    pair = pair_resp.json()
    assert pair["roomId"].startswith("ROOM-")
    assert f"/ws/device/{pair['roomId']}" in pair["wsDeviceUrl"]
    assert f"/ws/viewer/{pair['roomId']}" in pair["wsViewerUrl"]
    qr_obj = json.loads(pair["qrPayload"])
    assert qr_obj["roomId"] == pair["roomId"]

    custom_resp = client.get("/api/pairing/info", params={"roomId": "DEMO"})
    assert custom_resp.status_code == 200
    assert custom_resp.json()["roomId"] == "DEMO"


def test_ws_device_to_viewer_broadcast_and_ping_pong(client: TestClient) -> None:
    with client.websocket_connect("/ws/viewer/ROOM-1001") as viewer_ws:
        with client.websocket_connect("/ws/device/ROOM-1001") as device_ws:
            # 1. Device PING -> PONG
            ping = {
                "v": 1,
                "type": "control_cmd",
                "cmd": "PING",
                "ts": 1733315200100,
                "payload": {"clientTs": 1733315200100},
            }
            device_ws.send_text(json.dumps(ping))
            pong = json.loads(device_ws.receive_text())
            assert pong["type"] == "control_cmd"
            assert pong["cmd"] == "PONG"
            assert pong["payload"]["clientTs"] == 1733315200100

            # 2. Device HandStateFrame -> Viewer broadcast
            frame = _make_frame(seq=1, session_id=None, source="vision_rear")
            device_ws.send_text(json.dumps(frame))
            received = json.loads(viewer_ws.receive_text())
            assert received["type"] == "hand_frame"
            assert received["seq"] == 1
            assert received["tension5"] is None
            assert received["angles15"][1][0] == 40.0

            # 3. Viewer ControlCommand -> Device forwarding
            switch_cmd = {
                "v": 1,
                "type": "control_cmd",
                "cmd": "SWITCH_CAMERA",
                "ts": 1733315200500,
                "payload": {"facing": "front"},
            }
            viewer_ws.send_text(json.dumps(switch_cmd))
            forwarded = json.loads(device_ws.receive_text())
            assert forwarded["cmd"] == "SWITCH_CAMERA"
            assert forwarded["payload"]["facing"] == "front"


def test_ws_rejects_malformed_frame_without_broadcast(client: TestClient) -> None:
    with client.websocket_connect("/ws/viewer/ROOM-ERR") as viewer_ws:
        with client.websocket_connect("/ws/device/ROOM-ERR") as device_ws:
            bad_frame = _make_frame(seq=1, source="vision_rear")
            bad_frame["angles15"] = [[10.0, 20.0]] * 5  # invalid 5x2
            device_ws.send_text(json.dumps(bad_frame))

            err_resp = json.loads(device_ws.receive_text())
            assert err_resp["type"] == "error"
            assert err_resp["code"] == "invalid_frame"

            # Subsequent valid frame still passes cleanly
            good_frame = _make_frame(seq=2, source="vision_rear")
            device_ws.send_text(json.dumps(good_frame))
            received = json.loads(viewer_ws.receive_text())
            assert received["seq"] == 2


def test_session_recording_and_replay_roundtrip(client: TestClient) -> None:
    rejected_mock = client.post(
        "/api/sessions",
        json={
            "userId": "test_user",
            "mode": "free_twin",
            "source": "mock_glove",
            "roomId": "ROOM-REC",
        },
    )
    assert rejected_mock.status_code == 422

    create_resp = client.post(
        "/api/sessions",
        json={
            "userId": "test_user",
            "mode": "free_twin",
            "source": "vision_rear",
            "roomId": "ROOM-REC",
        },
    )
    assert create_resp.status_code == 200
    session_id = create_resp.json()["sessionId"]

    with client.websocket_connect("/ws/device/ROOM-REC") as device_ws:
        for seq in range(1, 21):
            frame = _make_frame(
                seq=seq,
                session_id=None,  # Bound automatically via roomId
                source="vision_rear",
                flex=20.0 + seq * 2.0,
            )
            device_ws.send_text(json.dumps(frame))

        # Send a PING to ensure server processed all preceding messages
        device_ws.send_text(
            json.dumps(
                {
                    "v": 1,
                    "type": "control_cmd",
                    "cmd": "PING",
                    "ts": 1733315210000,
                    "payload": {"clientTs": 1733315210000},
                }
            )
        )
        assert json.loads(device_ws.receive_text())["cmd"] == "PONG"

    replay_resp = client.get(f"/api/sessions/{session_id}/replay")
    assert replay_resp.status_code == 200
    replay = replay_resp.json()
    assert replay["sessionId"] == session_id
    assert replay["frameCount"] == 20
    assert [f["seq"] for f in replay["frames"]] == list(range(1, 21))
    assert replay["frames"][0]["sessionId"] == session_id
    assert len(replay["events"]) >= 2

    list_resp = client.get("/api/sessions", params={"userId": "test_user"})
    assert list_resp.status_code == 200
    sessions = list_resp.json()
    assert any(
        s["sessionId"] == session_id and s["frameCount"] == 20
        for s in sessions
    )
