"""Persistent SQLite WAL Memory Store & Conversation Vault for JARVIS MARK LVI."""

from __future__ import annotations

import json
import sqlite3
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config_manager import resolve_data_dir


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class MemoryEntry:
    id: str
    category: str
    key: str
    value: str
    importance: int
    source: str
    created_at: str
    updated_at: str
    access_count: int


class MemoryStore:
    """SQLite WAL storage compatible with Linux and Windows desktop runtimes."""

    def __init__(self, db_path: str | Path | None = None) -> None:
        if db_path is None:
            resolved = resolve_data_dir() / "jarvis.db"
        else:
            resolved = Path(db_path).expanduser().resolve()
        resolved.parent.mkdir(parents=True, exist_ok=True)
        self.db_path = resolved
        self.conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL;")
        self.conn.execute("PRAGMA synchronous=NORMAL;")
        self._init_schema()

    def _init_schema(self) -> None:
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                model_used TEXT DEFAULT '',
                tier_used TEXT DEFAULT '',
                tool_calls TEXT DEFAULT '[]',
                timestamp TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS memories (
                id TEXT PRIMARY KEY,
                category TEXT NOT NULL,
                key TEXT NOT NULL,
                value TEXT NOT NULL,
                importance INTEGER DEFAULT 5,
                source TEXT DEFAULT 'conversation',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                access_count INTEGER DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS clipboard_history (
                id TEXT PRIMARY KEY,
                content TEXT NOT NULL,
                timestamp TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS audit_log (
                id TEXT PRIMARY KEY,
                tool_name TEXT NOT NULL,
                risk_tier TEXT NOT NULL,
                status TEXT NOT NULL,
                detail TEXT DEFAULT '',
                timestamp TEXT NOT NULL
            );
            """
        )
        self.conn.commit()

    def ensure_conversation(self, conversation_id: str, title: str = "JARVIS Session") -> None:
        now = _utc_now()
        self.conn.execute(
            """
            INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at)
            VALUES (?, ?, ?, ?)
            """,
            (conversation_id, title, now, now),
        )
        self.conn.commit()

    def append_message(
        self,
        conversation_id: str,
        role: str,
        content: str,
        model_used: str = "",
        tier_used: str = "",
        tool_calls: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        self.ensure_conversation(conversation_id)
        now = _utc_now()
        msg_id = str(uuid.uuid4())
        encoded_tools = json.dumps(tool_calls or [])
        self.conn.execute(
            """
            INSERT INTO messages (id, conversation_id, role, content, model_used, tier_used, tool_calls, timestamp)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (msg_id, conversation_id, role, content, model_used, tier_used, encoded_tools, now),
        )
        self.conn.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (now, conversation_id))
        self.conn.commit()
        return {
            "id": msg_id,
            "conversation_id": conversation_id,
            "role": role,
            "content": content,
            "model_used": model_used,
            "tier_used": tier_used,
            "tool_calls": tool_calls or [],
            "timestamp": now,
        }

    def get_messages(self, conversation_id: str, limit: int = 100) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            """
            SELECT id, conversation_id, role, content, model_used, tier_used, tool_calls, timestamp
            FROM messages WHERE conversation_id = ? ORDER BY timestamp ASC LIMIT ?
            """,
            (conversation_id, limit),
        ).fetchall()
        results: list[dict[str, Any]] = []
        for r in rows:
            try:
                parsed_tools = json.loads(r["tool_calls"] or "[]")
            except ValueError:
                parsed_tools = []
            results.append(
                {
                    "id": r["id"],
                    "conversation_id": r["conversation_id"],
                    "role": r["role"],
                    "content": r["content"],
                    "model_used": r["model_used"],
                    "tier_used": r["tier_used"],
                    "tool_calls": parsed_tools,
                    "timestamp": r["timestamp"],
                }
            )
        return results

    def remember(
        self,
        category: str,
        key: str,
        value: str,
        importance: int = 5,
        source: str = "conversation",
    ) -> MemoryEntry:
        now = _utc_now()
        clean_cat = category.strip() or "general"
        clean_key = key.strip()
        clean_val = value.strip()
        existing = self.conn.execute(
            "SELECT id, created_at, access_count FROM memories WHERE lower(category) = lower(?) AND lower(key) = lower(?)",
            (clean_cat, clean_key),
        ).fetchone()

        if existing:
            mem_id = existing["id"]
            created_at = existing["created_at"]
            access_count = int(existing["access_count"] or 0) + 1
            self.conn.execute(
                """
                UPDATE memories
                SET value = ?, importance = ?, source = ?, updated_at = ?, access_count = ?
                WHERE id = ?
                """,
                (clean_val, max(1, min(10, importance)), source, now, access_count, mem_id),
            )
        else:
            mem_id = str(uuid.uuid4())
            created_at = now
            access_count = 0
            self.conn.execute(
                """
                INSERT INTO memories (id, category, key, value, importance, source, created_at, updated_at, access_count)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
                """,
                (mem_id, clean_cat, clean_key, clean_val, max(1, min(10, importance)), source, now, now),
            )
        self.conn.commit()
        return MemoryEntry(
            id=mem_id,
            category=clean_cat,
            key=clean_key,
            value=clean_val,
            importance=max(1, min(10, importance)),
            source=source,
            created_at=created_at,
            updated_at=now,
            access_count=access_count,
        )

    def recall(self, query: str = "", limit: int = 25) -> list[MemoryEntry]:
        q = query.strip().lower()
        rows = self.conn.execute(
            """
            SELECT id, category, key, value, importance, source, created_at, updated_at, access_count
            FROM memories
            ORDER BY importance DESC, updated_at DESC
            """
        ).fetchall()

        matched: list[tuple[float, MemoryEntry]] = []
        tokens = [t for t in q.split() if len(t) >= 2]
        for r in rows:
            entry = MemoryEntry(
                id=r["id"],
                category=r["category"],
                key=r["key"],
                value=r["value"],
                importance=int(r["importance"] or 5),
                source=r["source"] or "conversation",
                created_at=r["created_at"],
                updated_at=r["updated_at"],
                access_count=int(r["access_count"] or 0),
            )
            if not tokens:
                matched.append((float(entry.importance), entry))
                continue
            hay = f"{entry.category} {entry.key} {entry.value}".lower()
            hits = sum(1 for t in tokens if t in hay)
            if hits > 0:
                score = hits * 10.0 + entry.importance
                matched.append((score, entry))

        matched.sort(key=lambda item: item[0], reverse=True)
        return [item[1] for item in matched[:limit]]

    def forget(self, memory_id: str) -> bool:
        cur = self.conn.execute("DELETE FROM memories WHERE id = ?", (memory_id,))
        self.conn.commit()
        return cur.rowcount > 0

    def record_audit(self, tool_name: str, risk_tier: str, status: str, detail: str = "") -> None:
        self.conn.execute(
            """
            INSERT INTO audit_log (id, tool_name, risk_tier, status, detail, timestamp)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (str(uuid.uuid4()), tool_name, risk_tier, status, detail[:500], _utc_now()),
        )
        self.conn.commit()

    def export_vault_bundle(self, config: dict[str, Any]) -> dict[str, Any]:
        convs = [dict(r) for r in self.conn.execute("SELECT * FROM conversations").fetchall()]
        msgs = [dict(r) for r in self.conn.execute("SELECT * FROM messages").fetchall()]
        mems = [dict(r) for r in self.conn.execute("SELECT * FROM memories").fetchall()]
        return {
            "schema_version": 1,
            "exported_at": _utc_now(),
            "config": config,
            "conversations": convs,
            "messages": msgs,
            "memories": mems,
        }

    def close(self) -> None:
        self.conn.close()
