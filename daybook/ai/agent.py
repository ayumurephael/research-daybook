#!/usr/bin/env python3
"""Persistent, allowlisted research assistant for Research Daybook.

The language model may propose actions, but this module validates every tool
name and argument before touching local state. It deliberately exposes no
shell, arbitrary file, arbitrary network, or arbitrary SSH execution tool.
"""

from __future__ import annotations

import datetime as dt
import json
import re
import threading
import uuid
from daybook.ai.tools import ToolMixin
from daybook.time_utils import local_now
from daybook.ai.conversation import ChatMixin
from daybook.monitors.classify import gpu_state
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any, Callable


JsonDict = dict[str, Any]


@dataclass
class AgentToolbox:
    list_entries: Callable[[dict[str, list[str]]], list[JsonDict]]
    create_entry: Callable[[JsonDict], JsonDict]
    update_entry: Callable[[str, JsonDict], JsonDict]
    archive_entry: Callable[[str], JsonDict]
    restore_entry: Callable[[str], JsonDict]
    delete_entry: Callable[[str], JsonDict]
    batch_archive_entries: Callable[[list[str]], JsonDict]
    update_settings: Callable[[JsonDict], JsonDict]
    daybook_stats: Callable[[int], JsonDict]
    daily_review: Callable[[JsonDict], JsonDict]
    gpu_config: Callable[[], JsonDict]
    gpu_status: Callable[[str | None, list[int] | None], JsonDict]
    group_status: Callable[[], JsonDict]
    native_notify: Callable[[str, str], bool]


TOOL_DESCRIPTIONS = [
    {
        "name": "list_entries",
        "description": "检索日程本条目。可按 search/type/status/priority/project/date/start/end/limit 筛选。",
        "arguments": {"search": "关键词", "type": "todo/idea/problem/log", "status": "状态", "limit": 20},
    },
    {
        "name": "create_entry",
        "description": "新建待办、灵感、问题或科研记录。",
        "arguments": {"title": "标题", "type": "todo", "content": "内容", "priority": "p2", "due_at": None, "remind_at": None, "tags": []},
    },
    {
        "name": "update_entry",
        "description": "按明确 entry_id 更新条目字段。",
        "arguments": {"entry_id": "uuid", "fields": {"status": "doing"}},
    },
    {
        "name": "archive_entry",
        "description": "归档条目；该操作始终等待用户二次确认。",
        "arguments": {"entry_id": "uuid"},
    },
    {
        "name": "restore_entry",
        "description": "从回收站恢复条目。",
        "arguments": {"entry_id": "uuid"},
    },
    {
        "name": "batch_archive_entries",
        "description": "批量归档明确的条目 id；执行前需要确认。",
        "arguments": {"entry_ids": ["uuid"]},
    },
    {
        "name": "delete_entry_permanently",
        "description": "永久删除明确的条目；不可恢复，执行前需要确认。",
        "arguments": {"entry_id": "uuid"},
    },
    {
        "name": "empty_trash",
        "description": "永久清空全部回收站；不可恢复，执行前需要确认。",
        "arguments": {},
    },
    {
        "name": "update_preferences",
        "description": "更新安全的界面/提醒偏好。",
        "arguments": {"dailyReviewTime": "22:30", "notificationLeadMinutes": "10", "compactMode": "false"},
    },
    {"name": "get_daybook_summary", "description": "读取科研日程本统计摘要。", "arguments": {"days": 30}},
    {"name": "generate_daily_review", "description": "生成指定日期范围的科研复盘。", "arguments": {"days": 7, "date": "YYYY-MM-DD"}},
    {
        "name": "navigate_view",
        "description": "让当前浏览器切换到日程本页面。",
        "arguments": {"view": "today/agent/calendar/inbox/todos/ideas/problems/review/settings/trash/groupGpu/gpu"},
    },
    {"name": "export_daybook", "description": "准备日程本 JSON 导出下载。", "arguments": {}},
    {"name": "export_calendar", "description": "准备日历 ICS 导出下载。", "arguments": {}},
    {"name": "request_notification_permission", "description": "提示用户授权浏览器桌面通知。", "arguments": {}},
    {
        "name": "get_gpu_status",
        "description": "立即查询 THU 工业工程系 GPU；ports 是 SSH 端口数组。",
        "arguments": {"ports": [21601], "account": None},
    },
    {
        "name": "create_gpu_watch",
        "description": "后台监控工业工程系端口 GPU，满足空闲阈值时产生通知。",
        "arguments": {"ports": [21601], "account": None, "gpu_indices": [], "max_memory_used_gib": 2, "max_utilization_pct": 5, "interval_seconds": 20, "one_shot": True},
    },
    {"name": "get_group_gpu_status", "description": "读取 Group GPU 的组内配额、任务、磁盘与环境状态。", "arguments": {}},
    {"name": "list_agent_tasks", "description": "列出 Agent 后台任务。", "arguments": {}},
    {
        "name": "set_agent_task_status",
        "description": "暂停、恢复或取消后台任务。",
        "arguments": {"task_id": "uuid", "status": "paused/active/cancelled"},
    },
]

