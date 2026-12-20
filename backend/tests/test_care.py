"""Synthetic care journeys run exclusively against temporary SQLite stores."""
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.agent.llm_client import OpenAICompatLLMClient
from app.db import db
from app.main import app
from scripts.create_care_account import create
from scripts.assign_care import assign
from tests.test_m7_auth_and_plans import _login
from tests.test_sessions_sync import _sample_frames


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LLM_MODE", "offline")
    db.set_db_path(tmp_path / "isolated.db")
    with TestClient(app) as c:
        yield c


def account(client, name, role="demo_reviewer"):
    secret = uuid4().hex
    create(role, name, name, secret)
    res = client.post("/api/auth/login", json=dict(username=name, password=secret))
    return {"Authorization": "Bearer " + res.json()["token"]}


def test_care_journeys(client, monkeypatch):
    staff = account(client, "staff")
    other = account(client, "other")
    assert client.get("/api/care/patients").status_code == 401
    assert client.get("/api/care/patients", headers=staff).json() == []
    assert client.get("/api/cohort", headers=staff).status_code == 403
    patients = []
    dose = dict(targetFlexionDeg=48, holdMs=500, cycles=2, restSec=12,
                durationSec=180, repsPerSet=2, note="test")
    for num, kind in enumerate(["tracking", "discomfort", "pace"], 1):
        uid = "patient0" + str(num)
        h = _login(client, uid)[1]
        patients.append(h)
        assert client.get("/api/care/patients", headers=h).status_code == 403
        assert client.put("/api/care/grants/staff?enabled=true", headers=h).status_code == 404
        assign(uid,"staff")
        assert client.put("/api/cohort/consent?enabled=true", headers=h).status_code == 403
        db.save_baseline(user_id=uid, handedness="right", finger_rom=[42]*5, finger_min_extension=[0]*5, source="vision_front")
        db.coach_preferences(uid, "right", dict(revision=0, enabled=True, reason=kind, view="table_tennis"))
        path = "/api/care/patients/" + uid + "/right"
        assert client.get(path, headers=other).status_code == 403
        assert client.post(path+"/analyze", headers=other).status_code == 403
        draft = client.post(path+"/analyze", headers=staff).json()
        assert draft["kind"] == ("risk" if num == 2 else kind)
        ref = "/api/care/reviews/" + draft["id"]
        assert client.post(ref+"/send", headers=other, json=dose).status_code == 404
        sent = client.post(ref+"/send", headers=staff, json=dose)
        if num == 2:
            assert sent.status_code == 409
            continue
        assert sent.is_success, sent.text
        plan = sent.json()
        assert client.post(ref+"/send", headers=staff, json=dose).status_code == 409
        assert client.get("/api/care/inbox", headers=h).json()["reviews"][0]["state"] == "sent"
        confirm = dict(handedness="right", prescription=plan, clientEventId="journey")
        endpoint = "/api/agent/confirm"
        if num == 1:
            assert client.post(ref+"/reject", headers=h).is_success
            assert client.post(endpoint, headers=h, json=confirm).status_code == 409
            continue
        assert client.post(endpoint, headers=patients[0], json=confirm).status_code == 403
        for key, value in [("holdMs", 600), ("version", 2), ("restSec", 0)]:
            assert client.post(endpoint, headers=h, json=dict(confirm,prescription=dict(plan,**{key:value}))).status_code == 409
        assert client.post(endpoint, headers=h, json=confirm).json()["version"] == 1
        assert client.post(endpoint, headers=h, json=confirm).json()["idempotentReplay"]
        assert client.get(path, headers=staff).json()["active"]["holdMs"] == 500
        run = dict(algorithm="twin-v2", prescriptionId=plan["prescriptionId"], version=1,
                   totalSec=180, limitMs=180000, activeMs=4500, holdMs=500, restMs=12000,
                   sets=2, reps=2, flexDeg=48, openDeg=30, interruptions=3, stop="manual", next=None)
        for i in range(2):
            item = dict(sessionId="run"+str(i), mode="twin_extension", handedness="right", createdAt=i+1,
                        frames=_sample_frames(25,"right"), completedReps=2, targetReps=4)
            from app.evaluator.five_dim import evaluate_five_dim
            from app.models.schemas import HandStateFrame
            item["assessment"] = evaluate_five_dim(session_id=item["sessionId"], mode="twin_extension",
                frames=[HandStateFrame.model_validate(f) for f in item["frames"]],
                completed_reps=2, target_reps=4, baseline_rom=None).model_dump()
            item["assessment"].update(execution=run,durationSec=4.5)
            for repeat in range(2):
                res = client.post("/api/sessions/sync", headers=h, json={"sessions":[item]})
                assert res.is_success, res.text
                assert res.json()["results"][0]["status"] == ("already_synced" if repeat else "created")
        info = client.get(path, headers=staff).json()
        assert len(info["records"]) == 2 and info["records"][0]["run"]["version"] == 1
        assert sum(a["action"] == "result" for a in info["audit"]) == 2

        async def model(self, messages, **kwargs):
            assert "patient03" not in str(messages) and "care_" not in str(messages)
            assert "tracking" in str(messages)
            return {"key":"tracking", "targetFlexionDeg":90}
        monkeypatch.setattr(OpenAICompatLLMClient,"is_configured",True)
        monkeypatch.setattr(OpenAICompatLLMClient,"chat_json",model)
        result = client.post(path+"/analyze",headers=staff).json()
        assert result["engine"].startswith("llm:") and result["kind"] == "tracking"
        assert result["parameters"]["targetFlexionDeg"] == 48
        assert client.post(ref+"/revoke", headers=other).status_code == 404
        assert client.post(ref+"/revoke", headers=staff).is_success
        assert client.get("/api/agent/prescription/latest",headers=h).json() is None
        assert client.post(endpoint, headers=h, json=confirm).status_code == 409
    assert len(client.get("/api/care/patients",headers=staff).json()) == 3
    assign("patient03","staff",False)
    assert client.get(path,headers=staff).status_code == 403


