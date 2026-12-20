"""Opt-in tennis teaching experiment. No frames, device identifiers, text or exercise parameters."""
import json
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.agent import learning
from app.api.auth import get_current_user
from app.api.care import patient
from app.care import DEMO, audit, now
from app.db import db

router = APIRouter(prefix="/api/cohort", tags=["cohort"])
MIN_USERS = 5
PROMPT = "先轻握，移到落点，等球落台后再张开。漏接也可以重新试。"


def staff(user=Depends(get_current_user)):
    if user.role != "reviewer":
        raise HTTPException(403, "reviewer_required")
    return user.userId


def policy(c, uid):
    row = c.execute("SELECT epoch FROM cohort_consent WHERE patient=?", (uid,)).fetchone()
    if not row or uid in DEMO:
        return {"epoch": None, "version": 0}
    pilot = c.execute("SELECT * FROM cohort_pilot WHERE state='live'").fetchone()
    # Stable 10% bucket while consent remains valid.
    if pilot and int(row[0][:8], 16) % 10 == 0:
        return dict(epoch=row[0], version=pilot["version"], prompt=PROMPT,
                    group=pilot["group_key"])
    return dict(epoch=row[0], version=0)


@router.get("/consent")
def get_consent(uid=Depends(patient)):
    with db.connect() as c:
        opted = c.execute("SELECT 1 FROM training_consent WHERE patient=?", (uid,)).fetchone()
        return dict(**policy(c, uid), excluded=uid in DEMO, training=bool(opted))


@router.put("/training")
def training(enabled: bool, uid=Depends(patient)):
    if uid in DEMO:
        raise HTTPException(403, "demo_excluded")
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        if enabled:
            c.execute("INSERT OR IGNORE INTO training_consent VALUES(?,?)", (uid, uuid4().hex))
        else:
            c.execute("DELETE FROM training_consent WHERE patient=?", (uid,))
            c.execute("DELETE FROM training_cues WHERE patient=?", (uid,))
        audit(c, uid, uid, "training_opt_in" if enabled else "training_erase")
    return dict(training=enabled)


@router.post("/training/{version}/{action}")
def update_training(version: int, action: Literal["start","promote","rollback"],
                    group: str = "", arm: int | None = None, actor=Depends(staff)):
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        return learning.change(c, actor, version, action, group, arm)


@router.put("/consent")
def consent(enabled: bool, uid=Depends(patient)):
    if uid in DEMO:
        raise HTTPException(403, "demo_excluded")
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        if enabled:
            c.execute("INSERT OR IGNORE INTO cohort_consent VALUES(?,?)", (uid, uuid4().hex))
        else:
            c.execute("DELETE FROM cohort_consent WHERE patient=?", (uid,))
            c.execute("DELETE FROM cohort_events WHERE patient=?", (uid,))
        audit(c, uid, uid, "consent" if enabled else "erase_events")
        return policy(c, uid)


class Event(BaseModel):
    model_config = ConfigDict(extra="forbid")
    epoch: str
    session: str = Field(pattern=r"^[a-f0-9-]{16,48}$")
    task: str = Field(pattern=r"^tennis-(left|right)-(easy|normal|hard)-(fixed|random)$")
    source: Literal["vision_front", "vision_rear"]
    device: Literal["android"]
    algorithm: Literal["palm-v1", "palm-v2"]
    calibration: Literal["fixed-v1", "fixed-v2"]
    outcome: Literal["started", "exit_before_hit", "exit_after_hit", "complete_hit", "complete_miss"]
    strategy: int = Field(ge=0)


@router.post("/events")
def record(event: Event, uid=Depends(patient)):
    key = (event.task, event.source, event.device, event.algorithm, event.calibration)
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        config = policy(c, uid)
        if event.epoch != config["epoch"]:
            raise HTTPException(403, "consent_required")
        row = c.execute("SELECT * FROM cohort_events WHERE patient=? AND session=?", (uid, event.session)).fetchone()
        if row:
            if (tuple(row)[2:7] != key or row["strategy"] != event.strategy or
                    row["outcome"] not in ("started", event.outcome)):
                raise HTTPException(409, "event_conflict")
            c.execute("UPDATE cohort_events SET outcome=? WHERE patient=? AND session=?",
                      (event.outcome, uid, event.session))
        else:
            if event.strategy and (event.strategy != config["version"] or config["group"] != "/".join(key)):
                raise HTTPException(409, "strategy_conflict")
            c.execute("INSERT INTO cohort_events VALUES(?,?,?,?,?,?,?,?,?,?)",
                      (uid, event.session, *key, event.outcome, event.strategy, now()))
        return {"ok": True}


