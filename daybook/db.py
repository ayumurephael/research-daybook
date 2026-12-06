"""SQLite connections, schema migration and application initialization."""

from __future__ import annotations

import sqlite3

from daybook import server as core
from daybook.time_utils import normalize_time


class ClosingConnection(sqlite3.Connection):
    """Commit/rollback AND close, including when a transaction raises."""
    def __exit__(self, *args):
        try:
            return super().__exit__(*args)
        finally:
            self.close()

def connect() -> sqlite3.Connection:
    core.DATA_DIR.mkdir(parents=True, exist_ok=True)
    core.DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(core.DB_PATH, timeout=15, factory=ClosingConnection)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys = ON')
    conn.execute('PRAGMA busy_timeout = 15000')
    return conn

def init_db() -> None:
    core.DATA_DIR.mkdir(parents=True, exist_ok=True)
    core.ASSET_DIR.mkdir(parents=True, exist_ok=True)
    with core.connect() as conn:
        conn.executescript(core.SCHEMA)
        core.migrate_db(conn)
        stamp = core.now_iso()
        for key, value in core.DEFAULT_SETTINGS.items():
            conn.execute('\n                INSERT INTO settings(key, value, updated_at)\n                VALUES (?, ?, ?)\n                ON CONFLICT(key) DO NOTHING\n                ', (key, value, stamp))

def migrate_db(conn: sqlite3.Connection) -> None:
    columns = {row['name'] for row in conn.execute('PRAGMA table_info(entries)').fetchall()}
    migrations = {"revision":"ALTER TABLE entries ADD COLUMN revision INTEGER NOT NULL DEFAULT 0",'resources': "ALTER TABLE entries ADD COLUMN resources TEXT NOT NULL DEFAULT '{}'", 'archived_at': 'ALTER TABLE entries ADD COLUMN archived_at TEXT'}
    for column, statement in migrations.items():
        if column not in columns:
            conn.execute(statement)
    task_columns={r["name"] for r in conn.execute("PRAGMA table_info(agent_tasks)")}
    if "generation" not in task_columns:
        conn.execute("ALTER TABLE agent_tasks ADD COLUMN generation INTEGER NOT NULL DEFAULT 0")
    message_columns={r['name'] for r in conn.execute('PRAGMA table_info(agent_messages)')}
    if 'attachments' not in message_columns:
        conn.execute("ALTER TABLE agent_messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'")
    conn.executescript('''
        CREATE TABLE IF NOT EXISTS agent_requests (
            id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL,
            message_id INTEGER, status TEXT NOT NULL, error TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent_uploads (
            id TEXT PRIMARY KEY, conversation_id TEXT, name TEXT NOT NULL,
            path TEXT NOT NULL, kind TEXT NOT NULL, bytes INTEGER NOT NULL,
            extracted TEXT NOT NULL, metadata TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent_history_summaries (
            conversation_id TEXT PRIMARY KEY, through_id INTEGER NOT NULL,
            content TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS import_links (
            namespace TEXT NOT NULL, source_id TEXT NOT NULL, target_id TEXT NOT NULL,
            PRIMARY KEY(namespace, source_id)
        );
        CREATE TABLE IF NOT EXISTS calendar_links (
            uid TEXT PRIMARY KEY, entry_id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS entry_requests (
            request_id TEXT PRIMARY KEY, entry_id TEXT NOT NULL
        );
    ''')
    marker = conn.execute("SELECT value FROM settings WHERE key='timeSchemaVersion'").fetchone()
    if not marker:
        fields = ['due_at','remind_at','completed_at','resolved_at','archived_at','created_at','updated_at']
        for row in conn.execute('SELECT * FROM entries').fetchall():
            changes = {}
            for key in fields:
                try:
                    value = normalize_time(row[key])
                except (ValueError, TypeError):
                    continue  # Preserve unparseable legacy values for manual correction.
                if value != row[key]:
                    changes[key] = value
            if changes:
                conn.execute('UPDATE entries SET '+','.join(f'{k}=?' for k in changes)+' WHERE id=?',[*changes.values(),row['id']])
        conn.execute("INSERT INTO settings VALUES ('timeSchemaVersion','1',?)",(core.now_iso(),))

    conn.execute("UPDATE settings SET value='groupGpu' WHERE key='defaultView' AND value='clusterGpu'")
    conn.execute("UPDATE agent_tasks SET status='cancelled', generation=generation+1, last_error='该监控功能已移除' WHERE kind='cluster_free' AND status IN ('active','paused')")
