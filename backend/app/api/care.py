"""Authenticated review workspace. Assignments are managed by server operators."""
import json
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.agent.review import analyze
from app.api.auth import get_current_user
from app.care import AGENT, audit, authorize, check_snapshot, history, now, withdraw
from app.db import db
from app.models.schemas import AuthUser, RehabPrescription, TrainingHandLiteral

router = APIRouter(prefix="/api/care", tags=["care"])


def patient(user: AuthUser = Depends(get_current_user)):
    if user.role != "patient":
        raise HTTPException(403, "patient_required")
    return user.userId


def reviewer(user: AuthUser = Depends(get_current_user)):
    if user.role not in ("reviewer", "demo_reviewer"):
        raise HTTPException(403, "reviewer_required")
    return user.userId


def reviews(c, uid, staff=None, hand=None):
    rows = c.execute("""SELECT * FROM care_reviews WHERE patient=?
        AND (? IS NULL OR reviewer=?) AND (? IS NULL OR hand=?)
        ORDER BY created DESC, rowid DESC""", (uid, staff, staff, hand, hand))
    return [dict(id=r["id"], hand=r["hand"], reviewer=r["reviewer"], state=r["state"],
                 proposal=json.loads(r["proposal"]), at=r["created"], note=r["note"],
                 plan=json.loads(r["sent"]) if r["sent"] else None,
                 **({"basis": json.loads(r["evidence"])} if staff else {}))
            for r in rows if staff or r["sent"]]


@router.get("/inbox")
def inbox(uid=Depends(patient)):
    with db.connect() as c:
        c.execute("BEGIN")
        items = []
        for row in c.execute("""SELECT * FROM care_reviews WHERE patient=?
                  AND state IN ('sent','revoked','superseded') ORDER BY created DESC""", (uid,)):
            item = dict(id=row["id"], hand=row["hand"], state=row["state"])
            if row["state"] == "sent":
                if now() - row["created"] > 7 * 86400000:
                    continue
                try:
                    check_snapshot(c, row)
                except HTTPException:
                    continue
                item.update(plan=json.loads(row["sent"]), note=row["note"],
                            proposal={"reason": json.loads(row["proposal"])["reason"]})
            items.append(item)
        # Previous installed clients iterate grants unconditionally. Never disclose staff identifiers.
        return dict(reviews=items, grants=[])


@router.get("/patients")
def patients(staff=Depends(reviewer)):
    with db.connect() as c:
        return [dict(r) for r in c.execute("""SELECT patient AS id, display_name AS name,
            (SELECT state FROM care_reviews r WHERE r.patient=g.patient AND r.reviewer=g.reviewer
             ORDER BY created DESC,rowid DESC LIMIT 1) AS state
            FROM care_grants g JOIN users ON patient=user_id WHERE reviewer=? ORDER BY name""", (staff,))]


@router.get("/patients/{uid}/{hand}")
def detail(uid: str, hand: TrainingHandLiteral, staff=Depends(reviewer)):
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        authorize(c, uid, staff)
        audit(c, staff, uid, "read", hand)
        return dict(**history(c, uid, hand), reviews=reviews(c, uid, staff, hand),
                    audit=[dict(r) for r in c.execute("""SELECT action, ref, version, at FROM care_audit
                      WHERE patient=? AND (actor=? OR ref IN
                      (SELECT id FROM care_reviews WHERE patient=? AND reviewer=?))
                      ORDER BY id DESC LIMIT 40""", (uid, staff, uid, staff))])


@router.post("/patients/{uid}/{hand}/analyze")
async def draft(uid: str, hand: TrainingHandLiteral, staff=Depends(reviewer)):
    with db.connect() as c:
        c.execute("BEGIN")
        authorize(c, uid, staff)
        h = history(c, uid, hand)
    proposal = await analyze(h)
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        authorize(c, uid, staff)
        if h != history(c, uid, hand):
            raise HTTPException(409, "history_changed")
        return save_draft(c, uid, hand, staff, h, proposal, staff)


def save_draft(c, uid, hand, staff, h, proposal, actor):
    pid = "care_" + uuid4().hex
    c.execute("""UPDATE care_reviews SET state='obsolete' WHERE patient=? AND hand=?
                 AND reviewer=? AND state='draft'""", (uid, hand, staff))
    c.execute("INSERT INTO care_reviews VALUES(?,?,?,?,?,?,?,?,NULL,NULL)",
              (pid, uid, staff, hand, "draft", now(), json.dumps(h), json.dumps(proposal)))
    audit(c, actor, uid, "analyze", pid)
    return dict(id=pid, **proposal)


