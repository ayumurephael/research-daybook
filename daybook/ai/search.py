"""No-account web search with explicit, verifiable source links."""
import threading
import time
from urllib.parse import urlparse

_lock=threading.Lock()
_cache={}


def web_search(query, limit=5):
    query=str(query).strip()
    if not query or len(query)>500: raise ValueError("搜索关键词必须在 1 到 500 字以内")
    limit=max(1,min(int(limit),10)); key=(query,limit)
    with _lock:
        cached=_cache.get(key)
        if cached and time.monotonic()-cached[0]<300: return {**cached[1],"cached":True}
    from ddgs import DDGS
    errors=[]
    for backend in ("bing","brave","duckduckgo"):
        try:
            rows=DDGS(timeout=8).text(query,max_results=limit,backend=backend)
            results=[{"title":r.get("title",""),"url":r.get("href",""),"snippet":r.get("body","")} for r in rows if urlparse(r.get("href","")).scheme in {"http","https"}]
            if not results: continue
            result={"query":query,"provider":backend,"results":results,"cached":False,"fetched_at":time.strftime("%Y-%m-%d %H:%M:%S")}
            with _lock:
                if len(_cache)>100: _cache.clear()
                _cache[key]=(time.monotonic(),result)
            return result
        except Exception as exc: errors.append(type(exc).__name__)
    return {"query":query,"results":[],"error":"公共搜索入口暂不可用，请稍后重试；本次没有获取联网资料","providersTried":["bing","brave","duckduckgo"]}


def status():
    return {"configured":True,"requiresKey":False,"providers":["bing","brave","duckduckgo"],"stability":"公共入口可能限流或不可用"}
