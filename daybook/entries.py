"""Record validation, persistence, statistics and shared write serialization."""

from __future__ import annotations

import threading
from functools import wraps

import base64
import binascii
import datetime as dt
import json
import mimetypes
import re
import sqlite3
import uuid
from pathlib import Path
from typing import Any

from daybook import server as core
from daybook.time_utils import normalize_time, parse_bool

RECORD_LOCK=threading.RLock()
def record_write(function):
    @wraps(function)
    def wrapped(*args,**kwargs):
        with RECORD_LOCK:return function(*args,**kwargs)
    return wrapped


def parse_json_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, list):
        raw = value
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            return []
        try:
            parsed = json.loads(text)
            raw = parsed if isinstance(parsed, list) else re.split('[,，\\s]+', text)
        except json.JSONDecodeError:
            raw = re.split('[,，\\s]+', text)
    else:
        raw = []
    result: list[str] = []
    seen: set[str] = set()
    for item in raw:
        tag = str(item).strip().lstrip('#')
        if tag and tag.lower() not in seen:
            seen.add(tag.lower())
            result.append(tag)
    return result[:12]

def normalize_string_list(value: Any, limit: int=24) -> list[str]:
    if value is None:
        raw: list[Any] = []
    elif isinstance(value, list):
        raw = value
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            raw = []
        else:
            raw = [line.strip() for line in re.split('[\\r\\n]+', text)]
    else:
        raw = []
    result: list[str] = []
    seen: set[str] = set()
    for item in raw:
        text = str(item).strip()
        if text and text.lower() not in seen:
            seen.add(text.lower())
            result.append(text)
    return result[:limit]

def normalize_resources(value: Any) -> str:
    if isinstance(value, str):
        text = value.strip()
        if not text:
            value = {}
        else:
            try:
                parsed = json.loads(text)
                value = parsed if isinstance(parsed, dict) else {}
            except json.JSONDecodeError:
                value = {'trackers': core.normalize_string_list(text)}
    if not isinstance(value, dict):
        value = {}
    resources = {'files': core.normalize_string_list(value.get('files'), 30), 'dirs': core.normalize_string_list(value.get('dirs'), 20), 'git': str(value.get('git') or '').strip()[:200], 'trackers': core.normalize_string_list(value.get('trackers'), 30)}
    return json.dumps(resources, ensure_ascii=False)

