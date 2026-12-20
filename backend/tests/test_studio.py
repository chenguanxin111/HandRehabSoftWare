"""Acceptance paths for the professional desktop and autonomous decisions."""
import asyncio
import json

import pytest
from fastapi.testclient import TestClient

from app.agent import experience
from app.agent.evidence import ACTIONS, citations
from app.agent.learning import CUES
from app.agent.review import analyze
from app.agent.worker import revision
from app.care import history
from app.db import db
from app.main import app
from scripts.demo_studio import seed
from tests.test_autonomous import sync, inbox, run_queue
from tests.test_care import account
from tests.test_m7_auth_and_plans import _login


@pytest.fixture()
def desktop(tmp_path, monkeypatch):
    monkeypatch.setenv("LLM_MODE", "offline")
    db.set_db_path(tmp_path / "demo.db")
    headers = {"Authorization":"Bearer "+seed(tmp_path)}
    with TestClient(app) as c:
        yield c, headers


def test_access_and_knowledge(desktop):
    c, h = desktop
    assert c.get("/studio/").is_success
    path = "/api/studio/profile/case_01/right"
    assert c.get(path).status_code == 401
    patient = _login(c,"patient01")[1]
    assert c.get(path,headers=patient).status_code == 403
    assert c.get(path,headers=account(c,"other","reviewer")).status_code == 403
    assert c.get("/api/studio/experience",headers=account(c,"staff")).status_code == 403
    graph = c.get("/api/studio/knowledge",headers=h).json()
    ids = {node["id"] for node in graph["nodes"]}
    assert all(e["source"] in ids and e["target"] in ids for e in graph["edges"])
    for key in ACTIONS:
        refs = citations(key,key)
        assert refs and all(r["version"] and r["source"] for r in refs)
        assert not any(d["id"]==r["docId"] and d["status"] in ("pending","reference")
                       for d in graph["documents"] for r in refs)
    sync(c,patient)
    run_queue()
    offer, = inbox(c,patient)
    assert "v1_start" in [d["docId"] for d in offer["knowledgeCitations"]]
    assert c.get("/api/studio/me/right",headers=patient).json()["total"] == 0


def test_profile_scope_and_decision(desktop):
    c, h = desktop
    path = "/api/studio/profile/case_01/"
    assert c.get(path+"left",headers=h).json()["total"] == 0
    p = c.get(path+"right",headers=h).json()
    assert p["week"]["count"] == 5 and p["month"]["count"] == 11
    assert p["trend"]["recent"] == 5 and p["trend"]["prior"] == 6
    assert p["followup"]["samples"] == 2 and len(p["curve"]) == 11
    assert p["trend"]["changes"]["completion"] < 0 and len(p["latest"]["fingers"]) == 5
    assert c.get("/api/studio/overview",headers=h).json()["analyses"]==12
    with db.connect() as conn:
        info = history(conn,"case_01","right")
        info["lastAction"]="tracking"
        info["profile"]["followup"]["before"]["achieved"]=2
        q = asyncio.run(analyze(info))
        assert q["kind"] == "quality" and revision(info,q) is None
        assert "暂不重复" in q["reason"]
        risk = asyncio.run(analyze(history(conn,"case_03","right")))
        assert risk["kind"]=="risk" and revision(info,risk) is None
        conn.execute("DELETE FROM sessions WHERE user_id='case_01' AND completed_reps=4")
    assert c.get(path+"right",headers=h).json()["week"]["count"] == 3


def test_case_policy_promotion_withdrawal_and_rollback(desktop):
    c,h=desktop
    path="/api/studio/experience"
    data=c.get(path,headers=h).json()
    g, = data["groups"]
    assert g["counts"] == [[2,6],[5,6]] and "case_" not in json.dumps(data)
    choice={"trial":1,"context":"lost","arm":1}
    assert c.post(path,headers=h,json=dict(choice,arm=0)).status_code==409
    assert c.post(path,headers=h,json=choice).is_success
    assert c.post(path,headers=h,json=choice).status_code==409
    with db.connect() as conn:
        # The index patient cannot contribute to their own matched group.
        peers=experience.match(conn,"case_01","right")
        assert peers["counts"] == [[2,5],[5,6]]
        conn.execute("INSERT INTO training_cues VALUES('next','case_01',0,1)")
        assert experience.adapt_cue(conn,"case_01","next",CUES[0]) == CUES[1]
        assert experience.match(conn,"patient01","right") is None
        assert experience.match(conn,"case_01","left") is None
    assert c.post(path,headers=h,json=dict(choice,rollbackId=1)).is_success
    with db.connect() as conn:
        assert experience.adapt_cue(conn,"case_01","next",CUES[0]) == CUES[0]
    assert c.post(path,headers=h,json=choice).is_success
    for uid in ["case_01","case_03"]:
        patient = {"Authorization":"Bearer "+db.create_auth_token(uid)}
        assert c.put("/api/cohort/training?enabled=false",headers=patient).is_success
    data = c.get(path,headers=h).json()
    assert not data["groups"] and data["policies"][0]["state"]=="paused"
    with db.connect() as conn:
        assert not conn.execute("SELECT 1 FROM case_applied WHERE plan='next'").fetchone()


def test_admin_issues_numbered_account(desktop):
    c, staff = desktop
    url = "/api/studio/accounts"
    assert c.post(url, headers=staff, json={"review": True}).status_code == 403
    with db.connect() as conn:
        conn.execute("INSERT INTO studio_admins VALUES ('studio_demo')")
    assert c.get("/api/studio/overview", headers=staff).json()["isAdmin"]
    assert c.post(url, headers=staff, json={"review": True, "uid": "patient01"}).status_code == 422
    for assigned in (True, False):
        response = c.post(url, headers=staff, json={"review": assigned})
        assert response.status_code == 201 and response.headers["cache-control"] == "no-store"
        account = response.json()
        uid = account["username"]
        assert uid.startswith("hrp_")
        auth = c.post("/api/auth/login", json=dict(username=uid, password=account["password"])).json()
        patient = {"Authorization": "Bearer " + auth["token"]}
        assert c.post(url, headers=patient, json={"review": False}).status_code == 403
        assert c.get(f"/api/studio/profile/{uid}/right", headers=staff).is_success == assigned
        baseline = sync(c, patient)
        with db.connect() as conn:
            row = conn.execute("SELECT * FROM sessions WHERE session_id=?", (baseline["sessionId"],)).fetchone()
            assert row["frame_count"] == 0
            data = json.loads(row["summary_json"])
            assert not data["evidence"] and not data["dataHonesty"]["note"]
            assert not conn.execute("SELECT 1 FROM cohort_consent WHERE patient=?", (uid,)).fetchone()
        run_queue()
        if not assigned:
            assert inbox(c, patient)
        else:
            result = c.get(f"/api/care/patients/{uid}/right", headers=staff).json()
            assert result["reviews"][0]["state"] == "draft"
            assert not inbox(c, patient)
