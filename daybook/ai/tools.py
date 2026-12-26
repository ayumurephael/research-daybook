"""Tool schemas, previews and execution. No model output bypasses the confirmation gate."""
import json
from typing import Any
from daybook.time_utils import parse_bool
from daybook.entries import RECORD_LOCK
from daybook.ai import agent as common
from daybook.ai.context import search_records, search_history
from daybook.ai.search import web_search
from daybook.ai.attachments import read_attachment
JsonDict = dict[str, Any]
def clamp_int(*args): return common.clamp_int(*args)
def clamp_float(*args): return common.clamp_float(*args)
def now(): return common.now()
def now_iso(): return common.now_iso()
SAFE_PREFERENCE_KEYS = {"dailyReviewTime","notificationLeadMinutes","compactMode","defaultView"}
DAYBOOK_VIEWS = {"today","agent","calendar","inbox","todos","ideas","problems","review","settings","trash","groupGpu","gpu"}

class ToolMixin:
    def _execute_legacy_tool(self, tool: str, arguments: JsonDict) -> Any:
        if tool == 'create_entry':
            fields = {key: value for key, value in arguments.items() if key in {'title', 'type', 'content', 'status', 'priority', 'tags', 'project', 'capture_date', 'due_at', 'remind_at', 'resources'}}
            if not str(fields.get('title') or fields.get('content') or '').strip():
                raise ValueError('create_entry requires title or content')
            return self.toolbox.create_entry(fields)
        if tool == 'update_entry':
            entry_id = str(arguments.get('entry_id') or '').strip()
            fields = arguments.get('fields') if isinstance(arguments.get('fields'), dict) else {}
            if not entry_id:
                raise ValueError('update_entry requires entry_id')
            return self.toolbox.update_entry(entry_id, fields)
        if tool == 'archive_entry':
            entry_id = str(arguments.get('entry_id') or '').strip()
            if not entry_id:
                raise ValueError('archive_entry requires entry_id')
            return self.toolbox.archive_entry(entry_id)
        if tool == 'restore_entry':
            entry_id = str(arguments.get('entry_id') or '').strip()
            if not entry_id:
                raise ValueError('restore_entry requires entry_id')
            return self.toolbox.restore_entry(entry_id)
        if tool == 'batch_archive_entries':
            raw_ids = arguments.get('entry_ids') if isinstance(arguments.get('entry_ids'), list) else []
            entry_ids = list(dict.fromkeys(str(item).strip() for item in raw_ids if str(item).strip()))
            if not entry_ids:
                raise ValueError('batch_archive_entries requires entry_ids')
            return self.toolbox.batch_archive_entries(entry_ids)
        if tool == 'delete_entry_permanently':
            entry_id = str(arguments.get('entry_id') or '').strip()
            if not entry_id:
                raise ValueError('delete_entry_permanently requires entry_id')
            return self.toolbox.delete_entry(entry_id)
        if tool == 'update_preferences':
            safe = {key: str(value) for key, value in arguments.items() if key in SAFE_PREFERENCE_KEYS}
            if not safe:
                raise ValueError('No supported preference fields')
            return self.toolbox.update_settings(safe)
        if tool == 'get_daybook_summary':
            return self.toolbox.daybook_stats(clamp_int(arguments.get('days'), 1, 365, 30))
        if tool == 'generate_daily_review':
            payload = {'days': clamp_int(arguments.get('days'), 1, 30, 7)}
            if arguments.get('date'):
                payload['date'] = str(arguments['date'])
            return self.toolbox.daily_review(payload)
        if tool == 'navigate_view':
            view = str(arguments.get('view') or '').strip()
            if view not in DAYBOOK_VIEWS:
                raise ValueError(f'未知页面：{view}')
            return {'client_action': 'navigate_view', 'view': view}
        if tool == 'export_daybook':
            return {'client_action': 'download', 'url': '/api/export', 'filename': 'research-daybook.json'}
        if tool == 'export_calendar':
            return {'client_action': 'download', 'url': '/api/calendar.ics', 'filename': 'research-daybook.ics'}
        if tool == 'request_notification_permission':
            return {'client_action': 'request_notification_permission'}
        if tool == 'get_gpu_status':
            ports = self._validated_gpu_ports(arguments.get('ports'))
            account = str(arguments.get('account') or '').strip() or None
            return self._compact_gpu_status(self.toolbox.gpu_status(account, ports))
        if tool == 'create_gpu_watch':
            config = self._gpu_watch_config(arguments)
            return self._create_task('gpu_idle', config)
        if tool == 'get_group_gpu_status':
            payload = self.toolbox.group_status()
            result = {key: payload.get(key) for key in ('ok', 'fetched_at', 'hardware', 'capacity', 'jobs', 'disk', 'metadata', 'warnings', 'error', 'stale')}
            # The local monitor can display members' names. The model only needs device readings.
            capacity = result.get('capacity') or {}
            if 'cards' in capacity:
                cards = [{key: value for key, value in card.items() if key != 'owners'} for card in capacity['cards']]
                result['capacity'] = {**capacity, 'cards': cards}
            return result
        if tool == 'list_agent_tasks':
            return self.list_tasks(limit=100)
        if tool == 'set_agent_task_status':
            return self.set_task_status(str(arguments.get('task_id') or ''), str(arguments.get('status') or ''))
        raise ValueError(f'Unsupported tool: {tool}')

    def _validated_gpu_ports(self, value: Any) -> list[int]:
        config = self.toolbox.gpu_config()
        allowed = {int(item['port']) for item in config.get('ports', []) if item.get('port') is not None}
        raw = value if isinstance(value, list) else [value] if value not in (None, '') else []
        ports = list(dict.fromkeys((int(item) for item in raw)))
        if not ports:
            ports = [int(item) for item in config.get('default_ports', [])]
        unknown = [port for port in ports if port not in allowed]
        if unknown:
            raise ValueError(f"未配置的 GPU 端口：{', '.join(map(str, unknown))}")
        if not ports:
            raise ValueError('没有可监控的 GPU 端口')
        return ports


    def _gpu_watch_config(self, arguments: JsonDict) -> JsonDict:
        indices = arguments.get('gpu_indices') if isinstance(arguments.get('gpu_indices'), list) else []
        return {'ports': self._validated_gpu_ports(arguments.get('ports')), 'account': str(arguments.get('account') or '').strip() or None, 'gpu_indices': sorted({clamp_int(item, 0, 255, 0) for item in indices}), 'max_memory_used_gib': clamp_float(arguments.get('max_memory_used_gib'), 0, 200, 2), 'max_utilization_pct': clamp_float(arguments.get('max_utilization_pct'), 0, 100, 5), 'interval_seconds': clamp_int(arguments.get('interval_seconds'), 10, 3600, 20), 'one_shot': parse_bool(arguments.get('one_shot', True))}


    def _execute_tool(self, tool, arguments):
        if tool=="get_entry":
            rows=self.toolbox.list_entries({"id":[str(arguments.get("entry_id") or "")],"include_archived":["true"]})
            if not rows: raise ValueError("条目不存在")
            entry=rows[0]; text=entry.get("content","")
            offset=max(0,int(arguments.get("offset",0))); length=max(1,min(int(arguments.get("length",12000)),30000))
            return {**entry,"content":text[offset:offset+length],"offset":offset,"totalCharacters":len(text),"hasMore":offset+length<len(text),"source":"/#record/"+entry["id"]}
        if tool=="search_records":
            return search_records(arguments.get("query",""),arguments.get("limit",8),bool(arguments.get("include_archived",False)))
        if tool=="search_history":
            return search_history(arguments.get("query",""),arguments.get("conversation_id"),arguments.get("limit",8))
        if tool=="web_search":
            return web_search(arguments.get("query",""),arguments.get("limit",5))
        if tool=="read_attachment":
            return read_attachment(arguments.get("upload_id"),arguments.get("offset",0),arguments.get("length",12000),arguments.get("pages"),bool(arguments.get("vision",False)),arguments.get("_conversation_id"))
        if tool=="batch_update_entries":
            items=arguments.get("updates") or []
            if not isinstance(items,list) or not 1<=len(items)<=1000: raise ValueError("批量更新须为 1 到 1000 项")
            result=[]
            for item in items:
                try:
                    entry=self.toolbox.update_entry(str(item["entry_id"]),item.get("fields") or {})
                    result.append({"id":entry["id"],"status":"complete","entry":entry})
                except Exception as exc: result.append({"id":item.get("entry_id"),"status":"failed","error":str(exc)})
            return {"updated":sum(x["status"]=="complete" for x in result),"results":result,"partialFailure":any(x["status"]=="failed" for x in result)}
        if tool=="list_entries":
            query={k:[str(v).lower() if isinstance(v,bool) else str(v)] for k,v in arguments.items() if k in {"search","type","status","priority","project","date","start","end","tag","include_archived","archived_only","offset"} and v not in ("",None)}
            query["limit"]=[str(clamp_int(arguments.get("limit"),1,100,20))]
            rows=self.toolbox.list_entries(query)
            return [{**r,"content":str(r.get("content",""))[:4000],"contentTruncated":len(str(r.get("content","")))>4000,"source":"/#record/"+r["id"]} for r in rows]
        if tool=="empty_trash":
            ids=arguments.get("_confirmed_ids")
            if ids is None: raise ValueError("清空回收站需要冻结目标清单")
            deleted=[]; failures=[]
            for eid in ids:
                try: self.toolbox.delete_entry(eid); deleted.append(eid)
                except Exception as exc: failures.append({"id":eid,"error":str(exc)})
            return {"deleted":len(deleted),"entry_ids":deleted,"failures":failures}
        return self._execute_legacy_tool(tool,arguments)

    def _all_archived(self):
        result=[]; offset=0
        while True:
            rows=self.toolbox.list_entries({"archived_only":["true"],"limit":["2000"],"offset":[str(offset)]})
            result.extend(rows)
            if len(rows)<2000: break
            offset+=len(rows)
        return result

    def _preview(self,tool,arguments):
        ids=arguments.get("entry_ids") or ([arguments["entry_id"]] if arguments.get("entry_id") else [])
        updates=arguments.get("updates") if tool=="batch_update_entries" else None
        if updates: ids=[str(x.get("entry_id")) for x in updates]
        if tool=="empty_trash":
            rows=self._all_archived(); ids=[r["id"] for r in rows]; arguments["_confirmed_ids"]=ids
        targets=[]
        for eid in list(dict.fromkeys(ids)):
            rows=self.toolbox.list_entries({"id":[str(eid)],"include_archived":["true"]})
            if not rows: raise ValueError("确认目标不存在："+str(eid))
            before=rows[0]; after={}
            if tool=="batch_update_entries":
                after=next(x.get("fields",{}) for x in updates if str(x.get("entry_id"))==str(eid))
            elif tool=="update_entry": after=arguments.get("fields") or {}
            targets.append({"id":str(eid),"title":before.get("title"),"updated_at":before.get("updated_at"),"revision":before.get("revision",0),
                            "changes":{k:{"before":before.get(k),"after":v} for k,v in after.items() if before.get(k)!=v}})
        return {"tool":tool,"count":len(targets),"targets":targets,"irreversible":tool in {"empty_trash","delete_entry_permanently"}}

    def _execute_action(self,conversation_id,message_id,action,force_confirmation=False):
        tool=str(action.get("tool") or ""); arguments=action.get("arguments") or {}
        if not isinstance(arguments,dict): arguments={}
        if tool not in common.ALLOWED_TOOLS:
            return self._record_action(conversation_id,message_id,tool or "unknown",arguments,"rejected",{"error":"未知工具"},"未知工具")
        # Protect archive flags submitted via ordinary update, and all batch writes.
        guarded=tool in common.DANGEROUS_TOOLS or tool=="batch_update_entries" or force_confirmation or (tool=="update_entry" and "archived" in (arguments.get("fields") or {}))
        try:
            if guarded:
                preview=self._preview(tool,arguments)
                return self._record_action(conversation_id,message_id,tool,arguments,"pending_confirmation",{"preview":preview},f"{preview['count']} 项操作等待确认",True)
            # Persist before the write, so interruption never invites an automatic replay.
            record=self._record_action(conversation_id,message_id,tool,arguments,"executing",{},"正在执行")
            result=self._execute_tool(tool,arguments)
            images=result.pop("_vision",[]) if isinstance(result,dict) else []
            finished=self._finish_action(record["id"],result)
            if images: finished["_vision"]=images
            return finished
        except Exception as exc:
            if "record" in locals(): return self._finish_action(record["id"],{"error":str(exc)},failed=True)
            return self._record_action(conversation_id,message_id,tool,arguments,"failed",{"error":str(exc)},str(exc))

    def _finish_action(self,action_id,result,failed=False):
        with self.connect_factory() as conn:
            conn.execute("UPDATE agent_actions SET status=?,result=?,executed_at=? WHERE id=?",("failed" if failed else "complete",json.dumps(result,ensure_ascii=False),now_iso(),action_id))
            row=conn.execute("SELECT * FROM agent_actions WHERE id=?",(action_id,)).fetchone()
        return self._action_with_summary(row)

    def confirm_action(self,action_id):
        with self._operation_lock, RECORD_LOCK:
            with self.connect_factory() as conn:
                row=conn.execute("SELECT * FROM agent_actions WHERE id=?",(action_id,)).fetchone()
                if not row: raise KeyError("操作不存在")
                if row["status"]!="pending_confirmation": return self._action_with_summary(row)
                arguments=json.loads(row["arguments"]); result=json.loads(row["result"])
                preview=result.get("preview") or {}
                for target in preview.get("targets",[]):
                    rows=self.toolbox.list_entries({"id":[target["id"]],"include_archived":["true"]})
                    if not rows or (rows[0].get("updated_at")!=target.get("updated_at") or rows[0].get("revision",0)!=target.get("revision",0)):
                        raise ValueError("目标已变化，请重新发起操作并核对预览")
                conn.execute("UPDATE agent_actions SET status='executing' WHERE id=? AND status='pending_confirmation'",(action_id,))
            try: return self._finish_action(action_id,self._execute_tool(row["tool"],arguments))
            except Exception as exc: return self._finish_action(action_id,{"error":str(exc)},failed=True)

    def cancel_action(self,action_id):
        with self._operation_lock:
            with self.connect_factory() as conn:
                conn.execute("UPDATE agent_actions SET status='cancelled',executed_at=? WHERE id=? AND status='pending_confirmation'",(now_iso(),action_id))
                row=conn.execute("SELECT * FROM agent_actions WHERE id=?",(action_id,)).fetchone()
            if not row: raise KeyError("操作不存在")
            return self._action_with_summary(row)


