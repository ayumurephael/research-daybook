"""One definition of idle/busy/unknown used by monitor and assistant."""
import math

def gpu_state(gpu,max_memory_mib=2048,max_utilization=5):
    used=gpu.get("memory_used_mib"); util=gpu.get("utilization_gpu_pct")
    if used is None or util is None or gpu.get("process_query_ok") is False:
        return "unknown"
    try:
        used=float(used); util=float(util)
        if not math.isfinite(used) or not math.isfinite(util) or used<0 or not 0<=util<=100: return "unknown"
    except (TypeError,ValueError): return "unknown"
    return "idle" if used<=max_memory_mib and util<=max_utilization and not gpu.get("processes") and not gpu.get("process_count") else "busy"
