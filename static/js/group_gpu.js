function resetGroupGpuTimer() {
  clearInterval(state.groupGpu.timer); state.groupGpu.timer = null;
  if (state.view === "groupGpu" && state.groupGpu.auto) state.groupGpu.timer = setInterval(() => {
    if (!document.hidden && document.activeElement?.id !== "labSearch" && !document.getElementById("monitorDetail") && !window.daybookUiMenusOpen?.() && !document.getElementById("groupConnectionDialog")) refreshGroupGpuStatus();
  }, 30000);
}
async function ensureGroupGpuView() {
  if ((!state.groupGpu.loadedOnce || Date.now() - (state.groupGpu.updatedAt || 0) > 30000) && !state.groupGpu.loading) await refreshGroupGpuStatus();
  resetGroupGpuTimer();
}
async function refreshGroupGpuStatus(force = false) {
  const group = state.groupGpu;
  if (group.loading || group.switching) return;
  const request = group.request = new AbortController();
  group.loading = true; group.error = "";
  if (state.view === "groupGpu") renderContent();
  try {
    const [config, payload] = await Promise.all([api("/api/group-gpu/config", {signal:request.signal}), api(`/api/group-gpu/status${force ? "?force=1" : ""}`, {signal:request.signal})]);
    if (request.signal.aborted) return;
    if (group.config?.ssh_host !== config.ssh_host || Boolean(group.payload?.capacity?.shared) !== Boolean(payload.capacity?.shared)) group.history = [];
    group.config = config; group.payload = payload; group.updatedAt = Date.now();
    if (group.expandedJobs && payload.jobs?.rows) {
      const active = new Set(payload.jobs.rows.map(row => String(row[0])));
      for (const id of group.expandedJobs) if (!active.has(id)) group.expandedJobs.delete(id);
    }
    const free = payload.capacity?.idle ?? payload.capacity?.free;
    if (payload.ok && !payload.stale && free != null && group.history.at(-1)?.at !== payload.fetched_at) {
      group.history.push({ at: payload.fetched_at, free, available: payload.capacity.can_start });
      group.history = group.history.slice(-60);
    }
  } catch (error) {
    if (request.signal.aborted) return;
    group.error = error.message;
    if (group.payload) group.payload = { ...group.payload, ok: false, stale: true };
  } finally {
    if (group.request !== request) return;
    group.loading = false; group.loadedOnce = true;
    if (state.view === "groupGpu") {
      const field = document.activeElement?.id === "labSearch" ? document.activeElement : null;
      renderNav(); renderContent();
      if (field) {
        const next = document.getElementById("labSearch");
        next?.focus({preventScroll:true});
        next?.setSelectionRange(field.selectionStart,field.selectionEnd);
      }
    }
    resetGroupGpuTimer();
  }
}
function groupText(value) { return value == null || value === "" ? "—" : escapeHtml(value); }
function groupJobTable(payload) {
  const jobs = payload?.jobs || {}, query = payload?.queries?.jobs;
  if (!query?.ok) return '<div class="monitor-empty">尚未取得任务列表</div>';
  if (!jobs.columns?.length) return jobs.count === 0 ? '<div class="monitor-empty">当前没有运行或排队的任务</div>' : `<pre class="obs-raw">${escapeHtml(query.text || "暂无任务输出")}</pre>`;
  if (!jobs.rows?.length) return '<div class="monitor-empty">当前没有运行或排队的任务</div>';
  const headers = {JOBID:"任务 ID", NAME:"任务名称", ST:"状态", STATE:"状态", TIME:"运行时长", PARTITION:"分区", GPUS:payload.capacity?.shared ? "GPU 编号" : "GPU", NODELIST:"节点", "NODELIST(REASON)":"节点 / 原因", USER:"用户"};
  const states = { WAITING:"等待中", R:"运行中", RUNNING:"运行中", PD:"排队中", PENDING:"排队中", CG:"收尾中", COMPLETING:"收尾中" };
  function cell(key, value) {
    if (["JOBID","JOB_ID","ID"].includes(key)) {
      const expanded = state.groupGpu.expandedJobs?.has(String(value)) || false;
      return `<button type="button" class="lab-job-toggle" data-group-job="${escapeAttribute(value)}" aria-expanded="${expanded}">${icon("chevron-down")}${groupText(value)}</button>`;
    }
    if (["ST","STATE"].includes(key) && Object.hasOwn(states,value)) return `<span class="job-state ${states[value] === "运行中" ? "running" : "pending"}">${states[value]}</span>`;
    return groupText(value);
  }
  function jobRow(row) {
    const task = `<tr>${jobs.columns.map((key, i) => `<td>${cell(key, row[i])}</td>`).join("")}</tr>`;
    const id = String(row[0]);
    if (!state.groupGpu.expandedJobs?.has(id)) return task;
    const spec = row[jobs.columns.indexOf("GPUS")] || "";
    const shell = spec.includes("(shell)");
    const sample = payload.samples?.servers?.find(s => s.job === id);
    const log = !shell && /^p\d+$/i.test(id) ? `~/lab-${id}.out` : !shell && /^\d+$/.test(id) ? `~/slurm-${id}.out` : null;
    const facts = [["任务名称", row[jobs.columns.indexOf("NAME")]], ["类型", shell ? "交互终端" : "调度任务"],
      ["GPU", spec || "未返回"], ["任务内采样", sample && !payload.stale ? gpuFormatTime(sample.queried_at) : "无有效采样"]];
    if (log) facts.push(["默认日志位置",log]);
    return task + `<tr class="lab-job-detail"><td colspan="${jobs.columns.length}">${gpuFacts(facts)}</td></tr>`;
  }
  return `<div class="process-scroll" data-ui-scroll="group-jobs" tabindex="0" role="region" aria-label="调度任务表"><table class="group-jobs"><thead><tr>${jobs.columns.map(key => `<th scope="col">${escapeHtml(Object.hasOwn(headers,key) ? headers[key] : key)}</th>`).join("")}</tr></thead><tbody>${jobs.rows.map(jobRow).join("")}</tbody></table></div>`;
}
function groupEntrySelect(config, active) {
  const aliases = config?.aliases || [];
  const names = {gpu: "校内直连", "gpu-vpn": "校外 VPN"};
  if (aliases.length < 2) return `<code>${escapeHtml(active || "SSH")}</code>`;
  return `<label class="lab-entry"><span>SSH 入口</span><select data-lab-entry aria-label="Group GPU 连接入口" ${state.groupGpu.switching ? "disabled" : ""}>
    ${aliases.map(name => `<option value="${escapeAttribute(name)}" ${active === name ? "selected" : ""}>${escapeHtml(Object.hasOwn(names,name) ? names[name] + " · " + name : name)}</option>`).join("")}
  </select></label>`;
}

