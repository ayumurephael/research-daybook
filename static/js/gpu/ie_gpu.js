function initializeGpuSelection() {
  const config = state.gpu.config;
  if (!config?.configured) return;
  const accounts = config.accounts || [];
  const ports = config.ports || [];
  const savedAccount = localStorage.getItem("thuIeGpuDashboardAccount");
  const savedPort = localStorage.getItem("thuIeGpuDashboardPort");
  if (!state.gpu.account || !accounts.some((account) => account.id === state.gpu.account)) {
    state.gpu.account =
      accounts.find((account) => account.id === savedAccount)?.id || config.default_account || accounts[0]?.id || "";
  }
  if (state.gpu.port && !ports.some((server) => String(server.port) === String(state.gpu.port))) {
    state.gpu.port = "";
  } else if (!state.gpu.port && savedPort && ports.some((server) => String(server.port) === savedPort)) {
    state.gpu.port = savedPort;
  }
}

function gpuGib(mib) {
  if (mib == null) return "--";
  return `${(Number(mib) / 1024).toFixed(1)} GiB`;
}

function gpuPct(value) {
  return value == null ? "--" : `${value}%`;
}

function gpuWatts(value) {
  return value == null ? "--" : `${Number(value).toFixed(0)} W`;
}

function gpuFormatTime(value) {
  if (!value) return "--";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function gpuThresholds() {
  return {
    memMib: Number(state.gpu.idleMemGiB ?? 2) * 1024,
    util: Number(state.gpu.idleUtil ?? 5),
  };
}

function gpuIsIdle(gpu) {
  const thresholds = gpuThresholds();
  if (gpu.memory_used_mib == null || gpu.utilization_gpu_pct == null || gpu.process_query_ok === false) return false;
  const used = Number(gpu.memory_used_mib);
  const util = Number(gpu.utilization_gpu_pct);
  const procs = Number(gpu.process_count ?? gpu.processes?.length);
  return Number.isFinite(used) && Number.isFinite(util) && used>=0 && util>=0 && util<=100 && used <= thresholds.memMib && util <= thresholds.util && procs === 0;
}

function gpuStatus(gpu) {
  const used=Number(gpu.memory_used_mib),util=Number(gpu.utilization_gpu_pct);
  if(!Number.isFinite(used) || !Number.isFinite(util) || used<0 || util<0 || util>100)return "unknown";
  if (gpu.memory_used_mib == null || gpu.utilization_gpu_pct == null || gpu.process_query_ok === false || (gpu.process_count == null && !Array.isArray(gpu.processes))) return "unknown";
  return gpuIsIdle(gpu) ? "idle" : "busy";
}

function gpuStatusText(status) {
  if (status === "idle") return "空闲";
  if (status === "error") return "异常";
  if (status === "unknown") return "采样未知";
  return "占用";
}

function gpuServerStatus(server) {
  if (!server.ok) return "error";
  return (server.gpus || []).some(gpuIsIdle) ? "idle" : "busy";
}

function gpuSummary(servers) {
  let total = 0;
  let idle = 0;
  let busy = 0;
  let unknown = 0;
  let reachable = 0;
  let errors = 0;
  for (const server of servers || []) {
    if (server.ok) reachable += 1;
    else errors += 1;
    for (const gpu of server.gpus || []) {
      total += 1;
      if (gpuIsIdle(gpu)) idle += 1;
      else if (gpuStatus(gpu)==="unknown") unknown+=1;
      else busy += 1;
    }
  }
  return { total, idle, busy, unknown, reachable, errors, servers: (servers || []).length };
}

function gpuIdleSignature(payload = state.gpu.payload) {
  const parts = [];
  for (const server of payload?.servers || []) {
    if (!server.ok) continue;
    if (state.gpu.port && String(server.port) !== String(state.gpu.port)) continue;
    for (const gpu of server.gpus || []) {
      if (state.gpu.watchIndex !== "" && String(gpu.index) !== String(state.gpu.watchIndex)) continue;
      if (gpuIsIdle(gpu)) parts.push(`${server.port}:${gpu.index}`);
    }
  }
  return parts.sort().join("|");
}

function notifyGpuIdle(payload, previousSignature) {
  if (!state.gpu.idleNotify || !payload) return;
  const nextSignature = gpuIdleSignature(payload);
  const previous = new Set(String(previousSignature || "").split("|").filter(Boolean));
  const next = nextSignature.split("|").filter(Boolean);
  const added = next.filter((item) => !previous.has(item));
  state.gpu.lastIdleSignature = nextSignature;
  localStorage.setItem("thuIeGpuIdleSignature", nextSignature);
  if (!previousSignature || !added.length) return;
  const message = `${added.length} 块 GPU 新变为空闲：${added.join(", ")}`;
  toast(message, { id: "open-gpu", label: "查看", run: () => activateView("gpu") });
  notifyIfAllowed("THU 工业工程系 GPU", message);
}

function gpuVisibleServers() {
  const servers = state.gpu.payload?.servers || [];
  if (state.gpu.filter === "all") return servers;
  if (state.gpu.filter === "error") return servers.filter((server) => !server.ok);
  return servers
    .map((server) => {
      if (!server.ok) return null;
      const gpus = (server.gpus || []).filter((gpu) => gpuStatus(gpu) === state.gpu.filter);
      return gpus.length ? { ...server, gpus } : null;
    })
    .filter(Boolean);
}

function gpuStatusQuery() {
  const params = new URLSearchParams();
  if (state.gpu.account) params.set("account", state.gpu.account);
  if (state.gpu.port) params.set("ports", state.gpu.port);
  const query = params.toString();
  return query ? `?${query}` : "";
}

async function loadGpuConfig() {
  state.gpu.config = await api("/api/gpu/config");
  initializeGpuSelection();
  renderNav();
  renderGpuRefresh("gpu");
}

async function ensureGpuConfig() {
  if (state.gpu.config) return;
  try {
    await loadGpuConfig();
  } catch (error) {
    state.gpu.config = { configured: false, error: error.message, accounts: [], ports: [] };
    renderGpuRefresh("gpu");
  }
}

async function refreshGpuStatus() {
  await ensureGpuConfig();
  if (!state.gpu.config?.configured) return;
  const query=gpuStatusQuery();
  if(state.gpu.loading && state.gpu.pendingQuery===query) return;
  const requestId=++state.gpu.requestId;
  state.gpu.pendingQuery=query; state.gpu.loading=true; state.gpu.error="";
  renderGpuRefresh("gpu");
  try {
    const payload=await api("/api/gpu/status"+query);
    if(requestId!==state.gpu.requestId || query!==gpuStatusQuery())return;
    const previous=state.gpu.lastIdleSignature;state.gpu.payload=payload;rememberIeSample(payload);
    notifyGpuIdle(payload,previous);
  } catch(error) {if(requestId===state.gpu.requestId)state.gpu.error=error.message;}
  finally {
    if (requestId === state.gpu.requestId) {
      state.gpu.loadedOnce = true; state.gpu.loading = false;
      renderNav();
      renderGpuRefresh("gpu");
      resetGpuTimer();
    }
  }
}

function resetGpuTimer() {
  if (state.gpu.timer) {
    clearInterval(state.gpu.timer);
    state.gpu.timer = null;
  }
  if (state.view === "gpu" && state.gpu.auto && state.gpu.config?.configured) {
    state.gpu.timer = setInterval(() => { if (!document.hidden && !window.daybookUiMenusOpen?.() && !document.getElementById("monitorDetail") && !document.activeElement?.closest(".monitor-page input:not([type=checkbox]), .monitor-page select")) refreshGpuStatus(); }, Number(state.gpu.interval || 20000));
  }
}

async function ensureGpuView() {
  await ensureGpuConfig();
  resetGpuTimer();
  if (state.gpu.config?.configured && !state.gpu.payload && !state.gpu.loading && !state.gpu.loadedOnce) {
    await refreshGpuStatus();
  }
}

function renderGpuSelect(kind, label, currentValue, options) {
  const current = options.find((option) => String(option.value) === String(currentValue)) || options[0];
  return `
    <div class="gpu-field">
      <span>${label}</span>
      <div class="gpu-select" data-gpu-select="${kind}">
        <button class="gpu-select-trigger" type="button" data-gpu-select-toggle="${kind}" aria-haspopup="listbox" aria-expanded="false">
          <span class="gpu-select-icon">${icon(current.icon || "server")}</span>
          <span class="gpu-select-copy">
            <strong>${escapeHtml(current.label)}</strong>
            ${current.meta ? `<small>${escapeHtml(current.meta)}</small>` : ""}
          </span>
          <span class="select-caret">${icon("chevron-right")}</span>
        </button>
        <div class="gpu-select-menu" role="listbox" aria-label="${escapeHtml(label)}">
          ${options
            .map(
              (option) => `
                <button class="gpu-select-option ${String(option.value) === String(currentValue) ? "selected" : ""}" type="button" role="option" aria-selected="${String(option.value) === String(currentValue)}" data-gpu-select-set="${kind}" data-gpu-select-value="${escapeHtml(option.value)}">
                  <span class="gpu-select-icon">${icon(option.icon || "server")}</span>
                  <span class="gpu-select-copy">
                    <strong>${escapeHtml(option.label)}</strong>
                    ${option.meta ? `<small>${escapeHtml(option.meta)}</small>` : ""}
                  </span>
                </button>
              `,
            )
            .join("")}
        </div>
      </div>
    </div>
  `;
}

function renderGpuStepper(kind, label, value, unit, min, max, step) {
  return `
    <div class="gpu-field range-field">
      <span>${label}</span>
      <div class="gpu-threshold-head">
        <div class="gpu-stepper">
          <button type="button" data-gpu-step="${kind}" data-gpu-step-value="${-step}" aria-label="减小${label}">${icon("minus")}</button>
          <input id="${kind === "mem" ? "gpuIdleMem" : "gpuIdleUtil"}" type="number" min="${min}" max="${max}" step="${step}" value="${escapeHtml(value)}" inputmode="decimal" aria-label="${label}，${unit}" />
          <button type="button" data-gpu-step="${kind}" data-gpu-step-value="${step}" aria-label="增大${label}">${icon("plus")}</button>
        </div>
        <span class="gpu-unit" lang="en">${unit}</span>
      </div>
    </div>
  `;
}

function clampGpuValue(kind, value) {
  const min = 0;
  const max = kind === "mem" ? 80 : 100;
  const fallback = kind === "mem" ? 2 : 5;
  const numeric = Number(value);
  if (Number.isNaN(numeric)) return fallback;
  return Math.min(max, Math.max(min, numeric));
}

function syncGpuThresholdFields(kind) {
  const value = kind === "mem" ? state.gpu.idleMemGiB : state.gpu.idleUtil;
  const input = kind === "mem" ? $("#gpuIdleMem") : $("#gpuIdleUtil");
  if (input) input.value = value;
  return input;
}

function setGpuThreshold(kind, value) {
  const next = clampGpuValue(kind, value);
  if (kind === "mem") {
    state.gpu.idleMemGiB = Math.round(next * 2) / 2;
  } else {
    state.gpu.idleUtil = Math.round(next);
  }
  const input = syncGpuThresholdFields(kind);
  state.gpu.lastIdleSignature = gpuIdleSignature();
  localStorage.setItem("thuIeGpuIdleSignature", state.gpu.lastIdleSignature);
  renderGpuRefresh("gpu", input);
}

function renderHostKeyApproval(server) {
  if(!server.host_key)return "";
  const key=server.host_key;
  return `<div class="gpu-host-key"><p>请通过可信渠道核对服务器指纹：</p><code>${escapeHtml(key.host)}<br>${escapeHtml(key.fingerprint)}</code><button class="ghost-button" data-trust-host="${escapeAttribute(key.host)}" data-trust-fingerprint="${escapeAttribute(key.fingerprint)}">已核对，信任此指纹</button></div>`;
}
async function approveGpuHostKey(host,fingerprint) {
  if(!confirm("请确认你已通过可信渠道核对 SSH 主机指纹：\n"+host+"\n"+fingerprint))return;
  await api("/api/gpu/host-keys/approve",{method:"POST",body:JSON.stringify({host,fingerprint})});
  state.gpu.loadedOnce=false;await refreshGpuStatus();
}
