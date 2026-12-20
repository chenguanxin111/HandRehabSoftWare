"""Run the desktop walkthrough on loopback with disposable, synthetic data only."""
import argparse
import asyncio
import os
from pathlib import Path
import secrets
import socket
from tempfile import TemporaryDirectory
import webbrowser


def seed(folder):
    from app.agent import learning
    from app.agent.portrait import DAY
    from app.agent.worker import drain
    from app.care import now
    from app.db import db
    from app.models.schemas import RehabPrescription
    from scripts.create_care_account import create

    if db.db_path.resolve() != (Path(folder) / "demo.db").resolve() or db.db_path.exists():
        raise RuntimeError("Expected an unused demonstration database")
    create("reviewer", "studio_demo", "合成数据演示", secrets.token_hex(16))
    start = now() - 34*DAY
    with db.connect() as c:
        learning.change(c, "studio_demo", 0, "start", "right/vision_rear", None)

    for index in range(12):
        uid = f"case_{index+1:02d}"
        create("patient", uid, f"模拟患者 {index+1:02d}", secrets.token_hex(16))
        db.save_baseline(user_id=uid, handedness="right", finger_rom=[45,54,53,41,38],
                         finger_min_extension=[0]*5, source="vision_rear", created_at=start)
        with db.connect() as c:
            c.execute("INSERT INTO care_grants VALUES(?,'studio_demo')", (uid,))
            c.execute("INSERT INTO training_consent VALUES(?,?)", (uid, secrets.token_hex(12)))
        for ver in (1,2):
            arm = index % 2
            pid = f"care_{uid}_{ver}"
            at = start if ver == 1 else start + 9*DAY
            plan = RehabPrescription(prescriptionId=pid, handedness="right", version=ver,
                status="adopted" if ver == 2 else "superseded", adoptedAt=at, userConfirmed=ver == 2,
                targetMode="twin_extension", focusFingers=[1,2,3,4], extensionOnly=True,
                difficulty=1, targetFlexionDeg=40, holdMs=1000, repsPerSet=3,
                restSec=15 if ver==1 else 25, durationSec=180, planSummary=dict(title="整手开合",
                cycles=2, durationMin=3, intensityLabel="演示"), rationale="合成数据",
                knowledgeCitations=[], encouragement=learning.CUES[arm], safetyNotice="演示",generatedBy="reviewed")
            with db.connect() as c:
                c.execute("""INSERT INTO prescriptions(prescription_id,user_id,handedness,confirmed,created_at,
                    adopted_at,prescription_json,version,status) VALUES(?,?,'right',?,?,?,?,?,?)""",
                    (pid,uid,int(ver==2),at,at,plan.model_dump_json(),ver,plan.status))
                c.execute("INSERT INTO training_cues VALUES(?,?,?,1)", (pid,uid,arm))
            for j,days in enumerate([33,31] if ver == 1 else [23,19,16,13,10,8,6,4,2,1,0]):
                lost = int((ver==1 and (j or index in (0,2,4,6,9))) or (ver==2 and j==0 and index in (0,2,4,6,9)) or (j>=9 and index==0))
                ok = not lost and not (index==3 and j>=9)
                count = 6 if ok else 4
                fatigue = 5 if index==2 and j==10 else 2
                score = 55+((index+j*7)%9)+2*j
                sid = pid+str(j)
                summary = dict(sessionId=sid, mode="twin_extension", durationSec=55,
                    fingerStatus=None, evidence=[], overall=score,
                    dataHonesty={"sourcesUsed":["vision_rear"],"missingChannels":["tension"],"note":"合成数据"},
                    userFeedback={"fatigue":fatigue}, dimensions=dict(rom=score,
                    smoothness=score-7, synergy=score+6, compensation=score+10, completion=100 if ok else 67),
                    fingerRom=[score-23,score-18,score-17,score-27,score-31],
                    execution=dict(prescriptionId=pid, version=ver, algorithm="twin-v2", calibrationAt=start,
                    stop="target" if ok else "manual", interruptions=lost, totalSec=180, limitMs=180000,
                    activeMs=55000, holdMs=1000, restMs=plan.restSec*1000, sets=2,reps=3,
                    flexDeg=40,openDeg=30,pinchRatio=None,releaseRatio=None,next=None))
                db.upsert_synced_session(session_id=sid,user_id=uid,mode="twin_extension",handedness="right",
                    source="vision_rear",created_at=now()-days*DAY-index*600000,
                    completed_reps=count,target_reps=6,assessment_dict=summary,frames=[])
    asyncio.run(drain(until=now()))
    return db.create_auth_token("studio_demo")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--headless", action="store_true")
    args = parser.parse_args()
    with TemporaryDirectory(prefix="studio-") as folder, socket.socket() as sock:
        os.environ.update(SQLITE_PATH=str(Path(folder)/"demo.db"), LLM_MODE="offline", LLM_API_KEY="",
                          DASHSCOPE_API_KEY="", LLM_FALLBACK_API_KEY="")
        from app.main import app
        import uvicorn
        token = seed(folder)
        sock.bind(("127.0.0.1",0))
        url = f"http://127.0.0.1:{sock.getsockname()[1]}/studio/#demo={token}"
        if args.headless:
            print(url,flush=True)
        else:
            import threading
            threading.Timer(1.5, webbrowser.open, args=[url]).start()
            print("Local synthetic demo. Press Ctrl+C to stop.",flush=True)
        uvicorn.Server(uvicorn.Config(app, access_log=False)).run(sockets=[sock])


if __name__ == "__main__":
    main()
