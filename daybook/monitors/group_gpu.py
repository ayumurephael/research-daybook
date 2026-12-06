"""Read-only lab GPU capacity, collected with the existing `gpu` SSH alias."""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import shutil
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from daybook.config import DATA_DIR
from daybook.monitors.group_connection import GroupConnection

COMMANDS = ("gpus", "jobs", "disk", "help")
def hardware(capacity):
    return {"node": capacity.get("node"), "gpu_count": capacity.get("total"),
            "partition": os.environ.get("GROUP_GPU_PARTITION"), "model": os.environ.get("GROUP_GPU_MODEL"),
            "memory_per_gpu_gb": os.environ.get("GROUP_GPU_MEMORY_GB")}


def now_iso():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def parse_capacity(text):
    def number(pattern):
        match = re.search(pattern, text, re.I | re.M)
        return int(match.group(1)) if match else None

    node = re.search(r"^\s*Free on\s+(\S+)\s+now\s*:\s*(\d+)\s+of\s+(\d+)", text, re.I | re.M)
    free = int(node.group(2)) if node else None
    total = int(node.group(3)) if node else None
    cap = number(r"(?:Your\s+)?GPU\s+cap\s*:\s*(\d+)")
    running = number(r"You are using\s*:\s*(\d+)\s+running")
    waiting = number(r"You are using\s*:\s*\d+\s+running\s*,\s*(\d+)\s+waiting")
    available = number(r"You can start now\s*:\s*(\d+)")
    if total is None or free is None or not 0 <= free <= total <= 256:
        total = free = None
    if cap is not None and not 0 <= cap <= 256:
        cap = None
    if available is not None and (free is None or available > free or cap is None or available > cap or (running is not None and available > max(cap - running, 0))):
        available = None
    return {"node": node.group(1) if node else None, "total": total, "free": free, "allocated": total - free if total is not None else None,
            "cap": cap, "running": running, "waiting": waiting, "can_start": available}


def parse_disk(text):
    # Leave values unknown when the helper's format is not recognized.
    def amount(pattern):
        match = re.search(pattern + r"\s*[:=]\s*([\d.]+)\s*(TiB|TB|GiB|GB|MiB|MB|G|M)\b", text, re.I | re.M)
        if not match:
            return None
        value = float(match.group(1))
        unit = match.group(2).lower()
        return round(value * (1024 if unit in {"tib", "tb"} else 1 / 1024 if unit in {"mib", "mb", "m"} else 1), 3)
    used = amount(r"(?:Your\s+)?(?:disk\s+)?(?:used|usage|size)")
    cap = amount(r"(?:Your\s+)?(?:disk\s+)?(?:cap|quota|limit)")
    unit_value = lambda value, unit: round(float(value) * (1024 if unit.lower() in {"t", "tb", "tib"} else 1 / 1024 if unit.lower() in {"m", "mb", "mib"} else 1), 3)
    if used is None or cap is None:
        pair = re.search(r"(?:disk|usage|used|磁盘)[^\n]*?([\d.]+)\s*(TiB|TB|GiB|GB|MiB|MB|[GMT])\s*(?:/|of)\s*([\d.]+)\s*(TiB|TB|GiB|GB|MiB|MB|[GMT])", text, re.I)
        if pair:
            used = unit_value(pair[1], pair[2])
            cap = unit_value(pair[3], pair[4])
    folders = []
    for line in text.splitlines():
        match = re.match(r"\s*([\d.]+)\s*(TiB|TB|GiB|GB|MiB|MB|[GMT])\s+([^\s].*)$", line, re.I)
        if match:
            folders.append({"name": match[3].strip(), "size_gb": unit_value(match[1], match[2])})
    return {"used_gb": used, "cap_gb": cap, "folders": sorted(folders, key=lambda item: item["size_gb"], reverse=True)[:20]}


def parse_jobs(text):
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    for index, line in enumerate(lines):
        headers = re.split(r"\s+", line)
        if headers and headers[0].upper() in {"JOBID", "JOB_ID", "ID"} and 2 <= len(headers) <= 12:
            rows = []
            for row in lines[index + 1:]:
                if re.match(r"^\d", row):
                    rows.append(re.split(r"\s+", row, maxsplit=len(headers) - 1))
            return {"columns": headers, "rows": rows[:100], "count": len(rows)}
    empty = bool(re.search(r"no\s+(?:(?:active|running|queued)\s+)*(?:jobs|tasks)|没有.*任务|暂无.*任务", text, re.I))
    return {"columns": [], "rows": [], "count": 0 if empty else None}


def ssh_error(detail):
    lower = detail.lower()
    if "permission denied" in lower or "no identities" in lower:
        return "SSH 密钥尚未解锁，请在页面的连接设置中解锁。"
    if "host key verification failed" in lower or "identification has changed" in lower:
        return "SSH 主机指纹校验失败。请先在本机核对 ssh gpu 的主机指纹。"
    if "could not resolve hostname" in lower:
        return "未找到 gpu SSH 入口，请先确认本机 ssh gpu 可以登录。"
    if any(word in lower for word in ("timed out", "refused", "connection closed", "unreachable", "reset")):
        return "集群连接不可用，请检查 本机 VPN 和 SSH 配置。"
    return detail.strip()[:500] or "SSH 查询未成功。"


