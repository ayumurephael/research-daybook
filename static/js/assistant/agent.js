const agentToolLabels = {
  list_entries: "检索记录",
  get_entry:"读取正文",search_records:"检索正文",search_history:"检索会话",read_attachment:"分析附件",web_search:"联网搜索",batch_update_entries:"批量修改",
  create_entry: "创建记录",
  update_entry: "更新记录",
  archive_entry: "归档记录",
  restore_entry: "恢复记录",
  batch_archive_entries: "批量归档",
  delete_entry_permanently: "永久删除",
  empty_trash: "清空回收站",
  update_preferences: "更新偏好",
  get_daybook_summary: "读取摘要",
  generate_daily_review: "生成复盘",
  navigate_view: "切换页面",
  export_daybook: "导出日程本",
  export_calendar: "导出日历",
  request_notification_permission: "通知授权",
  get_gpu_status: "查询系内 GPU",
  create_gpu_watch: "监控系内 GPU",
  get_group_gpu_status: "查询 Group GPU",
  list_agent_tasks: "读取任务",
  set_agent_task_status: "更新任务",
};

const agentStatusLabels = {
  active: "运行中",
  paused: "已暂停",
  completed: "已完成",
  cancelled: "已取消",
  complete: "已执行",
  failed: "失败",
  rejected: "已拒绝",
  pending_confirmation: "等待确认",
  executing:"执行中",interrupted:"已停止",running:"生成中",
};

function agentDraftStorageKey(conversationId = state.agent.conversationId) {
  return `researchAgentDraft:${conversationId || "new"}`;
}

function loadAgentDraft(conversationId = state.agent.conversationId) {
  return localStorage.getItem(agentDraftStorageKey(conversationId)) || "";
}

function saveAgentDraft(value, conversationId = state.agent.conversationId) {
  state.agent.draft = value;
  const key = agentDraftStorageKey(conversationId);
  if (value) localStorage.setItem(key, value);
  else localStorage.removeItem(key);
}

async function loadAgentConversation(conversationId = state.agent.conversationId) {
  if (!conversationId) {
    state.agent.messages = [];
    return;
  }
  try {
    const payload = await api(`/api/agent/conversations/${encodeURIComponent(conversationId)}`);
    state.agent.conversationId = conversationId;
    state.agent.messages = payload.messages || [];
    state.agent.currentConversation=payload.conversation;
    state.agent.hasMore=payload.hasMore;
    state.agent.attachmentCatalog=payload.uploads || [];
    if (!state.agent.conversations.some(c=>c.id===conversationId)) state.agent.conversations.unshift(payload.conversation);
    state.agent.draft = loadAgentDraft(conversationId);
    state.agent.renaming = false;
    localStorage.setItem("researchAgentConversationId", conversationId);
  } catch (error) {
    state.agent.conversationId = "";
    state.agent.messages = [];
    state.agent.draft = loadAgentDraft("");
    localStorage.removeItem("researchAgentConversationId");
    throw error;
  }
}

async function loadAgentWorkspace({ renderNow = true } = {}) {
  if (state.agent.loading) return;
  state.agent.loading = true;
  state.agent.error = "";
  try {
    const [status, conversations, tasks, events] = await Promise.all([
      api("/api/agent/status"),
      api("/api/agent/conversations"),
      api("/api/agent/tasks"),
      api("/api/agent/events?after=0"),
    ]);
    state.agent.status = status;
    state.agent.conversations = conversations.conversations || [];
    state.agent.tasks = tasks.tasks || [];
    state.agent.events = events.events || [];
    await recoverAgentRequest();
    if (state.agent.conversationId) await loadAgentConversation();
    else state.agent.draft = loadAgentDraft("");
    state.agent.workspaceLoaded = true;
  } catch (error) {
    state.agent.error = error.message;
  } finally {
    state.agent.loading = false;
    if (renderNow) {
      renderNav();
      if (state.view === "agent") renderContent();
    }
  }
}

async function ensureAgentView() {
  if ((!state.agent.status || !state.agent.workspaceLoaded) && !state.agent.loading) await loadAgentWorkspace();
}

async function refreshDaybookAfterAgentAction() {
  const [entries, statsPayload, settings] = await Promise.all([
    allEntryPages(),
    api("/api/stats?days=30"),
    api("/api/settings"),
  ]);
  state.entries = entries.entries || [];
  state.stats = statsPayload;
  state.settings = settings;
  renderNav();
  renderRail();
}