def normalize_entry_payload(payload: dict[str, Any], partial: bool=False) -> dict[str, Any]:
    allowed = {'type', 'title', 'content', 'status', 'priority', 'tags', 'project', 'resources', 'capture_date', 'due_at', 'remind_at', 'completed_at', 'resolved_at', 'pinned', 'archived', 'archived_at'}
    normalized: dict[str, Any] = {}
    for key in allowed:
        if key in payload:
            normalized[key] = payload[key]
    if 'type' in normalized:
        entry_type = str(normalized['type']).strip().lower()
        if entry_type not in core.ENTRY_TYPES:
            raise ValueError(f'Unsupported type: {entry_type}')
        normalized['type'] = entry_type
    elif not partial:
        normalized['type'] = 'todo'
    if 'status' in normalized:
        status = str(normalized['status']).strip().lower()
        if status not in core.STATUSES:
            raise ValueError(f'Unsupported status: {status}')
        normalized['status'] = status
    elif not partial:
        normalized['status'] = 'done' if normalized.get('type') == 'log' else 'open'
    if 'priority' in normalized:
        priority = str(normalized['priority']).strip().lower()
        if priority not in core.PRIORITIES:
            raise ValueError(f'Unsupported priority: {priority}')
        normalized['priority'] = priority
    elif not partial:
        normalized['priority'] = 'p2'
    for field in ('title', 'content', 'project'):
        if field in normalized:
            normalized[field] = str(normalized[field]).strip()
    if 'tags' in normalized:
        normalized['tags'] = json.dumps(core.parse_json_list(normalized['tags']), ensure_ascii=False)
    elif not partial:
        normalized['tags'] = '[]'
    if 'resources' in normalized:
        normalized['resources'] = core.normalize_resources(normalized['resources'])
    elif not partial:
        normalized['resources'] = '{}'
    if 'capture_date' in normalized:
        capture_date = str(normalized['capture_date']).strip()
        if not re.fullmatch('\\d{4}-\\d{2}-\\d{2}', capture_date):
            raise ValueError('capture_date must be YYYY-MM-DD')
        dt.date.fromisoformat(capture_date)
        normalized['capture_date'] = capture_date
    elif not partial:
        normalized['capture_date'] = core.today_iso()
    for field in ('due_at', 'remind_at', 'completed_at', 'resolved_at', 'archived_at'):
        if field in normalized and normalized[field] in ('', None):
            normalized[field] = None
        elif field in normalized:
            normalized[field] = normalize_time(normalized[field])
        elif not partial and field not in normalized:
            normalized[field] = None
    for field in ('pinned', 'archived'):
        if field in normalized:
            normalized[field] = int(parse_bool(normalized[field]))
        elif not partial:
            normalized[field] = 0
    if normalized.get('archived') and (not normalized.get('archived_at')):
        normalized['archived_at'] = core.now_iso()
    elif 'archived' in normalized and (not normalized.get('archived')):
        normalized['archived_at'] = None
    title = normalized.get('title', '')
    content = normalized.get('content', '')
    if not partial:
        if not title:
            first_line = str(content).strip().splitlines()[0] if str(content).strip() else ''
            title = first_line[:80] or 'Untitled record'
            normalized['title'] = title
        if not content:
            normalized['content'] = title
    return normalized

def row_to_entry(row: sqlite3.Row) -> dict[str, Any]:
    item = dict(row)
    try:
        item['tags'] = json.loads(item.get('tags') or '[]')
    except json.JSONDecodeError:
        item['tags'] = []
    try:
        resources = json.loads(item.get('resources') or '{}')
        item['resources'] = resources if isinstance(resources, dict) else {}
    except json.JSONDecodeError:
        item['resources'] = {}
    item['pinned'] = bool(item['pinned'])
    item['archived'] = bool(item['archived'])
    return item

def write_event(conn: sqlite3.Connection, entry_id: str, event_type: str, payload: dict[str, Any] | None=None) -> None:
    conn.execute('INSERT INTO entry_events(entry_id, event_type, payload, created_at) VALUES (?, ?, ?, ?)', (entry_id, event_type, json.dumps(payload or {}, ensure_ascii=False), core.now_iso()))

