#!/usr/bin/env python3
"""Read-only THU IE GPU monitor integration.

This module is adapted from the standalone THU IE GPU dashboard. It reads the
local THU_IE_GPU.md connection note, queries nvidia-smi over SSH, and returns a
sanitized payload for the Research Daybook frontend.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import math
import os
import re
import time
import warnings
import threading
from daybook.monitors.classify import gpu_state
from daybook.monitors import host_keys
from daybook.monitors.ie_telemetry import parse_xml, parse_host, parse_process_details
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

warnings.filterwarnings("ignore", category=DeprecationWarning)
warnings.filterwarnings("ignore", message=".*TripleDES.*")
warnings.filterwarnings("ignore", message=".*Blowfish.*")

try:
    import paramiko
except ImportError:  # pragma: no cover
    paramiko = None


BASE_DIR = Path(__file__).resolve().parents[2]
DEFAULT_CONFIG_PATH = BASE_DIR / "data" / "THU_IE_GPU.md"


@dataclass(frozen=True)
class AccountConfig:
    id: str
    username: str
    password: str = field(repr=False)
    home: str
    primary: bool = False


@dataclass(frozen=True)
class ServerConfig:
    ip: str
    accounts: list[AccountConfig]
    ports: dict[int, dict[str, str]]
    source_path: Path


def now_iso() -> str:
    return dt.datetime.now().astimezone().replace(microsecond=0).isoformat()


def config_candidates(explicit_path: str | Path | None = None) -> list[Path]:
    raw: list[str | Path | None] = [
        explicit_path,
        os.environ.get("THU_IE_GPU_CONFIG"),
        DEFAULT_CONFIG_PATH,
        BASE_DIR / "THU_IE_GPU.md",
    ]
    candidates: list[Path] = []
    seen: set[str] = set()
    for item in raw:
        if not item:
            continue
        path = Path(item).expanduser()
        key = str(path).lower()
        if key not in seen:
            candidates.append(path)
            seen.add(key)
    return candidates


def resolve_config_path(explicit_path: str | Path | None = None) -> Path:
    candidates = config_candidates(explicit_path)
    for path in candidates:
        if path.exists():
            return path
    return candidates[0] if candidates else DEFAULT_CONFIG_PATH


def parse_required(text: str, label: str) -> str:
    match = re.search(rf"{re.escape(label)}：`([^`]+)`", text)
    if not match:
        raise ValueError(f"Cannot find `{label}` in THU_IE_GPU.md")
    return match.group(1).strip()


def clean_cell(cell: str) -> str:
    return cell.strip().strip("`").strip()


def clean_secret(value: str) -> str:
    return value.strip().strip("`").strip()


def parse_accounts(text: str, default_home: str | None) -> list[AccountConfig]:
    accounts: list[AccountConfig] = []
    seen: set[str] = set()
    lines = text.splitlines()
    pattern_user = re.compile(r"^-\s*(?:用户名|账号)：(.+?)\s*$")
    pattern_pass = re.compile(r"^-\s*密码：(.+?)\s*$")

    for index, line in enumerate(lines):
        user_match = pattern_user.match(line.strip())
        if not user_match:
            continue
        username = clean_secret(user_match.group(1))
        password = None
        for next_line in lines[index + 1 : index + 4]:
            pass_match = pattern_pass.match(next_line.strip())
            if pass_match:
                password = clean_secret(pass_match.group(1))
                break
            if next_line.strip().startswith("## "):
                break
        if not username or not password or username in seen:
            continue
        primary = len(accounts) == 0
        home = default_home if primary and default_home else f"/home2/{username}"
        accounts.append(AccountConfig(id=username, username=username, password=password, home=home, primary=primary))
        seen.add(username)

    if not accounts:
        raise ValueError("Cannot parse any account from THU_IE_GPU.md")
    return accounts


def read_config(path: Path) -> ServerConfig:
    if not path.exists():
        raise RuntimeError(f"GPU config file not found: {path}")

    text = path.read_text(encoding="utf-8-sig")
    ip = parse_required(text, "服务器地址")
    home_match = re.search(r"默认登录目录：`([^`]+)`", text)
    default_home = home_match.group(1).strip() if home_match else None
    accounts = parse_accounts(text, default_home)

    ports: dict[int, dict[str, str]] = {}
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped.startswith("|"):
            continue
        cells = [clean_cell(cell) for cell in stripped.strip("|").split("|")]
        if len(cells) < 5 or not cells[0].isdigit():
            continue
        ports[int(cells[0])] = {
            "configured_host": cells[1],
            "os": cells[2],
            "gpu_config": cells[3],
            "cpu_memory": cells[4],
        }

    if not ports:
        raise ValueError("Cannot parse GPU server table from THU_IE_GPU.md")
    return ServerConfig(ip=ip, accounts=accounts, ports=ports, source_path=path)


def parse_int(value: str | None) -> int | None:
    if value is None:
        return None
    value = value.strip()
    if not value or value in {"[N/A]", "N/A", "Not Supported", "[Not Supported]"}:
        return None
    try:
        return int(float(value))
    except (ValueError, OverflowError):
        return None


def parse_float(value: str | None) -> float | None:
    if value is None:
        return None
    value = value.strip()
    if not value or value in {"[N/A]", "N/A", "Not Supported", "[Not Supported]"}:
        return None
    try:
        number = float(value)
        return number if math.isfinite(number) else None
    except ValueError:
        return None


def csv_rows(lines: list[str]) -> list[list[str]]:
    if not lines:
        return []
    return list(csv.reader(io.StringIO("\n".join(lines))))


def ordered_ports(config: ServerConfig, requested: list[int] | None) -> list[int]:
    if requested:
        ports=list(dict.fromkeys(int(p) for p in requested))
        unknown=set(ports)-set(config.ports)
        if unknown: raise ValueError("未配置的 GPU 端口："+", ".join(map(str,sorted(unknown))))
        return ports
    return list(config.ports)


def account_by_id(config: ServerConfig, account_id: str | None) -> AccountConfig:
    if account_id is not None and not isinstance(account_id,str): raise ValueError("账号 ID 必须为字符串")
    if not account_id:
        return config.accounts[0]
    for account in config.accounts:
        if account.id == account_id:
            return account
    available = ", ".join(account.id for account in config.accounts)
    raise ValueError(f"Unknown account `{account_id}`. Available accounts: {available}")


def connect_ssh(config: ServerConfig, account: AccountConfig, port: int, timeout: int):
    if paramiko is None:
        raise RuntimeError("paramiko is not installed. Run: pip install paramiko")
    client = paramiko.SSHClient()
    host_keys.configure(client)
    try:
        client.connect(
            config.ip,
            port=port,
            username=account.username,
            password=account.password,
            look_for_keys=False,
            allow_agent=False,
            timeout=timeout,
            banner_timeout=timeout,
            auth_timeout=timeout,
        )
    except Exception:
        client.close()
        raise
    return client


def run_remote(client: Any, command: str, timeout: int) -> tuple[int, str, str]:
    stdin, stdout, stderr = client.exec_command(command, timeout=timeout)
    del stdin
    code = stdout.channel.recv_exit_status()
    out = stdout.read().decode("utf-8", errors="replace")
    err = stderr.read().decode("utf-8", errors="replace")
    return code, out, err


def query_server(config: ServerConfig, account: AccountConfig, port: int, connect_timeout: int, command_timeout: int) -> dict[str, Any]:
    started = time.perf_counter()
    base: dict[str, Any] = {
        "port": port,
        "ip": config.ip,
        "configured": config.ports.get(port, {}),
        "ok": False,
        "host": None,
        "queried_at": now_iso(),
        "account": {"id": account.id, "username": account.username, "home": account.home, "primary": account.primary},
        "latency_ms": None,
        "gpus": [],
        "processes": [],
        "error": None,
    }
    command = r"""
