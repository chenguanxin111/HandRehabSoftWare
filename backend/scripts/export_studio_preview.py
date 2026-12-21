"""Build the public, read-only gallery only from an isolated demo database."""
import argparse
import json
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]
STUDIO = ROOT / "app/studio"


def storyboard(data):
    """Static gallery fixtures only. Never insert them into the care database."""
    for person in data["studio/overview"]["patients"]:
        person["name"] = "样本 " + person["id"][-2:]
    profile = data["studio/profile/case_01/right"]
    care = data["care/patients/case_01/right"]
    review = care["reviews"][0]
    for active in (care["active"], review["basis"]["active"]):
        active.update(targetFlexionDeg=60, restSec=20)
    proposal = review["proposal"]
    proposal.update(kind="pace", action="调低屈曲目标，延长组间休息",
                    reason="中指活动度达到 78°，拇指为 42°。近三次反馈微累，建议放缓节奏。",
                    citations=[], professionalRefs=["v1_rest", "v1_session"])
    proposal["parameters"].update(targetFlexionDeg=52, restSec=30)
    profile["story"] = dict(fatigue=[3, 3, 3], focus=0)
    profile["latest"]["fingers"] = [42, 66, 78, 63, 54]
    scores = [57, 62, 60, 68, 71, 67, 75, 79, 77, 84, 88]
    for row, score in zip(profile["curve"], scores, strict=True):
        row["scores"] = dict(rom=score-5, smoothness=score+2, synergy=score-3,
                             compensation=score-2, completion=score+8)
    profile["latest"]["scores"] = profile["curve"][-1]["scores"]
    for name, rows in (("now", profile["curve"][-5:]), ("before", profile["curve"][:-5])):
        profile["trend"][name]["axes"] = {
            k: round(sum(r["scores"][k] for r in rows)/len(rows), 1)
            for k in profile["latest"]["scores"]}
    trend = profile["trend"]
    trend["now"]["fingers"] = [40, 62, 74, 60, 51]
    trend["before"]["fingers"] = [38, 52, 58, 49, 41]
    trend["fingerChanges"] = [a-b for a,b in zip(trend["now"]["fingers"],trend["before"]["fingers"])]
    trend["changes"] = {k: round(v-trend["before"]["axes"][k],1) for k,v in trend["now"]["axes"].items()}
    profile["week"].update(fatigue=2.6, interruptions=0, achieved=5)
    profile["month"].update(fatigue=2.3, interruptions=1, achieved=10)
    profile["versions"][0].update(profile["month"])
    profile["summary"] = proposal["reason"]
    profile["similar"] = profile["followup"] = None
    proposal["observations"] = dict(week=profile["week"], month=profile["month"], changes=trend["changes"])
    study = data["studio/experience"]
    study["cues"] = study["trial"]["cues"] = [
        "跟着示范慢慢开合。", "别着急，先把手放进画面，我们一起慢慢来。"]
    # Separate illustrative cohorts, independent of the live policy and trial totals.
    study["examples"] = [
        dict(context="partial", counts=[[3, 8], [5, 8]]),
        dict(context="done", counts=[[5, 8], [6, 8]]),
    ]


def screenshots():
    from playwright.sync_api import sync_playwright

    out = ROOT.parent / "dev-docs/report/M11/studio"
    out.mkdir(parents=True, exist_ok=True)
    handler = partial(SimpleHTTPRequestHandler, directory=str(STUDIO))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        try:
            page = browser.new_page(viewport={"width": 1920, "height": 1080})
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(f"http://127.0.0.1:{server.server_port}/?demo=1")
            page.wait_for_selector("#twin")
            page.wait_for_load_state("networkidle")
            for i, name in enumerate(("overview", "portrait", "decisions", "learning", "graph")):
                if i:
                    page.locator(f'nav [data-val="{i}"]').click()
                    page.wait_for_selector(".stage")
                page.mouse.move(0, 0)
                page.wait_for_timeout(700)
                assert not errors, errors
                assert not page.locator("#panel table").count()
                bounds = page.evaluate("[document.documentElement.scrollWidth,document.documentElement.scrollHeight]")
                assert bounds == [1920, 1080], (name, bounds)
                page.screenshot(path=out / f"{name}.png")
        finally:
            browser.close()
            server.shutdown()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--screenshots", action="store_true", help="Capture the existing gallery with Playwright")
    if parser.parse_args().screenshots:
        return screenshots()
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
            # Approve the eligible cue only inside this disposable demo database.
            group = next(g for g in get("studio/experience")["groups"]
                         if g["context"] == "lost" and g["candidate"] is not None)
            c.post("/api/studio/experience", headers=headers, json={
                "trial": group["trial"], "context": group["context"], "arm": group["candidate"],
            }).raise_for_status()
            data = {s: get(s) for s in ("studio/overview","studio/experience","studio/knowledge")}
            assert any(p["state"] == "live" for p in data["studio/experience"]["policies"])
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
            storyboard(data)
            raw = json.dumps(data,ensure_ascii=False,separators=(",",":"))
            assert "hrt_" not in raw and "Bearer " not in raw
            (Path(__file__).resolve().parents[1]/"app/studio/sample.json").write_text(raw,encoding="utf8")


if __name__ == "__main__":
    main()
