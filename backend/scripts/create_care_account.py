"""Run from backend with python -m scripts.create_care_account ROLE USERNAME NAME."""
import argparse
import getpass
import re
import secrets

from app.db import db, _hash_password
from app.care import now


def create(role, username, name, password):
    if role not in ("reviewer", "demo_reviewer", "patient") or not re.fullmatch(r"[a-z][a-z0-9_]{3,39}", username):
        raise ValueError("Invalid role or username")
    if len(password) < 12 or len(password) > 128 or not name.strip():
        raise ValueError("Use a nonempty name and password of 12 to 128 characters")
    db.init_db()
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        if c.execute("SELECT 1 FROM users WHERE user_id=? OR username=?", (username, username)).fetchone():
            raise ValueError("Account exists")
        if any(c.execute(f"SELECT 1 FROM {table} WHERE user_id=?", (username,)).fetchone()
               for table in ("sessions", "prescriptions", "baselines", "chat_threads", "coach_preferences")):
            raise ValueError("Identifier has legacy records")
        c.execute("INSERT INTO users VALUES(?,?,?,?,?,?)",
                  (username, username, name, _hash_password(password, secrets.token_hex(16)), role, now()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("role", choices=["reviewer", "demo_reviewer", "patient"])
    parser.add_argument("username")
    parser.add_argument("name")
    args = parser.parse_args()
    create(args.role, args.username, args.name, getpass.getpass("New password: "))