async function applyAgentClientActions(actions = []) {
  let navigateTo = "";
  for (const action of actions) {
    if (action.status !== "complete") continue;
    const result = action.result || {};
    if (["create_gpu_watch"].includes(action.tool)) await requestNotificationPermission();
    if (result.client_action === "request_notification_permission") await requestNotificationPermission();
    if (result.client_action === "download" && result.url) {
      const anchor = document.createElement("a");
      anchor.href = result.url;
      anchor.download = result.filename || "";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
    }
    if (result.client_action === "navigate_view" && result.view) navigateTo = result.view;
  }
  if (navigateTo) {
    toast(`Agent 已切换到“${navItems.find(([view]) => view === navigateTo)?.[2] || navigateTo}”。`);
    await activateView(navigateTo);
  }
}

function beginAgentConversationRename() {
  const conversation = state.agent.conversations.find((item) => item.id === state.agent.conversationId);
  if (!conversation) return;
  state.agent.renaming = true;
  state.agent.renameValue = conversation.title || "";
  renderContent();
  queueMicrotask(() => {
    const field = $("#agentConversationTitleInput");
    field?.focus();
    field?.select();
  });
}

function cancelAgentConversationRename() {
  state.agent.renaming = false;
  state.agent.renameValue = "";
  renderContent();
}

async function saveAgentConversationRename() {
  const title = state.agent.renameValue.trim();
  if (!state.agent.conversationId || !title) {
    toast("会话名称不能为空。");
    return;
  }
  const updated = await api(`/api/agent/conversations/${encodeURIComponent(state.agent.conversationId)}`, {
    method: "PATCH",
    body: JSON.stringify({ title }),
  });
  const conversation = state.agent.conversations.find((item) => item.id === updated.id);
  if (conversation) Object.assign(conversation, updated);
  state.agent.renaming = false;
  state.agent.renameValue = "";
  toast("会话名称已更新。");
  renderContent();
}

async function confirmAgentAction(actionId) {
  const result = await api(`/api/agent/actions/${encodeURIComponent(actionId)}/confirm`, { method: "POST", body: "{}" });
  toast(result.status === "complete" ? "已确认并执行。" : `执行失败：${result.result?.error || "未知错误"}`);
  await Promise.all([loadAgentConversation(), loadAgentWorkspace({ renderNow: false }), refreshDaybookAfterAgentAction()]);
  renderContent();
}

async function changeAgentTask(taskId, operation) {
  await api(`/api/agent/tasks/${encodeURIComponent(taskId)}/${operation}`, { method: "POST", body: "{}" });
  await loadAgentWorkspace({ renderNow: false });
  renderNav();
  renderContent();
}

async function pollAgentEvents() {
  try {
    const payload = await api(`/api/agent/events?after=${state.agent.lastEventId}`);
    const events = payload.events || [];
    if (!events.length) return;
    for (const event of events) {
      state.agent.lastEventId = Math.max(state.agent.lastEventId, Number(event.id || 0));
      if (!state.agent.events.some((item) => item.id === event.id)) state.agent.events.push(event);
      if (!event.payload?.native_notified) notifyIfAllowed(event.title, event.body);
      toast(`${event.title}：${event.body}`, { id: "open-agent", label: "查看", run: () => activateView("agent") });

    }
    localStorage.setItem("researchAgentLastEventId", String(state.agent.lastEventId));
    state.agent.status=await api("/api/agent/status");
    renderNav();
    const panel = $("#agentOperationDetails");
    if (panel) panel.outerHTML = renderAgentOperations();
  } catch {
    // A transient local-server failure must not create a notification loop.
  }
}

function startAgentPolling() {
  if (state.agent.poller) return;
  state.agent.poller = setInterval(pollAgentEvents, 5000);
  pollAgentEvents();
}

function renderAgentAction(action) {
  const status = action.status || "complete";
  const summary = action.summary || action.result?.error || "";
  const download = action.result?.client_action === "download" && action.result?.url
    ? `<a class="ghost-button agent-action-link" href="${escapeAttribute(action.result.url)}" download="${escapeAttribute(action.result.filename || "")}">${icon("download")}下载</a>`
    : "";
  return `
    <article class="agent-action ${escapeAttribute(status)}">
      <span class="agent-action-icon">${icon(status === "failed" || status === "rejected" ? "triangle-alert" : status === "pending_confirmation" ? "shield" : "check")}</span>
      <div><strong>${escapeHtml(agentToolLabels[action.tool] || action.tool)}</strong><p>${escapeHtml(summary || agentStatusLabels[status] || status)}</p>${renderActionPreview(action.result?.preview)}</div>
      <span class="agent-action-status">${escapeHtml(agentStatusLabels[status] || status)}</span>
      ${status === "pending_confirmation" ? `<button type="button" class="danger-button" data-agent-confirm="${action.id}">确认执行</button><button type="button" class="ghost-button" data-agent-cancel="${action.id}">取消</button>` : download}
    </article>`;
}