def list_entries(query: dict[str, list[str]]) -> list[dict[str, Any]]:
    where = []
    args: list[Any] = []
    if query.get('archived_only', ['false'])[0].lower() == 'true':
        where.append('archived = 1')
    elif query.get('include_archived', ['false'])[0].lower() != 'true':
        where.append('archived = 0')
    if (value := query.get('id', [''])[0].strip()):
        where.append('id = ?')
        args.append(value)
    if (value := query.get('date', [''])[0].strip()):
        where.append('capture_date = ?')
        args.append(value)
    if (value := query.get('start', [''])[0].strip()):
        where.append('capture_date >= ?')
        args.append(value)
    if (value := query.get('end', [''])[0].strip()):
        where.append('capture_date <= ?')
        args.append(value)
    if (value := query.get('type', [''])[0].strip()):
        values = [part.strip().lower() for part in value.split(',') if part.strip()]
        values = [part for part in values if part in core.ENTRY_TYPES]
        if values:
            where.append(f"type IN ({','.join(('?' for _ in values))})")
            args.extend(values)
    if (value := query.get('status', [''])[0].strip()):
        values = [part.strip().lower() for part in value.split(',') if part.strip()]
        values = [part for part in values if part in core.STATUSES]
        if values:
            where.append(f"status IN ({','.join(('?' for _ in values))})")
            args.extend(values)
    if (value := query.get('priority', [''])[0].strip()):
        values = [part.strip().lower() for part in value.split(',') if part.strip()]
        values = [part for part in values if part in core.PRIORITIES]
        if values:
            where.append(f"priority IN ({','.join(('?' for _ in values))})")
            args.extend(values)
    if (value := query.get('project', [''])[0].strip()):
        where.append('LOWER(project) = LOWER(?)')
        args.append(value)
    if (value := query.get('tag', [''])[0].strip()):
        where.append('LOWER(tags) LIKE LOWER(?)')
        args.append(f'%"{value}"%')
    if (value := query.get('search', [''])[0].strip()):
        like = f'%{value}%'
        where.append('(LOWER(title) LIKE LOWER(?) OR LOWER(content) LIKE LOWER(?) OR LOWER(project) LIKE LOWER(?) OR LOWER(tags) LIKE LOWER(?) OR LOWER(resources) LIKE LOWER(?))')
        args.extend([like, like, like, like, like])
    limit = min(max(int(query.get('limit', ['500'])[0] or 500), 1), 2000)
    order = query.get('order', ['smart'])[0]
    if order == 'created':
        order_by = 'created_at DESC'
    elif order == 'date':
        order_by = 'capture_date DESC, created_at DESC'
    else:
        order_by = "\n            pinned DESC,\n            CASE priority WHEN 'p1' THEN 1 WHEN 'p2' THEN 2 WHEN 'p3' THEN 3 ELSE 4 END,\n            COALESCE(due_at, remind_at, created_at) ASC,\n            created_at DESC\n        "
    sql = 'SELECT * FROM entries'
    if where:
        sql += ' WHERE ' + ' AND '.join(where)
    offset = max(0, int(query.get('offset', ['0'])[0]))
    sql += f' ORDER BY {order_by}, id ASC LIMIT ? OFFSET ?'
    args.extend([limit, offset])
    with core.connect() as conn:
        rows = conn.execute(sql, args).fetchall()
    return [core.row_to_entry(row) for row in rows]

@record_write
def create_entry(payload: dict[str, Any]) -> dict[str, Any]:
    request_id=str(payload.get("requestId") or "")
    if request_id:
        with core.connect() as conn:
            old=conn.execute("SELECT entry_id FROM entry_requests WHERE request_id=?",(request_id,)).fetchone()
            if old:
                row=conn.execute("SELECT * FROM entries WHERE id=?",(old[0],)).fetchone()
                if row: return core.row_to_entry(row)
                raise ValueError("该创建请求已完成，原条目已删除")
    normalized = core.normalize_entry_payload(payload)
    entry_id = str(uuid.uuid4())
    stamp = core.now_iso()
    normalized['id'] = entry_id
    normalized['created_at'] = stamp
    normalized['updated_at'] = stamp
    columns = list(normalized.keys())
    placeholders = ', '.join(('?' for _ in columns))
    with core.connect() as conn:
        if request_id:
            conn.execute("BEGIN IMMEDIATE")
            existing=conn.execute("SELECT entry_id FROM entry_requests WHERE request_id=?",(request_id,)).fetchone()
            if existing:
                row=conn.execute("SELECT * FROM entries WHERE id=?",(existing[0],)).fetchone()
                if row: return core.row_to_entry(row)
                raise ValueError("该请求已完成；原条目已删除")
            conn.execute("INSERT INTO entry_requests VALUES (?,?)",(request_id,entry_id))
        conn.execute(f"INSERT INTO entries({', '.join(columns)}) VALUES ({placeholders})", [normalized[column] for column in columns])
        core.write_event(conn, entry_id, 'created', {'type': normalized['type']})
        row = conn.execute('SELECT * FROM entries WHERE id = ?', (entry_id,)).fetchone()
    return core.row_to_entry(row)