async function switchGroupEntry(alias) {
  const group = state.groupGpu;
  if (group.switching) return;
  group.switching = true;
  group.request?.abort(); group.loading = false; group.request = null;
  if (state.view === "groupGpu") renderContent();
  try {
    group.config = await api("/api/group-gpu/entry", {method:"POST", body: JSON.stringify({alias})});
    group.payload = null; group.error = ""; group.history = []; group.loadedOnce = false;
    group.expandedJobs?.clear();
    await window.ieFileWorkspace?.groupEntryChanged();
  } catch (error) {
    toast(error.message);
  } finally {
    group.switching = false;
    window.ieFileWorkspace?.entryReady();
    if (state.view === "groupGpu") await refreshGroupGpuStatus(true);
  }
}

function groupDeviceServers() {
  const p = state.groupGpu.payload;
  if (!p) return [];
  const hw = p.hardware || {}, c = p.capacity || {};
  const servers = [{group:true, port:"lab", ok:p.ok, stale:p.stale, host:c.node || hw.node || "计算节点", queried_at:p.fetched_at,
    gpus:(c.cards || []).map(gpu => ({...gpu, lab:true, name:hw.model}))}];
  if (p.ok && !p.stale) {
    for (const sample of p.samples?.servers || []) {
      servers.push({...sample, group:true, ok:true, port:`job-${sample.job}`});
    }
  }
  return servers;
}

