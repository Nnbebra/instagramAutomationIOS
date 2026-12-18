import os
import sqlite3
import json
import logging
from datetime import datetime
from config import DB_PATH

logger = logging.getLogger(__name__)


class Database:
    """SQLite database for tracking warmup sessions and account data."""

    def __init__(self):
        self.db_path = DB_PATH
        self._ensure_db_dir()
        self._init_db()

    def _ensure_db_dir(self):
        """Create database directory if it doesn't exist."""
        db_dir = os.path.dirname(self.db_path)
        if db_dir:
            os.makedirs(db_dir, exist_ok=True)

    def _get_connection(self) -> sqlite3.Connection:
        """Get a database connection."""
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self):
        """Initialize database tables."""
        conn = self._get_connection()
        cursor = conn.cursor()

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS accounts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT UNIQUE,
                device_id TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                last_warmup TEXT,
                total_sessions INTEGER DEFAULT 0,
                total_videos_watched INTEGER DEFAULT 0,
                total_likes INTEGER DEFAULT 0,
                total_comments INTEGER DEFAULT 0,
                total_shares INTEGER DEFAULT 0,
                status TEXT DEFAULT 'active'
            )
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id INTEGER,
                started_at TEXT,
                ended_at TEXT,
                duration_seconds REAL,
                videos_watched INTEGER,
                videos_liked INTEGER,
                comments_made INTEGER,
                shares_made INTEGER,
                success INTEGER,
                FOREIGN KEY (account_id) REFERENCES accounts(id)
            )
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS daily_stats (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT UNIQUE,
                total_sessions INTEGER DEFAULT 0,
                total_videos_watched INTEGER DEFAULT 0,
                total_likes INTEGER DEFAULT 0,
                total_comments INTEGER DEFAULT 0,
                total_shares INTEGER DEFAULT 0
            )
        """)

        conn.commit()
        conn.close()
        logger.info("Database initialized")

    def save_session(self, account_username: str, session_data: dict):
        """Save a warmup session to the database."""
        conn = self._get_connection()
        cursor = conn.cursor()

        # Ensure account exists
        cursor.execute(
            "INSERT OR IGNORE INTO accounts (username) VALUES (?)",
            (account_username,)
        )
        cursor.execute(
            "SELECT id FROM accounts WHERE username = ?",
            (account_username,)
        )
        account_id = cursor.fetchone()["id"]

        # Save session
        stats = session_data.get("stats", {})
        cursor.execute("""
            INSERT INTO sessions 
            (account_id, started_at, ended_at, duration_seconds, 
             videos_watched, videos_liked, comments_made, shares_made, success)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            account_id,
            session_data.get("timestamp", datetime.now().isoformat()),
            datetime.now().isoformat(),
            session_data.get("duration_seconds", 0),
            stats.get("videos_watched", 0),
            stats.get("videos_liked", 0),
            stats.get("comments_made", 0),
            stats.get("shares_made", 0),
            1 if session_data.get("success") else 0,
        ))

        # Update account totals
        cursor.execute("""
            UPDATE accounts SET 
                last_warmup = ?,
                total_sessions = total_sessions + 1,
                total_videos_watched = total_videos_watched + ?,
                total_likes = total_likes + ?,
                total_comments = total_comments + ?,
                total_shares = total_shares + ?
            WHERE id = ?
        """, (
            datetime.now().isoformat(),
            stats.get("videos_watched", 0),
            stats.get("videos_liked", 0),
            stats.get("comments_made", 0),
            stats.get("shares_made", 0),
            account_id,
        ))

        # Update daily stats
        today = datetime.now().strftime("%Y-%m-%d")
        cursor.execute("""
            INSERT INTO daily_stats (date, total_sessions, total_videos_watched, 
                                     total_likes, total_comments, total_shares)
            VALUES (?, 1, ?, ?, ?, ?)
            ON CONFLICT(date) DO UPDATE SET
                total_sessions = total_sessions + 1,
                total_videos_watched = total_videos_watched + ?,
                total_likes = total_likes + ?,
                total_comments = total_comments + ?,
                total_shares = total_shares + ?
        """, (
            today,
            stats.get("videos_watched", 0),
            stats.get("videos_liked", 0),
            stats.get("comments_made", 0),
            stats.get("shares_made", 0),
            stats.get("videos_watched", 0),
            stats.get("videos_liked", 0),
            stats.get("comments_made", 0),
            stats.get("shares_made", 0),
        ))

        conn.commit()
        conn.close()
        logger.info(f"Session saved for account: {account_username}")

    def get_account_stats(self, username: str) -> dict:
        """Get statistics for a specific account."""
        conn = self._get_connection()
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM accounts WHERE username = ?", (username,))
        row = cursor.fetchone()
        conn.close()
        if row:
            return dict(row)
        return {}

    def get_daily_stats(self, date: str = None) -> dict:
        """Get daily statistics."""
        if date is None:
            date = datetime.now().strftime("%Y-%m-%d")
        conn = self._get_connection()
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM daily_stats WHERE date = ?", (date,))
        row = cursor.fetchone()
        conn.close()
        if row:
            return dict(row)
        return {}

    def get_all_accounts(self) -> list:
        """Get all registered accounts."""
        conn = self._get_connection()
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM accounts ORDER BY last_warmup DESC")
        rows = cursor.fetchall()
        conn.close()
        return [dict(row) for row in rows]
