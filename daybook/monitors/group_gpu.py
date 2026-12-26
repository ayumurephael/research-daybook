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
from daybook.monitors.group_samples import read_samples

COMMANDS = ("gpus", "jobs", "help")


def hardware(capacity):
    return {"node": capacity.get("node"), "gpu_count": capacity.get("total"),
            "partition": os.environ.get("GROUP_GPU_PARTITION"), "model": os.environ.get("GROUP_GPU_MODEL"),
            "memory_per_gpu_gb": os.environ.get("GROUP_GPU_MEMORY_GB")}


def now_iso():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def parse_group_cards(text):
    """The lab table reports GB, with the final column holding the full owner list."""
    devices = {}
    pattern = re.compile(r"^\s*(?:GPU\s*)?(\d+)\s+(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)\s*GB"
                         r"\s+(\d+(?:\.\d+)?)%\s+(.+?)\s*$", re.I)
    for line in text.splitlines():
        match = pattern.match(line)
        if not match:
            continue
        index = int(match[1])
        used, total, load = map(float, match.group(2, 3, 4))
        if index >= 256 or not (0 <= used <= total <= 10**6 and total > 0 and 0 <= load <= 100):
            continue
        owners = "" if match[5] in {"-", "—"} else match[5]
        devices[index] = dict(index=index, used_gb=used, total_gb=total, free_gb=round(total-used, 3),
                              utilization_gpu_pct=load, owners=owners, occupied=bool(owners or used or load))
    return [devices[index] for index in sorted(devices)]