class Revision(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    targetFlexionDeg: float = Field(ge=20, le=90)
    holdMs: int = Field(ge=200, le=3000)
    repsPerSet: int = Field(ge=1, le=12)
    restSec: int = Field(ge=0, le=120)
    cycles: int = Field(ge=1, le=5)
    durationSec: int = Field(ge=180, le=1200)
    note: str = Field(min_length=1, max_length=180)


def owned(c, pid, staff):
    row = c.execute("SELECT * FROM care_reviews WHERE id=? AND reviewer=?", (pid, staff)).fetchone()
    if not row:
        raise HTTPException(404, "review_not_found")
    authorize(c, row["patient"], staff)
    return row


@router.post("/reviews/{pid}/send")
def send(pid: str, payload: Revision, staff=Depends(reviewer)):
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        row = owned(c, pid, staff)
        return publish(c, row, payload)


def publish(c, row, payload):
    pid, staff = row["id"], row["reviewer"]
    automatic = staff == AGENT
    if row["state"] != "draft" or not payload.note.strip():
        raise HTTPException(409, "state_conflict")
    check_snapshot(c, row)
    uid, hand = row["patient"], row["hand"]
    for waiting in c.execute("SELECT * FROM care_reviews WHERE patient=? AND hand=? AND state='sent'",
                             (uid, hand)).fetchall():
        if waiting["evidence"] == row["evidence"] and now() - waiting["created"] <= 7 * 86400000:
            raise HTTPException(409, "pending_delivery")
        withdraw(c, waiting, staff, "obsolete")
    version = c.execute("""SELECT COALESCE(MAX(version),0)+1 FROM prescriptions
        WHERE user_id=? AND handedness=? AND status!='candidate'""", (uid, hand)).fetchone()[0]
    if (2 * payload.cycles * payload.repsPerSet + 1) * payload.holdMs >= payload.durationSec * 1000:
        raise HTTPException(422, "insufficient_time")
    from app.agent.learning import choose_cue
    from app.agent.evidence import enrich
    from app.agent.experience import adapt_cue
    proposal = enrich(json.loads(row["proposal"]))
    if not proposal["citations"]:
        raise HTTPException(409, "missing_evidence")
    cue = adapt_cue(c, uid, pid, choose_cue(c, uid, hand, pid))
    previous = json.loads(row["evidence"])["active"] if automatic else None
    mixed = bool(previous and not previous.get("extensionOnly") and payload.durationSec >= 300)
    plan = RehabPrescription(
        prescriptionId=pid, handedness=hand, version=version, status="candidate",
        targetMode=previous["targetMode"] if mixed else "twin_extension",
        focusFingers=previous["focusFingers"] if previous else [1, 2, 3, 4], extensionOnly=not mixed,
        difficulty=previous["difficulty"] if previous else 1, **payload.model_dump(exclude={"cycles", "note"}),
        planSummary=dict(title="组合跟练" if mixed else "整手开合", cycles=payload.cycles,
                         durationMin=round(payload.durationSec / 60), intensityLabel="个性化",
                         gamesIncluded=previous["planSummary"].get("gamesIncluded", []) if mixed else []),
        rationale=proposal["reason"], knowledgeCitations=proposal["citations"],
        encouragement=cue, safetyNotice="如有不适请停止练习并寻求专业帮助。",
        generatedBy="cloud_agent" if automatic else "reviewed")
    data = plan.model_dump_json()
    c.execute("""INSERT INTO prescriptions(prescription_id,user_id,handedness,version,created_at,prescription_json)
                 VALUES(?,?,?,?,?,?)""", (pid, uid, hand, version, now(), data))
    c.execute("UPDATE care_reviews SET sent=?, state='sent', note=?, created=? WHERE id=?",
              (data, None if automatic else payload.note, now(), pid))
    audit(c, staff, uid, "sent", pid, version)
    return plan


@router.post("/reviews/{pid}/revoke")
def revoke(pid: str, staff=Depends(reviewer)):
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        withdraw(c, owned(c, pid, staff), staff)
    return {"revoked": True}


@router.post("/reviews/{pid}/reject")
def reject(pid: str, uid=Depends(patient)):
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute("SELECT * FROM care_reviews WHERE id=? AND patient=? AND state='sent'",
                        (pid, uid)).fetchone()
        if not row:
            raise HTTPException(409, "state_conflict")
        withdraw(c, row, uid, "rejected")
    return {"rejected": True}
