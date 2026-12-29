function rememberIeSample(payload) {
  const online = (payload.servers || []).filter(server => server.ok);
  const scope = gpuStatusQuery();
  if (state.gpu.historyScope !== scope) {
    state.gpu.history = [];
    state.gpu.historyScope = scope;
  }
  if (!online.length || state.gpu.history.at(-1)?.at === payload.fetched_at) return;
  // Broken connections, a different set of devices or changed thresholds are not comparable.
  const readings = online.flatMap(server => (server.gpus || []).map(gpu => `${server.port}:${gpu.uuid || gpu.index}`)).sort();
  const thresholds = JSON.stringify(gpuThresholds());
  const coverage = JSON.stringify([thresholds, readings]);
  state.gpu.historyThresholds = thresholds;
  if (state.gpu.historyCoverage !== coverage) state.gpu.history = [];
  state.gpu.historyCoverage = coverage;
  const summary = gpuSummary(online);
  if (summary.total && !summary.unknown) {
    state.gpu.history.push({ at: payload.fetched_at, idle: summary.idle });
    state.gpu.history = state.gpu.history.slice(-60);
  }
}

// Expanded cards and their process ordering belong to a device on a specific account and host.
const openDevices = new Set();
const closedNodes = new Set();
const processOrders = new Map();
const processColumns = [
  ["pid", "PID / 程序"], ["owner", "用户"], ["used_memory_mib", "显存"],
  ["cpu_pct", "CPU"], ["host_memory_pct", "主机 RAM"], ["elapsed", "运行时长"],
];
function nodeName(server) {
  return server.host || server.configured?.configured_host || `SSH ${server.port}`;
}
function nodeKey(server) {
  return JSON.stringify([state.gpu.account, String(server.port)]);
}
function deviceKey(server, gpu) {
  return JSON.stringify([server.group ? "group" : state.gpu.account, String(server.port), gpu.uuid || `index-${gpu.index}`]);
}
function modelName(value) {
  return String(value || "型号未知").replace(/^NVIDIA\s+/i, "");
}
function deviceFree(gpu) {
  return gpu.memory_free_mib == null ? "—" : obsNumber(gpu.memory_free_mib / 1024, 1, " GiB");
}
function programsOn(gpu) {
  return gpu.process_query_ok === false || !Array.isArray(gpu.processes) ? null : gpu.processes;
}
function processName(p) {
  return p.process_name || p.executable || "—";
}
function processMatches(p, term) {
  return [p.pid, p.owner, p.process_name, p.executable].join(" ").toLowerCase().includes(term);
}
function visibleIeHosts() {
  const term = state.gpu.search.trim().toLowerCase();
  const index = /^gpu\s*(\d+)$/.exec(term)?.[1];
  const field = {free:"memory_free_mib", memory:"memory_used_mib", utilization:"utilization_gpu_pct", temperature:"temperature_c"}[state.gpu.sort];
  return gpuVisibleServers().map(server => {
    const hostMatches = index == null && `${nodeName(server)} ${server.port}`.toLowerCase().includes(term);
    const gpus = (server.gpus || []).filter(gpu =>
      index != null ? Number(gpu.index) === Number(index) : hostMatches || `${gpu.name} ${gpu.uuid || ""} GPU ${gpu.index}`.toLowerCase().includes(term) ||
      (programsOn(gpu) || []).some(p => processMatches(p, term)));
    gpus.sort((a,b) => (field ? (b[field] ?? -1) - (a[field] ?? -1) : 0) || a.index - b.index);
    return {...server, gpus, hostMatches};
  }).filter(server => server.gpus.length || server.hostMatches);
}
function durationSeconds(text) {
  const match = String(text ?? "").trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  return match ? (Number(match[1] || 0) * 24 + Number(match[2] || 0)) * 3600 + Number(match[3]) * 60 + Number(match[4]) : null;
}
function processValue(p, field) {
  if (field === "elapsed") return durationSeconds(p.elapsed);
  if (field === "owner") return p.owner || null;
  return p[field] == null ? null : Number(p[field]);
}
function orderedPrograms(items, order) {
  return [...items].sort((a,b) => {
    const av = processValue(a, order.field), bv = processValue(b, order.field);
    if (av == null || bv == null) return Number(av == null) - Number(bv == null);
    const delta = order.field === "owner" ? av.localeCompare(bv) : av - bv;
    return (order.descending ? -delta : delta) || Number(a.pid) - Number(b.pid);
  });
}
function processOrder(key) {
  return processOrders.get(key) || {field:"used_memory_mib", descending:true};
}
function previewPrograms(gpu, term) {
  const items = programsOn(gpu);
  if (!items) return '<span class="unit-no-process">进程不可读</span>';
  if (!items.length) return '<span class="unit-no-process">无计算进程</span>';
  const hits = term ? items.filter(p => processMatches(p,term)) : [];
  const examples = hits.length ? hits : items;
  const names = [...new Set(examples.map(p => processName(p).split("/").pop()))].filter(Boolean);
  const owners = [...new Set(examples.map(p => p.owner).filter(Boolean))];
  const namesLabel = names.join("、"), ownerLabel = owners.join("、");
  return `<span class="unit-program-name" title="${escapeAttribute(namesLabel)}">${markSearchText(namesLabel, term)}</span>
    ${owners.length ? `<span class="unit-owner" title="${escapeAttribute(ownerLabel)}">${markSearchText(ownerLabel, term)}</span>` : ""}`;
}
function cardProcessTable(gpu, key, term = state.gpu.search.trim().toLowerCase()) {
  const rows = programsOn(gpu);
  if (!rows) return '<p class="unit-empty">此次采样未能读取这张卡的进程。</p>';
  if (!rows.length) return '<p class="unit-empty">这张卡当前没有计算进程。</p>';
  const order = processOrder(key);
  const headers = processColumns.map(([field,label]) => {
    const sorted = order.field === field;
    return `<th scope="col"${sorted ? ` aria-sort="${order.descending ? "descending" : "ascending"}"` : ""}>
      <button type="button" data-unit-sort="${field}" title="按${label}排序">${label}${sorted ? `<span aria-hidden="true">${order.descending ? "↓" : "↑"}</span>` : ""}</button></th>`;
  }).join("");
  const options = processColumns.flatMap(([field,label]) => [true,false].map(descending =>
    `<option value="${field}:${descending ? "desc" : "asc"}"${order.field === field && order.descending === descending ? " selected" : ""}>${label} · ${descending ? "降序" : "升序"}</option>`)).join("");
  const body = orderedPrograms(rows,order).map(p => {
    const name = processName(p);
    return `<tr${term && processMatches(p,term) ? ' class="unit-search-hit"' : ""}><td class="unit-pid"><strong>${escapeHtml(p.pid ?? "—")}</strong><code>${escapeHtml(name)}</code></td>
      <td class="unit-process-owner"><small>用户</small>${escapeHtml(p.owner || "—")}</td>
      <td><small>显存</small>${p.used_memory_mib == null ? "—" : obsNumber(p.used_memory_mib / 1024, 1, " GiB")}</td>
      <td><small>CPU</small>${obsNumber(p.cpu_pct, 1, "%")}</td><td><small>主机 RAM</small>${obsNumber(p.host_memory_pct, 1, "%")}</td>
      <td class="unit-elapsed"><small>运行时长</small>${escapeHtml(p.elapsed || "—")}</td></tr>`;
  }).join("");
  return `${rows.length > 1 ? `<label class="unit-mobile-order">进程排序<select data-unit-order aria-label="此卡进程排序">${options}</select></label>` : ""}
    <table class="unit-process-table" aria-label="GPU ${escapeAttribute(gpu.index)} 的进程"><thead><tr>${headers}</tr></thead><tbody>${body}</tbody></table>`;
}
function deviceAttributes(server, gpu) {
  return `data-monitor-host="${escapeAttribute(server.port)}"${gpu ? ` data-monitor-device="${escapeAttribute(gpu.index)}"` : ""} aria-haspopup="dialog"`;
}
function cardBody(server, gpu, key) {
  if (gpu.lab) return groupCardBody(server, gpu, key);
  return `<div class="unit-detail-head"><h4>GPU ${escapeHtml(gpu.index)} 的进程</h4><button type="button" class="unit-spec" ${deviceAttributes(server,gpu)}>${icon("settings")}设备参数</button></div>
    ${cardProcessTable(gpu,key,server.group ? "" : undefined)}`;
}
function renderGpuUnit(server, gpu, mixedModel) {
  const key = deviceKey(server,gpu), open = openDevices.has(key), status = gpu.lab ? (gpu.occupied ? "busy" : "idle") : gpuStatus(gpu);
  const programs = programsOn(gpu);
  const used = gpu.lab ? gpu.used_gb : gpu.memory_used_mib, free = gpu.lab ? gpu.free_gb : gpu.memory_free_mib,
    total = gpu.lab ? gpu.total_gb : gpu.memory_total_mib;
  const unit = gpu.lab ? "GB" : "GiB";
  const memory = (value, suffix = true) => obsNumber(value == null ? null : value / (gpu.lab ? 1 : 1024), 1, suffix ? " " + unit : "");
  const pct = total > 0 && used != null ? Math.min(100, Math.max(0, used / total * 100)) : null;
  const freePct = total > 0 && free != null ? Math.min(100 - (pct ?? 0), Math.max(0, free / total * 100)) : null;
  const load = gpu.utilization_gpu_pct;
  return `<details class="ie-gpu-unit" data-ui-key="${escapeAttribute(key)}" data-unit-port="${escapeAttribute(server.port)}" data-unit-index="${escapeAttribute(gpu.index)}" ${open ? "open" : ""}>
    <summary class="unit-summary" title="展开或收起 GPU ${escapeAttribute(gpu.index)} 的详情">
      <span class="unit-identity"><strong>GPU ${escapeHtml(gpu.index)}</strong><span class="unit-state ${status}"><i></i>${gpu.lab && gpu.occupied ? "使用中" : gpuStatusText(status)}</span>${mixedModel ? `<small>${escapeHtml(modelName(gpu.name))}</small>` : ""}</span>
      <span class="unit-memory" title="${escapeAttribute(`红色已用 ${memory(used)} / 总计 ${memory(total)}，绿色可用 ${memory(free)}，底色为保留或未知`)}"><span class="unit-reading"><span class="unit-mobile-label">已用显存 </span><b>${memory(used,false)}</b><small> / ${memory(total)}</small></span>
        <span class="unit-meter${pct == null || freePct == null ? " unavailable" : ""}" aria-hidden="true"><i class="unit-meter-used" style="width:${pct ?? 0}%"></i><i class="unit-meter-free" style="width:${freePct ?? 0}%"></i></span>
        <small class="unit-memory-free">可用 ${memory(free)}</small></span>
      <span class="unit-compute"><span class="unit-mobile-label">负载 </span>${obsNumber(load,0,"%")}</span>
      <span class="unit-programs">${gpu.lab ? `<span class="unit-owner">${markSearchText(gpu.owners || "—", state.groupGpu.search.trim())}</span>` : previewPrograms(gpu,server.group ? "" : state.gpu.search.trim().toLowerCase())}</span>
      <span class="unit-open"><span>${gpu.lab ? "详情" : programs ? `${programs.length} 个进程` : "查看"}</span>${icon("chevron-down")}</span>
    </summary><div class="unit-detail">${open ? cardBody(server,gpu,key) : ""}</div></details>`;
}
function nodeIdleBadge(server) {
  const idle = (server.gpus || []).filter(gpu => gpuStatus(gpu) === "idle").length;
  return idle ? `<span class="node-idle">空闲 ${idle}</span>` : "";
}
function renderNode(server) {
  const source = state.gpu.payload?.servers?.find(s => String(s.port) === String(server.port)) || server;
  const devices = server.gpus || [], models = [...new Set((source.gpus || []).map(gpu => modelName(gpu.name)))];
  const host = nodeName(server), key = nodeKey(server), opened = !closedNodes.has(key);
  const count = source.gpus?.length || 0;
  const countLabel = devices.length === count ? `${count} 张 GPU` : `${devices.length} / ${count} 张 GPU`;
  return `<section class="ie-node${!server.ok ? " node-offline" : ""}" aria-label="${escapeAttribute(host)}">
    <details class="ie-node-fold" data-node-key="${escapeAttribute(key)}" data-ui-key="host-${escapeAttribute(key)}"${opened ? " open" : ""}>
    <summary class="node-heading"><span class="node-mark" aria-hidden="true">${icon("server")}</span>
      <span class="node-name"><strong>${escapeHtml(host)}</strong><span><code>SSH ${escapeHtml(server.port)}</code>${models.length ? `<i></i>${escapeHtml(models.join(" · "))}` : ""}</span></span>
      <span class="node-count">${nodeIdleBadge(source)}${server.ok ? countLabel : "未连接"}</span><span class="node-chevron">${icon("chevron-down")}</span></summary>
    ${!server.ok ? `<div class="node-error">${icon("triangle-alert")}<span>${escapeHtml(server.error || "此入口未返回数据")}</span></div>` :
      devices.length ? `<div class="unit-labels" aria-hidden="true"><span>设备</span><span>已用 / 总显存</span><span>GPU 负载</span><span>程序 / 用户</span><span></span></div>
      <div class="node-units">${devices.map(gpu => renderGpuUnit(server,gpu,models.length > 1)).join("")}</div>` : '<p class="unit-empty">此入口未返回 GPU</p>'}</details>
    <button class="node-info" ${deviceAttributes(server)} aria-label="${escapeAttribute(host)} 主机详情" title="主机详情">${icon("settings")}</button></section>`;
}
function gpuSearchFeedback(count, extra = "") {
  return `<div class="search-feedback" role="status">匹配 ${count} 张 GPU${extra}</div>`;
}
function gpuEmptyResults() {
  return '<div class="ie-board-empty">没有符合条件的 GPU<button type="button" class="text-button" data-monitor-reset>清除筛选</button></div>';
}
function ieResults() {
  const g = state.gpu, visible = visibleIeHosts();
  if (!g.payload) return `<div class="ie-board-empty" role="status">${g.loading ? "正在读取设备…" : "尚未取得设备采样"}</div>`;
  const count = visible.reduce((n, server) => n + (server.ok ? server.gpus.length : 0), 0);
  const errors = visible.filter(server => !server.ok).length;
  const feedback = g.search.trim() ? gpuSearchFeedback(count, errors ? ` · ${errors} 个异常入口` : "") : "";
  const empty = !visible.length && (g.filter !== "all" || g.search.trim()) ? gpuEmptyResults() : "";
  return feedback + (visible.map(renderNode).join("") || empty || '<div class="ie-board-empty" role="status">尚未取得设备采样</div>');
}
function renderIeBoard(summary) {
  const g = state.gpu;
  const loaded = Boolean(g.payload);
  const filters = [["all","全部",summary.total],["idle","空闲",summary.idle],["busy","占用",summary.busy]];
  if (summary.unknown || g.filter === "unknown") filters.push(["unknown","未知",summary.unknown]);
  if (summary.errors || g.filter === "error") filters.push(["error","异常入口",summary.errors]);
  const order = [["index","GPU 编号"],["free","可用显存最多"],["memory","显存占用最多"],["utilization","计算负载最高"],["temperature","温度最高"]];
  return `<section class="ie-board${g.viewMode === "compact" ? " is-dense" : ""}" aria-label="按主机查看 GPU">
    <div class="ie-board-tools"><div class="ie-status-tabs" role="group" aria-label="GPU 状态">${filters.map(([value,label,n]) =>
    `<button type="button" data-gpu-filter="${value}" aria-pressed="${g.filter === value}">${label}<span>${loaded ? n : "—"}</span></button>`).join("")}</div>
    <div class="ie-board-actions"><div class="ie-search" data-search-field>${icon("search")}<input id="ieGpuSearch" type="search" value="${escapeAttribute(g.search)}" placeholder="主机、型号、用户或 PID" aria-label="查找主机、型号、程序、用户或 PID" autocomplete="off" spellcheck="false">${searchClearButton()}</div>
    <select id="ieGpuSort" aria-label="设备排序">${order.map(([key,name])=>`<option value="${key}" ${g.sort === key ? "selected" : ""}>${name}</option>`).join("")}</select>
    <button type="button" class="ie-density" id="gpuViewModeButton" aria-pressed="${g.viewMode === "compact"}" title="切换行距">${icon("list")}紧凑</button></div></div>
    <div class="ie-nodes">${ieResults()}</div></section>`;
}

