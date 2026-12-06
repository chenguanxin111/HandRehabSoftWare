"""Integration tests for offline-to-cloud session sync, per-hand baselines, and deletion."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.db import db
from app.main import app


def _sample_frames(count: int = 20, handedness: str = "left") -> list[dict[str, object]]:
    out: list[dict[str, object]] = []
    base = 1_760_100_000_000
    for i in range(count):
        flex = 10.0 + (i / max(1, count - 1)) * 55.0
        out.append(
            {
                "v": 1,
                "type": "hand_frame",
                "ts": base + i * 33,
                "seq": i,
                "sessionId": None,
                "source": "vision_rear",
                "handedness": handedness,
                "confidence": 0.92,
                "angles15": [[flex * 0.6] * 3] + [[flex] * 3 for _ in range(4)],
                "palmQuat": [0.0, 0.0, 0.0, 1.0],
                "wristPos": [0.5, 0.7, 0.0],
                "tension5": None,
                "imu": None,
            }
        )
    return out


def test_sessions_sync_idempotency_and_bilateral_separation(tmp_path: Path) -> None:
    db.set_db_path(tmp_path / "sync_test.db")
    db.init_db()

    with TestClient(app) as client:
        # 1. Sync a LEFT baseline session without precomputed assessment -> backend evaluates it
        left_payload = {
            "userId": "user_01",
            "sessions": [
                {
                    "sessionId": "sess_left_base_01",
                    "userId": "user_01",
                    "mode": "baseline_rom",
                    "handedness": "left",
                    "createdAt": 1_760_100_000_000,
                    "completedReps": 3,
                    "targetReps": 3,
                    "frames": _sample_frames(24, handedness="left"),
                }
            ],
        }
        res1 = client.post("/api/sessions/sync", json=left_payload)
        assert res1.status_code == 200
        body1 = res1.json()
        assert body1["syncedCount"] == 1
        assert body1["results"][0]["status"] == "created"
        assert body1["results"][0]["reEvaluated"] is True
        assert body1["results"][0]["frameCount"] == 24
        assert body1["results"][0]["overallScore"] is not None

        # 2. Re-syncing the exact same session is idempotent (already_synced)
        res2 = client.post("/api/sessions/sync", json=left_payload)
        assert res2.status_code == 200
        assert res2.json()["results"][0]["status"] == "already_synced"

        # 3. Verify LEFT baseline was automatically populated, while RIGHT baseline is still null
        left_base = client.get("/api/baseline", params={"userId": "user_01", "handedness": "left"})
        right_base = client.get("/api/baseline", params={"userId": "user_01", "handedness": "right"})
        assert left_base.status_code == 200
        assert left_base.json()["handedness"] == "left"
        assert len(left_base.json()["fingerRom"]) == 5
        assert right_base.status_code == 200
        assert right_base.json() is None

        # 4. Sync a RIGHT orchard session and verify handedness filtering
        right_payload = {
            "userId": "user_01",
            "sessions": [
                {
                    "sessionId": "sess_right_orchard_01",
                    "userId": "user_01",
                    "mode": "game_orchard",
                    "handedness": "right",
                    "createdAt": 1_760_100_050_000,
                    "completedReps": 6,
                    "targetReps": 6,
                    "frames": _sample_frames(18, handedness="right"),
                }
            ],
        }
        res3 = client.post("/api/sessions/sync", json=right_payload)
        assert res3.status_code == 200

        left_list = client.get("/api/sessions", params={"userId": "user_01", "handedness": "left"}).json()
        right_list = client.get("/api/sessions", params={"userId": "user_01", "handedness": "right"}).json()
        all_list = client.get("/api/sessions", params={"userId": "user_01"}).json()

        assert len(left_list) == 1 and left_list[0]["sessionId"] == "sess_left_base_01"
        assert len(right_list) == 1 and right_list[0]["sessionId"] == "sess_right_orchard_01"
        assert len(all_list) == 2

        # 5. Replay works on synced session
        replay = client.get("/api/sessions/sess_left_base_01/replay")
        assert replay.status_code == 200
        assert replay.json()["frameCount"] == 24

        # 6. Delete removes session & subsequent delete returns 404
        del_res = client.delete("/api/sessions/sess_right_orchard_01")
        assert del_res.status_code == 200
        assert del_res.json()["deleted"] is True
        assert client.delete("/api/sessions/sess_right_orchard_01").status_code == 404