ALLOWED_TOOLS = {item["name"] for item in TOOL_DESCRIPTIONS} | {"get_entry","search_records","search_history","read_attachment","web_search","batch_update_entries"}
DANGEROUS_TOOLS = {"archive_entry", "batch_archive_entries", "delete_entry_permanently", "empty_trash"}


def now() -> dt.datetime:
    return local_now()


def now_iso() -> str:
    return now().isoformat()


def json_value(value: Any, fallback: Any) -> Any:
    if value in (None, ""):
        return fallback
    if isinstance(value, (dict, list, bool, int, float)):
        return value
    try:
        return json.loads(str(value))
    except (TypeError, json.JSONDecodeError):
        return fallback


def clamp_int(value: Any, minimum: int, maximum: int, default: int) -> int:
    try:
        return min(max(int(value), minimum), maximum)
    except (TypeError, ValueError):
        return default


def clamp_float(value: Any, minimum: float, maximum: float, default: float) -> float:
    try:
        return min(max(float(value), minimum), maximum)
    except (TypeError, ValueError):
        return default


class ResearchAgentService(ChatMixin, ToolMixin):
    def __init__(
        self,
        connect_factory: Callable[[], Any],
        llm: Callable[[list[dict[str, str]], float, bool], str],
        toolbox: AgentToolbox,
        ai_configured: Callable[[], bool],
    ):
        self.connect_factory = connect_factory
        self.llm = llm
        self.toolbox = toolbox
        self.ai_configured = ai_configured
        self._stop_event = threading.Event()
        self._runner: threading.Thread | None = None
        self._task_lock = threading.RLock()
        self._operation_lock = threading.RLock()
        self._chat_guard = threading.Lock()
        self._chat_requests = {}
        self._conversation_locks = {}
        self._workers = ThreadPoolExecutor(max_workers=4,thread_name_prefix="gpu-watch")
        self._inflight = set()

    # Public API -------------------------------------------------------------
    @property
    def running(self) -> bool:
        return bool(self._runner and self._runner.is_alive())

    def status(self) -> JsonDict:
        with self.connect_factory() as conn:
            counts = {
                row["status"]: row["count"]
                for row in conn.execute("SELECT status, COUNT(*) AS count FROM agent_tasks GROUP BY status").fetchall()
            }
            unread = conn.execute("SELECT COUNT(*) FROM agent_events WHERE acknowledged = 0").fetchone()[0]
        return {
            "configured": self.ai_configured(),
            "model": __import__("daybook.ai.provider",fromlist=["model_name"]).model_name(),
            "runner": self.running,
            "tasks": counts,
            "activeTasks": int(counts.get("active", 0)),
            "unreadEvents": int(unread),
            "tools": sorted(ALLOWED_TOOLS),
            "safety": {
                "shellAccess": False,
                "arbitrarySsh": False,
                "destructiveConfirmation": True,
                "auditLog": True,
            },
            "fetched_at": now_iso(),
        }

    def start(self) -> None:
        if self._runner and self._runner.is_alive():
            return
        with self.connect_factory() as conn:
            conn.execute("UPDATE agent_messages SET status=\'interrupted\' WHERE status=\'running\'")
            conn.execute("UPDATE agent_requests SET status=\'interrupted\' WHERE status=\'running\'")
            conn.execute("UPDATE agent_actions SET status=\'interrupted\' WHERE status=\'executing\'")
        self._stop_event.clear()
        self._runner = threading.Thread(target=self._run_loop, name="research-agent-runner", daemon=True)
        self._runner.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._runner:
            self._runner.join(timeout=4)

    def list_conversations(self, limit: int = 30, offset: int = 0, search: str = "") -> list[JsonDict]:
        with self.connect_factory() as conn:
            rows = conn.execute(
                "SELECT * FROM agent_conversations WHERE title LIKE ? ORDER BY updated_at DESC,id DESC LIMIT ? OFFSET ?",
                ("%"+search+"%",clamp_int(limit, 1, 100, 30),max(0,offset)),
            ).fetchall()
        return [dict(row) for row in rows]

    def conversation(self, conversation_id: str, before: int = 0) -> JsonDict:
        with self.connect_factory() as conn:
            conversation = conn.execute("SELECT * FROM agent_conversations WHERE id = ?", (conversation_id,)).fetchone()
            if not conversation:
                raise KeyError("Agent conversation not found")
            rows = conn.execute(
                "SELECT * FROM agent_messages WHERE conversation_id = ? AND (?=0 OR id<?) ORDER BY id DESC LIMIT 100",
                (conversation_id,before,before),
            ).fetchall()
            action_rows = conn.execute(
                "SELECT * FROM agent_actions WHERE conversation_id = ? ORDER BY id ASC",
                (conversation_id,),
            ).fetchall()
        actions_by_message: dict[int, list[JsonDict]] = {}
        for row in action_rows:
            action = self._action_with_summary(row)
            actions_by_message.setdefault(int(action.get("message_id") or 0), []).append(action)
        messages = []
        for row in reversed(rows):
            message = self._message_dict(row)
            if message["id"] in actions_by_message:
                message["actions"] = actions_by_message[message["id"]]
            messages.append(message)
        return {"conversation": dict(conversation), "messages": messages, "hasMore": len(messages)==100, "before": messages[0]["id"] if messages else 0, "uploads": self.conversation_uploads(conversation_id)}

    def conversation_uploads(self,conversation_id):
        with self.connect_factory() as conn:
            rows=conn.execute("SELECT id,name,kind,bytes FROM agent_uploads WHERE conversation_id=? ORDER BY created_at",(conversation_id,)).fetchall()
        return [dict(r) for r in rows]

    def rename_conversation(self, conversation_id: str, title: str) -> JsonDict:
        cleaned = re.sub(r"\s+", " ", str(title or "")).strip()
        if not cleaned:
            raise ValueError("conversation title is required")
        if len(cleaned) > 80:
            raise ValueError("conversation title is too long (maximum 80 characters)")
        with self.connect_factory() as conn:
            existing = conn.execute("SELECT id FROM agent_conversations WHERE id = ?", (conversation_id,)).fetchone()
            if not existing:
                raise KeyError("Agent conversation not found")
            conn.execute(
                "UPDATE agent_conversations SET title = ?, updated_at = ? WHERE id = ?",
                (cleaned, now_iso(), conversation_id),
            )
            row = conn.execute("SELECT * FROM agent_conversations WHERE id = ?", (conversation_id,)).fetchone()
        return dict(row)


    def list_tasks(self, status: str = "", limit: int = 100) -> list[JsonDict]:
        sql = "SELECT * FROM agent_tasks WHERE kind='gpu_idle'"
        args: list[Any] = []
        if status:
            sql += " AND status = ?"
            args.append(status)
        sql += " ORDER BY created_at DESC LIMIT ?"
        args.append(clamp_int(limit, 1, 300, 100))
        with self.connect_factory() as conn:
            rows = conn.execute(sql, args).fetchall()
        return [self._task_dict(row) for row in rows]

    def set_task_status(self, task_id: str, status: str) -> JsonDict:
        if status not in {"active", "paused", "cancelled"}:
            raise ValueError("task status must be active, paused, or cancelled")
        with self._operation_lock, self.connect_factory() as conn:
            row = conn.execute("SELECT * FROM agent_tasks WHERE id = ?", (task_id,)).fetchone()
            if not row:
                raise KeyError("Agent task not found")
            if row["kind"] != "gpu_idle" and status == "active":
                raise ValueError("该类型监控已移除，不能重新启用。")
            next_check = now_iso() if status == "active" else row["next_check_at"]
            conn.execute(
                "UPDATE agent_tasks SET status = ?, next_check_at = ?, updated_at = ?, generation=generation+1 WHERE id = ?",
                (status, next_check, now_iso(), task_id),
            )
            updated = conn.execute("SELECT * FROM agent_tasks WHERE id = ?", (task_id,)).fetchone()
        return self._task_dict(updated)

    def list_events(self, after: int = 0, limit: int = 100) -> list[JsonDict]:
        with self.connect_factory() as conn:
            rows = conn.execute(
                "SELECT * FROM agent_events WHERE id > ? ORDER BY id ASC LIMIT ?",
                (max(int(after), 0), clamp_int(limit, 1, 300, 100)),
            ).fetchall()
        return [self._event_dict(row) for row in rows]

    def acknowledge_event(self, event_id: int) -> JsonDict:
        with self.connect_factory() as conn:
            conn.execute("UPDATE agent_events SET acknowledged = 1 WHERE id = ?", (event_id,))
            row = conn.execute("SELECT * FROM agent_events WHERE id = ?", (event_id,)).fetchone()
        if not row:
            raise KeyError("Agent event not found")
        return self._event_dict(row)


    # Conversation planning --------------------------------------------------

    def _local_plan(self, instruction: str) -> JsonDict:
        lowered = instruction.lower()
        ports = [int(value) for value in re.findall(r"(?:端口|port)\s*[:：#]?\s*(\d{2,5})", lowered)]
        if not ports:
            match = re.search(r"监控\s*(\d{4,5})(?:\s*[,，、/]\s*(\d{4,5}))*", instruction)
            if match:
                ports = [int(item) for item in re.findall(r"\d{4,5}", match.group(0))]
        if ("监控" in instruction or "盯" in instruction) and ports and ("gpu" in lowered or "显卡" in instruction):
            interval = 20
            interval_match = re.search(r"每\s*(\d+)\s*(秒|分钟)", instruction)
            if interval_match:
                interval = int(interval_match.group(1)) * (60 if interval_match.group(2) == "分钟" else 1)
            return {
                "reply": "我会创建后台 GPU 空闲监控任务。",
                "actions": [
                    {
                        "tool": "create_gpu_watch",
                        "arguments": {
                            "ports": ports,
                            "interval_seconds": interval,
                            "one_shot": "持续" not in instruction,
                        },
                    }
                ],
            }
        return {
            "reply": "DeepSeek 当前未启用。我仍能识别“监控 xx 端口 GPU 空闲”类指令；其他自然语言操作请先配置 DEEPSEEK_API_KEY。",
            "actions": [],
        }

    # Tool execution ---------------------------------------------------------


    def _create_task(self, kind: str, config: JsonDict) -> JsonDict:
        task_id = str(uuid.uuid4())
        stamp = now_iso()
        title = self._task_title(kind, config)
        with self.connect_factory() as conn:
            conn.execute(
                """
                INSERT INTO agent_tasks(id, kind, title, status, config, state, next_check_at, created_at, updated_at)
                VALUES (?, ?, ?, 'active', ?, '{}', ?, ?, ?)
                """,
                (task_id, kind, title, json.dumps(config, ensure_ascii=False), stamp, stamp, stamp),
            )
            row = conn.execute("SELECT * FROM agent_tasks WHERE id = ?", (task_id,)).fetchone()
        return self._task_dict(row)

    # Background task runner -------------------------------------------------
    def _run_loop(self) -> None:
        while not self._stop_event.wait(2):
            try:
                self.run_due_tasks(wait=False)
            except Exception:
                # Individual task errors are persisted by _check_task. The loop
                # must stay alive even if SQLite is briefly busy during shutdown.
                continue

    def run_due_tasks(self,wait=True):
        with self._task_lock:
            with self.connect_factory() as conn:
                rows=conn.execute("SELECT * FROM agent_tasks WHERE status='active' AND (next_check_at IS NULL OR julianday(next_check_at)<=julianday(?)) ORDER BY next_check_at LIMIT 12",(now_iso(),)).fetchall()
            selected=[self._task_dict(r) for r in rows if r["id"] not in self._inflight]
            futures=[]
            for task in selected:
                self._inflight.add(task["id"])
                future=self._workers.submit(self._check_task,task)
                def done(f,tid=task["id"]):
                    with self._task_lock: self._inflight.discard(tid)
                future.add_done_callback(done)
                futures.append(future)
        if wait:
            for future in futures: future.result()
        return len(selected)


    def _check_task(self, task: JsonDict) -> None:
        config = task["config"]
        interval = clamp_int(config.get("interval_seconds"), 10, 3600, 30)
        next_check = (now() + dt.timedelta(seconds=interval)).isoformat()
        with self.connect_factory() as conn:
            conn.execute("UPDATE agent_tasks SET next_check_at = ?, updated_at = ? WHERE id = ? AND status='active' AND generation=?", (next_check, now_iso(), task["id"],task.get("generation",0)))
        try:
            if task["kind"] == "gpu_idle":
                payload = self.toolbox.gpu_status(config.get("account"), config.get("ports"))
                state, matches = self._evaluate_gpu_watch(config, payload, task.get("state") or {})
                self._finish_task_check(task, state, matches)
            else:
                raise ValueError(f"Unknown task kind: {task['kind']}")
        except Exception as exc:
            with self._operation_lock:
                with self.connect_factory() as conn:
                    live=conn.execute("SELECT status,generation FROM agent_tasks WHERE id=?",(task["id"],)).fetchone()
                if not live or live["status"]!="active" or live["generation"]!=task.get("generation",0): return
                previous_state = task.get("state") or {}
                failures = int(previous_state.get("failure_count") or 0) + 1
                previous_state.update({"failure_count": failures, "last_error": str(exc)[:800]})
                backoff=(now()+dt.timedelta(seconds=min(3600,interval*2**min(failures,6)))).isoformat()
                with self.connect_factory() as conn:
                    conn.execute(
                        "UPDATE agent_tasks SET state = ?, last_checked_at = ?, last_error = ?, updated_at = ?, next_check_at=? WHERE id = ? AND status=\'active\' AND generation=?",
                        (json.dumps(previous_state, ensure_ascii=False), now_iso(), str(exc)[:800], now_iso(), backoff,task["id"],task.get("generation",0)),
                    )
                if failures == 3:
                    self._create_event(task["id"], "task_error", f"监控连续失败：{task['title']}", str(exc)[:500], {"failure_count": failures})

    def _finish_task_check(self,task,state,matches):
        signature="|".join(sorted(str(item.get("key")) for item in matches))
        previous=str((task.get("state") or {}).get("match_signature") or "")
        state.update(failure_count=0,last_error="",match_signature=signature,matches=matches,checked_at=now_iso())
        notify=None
        with self._operation_lock:
            with self.connect_factory() as conn:
                live=conn.execute("SELECT status,generation FROM agent_tasks WHERE id=?",(task["id"],)).fetchone()
                if not live or live["status"]!="active" or live["generation"]!=task.get("generation",0): return
                hit=bool(matches and signature!=previous)
                status="completed" if hit and task["config"].get("one_shot",True) else "active"
                conn.execute("UPDATE agent_tasks SET status=?,state=?,last_checked_at=?,last_error='',updated_at=? WHERE id=?",(status,json.dumps(state,ensure_ascii=False),now_iso(),now_iso(),task["id"]))
                if hit:
                    title,body=self._alert_copy(task,matches)
                    payload={"matches":matches,"config":task["config"],"native_notified":False}
                    cursor=conn.execute("INSERT INTO agent_events(task_id,kind,title,body,payload,acknowledged,created_at) VALUES (?,'condition_met',?,?,?,0,?)",(task["id"],title,body,json.dumps(payload,ensure_ascii=False),now_iso()))
                    notify=(cursor.lastrowid,title,body,payload)
        if notify:
            event_id,title,body,payload=notify
            try: payload["native_notified"]=bool(self.toolbox.native_notify(title,body))
            except Exception: pass
            with self.connect_factory() as conn: conn.execute("UPDATE agent_events SET payload=? WHERE id=?",(json.dumps(payload,ensure_ascii=False),event_id))


    def _evaluate_gpu_watch(self, config: JsonDict, payload: JsonDict, previous: JsonDict) -> tuple[JsonDict, list[JsonDict]]:
        del previous
        wanted_indices = set(config.get("gpu_indices") or [])
        max_mem = float(config.get("max_memory_used_gib", 2)) * 1024
        max_util = float(config.get("max_utilization_pct", 5))
        matches = []
        reachable = 0
        for server in payload.get("servers", []):
            if not server.get("ok"):
                continue
            reachable += 1
            for gpu in server.get("gpus", []):
                index = gpu.get("index")
                if wanted_indices and index not in wanted_indices:
                    continue
                if gpu_state(gpu,max_mem,max_util)=="idle":
                    matches.append(
                        {
                            "key": f"{server.get('port')}:{index}",
                            "port": server.get("port"),
                            "host": server.get("host"),
                            "gpu_index": index,
                            "gpu_name": gpu.get("name"),
                            "memory_used_mib": gpu.get("memory_used_mib"),
                            "utilization_gpu_pct": gpu.get("utilization_gpu_pct"),
                        }
                    )
        if reachable == 0:
            raise RuntimeError("所监控端口当前均无法访问")
        return {"reachable_servers": reachable, "total_servers": len(payload.get("servers", []))}, matches


    # Persistence and formatting --------------------------------------------
    def _create_conversation(self, first_message: str) -> str:
        conversation_id = str(uuid.uuid4())
        title = re.sub(r"\s+", " ", first_message).strip()[:42] or "新会话"
        stamp = now_iso()
        with self.connect_factory() as conn:
            conn.execute(
                "INSERT INTO agent_conversations(id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
                (conversation_id, title, stamp, stamp),
            )
        return conversation_id

    def _require_conversation(self, conversation_id: str) -> None:
        with self.connect_factory() as conn:
            row = conn.execute("SELECT id FROM agent_conversations WHERE id = ?", (conversation_id,)).fetchone()
        if not row:
            raise KeyError("Agent conversation not found")

    def _insert_message(self, conversation_id: str, role: str, content: str, actions: list[Any], status: str) -> int:
        with self.connect_factory() as conn:
            cursor = conn.execute(
                "INSERT INTO agent_messages(conversation_id, role, content, actions, status, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (conversation_id, role, content, json.dumps(actions, ensure_ascii=False), status, now_iso()),
            )
        return int(cursor.lastrowid)

    def _update_message(self, message_id: int, content: str, actions: list[Any], status: str) -> None:
        with self.connect_factory() as conn:
            conn.execute(
                "UPDATE agent_messages SET content = ?, actions = ?, status = ? WHERE id = ?",
                (content, json.dumps(actions, ensure_ascii=False), status, message_id),
            )

    def _get_message(self, message_id: int) -> JsonDict:
        with self.connect_factory() as conn:
            row = conn.execute("SELECT * FROM agent_messages WHERE id = ?", (message_id,)).fetchone()
            action_rows = conn.execute("SELECT * FROM agent_actions WHERE message_id = ? ORDER BY id ASC", (message_id,)).fetchall()
        message = self._message_dict(row)
        if action_rows:
            message["actions"] = [self._action_with_summary(action) for action in action_rows]
        return message

    def _record_action(
        self,
        conversation_id: str,
        message_id: int,
        tool: str,
        arguments: JsonDict,
        status: str,
        result: Any,
        summary: str,
        requires_confirmation: bool = False,
    ) -> JsonDict:
        executed_at = None if status == "pending_confirmation" else now_iso()
        with self.connect_factory() as conn:
            cursor = conn.execute(
                """
                INSERT INTO agent_actions(conversation_id, message_id, tool, arguments, result, status, requires_confirmation, created_at, executed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    conversation_id,
                    message_id,
                    tool,
                    json.dumps(arguments, ensure_ascii=False),
                    json.dumps(result, ensure_ascii=False),
                    status,
                    int(requires_confirmation),
                    now_iso(),
                    executed_at,
                ),
            )
            row = conn.execute("SELECT * FROM agent_actions WHERE id = ?", (cursor.lastrowid,)).fetchone()
        return {**self._action_dict(row), "summary": summary}

    def _create_event(self, task_id: str | None, kind: str, title: str, body: str, payload: JsonDict) -> JsonDict:
        try:
            native_notified = bool(self.toolbox.native_notify(title, body))
        except Exception:
            native_notified = False
        payload = {**payload, "native_notified": native_notified}
        with self.connect_factory() as conn:
            cursor = conn.execute(
                "INSERT INTO agent_events(task_id, kind, title, body, payload, acknowledged, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)",
                (task_id, kind, title, body, json.dumps(payload, ensure_ascii=False), now_iso()),
            )
            row = conn.execute("SELECT * FROM agent_events WHERE id = ?", (cursor.lastrowid,)).fetchone()
        return self._event_dict(row)

    def _message_dict(self, row: Any) -> JsonDict:
        item = dict(row)
        item["actions"] = json_value(item.get("actions"), [])
        from daybook.ai.attachments import info
        files=[]
        for uid in json_value(item.get("attachments"), []):
            try:files.append(info(uid))
            except ValueError:files.append({"id":uid,"name":"附件缺失（JSON 未包含原始文件）","url":""})
        item["attachments"]=files
        return item

    def _task_dict(self, row: Any) -> JsonDict:
        item = dict(row)
        item["config"] = json_value(item.get("config"), {})
        item["state"] = json_value(item.get("state"), {})
        return item

    def _event_dict(self, row: Any) -> JsonDict:
        item = dict(row)
        item["payload"] = json_value(item.get("payload"), {})
        item["acknowledged"] = bool(item.get("acknowledged"))
        return item

    def _action_dict(self, row: Any) -> JsonDict:
        item = dict(row)
        item["arguments"] = json_value(item.get("arguments"), {})
        item["result"] = json_value(item.get("result"), {})
        item["requires_confirmation"] = bool(item.get("requires_confirmation"))
        return item

    def _action_with_summary(self, row: Any) -> JsonDict:
        action = self._action_dict(row)
        if action["status"] == "pending_confirmation":
            action["summary"] = f"{action['tool']} 正在等待你的确认。"
        elif action["status"] in {"failed", "rejected"}:
            action["summary"] = str(action.get("result", {}).get("error") or action["status"])
        else:
            action["summary"] = self._result_summary(action["tool"], action.get("result"))
        return action

    def _task_title(self, kind: str, config: JsonDict) -> str:
        if kind == "gpu_idle":
            return f"监控端口 {', '.join(map(str, config['ports']))} 的 GPU 空闲"
        return "已停用的监控任务"

    def _alert_copy(self, task: JsonDict, matches: list[JsonDict]) -> tuple[str, str]:
        if task["kind"] == "gpu_idle":
            labels = [f"端口 {item['port']} · GPU {item['gpu_index']}" for item in matches]
            return "GPU 已空闲", "，".join(labels[:8]) + ("…" if len(labels) > 8 else "")
        return "监控任务已停用", ""

    def _result_summary(self, tool: str, result: Any) -> str:
        if tool == "create_entry":
            return f"已创建条目《{result.get('title', '')}》。"
        if tool == "update_entry":
            return f"已更新条目《{result.get('title', '')}》。"
        if tool == "archive_entry":
            return f"已归档条目《{result.get('title', '')}》。"
        if tool == "restore_entry":
            return f"已恢复条目《{result.get('title', '')}》。"
        if tool == "batch_archive_entries":
            return f"已归档 {result.get('archived', 0)} 条记录。"
        if tool == "delete_entry_permanently":
            return f"已永久删除条目《{result.get('entry', {}).get('title', '')}》。"
        if tool == "empty_trash":
            return f"已永久删除回收站中的 {result.get('deleted', 0)} 条记录。"
        if tool in {"create_gpu_watch"}:
            return f"已创建后台任务：{result.get('title', '')}。"
        if tool == "set_agent_task_status":
            return f"任务状态已更新为 {result.get('status', '')}。"
        if tool == "list_entries":
            return f"检索到 {len(result)} 条记录。"
        if tool == "list_agent_tasks":
            return f"当前共有 {len(result)} 个 Agent 任务。"
        if tool == "get_gpu_status":
            return f"已查询 {result.get('summary', {}).get('servers', 0)} 个 GPU 端口。"
        if tool == "get_group_gpu_status":
            return "已读取 Group GPU 状态。"
        if tool == "update_preferences":
            return "偏好设置已更新。"
        if tool == "get_daybook_summary":
            return "已读取日程本统计摘要。"
        if tool == "generate_daily_review":
            return "已生成科研复盘。"
        if tool == "navigate_view":
            return f"已准备切换到 {result.get('view', '')} 页面。"
        if tool in {"export_daybook", "export_calendar"}:
            return "导出文件已准备好。"
        if tool == "request_notification_permission":
            return "已准备浏览器通知授权请求。"
        return f"{tool} 已执行。"

    def _compact_gpu_status(self, payload: JsonDict) -> JsonDict:
        return {
            "fetched_at": payload.get("fetched_at"),
            "summary": payload.get("summary", {}),
            "servers": [
                {
                    "port": server.get("port"),
                    "host": server.get("host"),
                    "ok": server.get("ok"),
                    "error": server.get("error"),
                    "gpus": [
                        {key: gpu.get(key) for key in ("index", "name", "memory_total_mib", "memory_used_mib", "utilization_gpu_pct", "process_count", "idle_default")}
                        for gpu in server.get("gpus", [])
                    ],
                }
                for server in payload.get("servers", [])
            ],
        }

