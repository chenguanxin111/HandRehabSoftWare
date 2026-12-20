"""Operator-only patient assignment. Requires direct access to the backend database."""
import argparse

from app.care import AGENT, DEMO, audit, withdraw
from app.db import db


def assign(uid, staff, enabled=True):
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        role = "demo_reviewer" if uid in DEMO else "reviewer"
        if not c.execute("""SELECT 1 FROM users p, users r WHERE p.user_id=? AND p.role='patient'
                        AND r.user_id=? AND r.role=?""", (uid, staff, role)).fetchone():
            raise ValueError("Invalid patient or reviewer")
        if enabled:
            if not c.execute("INSERT OR IGNORE INTO care_grants VALUES(?,?)", (uid, staff)).rowcount:
                return
            # Pending autonomous suggestions now need review.
            for row in c.execute("""SELECT * FROM care_reviews WHERE patient=? AND reviewer=?
                                 AND state='sent'""", (uid, AGENT)).fetchall():
                withdraw(c, row, ":operator:")
            c.execute("UPDATE agent_jobs SET due=0, generation=generation+1 WHERE patient=?", (uid,))
        else:
            c.execute("DELETE FROM care_grants WHERE patient=? AND reviewer=?", (uid, staff))
            for row in c.execute("""SELECT * FROM care_reviews WHERE patient=? AND reviewer=?
                                 AND state IN ('sent','draft','adopted')""", (uid, staff)).fetchall():
                withdraw(c, row, ":operator:")
        audit(c, ":operator:", uid, "assign" if enabled else "unassign", staff)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("patient")
    parser.add_argument("reviewer")
    parser.add_argument("--remove", action="store_true")
    args = parser.parse_args()
    db.init_db()
    assign(args.patient, args.reviewer, not args.remove)
