"""Compare short training cues. No dose, model weights or patient text enter the policy."""
import json

from fastapi import HTTPException

from app.care import DEMO, audit, now

CUES = ("跟着示范慢慢开合。", "先把整只手放进画面，再跟着开合。")
MIN_ARM = 5


def active(c):
    return c.execute("SELECT * FROM training_policy WHERE state='live'").fetchone()


def choose_cue(c, uid, hand, pid):
    consent = c.execute("SELECT epoch FROM training_consent WHERE patient=?", (uid,)).fetchone()
    policy = active(c)
    if not consent or uid in DEMO or not policy:
        return CUES[0]
    group = json.loads(policy["evidence"])["group"]
    if not group.startswith(hand + "/"):
        return CUES[0]
    source = c.execute("""SELECT source FROM baselines WHERE user_id=? AND handedness=?
                        ORDER BY created_at DESC,id DESC LIMIT 1""", (uid, hand)).fetchone()
    if not source or group != hand + "/" + source[0]:
        return CUES[0]
    # Stable within a policy version. After approval keep a 20% comparison arm.
    import random
    bucket = random.Random(consent[0] + str(policy["version"])).randrange(10)
    arm = int(bucket < 5) if policy["arm"] is None else policy["arm"] ^ int(bucket < 2)
    c.execute("INSERT INTO training_cues VALUES(?,?,?,?)", (pid, uid, arm, policy["version"]))
    return CUES[arm]


def report(c):
    row = active(c)
    if not row:
        return dict(cues=CUES, version=0)
    group = json.loads(row["evidence"])["group"]
    result = dict(cues=CUES, version=row["version"], preferred=row["arm"], group=group)
    # One first eligible execution per participant, even if they upload repeatedly.
    seen = set()
    counts = [[0, 0], [0, 0]]
    for entry in c.execute("""SELECT t.patient, t.arm, s.summary_json, s.source, s.completed_reps, s.target_reps
        FROM training_cues t JOIN training_consent USING(patient)
        JOIN users u ON u.user_id=t.patient AND u.role='patient'
        JOIN sessions s ON s.user_id=t.patient AND s.prescription_id=t.plan
        JOIN prescriptions p ON p.prescription_id=t.plan AND p.adopted_at IS NOT NULL
        WHERE t.version=? AND NOT EXISTS(SELECT 1 FROM case_applied x WHERE x.plan=t.plan) AND s.mode='twin_extension' AND s.status='completed'
        AND s.handedness||'/'||s.source=? AND s.summary_json IS NOT NULL
        ORDER BY s.created_at,s.rowid""", (row["version"], group)):
        uid = entry["patient"]
        data = json.loads(entry["summary_json"])
        run = data.get("execution") or {}
        if (uid in DEMO or uid in seen or run.get("algorithm") != "twin-v2"
                or not run.get("calibrationAt") or not run.get("version") or run["stop"] == "revoked"
                or (data.get("dataHonesty") or {}).get("sourcesUsed") != [entry["source"]]):
            continue
        seen.add(uid)
        ok = (entry["completed_reps"] == entry["target_reps"] and run["stop"] == "target"
              and run["interruptions"] == 0 and ((data.get("userFeedback") or {}).get("fatigue") or 0) < 4)
        counts[entry["arm"]][0] += int(ok)
        counts[entry["arm"]][1] += 1
    if min(n for _, n in counts) < MIN_ARM:
        return result
    # Beta(1,1) prior. A candidate, never automatic rollout or a clinical effect estimate.
    rates = [(wins + 1) / (n + 2) for wins, n in counts]
    best = int(rates[1] > rates[0])
    result.update(counts=counts, rates=rates)
    if abs(rates[0] - rates[1]) >= .10 and best != row["arm"]:
        result["candidate"] = best
    return result


def change(c, actor, version, action, group, arm):
    evidence = report(c)
    if version != evidence["version"]:
        raise HTTPException(409, "stale_policy")
    if action == "start":
        if version or group not in (h+"/"+s for h in ("left","right") for s in ("vision_front","vision_rear")):
            raise HTTPException(409, "invalid_group")
        evidence["group"] = group
        arm = None
    elif action == "promote":
        if arm is None or evidence.get("candidate") != arm:
            raise HTTPException(409, "insufficient_evidence")
        c.execute("UPDATE training_policy SET state='replaced' WHERE version=?", (version,))
    elif action == "rollback" and version:
        c.execute("UPDATE training_policy SET state='rolled_back' WHERE version=?", (version,))
        audit(c, actor, None, "cue_rollback", evidence["group"], version)
        return report(c)
    else:
        raise HTTPException(409, "state_conflict")
    new = c.execute("""INSERT INTO training_policy(state,arm,evidence,reviewer,created)
                      VALUES('live',?,?,?,?)""", (arm,json.dumps(evidence),actor,now())).lastrowid
    audit(c, actor, None, "cue_" + action, evidence["group"], new)
    return report(c)
