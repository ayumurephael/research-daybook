"""JSON merge and complete, verified ZIP snapshots. Credentials are excluded."""
import base64
import hashlib
import io
import json
import sqlite3
import tempfile
import uuid
import zipfile
from pathlib import Path
from daybook import server as core
from daybook.entries import record_write, normalize_settings
from daybook.time_utils import normalize_time

TABLES = {
    "conversations": "agent_conversations", "messages": "agent_messages",
    "tasks": "agent_tasks", "events": "agent_events", "actions": "agent_actions",
}
JSON_FIELDS = {
    "messages": {"actions"}, "tasks": {"config","state"},
    "events": {"payload"}, "actions": {"arguments","result"},
}


def export_data():
    with core.connect() as conn:
        origin = conn.execute("SELECT value FROM settings WHERE key='databaseId'").fetchone()
        if not origin:
            origin = (str(uuid.uuid4()),)
            conn.execute("INSERT INTO settings VALUES ('databaseId',?,?)",(origin[0],core.now_iso()))
        entries = [core.row_to_entry(r) for r in conn.execute("SELECT * FROM entries ORDER BY created_at")]
        settings = {r["key"]:r["value"] for r in conn.execute("SELECT * FROM settings")}
        agent = {}
        for name,table in TABLES.items():
            rows = [dict(r) for r in conn.execute(f"SELECT * FROM {table} ORDER BY created_at,id")]
            for row in rows:
                for field in JSON_FIELDS.get(name,()):
                    row[field] = json.loads(row[field] or "{}")
            agent[name] = rows
        events = [dict(r) for r in conn.execute("SELECT * FROM entry_events ORDER BY id")]
    return {"app":"research-daybook","version":3,"origin":origin[0],
            "exported_at":core.now_iso(),"entries":entries,"settings":settings,
            "entry_events":events,"agent":agent,
            "scope":"JSON exchange; use ZIP backup to include uploaded files."}


def import_preview(payload):
    entries = payload.get("entries",[])
    if not isinstance(entries,list):
        raise ValueError("entries must be a list")
    if len(entries)>100000:
        raise ValueError("导入条目超过 100000 条")
    normalize_settings(payload.get("settings") or {})
    conflicts=[]
    with core.connect() as conn:
        for item in entries:
            if not isinstance(item,dict):
                raise ValueError("条目必须是对象")
            normalized=core.normalize_entry_payload(item)
            for key in ("created_at","updated_at"):
                if item.get(key):normalize_time(item[key])
            old = conn.execute("SELECT * FROM entries WHERE id=?",(str(item.get("id") or ""),)).fetchone()
            if old:
                before=core.row_to_entry(old)
                after=core.row_to_entry({**dict(old),**normalized})
                conflicts.append({"id":item["id"],"title":old["title"],"changes":{k:{"before":before.get(k),"after":v} for k,v in after.items() if before.get(k)!=v},"before":old["updated_at"],"after":item.get("updated_at")})
    return {"entries":len(entries),"existing":len(conflicts),"conflicts":conflicts[:100],"conflictsTruncated":len(conflicts)>100,
            "tasks":len((payload.get("agent") or {}).get("tasks",[])),
            "taskPolicy":"导入的活动监控暂停；再次确认后恢复"}


