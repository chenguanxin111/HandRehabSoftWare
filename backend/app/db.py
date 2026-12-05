"""SQLite persistence layer for training sessions and recorded hand frames.

Uses Python's built-in sqlite3 in WAL mode with explicit connection cleanup so
every write is durable and thread-safe without heavy ORM overhead.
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
    """Encapsulates SQLite schema initialization and session/frame CRUD."""

    def __init__(self, db_path: Path | str | None = None) -> None:
        self._db_path = Path(db_path) if db_path is not None else settings.resolved_sqlite_path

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
        """Create required M1 tables and indices if they do not exist."""
        with self.connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS sessions (
                    session_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    mode TEXT NOT NULL,
                    prescription_id TEXT,
                    source TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'active',
                    created_at INTEGER NOT NULL,
                    completed_at INTEGER,
                    frame_count INTEGER NOT NULL DEFAULT 0,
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
                """
            )

    def create_session(
        self,
        user_id: str,
        mode: str,
        source: str,
        prescription_id: str | None = None,
        session_id: str | None = None,
    ) -> str:
        """Insert a new training session and return its unique sessionId."""
        now_ms = int(time.time() * 1000)
        sid = session_id or f"sess_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO sessions (
                    session_id, user_id, mode, prescription_id, source, status, created_at
                ) VALUES (?, ?, ?, ?, ?, 'active', ?)
                """,
                (sid, user_id, mode, prescription_id, source, now_ms),
            )
        return sid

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
                SELECT session_id, user_id, mode, prescription_id, source,
                       status, created_at, completed_at, frame_count
                FROM sessions WHERE session_id = ?
                """,
                (session_id,),
            ).fetchone()
            if row is None:
                return None
            return {
                "sessionId": row["session_id"],
                "userId": row["user_id"],
                "mode": row["mode"],
                "prescriptionId": row["prescription_id"],
                "source": row["source"],
                "status": row["status"],
                "createdAt": row["created_at"],
                "completedAt": row["completed_at"],
                "frameCount": row["frame_count"],
            }

    def list_sessions(
        self, user_id: str | None = None, limit: int = 20
    ) -> list[dict[str, Any]]:
        """List recent sessions ordered newest-first."""
        safe_limit = max(1, min(limit, 200))
        with self.connect() as conn:
            if user_id:
                rows = conn.execute(
                    """
                    SELECT session_id, user_id, mode, prescription_id, source,
                           status, created_at, frame_count
                    FROM sessions
                    WHERE user_id = ?
                    ORDER BY created_at DESC
                    LIMIT ?
                    """,
                    (user_id, safe_limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT session_id, user_id, mode, prescription_id, source,
                           status, created_at, frame_count
                    FROM sessions
                    ORDER BY created_at DESC
                    LIMIT ?
                    """,
                    (safe_limit,),
                ).fetchall()

        return [
            {
                "sessionId": row["session_id"],
                "userId": row["user_id"],
                "mode": row["mode"],
                "prescriptionId": row["prescription_id"],
                "source": row["source"],
                "status": row["status"],
                "createdAt": row["created_at"],
                "frameCount": row["frame_count"],
            }
            for row in rows
        ]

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


db = DatabaseManager()
