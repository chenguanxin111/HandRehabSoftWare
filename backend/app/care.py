"""Backend review, event provenance and consent. All writes share the caller's transaction."""
import json
import time

from fastapi import HTTPException

from app.agent.portrait import measures, portrait

AGENT = ":cloud:"
DEMO = ("patient01", "patient02", "patient03")
SCHEMA = """
CREATE TABLE IF NOT EXISTS studio_admins (
    uid TEXT PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS care_grants (
    patient TEXT REFERENCES users(user_id), reviewer TEXT REFERENCES users(user_id),
    PRIMARY KEY(patient,reviewer)
);
CREATE TABLE IF NOT EXISTS care_reviews (
    id TEXT PRIMARY KEY, patient TEXT NOT NULL, reviewer TEXT NOT NULL, hand TEXT NOT NULL,
    state TEXT NOT NULL, created INTEGER NOT NULL, evidence TEXT NOT NULL, proposal TEXT NOT NULL,
    sent TEXT, note TEXT
);
CREATE INDEX IF NOT EXISTS care_patient ON care_reviews(patient,hand,created);
CREATE TABLE IF NOT EXISTS care_audit (
    id INTEGER PRIMARY KEY, actor TEXT NOT NULL, patient TEXT, action TEXT NOT NULL,
    ref TEXT, version INTEGER, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cohort_consent (patient TEXT PRIMARY KEY, epoch TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cohort_events (
    patient TEXT NOT NULL, session TEXT NOT NULL, task TEXT NOT NULL, source TEXT NOT NULL,
    device TEXT NOT NULL, algorithm TEXT NOT NULL, calibration TEXT NOT NULL,
    outcome TEXT NOT NULL, strategy INTEGER NOT NULL, created INTEGER NOT NULL,
    PRIMARY KEY(patient,session)
);
CREATE TABLE IF NOT EXISTS cohort_pilot (
    version INTEGER PRIMARY KEY, group_key TEXT NOT NULL, state TEXT NOT NULL,
    validation TEXT NOT NULL, reviewer TEXT NOT NULL, created INTEGER NOT NULL
);
"""


def now():
    return int(time.time() * 1000)


def audit(c, actor, patient, action, ref=None, version=None):
    c.execute("INSERT INTO care_audit(actor,patient,action,ref,version,at) VALUES(?,?,?,?,?,?)",
              (actor, patient, action, ref, version, now()))


def authorize(c, patient, reviewer):
    if not c.execute("SELECT 1 FROM care_grants WHERE patient=? AND reviewer=?",
                     (patient, reviewer)).fetchone():
        raise HTTPException(403, "grant_required")


def history(c, uid, hand):
    pref = c.execute("SELECT payload, revision FROM coach_preferences WHERE user_id=? AND handedness=?",
                     (uid, hand)).fetchone()
    prefs = json.loads(pref[0]) if pref else {}
    rows = c.execute("""
        SELECT * FROM sessions WHERE user_id=? AND handedness=? AND status='completed'
        AND source IN ('vision_front','vision_rear') AND summary_json IS NOT NULL
        AND mode IN ('twin_extension','twin_pinch','twin_single_finger','baseline_rom')
        ORDER BY created_at DESC, rowid DESC LIMIT 20
    """, (uid, hand))
    results = []
    for row in rows:
        data = json.loads(row["summary_json"])
        if (data.get("dataHonesty") or {}).get("sourcesUsed") != [row["source"]]:
            continue
        run = data.get("execution") or {}
        scores, fingers = measures(data, row["mode"])
        results.append(dict(scores=scores, fingers=fingers, id=row["session_id"], at=row["created_at"], task=row["mode"],
                            done=row["completed_reps"], target=row["target_reps"],
                            fatigue=(data.get("userFeedback") or {}).get("fatigue") or None,
                            source=row["source"], run=run))
    base = c.execute("""SELECT created_at,source,finger_max_flexion_json FROM baselines WHERE user_id=? AND handedness=?
                         ORDER BY created_at DESC, id DESC LIMIT 1""", (uid, hand)).fetchone()
    active = c.execute("""SELECT prescription_json,version,adopted_at FROM prescriptions WHERE user_id=? AND handedness=?
                          AND status='adopted' AND confirmed=1""", (uid, hand)).fetchone()
    plan = json.loads(active[0]) if active else None
    if plan:
        plan.update(version=int(active[1] or 1), adoptedAt=active[2])
    previous = c.execute("SELECT evidence,proposal FROM care_reviews WHERE id=?",
                         (plan["prescriptionId"],)).fetchone() if plan else None
    applied = bool(previous and pref and json.loads(previous[0])["preferenceVersion"] == pref[1])
    # Anchor the decision to its input, not the wall clock. A midnight rollover
    # must never invalidate a patient's outstanding offer.
    anchor = max(results[0]["at"] if results else 0, base[0] if base else 0)
    profile = portrait(c, uid, hand, anchor)
    profile.pop("curve")
    return dict(hand=hand, profile=profile, lastAction=json.loads(previous[1]).get("kind") if previous else None, preferenceApplied=applied, baselineRom=json.loads(base[2]) if base else None, records=results, reason=prefs.get("reason") if prefs.get("enabled") else None,
                preferenceVersion=pref[1] if pref else 0, view=prefs.get("view"),
                baselineAt=base[0] if base and base[1] in ("vision_rear", "vision_front") else None,
                active=plan)