function capacityByModel(servers) {
  const byModel = new Map();
  for (const server of servers.filter(s => s.ok)) {
    for (const gpu of server.gpus || []) {
      if (gpu.memory_free_mib == null) continue;
      const current = byModel.get(gpu.name);
      if (!current || gpu.memory_free_mib > current.gpu.memory_free_mib) byModel.set(gpu.name,{server,gpu});
    }
  }
  if (!byModel.size) return '<p class="unit-empty">尚未取得显存读数</p>';
  const examples = [...byModel.values()].sort((a,b) => b.gpu.memory_free_mib - a.gpu.memory_free_mib);
  return `<ul class="model-candidates">${examples.map(({server,gpu}) => `<li><button type="button" data-locate-unit="${escapeAttribute(deviceKey(server,gpu))}">
    <strong>${escapeHtml(modelName(gpu.name))}</strong><span>${escapeHtml(nodeName(server))} · GPU ${escapeHtml(gpu.index)}</span><b>${deviceFree(gpu)}</b>${icon("chevron-right")}</button></li>`).join("")}</ul>`;
}

function renderMonitorTargets(config) {
  const accounts = (config.accounts || []).map(a => ({ value: a.id, label: a.username, meta: a.home, icon: "user" }));
  const ports = [{ value: "", label: "全部入口", meta: `共 ${config.ports.length} 个入口`, icon: "server" },
    ...config.ports.map(p => ({ value: p.port, label: `${p.port} · ${p.configured_host}`, meta: p.gpu_config, icon: "server" }))];
  return `<div class="monitor-targets">${accounts.length ? renderGpuSelect("account", "账号", state.gpu.account, accounts) : ""}${renderGpuSelect("port", "SSH 入口", state.gpu.port, ports)}</div>`;
}
function renderMonitorControls() {
  const switches = `<div class="monitor-options">
    <label><input type="checkbox" id="gpuAutoRefresh" ${state.gpu.auto ? "checked" : ""}>自动刷新</label>
    <select id="gpuRefreshInterval" aria-label="刷新间隔">${[10000, 20000, 30000, 60000].map(ms => `<option value="${ms}" ${state.gpu.interval === ms ? "selected" : ""}>${ms / 1000} 秒</option>`).join("")}</select>
    <label><input type="checkbox" id="gpuIdleNotify" ${state.gpu.idleNotify ? "checked" : ""}>空闲提醒</label>
    <button type="button" class="ghost-button" data-obs-export="ie">${icon("download")}导出采样</button></div>
    <div class="obs-threshold-grid">${renderGpuStepper("mem", "空闲显存占用上限", state.gpu.idleMemGiB, "GiB", 0, 80, .5)}
      ${renderGpuStepper("util", "空闲计算负载上限", state.gpu.idleUtil, "%", 0, 100, 1)}
      <label class="gpu-field"><span>关注 GPU 编号</span><input id="gpuWatchIndex" class="gpu-watch-input" type="number" min="0" step="1" placeholder="全部编号" value="${escapeAttribute(state.gpu.watchIndex)}"></label></div>`;
  return `<div class="monitor-settings-inner">${switches}</div>`;
}

