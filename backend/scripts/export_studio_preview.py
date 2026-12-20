"""Build the public, read-only gallery only from an isolated demo database."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory


def main():
    with TemporaryDirectory(prefix="studio-preview-") as folder:
        os.environ.update(SQLITE_PATH=str(Path(folder)/"demo.db"), LLM_MODE="offline",
                          DASHSCOPE_API_KEY="", LLM_API_KEY="", LLM_FALLBACK_API_KEY="")
        from scripts.demo_studio import seed
        from fastapi.testclient import TestClient
        from app.main import app
        headers = {"Authorization": "Bearer " + seed(folder)}
        with TestClient(app) as c:
            def get(path):
                response = c.get("/api/"+path, headers=headers)
                response.raise_for_status()
                return response.json()
            data = {s: get(s) for s in ("studio/overview","studio/experience","studio/knowledge")}
            # Publish only the demonstration graph and its references.
            kb = data["studio/knowledge"]
            public = {n["id"] for n in kb["nodes"] if n["type"] == "document"}
            kb["documents"] = [d for d in kb["documents"] if d["id"] in public and d["status"] != "pending"]
            people = data["studio/overview"]["patients"]
            assert {p["id"] for p in people} == {f"case_{i:02}" for i in range(1,13)}
            for p in people:
                for hand in ("left","right"):
                    key = p["id"] + "/" + hand
                    data["studio/profile/"+key] = get("studio/profile/"+key)
                    info = get("care/patients/"+key)
                    for r in info["reviews"]:
                        r["basis"] = {"active": r["basis"]["active"]}
                    data["care/patients/"+key] = {k:info[k] for k in ("baselineAt","active","reviews","audit")}
            raw = json.dumps(data,ensure_ascii=False,separators=(",",":"))
            assert "hrt_" not in raw and "Bearer " not in raw
            (Path(__file__).resolve().parents[1]/"app/studio/sample.json").write_text(raw,encoding="utf8")


if __name__ == "__main__":
    main()
