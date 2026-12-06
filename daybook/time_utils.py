"""Shared ISO time parsing. Legacy naive times mean the laptop's local time."""
import datetime as dt


def parse_time(value):
    if value in (None, ""):
        return None
    parsed = dt.datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
    return parsed.astimezone()


def normalize_time(value):
    parsed = parse_time(value)
    return parsed.isoformat(timespec="seconds") if parsed else None


def parse_bool(value):
    if isinstance(value, bool):
        return value
    if value in (0, 1):
        return bool(value)
    if isinstance(value, str) and value.strip().lower() in {"true", "false", "1", "0"}:
        return value.strip().lower() in {"true", "1"}
    raise ValueError("布尔值必须为 true 或 false")


def local_now():
    return dt.datetime.now().astimezone().replace(microsecond=0)
