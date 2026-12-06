function resetGroupGpuTimer() {
  clearInterval(state.groupGpu.timer); state.groupGpu.timer = null;
  if (state.view === "groupGpu" && state.groupGpu.auto) state.groupGpu.timer = setInterval(() => {
    if (!document.hidden && !window.daybookUiMenusOpen?.() && !document.getElementById("groupConnectionDialog")) refreshGroupGpuStatus();
  }, 30000);
}
async function ensureGroupGpuView() {
  if (!state.groupGpu.loadedOnce && !state.groupGpu.loading) await refreshGroupGpuStatus();
  resetGroupGpuTimer();
}
async function refreshGroupGpuStatus(force = false) {
  const group = state.groupGpu;
  if (group.loading) return;
  group.loading = true; group.error = "";
  if (state.view === "groupGpu") renderContent();
  try {
    const [config, payload] = await Promise.all([group.config || api("/api/group-gpu/config"), api(`/api/group-gpu/status${force ? "?force=1" : ""}`)]);
    group.config = config; group.payload = payload;
    if (payload.ok && !payload.stale && payload.capacity?.free != null && group.history.at(-1)?.at !== payload.fetched_at) {
      group.history.push({ at: payload.fetched_at, free: payload.capacity.free, available: payload.capacity.can_start });
      group.history = group.history.slice(-60);
    }
  } catch (error) {
    group.error = error.message;
    if (group.payload) group.payload = { ...group.payload, ok: false, stale: true };
  } finally {
    group.loading = false; group.loadedOnce = true;
    if (state.view === "groupGpu") { renderNav(); renderContent(); }
    resetGroupGpuTimer();
  }
}
function groupText(value) { return value == null || value === "" ? "—" : escapeHtml(value); }
function groupJobTable(payload) {
  const jobs = payload?.jobs || {}, query = payload?.queries?.jobs;
  if (!query?.ok) return '<div class="monitor-empty">尚未取得任务列表</div>';
  if (!jobs.columns?.length) return jobs.count === 0 ? '<div class="monitor-empty">当前没有运行或排队的任务</div>' : `<pre class="obs-raw">${escapeHtml(query.text || "暂无任务输出")}</pre>`;
  if (!jobs.rows?.length) return '<div class="monitor-empty">当前没有运行或排队的任务</div>';
  const headers = {JOBID:"任务 ID", NAME:"任务名称", ST:"状态", STATE:"状态", TIME:"运行时长", PARTITION:"分区", GPUS:"GPU", NODELIST:"节点", "NODELIST(REASON)":"节点 / 原因", USER:"用户"};
  const states = { R:"运行中", RUNNING:"运行中", PD:"排队中", PENDING:"排队中", CG:"收尾中", COMPLETING:"收尾中" };
  function cell(key, value) {
    if (["ST","STATE"].includes(key) && states[value]) return `<span class="job-state ${states[value] === "运行中" ? "running" : "pending"}">${states[value]}</span>`;
    return groupText(value);
  }
  return `<div class="process-scroll" data-ui-scroll="group-jobs" tabindex="0" role="region" aria-label="调度任务表"><table class="group-jobs"><thead><tr>${jobs.columns.map(key => `<th scope="col">${escapeHtml(headers[key] || key)}</th>`).join("")}</tr></thead><tbody>${jobs.rows.map(row =>
    `<tr>${jobs.columns.map((key, i) => `<td>${cell(key, row[i])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
function groupResources(payload) {
  const c = payload?.capacity || {}, disk = payload?.disk || {};
  return `<section class="monitor-card model-card"><h2>个人用量</h2><div class="quota-measure"><span>GPU 配额</span><strong>${obsNumber(c.running)} / ${obsNumber(c.cap)} 张</strong>
    ${obsPercent(c.cap > 0 && c.running != null ? c.running / c.cap * 100 : null, "memory")}</div>
    <div class="quota-measure"><span>磁盘已用</span><strong>${obsNumber(disk.used_gb, 1)} / ${obsNumber(disk.cap_gb, 1)} GB</strong>
    ${obsPercent(disk.cap_gb > 0 && disk.used_gb != null ? disk.used_gb / disk.cap_gb * 100 : null, "disk")}</div></section>`;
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
  if (!group.loadedOnce && !group.loading) queueMicrotask(ensureGroupGpuView);
  if (group.config && !group.config.configured) {
    return '<section class="panel span-2 monitor-unconfigured"><h2>连接 Group GPU</h2><p>在本机配置 SSH 别名，并将它填入 .env.local 的 GROUP_GPU_SSH_HOST 后重启日程本。</p></section>';
  }
  const p = group.payload, c = p?.capacity || {}, hw = p?.hardware || group.config?.hardware || {};
  const connection = p?.connection || group.config?.connection || {}, stale = Boolean(p?.stale || (p && !p.ok));
  const time = p?.fetched_at ? gpuFormatTime(p.fetched_at) : "";
  const label = group.loading ? "正在同步" : stale ? (time ? `上次采样 ${time}` : "连接异常") : time ? `更新于 ${time}` : "等待连接";
  const messages = [...new Set([group.error, ...(p?.warnings || []), p?.error].filter(Boolean))];
  const hardware = [hw.node, hw.partition, hw.model, hw.memory_per_gpu_gb ? `${hw.memory_per_gpu_gb} GB / 卡` : null].filter(Boolean).join(" · ");
  const commands = [["进入工作区", "ssh gpu"], ["申请 1 张 GPU", "ssh gpu gpu-shell -g 1 -t 1:00:00"], ["打开 CPU 环境", "ssh gpu gpu-shell -g 0 -t 1:00:00"], ["激活个人环境", "source ~/gpu-onboarding/activate-env.sh"]];
  const controls = `<div class="monitor-options"><label><input id="groupGpuAuto" type="checkbox" ${group.auto ? "checked" : ""}>自动刷新</label>
    <button class="ghost-button" data-obs-export="group">${icon("download")}导出采样</button></div><div class="obs-command-grid">${commands.map(([name, cmd]) =>
      `<button data-obs-copy="${escapeAttribute(cmd)}"><span><strong>${name}</strong><code>${cmd}</code></span>${icon("copy")}</button>`).join("")}</div>`;
  const sources = ["gpus","jobs","disk","help"].map(key =>
    `<h3>${key}</h3><pre class="obs-raw" data-ui-scroll="source-${key}">${escapeHtml(p?.queries?.[key]?.text || "未取得响应")}</pre>`).join("");
  return `<div class="monitor-page span-2"><div class="monitor-bar"><div class="monitor-context">${icon("server")}<span>${escapeHtml(hardware || "组内调度")}</span></div>
    <div class="monitor-actions">${monitorSample(label, stale || group.error ? "warning" : time ? "ready" : "")}
      <button class="ghost-button" data-group-action="connection">${icon("settings")}连接设置</button><button class="primary-button" data-group-action="refresh" ${group.loading ? "disabled" : ""}>${icon("refresh")}刷新</button></div></div>
    ${p?.validation_fixture || group.config?.validation_fixture ? '<p class="monitor-preview">示例数据</p>' : ""}
    ${messages.length ? `<div class="obs-warning" role="status">${messages.map(message => `<p>${escapeHtml(message)}</p>`).join("")}${!connection.unlocked ? '<button class="ghost-button" data-group-action="connection">解锁连接</button>' : ""}</div>` : ""}
    <section class="monitor-card"><header class="monitor-heading"><div class="monitor-title"><h2>调度任务</h2><span>${p?.queries?.jobs?.ok ? `${obsNumber(p.jobs?.count)} 项` : "—"}</span></div>${c.waiting == null ? "" : `<span class="monitor-meta">个人排队 ${obsNumber(c.waiting)}</span>`}</header>${groupJobTable(p)}</section>
    <div class="monitor-overview">${capacityHero(stale ? "上次可申请" : "我可申请", c.can_start, "张 GPU", [
      {label:"组内未分配", tone:"idle", count:c.free}, {label:"已分配", tone:"busy", count:c.allocated ?? (c.total != null && c.free != null ? c.total - c.free : null)}])}${groupResources(p)}</div>
    <div class="monitor-extras">${monitorDisclosure("group-history","组内空闲趋势",gpuTrend(group.history,"free",c.total,"组内未分配 GPU"))}
      ${monitorDisclosure("group-environment","运行环境与磁盘",groupEnvironment(p))}${monitorDisclosure("group-commands","常用命令与刷新设置",controls)}
      ${monitorDisclosure("group-sources","原始调度响应",sources)}</div></div>`;
}
function openGroupConnection() {
  if (document.getElementById("groupConnectionDialog")) return;
  const dialog = document.createElement("dialog");
  dialog.id = "groupConnectionDialog"; dialog.className = "obs-connection-dialog";
  dialog.innerHTML = `<form id="groupConnectionForm"><header><span class="obs-eyebrow">GROUP GPU CONNECTION</span><button type="button" class="icon-button" data-connection-close aria-label="关闭">${icon("x")}</button></header><h2>自动连接 Group GPU</h2><p>在本机解锁现有 SSH 密钥。保存后，日程本会在启动时自动连接并持续更新状态。</p><label>密钥密码短语<input type="password" name="passphrase" autocomplete="off" required aria-label="SSH 密钥密码短语"/></label><label class="obs-remember"><input type="checkbox" name="remember" checked/>保存到 Windows 凭据管理器</label><p class="obs-connection-error" role="status"></p><footer><button type="button" class="ghost-button" data-connection-forget>移除已保存凭据</button><button type="submit" class="primary-button">连接并自动更新</button></footer></form>`;
  document.body.append(dialog); dialog.showModal(); dialog.querySelector("input[type=password]").focus();
  const close = () => { dialog.querySelector("form").reset(); dialog.close(); dialog.remove(); };
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
  dialog.querySelector("[data-connection-close]").onclick = close;
  dialog.querySelector("[data-connection-forget]").onclick = async () => {
    try { await api("/api/group-gpu/forget", { method: "POST", body: "{}" }); close(); await refreshGroupGpuStatus(true); }
    catch (error) { dialog.querySelector(".obs-connection-error").textContent = error.message; }
  };
  dialog.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault(); event.stopImmediatePropagation();
    const form = event.target, button = form.querySelector("button[type=submit]");
    const request = { passphrase: form.elements.passphrase.value, remember: form.elements.remember.checked };
    form.elements.passphrase.value = ""; button.disabled = true; button.textContent = "正在连接…";
    try {
      state.groupGpu.payload = await api("/api/group-gpu/connect", { method: "POST", body: JSON.stringify(request) });
      state.groupGpu.error = ""; close(); renderNav(); renderContent();
    } catch (error) { dialog.querySelector(".obs-connection-error").textContent = error.message; }
    finally { request.passphrase = ""; button.disabled = false; button.textContent = "连接并自动更新"; }
  });
}
document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-group-action]");
  if (!button || button.disabled) return;
  event.stopImmediatePropagation();
  if (button.dataset.groupAction === "connection") openGroupConnection();
  else if (button.dataset.groupAction === "refresh") await refreshGroupGpuStatus(true);
});
document.addEventListener("change", (event) => {
  if (event.target.id !== "groupGpuAuto") return;
  state.groupGpu.auto = event.target.checked; localStorage.setItem("groupGpuAutoRefresh", String(state.groupGpu.auto)); resetGroupGpuTimer();
});