function renderAgentMessage(message) {
  const assistant = message.role === "assistant";
  return `
    <article data-message-id="${escapeAttribute(message.id)}" data-stream-message="${message===state.agent.streamed}" class="agent-message ${assistant ? "assistant" : "user"}">
      <div class="agent-message-meta"><span>${assistant ? "助手" : "我"}</span><time>${gpuFormatTime(message.created_at)}</time>${assistant && message.content ? `<button type="button" class="ghost-button agent-copy" data-agent-copy="${escapeAttribute(message.id)}">复制</button>` : ""}${assistant && ["failed","interrupted"].includes(message.status) ? `<button class="ghost-button" data-agent-retry="${message.id}">继续完成</button>` : ""}</div>
      <div class="agent-message-content markdown-body">${renderMarkdown(message.content || "")}</div>
      <div class="agent-message-files">${(message.attachments || []).map(f=>typeof f==="object" ? (f.url ? `<a href="${escapeAttribute(f.url)}" target="_blank" rel="noopener">${escapeHtml(f.name)}</a>` : escapeHtml(f.name)) : "").join(" · ")}</div>
      <div class="agent-action-list">${(message.actions || []).map(renderAgentAction).join("")}</div>
    </article>`;
}

function agentTaskDescription(task) {
  const config = task.config || {};
  if (task.kind === "gpu_idle") {
    return `端口 ${(config.ports || []).join(", ")} · 显存 ≤ ${config.max_memory_used_gib ?? 2} GiB · 利用率 ≤ ${config.max_utilization_pct ?? 5}% · 每 ${config.interval_seconds || 20}s`;
  }
  return "该类型监控已停用";
}

function renderAgentTask(task) {
  const matches = task.state?.matches || [];
  return `
    <article class="agent-task ${escapeAttribute(task.status)}">
      <div class="agent-task-head"><span class="agent-task-pulse"></span><div><strong>${escapeHtml(task.title)}</strong><p>${escapeHtml(agentTaskDescription(task))}</p></div><span class="agent-task-status">${escapeHtml(agentStatusLabels[task.status] || task.status)}</span></div>
      <div class="agent-task-meta"><span>上次检查 ${task.last_checked_at ? gpuFormatTime(task.last_checked_at) : "等待首次执行"}</span><span>${matches.length ? `命中 ${matches.length} 项` : "尚未命中"}</span></div>
      ${task.last_error ? `<div class="agent-task-error">${escapeHtml(task.last_error)}</div>` : ""}
      ${["active", "paused"].includes(task.status) ? `<div class="agent-task-actions">
        <button class="ghost-button" type="button" data-agent-task="${escapeAttribute(task.id)}" data-agent-task-action="${task.status === "active" ? "pause" : "resume"}">${task.status === "active" ? "暂停" : "恢复"}</button>
        <button class="ghost-button" type="button" data-agent-task="${escapeAttribute(task.id)}" data-agent-task-action="cancel">取消</button>
      </div>` : ""}
    </article>`;
}

