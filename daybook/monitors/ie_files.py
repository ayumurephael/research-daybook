"""SFTP file management for department hosts and the Group GPU login sandbox."""

from __future__ import annotations

import datetime as dt
import errno
import hashlib
import json
import os
import posixpath
import re
import shlex
import sqlite3
import stat
import threading
import time
import uuid
from contextlib import closing, contextmanager, nullcontext, suppress
from http import HTTPStatus
from pathlib import Path

from daybook.monitors import host_keys, ie_gpu, ie_preview


GROUP_PREFIX = "group:"
TRASH = ".research-daybook-trash"
UPLOAD_PREFIX = ".daybook-upload-"
PREVIEW_LIMIT = 192 * 1024
EDIT_LIMIT = 1024 * 1024
UPLOAD_LIMIT = 128 * 1024 * 1024
LIST_LIMIT = 4000
COPY_LIMIT = 512 * 1024 * 1024
TRASH_LIMIT = 200
BUFFER_SIZE = 64 * 1024
SINGLE_DELETE_SECONDS = 15
SSH_IDLE_SECONDS = 90
ROOTS_CONFIG = Path(__file__).resolve().parents[2] / "data" / "ie-file-roots.json"


class FileWorkspaceError(RuntimeError):
    def __init__(self, message, status=HTTPStatus.BAD_REQUEST):
        super().__init__(message)
        self.status = status


def path_parts(path):
    if not isinstance(path, str) or len(path) > 4096:
        raise FileWorkspaceError("文件路径无效。")
    parts = path.split("/") if path else []
    if any(not part or part in {".", ".."} or any(ord(ch) < 32 or ord(ch) == 127 for ch in part)
           for part in parts):
        raise FileWorkspaceError("请选择账号目录内的有效路径。")
    if parts and (parts[0] == TRASH or any(part.startswith(UPLOAD_PREFIX) for part in parts)):
        raise FileWorkspaceError("请从文件页的远程回收站管理这些文件。", HTTPStatus.FORBIDDEN)
    return parts


def filename(value):
    if not isinstance(value, str) or not value.strip() or "/" in value or len(value.encode("utf-8")) > 255:
        raise FileWorkspaceError("请输入有效名称，最多 255 个 UTF-8 字节。")
    path_parts(value)
    return value


def valid_root(path):
    """Accept canonical absolute directory names, never the filesystem root."""
    return (isinstance(path, str) and 1 < len(path) <= 4096 and path.startswith("/")
            and all(part and part not in {".", "..", TRASH} and not part.startswith(UPLOAD_PREFIX)
                    for part in path[1:].split("/"))
            and not any(ord(ch) < 32 or ord(ch) == 127 for ch in path))


