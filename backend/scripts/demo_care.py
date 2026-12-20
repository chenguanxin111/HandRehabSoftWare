"""Run the built app and synthetic cases on a temporary loopback server."""
import os
from pathlib import Path
import secrets
import socket
import tempfile
from uuid import uuid4


def main():
    assets = Path(__file__).resolve().parents[2] / "android-app/app/src/main/assets/web-twin"
    index = (assets / "index.html").read_text(encoding="utf8")
    with tempfile.TemporaryDirectory(prefix="handrehab-demo-") as folder:
        path = Path(folder) / "demo.db"
        os.environ.update(SQLITE_PATH=str(path), LLM_MODE="offline", DASHSCOPE_API_KEY="",
                          LLM_API_KEY="", LLM_FALLBACK_API_KEY="")
        import uvicorn
        from fastapi.responses import HTMLResponse
        from fastapi.staticfiles import StaticFiles
        from app.db import db
        from app.main import app
        from app.care import DEMO, now
        from scripts.create_care_account import create

        if db.db_path.resolve() != path.resolve():
            raise RuntimeError("Refusing to seed a non-temporary database")
        password = secrets.token_urlsafe(12)
        create("demo_reviewer", "demo_staff", "演示复核员", password)
        create("reviewer", "study_staff", "群体分析演示", password)
        for uid, reason in zip(DEMO, ("tracking", "discomfort", "pace")):
            db.save_baseline(user_id=uid, handedness="right", finger_rom=[55]*5,
                             finger_min_extension=[0]*5, source="vision_rear")
            db.coach_preferences(uid, "right", dict(revision=0, enabled=True, reason=reason, view="table_tennis"))
            with db.connect() as c:
                from app.evaluator.five_dim import evaluate_five_dim
                from app.models.schemas import HandStateFrame
                from tests.test_sessions_sync import _sample_frames
                sid = uuid4().hex
                assessment = evaluate_five_dim(session_id=sid, mode="twin_extension",
                    frames=[HandStateFrame.model_validate(f) for f in _sample_frames(24, "right")],
                    completed_reps=4, target_reps=6, baseline_rom=None)
                if uid != "patient03":
                    c.execute("INSERT INTO care_grants VALUES(?, 'demo_staff')", (uid,))
                c.execute("""INSERT INTO sessions(session_id,user_id,mode,handedness,source,status,created_at,
                           completed_reps,target_reps,summary_json)
                           VALUES(?,?,'twin_extension','right','vision_rear','completed',?,4,6,?)""",
                           (sid, uid, now(),assessment.model_dump_json()))
                c.execute("UPDATE agent_jobs SET due=0 WHERE patient=?", (uid,))
        for i, outcome in enumerate(("exit_before_hit", "exit_before_hit", "complete_hit",
                                     "exit_after_hit", "complete_miss", "started")):
            uid = "sample_" + str(i)
            create("patient", uid, "合成样本", secrets.token_hex(16))
            with db.connect() as c:
                c.execute("INSERT INTO cohort_consent VALUES(?,?)", (uid, uuid4().hex))
                for result in ([outcome, "complete_hit"] if not i else [outcome]):
                    c.execute("INSERT INTO cohort_events VALUES(?,?,?,?,?,?,?,?,?,?)",
                              (uid, uuid4().hex, "tennis-right-easy-fixed", "vision_rear",
                               "android", "palm-v1", "fixed-v1", result, 0, now()))

        @app.get("/", response_class=HTMLResponse)
        @app.get("/index.html", response_class=HTMLResponse)
        def home():
            return index.replace("<head>", """<head><script>
                localStorage.setItem('handrehab2027.server_url.v1',location.origin);
                localStorage.setItem('handrehab2027.server_url.custom.v1','1');
                </script>""").replace("<body>", """<body>
                <div style="position:fixed;right:0;bottom:0;z-index:99999;background:#073b42;color:white;
                    padding:2px 8px;font:12px system-ui;pointer-events:none">隔离演示 · 合成数据</div>""")

        app.mount("/", StaticFiles(directory=assets))
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            print(f"Demo: http://127.0.0.1:{sock.getsockname()[1]}/", flush=True)
            print(f"demo_staff / study_staff  ->  {password}", flush=True)
            server = uvicorn.Server(uvicorn.Config(app, access_log=False))
            server.run(sockets=[sock])


if __name__ == "__main__":
    main()
