#!/usr/bin/env python3
"""Local-first Research Daybook.

Run:
    python app.py --open

The HTTP service delegates records, AI, files and monitors to the daybook package.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import mimetypes
import os
import re
import socket
import threading
import time
import uuid
import webbrowser
from contextlib import contextmanager
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, quote, unquote, urlparse

from daybook.config import (
    BASE_DIR,
    STATIC_DIR,
    DATA_DIR,
    ASSET_DIR,
    DB_PATH,
    ENTRY_TYPES,
    STATUSES,
    PRIORITIES,
    DEFAULT_SETTINGS,
    SCHEMA,
    load_env_file,
)
from daybook.time_utils import local_now
from daybook.monitors import host_keys, ie_files, ie_media, ie_office, ie_preview, ie_raster
from daybook.ai import provider, attachments, search as web_search_service
from daybook.backup import export_full_backup, restore_full_backup
from daybook.monitors.ie_gpu import GpuMonitor, parse_account_query, parse_ports_query
from daybook.monitors.ie_terminal import TerminalSessions
from daybook.ai.agent import AgentToolbox, ResearchAgentService
from daybook.monitors.group_gpu import GroupGpuMonitor


from daybook.db import connect, init_db, migrate_db
from daybook.entries import (
    parse_json_list,
    normalize_string_list,
    normalize_resources,
    normalize_entry_payload,
    row_to_entry,
    write_event,
    list_entries,
    create_entry,
    update_entry,
    archive_entry,
    restore_entry,
    batch_archive_entries,
    delete_entry,
    get_settings,
    update_settings,
    date_range,
    stats,
    save_asset,
)
from daybook.backup import export_data, import_data
from daybook.calendar_io import (
    ics_escape,
    ics_unescape,
    fold_ics_line,
    parse_entry_datetime,
    ics_datetime,
    entry_resources_text,
    export_calendar_ics,
    unfold_ics_lines,
    parse_ics_datetime,
    import_ics_data,
)
from daybook.notifications import show_native_notification
from daybook.ai.quick_actions import (
    parse_json_object,
    compact_entry_context,
    parse_local_datetime,
    local_capture_suggestion,
    local_daily_review,
    sort_entry_priority,
    local_record_answer,
    labels_for_backend,
    ai_suggest_capture,
    ai_daily_review,
    ai_ask_records,
)
from daybook.monitors.ie_delete_jobs import DirectoryDeleteJobs


GPU_MONITOR = GpuMonitor()
GROUP_GPU_MONITOR = GroupGpuMonitor()
IE_FILES = ie_files.FileWorkspace(GPU_MONITOR, GROUP_GPU_MONITOR)
IE_TERMINALS = TerminalSessions(IE_FILES)
IE_FILE_ACTIVITY = ie_files.FileActivity(DATA_DIR / "ie-files-activity.sqlite3")
IE_DELETE_JOBS = DirectoryDeleteJobs()


def now_iso() -> str:
    return local_now().isoformat()


def today_iso() -> str:
    return local_now().date().isoformat()


def read_body(handler):
    if handler.headers.get("Transfer-Encoding"):
        raise ValueError("不支持分块请求正文")
    length=int(handler.headers.get("Content-Length","0") or 0)
    if not 0 <= length <= 128*1024*1024:
        raise ValueError("请求正文超过 128 MiB 限制")
    if length == 0: return {}
    if handler.headers.get("Content-Type","").split(";")[0].strip().lower() != "application/json":
        raise ValueError("请求必须使用 application/json")
    data=handler.rfile.read(length)
    if len(data)!=length: raise ValueError("请求正文不完整")
    try: parsed=json.loads(data.decode("utf-8"))
    except (json.JSONDecodeError,UnicodeError) as exc: raise ValueError("Invalid JSON body") from exc
    if not isinstance(parsed,dict): raise ValueError("JSON body must be an object")
    return parsed


def ai_status() -> dict[str, Any]:
    settings = get_settings()
    configured = bool(os.environ.get("DEEPSEEK_API_KEY", "").strip())
    return {
        "configured": configured,
        "provider": "DeepSeek",
        "model": provider.model_name(),
        "baseUrl": os.environ.get("DEEPSEEK_BASE_URL") or settings.get("aiBaseUrl", "https://api.deepseek.com"),
        "features": ["general_chat","native_tools","streaming","vision","attachments","web_search","capture_suggestion","daily_review","record_qa"],
        "search": web_search_service.status(),
    }


def sanitize_provider_error(text: str) -> str:
    key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if key:
        text = text.replace(key, "[redacted]")
    return text[:800]


def call_deepseek(messages, temperature=0.2, json_mode=False):
    return provider.text_completion(messages,temperature,json_mode)


AGENT_SERVICE = ResearchAgentService(
    connect_factory=connect,
    llm=lambda messages, temperature, json_mode: call_deepseek(messages, temperature=temperature, json_mode=json_mode),
    toolbox=AgentToolbox(
        list_entries=list_entries,
        create_entry=create_entry,
        update_entry=update_entry,
        archive_entry=archive_entry,
        restore_entry=restore_entry,
        delete_entry=delete_entry,
        batch_archive_entries=batch_archive_entries,
        update_settings=update_settings,
        daybook_stats=stats,
        daily_review=ai_daily_review,
        gpu_config=GPU_MONITOR.public_config,
        gpu_status=GPU_MONITOR.status,
        group_status=GROUP_GPU_MONITOR.status,
        native_notify=show_native_notification,
    ),
    ai_configured=lambda: bool(os.environ.get("DEEPSEEK_API_KEY", "").strip()),
)


AGENT_SERVICE.provider = provider.completion


class DaybookHandler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(30)

    server_version = "ResearchDaybook/1.0"

    def log_message(self, fmt: str, *args: Any) -> None:
        if getattr(self, "path", "") == "/api/ie-files/terminal/io":
            return
        print(f"[{self.log_date_time_string()}] {self.address_string()} {fmt % args}")

    def send_json(self, data: Any, status: HTTPStatus = HTTPStatus.OK) -> None:
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_bytes(raw, "application/json; charset=utf-8", status)

    def send_error_json(self, status: HTTPStatus, message: str) -> None:
        self.send_json({"error": message, "status": status.value}, status)

    def send_bytes(
        self,
        raw: bytes,
        content_type: str = "application/octet-stream",
        status: HTTPStatus = HTTPStatus.OK,
        download_name: str = "",
        preview: tuple[str, int] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        if preview is not None:
            revision, pages = preview
            self.send_header("X-Preview-Rev", revision)
            self.send_header("X-Preview-Pages", str(pages))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'none'; sandbox")
        if download_name:
            self.send_header("Content-Disposition", f'attachment; filename="{download_name}"')
        try:
            self.end_headers()
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            # The browser can cancel an in-flight image or page by closing its tab.
            self.close_connection = True

    def serve_asset(self, path: str) -> None:
        asset_name = unquote(path.removeprefix("/api/assets/"))
        target = (ASSET_DIR / asset_name).resolve()
        if not target.is_relative_to(ASSET_DIR.resolve()):
            self.send_error_json(HTTPStatus.FORBIDDEN, "Forbidden")
            return
        if not target.exists() or not target.is_file():
            self.send_error_json(HTTPStatus.NOT_FOUND, "Asset not found")
            return
        mime, _ = mimetypes.guess_type(str(target))
        self.send_bytes(target.read_bytes(), mime or "application/octet-stream")

    def valid_local_request(self):
        host = self.headers.get("Host","")
        try:
            parsed = urlparse("http://"+host)
            if parsed.hostname not in {"localhost","127.0.0.1","::1"} or parsed.port != self.server.server_port:
                raise ValueError()
            origin = self.headers.get("Origin")
            if origin:
                source=urlparse(origin)
                if source.scheme!="http" or source.hostname not in {"localhost","127.0.0.1","::1"} or source.port!=self.server.server_port:
                    raise ValueError()
        except ValueError:
            self.send_error_json(HTTPStatus.FORBIDDEN,"只接受本机页面请求")
            return False
        return True

    def stream_chat(self,payload):
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type","text/event-stream; charset=utf-8")
        self.send_header("Cache-Control","no-store")
        self.send_header("Connection","close")
        self.end_headers()
        request_id=str(payload.get("requestId") or uuid.uuid4())
        payload={**payload,"requestId":request_id}
        def emit(kind,data):
            try:
                raw=("event: "+kind+"\ndata: "+json.dumps(data,ensure_ascii=False)+"\n\n").encode()
                self.wfile.write(raw); self.wfile.flush()
            except (BrokenPipeError,ConnectionResetError):
                AGENT_SERVICE.cancel_request(request_id)
                raise provider.GenerationStopped()
        try:
            result=AGENT_SERVICE.chat(payload,emit=emit)
            # Idempotent requests return a saved result without regenerating.
            if result.get("requestStatus") != "running":
                emit("result",result)
        except provider.GenerationStopped: pass
        except Exception as exc:
            try: emit("error",{"error":str(exc),"requestId":request_id})
            except provider.GenerationStopped: pass
        self.close_connection=True

    def file_workspace_request(self):
        if self.headers.get("Sec-Fetch-Site") in {"cross-site", "same-site"}:
            raise ie_files.FileWorkspaceError("远程文件仅供本机日程本页面使用。", HTTPStatus.FORBIDDEN)

    def stream_ie_file(self, files, relative):
        with files.open_file(relative) as (source, item):
            remaining = item["size"]
            if remaining is None or remaining < 0:
                raise ie_files.FileWorkspaceError("服务器未返回可下载的文件大小。", HTTPStatus.BAD_GATEWAY)
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(remaining))
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{quote(item['name'], safe='')}")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                while remaining:
                    block = source.read(min(remaining, ie_files.BUFFER_SIZE))
                    if not block:
                        break
                    self.wfile.write(block)
                    remaining -= len(block)
            except (OSError, EOFError):
                pass
            self.close_connection = True

    def get_ie_files(self, action, query):
        self.file_workspace_request()
        if action == "config":
            self.send_json(IE_FILES.options())
            return
        if action == "activate":
            key = self.headers.get("X-Preview-Intent", "")
            self.send_json({"ready": ie_raster.activate(key)})
            return
        if action not in {"roots", "list", "stat", "raster", "document", "preview", "view", "image", "search", "timeline", "download", "trash", "delete-jobs"}:
            self.send_error_json(HTTPStatus.NOT_FOUND, "Unknown file route")
            return
        account = query.get("account", [""])[0]
        port = query.get("port", [""])[0]
        relative = query.get("path", [""])[0]
        root = query.get("root", [""])[0]
        if action == "roots":
            self.send_json(IE_FILES.roots(account, port))
            return
        if action == "delete-jobs":
            self.send_json(IE_DELETE_JOBS.list(account, port, root))
            return
        if action == "timeline":
            _, _, number = IE_FILES.target(account, port)
            self.send_json(IE_FILE_ACTIVITY.recent(account, number, root, relative))
            return
        with IE_FILES.connect(account, port, root) as files:
            if action == "download":
                self.stream_ie_file(files, relative)
            elif action == "trash":
                files.require_writable()
                self.send_json(files.trash())
            elif action == "list":
                result = files.list(relative)
                files.reusable = not result["truncated"]
                self.send_json(result)
            elif action == "stat":
                try:
                    _, attrs = files.resolve(relative)
                except FileNotFoundError:
                    self.send_json({"exists": False})
                else:
                    self.send_json({"exists": True, "item": ie_files.entry(relative, attrs)})
            elif action == "document":
                result = files.document(relative, quick_table=query.get("sample") == ["1"])
                files.reusable = True
                self.send_json(result)
            elif action == "raster":
                if self.headers.get("X-Preview-Mode") not in {"open", "prepare"}:
                    raise ValueError("请从远程文件页面打开图片。")
                files.reusable = True
                ie_raster.send(self, files, relative, self.headers["X-Preview-Mode"] == "prepare")
            elif action in {"view", "image"}:
                files.reusable = True
                self.remote_preview(files, relative, (account, port, files.root), query, action)
            elif action == "search":
                self.send_json(files.search(relative, query.get("q", [""])[0],
                                            query.get("content", [""])[0] == "1", query.get("hidden", [""])[0] == "1"))
            else:
                self.send_json(files.preview(relative))

    def remote_preview(self, files, path, scope, query, action):
        ext = Path(path).suffix.lower()
        if action == "image" and ext not in ie_media.IMAGE_TYPES:
            raise ValueError("请选择图片文件。")
        if ext not in ie_media.IMAGE_TYPES | {".pdf", ".xlsx", ".docx", ".ipynb"}:
            raise ValueError("请下载原文件查看。")
        page = query.get("page", ["1"])[0]
        if ext == ".pdf" and not re.fullmatch(r"[1-9][0-9]{0,6}", page):
            raise ValueError("请输入有效的 PDF 页码。")
        with files.open_file(path) as (source, item):
            if (item["size"] or 0) > ie_preview.VIEW_LIMIT:
                raise ie_files.FileWorkspaceError("文件超过 32 MiB，请下载原文件查看。", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
            if ext == ".pdf":
                raw = ie_preview.pdf_bytes(source, item, scope, query.get("rev", [""])[0])
            else:
                raw = ie_preview.read_bounded(source, item)

        rev = item["rev"]
        if ext in {".docx", ".xlsx"}:
            self.send_json({"item": item, "preview": ie_office.parse_office(raw, ext)})
        elif ext == ".ipynb":
            if len(raw) <= ie_files.EDIT_LIMIT:
                self.send_json(files.text_document(item, raw))
            else:
                # Avoid escaping a multi-megabyte JSON document inside another JSON string.
                self.send_bytes(raw, download_name="notebook.ipynb", preview=(rev, 0))
        elif ext == ".pdf":
            png, count = ie_media.pdf_page(raw, int(page))
            self.send_bytes(png, "image/png", preview=(rev, count))
        else:
            image, mime = ie_media.image_bytes(raw, ext)
            if ext == ".svg":
                # Only the viewer turns these bytes into an isolated <img> data URL.
                self.send_bytes(image, download_name="preview.svg", preview=(rev, 0))
            else:
                self.send_bytes(image, mime, preview=(rev, 0))

    def post_ie_files(self, action):
        self.file_workspace_request()
        limit = ie_files.EDIT_LIMIT * 6 + 16 * 1024 if action == "save" else 4 * 48 * 1024
        length = self.headers.get("Content-Length", "")
        if not re.fullmatch(r"[0-9]{1,8}", length) or int(length) > limit:
            self.close_connection = True
            raise ie_files.FileWorkspaceError("文件操作请求过大。", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
        payload = read_body(self)
        if action == "delete-jobs":
            self.send_json(IE_DELETE_JOBS.start(IE_FILES, IE_FILE_ACTIVITY, payload), HTTPStatus.ACCEPTED)
        elif action == "terminal/open":
            self.send_json(IE_TERMINALS.open(payload), HTTPStatus.CREATED)
        elif action == "terminal/io":
            self.send_json(IE_TERMINALS.io(payload))
        elif action == "terminal/close":
            IE_TERMINALS.close(payload.get("session"))
            self.send_json({"closed": True})
        elif action in {"operations", "save"}:
            account, port = payload.get("account"), payload.get("port")
            event = "save" if action == "save" else payload.get("action")
            if not payload.get("root"):
                raise ie_files.FileWorkspaceError("请先确认当前账号目录并重新打开项目。")
            deadline = time.monotonic() + ie_files.SINGLE_DELETE_SECONDS if event == "delete" and payload.get("kind") == "file" else None
            with IE_FILES.connect(account, port, payload.get("root"), deadline=deadline) as files:
                files.require_writable()
                with IE_FILES.changing(files.root, event, payload):
                    result = files.save(payload.get("path"), payload.get("version"), payload.get("text")) if action == "save" else files.change(payload, deadline=deadline)
            item = result["item"] if event == "save" else result
            origin = payload.get("path") if event in {"rename", "copy", "move"} else ""
            if event == "delete":
                try:
                    self.send_json(result)
                finally:
                    IE_FILE_ACTIVITY.record(account, int(port), files.root, item, event)
                return
            IE_FILE_ACTIVITY.record(account, int(port), files.root, item, event, origin)
            self.send_json(result)
        else:
            self.send_error_json(HTTPStatus.NOT_FOUND, "Unknown file route")

    def upload_ie_file(self, query):
        self.file_workspace_request()
        self.close_connection = True
        lengths = self.headers.get_all("Content-Length") or []
        if (self.headers.get("Transfer-Encoding") or len(lengths) != 1
                or not re.fullmatch(r"[0-9]{1,12}", lengths[0])
                or self.headers.get_content_type() != "application/octet-stream"):
            raise ie_files.FileWorkspaceError("上传请求缺少有效的文件长度或类型。")
        length = int(lengths[0])
        if length > ie_files.UPLOAD_LIMIT:
            raise ie_files.FileWorkspaceError("单个文件最多上传 128 MiB。", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
        account, port = query.get("account", [""])[0], query.get("port", [""])[0]
        path, name = query.get("path", [""])[0], query.get("name", [""])[0]
        if not query.get("root", [""])[0]:
            raise ie_files.FileWorkspaceError("请先选择上传的存储位置。")
        with IE_FILES.connect(account, port, query.get("root", [""])[0]) as files:
            files.require_writable()
            with IE_FILES.changing(files.root, "upload", {"path": path, "name": name}):
                result = files.upload(path, name, length, self.rfile)
            IE_FILE_ACTIVITY.record(account, int(port), files.root, result, "upload")
            self.send_json(result, HTTPStatus.CREATED)

    def do_GET(self) -> None:
        if not self.valid_local_request(): return
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        path = unquote(parsed.path)

        try:
            if path == "/api/health":
                self.send_json({
                    "ok": True,
                    "now": now_iso(),
                    "db": str(DB_PATH),
                    "application": "research-daybook",
                    "projectRoot": str(BASE_DIR),
                    "database": str(DB_PATH.resolve()),
                    "pid": os.getpid(),
                    "agentRunner": AGENT_SERVICE.running,
                })
            elif path == "/api/entries":
                self.send_json({"entries": list_entries(query)})
            elif path == "/api/stats":
                self.send_json(stats(int(query.get("days", ["14"])[0] or 14)))
            elif path == "/api/settings":
                self.send_json(get_settings())
            elif path == "/api/export":
                self.send_json(export_data())
            elif path == "/api/backup.zip":
                self.send_bytes(export_full_backup(),"application/zip",download_name="research-daybook-backup.zip")
            elif path == "/api/reminders":
                with connect() as conn:
                    rows=conn.execute("SELECT * FROM entries WHERE archived=0 AND remind_at IS NOT NULL AND status NOT IN (\'done\',\'solved\',\'paused\') AND julianday(remind_at)<=julianday(?) ORDER BY julianday(remind_at)",((local_now()+dt.timedelta(minutes=min(10080,max(0,int((query.get("lead") or ["0"])[0]))))).isoformat(),)).fetchall()
                self.send_json({"entries":[row_to_entry(r) for r in rows]})
            elif path == "/api/calendar.ics":
                self.send_bytes(export_calendar_ics(), "text/calendar; charset=utf-8", download_name="research-daybook.ics")
            elif path == "/api/ai/status":
                self.send_json(ai_status())
            elif path == "/api/agent/status":
                self.send_json(AGENT_SERVICE.status())
            elif path == "/api/agent/conversations":
                self.send_json({"conversations": AGENT_SERVICE.list_conversations(int((query.get("limit") or ["30"])[0]), int((query.get("offset") or ["0"])[0]), (query.get("search") or [""])[0])})
            elif match := re.fullmatch(r"/api/agent/conversations/([^/]+)", path):
                self.send_json(AGENT_SERVICE.conversation(match.group(1),int((query.get("before") or ["0"])[0])))
            elif path == "/api/agent/tasks":
                status = (query.get("status") or [""])[0].strip()
                self.send_json({"tasks": AGENT_SERVICE.list_tasks(status=status)})
            elif path == "/api/agent/events":
                after = int((query.get("after") or ["0"])[0] or 0)
                self.send_json({"events": AGENT_SERVICE.list_events(after=after)})
            elif path == "/api/group-gpu/config":
                self.send_json(GROUP_GPU_MONITOR.public_config())
            elif path == "/api/group-gpu/status":
                self.send_json(GROUP_GPU_MONITOR.status(force=(query.get("force") or [""])[0].lower() in {"1", "true", "yes"}))
            elif path.startswith("/api/ie-files/"):
                self.get_ie_files(path.removeprefix("/api/ie-files/"), query)
            elif path == "/api/gpu/host-keys":
                self.send_json({"pending":host_keys.pending()})
            elif path == "/api/gpu/config":
                self.send_json(GPU_MONITOR.public_config())
            elif path == "/api/gpu/status":
                self.send_json(GPU_MONITOR.status(parse_account_query(query), parse_ports_query(query)))
            elif match := re.fullmatch(r"/api/agent/uploads/([^/]+)/file",path):
                upload=attachments.row(match.group(1)); target=attachments.safe_path(upload["path"])
                self.send_bytes(target.read_bytes(),mimetypes.guess_type(upload["name"])[0] or "application/octet-stream")
            elif match := re.fullmatch(r"/api/agent/requests/([^/]+)",path):
                with connect() as conn: row=conn.execute("SELECT * FROM agent_requests WHERE id=?",(match.group(1),)).fetchone()
                if not row: raise ValueError("请求不存在")
                self.send_json(AGENT_SERVICE._request_response(row))
            elif path.startswith("/api/assets/"):
                self.serve_asset(path)
            elif path.startswith("/api/"):
                self.send_error_json(HTTPStatus.NOT_FOUND, "Unknown API route")
            else:
                self.serve_static(path)
        except ie_files.FileWorkspaceError as exc:
            self.send_error_json(exc.status, str(exc))
        except ValueError as exc:
            self.send_error_json(HTTPStatus.BAD_REQUEST, str(exc))
        except RuntimeError as exc:
            self.send_error_json(HTTPStatus.SERVICE_UNAVAILABLE, str(exc))
        except Exception as exc:  # Keep the local server usable and surface enough context.
            self.send_error_json(HTTPStatus.INTERNAL_SERVER_ERROR, str(exc))

    def do_POST(self) -> None:
        if not self.valid_local_request(): return
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        try:
            if path == "/api/ie-files/upload":
                self.upload_ie_file(parse_qs(parsed.query))
                return
            if path.startswith("/api/ie-files/"):
                self.post_ie_files(path.removeprefix("/api/ie-files/"))
                return
            payload = read_body(self)
            if path == "/api/group-gpu/entry":
                self.file_workspace_request()
                self.send_json(GROUP_GPU_MONITOR.select_entry(payload.get("alias")))
            elif path == "/api/group-gpu/connect":
                secret = payload.pop("passphrase", "")
                try:
                    self.send_json(GROUP_GPU_MONITOR.unlock(secret, bool(payload.get("remember", True))))
                finally:
                    del secret
            elif path == "/api/group-gpu/forget":
                GROUP_GPU_MONITOR.connection.close(forget=True)
                self.send_json({"ok": True})
            elif path == "/api/entries":
                self.send_json(create_entry(payload), HTTPStatus.CREATED)
            elif path == "/api/entries/batch-archive":
                entry_ids = payload.get("ids", [])
                if not isinstance(entry_ids, list):
                    raise ValueError("ids must be a list")
                self.send_json(batch_archive_entries(entry_ids))
            elif path == "/api/backup/restore":
                self.send_json(restore_full_backup(payload))
            elif path == "/api/import":
                self.send_json(import_data(payload), HTTPStatus.CREATED)
            elif path == "/api/import-ics":
                self.send_json(import_ics_data(payload), HTTPStatus.CREATED)
            elif path == "/api/assets":
                self.send_json(save_asset(payload), HTTPStatus.CREATED)
            elif path == "/api/ai/suggest":
                self.send_json(ai_suggest_capture(payload))
            elif path == "/api/ai/review":
                self.send_json(ai_daily_review(payload))
            elif path == "/api/ai/ask":
                self.send_json(ai_ask_records(payload))
            elif path == "/api/gpu/host-keys/approve":
                self.send_json(host_keys.approve(str(payload.get("host") or ""),str(payload.get("fingerprint") or "")))
            elif path == "/api/agent/uploads":
                self.send_json(attachments.upload(payload),HTTPStatus.CREATED)
            elif path == "/api/agent/chat/stream":
                self.stream_chat(payload)
            elif match := re.fullmatch(r"/api/agent/requests/([^/]+)/cancel",path):
                self.send_json(AGENT_SERVICE.cancel_request(match.group(1)))
            elif match := re.fullmatch(r"/api/agent/actions/(\d+)/cancel",path):
                self.send_json(AGENT_SERVICE.cancel_action(int(match.group(1))))
            elif path == "/api/agent/chat":
                self.send_json(AGENT_SERVICE.chat(payload))
            elif match := re.fullmatch(r"/api/agent/actions/(\d+)/confirm", path):
                self.send_json(AGENT_SERVICE.confirm_action(int(match.group(1))))
            elif match := re.fullmatch(r"/api/agent/tasks/([^/]+)/(pause|resume|cancel)", path):
                status = {"pause": "paused", "resume": "active", "cancel": "cancelled"}[match.group(2)]
                self.send_json(AGENT_SERVICE.set_task_status(match.group(1), status))
            elif match := re.fullmatch(r"/api/agent/events/(\d+)/ack", path):
                self.send_json(AGENT_SERVICE.acknowledge_event(int(match.group(1))))
            else:
                self.send_error_json(HTTPStatus.NOT_FOUND, "Unknown API route")
        except ie_files.FileWorkspaceError as exc:
            self.send_error_json(exc.status, str(exc))
        except ValueError as exc:
            self.send_error_json(HTTPStatus.BAD_REQUEST, str(exc))
        except KeyError as exc:
            self.send_error_json(HTTPStatus.NOT_FOUND, str(exc))
        except RuntimeError as exc:
            self.send_error_json(HTTPStatus.SERVICE_UNAVAILABLE, str(exc))
        except Exception as exc:
            self.send_error_json(HTTPStatus.INTERNAL_SERVER_ERROR, str(exc))

    def do_PATCH(self) -> None:
        if not self.valid_local_request(): return
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        try:
            payload = read_body(self)
            match = re.fullmatch(r"/api/entries/([^/]+)", path)
            if match:
                self.send_json(update_entry(match.group(1), payload))
            elif match := re.fullmatch(r"/api/agent/conversations/([^/]+)", path):
                self.send_json(AGENT_SERVICE.rename_conversation(match.group(1), str(payload.get("title") or "")))
            elif path == "/api/settings":
                self.send_json(update_settings(payload))
            else:
                self.send_error_json(HTTPStatus.NOT_FOUND, "Unknown API route")
        except ValueError as exc:
            self.send_error_json(HTTPStatus.BAD_REQUEST, str(exc))
        except KeyError as exc:
            self.send_error_json(HTTPStatus.NOT_FOUND, str(exc))
        except RuntimeError as exc:
            self.send_error_json(HTTPStatus.SERVICE_UNAVAILABLE, str(exc))
        except Exception as exc:
            self.send_error_json(HTTPStatus.INTERNAL_SERVER_ERROR, str(exc))

    def do_DELETE(self) -> None:
        if not self.valid_local_request(): return
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        try:
            match = re.fullmatch(r"/api/entries/([^/]+)", path)
            if match:
                if parse_qs(parsed.query).get("hard", ["false"])[0].lower() == "true":
                    self.send_json(delete_entry(match.group(1)))
                else:
                    self.send_json(archive_entry(match.group(1)))
            else:
                self.send_error_json(HTTPStatus.NOT_FOUND, "Unknown API route")
        except KeyError as exc:
            self.send_error_json(HTTPStatus.NOT_FOUND, str(exc))
        except Exception as exc:
            self.send_error_json(HTTPStatus.INTERNAL_SERVER_ERROR, str(exc))

    def serve_static(self, path: str) -> None:
        if path in {"/", ""}:
            target = STATIC_DIR / "index.html"
        else:
            target = (STATIC_DIR / path.lstrip("/")).resolve()
            if not target.is_relative_to(STATIC_DIR.resolve()):
                self.send_error_json(HTTPStatus.FORBIDDEN, "Forbidden")
                return
            if not target.exists() and not target.suffix:
                target = STATIC_DIR / "index.html"

        if not target.exists() or not target.is_file():
            self.send_error_json(HTTPStatus.NOT_FOUND, "File not found")
            return

        mime, _ = mimetypes.guess_type(str(target))
        if target.suffix == ".js":
            mime = "text/javascript"
        raw = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)


def pending_file_writes() -> bool:
    with IE_FILES.guard:
        if IE_FILES.active_paths:
            return True
    with IE_DELETE_JOBS.lock:
        return any(job["phase"] not in {"complete", "failed"} for job in IE_DELETE_JOBS.jobs.values())


class LocalServer(ThreadingHTTPServer):
    def server_bind(self):
        # A second launch must fail before it can touch the active agent's state.
        if os.name == "nt":
            self.allow_reuse_address = False
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


@contextmanager
def running_server(host: str, port: int):
    with LocalServer((host, port), DaybookHandler) as server:
        init_db()
        AGENT_SERVICE.start()
        try:
            GROUP_GPU_MONITOR.start()
            print(f"Research Daybook is running at http://{host}:{server.server_port}")
            print(f"SQLite database: {DB_PATH}")
            yield server
        finally:
            with IE_TERMINALS.lock:
                sessions = list(IE_TERMINALS.sessions)
            for key in sessions:
                IE_TERMINALS.close(key)
            GROUP_GPU_MONITOR.stop()
            AGENT_SERVICE.stop()


def main() -> None:
    global DB_PATH
    parser = argparse.ArgumentParser(description="Run the local Research Daybook app.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=int(os.environ.get("DAYBOOK_PORT", "8765")))
    parser.add_argument("--db", default="", help="Optional SQLite database path.")
    parser.add_argument("--open", action="store_true", help="Open the app in your default browser.")
    args = parser.parse_args()

    if args.db:
        DB_PATH = Path(args.db).expanduser()
    if args.host not in {"127.0.0.1","localhost","::1"}:
        parser.error("当前仅支持本机访问；请使用 127.0.0.1")
    with running_server(args.host, args.port) as server:
        if args.open:
            url = f"http://{args.host}:{server.server_port}"
            threading.Timer(0.4, lambda: webbrowser.open(url)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nStopping Research Daybook.")


if __name__ == "__main__":
    main()
