"""Read models for the independent desktop application."""
import json
import secrets

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from app.agent import experience, learning
from app.agent.evidence import graph
from app.agent.portrait import portrait
from app.api.auth import get_current_user
from app.api.care import patient, reviewer
from app.api.cohort import staff
from app.care import audit, authorize, now
from app.db import db, _hash_password
from app.models.schemas import TrainingHandLiteral


def private(response: Response):
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/api/studio", dependencies=[Depends(private)], tags=["studio"])


@router.get("/me/{hand}")
def own(hand: TrainingHandLiteral, uid=Depends(patient)):
    with db.connect() as c:
        c.execute("BEGIN")
        return portrait(c, uid, hand, now())


def is_admin(c, actor):
    return bool(c.execute("""SELECT 1 FROM studio_admins a JOIN users u ON a.uid=u.user_id
                             WHERE a.uid=? AND u.role='reviewer'""", (actor,)).fetchone())


class CreateAccount(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    review: bool


@router.post("/accounts", status_code=201)
def issue(payload: CreateAccount, actor=Depends(reviewer)):
    """Create a pseudonym. No enrollment of existing users or participation in research."""
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        if not is_admin(c, actor):
            raise HTTPException(403, "admin_required")
        uid = "hrp_" + secrets.token_hex(6)
        password = secrets.token_urlsafe(15)
        display = "训练者 " + uid[-6:].upper()
        c.execute("INSERT INTO users VALUES(?,?,?,?,?,?)", (
            uid, uid, display, _hash_password(password, secrets.token_hex(16)), "patient", now()
        ))
        audit(c, actor, uid, "issue")
        if payload.review:
            c.execute("INSERT INTO care_grants VALUES(?,?)", (uid, actor))
            audit(c, actor, uid, "assign", actor)
    return dict(username=uid, password=password, review=payload.review)


@router.get("/overview")
def overview(actor=Depends(reviewer)):
    with db.connect() as c:
        c.execute("BEGIN")
        patients = [dict(r) for r in c.execute("""
            SELECT g.patient AS id, u.display_name AS name, count(s.session_id) AS sessions,
                   MAX(s.created_at) AS last,
                   (SELECT count(*) FROM care_reviews r WHERE r.patient=g.patient
                    AND r.reviewer=g.reviewer AND r.state='draft') AS drafts,
                   (SELECT hand FROM care_reviews r WHERE r.patient=g.patient AND r.reviewer=g.reviewer
                    AND r.state='draft' ORDER BY r.created DESC LIMIT 1) AS pendingHand
            FROM care_grants g JOIN users u ON u.user_id=g.patient AND u.role='patient'
            LEFT JOIN sessions s ON s.user_id=g.patient AND s.status='completed'
              AND s.mode IN ('twin_extension','twin_pinch','twin_single_finger')
              AND s.source IN ('vision_rear','vision_front') AND s.summary_json IS NOT NULL
            WHERE g.reviewer=? GROUP BY g.patient ORDER BY drafts DESC,last DESC,u.display_name""", (actor,))]
        events = [dict(r) for r in c.execute("""SELECT l.patient,l.hand,l.created,l.kind,l.engine,l.outcome
                    FROM agent_log l JOIN care_grants g ON g.patient=l.patient
                    WHERE g.reviewer=? ORDER BY l.id DESC LIMIT 16""", (actor,))]
        analyses = c.execute("""SELECT COUNT(*) FROM agent_log l JOIN care_grants g ON g.patient=l.patient
                              WHERE g.reviewer=?""", (actor,)).fetchone()[0]
        counts = dict(c.execute("""SELECT r.state,COUNT(*) FROM care_reviews r JOIN care_grants g
                ON g.patient=r.patient AND g.reviewer=r.reviewer WHERE g.reviewer=? GROUP BY r.state""", (actor,)))
        adopted = c.execute("""SELECT COUNT(*) FROM care_reviews r JOIN care_grants g ON g.patient=r.patient
                          AND g.reviewer=r.reviewer JOIN prescriptions p ON r.id=p.prescription_id
                          WHERE g.reviewer=? AND p.adopted_at IS NOT NULL""", (actor,)).fetchone()[0]
        return dict(isAdmin=is_admin(c, actor), patients=patients, analyses=analyses, recent=events, counts=counts, adopted=adopted,
                    decisions=adopted+counts.get("rejected",0), at=now())


@router.get("/profile/{uid}/{hand}")
def profile(uid: str, hand: TrainingHandLiteral, user=Depends(get_current_user)):
    if user.role not in ("reviewer","demo_reviewer"):
        raise HTTPException(403, "reviewer_required")
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        authorize(c, uid, user.userId)
        result = portrait(c, uid, hand, now())
        neighbors = experience.match(c, uid, hand) if user.role == "reviewer" else None
        audit(c, user.userId, uid, "portrait", hand)
        return dict(**result, similar=neighbors)


@router.get("/knowledge")
def knowledge(actor=Depends(reviewer)):
    return graph()


@router.get("/experience")
def study(actor=Depends(staff)):
    with db.connect() as c:
        c.execute("BEGIN")
        return dict(**experience.report(c), trial=learning.report(c),
                    history=[dict(r) for r in c.execute("""SELECT version,state,arm,created,
                        json_extract(evidence,'$.group') AS groupName FROM training_policy
                        ORDER BY version DESC LIMIT 20""")])


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    trial: int = Field(gt=0)
    context: str = Field(max_length=20)
    arm: int = Field(ge=0, le=1)
    rollbackId: int | None = Field(None, gt=0)


@router.post("/experience")
def apply(payload: Decision, actor=Depends(staff)):
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        experience.decide(c, actor, payload.trial, payload.context, payload.arm, payload.rollbackId)
    return {"ok": True}
