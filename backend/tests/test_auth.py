"""Tests for lightweight user authentication (patient01 / patient02 / patient03)."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.db import db
from app.main import app


def test_preset_users_login_me_and_logout(tmp_path: Path) -> None:
    db.set_db_path(tmp_path / "auth_test.db")
    db.init_db()

    with TestClient(app) as client:
        for uid, expected_name in (
            ("patient01", "康复用户 01"),
            ("patient02", "康复用户 02"),
            ("patient03", "康复用户 03"),
        ):
            res = client.post(
                "/api/auth/login", json={"username": uid, "password": "123456"}
            )
            assert res.status_code == 200
            body = res.json()
            assert body["token"].startswith("hrt_")
            assert body["user"]["userId"] == uid
            assert body["user"]["displayName"] == expected_name

            me = client.get(
                "/api/auth/me",
                headers={"Authorization": f"Bearer {body['token']}"},
            )
            assert me.status_code == 200
            assert me.json()["userId"] == uid

            out = client.post(
                "/api/auth/logout",
                headers={"Authorization": f"Bearer {body['token']}"},
            )
            assert out.status_code == 200
            assert out.json()["loggedOut"] is True

            # Revoked token must be rejected
            me_after = client.get(
                "/api/auth/me",
                headers={"Authorization": f"Bearer {body['token']}"},
            )
            assert me_after.status_code == 401


def test_login_rejects_wrong_password_or_unknown_user(tmp_path: Path) -> None:
    db.set_db_path(tmp_path / "auth_reject_test.db")
    db.init_db()

    with TestClient(app) as client:
        assert (
            client.post(
                "/api/auth/login",
                json={"username": "patient01", "password": "wrong"},
            ).status_code
            == 401
        )
        assert (
            client.post(
                "/api/auth/login",
                json={"username": "patient99", "password": "123456"},
            ).status_code
            == 401
        )
        assert client.get("/api/auth/me").status_code == 401