def extra_roots(username, port):
    try:
        config = json.loads(ROOTS_CONFIG.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as exc:
        raise FileWorkspaceError("无法读取 data/ie-file-roots.json，请检查文件和 JSON 格式。") from exc
    options = config.get(username, {}) if isinstance(config, dict) else None
    if not isinstance(options, dict):
        raise FileWorkspaceError("请按账号和 SSH 端口配置 data/ie-file-roots.json。")
    paths = []
    for key in ("*", str(port)):
        values = options.get(key, [])
        if not isinstance(values, list):
            raise FileWorkspaceError("额外目录应为路径数组，请核对 data/ie-file-roots.json。")
        for value in values:
            path = value.rstrip("/") if isinstance(value, str) else ""
            if not valid_root(path):
                raise FileWorkspaceError("额外目录需要有效的绝对路径，不可使用 / 或相对路径。")
            paths.append(path)
    return paths


def root_candidates(client, account, port):
    """Only local configuration and the authenticated login can grant a root."""
    roots = {}
    login = client.normalize(".")
    if valid_root(login) and posixpath.basename(login) == account.username:
        roots[login] = "主目录"
    home = account.home.rstrip("/")
    if valid_root(home):
        roots.setdefault(home, "配置目录" if roots else "主目录")
    data = f"/data1/{account.username}"
    if valid_root(data):
        roots.setdefault(data, "数据盘")
    for path in extra_roots(account.username, port):
        roots.setdefault(path, "扩展目录")
    return roots


def group_roots(client, username):
    """Trust the authenticated sandbox home, never the shared SSH login name."""
    home = client.normalize(".")
    users, name = posixpath.split(home)
    base, folder = posixpath.split(users)
    if (not valid_root(home) or folder != "users" or not valid_root(base)
            or (username and name != username)):
        raise FileWorkspaceError("Group GPU 登录目录与个人沙箱不符，请核对账号和密钥。", HTTPStatus.FORBIDDEN)
    return {home: "主目录", posixpath.join(base, "shared"): "组内共享",
            posixpath.join(base, "public"): "成员共享"}


def kind(attrs):
    mode = attrs.st_mode or 0
    if stat.S_ISDIR(mode):
        return "directory"
    if stat.S_ISREG(mode):
        return "file"
    if stat.S_ISLNK(mode):
        return "link"
    return "other"


def entry(path, attrs):
    identity = (path, attrs.st_mode, attrs.st_size, attrs.st_mtime, attrs.st_uid, attrs.st_gid)
    return {
        "path": path, "name": posixpath.basename(path), "kind": kind(attrs),
        "size": attrs.st_size, "modified": attrs.st_mtime, "accessed": attrs.st_atime,
        "uid": attrs.st_uid, "gid": attrs.st_gid,
        "permissions": stat.filemode(attrs.st_mode) if attrs.st_mode is not None else None,
        "mode": f"{stat.S_IMODE(attrs.st_mode):04o}" if attrs.st_mode is not None else None,
        "rev": hashlib.sha256(repr(identity).encode("utf-8")).hexdigest()[:24],
    }


@contextmanager
def translate_remote_errors():
    try:
        yield
    except host_keys.HostKeyApprovalNeeded as exc:
        raise FileWorkspaceError(
            "这个入口尚未验证 SSH 主机指纹。请前往 THU 工业工程系 GPU 核对指纹后再试。",
            HTTPStatus.PRECONDITION_REQUIRED,
        ) from exc
    except ie_gpu.paramiko.AuthenticationException as exc:
        raise FileWorkspaceError("此账号无法通过这个入口登录，请检查 THU IE GPU 的账号配置。", HTTPStatus.BAD_GATEWAY) from exc
    except ie_gpu.paramiko.BadHostKeyException as exc:
        raise FileWorkspaceError("SSH 主机指纹发生变化，请先向管理员核对。", HTTPStatus.BAD_GATEWAY) from exc
    except TimeoutError as exc:
        raise FileWorkspaceError("连接超时。请检查 VPN 或稍后重试。", HTTPStatus.GATEWAY_TIMEOUT) from exc
    except OSError as exc:
        messages = {
            errno.ENOENT: (HTTPStatus.NOT_FOUND, "文件或目录已不存在，请刷新后重试。"),
            errno.EACCES: (HTTPStatus.FORBIDDEN, "当前账号对该路径没有操作权限。"),
            errno.EPERM: (HTTPStatus.FORBIDDEN, "当前账号对该路径没有操作权限。"),
            errno.EROFS: (HTTPStatus.FORBIDDEN, "该文件系统为只读。"),
            errno.EEXIST: (HTTPStatus.CONFLICT, "目标位置已有同名文件或文件夹。"),
            errno.ENOSPC: (HTTPStatus.INSUFFICIENT_STORAGE, "远程存储空间不足。"),
            errno.EXDEV: (HTTPStatus.CONFLICT, "路径位于不同挂载盘，请先下载或移动到账号目录所在的磁盘。"),
        }
        status, message = messages.get(exc.errno, (
            HTTPStatus.BAD_GATEWAY, "服务器未完成文件操作。请检查连接和目录状态后重试。",
        ))
        raise FileWorkspaceError(message, status) from exc
    except (ie_gpu.paramiko.SSHException, EOFError) as exc:
        raise FileWorkspaceError("SFTP 暂时不可用。请检查入口和 VPN 后重试。", HTTPStatus.BAD_GATEWAY) from exc


@contextmanager
def ssh_deadline(ssh, deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError()
    expired = threading.Event()

    def disconnect():
        expired.set()
        ssh.close()

    timer = threading.Timer(remaining, disconnect)
    timer.daemon = True
    timer.start()
    try:
        yield
    except (OSError, EOFError, ie_gpu.paramiko.SSHException) as exc:
        if expired.is_set():
            raise TimeoutError() from exc
        raise
    finally:
        timer.cancel()
        timer.join()


class FileWorkspace:
    def __init__(self, monitor, group=None):
        self.group = group
        self.monitor = monitor
        self.slots = threading.BoundedSemaphore(4)
        self.guard = threading.Lock()
        self.active_paths = set()
        self.idle_ssh = {}

    def config(self):
        try:
            config = self.monitor.load_config()
        except (RuntimeError, ValueError, OSError) as exc:
            raise FileWorkspaceError("无法读取 THU IE GPU 的本机连接配置。", HTTPStatus.SERVICE_UNAVAILABLE) from exc
        allowed = {name.strip() for name in os.environ.get("THU_IE_FILE_ACCOUNTS", "").split(",") if name.strip()}
        accounts = [account for account in config.accounts if account.username in allowed]
        if not accounts or ie_gpu.paramiko is None:
            raise FileWorkspaceError("请安装 SSH 依赖，并在 THU_IE_FILE_ACCOUNTS 中列出允许管理文件的已配置账号。", HTTPStatus.SERVICE_UNAVAILABLE)
        return config, accounts

    def group_target(self):
        connection = self.group.connection if self.group else None
        if not connection or not connection.alias:
            raise FileWorkspaceError("请先在本机配置 Group GPU 的 SSH 别名。")
        try:
            target = connection.target()
        except ValueError as exc:
            raise FileWorkspaceError(str(exc)) from exc
        username = self.group.account_name or ""
        # Keep drafts, history and deletion jobs distinct even for matching SSH usernames.
        account_id = GROUP_PREFIX + connection.alias + ":" + username
        return connection, ie_gpu.AccountConfig(account_id, username, "", ""), target["port"]

    def options(self):
        result = {"accounts": [], "ports": [], "uploadLimit": UPLOAD_LIMIT, "editLimit": EDIT_LIMIT}
        try:
            config, accounts = self.config()
            result["accounts"] = [{"id": a.id, "username": a.username, "home": a.home} for a in accounts]
            result["ports"] = [{"port": p, "host": config.ports[p]["configured_host"]}
                               for p in ie_gpu.ordered_ports(config, None)]
        except FileWorkspaceError as exc:
            result["error"] = str(exc)
        try:
            connection, account, port = self.group_target()
            result["group"] = {"aliases": self.group.aliases, "accounts": [{"id": account.id, "username": account.username or "个人账号"}],
                               "ports": [{"port": port, "host": connection.alias}]}
        except FileWorkspaceError as exc:
            result["group"] = {"error": str(exc)}
        return result

    def target(self, account_id, port):
        if isinstance(account_id, str) and account_id.startswith(GROUP_PREFIX):
            connection, account, number = self.group_target()
            if account_id != account.id or str(port) != str(number):
                raise FileWorkspaceError("Group GPU 入口已变化，请重新加载。", HTTPStatus.FORBIDDEN)
            return connection, account, number
        config, accounts = self.config()
        account = next((account for account in accounts if account.id == account_id), None)
        if account is None or str(port) not in {str(number) for number in config.ports}:
            raise FileWorkspaceError("请选择已配置的 GPU 账号和入口。")
        return config, account, int(port)

    @contextmanager
    def changing(self, root, action, payload):
        if not isinstance(action, str):
            raise FileWorkspaceError("请选择有效的文件操作。")
        path = posixpath.join(root, *path_parts(payload.get("path", "")))
        paths = {path}
        if action in {"mkdir", "touch", "upload"}:
            paths = {posixpath.join(path, filename(payload.get("name")))}
        elif action == "rename":
            paths.add(posixpath.join(posixpath.dirname(path), filename(payload.get("name"))))
        elif action in {"copy", "move"}:
            destination = path_parts(payload.get("directory", ""))
            paths.add(posixpath.join(root, *destination, posixpath.basename(path)))
        elif action in {"restore", "purge"}:
            # The original path comes from a remote trash record.
            paths = {root}
        with self.guard:
            for requested in paths:
                if any(requested == busy or requested.startswith(busy + "/") or busy.startswith(requested + "/")
                       for busy in self.active_paths):
                    raise FileWorkspaceError("此路径正在执行另一项文件操作。请在操作结束后刷新再试。", HTTPStatus.CONFLICT)
            self.active_paths.update(paths)
        try:
            yield
        finally:
            with self.guard:
                self.active_paths.difference_update(paths)

    def _cache_ssh(self, key, ssh, client=None):
        # One idle lease per login. Group owns only a channel, never the monitor SSH.
        owner = ssh if ssh is not None else client

        def expire():
            with self.guard:
                if self.idle_ssh.get(key) is not lease:
                    return
                self.idle_ssh.pop(key)
            owner.close()

        timer = threading.Timer(SSH_IDLE_SECONDS, expire)
        timer.daemon = True
        lease = (owner, timer, client)
        with self.guard:
            old = self.idle_ssh.get(key)
            self.idle_ssh[key] = lease
            timer.start()
        if old:
            old[1].cancel()
            old[0].close()

    def _take_idle(self, key):
        # Paramiko SFTP clients cannot be used concurrently.
        with self.guard:
            cached = self.idle_ssh.pop(key, None)
        if not cached:
            return None, None
        owner, timer, client = cached
        timer.cancel()
        return owner, client

    def _open_sftp(self, key, config, account, port, deadline):
        ssh, client = self._take_idle(key)
        while True:
            reused = ssh is not None
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                if ssh:
                    ssh.close()
                raise TimeoutError()
            if not reused:
                ssh = ie_gpu.connect_ssh(config, account, port, timeout=min(self.monitor.connect_timeout, remaining))
            try:
                with ssh_deadline(ssh, deadline):
                    if client is None or client.get_channel().closed:
                        client = ssh.open_sftp()
                        client.get_channel().settimeout(25)
                    # Recheck the authenticated home before handing out a cached channel.
                    candidates = root_candidates(client, account, port)
                return ssh, client, candidates
            except (EOFError, OSError, ie_gpu.paramiko.SSHException):
                ssh.close()
                if not reused:
                    raise
                # Retry only during setup, before dispatching any user operation.
                ssh = client = None
            except BaseException:
                ssh.close()
                raise

    @staticmethod
    def group_login(connection, *, terminal=False):
        try:
            client = connection.new_client() if terminal else connection.client()
        except ie_gpu.paramiko.AuthenticationException as exc:
            raise FileWorkspaceError("集群未接受当前密钥，请核对 Group GPU 的连接设置。", HTTPStatus.UNAUTHORIZED) from exc
        except ie_gpu.paramiko.BadHostKeyException:
            raise
        except (ie_gpu.paramiko.SSHException, OSError, EOFError) as exc:
            message = ("此服务器未在本机受信任，请先核对 SSH 主机指纹。" if "known_hosts" in str(exc)
                       else "无法连接 Group GPU，请检查组内 VPN 和登录节点，再重试。")
            raise FileWorkspaceError(message, HTTPStatus.BAD_GATEWAY) from exc
        if client is None:
            raise FileWorkspaceError("请在连接设置中解锁 Group GPU 的 SSH 密钥。", HTTPStatus.UNAUTHORIZED)
        return client

    @contextmanager
    def _group_sftp(self, connection, account, deadline):
        transport = self.group_login(connection).get_transport()
        key = (GROUP_PREFIX, account.id)
        _, client = self._take_idle(key)
        # Only the channel belongs to us. The monitor owns the transport.
        setup = time.monotonic() + 15
        end = min(setup, deadline or setup)
        while True:
            channel = client.get_channel() if client is not None else None
            if channel is not None and (channel.closed or channel.get_transport() is not transport):
                channel.close()
                channel = None
            reused = channel is not None
            if not reused:
                remaining = end - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError()
                channel = transport.open_session(timeout=min(10, remaining))
            try:
                with ssh_deadline(channel, end):
                    if not reused:
                        channel.settimeout(25)
                        channel.invoke_subsystem("sftp")
                        client = ie_gpu.paramiko.SFTPClient(channel)
                    candidates = group_roots(client, account.username)
                break
            except (EOFError, OSError, ie_gpu.paramiko.SSHException):
                channel.close()
                if not reused:
                    raise
                client = None
            except BaseException:
                channel.close()
                raise
        try:
            with (ssh_deadline(channel, deadline) if deadline is not None else nullcontext()):
                client._daybook_reusable = False
                yield None, client, account, candidates
        except BaseException:
            channel.close()
            raise
        if client._daybook_reusable and not channel.closed:
            self._cache_ssh(key, None, client)
        else:
            channel.close()

    @contextmanager
    def _sftp(self, account_id, port, deadline=None):
        config, account, port = self.target(account_id, port)
        if not self.slots.acquire(timeout=2):
            raise FileWorkspaceError("文件服务正在处理其他请求，请稍等后重试。", HTTPStatus.SERVICE_UNAVAILABLE)
        try:
            with translate_remote_errors():
                if account.id.startswith(GROUP_PREFIX):
                    with self._group_sftp(config, account, deadline) as session:
                        yield session
                    return
                key = (config.ip, port, account.username, hashlib.sha256(account.password.encode()).digest())
                setup_end = time.monotonic() + self.monitor.connect_timeout * 2
                ssh, client, candidates = self._open_sftp(
                    key, config, account, port, min(setup_end, deadline or setup_end))
                try:
                    with (ssh_deadline(ssh, deadline) if deadline is not None else nullcontext()):
                        client._daybook_reusable = False
                        yield ssh, client, account, candidates
                        if not client._daybook_reusable:
                            try:
                                client.close()
                            except (OSError, EOFError, ie_gpu.paramiko.SSHException):
                                # A channel-close failure cannot undo an acknowledged write.
                                ssh.close()
                                return
                            client = None
                except BaseException:
                    ssh.close()
                    raise
                else:
                    self._cache_ssh(key, ssh, client)
        finally:
            self.slots.release()

    def roots(self, account_id, port):
        items = []
        with self._sftp(account_id, port) as (_, client, _, candidates):
            for path, label in candidates.items():
                reason = ""
                try:
                    RemoteFiles(client, path)
                except FileNotFoundError:
                    if label == "配置目录":  # Legacy home on a different host.
                        continue
                    reason = "此入口没有该目录"
                except PermissionError:
                    reason = "没有访问权限"
                except FileWorkspaceError:
                    reason = "非真实目录"
                items.append(dict(path=path, label=label, available=not reason, reason=reason,
                                  readOnly=account_id.startswith(GROUP_PREFIX) and label != "主目录"))
        return {"roots": items}

    @contextmanager
    def connect(self, account_id, port, expected_root=None, *, deadline=None):
        with self._sftp(account_id, port, deadline) as (ssh, client, account, candidates):
            # Older read requests without a root can only use the home directory.
            root = expected_root
            if root in (None, ""):
                root = next((p for p, label in candidates.items() if label == "主目录"), None)
            if not isinstance(root, str) or root not in candidates:
                raise FileWorkspaceError("此目录不属于当前账号和入口，请重新选择存储位置。", HTTPStatus.FORBIDDEN)
            files = RemoteFiles(client, root, read_only=account.id.startswith(GROUP_PREFIX) and candidates[root] != "主目录")
            files.ssh = ssh
            files.username = account.username
            # Only completed previews and fully consumed listings opt in.
            files.reusable = False
            yield files
            client._daybook_reusable = files.reusable


class FileActivity:
    def __init__(self, database):
        self.database = database

    @contextmanager
    def connect(self):
        self.database.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.database, timeout=3)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("""
                CREATE TABLE IF NOT EXISTS activity (
                    id INTEGER PRIMARY KEY, account TEXT, port INTEGER, root TEXT, path TEXT,
                    action TEXT, source TEXT, at TEXT
                )
            """)
            yield db

    def record(self, account, port, root, result, action, source=""):
        path = result.get("path")
        if not path:
            return
        with suppress(OSError, sqlite3.Error), self.connect() as db:
            db.execute("INSERT INTO activity (account, port, root, path, action, source, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                       (account, port, root, path, action, source, dt.datetime.now(dt.timezone.utc).isoformat()))

    def recent(self, account, port, root, path):
        path_parts(path)
        branch = path + "/"
        with self.connect() as db:
            rows = db.execute("""
                SELECT path, action, source, at FROM activity
                WHERE account=? AND port=? AND root=?
                AND (?='' OR path=? OR source=? OR substr(path,1,?)=? OR substr(source,1,?)=?)
                ORDER BY id DESC LIMIT 80
            """, (account, port, root, path, path, path, len(branch), branch, len(branch), branch))
            return {"items": [dict(row) for row in rows]}


class RemoteFiles:
    def __init__(self, client, home, *, read_only=False):
        self.read_only = read_only
        self.client = client
        self.ssh = None
        if not valid_root(home) or kind(client.lstat(home)) != "directory" or client.normalize(home) != home:
            raise FileWorkspaceError("请使用真实目录，不能使用符号链接或已变化的路径。", HTTPStatus.FORBIDDEN)
        self.root = home

    def require_writable(self):
        if self.read_only:
            raise FileWorkspaceError("共享区仅供浏览和下载，不能写入或打开终端。", HTTPStatus.FORBIDDEN)

    def resolve(self, path, expected=None):
        current = self.root
        parts = path_parts(path)
        if not parts:
            attrs = self.client.lstat(current)
        for index, part in enumerate(parts):
            current = posixpath.join(current, part)
            attrs = self.client.lstat(current)
            if index < len(parts) - 1 and kind(attrs) != "directory":
                raise FileWorkspaceError("路径中的项目不是普通文件夹。", HTTPStatus.FORBIDDEN)
        item_kind = kind(attrs)
        if item_kind not in {"file", "directory"}:
            raise FileWorkspaceError("符号链接和特殊文件仅在列表里显示。", HTTPStatus.FORBIDDEN)
        if expected and item_kind != expected:
            raise FileWorkspaceError("路径的文件类型已经变化，请刷新。", HTTPStatus.CONFLICT)
        if self.client.normalize(current) != current:
            raise FileWorkspaceError("路径已经变化，请刷新。", HTTPStatus.CONFLICT)
        return current, attrs

    def list(self, path):
        directory, attrs = self.resolve(path, "directory")
        directory_item = entry(path, attrs)
        items = []
        truncated = False
        for attrs in self.client.listdir_iter(directory, read_aheads=8):
            name = attrs.filename
            if name in {".", ".."} or "/" in name:
                continue
            relative = posixpath.join(path, name)
            try:
                path_parts(relative)
            except FileWorkspaceError:
                continue
            if len(items) >= LIST_LIMIT:
                truncated = True
                break
            items.append(entry(relative, attrs))
        return {"root": self.root, "path": path, "directory": directory_item, "items": items, "truncated": truncated}

    @contextmanager
    def open_file(self, path, mode="rb"):
        if mode != "rb":
            self.require_writable()
        remote, attrs = self.resolve(path, "file")
        with self.client.open(remote, mode, bufsize=BUFFER_SIZE) as source:
            opened = source.stat()
            snapshot = entry(path, opened)
            if kind(opened) != "file" or snapshot["rev"] != entry(path, attrs)["rev"]:
                raise FileWorkspaceError("文件已变化，请刷新后重试。", HTTPStatus.CONFLICT)
            yield source, snapshot

    def preview(self, path):
        with self.open_file(path) as (source, item):
            raw = source.read(PREVIEW_LIMIT + 1)
        limited = len(raw) > PREVIEW_LIMIT
        try:
            content, _ = ie_preview.decode_text(raw[:PREVIEW_LIMIT], limited)
        except ValueError:
            return {"item": item, "text": None, "truncated": False}
        return {"item": item, "text": content, "truncated": limited}

    def document(self, path, mode="rb", *, quick_table=False):
        with self.open_file(path, mode) as (source, item):
            size = item["size"] or 0
            cap = PREVIEW_LIMIT if size > EDIT_LIMIT else EDIT_LIMIT
            limit = min(size, cap + 1)
            # For a simple, wide data file, stop once all 500 visible records
            # are present. Quoted or multiline tables use the full parser.
            raw = b""
            if quick_table and mode == "rb" and limit > BUFFER_SIZE and path.lower().endswith((".csv", ".tsv")):
                source.prefetch(file_size=BUFFER_SIZE)
                raw = source.read(BUFFER_SIZE)
                if b'"' not in raw and raw.count(b"\n") > 500:
                    sample = self.text_document(item, raw, True)
                    if sample.get("text") is not None:
                        sample.update(readOnly="sample", shortTable=True)
                        return sample
            if limit - len(raw) > 32 * 1024:
                source.prefetch(file_size=limit)
            raw += source.read(cap + 1 - len(raw))
        truncated = len(raw) > cap or (item["size"] or 0) > cap
        return self.text_document(item, raw[:cap], truncated)

    def text_document(self, item, raw, truncated=False):
        try:
            text, encoding = ie_preview.decode_text(raw, truncated)
        except ValueError:
            return {"item": item, "text": None, "readOnly": "binary"}
        line_breaks = set(re.findall(r"\r\n|\r|\n", text))
        newline = "MIXED" if len(line_breaks) > 1 else {"\r\n": "CRLF", "\r": "CR"}.get(next(iter(line_breaks), "\n"), "LF")
        read_only = "large" if truncated else "mixed" if newline == "MIXED" else None
        if not truncated and not encoding.startswith("UTF-8"):
            read_only = "encoding"
        if self.read_only and not read_only:
            read_only = "shared"
        version = hashlib.sha256(item["rev"].encode("ascii") + raw).hexdigest() if not read_only else None
        return {
            "item": item, "text": text.replace("\r\n", "\n").replace("\r", "\n"),
            "readOnly": read_only, "encoding": encoding, "newline": newline, "version": version,
        }

    def search(self, path, query, content=False, hidden=False):
        self.resolve(path, "directory")
        if not isinstance(query, str) or not query.strip() or len(query) > 120:
            raise FileWorkspaceError("请输入 1 到 120 个字符。")
        needle = query.strip().casefold()
        folders = [path]
        matches = []
        scanned = 0
        visited = 0
        truncated = False
        deadline = time.monotonic() + 8
        while folders and len(matches) < 100:
            if time.monotonic() > deadline or visited >= 40 or scanned >= 200:
                truncated = True
                break
            directory = folders.pop(0)
            listing = self.list(directory)
            visited += 1
            truncated |= listing["truncated"]
            for item in listing["items"]:
                if len(matches) >= 100 or time.monotonic() > deadline or scanned >= 200:
                    truncated = True
                    break
                if not hidden and item["name"].startswith("."):
                    continue
                if item["kind"] == "directory" and len(folders) < 80:
                    folders.append(item["path"])
                if needle in item["name"].casefold():
                    matches.append({"item": item})
                elif content and item["kind"] == "file" and (item["size"] or 0) <= 128 * 1024:
                    scanned += 1
                    try:
                        text = self.preview(item["path"])["text"]
                    except (FileNotFoundError, PermissionError, FileWorkspaceError):
                        continue
                    if text:
                        for number, line in enumerate(text.splitlines(), 1):
                            if needle in line.casefold():
                                matches.append({"item": item, "line": number, "snippet": line.strip()[:220]})
                                break
        return {"results": matches, "scanned": scanned, "folders": visited, "truncated": truncated or bool(folders)}

    def save(self, path, version, text):
        if not isinstance(text, str) or "\0" in text or not isinstance(version, str):
            raise FileWorkspaceError("需要有效的文本内容和文件版本。")
        if "\r" in text:
            raise FileWorkspaceError("换行格式无效，请重新打开文件。")
        original = self.document(path, "r+b")
        if original["readOnly"]:
            raise FileWorkspaceError("这个文件目前无法在浏览器中编辑。", HTTPStatus.CONFLICT)
        if original["text"] == text:
            return original
        if original["version"] != version:
            raise FileWorkspaceError("服务器上的文件已更新。草稿已保留，请核对后再保存。", HTTPStatus.CONFLICT)
        encoding = "utf-8-sig" if original["encoding"] == "UTF-8 BOM" else "utf-8"
        line_break = {"CRLF": "\r\n", "CR": "\r"}.get(original["newline"], "\n")
        raw = text.replace("\n", line_break).encode(encoding)
        if len(raw) > EDIT_LIMIT:
            raise FileWorkspaceError("保存后的文本不能超过 1 MiB。", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)

        remote, attrs = self.resolve(path, "file")
        draft = posixpath.join(posixpath.dirname(remote), UPLOAD_PREFIX + uuid.uuid4().hex)
        created = False
        try:
            with self.client.open(draft, "wbx", bufsize=BUFFER_SIZE) as output:
                created = True
                output.write(raw)
            draft_attrs = self.client.lstat(draft)
            if None in (attrs.st_uid, attrs.st_gid, attrs.st_mode):
                raise FileWorkspaceError("服务器未返回权限或所有权信息，无法安全保存。", HTTPStatus.CONFLICT)
            if (draft_attrs.st_uid, draft_attrs.st_gid) != (attrs.st_uid, attrs.st_gid):
                self.client.chown(draft, attrs.st_uid, attrs.st_gid)
            self.client.chmod(draft, stat.S_IMODE(attrs.st_mode))
            if self.document(path, "r+b")["version"] != version:
                raise FileWorkspaceError("服务器上的文件已更新。草稿已保留，请核对后再保存。", HTTPStatus.CONFLICT)
            self.client.posix_rename(draft, remote)
            created = False
        finally:
            if created:
                with suppress(OSError, EOFError, ie_gpu.paramiko.SSHException):
                    self.client.remove(draft)
        return self.document(path)

    def destination(self, directory, name):
        name = filename(name)
        parent, _ = self.resolve(directory, "directory")
        relative = posixpath.join(directory, name)
        path_parts(relative)
        target = posixpath.join(parent, name)
        try:
            self.client.lstat(target)
        except FileNotFoundError:
            return target, relative
        raise FileWorkspaceError("目标位置已有同名文件或文件夹。", HTTPStatus.CONFLICT)

    def upload(self, directory, name, length, source):
        self.require_writable()
        if not 0 <= length <= UPLOAD_LIMIT:
            raise FileWorkspaceError("单个文件最多上传 128 MiB。", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
        target, relative = self.destination(directory, name)
        draft = posixpath.join(posixpath.dirname(target), UPLOAD_PREFIX + uuid.uuid4().hex)
        created = False
        try:
            with self.client.open(draft, "wbx") as output:
                created = True
                remaining = length
                while remaining:
                    block = source.read(min(BUFFER_SIZE, remaining))
                    if not block:
                        raise FileWorkspaceError("上传中断，请重新选择文件。")
                    output.write(block)
                    remaining -= len(block)
            target, _ = self.destination(directory, name)
            self.client.rename(draft, target)
        except Exception:
            if created:
                with suppress(OSError, EOFError, ie_gpu.paramiko.SSHException):
                    self.client.remove(draft)
            raise
        return {"path": relative}

    def checked_item(self, path, revision):
        if not path:
            raise FileWorkspaceError("账号根目录不能移动、改名或删除。")
        remote, attrs = self.resolve(path)
        item = entry(path, attrs)
        if item["rev"] != revision:
            raise FileWorkspaceError("该项目已变化，请刷新目录后重试。", HTTPStatus.CONFLICT)
        return remote, item

    def transfer(self, path, revision, directory, move):
        source, item = self.checked_item(path, revision)
        path_parts(directory)
        if item["kind"] == "directory" and (directory == path or directory.startswith(path + "/")):
            raise FileWorkspaceError("目标文件夹不能是项目本身或其子文件夹。")
        target, relative = self.destination(directory, item["name"])
        if move:
            self.client.rename(source, target)
            return {"path": relative}

        draft = posixpath.join(posixpath.dirname(target), UPLOAD_PREFIX + uuid.uuid4().hex)
        queue = [(path, draft)]
        created = []
        total = 0
        try:
            for original_path, output in queue:
                if len(queue) > 1024:
                    raise FileWorkspaceError("一次最多复制 1024 个项目。")
                origin, attrs = self.resolve(original_path)
                item_kind = kind(attrs)
                if item_kind == "directory":
                    self.client.mkdir(output, mode=0o700)
                    created.append((output, True))
                    listing = self.list(original_path)
                    if listing["truncated"]:
                        raise FileWorkspaceError("文件夹项目超出单次复制范围。")
                    queue.extend((child["path"], posixpath.join(output, child["name"])) for child in listing["items"])
                    continue
                with self.open_file(original_path) as (reader, info):
                    total += info["size"] or 0
                    if total > COPY_LIMIT:
                        raise FileWorkspaceError("一次最多复制 512 MiB。")
                    with self.client.open(output, "wbx", bufsize=BUFFER_SIZE) as writer:
                        created.append((output, False))
                        remaining = info["size"]
                        if remaining is None:
                            raise FileWorkspaceError("无法读取远程文件大小。")
                        while remaining:
                            block = reader.read(min(remaining, BUFFER_SIZE))
                            if not block:
                                raise FileWorkspaceError("复制期间源文件已变化。", HTTPStatus.CONFLICT)
                            writer.write(block)
                            remaining -= len(block)
                self.client.chmod(output, stat.S_IMODE(attrs.st_mode) & 0o777)
            self.checked_item(path, revision)
            target, _ = self.destination(directory, item["name"])
            self.client.rename(draft, target)
        except Exception:
            for key, is_directory in reversed(created):
                with suppress(OSError, EOFError, ie_gpu.paramiko.SSHException):
                    (self.client.rmdir if is_directory else self.client.remove)(key)
            raise
        return {"path": relative}

    @contextmanager
    def _directory_delete_plan(self, path, revision, progress):
        # An empty filename gives SQLite a private, disk-backed database that is
        # discarded on close. Keep even the directory work queue out of Python memory.
        try:
            with closing(sqlite3.connect("")) as plan:
                plan.execute("CREATE TABLE nodes (path TEXT, kind TEXT, rev TEXT)")
                insert = "INSERT INTO nodes (path, kind, rev) VALUES (?, ?, ?)"
                plan.execute(insert, (path, "directory", revision))
                scanned = 1
                if progress:
                    progress("scanning", scanned, 0, None)
                last_directory = 0
                while True:
                    row = plan.execute("""
                        SELECT rowid, path FROM nodes WHERE rowid > ? AND kind = 'directory'
                        ORDER BY rowid LIMIT 1
                    """, (last_directory,)).fetchone()
                    if row is None:
                        break
                    last_directory, relative = row
                    directory, _ = self.resolve(relative, "directory")
                    for attrs in self.client.listdir_iter(directory, read_aheads=8):
                        name = attrs.filename
                        if name in {".", ".."}:
                            continue
                        filename(name)
                        child = posixpath.join(relative, name)
                        path_parts(child)
                        item = entry(child, attrs)
                        plan.execute(insert, (child, item["kind"], item["rev"]))
                        scanned += 1
                        if progress:
                            progress("scanning", scanned, 0, None)

                plan.commit()
                self.checked_item(path, revision)
                # Parents were recorded before their children.
                yield plan.execute("SELECT path, kind, rev FROM nodes ORDER BY rowid DESC"), scanned
        except sqlite3.Error as exc:
            raise FileWorkspaceError("本机无法读写临时删除清单，请检查临时目录是否可用。",
                                     HTTPStatus.INTERNAL_SERVER_ERROR) from exc

    def _native_directory_delete(self, path, revision, confirmation, progress):
        transport = self.ssh.get_transport() if self.ssh else None
        if not isinstance(transport, ie_gpu.paramiko.Transport):
            return False
        source = Path(__file__).with_name("ie_delete_worker.py").read_bytes()
        bootstrap = f'import sys; exec(compile(sys.stdin.buffer.read({len(source)}), "<daybook-delete>", "exec"))'
        command = "python3 -I -u -c " + shlex.quote(bootstrap)
        submitted = False
        removed = 0
        try:
            with transport.open_session(timeout=8) as channel, channel.makefile("rb") as stdout:
                channel.settimeout(10)
                with ssh_deadline(self.ssh, time.monotonic() + 12):
                    channel.exec_command(command)
                    channel.sendall(source)
                    if stdout.readline(4096).strip() != b'{"ready": 1}':
                        return False
                payload = dict(root=self.root, path=path, rev=revision, confirm=confirmation, username=self.username)
                channel.settimeout(180)
                submitted = True
                channel.sendall((json.dumps(payload, ensure_ascii=True) + "\n").encode("ascii"))
                channel.shutdown_write()
                while True:
                    line = stdout.readline(8192)
                    if not line:
                        raise EOFError()
                    frame = json.loads(line)
                    phase, scanned, removed, total = (frame[k] for k in ("phase", "scanned", "removed", "total"))
                    if phase == "failed":
                        if progress:
                            progress("deleting" if total is not None else "scanning", scanned, removed, total)
                        detail = frame.get("message") or "服务器未完成目录删除。"
                        if removed:
                            detail = f"已删除 {removed:,} 项。{detail}"
                        raise FileWorkspaceError(detail, HTTPStatus(frame["status"]))
                    if phase == "complete":
                        if not total or removed != total or scanned != total:
                            raise ValueError("incomplete final count")
                        if progress:
                            progress("deleting", scanned, removed, total)
                        return True
                    if phase not in {"scanning", "deleting"}:
                        raise ValueError("unknown progress phase")
                    if progress:
                        progress(phase, scanned, removed, total)
        except (EOFError, OSError, ie_gpu.paramiko.SSHException, ValueError, KeyError) as exc:
            if not submitted:
                return False
            raise FileWorkspaceError(f"进度连接中断，最近确认已删除 {removed:,} 项。请核对远程目录。",
                                     HTTPStatus.BAD_GATEWAY) from exc

    def permanent_delete(self, path, revision, confirmation, expected_kind=None, deadline=None, progress=None):
        self.require_writable()
        remote, item = self.checked_item(path, revision)
        if confirmation != item["name"]:
            raise FileWorkspaceError("请输入完整名称以确认彻底删除。")
        if expected_kind is not None and item["kind"] != expected_kind:
            raise FileWorkspaceError("项目类型已变化，请刷新目录核对。", HTTPStatus.CONFLICT)
        if item["kind"] == "file":
            remaining = SINGLE_DELETE_SECONDS if deadline is None else deadline - time.monotonic()
            if remaining <= 0:
                raise FileWorkspaceError("核对文件时连接超时，删除请求尚未发往服务器。", HTTPStatus.GATEWAY_TIMEOUT)
            self.client.get_channel().settimeout(remaining)
            try:
                self.client.remove(remote)
            except (EOFError, OSError, ie_gpu.paramiko.SSHException) as exc:
                if isinstance(exc, OSError) and exc.errno in {errno.ENOENT, errno.EACCES, errno.EPERM, errno.EROFS}:
                    raise
                raise FileWorkspaceError("未收到服务器对删除操作的确认。请核对目录中的文件状态。",
                                         HTTPStatus.GATEWAY_TIMEOUT) from exc
            return {"path": path}

        if self._native_directory_delete(path, revision, confirmation, progress):
            return {"path": path}
        removed = 0
        try:
            with self._directory_delete_plan(path, revision, progress) as (nodes, total):
                if progress:
                    progress("deleting", total, 0, total)
                for relative, node_kind, node_rev in nodes:
                    target = posixpath.join(self.root, relative)
                    parent = posixpath.dirname(target)
                    attrs = self.client.lstat(target)
                    if self.client.normalize(parent) != parent or kind(attrs) != node_kind:
                        raise FileWorkspaceError("删除期间发现路径或项目类型已变化。", HTTPStatus.CONFLICT)
                    if node_kind == "directory":
                        self.client.rmdir(target)
                    else:
                        if entry(relative, attrs)["rev"] != node_rev:
                            raise FileWorkspaceError("删除期间发现项目已变化。", HTTPStatus.CONFLICT)
                        self.client.remove(target)
                    removed += 1
                    if progress:
                        progress("deleting", total, removed, total)
        except (FileWorkspaceError, OSError, EOFError, ie_gpu.paramiko.SSHException) as exc:
            if not removed:
                raise
            raise FileWorkspaceError(
                f"已删除 {removed} 个项目，但其余项目未全部删除。请刷新目录再检查。",
                HTTPStatus.CONFLICT,
            ) from exc
        return {"path": path}

    def trash_directory(self, create=False):
        directory = posixpath.join(self.root, TRASH)
        try:
            attrs = self.client.lstat(directory)
        except FileNotFoundError:
            if not create:
                raise
            try:
                self.client.mkdir(directory, mode=0o700)
            except OSError as exc:
                try:
                    self.client.lstat(directory)
                except FileNotFoundError:
                    raise exc
            attrs = self.client.lstat(directory)
        if kind(attrs) != "directory" or self.client.normalize(directory) != directory:
            raise FileWorkspaceError("远程回收站路径无效。", HTTPStatus.FORBIDDEN)
        return directory

    def move_to_trash(self, path, revision):
        self.checked_item(path, revision)
        directory = self.trash_directory(create=True)
        key = uuid.uuid4().hex
        container = posixpath.join(directory, key)
        manifest = posixpath.join(container, "original.json")
        self.client.mkdir(container, mode=0o700)
        try:
            with self.client.open(manifest, "wbx") as output:
                metadata = {"path": path, "removedAt": dt.datetime.now(dt.timezone.utc).isoformat()}
                output.write(json.dumps(metadata, ensure_ascii=False).encode("utf-8"))
            remote, _ = self.checked_item(path, revision)
            self.client.rename(remote, posixpath.join(container, "item"))
        except Exception:
            # Keep the recovery record if the server processed the rename before a disconnect.
            try:
                self.client.lstat(posixpath.join(container, "item"))
            except FileNotFoundError:
                self.clean_trash_record(container)
            except (OSError, EOFError):
                pass
            raise
        return {"id": key}

    def clean_trash_record(self, container):
        with suppress(OSError, EOFError, ie_gpu.paramiko.SSHException):
            self.client.remove(posixpath.join(container, "original.json"))
        with suppress(OSError, EOFError, ie_gpu.paramiko.SSHException):
            self.client.rmdir(container)

    def trash_item(self, directory, key):
        if not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{32}", key):
            raise FileWorkspaceError("远程回收站项目无效。")
        container = posixpath.join(directory, key)
        manifest = posixpath.join(container, "original.json")
        remote = posixpath.join(container, "item")
        if kind(self.client.lstat(container)) != "directory" or kind(self.client.lstat(manifest)) != "file":
            raise FileWorkspaceError("远程回收站记录无法读取。")
        try:
            with self.client.open(manifest, "rb") as source:
                metadata = json.loads(source.read(24_000))
            path = metadata["path"]
            removed_at = metadata["removedAt"]
            if not path or not path_parts(path) or not isinstance(removed_at, str):
                raise ValueError()
            dt.datetime.fromisoformat(removed_at)
        except (ValueError, KeyError, TypeError, UnicodeError) as exc:
            raise FileWorkspaceError("远程回收站记录无法读取。") from exc
        attrs = self.client.lstat(remote)
        if kind(attrs) not in {"directory", "file"}:
            raise FileWorkspaceError("远程回收站项目类型已变化。")
        return container, remote, {**entry(path, attrs), "id": key, "removedAt": removed_at}

    def trash(self):
        try:
            directory = self.trash_directory()
        except FileNotFoundError:
            return {"root": self.root, "items": [], "truncated": False}
        items = []
        truncated = False
        for attrs in self.client.listdir_attr(directory):
            if kind(attrs) != "directory" or not re.fullmatch(r"[0-9a-f]{32}", attrs.filename):
                continue
            if len(items) >= TRASH_LIMIT:
                truncated = True
                break
            try:
                _, _, item = self.trash_item(directory, attrs.filename)
                items.append(item)
            except (FileNotFoundError, FileWorkspaceError):
                continue
        return {"root": self.root, "items": items, "truncated": truncated}

    def change(self, payload, *, deadline=None):
        self.require_writable()
        action = payload.get("action")
        if not isinstance(action, str):
            raise FileWorkspaceError("请选择有效的文件操作。")
        path = payload.get("path", "")
        revision = payload.get("rev")
        if action in {"mkdir", "touch"}:
            target, relative = self.destination(path, payload.get("name"))
            if action == "mkdir":
                self.client.mkdir(target)
            else:
                with self.client.open(target, "wbx"):
                    pass
            return {"path": relative}
        if action == "rename":
            remote, _ = self.checked_item(path, revision)
            target, relative = self.destination(posixpath.dirname(path), payload.get("name"))
            self.client.rename(remote, target)
            return {"path": relative}
        if action == "trash":
            return {**self.move_to_trash(path, revision), "path": path}
        if action == "delete":
            return self.permanent_delete(path, revision, payload.get("confirm"), payload.get("kind"), deadline)
        if action in {"copy", "move"}:
            return self.transfer(path, revision, payload.get("directory", ""), action == "move")
        if action in {"restore", "purge"}:
            directory = self.trash_directory()
            container, remote, item = self.trash_item(directory, payload.get("id"))
            if revision != item["rev"]:
                raise FileWorkspaceError("该项目已变化，请刷新回收站后重试。", HTTPStatus.CONFLICT)
            if action == "restore":
                parent, name = posixpath.split(item["path"])
                destination, _ = self.destination(parent, name)
                self.client.rename(remote, destination)
            else:
                if item["kind"] != "file" or payload.get("confirm") != item["name"]:
                    raise FileWorkspaceError("永久删除只适用于单个文件，需输入完整文件名确认。")
                self.client.remove(remote)
            self.clean_trash_record(container)
            return {"path": item["path"]}
        raise FileWorkspaceError("不支持此文件操作。")
