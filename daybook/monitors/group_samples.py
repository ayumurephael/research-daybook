"""Read bounded, short-lived snapshots created manually inside existing GPU jobs."""
import datetime as dt
import json
import math
import posixpath
import re
import stat
import time

import paramiko

MAX_BYTES = 256 * 1024
MAX_AGE = 75
JOB = re.compile(r"[pP]?[0-9]{1,20}(?:_[0-9]{1,10})?")


def number(value, maximum=10**9):
    if type(value) in (float, int) and 0 <= value <= maximum and math.isfinite(value):
        return value
    return None


def text(value, length=128):
    return value[:length] if isinstance(value, str) else ""


def parse_device(raw):
    if not isinstance(raw, dict) or type(raw.get("index")) is not int or number(raw["index"], 255) is None:
        return None
    card = {"index": raw["index"]}
    for key in ("uuid", "name", "pstate", "driver_version"):
        card[key] = text(raw.get(key))
    for key in ("memory_total_mib", "memory_used_mib", "memory_free_mib", "power_draw_w", "power_limit_w",
                "temperature_c", "utilization_gpu_pct", "utilization_memory_pct"):
        card[key] = number(raw.get(key), 100 if key.endswith("_pct") else 10**9)
    processes = raw.get("processes")
    card["process_query_ok"] = raw.get("process_query_ok") is True and isinstance(processes, list)
    card["processes"] = []
    if card["process_query_ok"]:
        for item in processes[:256]:
            if not isinstance(item, dict) or type(item.get("pid")) is not int or not number(item["pid"]):
                card["process_query_ok"] = False
                break
            card["processes"].append({
                "pid": item["pid"], "owner": text(item.get("owner"), 256),
                "process_name": text(item.get("process_name"), 512), "elapsed": text(item.get("elapsed")),
                "used_memory_mib": number(item.get("used_memory_mib")), "cpu_pct": number(item.get("cpu_pct")),
                "host_memory_pct": number(item.get("host_memory_pct"), 100),
            })
    card["process_count"] = len(card["processes"]) if card["process_query_ok"] else None
    return card


def parse_sample(raw, job, now):
    payload = json.loads(raw)
    if not isinstance(payload, dict) or payload.get("schema") != 1 or payload.get("job") != job:
        return None
    at, cards = payload.get("at"), payload.get("gpus")
    if type(at) is not int or not -15 <= now - at <= MAX_AGE or not isinstance(cards, list):
        return None
    devices = {}
    for item in cards[:32]:
        card = parse_device(item)
        if card:
            devices[card["index"]] = card
    if devices:
        return {"job": job, "host": text(payload.get("host")),
                "queried_at": dt.datetime.fromtimestamp(at, dt.timezone.utc).isoformat(),
                "gpus": sorted(devices.values(), key=lambda card: card["index"])}


def read_samples(connection, jobs, capacity):
    if capacity.get("running") == 0 or jobs.get("count") == 0:
        return {"state": "idle", "servers": []}
    columns = jobs.get("columns") or []
    if not columns:
        return {"state": "unavailable", "servers": []}
    state = next((columns.index(key) for key in ("ST", "STATE", "STATUS") if key in columns), None)
    ids = set()
    for row in jobs["rows"]:
        if state is not None and (state >= len(row) or row[state].upper() not in {"R", "RUNNING"}):
            continue
        if row and JOB.fullmatch(row[0]):
            ids.add(row[0])
    if not ids:
        return {"state": "idle", "servers": []}
    now = time.time()
    result = {"state": "missing", "servers": []}
    try:
        ssh = connection.client()
        if ssh is None:
            return {"state": "locked", "servers": []}
        with ssh.open_sftp() as sftp:
            sftp.get_channel().settimeout(6)
            home = sftp.normalize(".")
            directory = posixpath.join(home, ".daybook-gpu")
            if home == "/" or not stat.S_ISDIR(sftp.lstat(directory).st_mode) or sftp.normalize(directory) != directory:
                return {"state": "invalid", "servers": []}
            for job in sorted(ids)[:16]:
                path = posixpath.join(directory, job + ".json")
                try:
                    entry = sftp.lstat(path)
                    if not stat.S_ISREG(entry.st_mode) or not 0 < entry.st_size <= MAX_BYTES or sftp.normalize(path) != path:
                        result["state"] = "invalid"
                        continue
                    with sftp.open(path, "rb") as stream:
                        data = stream.read(MAX_BYTES + 1)
                    sample = parse_sample(data, job, now) if len(data) <= MAX_BYTES else None
                    if sample:
                        result["servers"].append(sample)
                    else:
                        result["state"] = "expired"
                except FileNotFoundError:
                    continue
                except (ValueError, RecursionError, TypeError):
                    result["state"] = "invalid"
    except FileNotFoundError:
        pass
    except (OSError, EOFError, ValueError, paramiko.SSHException):
        result["state"] = "unavailable"
    if result["servers"]:
        result["state"] = "live"
    return result
