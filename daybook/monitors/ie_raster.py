"""Read-only raster delivery. Only a confirmed click may start a remote thumbnail."""
from __future__ import annotations

import json
import secrets
import select
import shlex
import socket
import stat
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from daybook.monitors import ie_files, ie_media, ie_preview

HINT_BYTES = 64 * 1024
THUMB_MIN = 384 * 1024
THUMB_MAX = 240 * 1024
RASTER_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
_intents = {}
_guard = threading.Lock()
_workers = threading.BoundedSemaphore(2)


@contextmanager
def intent():
    """One speculative read at a time. A click can always start a normal read."""
    key = secrets.token_urlsafe(24)
    event = threading.Event()
    with _guard:
        if _intents:
            key = None
        else:
            _intents[key] = event
    try:
        yield key, event
    finally:
        with _guard:
            _intents.pop(key, None)


def activate(key):
    with _guard:
        event = _intents.get(key)
        if event:
            event.set()
        return event is not None


def connected(connection):
    try:
        ready, _, _ = select.select([connection], [], [], 0)
        return not ready or bool(connection.recv(1, socket.MSG_PEEK))
    except (OSError, ValueError):
        return False


def thumbnail(files, item):
    """Best effort, on department hosts only. No shell interpolation of user paths."""
    if files.ssh is None or item["size"] < THUMB_MIN or not _workers.acquire(blocking=False):
        return b""
    try:
        program = Path(__file__).with_name("ie_thumbnail_worker.py").read_bytes()
        bootstrap = f'import sys; exec(compile(sys.stdin.buffer.read({len(program)}), "<preview>", "exec"))'
        command = "python3 -IB -c " + shlex.quote(bootstrap)
        fields = {k: item[k] for k in ("path", "size", "modified", "uid", "gid")}
        fields.update(root=files.root, mode=stat.S_IFREG | int(item["mode"], 8))
        payload = program + (json.dumps(fields, ensure_ascii=True) + "\n").encode("ascii")
        with files.ssh.get_transport().open_session(timeout=1.5) as channel:
            with ie_files.ssh_deadline(channel, time.monotonic() + 2.5):
                channel.settimeout(2.5)
                channel.exec_command(command)
                channel.sendall(payload)
                channel.shutdown_write()
                with channel.makefile("rb") as stdout:
                    data = stdout.read(THUMB_MAX + 1)
                if not data or len(data) > THUMB_MAX or not data.startswith(b"\xff\xd8"):
                    return b""
                return ie_media.image_bytes(data, ".jpg")[0]
    except (OSError, EOFError, ValueError, TypeError, AttributeError, ie_files.ie_gpu.paramiko.SSHException):
        return b""
    finally:
        _workers.release()


def send(handler, files, path, warm):
    """Send a length-prefixed JPEG (or zero), then stream the original in this same request."""
    ext = Path(path).suffix.lower()
    if ext not in RASTER_TYPES:
        raise ValueError("请选择 PNG、JPEG 或 WebP 图片。")
    with files.open_file(path) as (source, item):
        size = item["size"]
        if not size or size < 0 or size > ie_preview.VIEW_LIMIT:
            raise ValueError("图片为空或超过 32 MiB，请下载查看。")
        if not connected(handler.connection):
            return
        prefix = b""
        if warm:
            with intent() as (key, event):
                if not key:
                    handler.send_json({"retry": True})
                    return
                if not headers(handler, item, ext, key):
                    return
                try:
                    if size > 32 * 1024:
                        source.prefetch(file_size=min(size, HINT_BYTES))
                    prefix = source.read(min(size, HINT_BYTES))
                    until = time.monotonic() + 3
                    while not event.wait(.08):
                        if time.monotonic() >= until or not connected(handler.connection):
                            return
                except (OSError, EOFError, ie_files.ie_gpu.paramiko.SSHException):
                    files.reusable = False
                    return
        if not connected(handler.connection):
            return
        if not warm and not headers(handler, item, ext, ""):
            return
        try:
            thumb = thumbnail(files, item)
            handler.wfile.write(len(thumb).to_bytes(4, "big") + thumb)
            if prefix:
                handler.wfile.write(prefix)
            # A provisional image is never treated as a validated original.
            raw = ie_preview.read_bounded(source, item, prefix=prefix, progress=handler.wfile.write)
            ie_media.image_bytes(raw, ext)
            handler.wfile.write(b"OK")
        except (OSError, EOFError, ValueError, ie_files.ie_gpu.paramiko.SSHException):
            files.reusable = False
            # Headers have already gone out. The client detects a short body.
            handler.close_connection = True


def headers(handler, item, ext, key):
    handler.send_response(200)
    handler.send_header("Content-Type", "application/octet-stream")
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.send_header("Content-Disposition", 'attachment; filename="preview.bin"')
    handler.send_header("X-Preview-Bytes", str(item["size"]))
    handler.send_header("X-Preview-Type", RASTER_TYPES[ext])
    handler.send_header("X-Preview-Rev", item["rev"])
    if key:
        handler.send_header("X-Preview-Intent", key)
    handler.send_header("Connection", "close")
    handler.close_connection = True
    try:
        handler.end_headers()
    except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
        return False
    return True
