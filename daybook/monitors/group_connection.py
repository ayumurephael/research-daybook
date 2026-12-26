"""Automatic, host-verified SSH connection for the user's Group GPU workspace."""
from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import time

import paramiko
from daybook.monitors import credential_store

ENVIRONMENT = "gpu-cluster/envs/torch260-cu124-py310"


class GroupConnection:
    def __init__(self, alias="gpu", ssh="ssh"):
        self.alias, self.ssh = alias, ssh
        self._key = self._client = None
        self._tried_saved = self._remembered = False
        self._unlock_error = ""
        self._lock = threading.RLock()
        self._target = None
        self._metadata = None
        self._metadata_at = 0
        self._retry_at = 0

    def public(self):
        with self._lock:
            transport = self._client.get_transport() if self._client else None
            return {"unlocked": self._key is not None, "remembered": self._remembered,
                    "connected": bool(transport and transport.is_active() and transport.is_authenticated()),
                    "automatic": True, "error": self._unlock_error,
                    "credential_storage": "Windows Credential Manager"}

    def target(self):
        if self._target:
            return self._target
        if not self.alias:
            raise ValueError("请先在本机配置 GROUP_GPU_SSH_HOST。")
        try:
            result = subprocess.run(
                [self.ssh, "-G", self.alias], capture_output=True, text=True, check=True,
                encoding="utf-8", errors="replace", timeout=5,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.SubprocessError):
            raise ValueError("无法读取该别名的 OpenSSH 配置。") from None
        options = {}
        identities = []
        for line in result.stdout.splitlines():
            name, _, value = line.partition(" ")
            if name == "identityfile":
                identities.append(Path(value.strip('"')).expanduser())
            elif name in {"hostname", "user", "port", "hostkeyalias"}:
                options[name] = value
        if not options.get("hostname") or not options.get("user") or not options.get("port", "").isdigit():
            raise ValueError("请核对 SSH 别名的 HostName、User 和 Port。")
        override = os.environ.get("GROUP_GPU_IDENTITY_FILE", "").strip()
        key = Path(override).expanduser() if override else next((p for p in identities if p.is_file()), None)
        self._target = {"hostname": options["hostname"], "user": options["user"],
                        "port": int(options["port"]), "key": key, "hostkeyalias": options.get("hostkeyalias")}
        return self._target

    def _decode_key(self, secret):
        path = self.target()["key"]
        if path is None:
            raise ValueError("请在 SSH 配置中指定 IdentityFile，或设置 GROUP_GPU_IDENTITY_FILE。")
        try:
            key = paramiko.PKey.from_path(path, password=secret.encode("utf-8"))
        except (OSError, TypeError, ValueError, paramiko.SSHException, paramiko.pkey.UnknownKeyType):
            raise ValueError("密钥未能解锁，请核对本机密钥与密码短语。") from None
        expected = os.environ.get("GROUP_GPU_KEY_FINGERPRINT", "").strip()
        if not expected:
            try:
                public_data = Path(str(path) + ".pub").read_text(encoding="utf-8").splitlines()[0].split()[1]
                digest = hashlib.sha256(base64.b64decode(public_data, validate=True)).digest()
                expected = "SHA256:" + base64.b64encode(digest).decode().rstrip("=")
            except (OSError, ValueError, IndexError):
                raise ValueError("请提供对应的 .pub 文件或配置 GROUP_GPU_KEY_FINGERPRINT。") from None
        if key.fingerprint != expected:
            raise ValueError("所选密钥与本机配置的公钥指纹不一致。")
        return key

    def try_saved(self):
        with self._lock:
            if self._key is not None or self._tried_saved:
                return
            self._tried_saved = True
            try:
                secret = credential_store.read()
                self._remembered = secret is not None
                if secret is not None:
                    self._key = self._decode_key(secret)
                del secret
            except (RuntimeError, ValueError):
                self._unlock_error = "已保存的凭据未能解锁密钥，请在连接设置中更新。"

    def unlock(self, secret, remember=False):
        key = self._decode_key(secret)
        with self._lock:
            self.close()
            if remember:
                credential_store.write(secret)
                self._remembered = True
            self._key, self._tried_saved, self._unlock_error = key, True, ""

    def close(self, forget=False):
        with self._lock:
            if self._client:
                self._client.close()
            self._client = None
            self._metadata = None
            self._retry_at = 0
            if forget:
                credential_store.delete()
                self._key = None
                self._remembered = False
                self._tried_saved = True

    def client(self):
        with self._lock:
            self.try_saved()
            if self._key is None:
                return None
            if self._client:
                transport = self._client.get_transport()
                if transport and transport.is_active() and transport.is_authenticated():
                    return self._client
                self._client.close()
            # Four concurrent lab queries should share a single failed VPN attempt.
            if time.monotonic() < self._retry_at:
                raise OSError("Group GPU connection unavailable")
            try:
                self._client = self.new_client()
            except (OSError, EOFError):
                self._retry_at = time.monotonic() + 2
                raise
            return self._client

    def new_client(self):
        """Dedicated login for an interactive session. Its owner must close it."""
        with self._lock:
            self.try_saved()
            key = self._key
        if key is None:
            return None
        target = self.target()
        client = paramiko.SSHClient()
        # OpenSSH can pin both network addresses under one explicit HostKeyAlias.
        # Paramiko normally looks up only the literal address.
        alias = target.get("hostkeyalias")
        if alias and alias != "none":
            records = paramiko.HostKeys()
            known = Path.home() / ".ssh" / "known_hosts"
            if known.is_file():
                records.load(str(known))
            trusted = records.lookup(alias)
            if not trusted:
                raise paramiko.SSHException("HostKeyAlias missing from known_hosts")
            host = target["hostname"] if target["port"] == 22 else f'[{target["hostname"]}]:{target["port"]}'
            for kind, public in trusted.items():
                client.get_host_keys().add(host, kind, public)
        else:
            client.load_system_host_keys()
        client.set_missing_host_key_policy(paramiko.RejectPolicy())
        try:
            client.connect(target["hostname"], port=target["port"], username=target["user"],
                           pkey=key, allow_agent=False, look_for_keys=False,
                           timeout=6, banner_timeout=8, auth_timeout=8, channel_timeout=10)
            client.get_transport().set_keepalive(30)
        except Exception:
            client.close()
            raise
        return client

    def query(self, command):
        try:
            client = self.client()
            if client is None:
                return None
            stdin, stdout, stderr = client.exec_command(command, timeout=50 if command == "disk" else 10)
            stdin.close()
            text = stdout.read(65536).decode("utf-8", errors="replace")
            error = stderr.read(8192).decode("utf-8", errors="replace")
            code = stdout.channel.recv_exit_status()
            return {"ok": code == 0, "text": text, "error": error.strip()[:400] if code else ""}
        except ValueError:
            return {"ok": False, "text": "", "error": "无法读取本机 Group GPU 入口，请核对 SSH 配置。"}
        except paramiko.BadHostKeyException:
            return {"ok": False, "text": "", "error": "SSH 主机指纹发生变化，请先核对主机。"}
        except paramiko.AuthenticationException:
            return {"ok": False, "text": "", "error": "集群未接受当前密钥，请确认批准状态。"}
        except paramiko.SSHException as exc:
            message = "SSH 主机尚未受信任，请先核对本机已信任的主机记录。" if "known_hosts" in str(exc) else "SSH 会话不可用，正在等待自动重连。"
            return {"ok": False, "text": "", "error": message}
        except (OSError, EOFError):
            return {"ok": False, "text": "", "error": "暂时无法连接，请检查校园网直连或 VPN 入口，监控会自动重试。"}

    def metadata(self):
        if self._metadata and time.monotonic() - self._metadata_at < 300:
            return self._metadata
        result = {"environment": {"path": "~/" + ENVIRONMENT, "installed": None},
                  "verification": None, "environments": [], "sftp_available": False}
        try:
            client = self.client()
            if client is None:
                return result
            with client.open_sftp() as sftp:
                sftp.get_channel().settimeout(8)
                result["sftp_available"] = True
                result["home"] = sftp.normalize(".")
                def read_file(path, limit=16384):
                    with sftp.open(path, "rb") as handle:
                        return handle.read(limit).decode("utf-8", errors="replace")
                try:
                    sftp.stat(ENVIRONMENT)
                    result["environment"]["installed"] = True
                    names = sftp.listdir(ENVIRONMENT + "/conda-meta")
                    for name in names:
                        match = re.match(r"python-(3\.\d+\.\d+)-", name)
                        if match:
                            result["environment"]["python"] = match.group(1)
                    version = read_file(ENVIRONMENT + "/lib/python3.10/site-packages/torch/version.py")
                    for name, field in (("torch", "__version__"), ("cuda", "cuda")):
                        match = re.search(rf"^{field}(?:\s*:[^=]+)?\s*=\s*['\"]([^'\"]+)", version, re.M)
                        if match:
                            result["environment"][name] = match.group(1)
                except OSError:
                    pass
                try:
                    result["environments"] = sorted(sftp.listdir("gpu-cluster/envs"))[:30]
                except OSError:
                    pass
                try:
                    files = [item for item in sftp.listdir_attr("gpu-cluster/logs") if re.fullmatch(r"gpu-test-\d+-\d+-\d+\.log", item.filename)]
                    if files:
                        newest = max(files, key=lambda item: item.st_mtime)
                        text = read_file("gpu-cluster/logs/" + newest.filename)
                        verification = {"ok": "GPU_SMOKE_OK" in text, "recorded_at": newest.st_mtime, "log": newest.filename}
                        for label, key in (("Test GPU", "gpu"), ("PyTorch", "torch"), ("CUDA runtime", "cuda"), ("Host", "host")):
                            match = re.search(rf"^{re.escape(label)}:\s*(.+)$", text, re.M)
                            if match:
                                verification[key] = match.group(1).strip()
                        loss = re.search(r"Training loss:\s*([\d.eE+-]+)\s*->\s*([\d.eE+-]+)", text)
                        if loss:
                            verification["initial_loss"], verification["final_loss"] = map(float, loss.groups())
                        result["verification"] = verification
                except OSError:
                    pass
            self._metadata, self._metadata_at = result, time.monotonic()
        except (OSError, EOFError, paramiko.SSHException):
            pass
        return result
