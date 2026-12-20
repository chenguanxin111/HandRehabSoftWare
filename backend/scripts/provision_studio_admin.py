"""Provision a new studio administrator from a local terminal, never over the web."""
import argparse
import getpass
import sys

from app.db import db
from app.care import audit
from scripts.create_care_account import create


def provision(username, password):
    create("reviewer", username, "平台管理员", password)
    with db.connect() as c:
        c.execute("BEGIN IMMEDIATE")
        c.execute("INSERT INTO studio_admins (uid) VALUES (?)", (username,))
        audit(c, ":operator:", None, "create_admin", username)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("username")
    args = parser.parse_args()
    password = getpass.getpass("Password: ") if sys.stdin.isatty() else sys.stdin.readline().strip()
    provision(args.username, password)
