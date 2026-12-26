#!/usr/bin/env python3
"""Run manually INSIDE an existing GPU job. No login, submission or network calls."""
import argparse
import csv
import ctypes
import json
import math
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time
import uuid


def visible_uuids():
    """CUDA respects the allocation's visibility and local device numbering."""
    cuda = ctypes.CDLL("libcuda.so.1")

    def check(code):
        if code:
            raise RuntimeError("CUDA device discovery failed (code %s)" % code)

    check(cuda.cuInit(0))
    count = ctypes.c_int()
    check(cuda.cuDeviceGetCount(ctypes.byref(count)))
    if count.value < 1:
        raise RuntimeError("No GPUs visible inside this job")
    result = []
    for index in range(count.value):
        device = ctypes.c_int()
        check(cuda.cuDeviceGet(ctypes.byref(device), index))
        identity = ctypes.create_string_buffer(16)
        check(cuda.cuDeviceGetUuid(ctypes.byref(identity), device))
        result.append("GPU-" + str(uuid.UUID(bytes=identity.raw)))
    return result


def query(ids, kind, fields):
    result = subprocess.run(["nvidia-smi", "-i", ",".join(ids), "--query-" + kind + "=" + fields,
                             "--format=csv,noheader,nounits"], capture_output=True, timeout=8, check=True)
    return list(csv.reader(result.stdout.decode("utf-8", "replace").splitlines(), skipinitialspace=True))


def number(text):
    try:
        value = float(text)
        if math.isfinite(value):
            return int(value) if value.is_integer() else value
    except ValueError:
        pass
    return None


def process_details(pids):
    if not pids:
        return {}
    try:
        output = subprocess.run(["ps", "-ww", "-p", ",".join(sorted(pids)),
                                 "-o", "pid=,user:256=,pcpu=,pmem=,etime="],
                                timeout=4, capture_output=True).stdout.decode("utf-8", "replace")
    except (OSError, subprocess.SubprocessError):
        return {}
    result = {}
    for line in output.splitlines():
        parts = line.split()
        if len(parts) == 5:
            pid, user, cpu, ram, elapsed = parts
            result[pid] = dict(owner=user, cpu_pct=number(cpu), host_memory_pct=number(ram), elapsed=elapsed)
    return result


def sample(job, ids):
    rows = query(ids, "gpu", "index,uuid,name,memory.total,memory.used,memory.free,utilization.gpu,"
                 "utilization.memory,temperature.gpu,power.draw,power.limit,pstate,driver_version")
    cards = {}
    for row in rows:
        if len(row) != 13 or row[1] not in ids:
            continue
        index, key, name, total, used, free, load, mem, temp, watts, limit, state, driver = row
        cards[key] = dict(index=int(index), uuid=key, name=name, memory_total_mib=number(total),
                          memory_used_mib=number(used), memory_free_mib=number(free),
                          utilization_gpu_pct=number(load), utilization_memory_pct=number(mem),
                          temperature_c=number(temp), power_draw_w=number(watts), power_limit_w=number(limit),
                          pstate=state, driver_version=driver, process_query_ok=False, processes=[])
    if not cards:
        raise RuntimeError("No matching nvidia-smi devices")
    try:
        apps = query(ids, "compute-apps", "gpu_uuid,pid,process_name,used_memory")
        valid = [r for r in apps if len(r) == 4 and r[0] in cards and r[1].isdigit()][:256]
        details = process_details({r[1] for r in valid})
        for card in cards.values():
            card["process_query_ok"] = len(valid) == len(apps)
        for key, pid, name, used in valid:
            cards[key]["processes"].append(dict(pid=int(pid), process_name=name[:512],
                                                used_memory_mib=number(used), **details.get(pid, {})))
    except (OSError, subprocess.SubprocessError):
        pass
    return dict(schema=1, job=job, host=socket.gethostname(), at=int(time.time()), gpus=list(cards.values()))


def publish(path, payload):
    # Atomic replacement keeps an interrupted write from becoming a partial sample.
    with tempfile.NamedTemporaryFile("w", dir=str(path.parent), delete=False, encoding="utf-8") as stream:
        tmp = Path(stream.name)
    try:
        with tmp.open("w", encoding="utf-8") as stream:
            json.dump(payload, stream, ensure_ascii=False, allow_nan=False)
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            tmp.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--job-id", default=os.environ.get("SLURM_JOB_ID") or os.environ.get("SLURM_JOBID"))
    parser.add_argument("--once", action="store_true", help="Take one sample and exit")
    parser.add_argument("--interval", default=15, type=int, help="Seconds between samples (5 to 60)")
    args = parser.parse_args()
    if not re.fullmatch(r"[pP]?[0-9]{1,20}(?:_[0-9]{1,10})?", args.job_id or ""):
        parser.error("Run inside a GPU job. If SLURM_JOB_ID is hidden, pass --job-id with your running job ID.")
    if not 5 <= args.interval <= 60:
        parser.error("Interval must be between 5 and 60 seconds")
    ids = visible_uuids()
    folder = Path.home() / ".daybook-gpu"
    folder.mkdir(mode=0o700, exist_ok=True)
    if folder.is_symlink() or not folder.is_dir() or folder.stat().st_uid != os.getuid():
        raise RuntimeError("Expected a private ~/.daybook-gpu directory")
    path = folder / (args.job_id + ".json")
    print("Sampling %d visible GPU(s) for job %s. Ctrl+C to stop." % (len(ids), args.job_id), flush=True)
    while True:
        publish(path, sample(args.job_id, ids))
        if args.once:
            break
        time.sleep(args.interval)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (OSError, subprocess.SubprocessError, RuntimeError, ValueError) as exc:
        sys.exit("GPU sampling stopped: " + str(exc))