def risk(h):
    return h["reason"] == "discomfort" or any(
        (r["fatigue"] or 0) >= 4 or r["run"].get("stop") == "discomfort"
        for r in h["records"][:3])


def unchanged(h, evidence):
    # Retain confirmation support for outstanding pre-Studio offers.
    old = json.loads(evidence)
    if "profile" not in old:
        h = {k:v for k,v in h.items() if k not in ("profile","lastAction")}
        h["records"] = [{k:v for k,v in r.items() if k not in ("scores","fingers")} for r in h["records"]]
    return h == old


def check_snapshot(c, review):
    h = history(c, review["patient"], review["hand"])
    if not unchanged(h, review["evidence"]):
        raise HTTPException(409, "history_changed")
    if risk(h) or not h["baselineAt"]:
        raise HTTPException(409, "safety_review_required")


def transition(c, pid, actor, state, version):
    row = c.execute("SELECT patient FROM care_reviews WHERE id=?", (pid,)).fetchone()
    if row:
        c.execute("UPDATE care_reviews SET state=? WHERE id=?", (state, pid))
        audit(c, actor, row[0], state, pid, version)


def withdraw(c, review, actor, state="revoked"):
    if review["state"] not in ("sent", "adopted", "draft"):
        raise HTTPException(409, "state_conflict")
    pid = review["id"]
    row = c.execute("SELECT version FROM prescriptions WHERE prescription_id=?", (pid,)).fetchone()
    c.execute("""UPDATE prescriptions SET confirmed=0, status='revoked',
        prescription_json=json_set(prescription_json,'$.status','revoked','$.userConfirmed',json('false'))
        WHERE prescription_id=?""", (pid,))
    transition(c, pid, actor, state, row[0] if row else None)


def validate_confirm(c, uid, pid, existing, payload):
    from app.models.schemas import RehabPrescription

    review = c.execute("SELECT * FROM care_reviews WHERE id=?", (pid,)).fetchone()
    if not existing:
        # Only locally generated plans may originate at the client.
        if review or payload.get("generatedBy") != "offline_rules" or pid.startswith("care_"):
            raise HTTPException(409, "candidate_required")
        return payload
    saved = RehabPrescription.model_validate_json(existing["prescription_json"]).model_dump()
    for key in saved:
        if key not in ("userConfirmed", "adoptedAt", "version", "status") and saved[key] != payload.get(key):
            raise HTTPException(409, "candidate_changed")
    if not existing["confirmed"]:
        if now() - existing["created_at"] > 7 * 86400000:
            raise HTTPException(409, "candidate_expired")
        if review:
            if review["state"] != "sent" or payload.get("version") != existing["version"]:
                raise HTTPException(409, "state_conflict")
            if review["reviewer"] != AGENT:
                authorize(c, uid, review["reviewer"])
            check_snapshot(c, review)
    return saved