// Loading a conversation can finish mid-composition. Leave the live editor
// attached when updating the same draft, preserving IME, selection and undo.
function renderAgentPage(content) {
  const editor = $("#agentComposer", content);
  const sameDraft = editor && state.agent.renderedConversation === state.agent.conversationId
    && !editor.disabled && !state.agent.sending && editor.value === state.agent.draft;
  if (!sameDraft) {
    content.innerHTML = renderAgent();
    return;
  }

  const draft = document.createElement("template");
  draft.innerHTML = renderAgent();
  const page = $(".agent-page", content);
  const chat = $(".agent-chat", page);
  const next = $(".agent-chat", draft.content);
  chat.className = next.className;
  $(".agent-error", page)?.remove();
  const error = $(".agent-error", draft.content);
  if (error) chat.before(error);
  $("#agentOperationDetails", page).replaceWith($("#agentOperationDetails", draft.content));

  // Keep the open history filter as well, including any in-flight results.
  const header = $(".agent-chat-head", chat);
  const toolbar = $(".agent-chat-head", next);
  if (header.querySelector(".agent-conversation-tools[open]") && !toolbar.classList.contains("renaming")) {
    header.firstElementChild.replaceWith(toolbar.firstElementChild);
    $(".agent-engine-label", header).replaceWith($(".agent-engine-label", toolbar));
    if (!$("#agentConversationSearch", header).value && !$(".agent-history-results", header).dataset.request) {
      $(".agent-history-results", header).replaceWith($(".agent-history-results", toolbar));
      $("#agentHistoryCount", header).replaceWith($("#agentHistoryCount", toolbar));
      $("#agentMoreConversations", header).hidden = $("#agentMoreConversations", toolbar).hidden;
    }
  } else {
    header.replaceWith(toolbar);
  }
  $(".agent-welcome", chat)?.remove();
  $(".agent-starters", chat)?.remove();
  $("#agentTranscript", chat).replaceWith($("#agentTranscript", next));
  $(".agent-jump", chat).replaceWith($(".agent-jump", next));
  const welcome = $(".agent-welcome", next);
  if (welcome) $("#agentTranscript", chat).before(welcome);
  const starters = $(".agent-starters", next);
  if (starters) $(".agent-composer-wrap", chat).after(starters);
  refreshAgentFiles();
}

function renderAgent() {
  const status = state.agent.status || {};
  const hasChat = Boolean(state.agent.messages.length || state.agent.sending || state.agent.hasMore);
  const suggestions = [
    ["notebook", "回顾研究进展", "总结最近 7 天的研究进展和未解决问题"],
    ["target", "安排今日待办", "把今天所有未完成的 P1 待办列出来"],
    ["lightbulb", "梳理未解问题", "按项目梳理尚未解决的问题，并列出可以着手的下一步"],
  ];
  return `<div class="agent-page span-2">
    ${state.agent.error ? `<div class="agent-error">${escapeHtml(state.agent.error)}</div>` : ""}
    <section class="agent-chat panel ${hasChat ? "has-chat" : "is-start"}">
      <header class="agent-chat-head ${state.agent.renaming ? "renaming" : ""}">
        ${state.agent.renaming ? `<label class="agent-title-editor"><span>会话名称</span><input id="agentConversationTitleInput" maxlength="80" value="${escapeAttribute(state.agent.renameValue)}" /></label><div><button type="button" class="primary-button" id="agentSaveConversationTitle">保存</button><button type="button" class="ghost-button" id="agentCancelConversationTitle">取消</button></div>` : `<div class="agent-conversation-picker"><select id="agentConversationSelect" aria-label="切换会话" ${state.agent.sending ? "disabled" : ""}><option value="">选择会话</option>${state.agent.conversations.map(item => `<option value="${escapeAttribute(item.id)}" ${item.id === state.agent.conversationId ? "selected" : ""}>${escapeHtml(item.title)}</option>`).join("")}</select><button type="button" class="icon-button" id="agentRenameConversation" title="重命名会话" aria-label="重命名会话" ${state.agent.conversationId ? "" : "disabled"}>${icon("edit")}</button></div>
        <div class="agent-controls"><span class="agent-engine-label"><i></i>${status.configured ? "DeepSeek" : "本地模式"}</span>
        <details class="agent-conversation-tools" data-ui-key="agent-search">
          <summary aria-label="查找历史会话" title="查找历史会话">${icon("search")}<span>历史会话</span></summary>
          <div>
            <div class="history-field" data-search-field>${icon("search")}
              <input type="search" id="agentConversationSearch" aria-label="会话标题关键词" aria-keyshortcuts="Control+K Meta+K" placeholder="搜索会话标题" autocomplete="off" spellcheck="false" />
              ${searchClearButton()}
            </div>
            <button class="ghost-button" id="agentSearchConversations">搜索</button>
            <div id="agentHistoryCount" class="search-feedback" role="status">最近会话 · ${state.agent.conversations.length} 条</div>
            <div class="agent-history-results">${agentHistoryRows(state.agent.conversations)}</div>
            <button class="text-button" id="agentMoreConversations" ${state.agent.conversations.length < 30 ? "hidden" : ""}>加载更多</button>
          </div>
        </details>
        <button type="button" class="ghost-button" id="agentNewConversation" ${state.agent.sending ? "disabled" : ""}>${icon("plus")}新会话</button></div>`}
      </header>
      ${!hasChat ? `<div class="agent-welcome">
        <img src="/images/observatory.svg" alt="" width="240" height="126" />
        <h3>今天想探讨什么？</h3>
      </div>` : ""}
      <div class="agent-transcript" id="agentTranscript" ${hasChat ? "" : "hidden"}>
        ${state.agent.hasMore ? '<button class="text-button" id="agentOlderMessages">加载更早消息</button>' : ""}
        ${state.agent.messages.map(renderAgentMessage).join("")}
        ${state.agent.sending ? `<article class="agent-message assistant thinking"><div class="agent-message-meta"><span>助手</span></div><div class="agent-thinking"><i></i><i></i><i></i><span>正在生成回答</span></div></article>` : ""}
      </div>
      <div class="agent-jump"><button type="button" id="agentJump" hidden>${icon("arrow-up")}回到最新</button></div>
      <footer class="agent-composer-wrap">${renderAgentFileTray()}<textarea id="agentComposer" aria-label="发送给智能助手的消息" rows="2" maxlength="50000" placeholder="提个问题，或拖入论文、数据和图片…" ${state.agent.sending ? "disabled" : ""}>${escapeHtml(state.agent.draft)}</textarea><div class="agent-composer-toolbar">${renderAgentUploadControls()}<button type="button" class="primary-button" id="agentSendButton" title="发送 (Enter)" ${state.agent.sending || state.agent.uploading ? "disabled" : ""}>${icon("arrow-up")}<span class="sr-only">发送</span></button></div></footer>
      ${!hasChat ? `<div class="agent-starters">${suggestions.map(([glyph,title,prompt]) => `<button type="button" data-agent-prompt="${escapeAttribute(prompt)}" title="${escapeAttribute(prompt)}">${icon(glyph)}${title}</button>`).join("")}</div>` : ""}
      <p class="agent-composer-hint">Enter 发送 · Shift + Enter 换行<span> · 批量修改、归档和删除前会确认</span></p>
    </section>
    ${renderAgentOperations()}
  </div>`;
}

