"""SQLite persistence layer for sessions, frames, per-hand baselines, and prescriptions.

Uses Python's built-in sqlite3 in WAL mode with explicit connection cleanup and
idempotent schema migrations so upgrades from M1 databases never lose data.
"""

from __future__ import annotations

import json
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from app.config import settings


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
                """
            )
            self._ensure_session_columns(conn)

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
    ) -> tuple[str, int]:
        """Idempotently persist an offline session and its replay frames.

        Returns `(status, stored_frame_count)` where status is
        `'created' | 'updated' | 'already_synced'`.
        """
        safe_hand = "left" if handedness == "left" else "right"
        overall = (
            float(assessment_dict["overall"])
            if assessment_dict and "overall" in assessment_dict
            else None
        )
        summary_json = (
            json.dumps(assessment_dict, ensure_ascii=False, separators=(",", ":"))
            if assessment_dict is not None
            else None
        )
        now_ms = int(time.time() * 1000)

        with self.connect() as conn:
            existing = conn.execute(
                "SELECT frame_count, summary_json FROM sessions WHERE session_id = ?",
                (session_id,),
            ).fetchone()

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
                inserted = self._replace_frames(conn, session_id, frames)
                return ("created", inserted)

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

    def delete_session(self, session_id: str) -> bool:
        """Delete a session and cascade-delete its frames."""
        with self.connect() as conn:
            cur = conn.execute(
                "DELETE FROM sessions WHERE session_id = ?", (session_id,)
            )
            return cur.rowcount > 0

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
    ) -> list[dict[str, Any]]:
        """List recent sessions ordered newest-first with optional hand filter."""
        safe_limit = max(1, min(limit, 200))
        clauses: list[str] = []
        params: list[Any] = []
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
            "overallScore": row["overall_score"],
            "assessment": assessment,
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
    ) -> None:
        """Insert or update a prescription record."""
        safe_hand = "left" if handedness == "left" else "right"
        pid = str(prescription_dict["prescriptionId"])
        now_ms = int(time.time() * 1000)
        payload_json = json.dumps(
            prescription_dict, ensure_ascii=False, separators=(",", ":")
        )
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO prescriptions (
                    prescription_id, user_id, handedness, confirmed,
                    created_at, adopted_at, prescription_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(prescription_id) DO UPDATE SET
                    confirmed = excluded.confirmed,
                    adopted_at = COALESCE(excluded.adopted_at, prescriptions.adopted_at),
                    prescription_json = excluded.prescription_json
                """,
                (
                    pid,
                    user_id,
                    safe_hand,
                    1 if confirmed else 0,
                    now_ms,
                    adopted_at,
                    payload_json,
                ),
            )

    def get_latest_prescription(
        self,
        user_id: str = "default_user",
        handedness: str = "right",
        confirmed_only: bool = True,
    ) -> dict[str, Any] | None:
        """Return the latest prescription for a user and hand."""
        safe_hand = "left" if handedness == "left" else "right"
        confirm_clause = "AND confirmed = 1" if confirmed_only else ""
        with self.connect() as conn:
            row = conn.execute(
                f"""
                SELECT prescription_json
                FROM prescriptions
                WHERE user_id = ? AND handedness = ? {confirm_clause}
                ORDER BY COALESCE(adopted_at, created_at) DESC
                LIMIT 1
                """,
                (user_id, safe_hand),
            ).fetchone()
        if row is None:
            return None
        return json.loads(row["prescription_json"])


db = DatabaseManager()