function groupHostDetail(server) {
  const p = state.groupGpu.payload, c = p.capacity || {}, h = p.hardware || {};
  return gpuFacts([["计算节点", server.host], ["SSH 入口", p.ssh_host], ["个人账号", state.groupGpu.config?.username],
    ["队列", h.partition], ["GPU 型号", h.model], ["GPU 数量", c.total ?? h.gpu_count],
    ["每卡显存", obsNumber(h.memory_per_gpu_gb,1," GB")], ["调度方式", c.shared ? "多任务共享显存" : "按卡分配"],
    ["个人上限", c.cap], ["个人目录", p.metadata?.home], ["查询耗时", obsNumber(p.elapsed_ms,0," ms")]]);
}

function groupCardBody(server, gpu) {
  const p = state.groupGpu.payload, jobs = p.jobs || {}, column = jobs.columns?.indexOf("GPUS") ?? -1;
  const matches = column < 0 || !p.capacity?.shared ? [] : (jobs.rows || []).filter(row =>
    (String(row[column] || "").split("(")[0].match(/\d+/g) || []).some(id => Number(id) === gpu.index));
  const extra = groupDeviceServers().slice(1).filter(s => s.host?.split(".")[0] === server.host)
    .flatMap(s => s.gpus.filter(g => g.index === gpu.index).map(g => ({s,g})));
  return `<div class="unit-detail-head"><h4>GPU ${escapeHtml(gpu.index)} · ${escapeHtml(gpu.name || "设备信息")}</h4>
    <span class="monitor-meta">${server.stale ? "历史记录" : "调度采样"} · ${escapeHtml(gpuFormatTime(server.queried_at))}</span></div>
    <div class="lab-card-detail">${gpuFacts([["显存占用", obsNumber(100 * gpu.used_gb/gpu.total_gb,1,"%")],
      ["可用显存（估算）", obsNumber(gpu.free_gb,1," GB")], ["使用者", gpu.owners || "无人使用"],
      ["我的任务", matches.map(row => row[0] + " · " + row[1]).join("、") || (p.queries?.jobs?.ok && column >= 0 ? "无匹配任务" : "未取得")]])}
      ${extra.length ? extra.map(({s,g}) => `<button type="button" class="unit-spec" ${deviceAttributes(s,g)}>${icon("settings")}任务 ${escapeHtml(s.job)} 的设备参数</button>`).join("") :
        '<p>共享任务可能同时使用这张卡。温度、功耗和进程可通过下方的任务内采样查看。</p>'}</div>`;
}

