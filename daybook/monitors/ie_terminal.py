"""Interactive SSH sessions for the local file workspace."""

import base64
import secrets
import shlex
import threading
import time
from contextlib import suppress
from dataclasses import dataclass, field
from http import HTTPStatus

from daybook.monitors import ie_gpu
from daybook.monitors.ie_files import GROUP_PREFIX, FileWorkspaceError, translate_remote_errors


IDLE_SECONDS = 180
MAX_SESSIONS = 3
MAX_INPUT = 48 * 1024
MAX_OUTPUT = 64 * 1024


@dataclass
class Session:
    ssh: object
    channel: object
    size: tuple[int, int]
    last_seen: float = field(default_factory=time.monotonic)
    lock: object = field(default_factory=threading.Lock)


def dimensions(payload):
    cols, rows = payload.get("cols"), payload.get("rows")
    if type(cols) is not int or type(rows) is not int or not (10 <= cols <= 500 and 3 <= rows <= 150):
        raise FileWorkspaceError("终端行列数无效。")
    return cols, rows


class TerminalSessions:
    def __init__(self, workspace):
        self.workspace = workspace
        self.sessions = {}
        self.lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(MAX_SESSIONS)
        self.reaper_started = False

    def open(self, payload):
        cols, rows = dimensions(payload)
        config, account, port = self.workspace.target(payload.get("account"), payload.get("port"))
        directory = payload.get("directory")
        cwd = None
        group = account.id.startswith(GROUP_PREFIX)
        if group and not payload.get("root"):
            raise FileWorkspaceError("请先打开 Group GPU 的个人主目录。")
        if group or directory is not None:
            with self.workspace.connect(account.id, port, payload.get("root")) as files:
                files.require_writable()
                cwd, _ = files.resolve(directory if directory is not None else "", "directory")
        if not self.slots.acquire(blocking=False):
            raise FileWorkspaceError("已达到本机终端会话上限。请先关闭一个终端。", HTTPStatus.SERVICE_UNAVAILABLE)
        ssh = None
        try:
            with translate_remote_errors():
                ssh = (self.workspace.group_login(config, terminal=True) if group else
                       ie_gpu.connect_ssh(config, account, port, self.workspace.monitor.connect_timeout))
                if group or cwd is None:
                    shell = ssh.invoke_shell(term="xterm-256color", width=cols, height=rows)
                    if group and directory:
                        # The gateway only supports an interactive login shell or lab commands.
                        shell.settimeout(15)
                        shell.sendall(("cd -- " + shlex.quote(cwd) + "\n").encode("utf-8"))
                else:
                    shell = ssh.get_transport().open_session(timeout=15)
                    shell.get_pty(term="xterm-256color", width=cols, height=rows)
                    shell.exec_command(f'cd {shlex.quote(cwd)} && exec "${{SHELL:-/bin/sh}}" -i')
                shell.settimeout(15)
            key = secrets.token_urlsafe(24)
            with self.lock:
                self.sessions[key] = Session(ssh, shell, (cols, rows))
                if not self.reaper_started:
                    threading.Thread(target=self.reap, name="ie-terminal-reaper", daemon=True).start()
                    self.reaper_started = True
            return {"session": key}
        except Exception:
            if ssh is not None:
                ssh.close()
            self.slots.release()
            raise

    def reap(self):
        while True:
            time.sleep(30)
            with self.lock:
                expired = [key for key, session in self.sessions.items()
                           if time.monotonic() - session.last_seen > IDLE_SECONDS]
            for key in expired:
                self.close(key, expired=True)

    def close(self, key, expired=False):
        if not isinstance(key, str):
            raise FileWorkspaceError("终端会话无效。")
        with self.lock:
            session = self.sessions.get(key)
            if session is None or (expired and time.monotonic() - session.last_seen <= IDLE_SECONDS):
                return
            self.sessions.pop(key)
        try:
            with suppress(OSError, EOFError, ie_gpu.paramiko.SSHException):
                session.ssh.close()
        finally:
            self.slots.release()

    def io(self, payload):
        key = payload.get("session")
        data = payload.get("input", "")
        if not isinstance(key, str) or not isinstance(data, str) or len(data) > MAX_INPUT:
            raise FileWorkspaceError("终端请求无效。")
        encoded = data.encode("utf-8")
        if len(encoded) > MAX_INPUT:
            raise FileWorkspaceError("单次终端输入过长。")
        size = dimensions(payload)
        with self.lock:
            session = self.sessions.get(key)
            if session is None:
                raise FileWorkspaceError("终端会话已断开，请重新连接。", HTTPStatus.GONE)
            session.last_seen = time.monotonic()

        try:
            with session.lock, translate_remote_errors():
                channel = session.channel
                if not channel.closed:
                    if size != session.size:
                        channel.resize_pty(width=size[0], height=size[1])
                        session.size = size
                    if encoded:
                        channel.sendall(encoded)
                output = bytearray()
                while channel.recv_ready() and len(output) < MAX_OUTPUT:
                    chunk = channel.recv(MAX_OUTPUT - len(output))
                    if not chunk:
                        break
                    output.extend(chunk)
                closed = channel.closed and not channel.recv_ready()
        except FileWorkspaceError:
            self.close(key)
            raise
        if closed:
            self.close(key)
        return {"data": base64.b64encode(output).decode("ascii"), "closed": closed}
