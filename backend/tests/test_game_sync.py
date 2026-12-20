from fastapi.testclient import TestClient
from app.db import db
from app.main import app


def test_game_round_trip_paging_and_cross_device_deletion(tmp_path):
    db.set_db_path(tmp_path / "games.db")
    db.init_db()
    db.init_db()
    with TestClient(app) as client:
        def login(name):
            token = client.post("/api/auth/login", json={"username":name, "password":"123456"}).json()["token"]
            return {"Authorization":"Bearer "+token}
        a, b = login("patient01"), login("patient02")
        tennis = dict(sessionId="tennis-1", mode="game_table_tennis", handedness="left", createdAt=7200,
                      completedReps=5, targetReps=5, game=dict(activeMs=28123.5, difficulty="normal",
                      landing="random", counts=dict(good=3, net=1, out=1, miss=0)))
        orchard = dict(sessionId="orchard-1", mode="game_orchard", handedness="left",
                       createdAt=7100, completedReps=7, targetReps=8,
                       assessment=dict(sessionId="orchard-1", mode="game_orchard", durationSec=8,
                       overall=86, dimensions=dict(rom=80, smoothness=85, synergy=81, compensation=86, completion=88),
                       fingerRom=[42,50,51,49,42], fingerStatus=None, weakestFinger=-1, evidence=[],
                       userFeedback={"fatigue":0,"mood":"unknown"},
                       dataHonesty={"sourcesUsed":["vision_rear"],"missingChannels":["tension5","imu"],"note":"vision"}))
        url="/api/sessions"
        def sync(*items, headers=a):
            return client.post(url+"/sync", headers=headers, json={"sessions":items})
        assert client.get(url+"/games?userId=patient01").status_code==401
        assert sync(tennis,orchard).json()["syncedCount"]==2
        assert client.get(url+"?excludeGames=true",headers=a).json()==[]
        assert client.delete(url+"/tennis-offline?game=true",headers=a).status_code==200
        assert sync({**tennis,"sessionId":"tennis-offline"}).json()["syncedCount"]==0
        assert sync(tennis).json()["results"][0]["status"]=="already_synced"
        assert sync(tennis,headers=b).status_code==403
        assert sync({**tennis,"completedReps":2}).status_code==422
        assert sync({**tennis,"assessment":orchard["assessment"]}).status_code==422
        assert sync({**tennis,"game":{**tennis["game"],"landing":"fixed"}}).status_code==409
        assert not client.get(url+"/games",headers=b).json()["sessions"]
        first=client.get(url+"/games?limit=1",headers=a).json()
        assert first["sessions"][0]["sessionId"]=="orchard-1"
        second=client.get(url+"/games",headers=a,params={"after":first["nextCursor"]}).json()
        row=second["sessions"][0]
        assert second["nextCursor"] is None and row["game"]==tennis["game"]
        assert row["overallScore"] is None and row["assessment"] is None and row["frameCount"]==0
        assert client.delete(url+"/tennis-1",headers=b).status_code==403
        assert client.delete(url+"/tennis-1",headers=a).status_code==200
        assert sync(tennis).json()["results"][0]["status"]=="deleted"
        assert client.get(url+"/games",headers=a).json()["deleted"]==["tennis-1","tennis-offline"]
        assert client.get(url+"/games",headers=b).json()["deleted"]==[]
        assert client.delete(url+"/orchard-1",headers=a).status_code==200
        assert not client.get(url,headers=a).json()
        assert sync(orchard).json()["results"][0]["status"]=="deleted"