function renderAgentOperations() {
  const status = state.agent.status || {};
  const activeTasks = state.agent.tasks.filter(task => task.status === "active").length;
  const recentEvents = [...state.agent.events].reverse().slice(0, 8);
  return `
    <details class="agent-operation-details" id="agentOperationDetails" data-ui-key="agent-operations" ${state.agent.operationsOpen ? "open" : ""}><summary><span>后台任务与通知</span><span>${activeTasks} 个活动任务${status.unreadEvents ? ` · ${status.unreadEvents} 条未读` : ""}</span></summary><aside class="agent-operations">
      <section class="panel agent-task-panel"><div class="section-title"><h2>后台任务</h2><span>${status.runner ? "执行器运行中" : "执行器未启动"}</span></div><div class="agent-task-list">${state.agent.tasks.length ? state.agent.tasks.map(renderAgentTask).join("") : empty("尚未创建后台任务")}</div></section>
      <section class="panel agent-event-panel"><div class="section-title"><h2>通知与事件</h2></div><div class="agent-event-list">${recentEvents.length ? recentEvents.map(event => `<article><span>${icon(event.kind === "condition_met" ? "bell" : "triangle-alert")}</span><div><strong>${escapeHtml(event.title)}</strong><p>${escapeHtml(event.body)}</p><time>${gpuFormatTime(event.created_at)}</time>${event.acknowledged ? "" : `<button class="text-button" data-agent-ack="${event.id}">标为已读</button>`}</div></article>`).join("") : empty("暂无通知")}</div></section>
    </aside></details>`;
}

function refreshAgentFiles() {
  const tray = $(".agent-attachment-tray");
  if (!tray) return;
  tray.outerHTML = renderAgentFileTray();
  $("#agentUploadButton").disabled = state.agent.uploading || state.agent.sending;
  $("#agentSendButton").disabled = state.agent.uploading || state.agent.sending;
  $("#agentThinkingStatus").textContent = state.agent.uploading ? "正在本机解析…" : "";
  $("#agentAttachments").value = "";
}