@record_write
def update_entry(entry_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    normalized = core.normalize_entry_payload(payload, partial=True)
    if not normalized:
        raise ValueError('No supported fields to update')
    with core.connect() as conn:
        existing = conn.execute('SELECT * FROM entries WHERE id = ?', (entry_id,)).fetchone()
        if not existing:
            raise KeyError('Entry not found')
        status = normalized.get('status')
        if status == 'done' and (not existing['completed_at']) and ('completed_at' not in normalized):
            normalized['completed_at'] = core.now_iso()
        if status == 'solved' and (not existing['resolved_at']) and ('resolved_at' not in normalized):
            normalized['resolved_at'] = core.now_iso()
        if status in {'open', 'doing', 'paused'}:
            if existing['status'] in {'done', 'solved'}:
                normalized.setdefault('completed_at', None)
                normalized.setdefault('resolved_at', None)
        if 'archived' in normalized:
            normalized.setdefault('archived_at',core.now_iso() if normalized['archived'] else None)
        normalized['updated_at'] = core.now_iso()
        assignments = ', '.join((f'{key} = ?' for key in normalized))
        conn.execute(f'UPDATE entries SET revision=revision+1, {assignments} WHERE id = ?', [normalized[key] for key in normalized] + [entry_id])
        core.write_event(conn, entry_id, 'updated', normalized)
        row = conn.execute('SELECT * FROM entries WHERE id = ?', (entry_id,)).fetchone()
    return core.row_to_entry(row)

@record_write
def archive_entry(entry_id: str) -> dict[str, Any]:
    with core.connect() as conn:
        existing = conn.execute('SELECT * FROM entries WHERE id = ?', (entry_id,)).fetchone()
        if not existing:
            raise KeyError('Entry not found')
        stamp = core.now_iso()
        conn.execute('UPDATE entries SET revision=revision+1, archived = 1, archived_at = ?, updated_at = ? WHERE id = ?', (stamp, stamp, entry_id))
        core.write_event(conn, entry_id, 'archived')
        row = conn.execute('SELECT * FROM entries WHERE id = ?', (entry_id,)).fetchone()
    return core.row_to_entry(row)

@record_write
def restore_entry(entry_id: str) -> dict[str, Any]:
    with core.connect() as conn:
        existing = conn.execute('SELECT * FROM entries WHERE id = ?', (entry_id,)).fetchone()
        if not existing:
            raise KeyError('Entry not found')
        stamp = core.now_iso()
        conn.execute('UPDATE entries SET revision=revision+1, archived = 0, archived_at = NULL, updated_at = ? WHERE id = ?', (stamp, entry_id))
        core.write_event(conn, entry_id, 'restored')
        row = conn.execute('SELECT * FROM entries WHERE id = ?', (entry_id,)).fetchone()
    return core.row_to_entry(row)

@record_write
def batch_archive_entries(entry_ids: list[str]) -> dict[str, Any]:
    cleaned = [str(entry_id).strip() for entry_id in entry_ids if str(entry_id).strip()]
    if not cleaned:
        return {'archived': 0, 'entries': []}
    stamp = core.now_iso()
    with core.connect() as conn:
        rows = conn.execute(f"SELECT * FROM entries WHERE id IN ({','.join(('?' for _ in cleaned))})", cleaned).fetchall()
        found = [row['id'] for row in rows]
        if found:
            conn.execute(f"UPDATE entries SET revision=revision+1, archived = 1, archived_at = ?, updated_at = ? WHERE id IN ({','.join(('?' for _ in found))})", [stamp, stamp, *found])
            for entry_id in found:
                core.write_event(conn, entry_id, 'archived', {'batch': True})
        updated = [core.row_to_entry(row) for row in conn.execute(f"SELECT * FROM entries WHERE id IN ({','.join(('?' for _ in found))})" if found else 'SELECT * FROM entries WHERE 0', found).fetchall()]
    return {'archived': len(updated), 'entries': updated}

@record_write
def delete_entry(entry_id: str) -> dict[str, Any]:
    with core.connect() as conn:
        existing = conn.execute('SELECT * FROM entries WHERE id = ?', (entry_id,)).fetchone()
        if not existing:
            raise KeyError('Entry not found')
        entry = core.row_to_entry(existing)
        conn.execute('DELETE FROM entry_events WHERE entry_id = ?', (entry_id,))
        conn.execute('DELETE FROM entry_requests WHERE entry_id = ?', (entry_id,))
        conn.execute('DELETE FROM calendar_links WHERE entry_id = ?', (entry_id,))
        conn.execute('DELETE FROM entries WHERE id = ?', (entry_id,))
    return {'deleted': True, 'entry': entry}

def save_asset(payload: dict[str, Any]) -> dict[str, Any]:
    data = str(payload.get('data') or '')
    if not data:
        raise ValueError('asset data is required')
    mime = str(payload.get('mime') or '').strip().lower()
    filename = str(payload.get('filename') or 'asset').strip()
    if ',' in data and data.lower().startswith('data:'):
        header, data = data.split(',', 1)
        if not mime:
            match = re.match('data:([^;]+)', header, re.I)
            if match:
                mime = match.group(1).lower()
    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError('asset data must be base64') from exc
    if len(raw) > 15 * 1024 * 1024:
        raise ValueError('asset is larger than 15MB')
    ext = Path(filename).suffix.lower()
    if not ext:
        ext = mimetypes.guess_extension(mime or 'application/octet-stream') or '.bin'
    safe_stem = re.sub('[^a-zA-Z0-9._-]+', '-', Path(filename).stem).strip('.-')[:60] or 'asset'
    asset_name = f"{core.local_now().strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:10]}-{safe_stem}{ext}"
    core.ASSET_DIR.mkdir(parents=True, exist_ok=True)
    target = (core.ASSET_DIR / asset_name).resolve()
    if not str(target).startswith(str(core.ASSET_DIR.resolve())):
        raise ValueError('invalid asset path')
    target.write_bytes(raw)
    return {'name': asset_name, 'url': f'/api/assets/{asset_name}', 'mime': mime or mimetypes.guess_type(asset_name)[0] or 'application/octet-stream', 'size': len(raw)}

def get_settings() -> dict[str, str]:
    with core.connect() as conn:
        rows = conn.execute('SELECT key, value FROM settings ORDER BY key ASC').fetchall()
    values = dict(core.DEFAULT_SETTINGS)
    values.update({row['key']: row['value'] for row in rows})
    values['databasePath'] = str(core.DB_PATH)
    return values

def normalize_settings(payload):
    allowed = {'appTitle','defaultView','dailyReviewTime','notificationLeadMinutes','compactMode','aiModel','aiBaseUrl'}
    if 'dailyReviewTime' in payload and not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', str(payload['dailyReviewTime'])):
        raise ValueError('每日复盘时间必须为 HH:MM')
    if 'notificationLeadMinutes' in payload and not 0 <= int(payload['notificationLeadMinutes']) <= 10080:
        raise ValueError('提醒提前量必须在 0 到 10080 分钟内')
    if 'compactMode' in payload:
        payload = {**payload, 'compactMode': str(parse_bool(payload['compactMode'])).lower()}
    if 'defaultView' in payload and payload['defaultView'] not in {'today','agent','calendar','inbox','todos','ideas','problems','review','settings','trash','groupGpu','gpu'}:
        raise ValueError('默认页面无效')
    if 'appTitle' in payload and not str(payload['appTitle']).strip():raise ValueError('应用标题不能为空')
    return {k:str(v) for k,v in payload.items() if k in allowed}

@record_write
def update_settings(payload: dict[str, Any]) -> dict[str, str]:
    payload=normalize_settings(payload)
    stamp = core.now_iso()
    with core.connect() as conn:
        for key, value in payload.items():
            conn.execute('\n                INSERT INTO settings(key, value, updated_at)\n                VALUES (?, ?, ?)\n                ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at\n                ', (str(key), str(value), stamp))
    return core.get_settings()

def date_range(days: int) -> list[str]:
    today = core.local_now().date()
    start = today - dt.timedelta(days=days - 1)
    return [(start + dt.timedelta(days=i)).isoformat() for i in range(days)]

def stats(days: int=14) -> dict[str, Any]:
    days = min(max(days, 1), 120)
    dates = core.date_range(days)
    start, end = (dates[0], dates[-1])
    now = core.now_iso()
    with core.connect() as conn:
        rows = [core.row_to_entry(row) for row in conn.execute('SELECT * FROM entries WHERE archived = 0 AND capture_date BETWEEN ? AND ?', (start, end))]
        all_dates = [row['capture_date'] for row in conn.execute('SELECT DISTINCT capture_date FROM entries WHERE archived = 0 ORDER BY capture_date DESC')]
        global_open = dict(conn.execute("SELECT type,COUNT(*) FROM entries WHERE archived=0 AND status NOT IN ('done','solved','paused') GROUP BY type").fetchall())
        upcoming = [core.row_to_entry(row) for row in conn.execute("\n                SELECT * FROM entries\n                WHERE archived = 0\n                  AND remind_at IS NOT NULL\n                  AND julianday(remind_at) >= julianday(?)\n                  AND status NOT IN ('done', 'solved', 'paused')\n                ORDER BY julianday(remind_at) ASC\n                LIMIT 12\n                ", (now,))]
    by_type = {entry_type: 0 for entry_type in core.ENTRY_TYPES}
    by_status = {status: 0 for status in core.STATUSES}
    tag_counts: dict[str, int] = {}
    project_counts: dict[str, int] = {}
    timeline = {day: {'date': day, 'total': 0, 'done': 0, 'ideas': 0, 'problems': 0} for day in dates}
    for row in rows:
        by_type[row['type']] += 1
        by_status[row['status']] += 1
        if row['project']:
            project_counts[row['project']] = project_counts.get(row['project'], 0) + 1
        for tag in row['tags']:
            tag_counts[tag] = tag_counts.get(tag, 0) + 1
        day = timeline.get(row['capture_date'])
        if day:
            day['total'] += 1
            if row['status'] in {'done', 'solved'}:
                day['done'] += 1
            if row['type'] == 'idea':
                day['ideas'] += 1
            if row['type'] == 'problem':
                day['problems'] += 1
    today = core.today_iso()
    open_todos = [row for row in rows if row['type'] == 'todo' and row['status'] not in {'done', 'solved', 'paused'}]
    open_problems = [row for row in rows if row['type'] == 'problem' and row['status'] != 'solved']
    completed_todos = [row for row in rows if row['type'] == 'todo' and row['status'] == 'done']
    created_today = [row for row in rows if row['capture_date'] == today]
    streak = 0
    cursor = core.local_now().date()
    date_set = set(all_dates)
    while cursor.isoformat() in date_set:
        streak += 1
        cursor -= dt.timedelta(days=1)
    return {'range': {'start': start, 'end': end, 'days': days}, 'totals': {'records': len(rows), 'createdToday': len(created_today), 'openTodos': global_open.get('todo', 0), 'completedTodos': len(completed_todos), 'openProblems': global_open.get('problem', 0), 'streak': streak}, 'byType': by_type, 'byStatus': by_status, 'tags': sorted([{'name': key, 'count': value} for key, value in tag_counts.items()], key=lambda item: (-item['count'], item['name'].lower()))[:18], 'projects': sorted([{'name': key, 'count': value} for key, value in project_counts.items()], key=lambda item: (-item['count'], item['name'].lower()))[:18], 'timeline': list(timeline.values()), 'upcoming': upcoming}