printf '__HOST__%s\n' "$(hostname 2>/dev/null || printf unknown)"
printf '__USER__%s\n' "$(whoami 2>/dev/null || printf unknown)"
printf '__PWD__%s\n' "$(pwd 2>/dev/null || true)"
printf '__UPTIME__%s\n' "$(uptime -p 2>/dev/null || true)"
printf '__CPU__%s\n' "$(getconf _NPROCESSORS_ONLN 2>/dev/null || true)"
printf '__LOAD__%s\n' "$(cat /proc/loadavg 2>/dev/null || true)"
printf '__MEMINFO__%s\n' "$(awk '/^(MemTotal|MemAvailable):/ {printf "%s=%s ", $1, $2}' /proc/meminfo 2>/dev/null || true)"
printf '__KERNEL__%s\n' "$(uname -r 2>/dev/null || true)"
printf '__OS__%s\n' "$(awk -F= '/^PRETTY_NAME=/ {gsub(/"/, "", $2); print $2}' /etc/os-release 2>/dev/null || true)"
printf '__FS__%s\n' "$(df -P -B1 "$HOME" 2>/dev/null | tail -n 1)"
printf '__GPU__\n'
if ! nvidia-smi --query-gpu=index,uuid,name,memory.total,memory.used,memory.free,utilization.gpu,utilization.memory,temperature.gpu,power.draw,power.limit,pstate,driver_version --format=csv,noheader,nounits; then
  exit 10