async function uploadAgentAttachments(files) {
  if (state.agent.uploading || state.agent.sending) return;
  if (state.agent.attachments.length+files.length>8) { toast("每条消息最多 8 个附件。"); return; }
  state.agent.uploading=true; refreshAgentFiles();
  try { for (const file of files) {
    if (file.size>20*1024*1024) throw new Error(file.name+" 超过 20 MiB");
    const data=(await fileToDataUrl(file)).split(",")[1];
    const result=await api("/api/agent/uploads",{method:"POST",body:JSON.stringify({filename:file.name,data,conversationId:state.agent.conversationId || undefined})});
    state.agent.attachments.push(result);
  }} catch(error) { toast("上传失败："+error.message); }
  finally { state.agent.uploading=false; refreshAgentFiles(); }
}

async function stopAgentGeneration() {
  if (state.agent.requestId) await api("/api/agent/requests/"+encodeURIComponent(state.agent.requestId)+"/cancel",{method:"POST",body:"{}"});
  toast("正在停止；已完成操作会保留。");
}

function streamAgentDelta(text) {
  const current=state.agent.streamed; if (!current) return;
  current.content+=text;
  if (state.agent.streamFrame) return;
  state.agent.streamFrame=requestAnimationFrame(()=>{
    state.agent.streamFrame=null;
    const transcript=$("#agentTranscript"),node=$('[data-stream-message="true"] .agent-message-content');
    if (!node || !transcript) return;
    const bottom=transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<64;
    node.innerHTML=renderMarkdown(current.content);
    if (bottom) transcript.scrollTop=transcript.scrollHeight;
  });
}

async function sendAgentMessage() {
  const message=$("#agentComposer")?.value.trim() || state.agent.draft.trim();
  if ((!message && !state.agent.attachments.length) || state.agent.sending || state.agent.uploading) return;
  const requestId=crypto.randomUUID();
  const payload={message,requestId,conversationId:state.agent.conversationId || undefined,attachmentIds:state.agent.attachments.map(f=>f.id),thinking:state.agent.thinking,
    context:{view:state.view,date:state.selectedDate,selectedEntryId:state.editingId,gpuAccount:state.gpu.account,gpuPorts:state.gpu.port ? [Number(state.gpu.port)] : [],groupHost:state.groupGpu.config?.ssh_host || "gpu"}};
  state.agent.sending=true; state.agent.requestId=requestId; state.agent.error=""; state.agent.lastRequest=payload;
  localStorage.setItem("researchAgentPendingRequest",JSON.stringify(payload));
  state.agent.messages.push({id:"user-"+requestId,role:"user",content:message,attachments:payload.attachmentIds,actions:[],created_at:new Date().toISOString()});
  const streamed={id:"stream-"+requestId,role:"assistant",content:"",actions:[],status:"running",created_at:new Date().toISOString()};
  state.agent.streamed=streamed; state.agent.messages.push(streamed); saveAgentDraft(""); state.agent.attachments=[]; renderContent();
  let finalResult=null;
  try {
    const response=await fetch("/api/agent/chat/stream",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
    if (!response.ok) {const e=await response.json();throw new Error(e.error || "请求失败");}
    const reader=response.body.getReader(),decoder=new TextDecoder();let buffer="";
    while(true) {
      const chunk=await reader.read();buffer+=decoder.decode(chunk.value || new Uint8Array(),{stream:!chunk.done});let boundary;
      while((boundary=buffer.indexOf("\n\n"))>=0) {
        const block=buffer.slice(0,boundary);buffer=buffer.slice(boundary+2);
        const kind=block.split("\n").find(l=>l.startsWith("event:"))?.slice(6).trim();
        const raw=block.split("\n").filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trim()).join("\n");if(!raw)continue;
        const data=JSON.parse(raw);
        if(kind==="start") {localStorage.removeItem(agentDraftStorageKey(payload.conversationId || ""));state.agent.conversationId=data.conversationId;payload.conversationId=data.conversationId;localStorage.setItem("researchAgentConversationId",data.conversationId);localStorage.setItem("researchAgentPendingRequest",JSON.stringify(payload));}
        else if(kind==="delta")streamAgentDelta(data.text);
        else if(kind==="action") {streamed.actions.push(data.action);const node=$('[data-stream-message="true"] .agent-action-list');if(node)node.innerHTML=streamed.actions.map(renderAgentAction).join("");}
        else if(kind==="thinking") {const node=$("#agentThinkingStatus");if(node)node.textContent=data.active ? "正在思考…" : "";}
        else if(kind==="done" || kind==="result")finalResult=data;
        else if(kind==="error")throw new Error(data.error);
      }
      if(chunk.done)break;
    }
    if(!finalResult) {finalResult=await api("/api/agent/requests/"+encodeURIComponent(requestId));if(finalResult.requestStatus==="running")throw new Error("连接中断，请稍后恢复查看；不会自动重复执行");}
    state.agent.status=finalResult.status;state.agent.tasks=finalResult.tasks || [];
    localStorage.removeItem("researchAgentPendingRequest");
    await applyAgentClientActions(finalResult.message?.actions || []);
  } catch(error) {state.agent.error=error.message;toast("聊天中断："+error.message);}
  finally {
    state.agent.sending=false;state.agent.streamed=null;state.agent.requestId="";
    await Promise.all([loadAgentWorkspace({renderNow:false}),refreshDaybookAfterAgentAction()]).catch(error=>{state.agent.error=error.message;});
    if(state.view==="agent")renderContent();
  }
}