def summary(c):
    groups = {}
    for row in c.execute("""SELECT e.* FROM cohort_events e JOIN cohort_consent USING(patient)
            JOIN users ON user_id=patient WHERE role='patient' AND patient NOT IN (?,?,?)
            ORDER BY e.created,e.rowid""", DEMO):
        key = ("/".join(tuple(row)[2:7]), row["strategy"])
        groups.setdefault(key, {}).setdefault(row["patient"], []).append(row["outcome"])
    result = []
    for (key, strategy), users in groups.items():
        if len(users) < MIN_USERS:
            continue
        attempts = [v for seq in users.values() for v in seq]
        known = len(attempts) - attempts.count("started")
        early = attempts.count("exit_before_hit")
        result.append(dict(group=key, version=strategy, users=len(users), attempts=len(attempts),
            missing=len(attempts)-known, known=known, early=early, late=attempts.count("exit_after_hit"),
            firstHit=sum(v in ("complete_hit", "exit_after_hit") for v in attempts),
            completed=sum(v.startswith("complete") for v in attempts),
            repeats=sum(len(seq)>1 for seq in users.values()),
            retries=sum("exit_before_hit" in seq[:-1] for seq in users.values()),
            hypothesis=PROMPT if known >= MIN_USERS and early / known >= .25 else None))
    return result


@router.get("")
def dashboard(actor=Depends(staff)):
    with db.connect() as c:
        c.execute("BEGIN")
        return dict(training=learning.report(c), groups=summary(c), minUsers=MIN_USERS,
            pilots=[dict(version=r["version"], state=r["state"], group=r["group_key"],
                         validation=json.loads(r["validation"]), at=r["created"])
                    for r in c.execute("SELECT * FROM cohort_pilot ORDER BY version DESC LIMIT 20")])


@router.post("/validate")
def validate(group: str, actor=Depends(staff)):
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        item = next((g for g in summary(c) if g["group"] == group and not g["version"] and g["hypothesis"]), None)
        if not item:
            raise HTTPException(409, "insufficient_evidence")
        # Offline replay: count how many pre-hit exits could see this introduction.
        # This is eligibility and content validation, never an estimate of improvement.
        replay = dict(eligible=item["early"], denominator=item["known"], prompt=PROMPT,
                      passed=0 < len(PROMPT) <= 48 and all(x in PROMPT for x in ("轻握", "移", "落台", "张开")))
        version = c.execute("INSERT INTO cohort_pilot(group_key,state,validation,reviewer,created) VALUES(?,'tested',?,?,?)",
                            (group, json.dumps(replay), actor, now())).lastrowid
        audit(c, actor, None, "validate", group, version)
        return dict(version=version, **replay)


@router.post("/{version}/{action}")
def change(version: int, action: Literal["approve", "rollback"], actor=Depends(staff)):
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute("SELECT * FROM cohort_pilot WHERE version=?", (version,)).fetchone()
        if not row or row["state"] != ("tested" if action == "approve" else "live"):
            raise HTTPException(409, "state_conflict")
        if action == "approve":
            check = json.loads(row["validation"])
            if not check["passed"] or check["prompt"] != PROMPT or not any(
                g["group"] == row["group_key"] and not g["version"] and g["hypothesis"] for g in summary(c)
            ) or c.execute("SELECT 1 FROM cohort_pilot WHERE state='live'").fetchone():
                raise HTTPException(409, "pilot_blocked")
        state = "live" if action == "approve" else "rolled_back"
        c.execute("UPDATE cohort_pilot SET state=? WHERE version=?", (state, version))
        audit(c, actor, None, action, row["group_key"], version)
        return {"state": state}