function groupBoard(server, c, hw, stale) {
  const group = state.groupGpu, cards = server?.gpus || [];
  const idle = cards.filter(g => !g.occupied).length;
  const counts = [["all","全部",cards.length],["idle","空闲",idle],["busy","使用中",cards.length-idle]];
  const term = group.search.trim().toLowerCase();
  const field = {free:"free_gb", memory:"used_gb", utilization:"utilization_gpu_pct"}[group.sort];
  const visible = cards.filter(g => (group.filter === "all" || (group.filter === "busy") === g.occupied)
      && `${server.host} ${g.name || ""} GPU ${g.index} ${g.owners}`.toLowerCase().includes(term))
    .sort((a,b) => (field ? b[field] - a[field] : 0) || a.index - b.index);
  const model = [hw.model, hw.memory_per_gpu_gb ? `${hw.memory_per_gpu_gb} GB` : ""].filter(Boolean).join(" ");
  const host = server?.host || hw.node || "计算节点";
  const total = c.total ?? hw.gpu_count;
  const filtered = group.search || group.filter !== "all";
  return `<section class="ie-board lab-board${group.dense ? " is-dense" : ""}" aria-label="组内 GPU 状态">
    ${cards.length ? `<div class="ie-board-tools"><div class="ie-status-tabs" role="group" aria-label="筛选组内 GPU">
      ${counts.map(([value,name,count]) => `<button data-group-filter="${value}" aria-pressed="${group.filter === value}">${name}<span>${count}</span></button>`).join("")}</div>
      <div class="ie-board-actions"><label class="ie-search">${icon("search")}<input id="labSearch" type="search" placeholder="GPU 编号、型号或用户" value="${escapeAttribute(group.search)}" aria-label="搜索组内 GPU"></label>
      <select id="labSort" aria-label="组内显卡排序">${[["index","GPU 编号"],["free","可用显存最多"],["memory","显存占用最多"],["utilization","计算负载最高"]].map(([key,name])=>`<option value="${key}" ${group.sort === key ? "selected" : ""}>${name}</option>`).join("")}</select>
      <button class="ie-density" data-group-action="density" aria-pressed="${group.dense}">${icon("list")}紧凑</button></div></div>` : ""}
    <section class="ie-node" aria-label="${escapeAttribute(host)}">
      <details class="ie-node-fold" data-node-key="group-lab" data-ui-key="group-lab" ${closedNodes.has("group-lab") ? "" : "open"}>
        <summary class="node-heading"><span class="node-mark">${icon("server")}</span>
          <span class="node-name"><strong>${escapeHtml(host)}</strong><span>${hw.partition ? `<code>${escapeHtml(hw.partition)}</code><i></i>` : ""}${escapeHtml(model || "组内计算节点")}${c.shared ? "<i></i>共享模式" : ""}</span></span>
          <span class="node-count">${stale ? '<span class="lab-history">历史快照</span>' : c.idle != null ? `<span class="node-idle">空闲 ${obsNumber(c.idle)}</span>` : ""}
            ${filtered && cards.length ? visible.length + " / " : ""}${obsNumber(total)} 张 GPU</span><span class="node-chevron">${icon("chevron-down")}</span></summary>
        ${visible.length ? `<div class="unit-labels" aria-hidden="true"><span>设备</span><span>已用 / 总显存</span><span>GPU 负载</span><span>使用者</span><span></span></div>
          <div class="node-units">${visible.map(g => renderGpuUnit(server,g,false)).join("")}</div>` :
          `<div class="unit-empty">${cards.length ? '没有符合条件的设备。<button class="text-button" data-group-action="reset">清除筛选</button>' :
             group.loading ? "正在读取组内 GPU…" : c.total ? "此次调度响应仅提供整机卡数，未提供逐卡信息。" : "尚未取得设备信息，请检查连接入口。"}</div>`}
      </details>
      ${server ? `<button class="node-info" ${deviceAttributes(server)} aria-label="组内主机详情" title="主机详情">${icon("settings")}</button>` : ""}
    </section></section>`;
}

function groupUsage(p, stale) {
  const c = p?.capacity || {}, disk = p?.disk || {}, diskQuery = p?.queries?.disk;
  function quota(label, used, total, unit) {
    const pct = total > 0 && used != null ? Math.max(0,Math.min(100,used/total*100)) : null;
    return `<div class="lab-metric"><span>${label}</span><strong>${obsNumber(used,2)}<small> / ${obsNumber(total,1)} ${unit}</small></strong>
      <span class="unit-meter${pct == null ? " unavailable" : ""}" aria-hidden="true"><i class="unit-meter-used" style="width:${pct || 0}%"></i><i class="unit-meter-free" style="width:${pct == null ? 0 : 100-pct}%"></i></span></div>`;
  }
  const busy = c.shared ? (c.idle == null ? null : c.total-c.idle) : c.allocated ?? (c.free == null ? null : c.total-c.free);
  return `<section class="lab-usage monitor-card" aria-label="组内概况">
    <div class="lab-metric lab-primary"><span>${stale ? "上次可追加" : "我可追加"}</span><strong>${obsNumber(c.can_start)}<small> 张 GPU</small></strong></div>
    ${quota(c.shared ? "使用中 / 全组" : "已分配 / 全组", busy, c.total, "张")}
    ${quota("已持有 / 个人上限", c.running, c.cap, "张")}
    ${quota(diskQuery?.pending && disk.used_gb == null ? "磁盘统计中…" : "已用 / 磁盘配额",disk.used_gb,disk.cap_gb,"GB")}</section>`;
}