@record_write
def import_data(payload):
    preview=import_preview(payload)
    if payload.get("preview"):
        return preview
    origin=str(payload.get("origin") or "legacy")
    counts={k:0 for k in TABLES}
    with core.connect() as conn:
        for item in payload.get("entries",[]):
            values=core.normalize_entry_payload(item)
            eid=str(item.get("id") or uuid.uuid4())
            old=conn.execute("SELECT revision FROM entries WHERE id=?",(eid,)).fetchone()
            values["revision"]=(old[0]+1) if old else max(0,int(item.get("revision",0)))
            values.update(id=eid,created_at=normalize_time(item.get("created_at")) or core.now_iso(),updated_at=normalize_time(item.get("updated_at")) or core.now_iso())
            cols=list(values)
            updates=",".join(f"{k}=excluded.{k}" for k in cols if k not in {"id","created_at"})
            conn.execute(f"INSERT INTO entries({','.join(cols)}) VALUES ({','.join('?' for _ in cols)}) ON CONFLICT(id) DO UPDATE SET {updates}",list(values.values()))
        # Imported preferences go through validation, and cannot replace local identity.
        for key,value in normalize_settings(payload.get("settings") or {}).items():
            conn.execute("INSERT INTO settings VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",(key,str(value),core.now_iso()))
        def merge(table, values, namespace, source_id):
            key=origin+":"+str(source_id)
            old=conn.execute("SELECT target_id FROM import_links WHERE namespace=? AND source_id=?",(namespace,key)).fetchone()
            if old:
                return old[0],False
            cols={r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
            values={k:v for k,v in values.items() if k in cols}
            if table in {"agent_messages","agent_actions","agent_events","entry_events"}:
                values.pop("id",None)
            fields=list(values)
            cur=conn.execute(f"INSERT OR IGNORE INTO {table}({','.join(fields)}) VALUES ({','.join('?' for _ in fields)})",list(values.values()))
            target=str(values.get("id") or cur.lastrowid)
            conn.execute("INSERT INTO import_links VALUES (?,?,?)",(namespace,key,target))
            return target,bool(cur.rowcount)
        agent=payload.get("agent") or {}
        for name in ("conversations","tasks"):
            for raw in agent.get(name,[]):
                item=dict(raw)
                if not item.get("id"): continue
                if name=="tasks":
                    item["status"]="paused" if item.get("status") in {"active","paused"} else item.get("status","paused")
                    item["next_check_at"]=None
                    item.setdefault("last_error","")
                    for key in ("config","state"): item[key]=json.dumps(item.get(key) or {},ensure_ascii=False)
                target,added=merge(TABLES[name],item,name,item["id"])
                counts[name]+=int(added)
        message_map={}
        for raw in agent.get("messages",[]):
            item=dict(raw); cid=str(item.get("conversation_id") or "")
            if not conn.execute("SELECT 1 FROM agent_conversations WHERE id=?",(cid,)).fetchone(): continue
            sid=str(item.get("id")); item["actions"]=json.dumps(item.get("actions") or [],ensure_ascii=False)
            if item.get("status")=="running": item["status"]="interrupted"
            item.setdefault("status","complete")
            # A backup of this same database already has these messages.
            same=conn.execute("SELECT id FROM agent_messages WHERE id=? AND conversation_id=? AND content=? AND created_at=?",(item.get("id"),cid,item.get("content",""),item.get("created_at",""))).fetchone()
            if same:
                message_map[sid]=same[0]; continue
            target,added=merge("agent_messages",item,"messages",cid+":"+sid)
            message_map[sid]=int(target); counts["messages"]+=int(added)
        for name in ("events","actions"):
            for raw in agent.get(name,[]):
                item=dict(raw); sid=item.get("id")
                if name=="actions":
                    cid=str(item.get("conversation_id") or "")
                    if not conn.execute("SELECT 1 FROM agent_conversations WHERE id=?",(cid,)).fetchone(): continue
                    item["message_id"]=message_map.get(str(item.get("message_id")))
                    if item.get("status")=="executing": item["status"]="interrupted"
                elif item.get("task_id") and not conn.execute("SELECT 1 FROM agent_tasks WHERE id=?",(item["task_id"],)).fetchone():
                    item["task_id"]=None
                for field in JSON_FIELDS[name]: item[field]=json.dumps(item.get(field) or {},ensure_ascii=False)
                _,added=merge(TABLES[name],item,name,sid)
                counts[name]+=int(added)
        for raw in payload.get("entry_events",[]):
            if conn.execute("SELECT 1 FROM entries WHERE id=?",(raw.get("entry_id"),)).fetchone():
                item=dict(raw)
                if not isinstance(item.get("payload"),str): item["payload"]=json.dumps(item.get("payload") or {},ensure_ascii=False)
                merge("entry_events",item,"entry_events",raw.get("id"))
    return {"imported":preview["entries"],"agent":counts,"tasksPaused":True}


def export_full_backup():
    buffer=io.BytesIO()
    with tempfile.TemporaryDirectory(prefix="daybook-backup-") as tmp:
        snapshot=Path(tmp)/"daybook.sqlite3"
        with core.connect() as conn:
            dest=sqlite3.connect(snapshot)
            try: conn.backup(dest)
            finally: dest.close()
        files={"daybook.sqlite3":snapshot.read_bytes()}
        for name,folder in (("assets",core.ASSET_DIR),("uploads",core.DATA_DIR/"uploads")):
            if folder.exists():
                for p in folder.rglob("*"):
                    if p.is_file() and p.resolve().is_relative_to(folder.resolve()):
                        files[f"{name}/{p.relative_to(folder).as_posix()}"]=p.read_bytes()
        manifest={"app":"research-daybook","version":1,"created_at":core.now_iso(),
                  "files":{n:{"bytes":len(v),"sha256":hashlib.sha256(v).hexdigest()} for n,v in files.items()}}
        with zipfile.ZipFile(buffer,"w",zipfile.ZIP_DEFLATED) as z:
            for name,raw in files.items(): z.writestr(name,raw)
            z.writestr("manifest.json",json.dumps(manifest,ensure_ascii=False))
    return buffer.getvalue()


@record_write
def restore_full_backup(payload):
    try: raw=base64.b64decode(payload.get("data",""),validate=True)
    except Exception as exc: raise ValueError("备份编码无效") from exc
    try:
        z=zipfile.ZipFile(io.BytesIO(raw))
        if len(z.infolist())>50000 or sum(i.file_size for i in z.infolist())>512*1024*1024:
            raise ValueError("备份解压大小超过 512 MiB")
        manifest=json.loads(z.read("manifest.json"))
        if manifest.get("app")!="research-daybook": raise ValueError("不是日程本备份")
        files={}
        for name,spec in manifest["files"].items():
            parts=Path(name).parts
            if Path(name).is_absolute() or ".." in parts or "\\" in name or ":" in name:
                raise ValueError("备份包含非法路径")
            if name!="daybook.sqlite3" and parts[0] not in {"assets","uploads"}:
                raise ValueError("备份包含未知文件")
            value=z.read(name)
            if len(value)!=spec["bytes"] or hashlib.sha256(value).hexdigest()!=spec["sha256"]:
                raise ValueError("备份文件校验失败："+name)
            files[name]=value
        if "daybook.sqlite3" not in files: raise ValueError("备份缺少数据库")
    except (zipfile.BadZipFile,KeyError,json.JSONDecodeError) as exc:
        raise ValueError("备份格式无效") from exc
    with tempfile.TemporaryDirectory(prefix="daybook-restore-") as tmp:
        snapshot=Path(tmp)/"daybook.sqlite3"; snapshot.write_bytes(files["daybook.sqlite3"])
        src=sqlite3.connect(snapshot)
        try:
            if src.execute("PRAGMA integrity_check").fetchone()[0]!="ok": raise ValueError("数据库完整性校验失败")
            entries=src.execute("SELECT COUNT(*) FROM entries").fetchone()[0]
            if payload.get("preview",True): return {"entries":entries,"files":len(files),"bytes":sum(map(len,files.values())),"tasksPaused":True}
            if not payload.get("confirmed"): raise ValueError("恢复需要明确确认")
            if getattr(core.AGENT_SERVICE,"has_active_chats",lambda:False)(): raise ValueError("请停止正在生成的聊天后恢复")
            backup_dir=core.DATA_DIR/"backups"; backup_dir.mkdir(parents=True,exist_ok=True)
            safety=backup_dir/("before-restore-"+core.local_now().strftime("%Y%m%d-%H%M%S")+".zip")
            safety.write_bytes(export_full_backup())
            core.AGENT_SERVICE.stop()
            try:
                with core.connect() as dest: src.backup(dest)
                for name,value in files.items():
                    if name=="daybook.sqlite3": continue
                    folder=core.ASSET_DIR if name.startswith("assets/") else core.DATA_DIR/"uploads"
                    target=(folder/Path(name).relative_to(Path(name).parts[0])).resolve()
                    if not target.is_relative_to(folder.resolve()): raise ValueError("恢复路径无效")
                    target.parent.mkdir(parents=True,exist_ok=True); target.write_bytes(value)
                core.init_db()
                with core.connect() as conn:
                    conn.execute("UPDATE agent_tasks SET status='paused',next_check_at=NULL WHERE status='active'")
                    conn.execute("UPDATE agent_requests SET status='interrupted' WHERE status='running'")
                    conn.execute("UPDATE agent_actions SET status='interrupted' WHERE status='executing'")
            finally:
                core.AGENT_SERVICE.start()
            return {"restored":entries,"files":len(files),"safetyBackup":safety.name,"tasksPaused":True}
        finally: src.close()
