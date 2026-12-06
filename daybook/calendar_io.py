"""RFC 5545 VEVENT exchange: a task deadline is an event start."""
import base64
import datetime as dt
import json
import re
from zoneinfo import ZoneInfo
from daybook import server as core
from daybook.time_utils import parse_time


def ics_escape(value):
    return str(value or "").replace("\\","\\\\").replace("\n","\\n").replace(",","\\,").replace(";","\\;")


def ics_unescape(value):
    return re.sub(r"\\([\\,;nN])",lambda m:"\n" if m[1] in "nN" else m[1],value)


def fold_ics_line(line):
    result=[]; current=""
    for char in line:
        if len((current+char).encode("utf-8"))>74:
            result.append(current); current=" "
        current+=char
    return result+[current]


def parse_entry_datetime(value):
    return parse_time(value)


def ics_datetime(value):
    if not value:
        return core.today_iso().replace("-",""),True
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}",str(value)):
        dt.date.fromisoformat(value)
        return value.replace("-",""),True
    return parse_time(value).astimezone(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ"),False


def entry_resources_text(entry):
    resources=entry.get("resources") or {}
    return "\n".join(f"{k}: {v}" for k,values in resources.items() for v in (values if isinstance(values,list) else [values]) if v)


def export_calendar_ics():
    with core.connect() as conn:
        entries=[core.row_to_entry(r) for r in conn.execute("SELECT * FROM entries WHERE archived=0 ORDER BY capture_date,id")]
    lines=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Research Daybook//Calendar//ZH-CN","CALSCALE:GREGORIAN","METHOD:PUBLISH","X-WR-CALNAME:Research Daybook"]
    for entry in entries:
        start,is_date=ics_datetime(entry.get("due_at") or entry.get("remind_at") or entry["capture_date"])
        lines+=["BEGIN:VEVENT",f"UID:{entry['id']}@research-daybook.local",
                "DTSTAMP:"+core.local_now().astimezone(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ"),
                ("DTSTART;VALUE=DATE:" if is_date else "DTSTART:")+start,
                "SUMMARY:"+ics_escape(entry["title"]),"DESCRIPTION:"+ics_escape(entry["content"]),
                "STATUS:CONFIRMED","TRANSP:TRANSPARENT",
                "X-DAYBOOK-TYPE:"+entry["type"],"X-DAYBOOK-STATUS:"+entry["status"],
                "X-DAYBOOK-PRIORITY:"+entry["priority"],
                "X-DAYBOOK-DATA:"+base64.b64encode(json.dumps({"tags":entry["tags"],"resources":entry["resources"],"project":entry["project"],"capture_date":entry["capture_date"]},ensure_ascii=False).encode()).decode()]
        if is_date:
            end=dt.datetime.strptime(start,"%Y%m%d").date()+dt.timedelta(days=1)
            lines.append("DTEND;VALUE=DATE:"+end.strftime("%Y%m%d"))
        if entry.get("remind_at"):
            alarm,_=ics_datetime(entry["remind_at"])
            if not alarm.endswith("Z"):
                alarm=parse_time(entry["remind_at"]).astimezone(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            lines+=["BEGIN:VALARM","TRIGGER;VALUE=DATE-TIME:"+alarm,"ACTION:DISPLAY","DESCRIPTION:"+ics_escape(entry["title"]),"END:VALARM"]
        lines.append("END:VEVENT")
    lines.append("END:VCALENDAR")
    return ("\r\n".join(part for line in lines for part in fold_ics_line(line))+"\r\n").encode()


def unfold_ics_lines(text):
    lines=[]
    for raw in text.replace("\r\n","\n").replace("\r","\n").split("\n"):
        if raw.startswith((" ","\t")) and lines: lines[-1]+=raw[1:]
        else: lines.append(raw)
    return lines


def parse_ics_datetime(value,params=""):
    if re.search(r"(?:^|;)VALUE=DATE(?:;|$)",params.upper()) or re.fullmatch(r"\d{8}",value):
        date=dt.datetime.strptime(value,"%Y%m%d").date().isoformat()
        return date,None
    parsed=dt.datetime.strptime(value.rstrip("Z"),"%Y%m%dT%H%M%S")
    if value.endswith("Z"): parsed=parsed.replace(tzinfo=dt.timezone.utc)
    elif match:=re.search(r'TZID="?([^;"]+)',params):
        try: parsed=parsed.replace(tzinfo=ZoneInfo(match[1]))
        except Exception as exc: raise ValueError("无法识别日历时区："+match[1]) from exc
    parsed=parsed.astimezone()
    return parsed.date().isoformat(),parsed.isoformat(timespec="seconds")


def import_ics_data(payload):
    text=str(payload.get("text") or "").strip()
    if not text: raise ValueError("ICS text is required")
    events=[]; current=None; alarm=False
    for line in unfold_ics_lines(text):
        upper=line.upper()
        if upper=="BEGIN:VEVENT": current={}; continue
        if upper=="END:VEVENT":
            if current is not None: events.append(current)
            current=None; alarm=False; continue
        if current is None: continue
        if upper=="BEGIN:VALARM": alarm=True; continue
        if upper=="END:VALARM": alarm=False; continue
        if ":" not in line: continue
        keypart,value=line.split(":",1); key=keypart.split(";")[0].upper()
        if key in {"DTSTART","DUE"}: current[key]=parse_ics_datetime(value,keypart[len(key):])
        elif alarm and key=="TRIGGER": current[key]=(value,keypart)
        elif not alarm: current[key]=value
    imported=updated=0
    for event in events:
        date,due=event.get("DUE") or event.get("DTSTART",(core.today_iso(),None))
        fields={"type":event.get("X-DAYBOOK-TYPE","todo"),"title":ics_unescape(event.get("SUMMARY","Imported event")),
                "content":ics_unescape(event.get("DESCRIPTION","")),"capture_date":date,"due_at":due,
                "status":event.get("X-DAYBOOK-STATUS","paused" if event.get("STATUS")=="CANCELLED" else "open"),
                "priority":event.get("X-DAYBOOK-PRIORITY","p2"),"tags":["calendar-import"]}
        if event.get("X-DAYBOOK-DATA"):
            try: fields.update(json.loads(base64.b64decode(event["X-DAYBOOK-DATA"])))
            except Exception: pass
        if event.get("TRIGGER"):
            value,params=event["TRIGGER"]
            if "VALUE=DATE-TIME" in params.upper():
                fields["remind_at"]=parse_ics_datetime(value,params)[1]
            elif due and (m:=re.fullmatch(r"(-)?P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?",value)):
                delta=dt.timedelta(days=int(m[2] or 0),hours=int(m[3] or 0),minutes=int(m[4] or 0),seconds=int(m[5] or 0))
                fields["remind_at"]=(parse_time(due)+(-delta if m[1] else delta)).isoformat()
        uid=event.get("UID")
        with core.connect() as conn:
            linked=conn.execute("SELECT entry_id FROM calendar_links WHERE uid=?",(uid,)).fetchone() if uid else None
            eid=linked[0] if linked else (uid.removesuffix("@research-daybook.local") if uid and uid.endswith("@research-daybook.local") else "")
            exists=conn.execute("SELECT 1 FROM entries WHERE id=?",(eid,)).fetchone()
        if exists:
            entry=core.update_entry(eid,fields); updated+=1
        else:
            entry=core.create_entry(fields); imported+=1
        if uid:
            with core.connect() as conn: conn.execute("INSERT INTO calendar_links VALUES (?,?) ON CONFLICT(uid) DO UPDATE SET entry_id=excluded.entry_id",(uid,entry["id"]))
    return {"imported":imported,"updated":updated}