def test_cohort_lifecycle(client):
    staff=account(client,"professional","reviewer")
    def dashboard():
        return client.get("/api/cohort", headers=staff).json()
    for i in range(5):
        h = account(client,"case"+str(i),"patient")
        ep = "/api/cohort/consent?enabled="
        token = client.put(ep+"true", headers=h).json()["epoch"]
        body = dict(epoch=token, session=uuid4().hex, task="tennis-right-easy-fixed",source="vision_front",device="android",
                    algorithm="palm-v1",calibration="fixed-v1",outcome="exit_before_hit",strategy=0)
        for _ in range(2):
            assert client.post("/api/cohort/events",json=body,headers=h).is_success
        if i < 4:
            assert dashboard()["groups"] == []
    assert client.get("/api/cohort", headers=h).status_code == 403
    assert client.post("/api/cohort/events",json=dict(body,session=uuid4().hex,algorithm="palm-v2"),headers=h).is_success
    assert client.post("/api/cohort/events",json=dict(body,session=uuid4().hex,outcome="started"),headers=h).is_success
    groups = dashboard()["groups"]
    assert len(groups)==1
    group=groups[0]
    assert group["known"]==group["early"]==group["users"]==5
    assert group["missing"]==group["retries"]==1
    assert "case" not in str(groups)
    assert client.post("/api/cohort/validate", params=dict(group=group["group"]),headers=staff).json()["passed"]
    assert client.post("/api/cohort/1/approve",headers=staff).is_success
    assert client.post("/api/cohort/1/approve",headers=staff).status_code==409
    assert client.post("/api/cohort/1/rollback",headers=staff).is_success
    assert dashboard()["pilots"][0]["state"]=="rolled_back"
    assert client.put(ep+"false",headers=h).is_success
    assert client.post("/api/cohort/events",json=body,headers=h).status_code==403
    assert not dashboard()["groups"]


def test_revoked_grant_blocks_pending_and_stale_changes(client):
    staff = account(client, "staff")
    h = _login(client,"patient01")[1]
    endpoint = "/api/care/patients/patient01/right/analyze"
    assign("patient01","staff")
    assert client.post(endpoint, headers=staff).json()["kind"] == "calibrate"
    db.save_baseline(user_id="patient01", handedness="right", finger_rom=[40]*5, finger_min_extension=[0]*5, source="vision_front")
    assert client.post(endpoint, headers=staff).json()["kind"] == "missing"
    db.coach_preferences("patient01","right", dict(revision=0, enabled=True, reason="pace"))
    draft = client.post(endpoint,headers=staff).json()
    db.coach_preferences("patient01","right", dict(revision=1, enabled=True, reason="tracking"))
    dose = dict(targetFlexionDeg=48, holdMs=500, cycles=2, restSec=12,
                durationSec=180, repsPerSet=2, note="test")
    send = "/api/care/reviews/{}/send"
    assert client.post(send.format(draft["id"]),headers=staff,json=dose).status_code == 409
    draft = client.post(endpoint,headers=staff).json()
    plan = client.post(send.format(draft["id"]),headers=staff,json=dose).json()
    assign("patient01","staff",False)
    assert client.get("/api/care/inbox",headers=h).json()["reviews"][0]["state"] == "revoked"
    assert client.post("/api/agent/confirm",headers=h,json=dict(prescription=plan,handedness="right")).status_code == 409
    assert client.post(endpoint, headers=staff).status_code == 403
