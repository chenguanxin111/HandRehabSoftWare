"""Durable per-hand analysis. Never hold a database transaction across model I/O."""
import asyncio
import logging
import time

from pydantic import ValidationError

from app.agent.review import analyze
from app.api.care import Revision, publish, save_draft
from app.care import AGENT, history, now, unchanged, withdraw
from app.db import db

log = logging.getLogger(__name__)


def revision(h, proposal):
    if proposal["kind"] in ("review", "quality") or not proposal.get("parameters") or not proposal.get("citations"):
        return None
    try:
        params = Revision(**proposal["parameters"], note="auto")
    except ValidationError:
        return None
    if (2 * params.cycles * params.repsPerSet + 1) * params.holdMs >= params.durationSec * 1000:
        return None
    previous = h["active"]
    if previous:
        if not previous.get("planSummary"):
            return None
        if (previous.get("restSec", 15), previous.get("repsPerSet", 3), previous["durationSec"]) == (
                params.restSec, params.repsPerSet, params.durationSec):
            return None
        if params.cycles == 1 and proposal["kind"] in ("tracking", "pace"):
            return None
    return params


async def process(job):
    uid, hand, generation = job["patient"], job["hand"], job["generation"]
    with db.connect() as c:
        c.execute("BEGIN")
        h = history(c, uid, hand)
    proposal = await analyze(h)
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        if h != history(c, uid, hand):
            return
        if not c.execute("""UPDATE agent_jobs SET due=NULL, last_kind=? WHERE patient=? AND hand=?
                          AND generation=? AND due IS NOT NULL""",
                         (proposal["kind"], uid, hand, generation)).rowcount:
            return
        staff = [r[0] for r in c.execute("SELECT reviewer FROM care_grants WHERE patient=?", (uid,))]
        same = False
        for row in c.execute("""SELECT * FROM care_reviews WHERE patient=? AND hand=?
                               AND state IN ('sent','draft','rejected','revoked')""", (uid, hand)).fetchall():
            if unchanged(h, row["evidence"]) and now() - row["created"] <= 7 * 86400000:
                if not (staff and row["reviewer"] == AGENT and row["state"] == "revoked"):
                    same = True
            elif row["state"] in ("sent", "draft"):
                withdraw(c, row, AGENT, "obsolete")
        outcome = "duplicate" if same else "observe"
        actionable = proposal["kind"] not in ("review","missing","calibrate")
        if not same and h["records"] and actionable:
            outcome = "draft" if staff else "candidate" if revision(h, proposal) else "observe"
        c.execute("INSERT INTO agent_log(patient,hand,created,kind,engine,outcome) VALUES(?,?,?,?,?,?)",
                  (uid, hand, now(), proposal["kind"], proposal["engine"], outcome))
        if same or not h["records"] or not actionable:
            return
        if staff:
            for reviewer in staff:
                save_draft(c, uid, hand, reviewer, h, proposal, AGENT)
            return
        params = revision(h, proposal)
        if params is None:
            return
        draft = save_draft(c, uid, hand, AGENT, h, proposal, AGENT)
        row = c.execute("SELECT * FROM care_reviews WHERE id=?", (draft["id"],)).fetchone()
        publish(c, row, params)


async def drain(until=None):
    with db.connect() as c:
        jobs = c.execute("SELECT * FROM agent_jobs WHERE due<=? ORDER BY due LIMIT 12",
                         (int(time.time()) if until is None else until,)).fetchall()

    async def handle(job):
        try:
            await process(job)
        except Exception as exc:
            log.warning("Analysis deferred (%s)", type(exc).__name__)
            with db.connect() as c:
                c.execute("""UPDATE agent_jobs SET due=? WHERE patient=? AND hand=?
                             AND generation=? AND due IS NOT NULL""",
                          (int(time.time()) + 60, job["patient"], job["hand"], job["generation"]))

    await asyncio.gather(*(handle(job) for job in jobs))


async def worker():
    while True:
        await asyncio.sleep(1)
        try:
            await drain()
        except Exception as exc:
            log.warning("Analysis queue unavailable (%s)", type(exc).__name__)