function ieIdleTrend(total) {
  const g = state.gpu;
  const trend = g.historyScope === gpuStatusQuery() && g.historyThresholds === JSON.stringify(gpuThresholds()) ? g.history : [];
  return gpuTrend(trend, "idle", total, "空闲 GPU 数量");
}

function renderGpu() {
  const g = state.gpu, config = g.config;
  if (!config) {
    queueMicrotask(ensureGpuConfig);
    return '<section class="panel span-2 page-loading" role="status">正在读取 GPU 配置…</section>';
  }
  if (!config.configured) return `<section class="panel span-2 monitor-unconfigured"><h2>院系 GPU 尚未连接</h2><p>${escapeHtml(config.error || "尚未配置连接资料")}</p><button class="ghost-button" id="gpuReloadConfigButton">重新读取</button></section>`;
  if (!g.payload && !g.loading && !g.loadedOnce) queueMicrotask(refreshGpuStatus);
  const servers = g.payload?.servers || [], totals = gpuSummary(servers);
  const time = g.payload?.fetched_at ? gpuFormatTime(g.payload.fetched_at) : "";
  const failed = Boolean(g.error || (servers.length && !totals.reachable));
  const stamp = g.loading ? "正在刷新" : g.error && time ? `更新失败 · 上次 ${time}` : failed ? "采样失败" : time ? `更新于 ${time}` : "等待采样";
  return `<div class="monitor-page ie-workbench span-2">
    <div class="monitor-bar">${renderMonitorTargets(config)}<div class="monitor-actions">
      ${config.validation_fixture || config.live_preview_source ? '<span class="monitor-preview">示例数据</span>' : ""}
      ${monitorSample(stamp, failed ? "warning" : time ? "ready" : "")}
      <button type="button" class="ghost-button" data-ie-files-from-monitor>${icon("folder")}远程文件</button><button class="primary-button" id="gpuRefreshButton" ${g.loading ? "disabled" : ""}>${icon("refresh")}刷新</button></div></div>
    ${g.error ? `<div class="obs-warning" role="status">${escapeHtml(g.error)}</div>` : ""}
    ${servers.filter(s => s.host_key).map(renderHostKeyApproval).join("")}
    ${renderIeBoard(totals)}
    <div class="monitor-extras">${monitorDisclosure("ie-monitor-options","监控设置",renderMonitorControls())}
      ${monitorDisclosure("ie-capacity","容量与趋势",`<h3>各型号最高可用显存</h3>${capacityByModel(servers)}<h3>空闲 GPU 趋势</h3>${ieIdleTrend(totals.total)}`)}</div></div>`;
}