class GroupGpuMonitor:
    def __init__(self, ssh_executable=None, snapshot_path=None, cache_seconds=10):
        self.ssh_host = os.environ.get("GROUP_GPU_SSH_HOST", "").strip()
        if self.ssh_host and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", self.ssh_host):
            raise ValueError("GROUP_GPU_SSH_HOST 必须是有效的本机 SSH 别名")
        self.ssh_executable = ssh_executable or os.environ.get("GROUP_GPU_SSH_PATH", "ssh")
        self.snapshot_path = Path(snapshot_path or DATA_DIR / "group_gpu_snapshot.json")
        self.cache_seconds = cache_seconds
        self._cache = None
        self._cache_at = 0
        self._lock = threading.Lock()
        self.connection = GroupConnection(self.ssh_host, self.ssh_executable)
        self._stop = threading.Event()
        self._thread = None

    def public_config(self):
        return {"configured": bool(self.ssh_host and (shutil.which(self.ssh_executable) or self.snapshot_path.is_file())),
                "ssh_host": self.ssh_host, "username": os.environ.get("GROUP_GPU_ACCOUNT"), "hardware": hardware({}),
                "read_only": True, "refresh_seconds": 30,
                "connection": self.connection.public(),
                "environment": "~/gpu-cluster/envs/torch260-cu124-py310"}

    def _query(self, command):
        direct = self.connection.query(command)
        if direct is not None:
            return direct
        try:
            result = subprocess.run(
                [self.ssh_executable, "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
                 "-o", "ConnectTimeout=6", "-o", "ServerAliveInterval=3", "-o", "ServerAliveCountMax=1",
                 self.ssh_host, command], capture_output=True, text=True, encoding="utf-8", errors="replace",
                timeout=12, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            return {"ok": result.returncode == 0, "text": result.stdout[:65536],
                    "error": ssh_error(result.stderr or result.stdout) if result.returncode else ""}
        except (OSError, subprocess.TimeoutExpired) as exc:
            return {"ok": False, "text": "", "error": "SSH 查询超时，请检查 VPN。" if isinstance(exc, subprocess.TimeoutExpired) else "本机无法启动 SSH。"}

    def collect(self):
        start = time.monotonic()
        with ThreadPoolExecutor(max_workers=4) as pool:
            queries = dict(zip(COMMANDS, pool.map(self._query, COMMANDS)))
        capacity = parse_capacity(queries["gpus"]["text"]) if queries["gpus"]["ok"] else parse_capacity("")
        ok = queries["gpus"]["ok"] and capacity["total"] is not None
        errors = [f"{name}: {query['error']}" for name, query in queries.items() if not query["ok"]]
        if queries["gpus"]["ok"] and capacity["total"] is None:
            errors.append("已连接，但卡数响应格式需要核对。原始输出保留在页面下方。")
        return {"schema": 1, "ok": ok, "fetched_at": now_iso(), "ssh_host": self.ssh_host,
                "hardware": hardware(capacity), "capacity": capacity, "disk": parse_disk(queries["disk"]["text"]),
                "jobs": parse_jobs(queries["jobs"]["text"]), "queries": queries,
                "warnings": errors, "error": errors[0] if errors else "",
                "metadata": self.connection.metadata(), "connection": self.connection.public(),
                "elapsed_ms": round((time.monotonic() - start) * 1000), "source": "automatic"}

    def _snapshot(self):
        try:
            if self.snapshot_path.stat().st_size > 512 * 1024:
                return None
            payload = json.loads(self.snapshot_path.read_text(encoding="utf-8-sig"))
            if payload.get("schema") != 1 or payload.get("ssh_host") != self.ssh_host:
                return None
            if not isinstance(payload.get("capacity"), dict) or not isinstance(payload.get("queries"), dict):
                return None
            age = (dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(payload["fetched_at"]).astimezone(dt.timezone.utc)).total_seconds()
            return {**payload, "age_seconds": max(0, round(age)), "stale": age > 90 or age < -60,
                    "source": "bridge", "cached": True}
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            return None

    def status(self, force=False):
        if not self.ssh_host:
            return {"ok": False, "error": "请在 .env.local 中设置 GROUP_GPU_SSH_HOST。"}
        snapshot = self._snapshot()
        if snapshot and not snapshot["stale"] and not self.connection.public()["unlocked"]:
            return {**snapshot, "connection": self.connection.public()}
        with self._lock:
            if not force and self._cache and time.monotonic() - self._cache_at < self.cache_seconds:
                return {**self._cache, "cached": True}
            fresh = self.collect()
            if not fresh["ok"] and snapshot:
                fresh = {**snapshot, "ok": False, "stale": True,
                         "error": fresh["error"] or "组内监控已停止；以下为上次采样。",
                         "warnings": ["以下数值为过期采样，不代表当前可用资源。", *fresh["warnings"]]}
            elif not fresh["ok"] and self._cache and self._cache.get("capacity", {}).get("total") is not None:
                fresh = {**self._cache, "ok": False, "stale": True, "error": fresh["error"],
                         "warnings": ["连接已中断，以下为上次采样。", *fresh["warnings"]]}
            else:
                fresh = {**fresh, "stale": False, "age_seconds": 0, "cached": False}
            self._cache, self._cache_at = fresh, time.monotonic()
            return {**fresh, "connection": self.connection.public()}

    def unlock(self, secret, remember=False):
        self.connection.unlock(secret, remember)
        return self.status(force=True)

    def start(self):
        if not self.ssh_host or (self._thread and self._thread.is_alive()):
            return
        self._stop.clear()
        def run():
            self.connection.try_saved()
            while not self._stop.is_set():
                try:
                    self.status(force=True)
                except Exception:
                    pass
                self._stop.wait(30)
        self._thread = threading.Thread(target=run, daemon=True, name="group-gpu-auto")
        self._thread.start()

    def stop(self):
        self._stop.set()
        self.connection.close()
