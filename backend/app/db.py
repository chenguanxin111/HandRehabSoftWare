"""SQLite persistence layer for sessions, frames, per-hand baselines, and prescriptions.

Uses Python's built-in sqlite3 in WAL mode with explicit connection cleanup and
idempotent schema migrations so upgrades from M1 databases never lose data.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from app.config import settings
from app import care

# 预设演示账号（严格匿名，密码统一通过 PBKDF2-HMAC-SHA256 加盐哈希落库）
PRESET_USERS: tuple[tuple[str, str, str], ...] = (
    ("patient01", "康复用户 01", "123456"),
    ("patient02", "康复用户 02", "123456"),
    ("patient03", "康复用户 03", "123456"),
)


def _hash_password(password: str, salt: str) -> str:
    dk = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), 60_000
    )
    return f"{salt}${dk.hex()}"


def _verify_password(password: str, stored_hash: str) -> bool:
    if "$" not in stored_hash:
        return False
    salt, expected_hex = stored_hash.split("$", 1)
    candidate = _hash_password(password, salt).split("$", 1)[1]
    return hmac.compare_digest(candidate, expected_hex)


class DatabaseManager:
    """Encapsulates SQLite schema initialization and CRUD for HandRehab2027."""

    def __init__(self, db_path: Path | str | None = None) -> None:
        self._db_path = (
            Path(db_path) if db_path is not None else settings.resolved_sqlite_path
        )

    @property
    def db_path(self) -> Path:
        return self._db_path

    def set_db_path(self, db_path: Path | str) -> None:
        """Re-point database path (primarily for isolated unit/integration tests)."""
        self._db_path = Path(db_path)

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        """Yield a configured SQLite connection and guarantee proper close."""
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self._db_path), timeout=15.0)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA foreign_keys=ON;")
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def init_db(self) -> None:
        """Create required tables and apply idempotent column migrations."""
        with self.connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS coach_preferences (
                    user_id TEXT NOT NULL,
                    handedness TEXT NOT NULL,
                    revision INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    payload TEXT NOT NULL,
                    PRIMARY KEY(user_id, handedness)
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    session_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    mode TEXT NOT NULL,
                    handedness TEXT NOT NULL DEFAULT 'right',
                    prescription_id TEXT,
                    source TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'active',
                    created_at INTEGER NOT NULL,
                    completed_at INTEGER,
                    frame_count INTEGER NOT NULL DEFAULT 0,
                    completed_reps INTEGER NOT NULL DEFAULT 0,
                    target_reps INTEGER NOT NULL DEFAULT 0,
                    overall_score REAL,
                    summary_json TEXT
                );

                CREATE TABLE IF NOT EXISTS deleted_games (
                    user_id TEXT NOT NULL,
                    session_id TEXT NOT NULL,
                    PRIMARY KEY(user_id, session_id)
                );
                CREATE INDEX IF NOT EXISTS idx_games_user_session ON sessions(user_id, session_id)
                    WHERE mode IN ('game_orchard', 'game_table_tennis');

                CREATE TABLE IF NOT EXISTS session_frames (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id TEXT NOT NULL,
                    seq INTEGER NOT NULL,
                    ts INTEGER NOT NULL,
                    frame_json TEXT NOT NULL,
                    FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_session_frames_sid_seq
                    ON session_frames(session_id, seq);

                CREATE TABLE IF NOT EXISTS baselines (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id TEXT NOT NULL,
                    handedness TEXT NOT NULL,
                    finger_max_flexion_json TEXT NOT NULL,
                    finger_min_extension_json TEXT NOT NULL,
                    source TEXT NOT NULL,
                    created_at INTEGER NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_baselines_user_hand
                    ON baselines(user_id, handedness, created_at DESC);

                CREATE TABLE IF NOT EXISTS prescriptions (
                    prescription_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    handedness TEXT NOT NULL DEFAULT 'right',
                    confirmed INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL,
                    adopted_at INTEGER,
                    prescription_json TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_prescriptions_user_hand
                    ON prescriptions(user_id, handedness, created_at DESC);

                CREATE TABLE IF NOT EXISTS chat_threads (
                    thread_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    handedness TEXT NOT NULL DEFAULT 'right',
                    title TEXT NOT NULL,
                    summary TEXT NOT NULL DEFAULT '',
                    message_count INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_chat_threads_user_updated
                    ON chat_threads(user_id, updated_at DESC);

                CREATE TABLE IF NOT EXISTS chat_messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    thread_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    meta_json TEXT,
                    created_at INTEGER NOT NULL,
                    FOREIGN KEY (thread_id) REFERENCES chat_threads(thread_id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_chat_messages_thread
                    ON chat_messages(thread_id, id ASC);

                CREATE TABLE IF NOT EXISTS users (
                    user_id TEXT PRIMARY KEY,
                    username TEXT NOT NULL UNIQUE,
                    display_name TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'patient',
                    created_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS user_sessions (
                    token TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
                );
                """
            )
            conn.executescript(care.SCHEMA)
            self._ensure_session_columns(conn)
            self._ensure_prescription_columns(conn)
            self._seed_preset_users(conn)
            care.install_jobs(conn)

    def _seed_preset_users(self, conn: sqlite3.Connection) -> None:
        """Idempotently ensure patient01 / patient02 / patient03 exist."""
        now_ms = int(time.time() * 1000)
        for username, display_name, raw_password in PRESET_USERS:
            exists = conn.execute(
                "SELECT 1 FROM users WHERE username = ?", (username,)
            ).fetchone()
            if exists is not None:
                continue
            salt = f"hr_{username}_salt"
            conn.execute(
                """
                INSERT INTO users (user_id, username, display_name, password_hash, role, created_at)
                VALUES (?, ?, ?, ?, 'patient', ?)
                """,
                (
                    username,
                    username,
                    display_name,
                    _hash_password(raw_password, salt),
                    now_ms,
                ),
            )

    def _ensure_session_columns(self, conn: sqlite3.Connection) -> None:
        """Upgrade legacy M1 `sessions` tables in place without dropping data."""
        existing = {
            row["name"] for row in conn.execute("PRAGMA table_info(sessions)").fetchall()
        }
        additions = [
            ("handedness", "TEXT NOT NULL DEFAULT 'right'"),
            ("completed_reps", "INTEGER NOT NULL DEFAULT 0"),
            ("target_reps", "INTEGER NOT NULL DEFAULT 0"),
            ("overall_score", "REAL"),
        ]
        for col, ddl in additions:
            if col not in existing:
                conn.execute(f"ALTER TABLE sessions ADD COLUMN {col} {ddl}")

    def _ensure_prescription_columns(self, conn: sqlite3.Connection) -> None:
        """Upgrade legacy `prescriptions` tables in place for C74 versioning & idempotency."""
        existing = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(prescriptions)").fetchall()
        }
        additions = [
            ("version", "INTEGER NOT NULL DEFAULT 1"),
            ("status", "TEXT NOT NULL DEFAULT 'candidate'"),
            ("client_event_id", "TEXT"),
        ]
        for col, ddl in additions:
            if col not in existing:
                conn.execute(f"ALTER TABLE prescriptions ADD COLUMN {col} {ddl}")

        # Pre-versioning rows have confirmed=1 and the migration default 'candidate'.
        conn.execute("""
            UPDATE prescriptions AS p SET status = CASE WHEN prescription_id = (
                SELECT prescription_id FROM prescriptions
                WHERE user_id=p.user_id AND handedness=p.handedness
                  AND (confirmed=1 OR status='revoked')
                ORDER BY version DESC, COALESCE(adopted_at,created_at) DESC, rowid DESC LIMIT 1
            ) THEN 'adopted' ELSE 'superseded' END
            WHERE confirmed=1 AND status='candidate'
        """)

    # ---------- Sessions ----------

    def create_session(
        self,
        user_id: str,
        mode: str,
        source: str,
        prescription_id: str | None = None,
        session_id: str | None = None,
        handedness: str = "right",
    ) -> str:
        """Insert a new training session and return its unique sessionId."""
        now_ms = int(time.time() * 1000)
        sid = (
            session_id
            or f"sess_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
        )
        safe_hand = "left" if handedness == "left" else "right"
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO sessions (
                    session_id, user_id, mode, handedness, prescription_id,
                    source, status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
                """,
                (sid, user_id, mode, safe_hand, prescription_id, source, now_ms),
            )
        return sid

    def upsert_synced_session(
        self,
        *,
        session_id: str,
        user_id: str,
        mode: str,
        handedness: str,
        source: str,
        created_at: int,
        completed_reps: int,
        target_reps: int,
        assessment_dict: dict[str, Any] | None,
        frames: list[dict[str, Any]],
        game: dict[str, Any] | None = None,
    ) -> tuple[str, int]:
        """Idempotently persist an offline session and its replay frames.

        Returns `(status, stored_frame_count)` where status is
        `'created' | 'updated' | 'already_synced'`.
        """
        safe_hand = "left" if handedness == "left" else "right"
        overall = (
            float(assessment_dict["overall"])
            if assessment_dict and assessment_dict.get("mode") != "twin_single_finger" and "overall" in assessment_dict
            else None
        )
        summary_json = (
            json.dumps(assessment_dict, ensure_ascii=False, separators=(",", ":"))
            if assessment_dict is not None
            else None
        )
        if game is not None:
            summary_json = json.dumps({"game": game}, separators=(",", ":"))
        now_ms = int(time.time() * 1000)

        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            if conn.execute("SELECT 1 FROM deleted_games WHERE user_id=? AND session_id=?",
                            (user_id, session_id)).fetchone():
                return ("deleted", 0)
            existing = conn.execute(
                "SELECT user_id, mode, handedness, created_at, frame_count, summary_json, completed_reps, target_reps, prescription_id FROM sessions WHERE session_id = ?",
                (session_id,),
            ).fetchone()

            run = (assessment_dict or {}).get("execution")
            if run and run["version"] is None and run["prescriptionId"].startswith("care_"):
                raise ValueError("missing_review_version")
            if run and run["version"] is not None:
                plan = conn.execute("SELECT * FROM prescriptions WHERE prescription_id=? AND user_id=? AND handedness=? AND version=? AND adopted_at IS NOT NULL",
                                    (run["prescriptionId"], user_id, safe_hand, run["version"])).fetchone()
                if not plan:
                    raise PermissionError("unowned_plan")
                care.validate_result(plan, run, mode, completed_reps, target_reps)
            if existing is not None and existing["user_id"] != user_id:
                raise PermissionError("cross_account_forbidden")
            if existing is not None and existing["summary_json"]:
                prior = json.loads(existing["summary_json"]).get("execution")
                if prior and run and prior.get("version") is None:
                    prior["version"] = run.get("version")
                if prior and (prior != run or existing["handedness"] != safe_hand or
                              existing["completed_reps"] != completed_reps or existing["target_reps"] != target_reps):
                    raise ValueError("result_conflict")
            if existing and run and run["version"] is not None and not existing["prescription_id"]:
                conn.execute("UPDATE sessions SET prescription_id=? WHERE session_id=?", (run["prescriptionId"], session_id))
                care.audit(conn, user_id, user_id, "result", run["prescriptionId"], run["version"])
            if existing is None:
                conn.execute(
                    """
                    INSERT INTO sessions (
                        session_id, user_id, mode, handedness, prescription_id,
                        source, status, created_at, completed_at, frame_count,
                        completed_reps, target_reps, overall_score, summary_json
                    ) VALUES (?, ?, ?, ?, NULL, ?, 'completed', ?, ?, 0, ?, ?, ?, ?)
                    """,
                    (
                        session_id,
                        user_id,
                        mode,
                        safe_hand,
                        source,
                        created_at,
                        now_ms,
                        completed_reps,
                        target_reps,
                        overall,
                        summary_json,
                    ),
                )
                if run and run["version"] is not None:
                    conn.execute("UPDATE sessions SET prescription_id=? WHERE session_id=?", (run["prescriptionId"],session_id))
                    care.audit(conn, user_id, user_id, "result", run["prescriptionId"], run["version"])
                inserted = self._replace_frames(conn, session_id, frames)
                return ("created", inserted)

            if existing["mode"] != mode:
                raise ValueError("session_mode_conflict")
            if game is not None and (existing["summary_json"] != summary_json
                                     or existing["handedness"] != safe_hand or existing["created_at"] != created_at):
                raise ValueError("game_conflict")
            # Idempotent re-sync: only update if frames or assessment changed
            existing_count = int(existing["frame_count"])
            same_summary = existing["summary_json"] == summary_json
            if same_summary and (not frames or len(frames) <= existing_count):
                return ("already_synced", existing_count)

            conn.execute(
                """
                UPDATE sessions
                SET mode = ?, handedness = ?, source = ?, status = 'completed',
                    completed_at = ?, completed_reps = ?, target_reps = ?,
                    overall_score = ?, summary_json = ?
                WHERE session_id = ?
                """,
                (
                    mode,
                    safe_hand,
                    source,
                    now_ms,
                    completed_reps,
                    target_reps,
                    overall,
                    summary_json,
                    session_id,
                ),
            )
            final_count = (
                self._replace_frames(conn, session_id, frames)
                if frames
                else existing_count
            )
            return ("updated", final_count)

    def _replace_frames(
        self,
        conn: sqlite3.Connection,
        session_id: str,
        frames: list[dict[str, Any]],
    ) -> int:
        conn.execute(
            "DELETE FROM session_frames WHERE session_id = ?", (session_id,)
        )
        if not frames:
            conn.execute(
                "UPDATE sessions SET frame_count = 0 WHERE session_id = ?",
                (session_id,),
            )
            return 0
        rows = [
            (
                session_id,
                int(frame["seq"]),
                int(frame["ts"]),
                json.dumps(frame, separators=(",", ":")),
            )
            for frame in frames
        ]
        conn.executemany(
            """
            INSERT INTO session_frames (session_id, seq, ts, frame_json)
            VALUES (?, ?, ?, ?)
            """,
            rows,
        )
        conn.execute(
            "UPDATE sessions SET frame_count = ? WHERE session_id = ?",
            (len(rows), session_id),
        )
        return len(rows)

    def delete_session(self, session_id: str, user_id: str, game: bool = False) -> bool:
        """Keep only an owner-scoped game id to reject late uploads from other devices."""
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT mode FROM sessions WHERE session_id=? AND user_id=?",
                               (session_id, user_id)).fetchone()
            if (row and row["mode"] in ("game_orchard", "game_table_tennis")) or (not row and game):
                conn.execute("INSERT OR IGNORE INTO deleted_games(user_id, session_id) VALUES (?,?)",
                             (user_id, session_id))
            cur = conn.execute("DELETE FROM sessions WHERE session_id=? AND user_id=?",
                               (session_id, user_id))
            return cur.rowcount > 0

    def game_history(self, user_id: str, after: str, limit: int) -> dict[str, Any]:
        # Page by stable id, independent of the ordinary recent-session window.
        with self.connect() as conn:
            conn.execute("BEGIN")
            ids = conn.execute("""
                SELECT session_id FROM sessions WHERE user_id=? AND session_id>?
                AND mode IN ('game_orchard','game_table_tennis') AND status='completed'
                AND source != 'mock_glove' AND summary_json IS NOT NULL
                UNION ALL SELECT session_id FROM deleted_games WHERE user_id=? AND session_id>?
                ORDER BY session_id LIMIT ?
            """, (user_id, after, user_id, after, limit+1)).fetchall()
            keys = [r[0] for r in ids[:limit]]
            rows = conn.execute("SELECT * FROM sessions WHERE user_id=? AND session_id IN (" +
                                ",".join("?" for _ in keys) + ")", (user_id, *keys)).fetchall() if keys else []
            active = {r["session_id"] for r in rows}
            return {"sessions": [self._row_to_session_dict(r) for r in rows],
                    "deleted": [sid for sid in keys if sid not in active],
                    "nextCursor": keys[-1] if len(ids) > limit else None}

    def session_exists(self, session_id: str) -> bool:
        """Check whether a session row exists."""
        with self.connect() as conn:
            row = conn.execute(
                "SELECT 1 FROM sessions WHERE session_id = ?", (session_id,)
            ).fetchone()
            return row is not None

    def get_session(self, session_id: str) -> dict[str, Any] | None:
        """Return session metadata dictionary or None if not found."""
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT session_id, user_id, mode, handedness, prescription_id,
                       source, status, created_at, completed_at, frame_count,
                       completed_reps, target_reps, overall_score, summary_json
                FROM sessions WHERE session_id = ?
                """,
                (session_id,),
            ).fetchone()
            if row is None:
                return None
            return self._row_to_session_dict(row)

    def list_sessions(
        self,
        user_id: str | None = None,
        handedness: str | None = None,
        limit: int = 20,
        exclude_games: bool = False,
    ) -> list[dict[str, Any]]:
        """List recent sessions ordered newest-first with optional hand filter."""
        safe_limit = max(1, min(limit, 200))
        clauses: list[str] = []
        params: list[Any] = []
        if exclude_games:
            clauses.append("mode NOT IN ('game_orchard', 'game_table_tennis')")
        if user_id:
            clauses.append("user_id = ?")
            params.append(user_id)
        if handedness in ("left", "right"):
            clauses.append("handedness = ?")
            params.append(handedness)
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(safe_limit)

        with self.connect() as conn:
            rows = conn.execute(
                f"""
                SELECT session_id, user_id, mode, handedness, prescription_id,
                       source, status, created_at, completed_at, frame_count,
                       completed_reps, target_reps, overall_score, summary_json
                FROM sessions
                {where_sql}
                ORDER BY created_at DESC
                LIMIT ?
                """,
                params,
            ).fetchall()

        return [self._row_to_session_dict(row) for row in rows]

    def _row_to_session_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        assessment = (
            json.loads(row["summary_json"]) if row["summary_json"] else None
        )
        return {
            "sessionId": row["session_id"],
            "userId": row["user_id"],
            "mode": row["mode"],
            "handedness": "left" if row["handedness"] == "left" else "right",
            "prescriptionId": row["prescription_id"],
            "source": row["source"],
            "status": row["status"],
            "createdAt": row["created_at"],
            "completedAt": row["completed_at"],
            "frameCount": row["frame_count"],
            "completedReps": row["completed_reps"] or 0,
            "targetReps": row["target_reps"] or 0,
            "overallScore": None if row["mode"] == "twin_single_finger" else row["overall_score"],
            "assessment": None if row["mode"] == "game_table_tennis" else assessment,
            "game": assessment["game"] if row["mode"] == "game_table_tennis" and assessment else None,
        }

    def append_frames(
        self, session_id: str, frames: list[dict[str, Any]]
    ) -> int:
        """Batch-insert recorded frames for an existing session."""
        if not frames:
            return 0
        with self.connect() as conn:
            exists = conn.execute(
                "SELECT 1 FROM sessions WHERE session_id = ?", (session_id,)
            ).fetchone()
            if exists is None:
                return 0
            rows = [
                (
                    session_id,
                    int(frame["seq"]),
                    int(frame["ts"]),
                    json.dumps(frame, separators=(",", ":")),
                )
                for frame in frames
            ]
            conn.executemany(
                """
                INSERT INTO session_frames (session_id, seq, ts, frame_json)
                VALUES (?, ?, ?, ?)
                """,
                rows,
            )
            conn.execute(
                """
                UPDATE sessions
                SET frame_count = frame_count + ?
                WHERE session_id = ?
                """,
                (len(rows), session_id),
            )
        return len(rows)

    def get_session_frames(
        self, session_id: str, limit: int = 10000
    ) -> list[dict[str, Any]]:
        """Fetch recorded frames for a session in chronological sequence order."""
        safe_limit = max(1, min(limit, 50000))
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT frame_json FROM session_frames
                WHERE session_id = ?
                ORDER BY seq ASC, id ASC
                LIMIT ?
                """,
                (session_id, safe_limit),
            ).fetchall()
        return [json.loads(row["frame_json"]) for row in rows]

    # ---------- Baselines ----------

    def save_baseline(
        self,
        *,
        user_id: str,
        handedness: str,
        finger_rom: list[float],
        finger_min_extension: list[float],
        source: str,
        created_at: int | None = None,
    ) -> dict[str, Any]:
        """Persist a per-hand ROM baseline snapshot."""
        safe_hand = "left" if handedness == "left" else "right"
        ts = created_at if created_at is not None else int(time.time() * 1000)
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO baselines (
                    user_id, handedness, finger_max_flexion_json,
                    finger_min_extension_json, source, created_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    user_id,
                    safe_hand,
                    json.dumps(finger_rom),
                    json.dumps(finger_min_extension),
                    source,
                    ts,
                ),
            )
        return {
            "userId": user_id,
            "handedness": safe_hand,
            "fingerRom": finger_rom,
            "fingerMinExtension": finger_min_extension,
            "source": source,
            "createdAt": ts,
        }

    def get_latest_baseline(
        self, user_id: str = "default_user", handedness: str = "right"
    ) -> dict[str, Any] | None:
        """Fetch the most recent baseline for a specific user and hand."""
        safe_hand = "left" if handedness == "left" else "right"
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT user_id, handedness, finger_max_flexion_json,
                       finger_min_extension_json, source, created_at
                FROM baselines
                WHERE user_id = ? AND handedness = ?
                ORDER BY created_at DESC, id DESC
                LIMIT 1
                """,
                (user_id, safe_hand),
            ).fetchone()
        if row is None:
            return None
        return {
            "userId": row["user_id"],
            "handedness": row["handedness"],
            "fingerRom": json.loads(row["finger_max_flexion_json"]),
            "fingerMinExtension": json.loads(row["finger_min_extension_json"]),
            "source": row["source"],
            "createdAt": row["created_at"],
        }

    # ---------- Prescriptions ----------

    def save_prescription(
        self,
        *,
        user_id: str,
        handedness: str,
        prescription_dict: dict[str, Any],
        confirmed: bool = False,
        adopted_at: int | None = None,
        client_event_id: str | None = None,
    ) -> tuple[dict[str, Any], int, bool]:
        """Insert or update a prescription record with monotonic versioning & idempotency.

        Returns `(saved_dict, version, idempotent_replay)`.
        Raises `ValueError("prescription_revoked")` if trying to confirm a revoked plan.
        Raises `PermissionError("cross_account_forbidden")` if owned by another user.
        """
        safe_hand = "left" if handedness == "left" else "right"
        pid = str(prescription_dict["prescriptionId"])
        now_ms = int(time.time() * 1000)

        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute(
                """
                SELECT user_id, handedness, confirmed, created_at, adopted_at, version, status,
                       client_event_id, prescription_json
                FROM prescriptions
                WHERE prescription_id = ?
                """,
                (pid,),
            ).fetchone()

            if existing is not None and existing["user_id"] != user_id:
                raise PermissionError("cross_account_forbidden")

            if confirmed:
                if existing is not None and (existing["status"] in ("revoked", "superseded") or existing["handedness"] != safe_hand):
                    raise ValueError("prescription_revoked")
                prescription_dict = care.validate_confirm(conn, user_id, pid, existing, prescription_dict)
                if existing is not None and existing["confirmed"] == 1:
                    saved = json.loads(existing["prescription_json"])
                    return saved, int(existing["version"] or 1), True

                max_ver_row = conn.execute(
                    """
                    SELECT COALESCE(MAX(version), 0) AS max_ver
                    FROM prescriptions
                    WHERE user_id = ? AND handedness = ? AND status != 'candidate'
                    """,
                    (user_id, safe_hand),
                ).fetchone()
                next_ver = int(max_ver_row["max_ver"] or 0) + 1
                if existing and pid.startswith("care_") and next_ver != existing["version"]:
                    raise ValueError("prescription_revoked")
                for previous in conn.execute("SELECT prescription_id,version FROM prescriptions WHERE user_id=? AND handedness=? AND status='adopted'", (user_id,safe_hand)):
                    care.transition(conn, previous[0], user_id, "superseded", previous[1])
                effective_adopted_at = adopted_at if adopted_at is not None else now_ms
                enriched = {
                    **prescription_dict,
                    "handedness": safe_hand,
                    "userConfirmed": True,
                    "adoptedAt": effective_adopted_at,
                    "version": next_ver,
                    "status": "adopted",
                }
                payload_json = json.dumps(
                    enriched, ensure_ascii=False, separators=(",", ":")
                )
                conn.execute(
                    """
                    UPDATE prescriptions
                    SET status = 'superseded', confirmed = 0,
                        prescription_json = json_set(prescription_json, '$.status', 'superseded', '$.userConfirmed', json('false'))
                    WHERE user_id = ? AND handedness = ? AND status = 'adopted'
                          AND prescription_id != ?
                    """,
                    (user_id, safe_hand, pid),
                )
                conn.execute(
                    """
                    INSERT INTO prescriptions (
                        prescription_id, user_id, handedness, confirmed,
                        created_at, adopted_at, version, status, client_event_id,
                        prescription_json
                    ) VALUES (?, ?, ?, 1, ?, ?, ?, 'adopted', ?, ?)
                    ON CONFLICT(prescription_id) DO UPDATE SET
                        handedness = excluded.handedness,
                        confirmed = 1,
                        adopted_at = excluded.adopted_at,
                        version = excluded.version,
                        status = 'adopted',
                        client_event_id = COALESCE(excluded.client_event_id, prescriptions.client_event_id),
                        prescription_json = excluded.prescription_json
                    """,
                    (
                        pid,
                        user_id,
                        safe_hand,
                        now_ms,
                        effective_adopted_at,
                        next_ver,
                        client_event_id,
                        payload_json,
                    ),
                )
                care.transition(conn, pid, user_id, "adopted", next_ver)
                return enriched, next_ver, False

            enriched = {
                **prescription_dict,
                "handedness": safe_hand,
                "userConfirmed": False,
                "status": "candidate",
            }
            payload_json = json.dumps(
                enriched, ensure_ascii=False, separators=(",", ":")
            )
            conn.execute(
                """
                INSERT INTO prescriptions (
                    prescription_id, user_id, handedness, confirmed,
                    created_at, adopted_at, version, status, client_event_id,
                    prescription_json
                ) VALUES (?, ?, ?, 0, ?, ?, 1, 'candidate', ?, ?)
                ON CONFLICT(prescription_id) DO UPDATE SET
                    prescription_json = excluded.prescription_json
                    WHERE prescriptions.status='candidate'
                """,
                (pid, user_id, safe_hand, now_ms, adopted_at, client_event_id, payload_json),
            )
            return enriched, 1, False

    def get_prescription(self, prescription_id: str) -> dict[str, Any] | None:
        """Fetch a prescription metadata & payload row by ID."""
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT prescription_id, user_id, handedness, confirmed,
                       adopted_at, version, status, prescription_json
                FROM prescriptions
                WHERE prescription_id = ?
                """,
                (prescription_id,),
            ).fetchone()
        if row is None:
            return None
        return {
            "prescriptionId": row["prescription_id"],
            "userId": row["user_id"],
            "handedness": row["handedness"],
            "confirmed": bool(row["confirmed"]),
            "adoptedAt": row["adopted_at"],
            "version": int(row["version"] or 1),
            "status": row["status"],
            "prescription": json.loads(row["prescription_json"]),
        }

    def revoke_prescription(
        self, *, user_id: str, prescription_id: str
    ) -> dict[str, Any] | None:
        """Mark a prescription as revoked (owner-checked). Returns updated row or None."""
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute(
                """
                SELECT user_id, handedness, version, prescription_json
                FROM prescriptions
                WHERE prescription_id = ?
                """,
                (prescription_id,),
            ).fetchone()
            if existing is None:
                return None
            if existing["user_id"] != user_id:
                raise PermissionError("cross_account_forbidden")
            care.transition(conn, prescription_id, user_id, "revoked", existing["version"])
            data = json.loads(existing["prescription_json"])
            data["status"] = "revoked"
            data["userConfirmed"] = False
            payload_json = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
            conn.execute(
                """
                UPDATE prescriptions
                SET status = 'revoked', confirmed = 0, prescription_json = ?
                WHERE prescription_id = ?
                """,
                (payload_json, prescription_id),
            )
        return {
            "prescriptionId": prescription_id,
            "userId": user_id,
            "handedness": existing["handedness"],
            "version": int(existing["version"] or 1),
            "status": "revoked",
            "prescription": data,
        }

    def get_latest_prescription(
        self,
        user_id: str = "default_user",
        handedness: str = "right",
        confirmed_only: bool = True,
    ) -> dict[str, Any] | None:
        """Return the latest active (non-revoked) prescription for a user and hand."""
        safe_hand = "left" if handedness == "left" else "right"
        confirm_clause = (
            "AND confirmed = 1 AND status = 'adopted'"
            if confirmed_only
            else "AND status IN ('adopted','candidate')"
        )
        with self.connect() as conn:
            row = conn.execute(
                f"""
                SELECT prescription_json, version, status
                FROM prescriptions
                WHERE user_id = ? AND handedness = ? {confirm_clause}
                ORDER BY version DESC, COALESCE(adopted_at, created_at) DESC
                LIMIT 1
                """,
                (user_id, safe_hand),
            ).fetchone()
        if row is None:
            return None
        data = json.loads(row["prescription_json"])
        data.update(version=int(row["version"] or 1), status=row["status"],
                    userConfirmed=row["status"] == "adopted")
        return data

    def coach_preferences(self, uid: str, hand: str, update: dict | None = None) -> dict:
        """Keep one consented snapshot per hand. Clear replaces the payload, never logs old values."""
        with self.connect() as conn:
            if update is not None:
                conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                "SELECT revision, updated_at, payload FROM coach_preferences WHERE user_id=? AND handedness=?",
                (uid, hand),
            ).fetchone()
            version = row["revision"] if row else 0
            if update is None:
                if not row:
                    return {"enabled": True, "revision": 0, "updatedAt": 0}
                return dict(json.loads(row["payload"]), revision=version, updatedAt=row["updated_at"])
            if update["revision"] != version:
                raise ValueError("memory_conflict")
            payload = {k: v for k, v in update.items() if k not in ("revision", "updatedAt") and v is not None}
            if not payload.get("enabled"):
                payload = {"enabled": False}
            now = int(time.time() * 1000)
            conn.execute("INSERT OR REPLACE INTO coach_preferences VALUES (?,?,?,?,?)",
                         (uid, hand, version + 1, now, json.dumps(payload)))
            return dict(payload, revision=version + 1, updatedAt=now)

    # ---------- Chat Threads ----------

    def append_chat_exchange(
        self,
        *,
        thread_id: str | None,
        user_id: str,
        handedness: str,
        user_message: str,
        assistant_reply: str,
        rolling_summary: str | None = None,
        assistant_meta: dict[str, Any] | None = None,
    ) -> str:
        """Create or update a chat thread and append one user+assistant turn."""
        safe_hand = "left" if handedness == "left" else "right"
        now_ms = int(time.time() * 1000)
        tid = (thread_id or "").strip() or (
            f"thr_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
        )
        auto_title = user_message.strip().replace("\n", " ")[:22] or "康复咨询"
        meta_json = (
            json.dumps(assistant_meta, ensure_ascii=False, separators=(",", ":"))
            if assistant_meta
            else None
        )

        with self.connect() as conn:
            existing = conn.execute(
                "SELECT thread_id, summary, user_id, handedness FROM chat_threads WHERE thread_id = ?",
                (tid,),
            ).fetchone()
            if existing and (existing["user_id"] != user_id or existing["handedness"] != safe_hand):
                raise PermissionError("thread_owner_mismatch")
            if existing is None:
                conn.execute(
                    """
                    INSERT INTO chat_threads (
                        thread_id, user_id, handedness, title, summary,
                        message_count, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, 0, ?, ?)
                    """,
                    (
                        tid,
                        user_id,
                        safe_hand,
                        auto_title,
                        (rolling_summary or "").strip(),
                        now_ms,
                        now_ms,
                    ),
                )
            else:
                new_summary = (
                    rolling_summary.strip()
                    if rolling_summary is not None
                    else existing["summary"]
                )
                conn.execute(
                    """
                    UPDATE chat_threads
                    SET handedness = ?, summary = ?, updated_at = ?
                    WHERE thread_id = ?
                    """,
                    (safe_hand, new_summary, now_ms, tid),
                )

            conn.executemany(
                """
                INSERT INTO chat_messages (thread_id, role, content, meta_json, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                [
                    (tid, "user", user_message, None, now_ms),
                    (tid, "assistant", assistant_reply, meta_json, now_ms + 1),
                ],
            )
            conn.execute(
                """
                UPDATE chat_threads
                SET message_count = (SELECT COUNT(*) FROM chat_messages WHERE thread_id = ?),
                    updated_at = ?
                WHERE thread_id = ?
                """,
                (tid, now_ms + 1, tid),
            )
        return tid

    def list_chat_threads(
        self,
        user_id: str = "default_user",
        handedness: str | None = None,
        limit: int = 30,
    ) -> list[dict[str, Any]]:
        """List saved conversation threads ordered most-recently-updated first."""
        safe_limit = max(1, min(limit, 100))
        clauses = ["user_id = ?"]
        params: list[Any] = [user_id]
        if handedness in ("left", "right"):
            clauses.append("handedness = ?")
            params.append(handedness)
        params.append(safe_limit)
        with self.connect() as conn:
            rows = conn.execute(
                f"""
                SELECT thread_id, user_id, handedness, title, summary,
                       message_count, created_at, updated_at
                FROM chat_threads
                WHERE {' AND '.join(clauses)}
                ORDER BY updated_at DESC
                LIMIT ?
                """,
                params,
            ).fetchall()
        return [
            {
                "threadId": r["thread_id"],
                "userId": r["user_id"],
                "handedness": "left" if r["handedness"] == "left" else "right",
                "title": r["title"],
                "summary": r["summary"] or "",
                "messageCount": int(r["message_count"] or 0),
                "createdAt": r["created_at"],
                "updatedAt": r["updated_at"],
            }
            for r in rows
        ]

    def thread_matches(self, tid: str, uid: str, hand: str) -> bool:
        with self.connect() as conn:
            row = conn.execute("SELECT user_id, handedness FROM chat_threads WHERE thread_id=?", (tid.strip(),)).fetchone()
            return row is None or (row["user_id"] == uid and row["handedness"] == hand)

    def get_chat_thread(self, thread_id: str) -> dict[str, Any] | None:
        """Fetch a single conversation thread along with its chronological messages."""
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT thread_id, user_id, handedness, title, summary,
                       message_count, created_at, updated_at
                FROM chat_threads
                WHERE thread_id = ?
                """,
                (thread_id,),
            ).fetchone()
            if row is None:
                return None
            msgs = conn.execute(
                """
                SELECT role, content, meta_json, created_at
                FROM chat_messages
                WHERE thread_id = ?
                ORDER BY id ASC
                """,
                (thread_id,),
            ).fetchall()
        return {
            "threadId": row["thread_id"],
            "userId": row["user_id"],
            "handedness": "left" if row["handedness"] == "left" else "right",
            "title": row["title"],
            "summary": row["summary"] or "",
            "messageCount": int(row["message_count"] or 0),
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
            "messages": [
                {
                    "role": m["role"],
                    "content": m["content"],
                    "createdAt": m["created_at"],
                    "meta": json.loads(m["meta_json"]) if m["meta_json"] else None,
                }
                for m in msgs
            ],
        }

    def delete_chat_thread(self, thread_id: str) -> bool:
        """Delete a conversation thread and cascade-delete its messages."""
        with self.connect() as conn:
            cur = conn.execute(
                "DELETE FROM chat_threads WHERE thread_id = ?", (thread_id,)
            )
            return cur.rowcount > 0

    # ---------- Users & Auth Sessions ----------

    def user_exists(self, user_id: str) -> bool:
        """Return True if `user_id` corresponds to a registered user account."""
        if not user_id:
            return False
        with self.connect() as conn:
            row = conn.execute(
                "SELECT 1 FROM users WHERE user_id = ? OR LOWER(username) = LOWER(?)",
                (user_id, user_id),
            ).fetchone()
        return row is not None

    def authenticate_user(
        self, username: str, password: str
    ) -> dict[str, Any] | None:
        """Verify username and password; return user dict or None."""
        uname = username.strip().lower()
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT user_id, username, display_name, password_hash, role
                FROM users
                WHERE LOWER(username) = ?
                """,
                (uname,),
            ).fetchone()
        if row is None or not _verify_password(password, row["password_hash"]):
            return None
        return {
            "userId": row["user_id"],
            "username": row["username"],
            "displayName": row["display_name"],
            "role": row["role"],
        }

    def create_auth_token(self, user_id: str) -> str:
        """Issue and store a new opaque bearer token for a user."""
        token = f"hrt_{secrets.token_urlsafe(24)}"
        now_ms = int(time.time() * 1000)
        with self.connect() as conn:
            conn.execute(
                "INSERT INTO user_sessions (token, user_id, created_at) VALUES (?, ?, ?)",
                (token, user_id, now_ms),
            )
        return token

    def get_user_by_token(self, token: str) -> dict[str, Any] | None:
        """Look up active session token and return user profile or None."""
        if not token:
            return None
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT u.user_id, u.username, u.display_name, u.role
                FROM user_sessions s
                JOIN users u ON u.user_id = s.user_id
                WHERE s.token = ?
                """,
                (token,),
            ).fetchone()
        if row is None:
            return None
        return {
            "userId": row["user_id"],
            "username": row["username"],
            "displayName": row["display_name"],
            "role": row["role"],
        }

    def revoke_auth_token(self, token: str) -> bool:
        """Revoke an existing bearer token."""
        if not token:
            return False
        with self.connect() as conn:
            cur = conn.execute(
                "DELETE FROM user_sessions WHERE token = ?", (token,)
            )
            return cur.rowcount > 0


db = DatabaseManager()