def parse_capacity(text):
    def number(pattern):
        match = re.search(pattern, text, re.I | re.M)
        return int(match.group(1)) if match else None

    cap = number(r"(?:Your\s+)?GPU\s+cap\s*:\s*(\d+)")
    if cap is not None and cap > 256:
        cap = None
    header = re.search(r"shares\s+([\w.-]+)'s\s+(\d+)\s+GPUs?", text, re.I)
    cards = parse_group_cards(text)
    if header or cards or re.search("GPU sharing is on", text, re.I):
        total = int(header[2]) if header else len(cards)
        complete = 0 < total <= 256 and len(cards) == total
        held = number(r"You hold\s*:\s*(\d+)")
        available = number(r"You can add\s*:\s*(\d+)")
        if available is not None and (cap is None or held is None or available > max(0, cap-held)):
            available = None
        return {"node": header[1] if header else None, "shared": True, "total": total if 0 < total <= 256 else None,
                "free": None, "allocated": None, "running": held, "waiting": None, "cap": cap,
                "can_start": available, "idle": sum(not card["occupied"] for card in cards) if complete else None,
                "cards": cards}

    node = re.search(r"^\s*Free on\s+(\S+)\s+now\s*:\s*(\d+)\s+of\s+(\d+)", text, re.I | re.M)
    free = int(node[2]) if node else None
    total = int(node[3]) if node else None
    running = number(r"You are using\s*:\s*(\d+)\s+running")
    waiting = number(r"You are using\s*:\s*\d+\s+running\s*,\s*(\d+)\s+waiting")
    available = number(r"You can start now\s*:\s*(\d+)")
    if total is None or free is None or not 0 <= free <= total <= 256:
        total = free = None
    if available is not None and (free is None or available > free or cap is None or available > cap or (running is not None and available > max(cap - running, 0))):
        available = None
    return {"node": node[1] if node else None, "total": total, "free": free, "allocated": total - free if total is not None else None,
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
        pair = re.search(r"(?:disk|usage|used|folder uses|磁盘)[^\n]*?([\d.]+)\s*(TiB|TB|GiB|GB|MiB|MB|[GMT])\s*(?:/|of)\s*([\d.]+)\s*(TiB|TB|GiB|GB|MiB|MB|[GMT])", text, re.I)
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
        headers = re.split(r"\s+", line.upper().replace("JOB ID", "JOBID"))
        if headers and headers[0].upper() in {"JOBID", "JOB_ID", "ID"} and 2 <= len(headers) <= 12:
            rows = []
            for row in lines[index + 1:]:
                if re.match(r"^[pP]?\d+(?:_\d+)?\s", row):
                    rows.append(re.split(r"\s+", row, maxsplit=len(headers) - 1))
            return {"columns": headers, "rows": rows[:100], "count": len(rows)}
    empty = bool(re.search(r"no\s+(?:(?:active|running|queued|waiting|or|pending)\s+)*(?:jobs|tasks)|没有.*任务|暂无.*任务", text, re.I))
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
        return "集群连接不可用，请检查校园网直连或 VPN 入口。"
    return detail.strip()[:500] or "SSH 查询未成功。"


class GroupGpuMonitor:
    def __init__(self, ssh_executable=None, snapshot_path=None, cache_seconds=10):
        self.ssh_host = os.environ.get("GROUP_GPU_SSH_HOST", "").strip()
        if self.ssh_host and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", self.ssh_host):
            raise ValueError("GROUP_GPU_SSH_HOST 必须是有效的本机 SSH 别名")
        self.account_name = os.environ.get("GROUP_GPU_ACCOUNT", "").strip()
        self.ssh_executable = ssh_executable or os.environ.get("GROUP_GPU_SSH_PATH", "ssh")
        self.snapshot_path = Path(snapshot_path or DATA_DIR / "group_gpu_snapshot.json")
        self.cache_seconds = cache_seconds
        self._cache = None
        self._cache_at = 0
        self._lock = threading.Lock()
        aliases = os.environ.get("GROUP_GPU_SSH_ALIASES", "").split(",")
        self.aliases = list(dict.fromkeys(name.strip() for name in [*aliases, self.ssh_host] if name.strip()))
        if any(not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", name) for name in self.aliases):
            raise ValueError("GROUP_GPU_SSH_ALIASES 只接受逗号分隔的本机 SSH 别名。")
        self.connection = GroupConnection(self.ssh_host, self.ssh_executable)
        self._disk_lock = threading.Lock()
        self._disk_result = None
        self._disk_at = 0
        self._disk_pending = False
        self._stop = threading.Event()
        self._thread = None

    def select_entry(self, name):
        if not self.ssh_host or name not in self.aliases:
            raise ValueError("请选择本机已配置的 Group GPU 入口。")
        with self._lock:
            if name != self.ssh_host:
                connection = GroupConnection(name, self.ssh_executable)
                connection.target()
                self.connection.close()
                self.connection = connection
                self.ssh_host = name
                self._cache = None
                with self._disk_lock:
                    self._disk_result = None
                    self._disk_at = 0
                    self._disk_pending = False
        return self.public_config()

    def public_config(self):
        return {"configured": bool(self.ssh_host and (shutil.which(self.ssh_executable) or self.snapshot_path.is_file())),
                "ssh_host": self.ssh_host, "aliases": self.aliases, "username": self.account_name, "hardware": hardware({}),
                "read_only": True, "refresh_seconds": 30,
                "connection": self.connection.public(),
                "environment": "~/gpu-cluster/envs/torch260-cu124-py310"}

    def _query(self, command, connection=None):
        connection = connection or self.connection
        direct = connection.query(command)
        if direct is not None:
            return direct
        try:
            result = subprocess.run(
                [self.ssh_executable, "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
                 "-o", "ConnectTimeout=6", "-o", "ServerAliveInterval=3", "-o", "ServerAliveCountMax=1",
                 connection.alias, command], capture_output=True, text=True, encoding="utf-8", errors="replace",
                timeout=55 if command == "disk" else 12, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            return {"ok": result.returncode == 0, "text": result.stdout[:65536],
                    "error": ssh_error(result.stderr or result.stdout) if result.returncode else ""}
        except (OSError, subprocess.TimeoutExpired) as exc:
            return {"ok": False, "text": "", "error": "SSH 查询超时，请检查 VPN。" if isinstance(exc, subprocess.TimeoutExpired) else "本机无法启动 SSH。"}

    def _refresh_disk(self, connection):
        # "lab disk" may scan a large home for tens of seconds. Never block GPU refreshes.
        try:
            result = self._query("disk", connection)
        except Exception:
            result = {"ok": False, "text": "", "error": "磁盘统计暂时不可用。"}
        with self._disk_lock:
            if connection is self.connection:
                self._disk_result = {**result, "fetched_at": now_iso()}
                self._disk_at = time.monotonic()
                self._disk_pending = False

    def _disk(self):
        with self._disk_lock:
            if not self._disk_pending and (not self._disk_result or time.monotonic() - self._disk_at > 180):
                self._disk_pending = True
                threading.Thread(target=self._refresh_disk, args=(self.connection,), daemon=True,
                                 name="group-disk").start()
            return {**(self._disk_result or {"ok": False, "text": "", "error": ""}), "pending": self._disk_pending}

    def collect(self):
        start = time.monotonic()
        with ThreadPoolExecutor(max_workers=4) as pool:
            queries = dict(zip(COMMANDS, pool.map(self._query, COMMANDS)))
        capacity = parse_capacity(queries["gpus"]["text"]) if queries["gpus"]["ok"] else parse_capacity("")
        ok = queries["gpus"]["ok"] and capacity["total"] is not None
        errors = list(dict.fromkeys(query["error"] or f"{name} 未返回有效响应" for name, query in queries.items() if not query["ok"]))
        if queries["gpus"]["ok"] and capacity["total"] is None:
            errors.append("已连接，但卡数响应格式需要核对。原始输出保留在页面下方。")
        if capacity.get("shared") and len(capacity["cards"]) != capacity["total"]:
            errors.append("部分显卡未返回完整读数，整机空闲数暂不可用。")
        queries["disk"] = self._disk() if ok else {"ok": False, "text": ""}
        jobs = parse_jobs(queries["jobs"]["text"] if queries["jobs"]["ok"] else "")
        samples = read_samples(self.connection, jobs, capacity) if ok and queries["jobs"]["ok"] else None
        return {"schema": 1, "ok": ok, "fetched_at": now_iso(), "ssh_host": self.ssh_host,
                "hardware": hardware(capacity), "capacity": capacity, "disk": parse_disk(queries["disk"]["text"]),
                "jobs": jobs, "samples": samples, "queries": queries,
                "warnings": errors, "error": errors[0] if errors else "",
                "metadata": self.connection.metadata() if any(q["ok"] for q in queries.values()) else {}, "connection": self.connection.public(),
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
            if payload["queries"].get("jobs", {}).get("ok"):
                payload["jobs"] = parse_jobs(payload["queries"]["jobs"].get("text") or "")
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
                cached = {**self._cache, "cached": True, "connection": self.connection.public()}
                with self._disk_lock:
                    if cached.get("ok") and self._disk_result:
                        cached["disk"] = parse_disk(self._disk_result["text"])
                        cached["queries"] = {**cached["queries"], "disk": {**self._disk_result, "pending": self._disk_pending}}
                return cached
            fresh = self.collect()
            if not fresh["ok"]:
                previous = [item for item in (self._cache, snapshot)
                            if item and item.get("capacity", {}).get("total") is not None]
                if previous:
                    def stamp(item):
                        return dt.datetime.fromisoformat(item["fetched_at"]).timestamp()
                    latest = max(previous, key=stamp)
                    fresh = {**latest, "ok": False, "stale": True, "samples": None,
                             "age_seconds": max(0, round(time.time() - stamp(latest))),
                             "error": fresh["error"] or "调度状态暂时不可用。",
                             "warnings": ["以下为上次采样，当前可申请数量未知。", *fresh["warnings"]]}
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