function groupSamples(p, stale) {
  const samples = groupDeviceServers().slice(1);
  const hint = {idle:"当前没有占用 GPU 的个人任务", missing:"尚未收到任务采样", locked:"需要解锁连接", expired:"采样已过期或时间不一致",
    invalid:"采样文件格式无效", unavailable:"暂时无法读取采样文件"}[p?.samples?.state];
  const job = p?.jobs?.rows?.find(row => /^[pP]?\d+(?:_\d+)?$/.test(row[0]) && !row.includes("PD") && !row.includes("PENDING") && !String(row.at(-1)).startsWith("-"))?.[0];
  const cmd = `python3 ~/daybook_gpu_sample.py --job-id ${job || "<任务编号>"}`;
  const guide = `<div class="lab-sample-guide">
    <p>每张卡的显存、负载和使用者由调度器直接提供。想查看任务内可见的进程、温度和功耗时，再开启额外采样。</p>
    <ol><li><a href="/tools/daybook_gpu_sample.py" download="daybook_gpu_sample.py">下载采样脚本</a>，通过 <button class="text-button" data-group-files-from-monitor>远程文件</button> 上传到个人主目录。</li>
    <li>进入已有 GPU 任务，核对下方任务编号后运行命令。登录终端本身没有 GPU。</li></ol>
    <button class="lab-command" data-obs-copy="${escapeAttribute(cmd)}"><code>${escapeHtml(cmd)}</code>${icon("copy")}</button>
    <p>每 15 秒更新一次，按 Ctrl+C 停止。加 <code>--once</code> 可单次采样。超过 75 秒的结果会被忽略。</p></div>`;
  return samples.map(s => `<section class="ie-board"><div class="ie-node">
    <details class="ie-node-fold" data-node-key="${escapeAttribute(s.port)}" data-ui-key="${escapeAttribute(s.port)}" open>
      <summary class="node-heading"><span class="node-mark">${icon("columns")}</span>
      <span class="node-name"><strong>任务 ${groupText(s.job)}</strong><span>${groupText(s.host)} · ${escapeHtml(gpuFormatTime(s.queried_at))} · 任务内可见</span></span>
      <span class="node-count">${s.gpus.length} 张 GPU</span><span class="node-chevron">${icon("chevron-down")}</span></summary>
      <div class="unit-labels" aria-hidden="true"><span>设备</span><span>已用 / 总显存</span><span>GPU 负载</span><span>程序 / 用户</span><span></span></div>
      ${s.gpus.map(gpu => renderGpuUnit(s,gpu,false)).join("")}</details></div></section>`).join("") +
      `<div class="monitor-extras">${monitorDisclosure("lab-samples","任务内采样",guide,stale ? "连接中断" : samples.length ? "已接收 " + samples.length + " 份" : hint || "可选")}</div>`;
}