function hostDetail(server) {
  if (!server.ok) return `<p class="obs-warning">${escapeHtml(server.error || "此入口未取得响应")}</p>`;
  const s = server.system || {}, fs = s.filesystem;
  const readings = (server.gpus || []).map(gpu => gpu.power_draw_w).filter(watts => watts != null);
  return gpuFacts([["SSH 入口", server.port], ["当前账号", server.remote_user || server.account?.username], ["系统", s.os || server.configured?.os], ["内核", s.kernel],
    ["在线时长", server.uptime], ["工作目录", server.remote_pwd], ["驱动", server.gpus?.[0]?.driver_version], ["CPU 线程", s.cpu_threads],
    ["主机负载", s.load?.join(" / ")], ["可用 / 总内存", `${gpuGib(s.memory_available_mib)} / ${gpuGib(s.memory_total_mib)}`],
    ["挂载点", fs?.mount], ["挂载盘剩余", fs && fs.available_bytes != null ? obsNumber(fs.available_bytes / 1024 ** 4, 2, " TiB") : null],
    ["挂载盘已用", obsNumber(fs?.used_pct, 1, "%")], ["GPU 合计读数", readings.length ? obsNumber(readings.reduce((a, b) => a + b, 0), 0, " W") : null],
    ["登记规格", server.configured?.cpu_memory], ["查询耗时", obsNumber(server.latency_ms, 0, " ms")]]);
}
function deviceDetail(server, gpu) {
  const t = gpu.telemetry || {};
  const fields = [["GPU 时钟","graphics_clock_mhz"," MHz"],["SM 时钟","sm_clock_mhz"," MHz"],["显存时钟","memory_clock_mhz"," MHz"],["最高 GPU 时钟","max_graphics_clock_mhz"," MHz"],
    ["PCIe 代际","pcie_generation"],["PCIe 通道","pcie_width"],["PCIe 最大代际","pcie_generation_max"],["PCIe 最大通道","pcie_width_max"],
    ["风扇","fan_pct","%"],["ECC 模式","ecc_mode"],["ECC 已纠正","ecc_corrected"],["ECC 未纠正","ecc_uncorrected"],["MIG 模式","mig_mode"],
    ["计算模式","compute_mode"],["持久模式","persistence_mode"],["VBIOS","vbios"],["设备序列号","serial"],["PCI 总线","pci_bus"]];
  const facts = [["总显存", gpuGib(gpu.memory_total_mib)], ["已用显存", gpuGib(gpu.memory_used_mib)], ["显存利用率", obsNumber(gpu.utilization_memory_pct, 0, "%")],
    ["温度", obsNumber(gpu.temperature_c, 0, " °C")], ["功耗 / 上限", `${gpuWatts(gpu.power_draw_w)} / ${gpuWatts(gpu.power_limit_w)}`], ["P-State", gpu.pstate], ["驱动", gpu.driver_version],
    ...fields.filter(([,key]) => !server.group || t[key] != null).map(([label, key, unit]) => [label, t[key] == null ? null : `${t[key]}${unit || ""}`]), ["时钟限制", t.clock_limits?.join(" · ")]];
  return `<div class="device-detail-summary"><div><span>可用显存</span><strong>${deviceFree(gpu)}</strong></div><div><span>GPU 负载</span><strong>${obsNumber(gpu.utilization_gpu_pct,0,"%")}</strong></div><span class="unit-state ${gpuStatus(gpu)}"><i></i>${gpuStatusText(gpuStatus(gpu))}</span></div>
    <h3>设备参数</h3>${gpu.uuid ? `<button class="device-uuid" data-obs-copy="${escapeAttribute(gpu.uuid)}" title="复制 UUID"><code>${escapeHtml(gpu.uuid)}</code>${icon("copy")}</button>` : ""}${gpuFacts(facts)}`;
}
function monitorServer(port) {
  return state.view === "groupGpu" ? groupDeviceServers().find(s => s.port === port) :
    state.gpu.payload?.servers?.find(s => String(s.port) === port);
}
function openMonitorDetail(trigger) {
  const server = monitorServer(trigger.dataset.monitorHost);
  if (!server) return;
  const gpu = server.gpus?.find(g => String(g.index) === trigger.dataset.monitorDevice);
  if (trigger.hasAttribute("data-monitor-device") && !gpu) return;
  const dialog = document.createElement("dialog");
  dialog.className = "monitor-dialog"; dialog.id = "monitorDetail"; dialog.setAttribute("aria-labelledby","monitorDetailTitle");
  const host = server.host || server.configured?.configured_host || `SSH ${server.port}`;
  const stamp = server.queried_at || state.gpu.payload?.fetched_at;
  const source = server.group ? (server.job ? `任务 ${server.job}` : "组内调度") : `SSH ${server.port}`;
  dialog.innerHTML = `<header><div><p>${escapeHtml(host)} · ${escapeHtml(source)} · ${escapeHtml(server.stale ? formatDateTime(stamp) : gpuFormatTime(stamp))}</p>
    <h2 id="monitorDetailTitle">${gpu ? `GPU ${escapeHtml(gpu.index)} · ${escapeHtml(modelName(gpu.name))}` : "主机详情"}</h2></div>
    <button class="icon-button" autofocus aria-label="关闭详情">${icon("x")}</button></header><div class="monitor-dialog-body">${gpu ? deviceDetail(server,gpu) : server.group ? groupHostDetail(server) : hostDetail(server)}</div>`;
  document.body.append(dialog);
  dialog.querySelector("header button").onclick = () => dialog.close();
  dialog.addEventListener("click", event => { if (event.target === dialog) {
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  } });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (state.view !== (server.group ? "groupGpu" : "gpu")) return;
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
    else [...document.querySelectorAll("[data-monitor-host]")].find(b => b.dataset.monitorHost === trigger.dataset.monitorHost && b.dataset.monitorDevice === trigger.dataset.monitorDevice)?.focus({preventScroll:true});
  }, { once: true });
  dialog.showModal();
}

