"""DeepSeek Chat Completions with native tools, multimodal input and SSE."""
import json
import os
import urllib.error
import urllib.request

MAX_REQUEST_BYTES=40*1024*1024


class GenerationStopped(Exception):
    pass


def model_name():
    model=os.environ.get("DEEPSEEK_MODEL","deepseek-flash")
    return "deepseek-flash" if model in {"deepseek-chat","deepseek-reasoner"} else model


def completion(messages, tools=None, thinking=False, emit=None, cancel=None, json_mode=False, temperature=0.7):
    key=os.environ.get("DEEPSEEK_API_KEY","").strip()
    if not key: raise RuntimeError("请先配置 DeepSeek API key")
    body={"model":model_name(),"messages":messages,"stream":True,
          "thinking":{"type":"enabled" if thinking else "disabled"},"max_tokens":16384}
    if tools: body["tools"]=tools; body["tool_choice"]="auto"
    if json_mode: body["response_format"]={"type":"json_object"}
    if not thinking: body["temperature"]=temperature
    raw=json.dumps(body,ensure_ascii=False).encode()
    if len(raw)>MAX_REQUEST_BYTES: raise ValueError("模型请求过大，请减少图片页数或分批提问")
    url=os.environ.get("DEEPSEEK_BASE_URL","https://api.deepseek.com").rstrip("/")+"/chat/completions"
    request=urllib.request.Request(url,data=raw,headers={"Authorization":"Bearer "+key,"Content-Type":"application/json","Accept":"text/event-stream"},method="POST")
    content=[]; reasoning=[]; calls={}; usage=None; finished=False; thinking_emitted=False
    try:
        with urllib.request.urlopen(request,timeout=90) as response:
            for line in response:
                if cancel and cancel.is_set(): raise GenerationStopped()
                line=line.decode("utf-8").strip()
                if not line.startswith("data:"): continue
                data=line[5:].strip()
                if data=="[DONE]": finished=True; break
                event=json.loads(data)
                if event.get("error"): raise RuntimeError(str(event["error"].get("message") or "模型返回错误"))
                usage=event.get("usage") or usage
                choices=event.get("choices") or []
                if not choices: continue
                if choices[0].get("finish_reason") in {"stop","tool_calls"}: finished=True
                if choices[0].get("finish_reason")=="length": raise RuntimeError("回答达到输出长度限制，已生成内容保留，请继续下一轮")
                delta=choices[0].get("delta") or {}
                if delta.get("content"):
                    content.append(delta["content"])
                    if emit: emit("delta",{"text":delta["content"]})
                if delta.get("reasoning_content"):
                    reasoning.append(delta["reasoning_content"])
                    if emit and not thinking_emitted:
                        emit("thinking",{"active":True}); thinking_emitted=True
                for item in delta.get("tool_calls") or []:
                    index=item.get("index",0)
                    target=calls.setdefault(index,{"id":"","type":"function","function":{"name":"","arguments":""}})
                    if item.get("id"): target["id"]=item["id"]
                    function=item.get("function") or {}
                    target["function"]["name"]+=function.get("name","")
                    target["function"]["arguments"]+=function.get("arguments","")
    except urllib.error.HTTPError as exc:
        # Never return authorization headers or raw provider bodies to the page.
        explanation={401:"DeepSeek key 无效",402:"DeepSeek 账户余额不足",429:"DeepSeek 请求过于频繁",503:"DeepSeek 服务暂时不可用"}.get(exc.code,"DeepSeek 请求失败")
        raise RuntimeError(f"{explanation}（HTTP {exc.code}）") from None
    except urllib.error.URLError as exc:
        raise RuntimeError("无法连接 DeepSeek，请检查笔记本网络或代理") from None
    if not finished: raise RuntimeError("模型连接提前结束，已生成内容保留；请继续完成未完成的部分")
    result={"role":"assistant","content":"".join(content)}
    if calls: result["tool_calls"]=[calls[i] for i in sorted(calls)]
    if reasoning: result["reasoning_content"]="".join(reasoning)
    if emit: emit("thinking",{"active":False})
    return result


def text_completion(messages, temperature=0.2, json_mode=False):
    return completion(messages,json_mode=json_mode,temperature=temperature)["content"]
