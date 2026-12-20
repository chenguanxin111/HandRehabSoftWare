import json
from pathlib import Path

from fastapi.testclient import TestClient

from app.agent.retriever import retriever
from app.db import db
from app.main import app


def login(client, username):
    reply = client.post("/api/auth/login", json={"username": username, "password": "123456"})
    return {"Authorization": "Bearer " + reply.json()["token"]}


def test_m9_cards_and_consent(tmp_path: Path):
    db.set_db_path(tmp_path / "coach.db")
    db.init_db()
    url = "/api/agent/preferences/right"
    chat = "/api/agent/chat"
    with TestClient(app) as c:
        a, b = login(c, "patient01"), login(c, "patient02")
        assert c.get(url).status_code == 401
        pref = {"enabled": True, "source": "chat", "finger": 1, "view": "table_tennis", "reason": "pace", "minutes": 5}
        saved = c.put(url, headers=a, json=pref).json()
        assert saved["revision"] == 1 and saved["updatedAt"] > 0
        assert c.put(url, headers=a, json=pref).status_code == 409
        assert not c.get(url, headers=b).json()["view"]
        assert not c.get(url.replace("right","left"), headers=a).json()["view"]
        request = {"message": "今天练什么？", "calibratedFingers":[1]}
        response = c.post(chat, headers=a, json=request).json()
        card = response["card"]
        assert card["view"] == "table_tennis" and card.get("finger") is None and "太快" in card["basis"]
        assert "张掌" in card["summary"]
        assert "start" not in c.post(chat, headers=a, json={"message":"只能练食指，想打球"}).json()["card"]["actions"]
        assert "start" in card["actions"] and response["citations"][0]["docId"] == "app_tennis"
        assert c.post(chat,headers=b,json={**request,"threadId":response["threadId"]}).status_code == 403
        assert c.post(chat,headers=a,json={"message":"我只能练中指，今天只有3分钟"}).json()["card"]["kind"] == "calibration"
        for q in ("手麻，可以热敷吗？","我手疼，还要打球","手指发麻，还能热敷吗？"):
            r = c.post(chat+"/stream", headers=a, json={**request,"message":q,"voiceMode":True})
            events = [json.loads(line[6:]) for line in r.text.splitlines() if line.startswith("data: ")]
            assert "停止" in events[0]["delta"]
            assert events[-1]["card"]["kind"] == "safety"
            assert "start" not in events[-1]["card"]["actions"]
            assert not events[-1]["prescriptionCard"]
        for note in ("医嘱禁止弯曲", "暂停", "我只能练食指", "单指打球"):
            blocked = c.post("/api/agent/prescribe", headers=a, json={
                "userNote": note, "fingerRom": [25, 45, 40, 35, 30],
            })
            assert blocked.status_code == 409
            assert blocked.json()["detail"] in ("unsupported_request", "safety_review_required")
        cleared = c.put(url, headers=a, json={"enabled":False,"revision":1}).json()
        assert not cleared["view"] and not cleared["reason"]
        assert c.post(chat, headers=a, json=request).json()["card"]["kind"] == "calibration"
        assert c.post(chat,headers=a,json={"message":"不痛，给我一个方案"}).json()["card"]["kind"] == "calibration"
        assert c.post(chat,headers=a,json={"message":"怎么设置洗衣机"}).json()["citations"] == []


def test_only_applicable_documents_are_ranked():
    assert not retriever.retrieve("晨僵 热敷",purpose="chat")
    assert not retriever.retrieve("乒乓",purpose="chat", exclusions=["discomfort"])
    assert retriever.retrieve("乒乓",purpose="chat")[0].action_refs == ("table_tennis",)

def test_batch_owner_and_single_finger_review(tmp_path: Path):
    db.set_db_path(tmp_path / "single.db")
    db.init_db()
    with TestClient(app) as c:
        result = dict(targetFinger=1, algorithm="single-v1", flexTargetDeg=52, openMaxDeg=26,
                      holdMs=220, range={"minOpenDeg":12,"maxFlexDeg":64}, uncountedReasons=[])
        assessment = dict(sessionId="m9-single", mode="twin_single_finger", singleFinger=result,
                          fingerStatus=None, weakestFinger=-1, durationSec=8, overall=100,
                          dimensions=dict(rom=0,smoothness=0,synergy=0,compensation=0,completion=100),
                          fingerRom=[0,52,0,0,0], evidence=[], userFeedback={"fatigue":0,"mood":"unknown"},
                          dataHonesty={"sourcesUsed":["vision_rear"],"missingChannels":["tension5","imu"],"note":"vision"})
        item = dict(sessionId="m9-single", mode="twin_single_finger", handedness="right", createdAt=100,
                    completedReps=5, targetReps=5, assessment=assessment)
        def sync(uid):
            return c.post("/api/sessions/sync", json={"userId":uid,"sessions":[item]})
        assert sync("testA").status_code == 200
        assert sync("testB").status_code == 403
        assert c.get("/api/sessions").json() == []
        row = c.get("/api/sessions", params={"userId":"testA"}).json()[0]
        assert row["overallScore"] is None and row["assessment"]["singleFinger"] == result
        reply = c.post("/api/agent/chat",json={"userId":"testA","message":"查看报告"}).json()
        assert reply["card"]["kind"] == "review" and "食指" in reply["reply"] and "拇指" not in reply["reply"]
        item["createdAt"] = 200
        item["sessionId"] = assessment["sessionId"] = "m9-fatigue"
        assessment["userFeedback"]["fatigue"] = 4
        assert sync("testA").status_code == 200
        blocked = c.post("/api/agent/prescribe", json={"userId":"testA","fingerRom":[25,45,40,35,30]})
        assert blocked.status_code == 409 and blocked.json()["detail"] == "safety_review_required"
