"""M7 C74 tests: auth ownership enforcement, versioned confirm/revoke, idempotency, single-finger sync."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.db import db
from app.main import app


def _login(client: TestClient, username: str) -> tuple[str, dict[str, str]]:
    resp = client.post(
        "/api/auth/login",
        json={"username": username, "password": "123456"},
    )
    assert resp.status_code == 200
    token = resp.json()["token"]
    return token, {"Authorization": f"Bearer {token}"}


def _sample_rx(pid: str, handedness: str = "right", deg: float = 48.0) -> dict:
    return {
        "prescriptionId": pid,
        "handedness": handedness,
        "targetMode": "twin_extension",
        "focusFingers": [1],
        "targetFlexionDeg": deg,
        "holdMs": 1000,
        "difficulty": 1,
        "durationSec": 300,
        "planSummary": {
            "title": "轻柔方案",
            "cycles": 2,
            "gamesIncluded": ["game_orchard"],
            "durationMin": 5,
            "intensityLabel": "轻柔",
        },
        "rationale": "合成测试方案",
        "knowledgeCitations": [],
        "encouragement": "慢慢来",
        "safetyNotice": "不痛优先",
        "generatedBy": "offline_rules",
        "userConfirmed": False,
    }


def _sample_frame(seq: int, ts: int, source: str = "vision_rear") -> dict:
    return {
        "v": 1,
        "type": "hand_frame",
        "ts": ts,
        "seq": seq,
        "sessionId": None,
        "source": source,
        "handedness": "right",
        "confidence": 0.9,
        "angles15": [[0, 0, 0], [45, 50, 35], [10, 10, 5], [8, 8, 4], [5, 5, 3]],
        "palmQuat": [0, 0, 0, 1],
        "wristPos": [0, 0, 0],
        "landmarks21": None,
        "tension5": None,
        "imu": None,
    }


def test_registered_account_requires_auth_and_blocks_cross_account(
    tmp_path: Path,
) -> None:
    db.set_db_path(tmp_path / "m7_auth.db")
    db.init_db()

    with TestClient(app) as client:
        # Unauthenticated requests targeting registered patient01 must be rejected (401)
        assert client.get("/api/baseline", params={"userId": "patient01"}).status_code == 401
        assert client.get("/api/sessions", params={"userId": "patient01"}).status_code == 401
        assert client.get(
            "/api/agent/prescription/latest", params={"userId": "patient01"}
        ).status_code == 401
        assert (
            client.post(
                "/api/agent/confirm",
                json={
                    "userId": "patient01",
                    "handedness": "right",
                    "prescription": _sample_rx("rx_unauth_1"),
                },
            ).status_code
            == 401
        )

        _, h1 = _login(client, "patient01")
        _, h2 = _login(client, "patient02")

        # patient01 creates baseline & session
        b1 = client.post(
            "/api/baseline",
            headers=h1,
            json={
                "userId": "patient01",
                "handedness": "right",
                "fingerRom": [50, 62, 60, 55, 52],
                "source": "vision_rear",
            },
        )
        assert b1.status_code == 200

        s1 = client.post(
            "/api/sessions",
            headers=h1,
            json={
                "userId": "patient01",
                "mode": "twin_single_finger",
                "handedness": "right",
                "source": "vision_rear",
            },
        )
        assert s1.status_code == 200
        sid = s1.json()["sessionId"]

        # patient02 cannot read or delete patient01's resources (403)
        assert (
            client.get("/api/baseline", headers=h2, params={"userId": "patient01"}).status_code
            == 403
        )
        assert (
            client.get("/api/sessions", headers=h2, params={"userId": "patient01"}).status_code
            == 403
        )
        assert client.get(f"/api/sessions/{sid}/replay", headers=h2).status_code == 403
        assert client.delete(f"/api/sessions/{sid}", headers=h2).status_code == 403

        # patient01 can read own single-finger session replay
        assert client.get(f"/api/sessions/{sid}/replay", headers=h1).status_code == 200


def test_versioned_confirm_idempotency_and_revoke(tmp_path: Path) -> None:
    db.set_db_path(tmp_path / "m7_plans.db")
    db.init_db()

    with TestClient(app) as client:
        _, h1 = _login(client, "patient01")
        _, h2 = _login(client, "patient02")

        # v1 confirm
        c1 = client.post(
            "/api/agent/confirm",
            headers=h1,
            json={
                "userId": "patient01",
                "handedness": "right",
                "clientEventId": "evt_confirm_1",
                "prescription": _sample_rx("rx_v1", deg=48.0),
            },
        )
        assert c1.status_code == 200
        assert c1.json()["version"] == 1
        assert c1.json()["idempotentReplay"] is False

        # Duplicate clientEventId replays idempotently without bumping version
        c1_dup = client.post(
            "/api/agent/confirm",
            headers=h1,
            json={
                "userId": "patient01",
                "handedness": "right",
                "clientEventId": "evt_confirm_1",
                "prescription": _sample_rx("rx_v1", deg=48.0),
            },
        )
        assert c1_dup.status_code == 200
        assert c1_dup.json()["version"] == 1
        assert c1_dup.json()["idempotentReplay"] is True

        # v2 confirm supersedes v1 with monotonic version
        c2 = client.post(
            "/api/agent/confirm",
            headers=h1,
            json={
                "userId": "patient01",
                "handedness": "right",
                "clientEventId": "evt_confirm_2",
                "prescription": _sample_rx("rx_v2", deg=56.0),
            },
        )
        assert c2.status_code == 200
        assert c2.json()["version"] == 2

        latest = client.get(
            "/api/agent/prescription/latest",
            headers=h1,
            params={"userId": "patient01", "handedness": "right"},
        )
        assert latest.status_code == 200
        assert latest.json()["prescriptionId"] == "rx_v2"
        assert latest.json()["version"] == 2

        # Cross-account revoke is rejected (403)
        assert (
            client.post(
                "/api/agent/prescription/rx_v2/revoke",
                headers=h2,
                params={"userId": "patient02"},
            ).status_code
            == 403
        )

        # Owner revokes v2 -> re-confirming returns 409, latest ignores revoked
        rev = client.post(
            "/api/agent/prescription/rx_v2/revoke",
            headers=h1,
            params={"userId": "patient01"},
        )
        assert rev.status_code == 200
        assert rev.json()["status"] == "revoked"

        reconfirm = client.post(
            "/api/agent/confirm",
            headers=h1,
            json={
                "userId": "patient01",
                "handedness": "right",
                "clientEventId": "evt_confirm_3",
                "prescription": _sample_rx("rx_v2", deg=56.0),
            },
        )
        assert reconfirm.status_code == 409

        # Latest skips revoked rx_v2 and falls back to earlier active rx_v1
        latest_after = client.get(
            "/api/agent/prescription/latest",
            headers=h1,
            params={"userId": "patient01", "handedness": "right"},
        )
        assert latest_after.status_code == 200
        assert latest_after.json() is None
        newer = client.post("/api/agent/confirm", headers=h1,
                            json={"userId":"patient01","handedness":"right",
                                  "prescription":_sample_rx("rx_v3"),"clientEventId":"v3"})
        assert newer.json()["version"] == 3


def test_sync_single_finger_and_reject_mock_glove(tmp_path: Path) -> None:
    db.set_db_path(tmp_path / "m7_sf_sync.db")
    db.init_db()

    with TestClient(app) as client:
        _, h1 = _login(client, "patient01")

        bad = client.post(
            "/api/sessions/sync",
            headers=h1,
            json={
                "userId": "patient01",
                "sessions": [
                    {
                        "sessionId": "sf_bad_1",
                        "userId": "patient01",
                        "mode": "twin_single_finger",
                        "handedness": "right",
                        "createdAt": 1734000000000,
                        "completedReps": 1,
                        "targetReps": 3,
                        "frames": [_sample_frame(1, 1734000000000, source="mock_glove")],
                    }
                ],
            },
        )
        assert bad.status_code == 422

        good = client.post(
            "/api/sessions/sync",
            headers=h1,
            json={
                "userId": "patient01",
                "sessions": [
                    {
                        "sessionId": "sf_ok_1",
                        "userId": "patient01",
                        "mode": "twin_single_finger",
                        "handedness": "right",
                        "createdAt": 1734000000000,
                        "completedReps": 3,
                        "targetReps": 3,
                        "frames": [_sample_frame(1, 1734000000000, source="vision_rear")],
                    }
                ],
            },
        )
        assert good.status_code == 200
        assert good.json()["syncedCount"] == 1