async function loadOlderAgentMessages() {
  const conversation = state.agent.conversationId;
  const first = state.agent.messages.find(message => typeof message.id === "number");
  if (!first) return;
  const button = $("#agentOlderMessages");
  if (button) button.disabled = true;
  try {
    const result = await api("/api/agent/conversations/" + encodeURIComponent(conversation) + "?before=" + first.id);
    if (state.agent.conversationId !== conversation || !state.agent.messages.includes(first)) return;
    const current = $("#agentTranscript");
    const distance = current && current.scrollHeight - current.scrollTop;
    state.agent.messages = [...(result.messages || []), ...state.agent.messages];
    state.agent.hasMore = result.hasMore;
    if (!current) return;
    renderContent();
    const transcript = $("#agentTranscript");
    if (transcript) transcript.scrollTop = transcript.scrollHeight - distance;
  } finally {
    if (button) button.disabled = false;
  }
}
function agentHistoryRows(items, query = "") {
  if (!items.length) return query ? "<p>没有匹配的会话，试试更短的关键词</p>" : "<p>还没有历史会话</p>";
  return items.map(item => `
    <button type="button" data-history-id="${escapeAttribute(item.id)}" ${state.agent.sending ? "disabled" : ""}>
      ${icon("clock")}<span>${markSearchText(item.title || "未命名会话", query)}</span>
    </button>`).join("");
}

let historyTimer;
document.addEventListener("compositionstart", event => {
  if (event.target.id === "agentConversationSearch") clearTimeout(historyTimer);
});
bindLiveSearch("agentConversationSearch", input => {
  clearTimeout(historyTimer);
  const count = $("#agentHistoryCount");
  count.textContent = "正在查找…";
  $("#agentMoreConversations").hidden = true;
  $(".agent-history-results").replaceChildren();
  historyTimer = setTimeout(() => {
    if (input.isConnected) moreAgentConversations(true).catch(error => toast(error.message));
  }, input.value ? 160 : 0);
});

// Keep the transcript, draft, selection and undo stack intact during searches.
async function moreAgentConversations(reset = false) {
  clearTimeout(historyTimer);
  const input = $("#agentConversationSearch");
  const rows = $(".agent-history-results");
  const more = $("#agentMoreConversations");
  const search = input.value.trim();
  const offset = reset || search !== (rows.dataset.search || "") ? 0 : rows.childElementCount;
  const pageSize = 30;
  const params = new URLSearchParams({ search, offset, limit: pageSize + 1 });
  const request = String(Number(rows.dataset.request || 0) + 1);
  rows.dataset.request = request;
  const current = () => input.isConnected && rows.dataset.request === request && search === input.value.trim();
  const count = $("#agentHistoryCount");
  count.textContent = "正在查找…";
  let conversations;
  try {
    ({ conversations } = await api(`/api/agent/conversations?${params}`));
  } catch (error) {
    if (!current()) return;
    count.textContent = "搜索失败，请重试";
    throw error;
  }
  if (!current()) return;
  const items = conversations.slice(0, pageSize);
  const moreAvailable = conversations.length > pageSize;
  count.textContent = `${search ? "匹配会话" : "最近会话"} · ${offset + items.length}${moreAvailable ? "+" : ""} 条`;
  if (!offset) {
    rows.innerHTML = agentHistoryRows(items, search);
    rows.scrollTop = 0;
  } else if (items.length) {
    rows.insertAdjacentHTML("beforeend", agentHistoryRows(items, search));
  }
  rows.dataset.search = search;
  if (offset && document.activeElement === more) (rows.children[offset] || input).focus();
  more.hidden = !moreAvailable;
  if (document.activeElement?.id === "agentSearchConversations") input.focus({ preventScroll: true });
}

