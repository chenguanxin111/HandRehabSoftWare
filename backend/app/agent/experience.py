"""Learn follow-up cues from matched, consented executions. Only aggregates leave this module."""
import json
from collections import defaultdict

from fastapi import HTTPException

from app.agent.learning import CUES, MIN_ARM, active
from app.care import DEMO, audit, now

CONTEXTS = {"lost": "上次有追踪中断", "partial": "上次未完成任务", "done": "上次完整达标"}


def observations(c, trial, only=None):
    hand, source = json.loads(trial["evidence"])["group"].split("/")
    query = """SELECT t.patient,t.arm,t.plan,s.summary_json,s.completed_reps,s.target_reps,
                      p.version, x.policy FROM training_cues t
               JOIN training_consent USING(patient)
               JOIN users u ON u.user_id=t.patient AND u.role='patient'
               JOIN prescriptions p ON p.prescription_id=t.plan AND p.user_id=t.patient
               JOIN sessions s ON s.prescription_id=t.plan AND s.user_id=t.patient
               LEFT JOIN case_applied x ON x.plan=t.plan
               WHERE t.version=? AND s.handedness=? AND s.source=?
               AND s.mode='twin_extension' AND s.status='completed' AND s.summary_json IS NOT NULL
               AND p.adopted_at IS NOT NULL AND p.handedness=s.handedness
               AND (? IS NULL OR t.patient=?) ORDER BY s.created_at,s.rowid"""
    for r in c.execute(query, (trial["version"], hand, source, only, only)):
        data = json.loads(r["summary_json"])
        run = data.get("execution") or {}
        if (r["patient"] in DEMO or not run.get("calibrationAt") or run.get("algorithm") != "twin-v2"
                or run.get("version") != r["version"] or run.get("prescriptionId") != r["plan"]
                or (data.get("dataHonesty") or {}).get("sourcesUsed") != [source]
                or run.get("stop") == "revoked" or not r["target_reps"]):
            continue
        context = ("lost" if run["interruptions"] else "done" if run["stop"] == "target"
                   and r["completed_reps"] == r["target_reps"] else "partial")
        risk = (data.get("userFeedback") or {}).get("fatigue", 0) >= 4 or run["stop"] == "discomfort"
        yield r, run["calibrationAt"], context, risk


def metrics(c, trial, exclude=None):
    """Compare the first following plan per person, without pooling repeated sessions."""
    if not trial:
        return []
    previous, counted = {}, set()
    groups = defaultdict(lambda: [[0, 0], [0, 0]])
    for r, calibration, context, risk in observations(c, trial):
        uid = r["patient"]
        if uid == exclude or uid in counted:
            continue
        prior = previous.get(uid)
        if (prior and prior[0] == calibration and prior[1] != r["plan"]
                and not prior[3] and r["policy"] is None):
            bucket = groups[prior[2]][r["arm"]]
            bucket[0] += int(context == "done" and not risk)
            bucket[1] += 1
            counted.add(uid)
        previous[uid] = calibration, r["plan"], context, risk
    result = []
    for key, counts in groups.items():
        if min(n for _, n in counts) < MIN_ARM:
            continue
        rates = [(ok+1)/(n+2) for ok,n in counts]
        best = int(rates[1] > rates[0])
        result.append(dict(context=key, label=CONTEXTS[key], trial=trial["version"],
                           counts=counts, rates=rates, candidate=best if abs(rates[1]-rates[0]) >= .10 else None))
    return result


def match(c, uid, hand):
    trial = active(c)
    if not trial or not json.loads(trial["evidence"])["group"].startswith(hand+"/"):
        return None
    latest = None
    for result in observations(c, trial, only=uid):
        latest = result
    calibration = c.execute("""SELECT source, created_at FROM baselines WHERE user_id=? AND handedness=?
                           ORDER BY created_at DESC,id DESC LIMIT 1""", (uid,hand)).fetchone()
    if (not latest or latest[3] or not calibration or latest[1] != calibration[1]
            or json.loads(trial["evidence"])["group"] != hand+"/"+calibration[0]):
        return None
    return next((g for g in metrics(c, trial, exclude=uid) if g["context"] == latest[2]), None)


def adapt_cue(c, uid, pid, default):
    row = c.execute("SELECT version FROM training_cues WHERE plan=?", (pid,)).fetchone()
    if not row:
        return default
    trial = active(c)
    hand = json.loads(trial["evidence"])["group"].split("/")[0]
    item = match(c, uid, hand)
    if not item or item["candidate"] is None:
        return default
    policy = c.execute("""SELECT id,arm FROM case_policy WHERE state='live' AND trial=? AND context=?
                          AND arm=?""", (row[0], item["context"], item["candidate"])).fetchone()
    if not policy:
        return default
    c.execute("INSERT INTO case_applied VALUES(?,?)", (pid, policy["id"]))
    c.execute("UPDATE training_cues SET arm=? WHERE plan=?", (policy["arm"], pid))
    return CUES[policy["arm"]]


def report(c):
    trial = active(c)
    data = metrics(c, trial)
    policies = []
    # Report post-rollout performance separately from the arms that informed the decision.
    results = defaultdict(dict)
    if trial:
        for r, _, context, risk in observations(c, trial):
            if r["policy"] is not None:
                results[r["policy"]].setdefault(r["patient"], int(context == "done" and not risk))
    for row in c.execute("SELECT * FROM case_policy ORDER BY id DESC LIMIT 40"):
        current = trial and trial["version"] == row["trial"]
        state = row["state"]
        if state == "live" and not current:
            state = "expired"
        elif state == "live" and not any(g["context"] == row["context"] and g["candidate"] == row["arm"]
                                         for g in data):
            state = "paused"
        observed = results[row["id"]]
        outcomes = [sum(observed.values()), len(observed)] if len(observed) >= MIN_ARM else None
        policies.append(dict(outcomes=outcomes, id=row["id"], trial=row["trial"], arm=row["arm"], context=row["context"],
                             label=CONTEXTS[row["context"]], state=state, at=row["created"]))
    return dict(groups=data, policies=policies, cues=CUES)


def decide(c, actor, trial, context, arm, rollback_id=None):
    if rollback_id is not None:
        changed = c.execute("""UPDATE case_policy SET state='rolled_back' WHERE id=? AND trial=?
                             AND context=? AND arm=? AND state='live'""", (rollback_id, trial, context, arm))
        if not changed.rowcount:
            raise HTTPException(409, "stale_policy")
        audit(c, actor, None, "case_rollback", context, rollback_id)
        return
    evidence = next((g for g in metrics(c, active(c)) if g["trial"] == trial and g["context"] == context
                     and g["candidate"] == arm), None)
    if not evidence or c.execute("SELECT 1 FROM case_policy WHERE trial=? AND context=? AND state='live'",
                                 (trial,context)).fetchone():
        raise HTTPException(409, "stale_policy")
    version = c.execute("""INSERT INTO case_policy(trial,context,arm,evidence,reviewer,created,state)
                           VALUES(?,?,?,?,?,?,'live')""",
                        (trial,context,arm,json.dumps(evidence),actor,now())).lastrowid
    audit(c, actor, None, "case_approve", context, version)