def schemas():
    def prop(kind="string",description="",enum=None):
        value={"type":kind}
        if description: value["description"]=description
        if enum: value["enum"]=enum
        return value
    fields={k:prop(["string","null"] if k in {"due_at","remind_at"} else "string") for k in ["title","content","status","priority","project","capture_date","due_at","remind_at"]}
    fields["type"]=prop(enum=["todo","idea","problem","log"])
    fields["tags"]={"type":"array","items":{"type":"string"}}
    fields["resources"]={"type":"object"}
    fields["pinned"]=prop("boolean"); fields["archived"]=prop("boolean")
    shapes={
      "list_entries":({**{k:prop() for k in ["search","type","status","priority","project","date","start","end","tag"]},"include_archived":prop("boolean"),"archived_only":prop("boolean"),"limit":prop("integer"),"offset":prop("integer")},[]),
      "create_entry":(fields,[]),
      "update_entry":({"entry_id":prop(),"fields":{"type":"object","properties":fields,"additionalProperties":False}},["entry_id","fields"]),
      "batch_update_entries":({"updates":{"type":"array","items":{"type":"object","properties":{"entry_id":prop(),"fields":{"type":"object","properties":fields,"additionalProperties":False}},"required":["entry_id","fields"]}}},["updates"]),
      "get_entry":({"entry_id":prop(),"offset":prop("integer"),"length":prop("integer")},["entry_id"]),
      "search_records":({"query":prop(),"limit":prop("integer"),"include_archived":prop("boolean")},["query"]),
      "search_history":({"query":prop(),"conversation_id":prop(),"limit":prop("integer")},["query"]),
      "web_search":({"query":prop(),"limit":prop("integer")},["query"]),
      "read_attachment":({"upload_id":prop(),"offset":prop("integer"),"length":prop("integer"),"pages":{"type":"array","items":{"type":"integer"}},"vision":prop("boolean")},["upload_id"]),
    }
    extra={"batch_update_entries":"批量修改，必须用户确认目标与差异；不可拆分成多次 update_entry 绕过确认。",
           "get_entry":"读取完整条目正文、标签、资源；长正文可分段继续读取。",
           "search_records":"按相关性检索日程本正文；支持中文与归档记录。",
           "search_history":"检索完整历史会话，补充旧信息。",
           "web_search":"查询当前互联网资料，返回网页链接；可能失败。",
           "read_attachment":"分段读取本会话附件；PDF 指定页码，vision=true 可识别图表和扫描页。"}
    definitions=[*common.TOOL_DESCRIPTIONS,*({"name":k,"description":v,"arguments":{}} for k,v in extra.items())]
    result=[]
    for item in definitions:
        name=item["name"]
        if name in shapes: properties,required=shapes[name]
        else:
            properties={}
            for k,v in item.get("arguments",{}).items():
                if isinstance(v,list): properties[k]={"type":"array","items":{"type":"integer" if k in {"ports","gpu_indices"} else "string"}}
                elif isinstance(v,bool): properties[k]=prop("boolean")
                elif isinstance(v,int): properties[k]=prop("integer")
                elif isinstance(v,float): properties[k]=prop("number")
                elif v is None: properties[k]=prop(["string","null"])
                else: properties[k]=prop()
            required=["entry_id"] if name in {"archive_entry","restore_entry","delete_entry_permanently"} else []
        result.append({"type":"function","function":{"name":name,"description":item["description"],"parameters":{"type":"object","properties":properties,"required":required,"additionalProperties":False}}})
    return result