def validate_result(row, run, mode, completed, target):
    p = json.loads(row["prescription_json"])
    if not p.get("planSummary"):
        raise HTTPException(422, "incomplete_prescription")
    total = p["durationSec"]
    minutes = p["planSummary"]["durationMin"]
    if p.get("extensionOnly") or minutes <= 4:
        ext, pinch = total, 0
    elif minutes <= 9:
        ext = int(total * ((minutes * 3 + 4) // 5) / minutes + .5)
        pinch = total - ext
    else:
        ext = int(total * int(minutes * .45 + .5) / minutes + .5)
        pinch = int(total * int(minutes * .3 + .5) / minutes + .5)
    expected = dict(totalSec=total, holdMs=p["holdMs"], next=None)
    if mode == "twin_extension":
        expected.update(next="pinch" if pinch else None, pinchRatio=None, releaseRatio=None, flexDeg=p["targetFlexionDeg"], openDeg=min(30, p["targetFlexionDeg"] - 8),
                        limitMs=ext * 1000, sets=p["planSummary"]["cycles"], reps=p.get("repsPerSet", 3),
                        restMs=p.get("restSec", 15) * 1000)
        count = expected["sets"] * expected["reps"]
    elif mode == "twin_pinch" and pinch:
        expected.update(next="games" if total > ext+pinch else None, flexDeg=None, openDeg=None, pinchRatio=.42, releaseRatio=.72, limitMs=pinch * 1000, sets=1, reps=3, restMs=0)
        count = 12
    else:
        raise HTTPException(422, "task_mismatch")
    if (any(run[k] != v for k,v in expected.items()) or target != count or completed > target
            or run["activeMs"] > run["limitMs"] or (run["stop"] == "target" and completed != target)
            or (run["stop"] == "timeout" and run["activeMs"] != run["limitMs"])):
        raise HTTPException(422, "execution_mismatch")


def install_jobs(c):
    """Queue in the same transaction as the observation, including late feedback."""
    c.executescript("""
        CREATE TABLE IF NOT EXISTS agent_log(
            id INTEGER PRIMARY KEY, patient TEXT, hand TEXT, created INTEGER,
            kind TEXT, engine TEXT, outcome TEXT);
        CREATE INDEX IF NOT EXISTS log_patient ON agent_log(patient,hand,created);
        CREATE INDEX IF NOT EXISTS history_by_hand ON sessions(user_id,handedness,created_at);
        CREATE TABLE IF NOT EXISTS agent_jobs(
            patient TEXT, hand TEXT, generation INTEGER DEFAULT 1, due INTEGER,
            last_kind TEXT, PRIMARY KEY(patient, hand));
        CREATE INDEX IF NOT EXISTS pending_jobs ON agent_jobs(due) WHERE due IS NOT NULL;
        CREATE TABLE IF NOT EXISTS training_consent(patient TEXT PRIMARY KEY, epoch TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS training_cues(
            plan TEXT PRIMARY KEY, patient TEXT NOT NULL, arm INTEGER NOT NULL, version INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS cue_by_user ON training_cues(patient,version);
        CREATE TABLE IF NOT EXISTS case_policy(
            id INTEGER PRIMARY KEY, trial INTEGER, context TEXT, arm INTEGER,
            evidence TEXT, reviewer TEXT, created INTEGER, state TEXT);
        CREATE UNIQUE INDEX IF NOT EXISTS case_active ON case_policy(trial,context) WHERE state='live';
        CREATE TABLE IF NOT EXISTS case_applied(
            plan TEXT PRIMARY KEY REFERENCES training_cues(plan) ON DELETE CASCADE,
            policy INTEGER REFERENCES case_policy(id));
        CREATE TABLE IF NOT EXISTS training_policy(
            version INTEGER PRIMARY KEY, state TEXT, arm INTEGER, evidence TEXT, reviewer TEXT, created INTEGER);
    """)
    eligible = """status='completed' AND source IN ('vision_front','vision_rear') AND summary_json IS NOT NULL
                  AND mode IN ('twin_extension','twin_pinch','twin_single_finger','baseline_rom')"""
    c.execute(f"""INSERT OR IGNORE INTO agent_jobs(patient,hand,due)
                  SELECT DISTINCT s.user_id,handedness,0 FROM sessions s JOIN users USING(user_id)
                  WHERE role='patient' AND {eligible}""")
    for table, event in (("sessions", "INSERT"), ("sessions", "UPDATE OF summary_json"),
                         ("sessions", "DELETE"), ("baselines", "INSERT"), ("coach_preferences", "INSERT")):
        ref = "OLD" if event == "DELETE" else "NEW"
        condition = ""
        if table == "sessions":
            condition = f" AND {ref}.mode IN ('twin_extension','twin_pinch','twin_single_finger','baseline_rom')"
        c.execute(f"""CREATE TRIGGER IF NOT EXISTS queue_{table}_{event.split()[0]}
            AFTER {event} ON {table}
            WHEN EXISTS(SELECT 1 FROM users WHERE user_id={ref}.user_id AND role='patient'){condition}
            BEGIN
              INSERT INTO agent_jobs(patient,hand,due)
                VALUES({ref}.user_id,{ref}.handedness,CAST(strftime('%s','now') AS INTEGER)+2)
              ON CONFLICT(patient,hand) DO UPDATE SET generation=generation+1,due=excluded.due;
            END""")