function findCard(details) {
  const server = monitorServer(details.dataset.unitPort);
  const gpu = server?.gpus?.find(g => String(g.index) === details.dataset.unitIndex);
  return gpu && deviceKey(server,gpu) === details.dataset.uiKey ? {server,gpu} : null;
}
function updateCardOrder(details, field, descending) {
  const card = findCard(details);
  if (!card || !processColumns.some(([name]) => name === field)) return;
  const key = details.dataset.uiKey;
  processOrders.set(key,{field,descending});
  details.querySelector(".unit-detail").innerHTML = cardBody(card.server, card.gpu, key);
}
document.addEventListener("toggle", event => {
  const node = event.target;
  if (!node.isConnected || !node.matches?.(".ie-gpu-unit, .ie-node-fold")) return;
  if (node.matches(".ie-node-fold")) {
    if (node.open) closedNodes.delete(node.dataset.nodeKey);
    else closedNodes.add(node.dataset.nodeKey);
    return;
  }
  const key = node.dataset.uiKey, detail = node.querySelector(".unit-detail");
  if (!node.open) { openDevices.delete(key); detail.replaceChildren(); return; }
  const card = findCard(node);
  if (!card) return;
  openDevices.add(key);
  if (!detail.childElementCount) detail.innerHTML = cardBody(card.server,card.gpu,key);
}, true);
document.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.hasAttribute("data-monitor-host")) { openMonitorDetail(button); return; }
  const details = button.closest(".ie-gpu-unit");
  if (details && button.hasAttribute("data-unit-sort")) {
    const key = details.dataset.uiKey, field = button.dataset.unitSort;
    const oldOrder = processOrder(key);
    updateCardOrder(details, field, field === oldOrder.field ? !oldOrder.descending : field !== "owner");
    details.querySelector(`[data-unit-sort="${field}"]`)?.focus({preventScroll:true});
  } else if (button.hasAttribute("data-monitor-reset")) {
    const group = state.view === "groupGpu";
    const field = document.getElementById(group ? "labSearch" : "ieGpuSearch");
    const monitor = group ? state.groupGpu : state.gpu;
    monitor.filter = "all"; monitor.search = "";
    field.value = "";
    updateGpuResults();
    field.focus({preventScroll:true});
  } else if (button.hasAttribute("data-locate-unit")) {
    const key = button.dataset.locateUnit;
    state.gpu.search = ""; state.gpu.filter = "all";
    document.getElementById("ieGpuSearch").value = "";
    updateGpuResults();
    const card = [...document.querySelectorAll(".ie-gpu-unit")].find(node => node.dataset.uiKey === key);
    if (!card) return;
    card.closest(".ie-node-fold").open = true;
    card.open = true;
    card.querySelector("summary").focus({preventScroll:true});
    card.scrollIntoView({block:"start",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"});
  }
});
// An in-flight poll may finish after the user starts editing. Keep the active
// controls attached while refreshing their siblings, including sample warnings.
function renderGpuRefresh(view, thresholdInput) {
  if (state.view !== view) return;
  const page = document.querySelector("#content .monitor-page");
  // Committing a threshold on blur happens before the destination receives
  // its click. Avoid replacing the navigation, toolbar and steppers.
  if (thresholdInput?.isConnected) {
    const totals = gpuSummary(state.gpu.payload?.servers);
    for (const key of ["idle", "busy"]) {
      const badge = page.querySelector(`[data-gpu-filter="${key}"] span`);
      if (badge) badge.textContent = state.gpu.payload ? totals[key] : "—";
    }
    const chart = page.querySelector('[data-ui-key="ie-capacity"] .monitor-disclosure-body');
    if (chart) chart.lastElementChild.outerHTML = ieIdleTrend(totals.total);
    // Thresholds affect membership only for the two availability filters.
    if (["idle", "busy"].includes(state.gpu.filter)) {
      const visible = visibleIeHosts().flatMap(s => s.gpus.map(gpu => deviceKey(s, gpu)));
      const cards = page.querySelectorAll(".ie-nodes .ie-gpu-unit");
      if (cards.length !== visible.length || visible.some((key,i) => cards[i].dataset.uiKey !== key)) return updateGpuResults();
    }
    for (const node of page.querySelectorAll(".ie-nodes .ie-node")) {
      const server = monitorServer(node.querySelector(".node-info").dataset.monitorHost);
      if (!server?.ok) continue;
      const counts = node.querySelector(".node-count");
      counts.querySelector(".node-idle")?.remove();
      counts.insertAdjacentHTML("afterbegin", nodeIdleBadge(server));
      for (const card of node.querySelectorAll(".ie-gpu-unit")) {
        const current = findCard(card);
        if (!current) continue;
        const status = gpuStatus(current.gpu);
        const label = card.querySelector(".unit-state");
        label.className = "unit-state " + status;
        label.innerHTML = `<i></i>${gpuStatusText(status)}`;
      }
    }
    return;
  }
  const field = document.activeElement?.closest(".native-options")
    ? page?.querySelector('.enhanced-select-trigger[aria-expanded="true"]')
    : document.activeElement;
  const pinned = field?.closest(".ie-board-actions, .monitor-settings-inner, .monitor-context, .monitor-targets");
  if (!page || !pinned || !page.contains(pinned)) return renderContent();
  const draft = document.createElement("template");
  draft.innerHTML = view === "gpu" ? renderGpu() : renderGroupGpu();
  const fresh = draft.content.querySelector(".monitor-page");
  if (!fresh) return renderContent();
  const layout = window.daybookWorkspace?.snapshot(page);
  const region = pinned.closest(".ie-board, .monitor-bar, .monitor-extras");
  const selector = region.matches(".ie-board") ? ".ie-board" : region.matches(".monitor-bar") ? ".monitor-bar" : ".monitor-extras";
  const next = fresh.querySelector(`:scope > ${selector}`);
  if (!next) return renderContent();
  // Changes before or after the pinned region may include new or removed nodes.
  while (region.previousElementSibling) region.previousElementSibling.remove();
  while (region.nextElementSibling) region.nextElementSibling.remove();
  while (next.previousElementSibling) region.before(fresh.firstElementChild);
  while (next.nextElementSibling) region.after(fresh.lastElementChild);
  if (region.matches(".ie-board")) {
    region.querySelector(".ie-status-tabs").innerHTML = next.querySelector(".ie-status-tabs")?.innerHTML || "";
    region.querySelector(".ie-nodes").replaceWith(next.querySelector(".ie-nodes"));
  } else if (region.matches(".monitor-extras")) {
    region.lastElementChild.replaceWith(next.lastElementChild);
  } else {
    region.querySelector(".monitor-actions").replaceWith(next.querySelector(".monitor-actions"));
  }
  if (layout) window.daybookWorkspace.restore(page, layout);
}

