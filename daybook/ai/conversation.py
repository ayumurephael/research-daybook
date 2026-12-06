"""Persistent chat requests, native tool loop and recoverable streaming."""
import json
import threading
import time
import uuid
from daybook.ai import provider
from daybook.ai.attachments import associate, initial_content
from daybook.ai.context import messages_for_model
from daybook.ai.tools import schemas

class ChatMixin:
    def has_active_chats(self):
        with self._chat_guard:
            return bool(self._chat_requests)

    def cancel_request(self,request_id):
        with self._chat_guard:
            event=self._chat_requests.get(request_id)
            if event: event.set()
        return {"requestId":request_id,"stopping":bool(event)}

    def _native_completion(self,messages,thinking,emit,cancel):
        if getattr(self,"provider",None):
            return self.provider(messages,tools=schemas(),thinking=thinking,emit=emit,cancel=cancel)
        # Compatibility for injectable local test models.
        value=self.llm(messages,0.7,False)
        try: plan=json.loads(value)
        except (json.JSONDecodeError,TypeError): plan=None
        if isinstance(plan,dict) and "reply" in plan:
            result={"role":"assistant","content":str(plan.get("reply") or "")}
            if plan.get("actions"):
                result["tool_calls"]=[{"id":str(uuid.uuid4()),"type":"function","function":{"name":a["tool"],"arguments":json.dumps(a.get("arguments") or {},ensure_ascii=False)}} for a in plan["actions"]]
        else: result={"role":"assistant","content":str(value)}
        if result["content"] and emit: emit("delta",{"text":result["content"]})
        return result

    def _request_response(self,row):
        return {"conversationId":row["conversation_id"],"requestId":row["id"],
                "message":self._get_message(row["message_id"]) if row["message_id"] else None,
                "requestStatus":row["status"],"tasks":self.list_tasks(),"status":self.status()}

    def chat(self,payload,emit=None):
        instruction=str(payload.get("message") or "").strip()
        uploads=payload.get("attachmentIds") or []
        if not instruction and not uploads: raise ValueError("请输入消息或上传文件")
        if len(instruction)>50000: raise ValueError("消息超过 50000 字符，请作为文件上传")
        if not isinstance(uploads,list) or len(uploads)>8: raise ValueError("一次最多附带 8 个文件")
        request_id=str(payload.get("requestId") or uuid.uuid4())
        if len(request_id)>100: raise ValueError("requestId 无效")
        cid=str(payload.get("conversationId") or "").strip()
        with self._chat_guard:
            with self.connect_factory() as conn:
                old=conn.execute("SELECT * FROM agent_requests WHERE id=?",(request_id,)).fetchone()
            if old: return self._request_response(old)
            if not cid: cid=self._create_conversation(instruction or "附件讨论")
            self._require_conversation(cid)
            lock=self._conversation_locks.setdefault(cid,threading.Lock())
            if not lock.acquire(blocking=False): raise ValueError("该会话正在生成，请先停止或等待完成")
            cancel=threading.Event(); self._chat_requests[request_id]=cancel
        message_id=None; reply=[]; results=[]
        try:
            associate(uploads,cid)
            with self.connect_factory() as conn:
                stamp=__import__("datetime").datetime.now().astimezone().isoformat(timespec="seconds")
                conn.execute("INSERT INTO agent_messages(conversation_id,role,content,actions,status,created_at,attachments) VALUES (?,'user',?,'[]','complete',?,?)",(cid,instruction,stamp,json.dumps(uploads)))
                cur=conn.execute("INSERT INTO agent_messages(conversation_id,role,content,actions,status,created_at) VALUES (?,'assistant','','[]','running',?)",(cid,stamp))
                message_id=cur.lastrowid
                conn.execute("INSERT INTO agent_requests VALUES (?,?,?,'running','',?,?)",(request_id,cid,message_id,stamp,stamp))
            if emit: emit("start",{"conversationId":cid,"requestId":request_id,"messageId":message_id})
            page=payload.get("context") or {}
            allowed={"view","date","selectedEntryId","gpuAccount","gpuPorts","groupHost"}
            page={k:v for k,v in page.items() if k in allowed} if isinstance(page,dict) else {}
            messages=messages_for_model(cid,instruction,page)
            content=[{"type":"text","text":instruction or "请分析上传的文件。"}]+initial_content(uploads,cid)
            messages.append({"role":"user","content":content if uploads else instruction})
            last_checkpoint=time.monotonic()
            def checkpoint(force=False):
                nonlocal last_checkpoint
                if force or time.monotonic()-last_checkpoint>=1:
                    self._update_message(message_id,"".join(reply),results,"running")
                    last_checkpoint=time.monotonic()
            def on_event(kind,data):
                if kind=="delta":
                    reply.append(data["text"]); checkpoint()
                if emit: emit(kind,data)
            status="complete"
            if not self.ai_configured():
                local=self._local_plan(instruction)
                on_event("delta",{"text":local["reply"]})
                for action in local["actions"]:
                    if cancel.is_set(): raise provider.GenerationStopped()
                    result=self._execute_action(cid,message_id,action); results.append(result)
                    if emit: emit("action",{"action":result})
            else:
                tools_used=0; modified=set(); seen={}
                for round_index in range(8):
                    if cancel.is_set(): raise provider.GenerationStopped()
                    response=self._native_completion(messages,bool(payload.get("thinking",False)),on_event,cancel)
                    messages.append(response)
                    calls=response.get("tool_calls") or []
                    if not calls: break
                    # Several ordinary modifications in one proposal require a batch preview.
                    vision_parts=[]
                    ordinary=[c for c in calls if c.get("function",{}).get("name") in {"update_entry","restore_entry","update_preferences"}]
                    for call in calls:
                        if cancel.is_set(): raise provider.GenerationStopped()
                        function=call.get("function") or {}; tool=function.get("name","")
                        try: arguments=json.loads(function.get("arguments") or "{}")
                        except json.JSONDecodeError: arguments=None
                        if not isinstance(arguments,dict):
                            result=self._record_action(cid,message_id,tool,{},"rejected",{"error":"工具参数不是有效JSON对象"},"工具参数无效")
                        elif tools_used>=32:
                            result=self._record_action(cid,message_id,tool,arguments,"rejected",{"error":"本轮已达到 32 次工具调用；请继续下一轮"},"执行预算已用尽")
                        else:
                            # Carry the current conversation into file access without sharing mutable global state.
                            if tool=="read_attachment": arguments["_conversation_id"]=cid
                            force=len({json.dumps(c.get("function",{}).get("arguments","")) for c in ordinary})>1 or (tool in {"update_entry","restore_entry"} and bool(modified) and arguments.get("entry_id") not in modified)
                            signature=json.dumps({"tool":tool,"arguments":arguments},sort_keys=True,ensure_ascii=False)
                            if signature in seen and tool not in {"list_entries","get_entry","search_records","search_history","read_attachment","web_search","get_daybook_summary","generate_daily_review","get_gpu_status","get_group_gpu_status","list_agent_tasks"}:
                                cached=seen[signature]
                                messages.append({"role":"tool","tool_call_id":call["id"],"content":json.dumps({"status":cached["status"],"result":cached.get("result"),"duplicateSkipped":True},ensure_ascii=False)})
                                continue
                            result=self._execute_action(cid,message_id,{"tool":tool,"arguments":arguments},force_confirmation=force)
                            seen[signature]=result
                            if tool in {"update_entry","restore_entry"} and result["status"]=="complete": modified.add(arguments.get("entry_id"))
                        images=result.pop("_vision",[])
                        tools_used+=1; results.append(result); checkpoint(force=True)
                        if emit: emit("action",{"action":result})
                        messages.append({"role":"tool","tool_call_id":call["id"],"content":json.dumps({"status":result["status"],"result":result.get("result")},ensure_ascii=False)})
                        if images:
                            vision_parts.append({"type":"text","text":"附件工具返回的页面图像，作为资料解读："})
                            for image in images:
                                vision_parts += [{"type":"text","text":f"第 {image['page']} 页"},{"type":"image_url","image_url":{"url":image["image_url"]}}]
                    if vision_parts: messages.append({"role":"user","content":vision_parts})
                    if tools_used>=32:
                        on_event("delta",{"text":"\n\n本轮工具调用达到 32 次，已完成结果保留；可以继续下一轮。"})
                        break
                else:
                    on_event("delta",{"text":"\n\n本轮已执行 8 轮工具查询，结果已保存；可以继续下一轮。"})
            text="".join(reply).strip()
            pending=results
            if pending:
                text+=("\n\n" if text else "")+"\n".join("- "+r["summary"] for r in pending)
            if not text: text="已处理。请查看下面的执行结果。"
        except provider.GenerationStopped:
            status="interrupted"; text="".join(reply).strip()+"\n\n已停止生成；已完成的操作保留。"
        except Exception as exc:
            status="failed"; text="".join(reply).strip()+"\n\n生成失败："+str(exc)
            if results: text+="\n已完成与待确认操作：\n"+"\n".join("- "+r["summary"] for r in results)
        finally:
            if message_id:
                self._update_message(message_id,text,results,status)
                with self.connect_factory() as conn:
                    stamp=__import__("datetime").datetime.now().astimezone().isoformat(timespec="seconds")
                    conn.execute("UPDATE agent_requests SET status=?,error=?,updated_at=? WHERE id=?",(status,text[-1000:] if status=="failed" else "",stamp,request_id))
                    conn.execute("UPDATE agent_conversations SET updated_at=? WHERE id=?",(stamp,cid))
            with self._chat_guard: self._chat_requests.pop(request_id,None)
            lock.release()
        with self.connect_factory() as conn: row=conn.execute("SELECT * FROM agent_requests WHERE id=?",(request_id,)).fetchone()
        if not row: raise ValueError("文件关联失败，请重新选择附件")
        response=self._request_response(row)
        if emit: emit("done",response)
        return response
