"""Real sync, automatic analysis, patient confirmation and consented closed-loop cue tests."""
import asyncio
import time
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.agent.worker import drain
from app.db import db
from app.main import app
from app.evaluator.five_dim import evaluate_five_dim
from app.models.schemas import HandStateFrame
from scripts.assign_care import assign
from tests.test_care import account
from tests.test_m7_auth_and_plans import _login
from tests.test_sessions_sync import _sample_frames


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LLM_MODE", "offline")
    db.set_db_path(tmp_path / "isolated.db")
    with TestClient(app) as c:
        yield c


def run_queue():
    asyncio.run(drain(until=int(time.time()) + 3))


def inbox(c, h):
    result = c.get("/api/care/inbox", headers=h).json()
    assert not result["grants"] and all("reviewer" not in r for r in result["reviews"])
    return [row["plan"] for row in result["reviews"] if row["state"] == "sent"]


def sync(c, h, plan=None, lost=0, success=True, fatigue=0):
    item = dict(sessionId=uuid4().hex, mode="baseline_rom", handedness="right",
                createdAt=int(time.time()*1000), frames=_sample_frames(24, "right"),
                completedReps=3, targetReps=3)
    if plan:
        item.update(mode="twin_extension",completedReps=6 if success else 3,targetReps=6)
        run = dict(algorithm="twin-v2", prescriptionId=plan["prescriptionId"], version=plan["version"],
                   totalSec=180, limitMs=180000, activeMs=25000, holdMs=1000, restMs=15000,
                   sets=2, reps=3, flexDeg=plan["targetFlexionDeg"], openDeg=min(30,plan["targetFlexionDeg"]-8),
                   interruptions=lost, stop="target" if success else "manual", next=None,calibrationAt=1)
        item["assessment"] = evaluate_five_dim(session_id=item["sessionId"], mode="twin_extension",
            frames=[HandStateFrame.model_validate(f) for f in item["frames"]],
            completed_reps=item["completedReps"], target_reps=6, baseline_rom=None).model_dump()
        item["assessment"].update(execution=run,durationSec=25)
        if fatigue:
            item["assessment"]["userFeedback"]["fatigue"] = fatigue
    res = c.post("/api/sessions/sync", headers=h, json={"sessions":[item]})
    assert res.is_success, res.text
    return item


def adopt(c,h,plan):
    res = c.post("/api/agent/confirm", headers=h, json=dict(handedness="right",prescription=plan))
    assert res.is_success, res.text


def test_auto_confirm_adjust_reject_and_risk(client):
    h = _login(client,"patient01")[1]
    sync(client,h)
    # No explicit request for analysis. Worker detects uploads while the app is closed.
    for _ in range(50):
        if inbox(client,h):
            break
        time.sleep(.1)
    plan, = inbox(client,h)
    assert plan["generatedBy"]=="cloud_agent" and plan["restSec"]==15
    assert not inbox(client,_login(client,"patient02")[1])
    adopt(client,h,plan)
    sync(client,h,plan,lost=2)
    run_queue()
    assert not inbox(client,h)
    item = sync(client,h,plan,lost=1)
    run_queue()
    proposal, = inbox(client,h)
    assert proposal["version"]==2 and proposal["restSec"]==25
    assert "2 次追踪中断" in proposal["rationale"]
    assert client.post("/api/care/reviews/"+proposal["prescriptionId"]+"/reject",headers=h).is_success
    assert client.post("/api/sessions/sync",headers=h,json={"sessions":[item]}).is_success
    db.init_db()
    run_queue()
    assert not inbox(client,h)
    sync(client,h,plan,fatigue=5)
    run_queue()
    assert not inbox(client,h)
    assert client.get("/api/agent/prescription/latest",headers=h).json()["version"]==1


def test_background_assignment_and_invalidation(client):
    h = _login(client,"patient01")[1]
    staff = account(client,"staff")
    sync(client,h)
    run_queue()
    plan, = inbox(client,h)
    assign("patient01","staff")
    run_queue()
    assert not inbox(client,h)
    assert client.post("/api/agent/confirm",headers=h,
                       json=dict(handedness="right",prescription=plan)).status_code==409
    details = client.get("/api/care/patients/patient01/right",headers=staff).json()
    assert details["reviews"][0]["state"]=="draft"


def test_cues_feedback_updates_future_plans(client,monkeypatch):
    from app.agent.learning import CUES
    import random

    staff = account(client,"staff","reviewer")
    endpoint = "/api/cohort/training/"
    assert client.post(endpoint+"0/start?group=right/vision_rear",headers=staff).is_success
    def report():
        return client.get("/api/cohort",headers=staff).json()["training"]
    # Control assignment only, use the entire application path including result binding.
    for i in range(11):
        uid = "trial"+str(i)
        h = account(client, uid, "patient")
        assert client.put("/api/cohort/training?enabled=true",headers=h).is_success
        bucket = 8 if i < 5 or i == 10 else 3
        monkeypatch.setattr(random.Random,"randrange", lambda self,*args: bucket)
        sync(client,h)
        run_queue()
        plan, = inbox(client,h)
        assert plan["encouragement"] == CUES[int(i>=5)]
        adopt(client,h,plan)
        sync(client,h,plan,success=i>=5)
        if i==0:
            sync(client,h,plan,success=True)
        if i<9:
            assert "counts" not in report()
        if i==9:
            info=report()
            assert info["counts"]==[[0,5],[5,5]] and info["candidate"]==1
            assert "trial" not in str(info)
            assert client.post(endpoint+"1/promote?arm=1",headers=h).status_code==403
            assert client.post(endpoint+"1/promote?arm=0",headers=staff).status_code==409
            assert client.post(endpoint+"1/promote?arm=1",headers=staff).is_success
            assert report()["preferred"]==1
    assert client.put("/api/cohort/training?enabled=false",headers=h).is_success
    with db.connect() as c:
        assert not c.execute("SELECT 1 FROM training_cues WHERE patient=?", (uid,)).fetchone()
    assert client.post(endpoint+"2/rollback",headers=staff).is_success
    assert report()["version"]==0


def test_analysis_race_and_legacy_version(client, monkeypatch):
    from app.agent import worker
    h = _login(client, "patient01")[1]
    sync(client, h)
    original = worker.analyze

    async def change_during_analysis(history):
        result = await original(history)
        db.coach_preferences("patient01", "right", dict(revision=0, enabled=True, reason="pace"))
        return result

    monkeypatch.setattr(worker, "analyze", change_during_analysis)
    run_queue()
    assert not inbox(client, h)
    monkeypatch.setattr(worker, "analyze", original)
    run_queue()
    plan, = inbox(client, h)
    assert plan["restSec"] == 25
    adopt(client, h, plan)
    with db.connect() as c:
        c.execute("""UPDATE prescriptions SET prescription_json=json_remove(prescription_json,'$.version')""")
    from app.care import history
    with db.connect() as c:
        snapshot = history(c, "patient01", "right")
    assert snapshot["active"]["version"] == 1
    assert snapshot["preferenceApplied"]


def test_missing_calibration_and_deletion(client):
    h = _login(client, "patient01")[1]
    item = sync(client, h)
    run_queue()
    plan, = inbox(client, h)
    with db.connect() as c:
        c.execute("DELETE FROM sessions WHERE session_id=?", (item["sessionId"],))
    assert not inbox(client, h)
    assert client.post("/api/agent/confirm", headers=h,
                       json=dict(handedness="right", prescription=plan)).status_code == 409
    run_queue()
    assert not inbox(client, h)