// Keep the search and sort controls attached so the browser owns selection, IME and undo.
function updateGpuResults() {
  const results = document.querySelector(".monitor-page .ie-nodes");
  if (!results) return;
  const group = state.view === "groupGpu";
  const monitor = group ? state.groupGpu : state.gpu;
  for (const button of results.closest(".ie-board").querySelectorAll(".ie-status-tabs button")) {
    button.setAttribute("aria-pressed", (button.dataset.gpuFilter ?? button.dataset.groupFilter) === monitor.filter);
  }
  results.innerHTML = group ? groupResults() : ieResults();
}
bindLiveSearch("ieGpuSearch", input => {
  state.gpu.search = input.value;
  updateGpuResults();
});
document.addEventListener("change", event => {
  const select = event.target;
  if (select.id === "ieGpuSort") {
    state.gpu.sort = select.value;
    updateGpuResults();
  } else if (select.matches("[data-unit-order]")) {
    const details = select.closest(".ie-gpu-unit"), [field,dir] = select.value.split(":");
    updateCardOrder(details, field, dir === "desc");
    queueMicrotask(() => details.querySelector(".unit-mobile-order button")?.focus({preventScroll:true}));
  }
});

function downloadGpuSample(kind) {
  const payload = kind === "ie" ? state.gpu.payload : state.groupGpu.payload;
  if (!payload) return toast("暂时没有可导出的采样");
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
  const link = document.createElement("a"); link.href = url; link.download = `${kind}-gpu-${new Date().toISOString().replaceAll(":", "-")}.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-obs-copy], [data-obs-export]");
  if (!button) return;
  event.preventDefault(); event.stopImmediatePropagation();
  if (button.dataset.obsExport) return downloadGpuSample(button.dataset.obsExport);
  try { await navigator.clipboard.writeText(button.dataset.obsCopy); toast("已复制"); } catch { toast("复制失败，请手动选择文本"); }
});