function groupEnvironment(payload) {
  const disk = payload?.disk || {}, meta = payload?.metadata || {}, env = meta.environment || {}, check = meta.verification;
  const folders = disk.folders || [], maxSize = Math.max(1, ...folders.map(f => f.size_gb || 0));
  return `<div class="group-environment"><section><h3>运行环境</h3>${gpuFacts([["Python", env.python], ["PyTorch", env.torch], ["CUDA", env.cuda], ["环境", (meta.environments || []).join(" · ")]])}
    ${env.path ? `<code>${escapeHtml(env.path)}</code>` : ""}</section><section><h3>主要目录</h3>${folders.length ? folders.map(f =>
      `<div class="quota-measure"><code>${escapeHtml(f.name)}</code><strong>${obsNumber(f.size_gb, 2)} GB</strong>${obsPercent(f.size_gb / maxSize * 100)}</div>`).join("") : '<p class="monitor-empty">尚未返回目录用量</p>'}</section>
    ${check ? `<section><h3>最近一次 GPU 验证</h3>${gpuFacts([["结果", check.ok ? "通过" : "未通过"], ["设备", check.gpu], ["节点", check.host], ["训练损失", `${obsNumber(check.initial_loss, 6)} → ${obsNumber(check.final_loss, 6)}`], ["记录时间", check.recorded_at ? formatDateTime(new Date(check.recorded_at * 1000).toISOString()) : null]])}</section>` : ""}</div>`;
}
function renderGroupGpu() {
  const group = state.groupGpu;
  if (!group.loadedOnce && !group.loading && !group.switching) queueMicrotask(ensureGroupGpuView);
  if (group.config?.configured === false) {
    return '<section class="panel span-2 monitor-unconfigured"><h2>连接 Group GPU</h2><p>在本机配置 SSH 别名，并将它填入 .env.local 的 GROUP_GPU_SSH_HOST 后重启日程本。</p></section>';
  }
  const p = group.payload, c = p?.capacity || {}, hw = p?.hardware || group.config?.hardware || {};
  const connection = p?.connection || group.config?.connection || {}, stale = Boolean(p?.stale || (p && !p.ok));
  const time = p?.fetched_at && (p.ok || p.stale) ? gpuFormatTime(p.fetched_at) : "";
  const label = group.switching ? "正在切换" : group.loading ? "正在同步" : stale ? (time ? `上次采样 ${formatDateTime(p.fetched_at)}` : "连接异常") : time ? `更新于 ${time}` : "等待连接";
  const messages = [...new Set([group.error, ...(p?.warnings || []), p?.error].filter(Boolean))];
  const alias = p?.ssh_host || group.config?.ssh_host || "gpu";
  const commands = [["进入工作区", `ssh ${alias}`], ["申请 1 张 GPU", `ssh -t ${alias} gpu-shell -g 1 -t 1:00:00`], ["打开 CPU 环境", `ssh -t ${alias} gpu-shell -g 0`], ["激活个人环境", "source ~/gpu-onboarding/activate-env.sh"]];
  const controls = `<div class="monitor-options"><label><input id="groupGpuAuto" type="checkbox" ${group.auto ? "checked" : ""}>自动刷新</label>
    <button class="ghost-button" data-obs-export="group">${icon("download")}导出采样</button></div><div class="obs-command-grid">${commands.map(([name, cmd]) =>
      `<button data-obs-copy="${escapeAttribute(cmd)}"><span><strong>${name}</strong><code>${cmd}</code></span>${icon("copy")}</button>`).join("")}</div>`;
  const sources = ["gpus","jobs","disk","help"].map(key =>
    `<h3>${key}</h3><pre class="obs-raw" data-ui-scroll="source-${key}">${escapeHtml(p?.queries?.[key]?.text || p?.queries?.[key]?.error || (p?.queries?.[key]?.pending ? "正在统计…" : "未取得响应"))}</pre>`).join("");
  const account = group.config?.username;
  const server = groupDeviceServers()[0];
  return `<div class="monitor-page ie-workbench lab-page span-2"><div class="monitor-bar">
    <div class="monitor-context">${groupEntrySelect(group.config, alias)}${account ? `<span class="lab-account">${icon("user")}${escapeHtml(account)}</span>` : ""}</div>
    <div class="monitor-actions">${monitorSample(label, stale || group.error ? "warning" : time ? "ready" : "")}
      <button class="ghost-button" data-group-files-from-monitor>${icon("folder")}远程文件</button>
      <button class="ghost-button" data-group-action="connection">${icon("settings")}连接设置</button>
      <button class="primary-button" data-group-action="refresh" ${group.loading || group.switching ? "disabled" : ""}>${icon("refresh")}刷新</button></div></div>
    ${p?.validation_fixture || group.config?.validation_fixture ? '<p class="monitor-preview">示例数据</p>' : ""}
    ${messages.length ? `<div class="obs-warning" role="status">${messages.map(message => `<p>${escapeHtml(message)}</p>`).join("")}${!connection.unlocked ? '<button class="ghost-button" data-group-action="connection">解锁连接</button>' : ""}</div>` : ""}
    ${groupUsage(p,stale)}
    ${groupBoard(server,c,hw,stale)}
    <section class="monitor-card"><header class="monitor-heading"><div class="monitor-title"><h2>我的任务</h2><span>${p?.queries?.jobs?.ok ? `${obsNumber(p.jobs?.count)} 项` : "—"}</span></div>
      <span class="monitor-meta">${c.shared ? "卡号为物理编号，多人可共享同一张卡" : c.waiting == null ? "" : `个人排队 ${obsNumber(c.waiting)}`}</span></header>${groupJobTable(p)}</section>
    ${groupSamples(p,stale)}
    <div class="monitor-extras">${monitorDisclosure("group-history","组内空闲趋势",gpuTrend(group.history,"free",c.total,c.shared ? "当前无使用记录的 GPU" : "组内未分配 GPU"))}
      ${monitorDisclosure("group-environment","运行环境与磁盘",groupEnvironment(p),p?.queries?.disk?.pending ? "正在统计" : p?.queries?.disk?.fetched_at ? escapeHtml(formatDateTime(p.queries.disk.fetched_at)) : "")}
      ${monitorDisclosure("group-commands","常用命令与刷新设置",controls)}
      ${monitorDisclosure("group-sources","原始调度响应",sources)}</div></div>`;
}
function openGroupConnection(onChange) {
  if (document.getElementById("groupConnectionDialog")) return;
  const dialog = document.createElement("dialog");
  dialog.id = "groupConnectionDialog"; dialog.className = "obs-connection-dialog";
  dialog.innerHTML = `<form id="groupConnectionForm"><header><span class="obs-eyebrow">GROUP GPU CONNECTION</span><button type="button" class="icon-button" data-connection-close aria-label="关闭">${icon("x")}</button></header><h2>自动连接 Group GPU</h2><p>在本机解锁现有 SSH 密钥。保存后，日程本会在启动时自动连接并持续更新状态。</p><label>密钥密码短语<input type="password" name="passphrase" autocomplete="off" required aria-label="SSH 密钥密码短语"/></label><label class="obs-remember"><input type="checkbox" name="remember" checked/>保存到 Windows 凭据管理器</label><p class="obs-connection-error" role="status"></p><footer><button type="button" class="ghost-button" data-connection-forget>移除已保存凭据</button><button type="submit" class="primary-button">连接并自动更新</button></footer></form>`;
  document.body.append(dialog); dialog.showModal(); dialog.querySelector("input[type=password]").focus();
  const close = () => { dialog.querySelector("form").reset(); dialog.close(); dialog.remove(); };
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
  dialog.querySelector("[data-connection-close]").onclick = close;
  dialog.querySelector("[data-connection-forget]").onclick = async () => {
    try { await api("/api/group-gpu/forget", { method: "POST", body: "{}" }); close(); onChange?.(); await refreshGroupGpuStatus(true); }
    catch (error) { dialog.querySelector(".obs-connection-error").textContent = error.message; }
  };
  dialog.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault(); event.stopImmediatePropagation();
    const form = event.target, button = form.querySelector("button[type=submit]");
    const request = { passphrase: form.elements.passphrase.value, remember: form.elements.remember.checked };
    form.elements.passphrase.value = ""; button.disabled = true; button.textContent = "正在连接…";
    try {
      state.groupGpu.payload = await api("/api/group-gpu/connect", { method: "POST", body: JSON.stringify(request) });
      state.groupGpu.error = ""; close(); onChange?.(); renderNav(); renderContent();
    } catch (error) { dialog.querySelector(".obs-connection-error").textContent = error.message; }
    finally { request.passphrase = ""; button.disabled = false; button.textContent = "连接并自动更新"; }
  });
}
document.addEventListener("click", async event => {
  const button = event.target.closest("[data-group-action],[data-group-filter],[data-group-job]");
  if (!button || button.disabled) return;
  event.stopImmediatePropagation();
  const group = state.groupGpu, action = button.dataset.groupAction;
  if (action === "connection") return openGroupConnection();
  if (action === "refresh") return refreshGroupGpuStatus(true);
  if (button.dataset.groupJob) {
    const key = button.dataset.groupJob, expanded = group.expandedJobs ??= new Set();
    if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
  } else if (action === "density") {
    group.dense = !group.dense;
    localStorage.setItem("groupGpuDense", String(group.dense));
  } else if (action === "reset") {
    group.filter = "all"; group.search = "";
  } else if (button.dataset.groupFilter) group.filter = button.dataset.groupFilter;
  renderContent();
});
document.addEventListener("input", event => {
  const input = event.target;
  if (input.id !== "labSearch" || event.isComposing) return;
  state.groupGpu.search = input.value;
  const start = input.selectionStart, end = input.selectionEnd;
  renderContent();
  const field = document.getElementById("labSearch");
  field?.focus({preventScroll:true}); field?.setSelectionRange(start,end);
});
document.addEventListener("change", (event) => {
  if (event.target.matches("[data-lab-entry]")) {
    window.ieFileWorkspace.changeEntry(event.target);
    return;
  }
  if (event.target.id === "labSort") { state.groupGpu.sort = event.target.value; renderContent(); return; }
  if (event.target.id !== "groupGpuAuto") return;
  state.groupGpu.auto = event.target.checked; localStorage.setItem("groupGpuAutoRefresh", String(state.groupGpu.auto)); resetGroupGpuTimer();
});