fi
printf '__PROCS__\n'
if proc_data=$(nvidia-smi --query-compute-apps=gpu_uuid,pid,process_name,used_memory --format=csv,noheader,nounits 2>/dev/null); then
  printf '%s\n' "$proc_data"
else
  printf "__PROCS_ERROR__\n"
fi
printf '__PROCESS_DETAILS__\n'
pids=$(printf '%s\n' "$proc_data" | awk -F, '{gsub(/ /,"",$2); if ($2 ~ /^[0-9]+$/) {if (seen[$2]++ == 0) {printf "%s%s", sep, $2; sep=","}}}')
# ps defaults to an 8-character USER column and truncates logins with +.
if [ -n "$pids" ]; then ps -ww -p "$pids" -o pid=,user:256=,pcpu=,pmem=,etime=,comm= 2>/dev/null || true; fi
printf '__GPU_XML__\n'
nvidia-smi -q -x 2>/dev/null || true
"""
    client = None
    try:
        client = connect_ssh(config, account, port, timeout=connect_timeout)
        code, out, err = run_remote(client, command, timeout=command_timeout)
        base["latency_ms"] = round((time.perf_counter() - started) * 1000)
        if code != 0:
            raise RuntimeError((err or out).strip() or f"remote command exited with {code}")

        gpu_lines: list[str] = []
        proc_lines: list[str] = []
        detail_lines = []
        xml_lines = []
        host_headers = {}
        section = None
        for raw_line in out.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            if line.startswith("__HOST__"):
                base["host"] = line.removeprefix("__HOST__").strip()
            elif line.startswith("__USER__"):
                base["remote_user"] = line.removeprefix("__USER__").strip()
            elif line.startswith("__PWD__"):
                base["remote_pwd"] = line.removeprefix("__PWD__").strip()
            elif line.startswith("__UPTIME__"):
                base["uptime"] = line.removeprefix("__UPTIME__").strip()
            elif match := re.match(r"^__(CPU|LOAD|MEMINFO|KERNEL|OS|FS)__(.*)$", line):
                host_headers[match.group(1)] = match.group(2).strip()
            elif line == "__GPU__":
                section = "gpu"
            elif line == "__PROCS__":
                section = "procs"
            elif line == "__PROCESS_DETAILS__":
                section = "details"
            elif line == "__GPU_XML__":
                section = "xml"
            elif section == "gpu":
                gpu_lines.append(line)
            elif section == "procs":
                proc_lines.append(line)
            elif section == "details":
                detail_lines.append(line)
            elif section == "xml":
                xml_lines.append(line)

        process_query_ok="__PROCS_ERROR__" not in out
        process_details = parse_process_details(detail_lines)
        extra_telemetry = parse_xml("\n".join(xml_lines))
        base["system"] = parse_host(host_headers)
        base["telemetry_available"] = bool(extra_telemetry)
        processes = []
        by_uuid: dict[str, list[dict[str, Any]]] = {}
        for row in csv_rows(proc_lines):
            if len(row) < 4:
                continue
            gpu_uuid, pid, process_name, used_memory = [item.strip() for item in row[:4]]
            process = {
                "gpu_uuid": gpu_uuid,
                "pid": parse_int(pid),
                "process_name": process_name,
                "used_memory_mib": parse_int(used_memory),
                **process_details.get(parse_int(pid), {}),
            }
            processes.append(process)
            by_uuid.setdefault(gpu_uuid, []).append(process)

        gpus = []
        for row in csv_rows(gpu_lines):
            if len(row) < 13:
                continue
            index, uuid, name, total, used, free, gpu_util, mem_util, temp, draw, limit, pstate, driver = [
                item.strip() for item in row[:13]
            ]
            total_mib = parse_int(total) or 0
            used_mib = parse_int(used)
            free_mib = parse_int(free)
            if free_mib is None and used_mib is not None: free_mib=max(total_mib-used_mib,0)
            gpu_processes = by_uuid.get(uuid, [])
            util_pct = parse_int(gpu_util)
            classification=gpu_state({"memory_used_mib":used_mib,"utilization_gpu_pct":util_pct,"processes":gpu_processes,"process_query_ok":process_query_ok})
            idle=classification=="idle"
            gpus.append(
                {
                    "index": parse_int(index),
                    "uuid": uuid,
                    "name": name,
                    "memory_total_mib": total_mib,
                    "memory_used_mib": used_mib,
                    "memory_free_mib": free_mib,
                    "utilization_gpu_pct": util_pct,
                    "utilization_memory_pct": parse_int(mem_util),
                    "temperature_c": parse_int(temp),
                    "power_draw_w": parse_float(draw),
                    "power_limit_w": parse_float(limit),
                    "pstate": pstate,
                    "driver_version": driver,
                    "process_count": len(gpu_processes),
                    "processes": gpu_processes,
                    "idle_default": idle,
                    "state_default": classification,
                    "process_query_ok":process_query_ok,
                    "telemetry": extra_telemetry.get(uuid, {}),
                }
            )

        base["ok"] = True
        base["gpus"] = gpus
        base["processes"] = processes
        return base
    except Exception as exc:
        base["latency_ms"] = round((time.perf_counter() - started) * 1000)
        base["error"] = f"{type(exc).__name__}: {exc}"
        if isinstance(exc,host_keys.HostKeyApprovalNeeded): base["host_key"]=exc.details
        return base
    finally:
        if client is not None:
            client.close()


class GpuMonitor:
    def __init__(self, config_path: str | Path | None = None, connect_timeout: int = 8, command_timeout: int = 20):
        self.config_path = config_path
        self.connect_timeout = connect_timeout
        self.command_timeout = command_timeout
        self._executor=ThreadPoolExecutor(max_workers=6,thread_name_prefix="ie-gpu")
        self._cache={}
        self._cache_guard=threading.Lock()
        self._query_locks={}

    def load_config(self) -> ServerConfig:
        return read_config(resolve_config_path(self.config_path))

    def public_config(self) -> dict[str, Any]:
        path = resolve_config_path(self.config_path)
        if not path.exists():
            return {
                "configured": False,
                "paramikoAvailable": paramiko is not None,
                "configPath": str(path),
                "accounts": [],
                "ports": [],
                "default_ports": [],
                "fetched_at": now_iso(),
                "error": "THU_IE_GPU.md not found",
            }

        config = read_config(path)
        ports = ordered_ports(config, None)
        default_account = config.accounts[0]
        return {
            "configured": True,
            "paramikoAvailable": paramiko is not None,
            "configPath": str(config.source_path),
            "ip": config.ip,
            "user": default_account.username,
            "home": default_account.home,
            "accounts": [
                {
                    "id": account.id,
                    "username": account.username,
                    "home": account.home,
                    "primary": account.primary,
                }
                for account in config.accounts
            ],
            "default_account": default_account.id,
            "ports": [{"port": port, **config.ports[port]} for port in ports],
            "default_ports": ports,
            "fetched_at": now_iso(),
        }

    def _query_cached(self,config,account,port):
        key=(config.ip,account.id,port)
        with self._cache_guard: lock=self._query_locks.setdefault(key,threading.Lock())
        with lock:
            cached=self._cache.get(key)
            if cached and time.monotonic()-cached[0]<5:
                return {**cached[1],"cached":True}
            result=query_server(config,account,port,self.connect_timeout,self.command_timeout)
            self._cache[key]=(time.monotonic(),result)
            return result

    def status(self, account_id: str | None = None, requested_ports: list[int] | None = None) -> dict[str, Any]:
        config = self.load_config()
        account = account_by_id(config, account_id)
        ports = ordered_ports(config, requested_ports)
        started = time.perf_counter()
        futures={self._executor.submit(self._query_cached,config,account,port):port for port in ports}
        by_port={}
        for future in as_completed(futures):
            result=future.result(); by_port[result["port"]]=result
        servers = [by_port[port] for port in ports if port in by_port]

        total = sum(len(server["gpus"]) for server in servers)
        idle = sum(1 for server in servers for gpu in server["gpus"] if gpu.get("idle_default"))
        return {
            "fetched_at": now_iso(),
            "elapsed_ms": round((time.perf_counter() - started) * 1000),
            "summary": {
                "servers": len(servers),
                "reachable_servers": sum(1 for server in servers if server["ok"]),
                "errors": sum(1 for server in servers if not server["ok"]),
                "gpus": total,
                "idle_default": idle,
                "busy_default": sum(gpu.get("state_default")=="busy" for server in servers for gpu in server["gpus"]),
                "unknown":sum(gpu.get("state_default")=="unknown" for server in servers for gpu in server["gpus"]),
            },
            "account": {"id": account.id, "username": account.username, "home": account.home, "primary": account.primary},
            "servers": servers,
        }


def parse_ports_query(query: dict[str, list[str]]) -> list[int] | None:
    raw_values = query.get("ports") or query.get("port")
    if not raw_values:
        return None
    ports = []
    for raw in raw_values:
        for item in raw.split(","):
            item = item.strip()
            if item:
                ports.append(int(item))
    return ports or None


def parse_account_query(query: dict[str, list[str]]) -> str | None:
    raw = query.get("account")
    if not raw:
        return None
    value = raw[0].strip()
    return value or None