function openAgentHistoryItem(item) {
  const select = $("#agentConversationSelect");
  if (!select || select.disabled) return;
  const id = item.dataset.historyId;
  if (![...select.options].some(option => option.value === id)) {
    select.add(new Option(item.querySelector("span:last-child").textContent, id));
  }
  select.value = id;
  item.closest("details").open = false;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

async function cancelAgentAction(id) {await api("/api/agent/actions/"+id+"/cancel",{method:"POST",body:"{}"});await loadAgentConversation();renderContent();}
async function acknowledgeAgentEvent(id) {await api("/api/agent/events/"+id+"/ack",{method:"POST",body:"{}"});state.agent.status=await api("/api/agent/status");const e=state.agent.events.find(e=>e.id===Number(id));if(e)e.acknowledged=true;renderNav();renderContent();}
async function retryAgentMessage(id) {
  const index=state.agent.messages.findIndex(m=>String(m.id)===String(id));const user=state.agent.messages.slice(0,index).reverse().find(m=>m.role==="user");
  if(!user)return;saveAgentDraft("继续完成上一条请求尚未完成的部分，先核对执行结果，不重复已完成的操作。\n原始请求："+user.content);renderContent();await sendAgentMessage();
}
function renderAgentFileTray() {
  return `<div class="agent-attachment-tray">${state.agent.attachments.map(f=>`<span><strong>${escapeHtml(f.name)}</strong><small>${Math.ceil(f.bytes/1024)} KB · 已解析</small><button type="button" class="ghost-button" data-agent-remove-file="${f.id}">×</button></span>`).join("")}</div>`;
}
function renderAgentUploadControls() {
  return `<div class="agent-file-controls"><button type="button" class="ghost-button" id="agentUploadButton" ${state.agent.uploading || state.agent.sending ? "disabled" : ""}>${icon("upload")}上传文件</button><input class="hidden" id="agentAttachments" type="file" multiple accept=".pdf,.docx,.txt,.md,.markdown,.csv,.xlsx,.png,.jpg,.jpeg,.gif,.webp,.bmp" /><label class="agent-thinking-toggle"><input type="checkbox" id="agentThinking" ${state.agent.thinking ? "checked" : ""} />${icon("sparkles")}思考模式</label><span id="agentThinkingStatus">${state.agent.uploading ? "正在本机解析…" : ""}</span>${state.agent.sending ? '<button class="danger-button" id="agentStopButton">停止生成</button>' : ""}</div>`;
}
function renderActionPreview(preview) {
  if(!preview)return "";
  return `<details class="agent-change-preview"><summary>${preview.count} 个目标 · ${preview.irreversible ? "永久删除" : "查看差异"}</summary>${(preview.targets || []).map(t=>`<div><strong>${escapeHtml(t.title || t.id)}</strong><code>${escapeHtml(t.id)}</code>${Object.entries(t.changes || {}).map(([k,v])=>`<p>${escapeHtml(k)}：<del>${escapeHtml(JSON.stringify(v.before))}</del> → <ins>${escapeHtml(JSON.stringify(v.after))}</ins></p>`).join("")}</div>`).join("")}</details>`;
}

async function recoverAgentRequest() {
  if(state.agent.sending)return;
  let pending;
  try{pending=JSON.parse(localStorage.getItem("researchAgentPendingRequest") || "null");}catch{localStorage.removeItem("researchAgentPendingRequest");return;}
  if(!pending?.requestId)return;
  try {
    const result=await api("/api/agent/requests/"+encodeURIComponent(pending.requestId));
    state.agent.conversationId=result.conversationId;
    localStorage.setItem("researchAgentConversationId",result.conversationId);
    if(result.requestStatus!=="running")localStorage.removeItem("researchAgentPendingRequest");
    else state.agent.error="上一条请求仍在处理；结果会保存在此会话，请稍后刷新查看。";
  } catch(error) {
    state.agent.error="上一条消息尚未确认送达，已恢复到草稿；请核对会话后发送。";
    saveAgentDraft(pending.message || "",pending.conversationId || "");
    state.agent.attachments=(pending.attachmentIds || []).map(id=>({id,name:"待恢复附件",bytes:0}));
  }
}
