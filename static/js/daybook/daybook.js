function splitTags(value) {
  return String(value || "")
    .split(/[,，\s]+/)
    .map((item) => item.trim().replace(/^#/, ""))
    .filter(Boolean)
    .slice(0, 12);
}

function splitResourceLines(value, limit = 30) {
  const seen = new Set();
  return String(value || "")
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => {
      const key = item.toLowerCase();
      if (!item || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

function resourcesFromDialog() {
  return {
    files: splitResourceLines($("#editResourceFiles").value, 30),
    dirs: splitResourceLines($("#editResourceDirs").value, 20),
    git: $("#editGitCommit").value.trim(),
    trackers: splitResourceLines($("#editTrackers").value, 30),
  };
}

function resourcesToDialog(resources = {}) {
  $("#editResourceFiles").value = (resources.files || []).join("\n");
  $("#editResourceDirs").value = (resources.dirs || []).join("\n");
  $("#editGitCommit").value = resources.git || "";
  $("#editTrackers").value = (resources.trackers || []).join("\n");
}

function isExternalLink(value) {
  return /^(https?:\/\/|mailto:)/i.test(String(value || ""));
}

function renderResourceValue(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (isExternalLink(text)) {
    return `<a href="${escapeAttribute(text)}" target="_blank" rel="noreferrer">${escapeHtml(text)}</a>`;
  }
  return `<code>${escapeHtml(text)}</code>`;
}

function renderResources(resources = {}) {
  const groups = [
    ["文件", "files", "folder"],
    ["目录", "dirs", "folder"],
    ["Git", "git", "code"],
    ["追踪", "trackers", "link"],
  ];
  const blocks = groups
    .map(([label, key, iconName]) => {
      const raw = resources[key];
      const values = Array.isArray(raw) ? raw : raw ? [raw] : [];
      if (!values.length) return "";
      return `
        <div class="resource-group">
          <span>${icon(iconName)}${label}</span>
          <div>${values.map((value) => `<span class="resource-chip">${renderResourceValue(value)}</span>`).join("")}</div>
        </div>
      `;
    })
    .filter(Boolean)
    .join("");
  return blocks ? `<div class="entry-resources">${blocks}</div>` : "";
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `请求失败：${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function loadAll() {
  const [entries, stats, settings, ai, agentStatus, gpuConfig] = await Promise.all([
    allEntryPages(),
    api("/api/stats?days=30"),
    api("/api/settings"),
    api("/api/ai/status").catch(() => ({ configured: false })),
    api("/api/agent/status").catch((error) => ({ configured: false, error: error.message })),
    api("/api/gpu/config").catch((error) => ({ configured: false, error: error.message })),
  ]);
  state.entries = entries.entries || [];
  state.stats = stats;
  state.settings = settings;
  if (!initialHashHasView && navItems.some(([view]) => view === state.settings.defaultView)) {
    state.view = state.settings.defaultView;
  }
  state.ai = ai;
  state.agent.status = agentStatus;
  state.gpu.config = gpuConfig;
  initializeGpuSelection();
  render();
  checkReminders();
  checkDailyPrompts();
  startAgentPolling();
  if (state.view === "agent") await ensureAgentView();
}

function render() {
  renderViewChrome();
  renderStaticButtons();
  renderNav();
  renderMiniCalendar();
  renderRail();
  renderContent();
  scheduleMathTypeset($("#app"));
  queueAutoResizeTextareas($("#app"));
}

function defaultRecordType() {
  return { ideas: "idea", problems: "problem" }[state.view] || "todo";
}

function updateCaptureHint() {
  const hasDraft = Boolean($("#captureContent").value.trim());
  $("#captureHint").textContent = hasDraft ? "继续本机草稿" : "写下任务、想法或实验进展";
  $("#captureDraftStatus").textContent = hasDraft ? "正文草稿已保存在本机" : "首行作为标题";
}

function renderViewChrome() {
  const focused = ["groupGpu", "gpu", "gpuFiles", "agent"].includes(state.view);
  const hasToolbar = !focused && !["settings", "trash"].includes(state.view);
  const canCapture = ["today", "inbox", "todos", "ideas", "problems"].includes(state.view);
  const app = $("#app");
  if (canCapture && app.dataset.view !== state.view && !$("#captureContent").value.trim()) {
    $("#captureType").value = defaultRecordType();
  }
  app.dataset.view = state.view;
  $("#content").dataset.view = state.view;
  $("#capturePanel").classList.toggle("hidden", !canCapture);
  app.classList.toggle("gpu-mode", focused);
  app.classList.toggle("compact-mode", state.settings.compactMode === "true");
  $("#newEntryButton").classList.toggle("hidden", focused || ["settings", "trash"].includes(state.view));
  $(".command-strip").classList.toggle("hidden", !hasToolbar);
  $(".search-box").classList.toggle("hidden", !hasToolbar);
  $("#overviewButton").classList.toggle("hidden", focused || state.view === "settings" || state.view === "trash");
  updateCaptureHint();
  if (focused || ["settings", "trash"].includes(state.view)) window.closeDaybookOverview?.();
}

function renderStaticButtons() {
  $("#searchIcon").innerHTML = icon("search");
  if (!$("#entryDialog").open) $("#writingModeButton").innerHTML = `${icon("expand")}专注写作`;
  $("#overviewButton").innerHTML = `${icon("chart")}概览`;
  $("#backToTop").innerHTML = icon("arrow-up");
  $("#notifyButton").innerHTML = icon("bell");
  $("#newEntryButton").innerHTML = `${icon("plus")}新记录`;
  $("#navigationToggle").innerHTML = `${icon("list")}栏目`;
  $(".capture-summary-plus").innerHTML = icon("edit");
  $("#dateNavIcon").innerHTML = icon("calendar");
  $("#filterNavIcon").innerHTML = icon("settings");
  $(".capture-chevron").innerHTML = icon("chevron-right");
  $("#closeOverviewButton").innerHTML = icon("x");
  $("#aiSuggestButton").innerHTML = `${icon("sparkles")}AI 解析`;
  $("#templateButton").innerHTML = `${icon("template")}模板`;
  $("#captureSubmit").innerHTML = `${icon("plus")}记录`;
  $("#refreshButton").innerHTML = icon("refresh");
  $("#aiAskButton").innerHTML = `${icon("sparkles")}提问`;
  $("#dialogClose").innerHTML = icon("x");
  $("#deleteEntryButton").innerHTML = `${icon("trash")}删除`;
  $("#saveEntryButton").innerHTML = `${icon("check")}保存`;
  $("#prevMonth").innerHTML = icon("chevron-left");
  $("#nextMonth").innerHTML = icon("chevron-right");
  $$(".quick-filters button").forEach((button) => {
    const [iconName, label] = quickFilters[button.dataset.filter] || ["radio", ""];
    button.setAttribute("aria-pressed", String(button.dataset.filter === state.activeFilter));
    button.innerHTML = `${icon(iconName)}<span>${label}</span><span class="nav-count">${filterCount(button.dataset.filter)}</span>`;
  });
  renderPickers();
}

function pickerKind(id) {
  if (id.toLowerCase().includes("type")) return "type";
  if (id.toLowerCase().includes("priority")) return "priority";
  if (id.toLowerCase().includes("status")) return "status";
  return "type";
}

function renderPickers() {
  $$("[data-picker]").forEach((picker) => {
    const input = document.getElementById(picker.dataset.picker);
    if (!input) return;
    const kind = pickerKind(input.id);
    const label = { type: "类型", priority: "优先级", status: "状态" }[kind];
    const options = pickerOptions[kind];
    const current = options.find((option) => option.value === input.value) || options[0];
    picker.innerHTML = `
      <button class="visual-select-trigger tone-${current.tone}" type="button" data-picker-toggle="${input.id}" aria-label="${label}，${current.label}" aria-controls="${input.id}Options" aria-haspopup="listbox" aria-expanded="false">
        <span class="option-icon">${icon(current.icon)}</span>
        <span class="option-label">${current.label}</span>
        <span class="select-caret">${icon("chevron-right")}</span>
      </button>
      <div class="visual-options" id="${input.id}Options" role="listbox" aria-label="${label}">
        ${options
          .map(
            (option) => `
              <button class="visual-option tone-${option.tone} ${option.value === input.value ? "selected" : ""}" type="button" role="option" aria-selected="${option.value === input.value}" data-picker-set="${input.id}" data-picker-value="${option.value}">
                <span class="option-icon">${icon(option.icon)}</span>
                <span class="option-label">${option.label}</span>
              </button>
            `,
          )
          .join("")}
      </div>
    `;
  });
}

function positionEditorPicker(picker) {
  const body = picker.closest(".dialog-body");
  const menu = picker.querySelector(".visual-options");
  if (!body || !menu) return;
  const box = picker.getBoundingClientRect();
  const bounds = body.getBoundingClientRect();
  const below = bounds.bottom - box.bottom - 12;
  const above = box.top - bounds.top - 12;
  const upwards = below < menu.scrollHeight && above > below;
  menu.classList.toggle("opens-up", upwards);
  menu.style.maxHeight = `${Math.max(76, upwards ? above : below)}px`;
}

function closePickers(exceptId = "") {
  $$("[data-picker]").forEach((picker) => {
    if (picker.dataset.picker !== exceptId) picker.classList.remove("open");
    const trigger = picker.querySelector(".visual-select-trigger");
    if (trigger) trigger.setAttribute("aria-expanded", picker.classList.contains("open") ? "true" : "false");
  });
}

function closeGpuSelects(exceptKind = "") {
  $$("[data-gpu-select]").forEach((select) => {
    if (select.dataset.gpuSelect !== exceptKind) select.classList.remove("open");
    const trigger = select.querySelector(".gpu-select-trigger");
    if (trigger) trigger.setAttribute("aria-expanded", select.classList.contains("open") ? "true" : "false");
  });
}

function focusSelectOption(container, selector, index) {
  const options = $$(selector, container);
  if (!options.length) return;
  const next = Math.max(0, Math.min(options.length - 1, index));
  options[next].focus();
}

function handleCustomSelectKeydown(event) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;

  const pickerTrigger = target.closest("[data-picker-toggle]");
  if (pickerTrigger && ["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key)) {
    event.preventDefault();
    const picker = pickerTrigger.closest("[data-picker]");
    const inputId = pickerTrigger.dataset.pickerToggle;
    closePickers(inputId);
    picker.classList.add("open");
    positionEditorPicker(picker);
    pickerTrigger.setAttribute("aria-expanded", "true");
    const options = $$(`[data-picker-set="${inputId}"]`, picker);
    focusSelectOption(picker, `[data-picker-set="${inputId}"]`, event.key === "ArrowUp" ? options.length - 1 : Math.max(0, options.findIndex((option) => option.classList.contains("selected"))));
    return true;
  }

  const pickerOption = target.closest("[data-picker-set]");
  if (pickerOption && ["ArrowDown", "ArrowUp", "Home", "End", "Escape", "Enter", " "].includes(event.key)) {
    event.preventDefault();
    const picker = pickerOption.closest("[data-picker]");
    const selector = `[data-picker-set="${pickerOption.dataset.pickerSet}"]`;
    const options = $$(selector, picker);
    const index = options.indexOf(pickerOption);
    if (event.key === "ArrowDown") focusSelectOption(picker, selector, index + 1);
    else if (event.key === "ArrowUp") focusSelectOption(picker, selector, index - 1);
    else if (event.key === "Home") focusSelectOption(picker, selector, 0);
    else if (event.key === "End") focusSelectOption(picker, selector, options.length - 1);
    else if (event.key === "Escape") {
      closePickers();
      picker.querySelector("[data-picker-toggle]")?.focus();
    } else pickerOption.click();
    return true;
  }

  const gpuTrigger = target.closest("[data-gpu-select-toggle]");
  if (gpuTrigger && ["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key)) {
    event.preventDefault();
    const select = gpuTrigger.closest("[data-gpu-select]");
    const kind = gpuTrigger.dataset.gpuSelectToggle;
    closeGpuSelects(kind);
    select.classList.add("open");
    gpuTrigger.setAttribute("aria-expanded", "true");
    const options = $$(`[data-gpu-select-set="${kind}"]`, select);
    focusSelectOption(select, `[data-gpu-select-set="${kind}"]`, event.key === "ArrowUp" ? options.length - 1 : Math.max(0, options.findIndex((option) => option.classList.contains("selected"))));
    return true;
  }

  const gpuOption = target.closest("[data-gpu-select-set]");
  if (gpuOption && ["ArrowDown", "ArrowUp", "Home", "End", "Escape", "Enter", " "].includes(event.key)) {
    event.preventDefault();
    const select = gpuOption.closest("[data-gpu-select]");
    const selector = `[data-gpu-select-set="${gpuOption.dataset.gpuSelectSet}"]`;
    const options = $$(selector, select);
    const index = options.indexOf(gpuOption);
    if (event.key === "ArrowDown") focusSelectOption(select, selector, index + 1);
    else if (event.key === "ArrowUp") focusSelectOption(select, selector, index - 1);
    else if (event.key === "Home") focusSelectOption(select, selector, 0);
    else if (event.key === "End") focusSelectOption(select, selector, options.length - 1);
    else if (event.key === "Escape") {
      closeGpuSelects();
      select.querySelector("[data-gpu-select-toggle]")?.focus();
    } else gpuOption.click();
    return true;
  }

  return false;
}

function filterCount(filter) {
  return applyFilter(state.entries.filter((item) => !item.archived), filter).length;
}

function renderNav() {
  const nav = $("#nav");
  const focusedView = nav.contains(document.activeElement) ? document.activeElement.dataset.view : null;
  const active = state.entries.filter(item => !item.archived);
  const counts = {
    inbox: active.filter(item => item.status === "open" && item.type !== "log").length,
    todos: active.filter(item => item.type === "todo" && !["done", "solved"].includes(item.status)).length,
    problems: active.filter(item => item.type === "problem" && !["done", "solved"].includes(item.status)).length,
    trash: state.entries.filter(item => item.archived).length,
    agent: state.agent.status?.unreadEvents || 0,
  };
  const groups = [
    ["工作台", ["today", "agent", "calendar"]],
    ["研究笔记", ["inbox", "todos", "ideas", "problems", "review"]],
    ["算力资源", ["groupGpu", "gpu", "gpuFiles"]],
    ["管理", ["settings", "trash"]],
  ];
  nav.innerHTML = groups.map(([title, views]) => `
    <div class="nav-group"><span class="nav-group-label">${title}</span>
      ${views.map(view => {
        const [, english, label, glyph] = navItems.find(item => item[0] === view);
        return `<button class="nav-item ${state.view === view ? "active" : ""}" data-view="${view}" title="${english}" ${state.view === view ? 'aria-current="page"' : ""}>
          ${icon(glyph)}<span>${label}</span>${counts[view] ? `<span class="nav-count">${counts[view]}</span>` : ""}
        </button>`;
      }).join("")}
    </div>`).join("");
  if (focusedView) nav.querySelector(`[data-view="${CSS.escape(focusedView)}"]`)?.focus({ preventScroll: true });
}

function renderMiniCalendar() {
  const label = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long" }).format(state.calendarMonth);
  $("#miniMonthLabel").textContent = label;
  const start = startOfCalendarGrid(state.calendarMonth);
  const recordDates = new Set(state.entries.map((item) => item.capture_date));
  const cells = [];
  for (let i = 0; i < 42; i += 1) {
    const date = new Date(start);
    date.setDate(start.getDate() + i);
    const dateIso = ymd(date);
    cells.push(`
      <button class="day-button ${date.getMonth() !== state.calendarMonth.getMonth() ? "outside" : ""} ${dateIso === state.selectedDate ? "selected" : ""} ${recordDates.has(dateIso) ? "has-record" : ""}"
        data-date="${dateIso}" aria-label="${dateIso}">
        ${date.getDate()}
      </button>
    `);
  }
  $("#miniCalendar").innerHTML = cells.join("");
}

function renderRail() {
  const totals = state.stats?.totals || {};
  const todoDenominator = (totals.completedTodos || 0) + (totals.openTodos || 0);
  const completion = todoDenominator ? Math.round(((totals.completedTodos || 0) / todoDenominator) * 100) : 0;
  $("#summaryMetrics").innerHTML = `
    ${metricRow("今日新增", totals.createdToday || 0)}
    ${metricRow("未完成待办", totals.openTodos || 0)}
    ${metricRow("未解决问题", totals.openProblems || 0)}
    ${metricRow("连续记录", `${totals.streak || 0} 天`)}
    <div class="metric-row"><span>待办完成率</span><strong>${completion}%</strong><div class="progress"><span style="width:${completion}%"></span></div></div>
  `;

  const tags = state.stats?.tags || [];
  $("#tagCloud").innerHTML = tags.length
    ? renderTagDonut(tags)
    : `<div class="empty-state">还没有标签</div>`;

  $("#trendChart").innerHTML = renderTrendChart(state.stats?.timeline || []);

  const reminders = state.stats?.upcoming || [];
  $("#upcomingReminders").innerHTML = reminders.length
    ? reminders.map((item) => reminderItem(item)).join("")
    : `<div class="empty-state">暂无即将提醒</div>`;
}

function renderTagDonut(tags) {
  const palette = ["#b85937", "#d59970", "#6d827d", "#b18b49", "#926977", "#928b77"];
  const top = tags.slice(0, 6);
  const total = top.reduce((sum, tag) => sum + tag.count, 0) || 1;
  let offset = 25;
  const circles = top
    .map((tag, index) => {
      const value = (tag.count / total) * 100;
      const circle = `<circle cx="58" cy="58" r="40" pathLength="100" stroke="${palette[index % palette.length]}" stroke-width="16" fill="none" stroke-dasharray="${value} ${100 - value}" stroke-dashoffset="${offset}" />`;
      offset -= value;
      return circle;
    })
    .join("");
  return `
    <div class="tag-donut">
      <svg viewBox="0 0 116 116" role="img" aria-label="标签占比">
        <circle cx="58" cy="58" r="40" stroke="#e5e7eb" stroke-width="16" fill="none" />
        ${circles}
        <circle cx="58" cy="58" r="27" fill="#fff" />
      </svg>
      <div class="tag-legend">
        ${top
          .map(
            (tag, index) => `
              <button data-tag="${escapeHtml(tag.name)}">
                <span class="legend-dot" style="background:${palette[index % palette.length]}"></span>
                ${renderTagText(tag.name)}
                <strong>${Math.round((tag.count / total) * 100)}%</strong>
              </button>
            `,
          )
          .join("")}
      </div>
    </div>
  `;
}

function metricRow(label, value) {
  return `<div class="metric-row"><span>${label}</span><strong>${value}</strong></div>`;
}


function renderTrendChart(rows, wide = false) {
  if (!rows.length) return empty("还没有足够的趋势记录");
  const width = wide ? 600 : 280;
  const height = wide ? 225 : 142;
  const left = wide ? 28 : 20;
  const right = width - 13;
  const top = 15;
  const bottom = height - 27;
  const observedMax = Math.max(1, ...rows.flatMap(row => [Number(row.total) || 0, Number(row.done) || 0]));
  const max = observedMax === 1 ? 1 : Math.ceil(observedMax / 2) * 2;
  const grid = max === 1 ? [0, 1] : [0, .5, 1];
  const coordinate = (row, index, key) => [left + index * (right - left) / Math.max(1, rows.length - 1), bottom - (Number(row[key]) || 0) / max * (bottom - top)];
  const points = rows.map((row,index) => coordinate(row,index,"total"));
  const completed = rows.map((row,index) => coordinate(row,index,"done"));
  const totalLine = points.map(point => point.join(",")).join(" ");
  const doneLine = completed.map(point => point.join(",")).join(" ");
  const tickEvery = Math.max(1, Math.ceil(rows.length / 5));
  const tick = (i) => i === 0 || i === rows.length - 1 || (i % tickEvery === 0 && rows.length - 1 - i >= tickEvery / 2);
  const label = `${rows[0].date} 至 ${rows[rows.length-1].date} 的记录趋势；实线为全部记录，虚线为完成记录`;
  return `<svg class="record-trend-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttribute(label)}">
    ${grid.map(ratio => {const y=bottom-ratio*(bottom-top);return `<line x1="${left}" y1="${y}" x2="${right}" y2="${y}" stroke="#e5dfd5" stroke-width="1"/><text x="${left-7}" y="${y+3}" fill="#6a6055" font-size="${wide ? 11 : 10}" text-anchor="end">${Math.round(max*ratio)}</text>`;}).join("")}
    <polygon points="${points[0][0]},${bottom} ${totalLine} ${points[points.length-1][0]},${bottom}" fill="#f6dfca" opacity=".65"/>
    <polyline points="${totalLine}" fill="none" stroke="#ac4c2b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <polyline points="${doneLine}" fill="none" stroke="#507770" stroke-width="1.7" stroke-dasharray="4 4" stroke-linecap="round"/>
    ${points.filter((_,index) => tick(index)).map(([x,y]) => `<circle cx="${x}" cy="${y}" r="2.4" fill="#ac4c2b"/>`).join("")}
    ${rows.map((row, i) => `<rect x="${points[i][0] - (right-left)/Math.max(1,rows.length)/2}" y="${top}" width="${(right-left)/Math.max(1,rows.length)}" height="${bottom-top}" fill="transparent"><title>${escapeHtml(row.date)} · ${Number(row.total) || 0} 条记录 · 完成 ${Number(row.done) || 0} 条</title></rect>`).join("")}
    ${rows.map((row,index) => tick(index) ? `<text x="${points[index][0]}" y="${height-6}" fill="#6a6055" font-size="${wide ? 11 : 10}" text-anchor="${index===0 ? 'start' : index===rows.length-1 ? 'end' : 'middle'}">${escapeHtml(row.date.slice(5))}</text>` : "").join("")}
  </svg>`;
}

function reminderItem(item) {
  return `
    <button class="reminder-item" data-edit="${item.id}">
      <strong>${renderInlineMarkdownText(item.title)}</strong>
      <span>${formatDateTime(item.remind_at)} · ${labels.type[item.type]}</span>
    </button>
  `;
}

let renderedView = "";

function renderContent() {
  const titles = {
    today: [state.selectedDate === today() ? "今日" : "日程", `${formatDate(state.selectedDate, { year: "numeric", month: "long", day: "numeric" })} · ${formatDate(state.selectedDate, { weekday: "long" })}`],
    agent: ["智能助手", ""],
    calendar: ["日历", ""],
    inbox: ["收件箱", ""],
    todos: ["待办", ""],
    ideas: ["灵感", ""],
    problems: ["问题池", ""],
    review: ["复盘", ""],
    settings: ["设置", ""],
    trash: ["回收站", ""],
    groupGpu: ["Group GPU", ""],
    gpu: ["THU 工业工程系 GPU", ""],
    gpuFiles: ["远程文件", ""],
  };
  $("#viewTitle").textContent = titles[state.view][0];
  document.title = `${titles[state.view][0]} · Research Daybook`;
  $("#viewSubtitle").textContent = titles[state.view][1];

  const content = $("#content");
  const routeChanged = Boolean(renderedView && renderedView !== state.view);
  if (renderedView === "gpuFiles" && routeChanged) window.ieFileWorkspace.leave();
  if (state.view === "gpuFiles") {
    updateTodayOverview(null);
    window.ieFileWorkspace.mount(content);
    if (routeChanged) window.daybookWorkspace?.enterView(content);
    renderedView = state.view;
    return;
  }
  const layout = routeChanged ? null : window.daybookWorkspace?.snapshot(content);
  const previousTranscript = $("#agentTranscript");
  const previousScroll = previousTranscript?.scrollTop || 0;
  const atBottom = !previousTranscript || previousTranscript.scrollHeight - previousScroll - previousTranscript.clientHeight < 64;
  const searching = state.search.trim() && !["settings", "groupGpu", "gpu", "agent", "trash"].includes(state.view);
  const todayData = !searching && state.view === "today" ? getDailyPlan() : null;
  updateTodayOverview(todayData);

  const views = {
    today: () => renderToday(todayData),
    calendar: renderCalendar,
    inbox: renderInbox,
    todos: renderTodos,
    ideas: renderIdeas,
    problems: renderProblems,
    review: renderReview,
    settings: renderSettings,
    trash: renderTrash,
    groupGpu: renderGroupGpu,
    gpu: renderGpu,
  };
  if (state.view === "agent") {
    renderAgentPage(content);
    queueAutoResizeTextareas(content);
    const transcript = $("#agentTranscript");
    if (transcript && state.agent.messages.length) {
      const switched = state.agent.renderedConversation !== state.agent.conversationId;
      transcript.scrollTop = atBottom || switched ? transcript.scrollHeight : previousScroll;
    }
    state.agent.renderedConversation = state.agent.conversationId;
    window.daybookWorkspace?.watchTranscript(transcript);
  } else {
    content.innerHTML = searching ? renderSearchResults() : views[state.view]();
  }
  if (layout) window.daybookWorkspace.restore(content, layout);
  if (routeChanged) window.daybookWorkspace?.enterView(content);
  renderedView = state.view;
  if (searching) highlightRecordMatches(content, state.search.trim());
  scheduleMathTypeset(content);
}

function entriesForDate(date) {
  return state.entries.filter((item) => item.capture_date === date && !item.archived);
}

function baseVisibleEntries() {
  let items = state.entries.filter((item) => !item.archived);
  if (state.activeFilter) items = applyFilter(items, state.activeFilter);
  return items;
}

function applyFilter(items, filter) {
  if (!filter) return items;
  if (filter.startsWith("priority:")) return items.filter((item) => item.priority === filter.split(":")[1]);
  if (filter.startsWith("status:")) return items.filter((item) => item.status === filter.split(":")[1]);
  if (filter.startsWith("type:")) return items.filter((item) => item.type === filter.split(":")[1]);
  if (filter === "due:today") return items.filter((item) => String(item.due_at || "").slice(0, 10) === today());
  if (filter === "untagged") return items.filter((item) => !item.tags.length);
  return items;
}

// Entry objects are replaced on update. Cache the text and tokenization of
// long records and compute the query tokens once, rather than once per record.
const recordSearchIndex = new WeakMap();
function searchEntries() {
  const query = state.search.trim().toLowerCase();
  if (!query) return baseVisibleEntries();
  const keywords = semanticTokens(query);
  const direct = [], related = [];
  for (const entry of baseVisibleEntries()) {
    let doc = recordSearchIndex.get(entry);
    if (!doc) {
      doc = { text: entryText(entry).toLowerCase() };
      recordSearchIndex.set(entry, doc);
    }
    if (doc.text.includes(query)) direct.push(entry);
    else if (keywords.size && tokenOverlap(keywords, doc.tokens ??= semanticTokens(doc.text)) >= 0.16) related.push(entry);
  }
  return direct.sort(sortRecent).concat(related.sort(sortRecent));
}

function getDailyPlan() {
  const visible = baseVisibleEntries();
  const dayEntries = entriesForDate(state.selectedDate);
  const dayTasks = state.entries.filter(item => !item.archived && item.type === "todo" && (item.capture_date === state.selectedDate || String(item.due_at || "").slice(0, 10) === state.selectedDate));
  const finished = dayTasks.filter(item => ["done", "solved"].includes(item.status)).length;
  const remaining = dayTasks.filter(item => !["done", "solved", "paused"].includes(item.status));
  const focus = applyFilter(remaining, state.activeFilter).sort(sortSmart);
  return { visible, dayEntries, dayTasks, finished, remaining, focus };
}

function renderActivityWeek(selected) {
  const monday = new Date(`${selected}T12:00:00`);
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  const counts = new Map();
  for (const item of state.entries) {
    if (!item.archived) counts.set(item.capture_date, (counts.get(item.capture_date) || 0) + 1);
  }
  const days = Array.from({length: 7}, (_, i) => {
    const date = new Date(monday);
    date.setDate(date.getDate() + i);
    const iso = ymd(date);
    return { iso, n: counts.get(iso) || 0, label: "一二三四五六日"[i] };
  });
  const max = Math.max(1, ...days.map(d => d.n));
  const offset = n => {
    const date = new Date(`${selected}T12:00:00`);
    date.setDate(date.getDate() + n);
    return ymd(date);
  };
  const range = days.map(day => day.iso.slice(5).replace("-", "/"));
  const weekly = days.reduce((sum, day) => sum + day.n, 0);
  return `<div class="week-heading">
    <h2>一周记录</h2><span>${range[0]} – ${range[6]} · ${weekly} 条</span>
    <div>
      ${selected !== today() ? `<button type="button" class="text-button week-now" data-date="${today()}">今天</button>` : ""}
      <button type="button" class="icon-button week-step" data-date="${offset(-7)}" aria-label="上一周" title="上一周">${icon("chevron-left")}</button>
      <button type="button" class="icon-button week-step" data-date="${offset(7)}" aria-label="下一周" title="下一周">${icon("chevron-right")}</button>
    </div>
  </div>
    <div class="week-bars" role="group" aria-label="按日查看一周记录">${days.map(d =>
      `<button type="button" data-date="${d.iso}" aria-label="${d.iso}，${d.n} 条记录" title="${d.iso} · ${d.n} 条记录" aria-pressed="${selected === d.iso}" ${d.iso === today() ? 'aria-current="date"' : ""}>
        <span>周${d.label}</span><b>${Number(d.iso.slice(-2))}</b>
        <i aria-hidden="true" style="--level:${d.n/max*100}%"></i>
      </button>`).join("")}</div>`;
}

function updateTodayOverview(plan) {
  $("#todayOverview").classList.toggle("hidden", !plan);
  if (!plan) return;
  $("#dayWeek").innerHTML = renderActivityWeek(state.selectedDate);
  const { dayEntries, dayTasks, finished, remaining } = plan;
  const total = dayTasks.length;
  const percent = total ? Math.round(finished / total * 100) : 0;
  $("#dayOverviewTitle").textContent = state.selectedDate === today() ? "今日进展" : "当日进展";
  $("#dayRecordCount").textContent = String(dayEntries.length);
  $("#dayFocusCount").textContent = String(remaining.length);
  $("#dayOverviewCount").innerHTML = total ? `${finished}<span> / ${total}</span>` : "0";
  $("#dayOverviewCount").classList.toggle("wide-count", total >= 10);
  const progress = $("#dayOverviewProgress");
  progress.hidden = !total;
  progress.setAttribute("aria-valuenow", String(percent));
  progress.firstElementChild.style.width = `${percent}%`;
}

function renderToday({ visible, dayEntries, focus } = getDailyPlan()) {
  const ideas = visible.filter(item => item.type === "idea").sort(sortRecent);
  const problems = visible.filter(item => item.type === "problem" && !["done", "solved"].includes(item.status)).sort((a, b) => agingProblemDays(b) - agingProblemDays(a) || sortSmart(a, b));
  const timeline = [...dayEntries].sort((a, b) => timeFromEntry(a).localeCompare(timeFromEntry(b)));
  const views = [
    { value: "focus", label: "聚焦任务", count: focus.length, target: "todos", limit: 8, items: focus, empty: "当天没有待推进的任务", action: "全部待办" },
    { value: "ideas", label: "近期灵感", count: ideas.length, target: "ideas", limit: 6, items: ideas, empty: "把闪过的想法记在这里", action: "灵感库" },
    { value: "timeline", label: "时间线", count: timeline.length, items: timeline, empty: "这一天还没有记录" },
    { value: "problems", label: "未解问题", count: problems.length, target: "problems", limit: 6, items: problems, empty: "没有待解决的问题", action: "问题池" },
  ];
  const active = views.find(view => view.value === state.todaySection) || views[0];
  return `<div class="today-workspace span-2">
    <section class="panel today-page">
      <div class="today-tools">
      <div class="workspace-tabs" role="tablist" aria-label="今日内容" data-ui-scroll="today-tabs">
        ${views.map(view => `<button type="button" role="tab" aria-selected="${active.value === view.value}" tabindex="${active.value === view.value ? 0 : -1}" aria-controls="todayPane" class="workspace-tab ${active.value === view.value ? "is-active" : ""}" data-today-section="${view.value}">${view.label}<span>${view.count}</span></button>`).join("")}
      </div>
      ${active.target ? `<button class="text-button" data-view="${active.target}">${active.action}${icon("chevron-right")}</button>` : `<button class="text-button" data-date="${today()}">回到今天</button>`}
      </div>
      ${renderActiveRecordFilter()}${renderBulkToolbar()}
      <div id="todayPane" class="today-pane" role="tabpanel" aria-label="${active.label}">
        ${active.limit && active.count > active.limit ? `<div class="list-caption">显示前 ${active.limit} 项</div>` : ""}
        <div class="${active.value === "timeline" ? "timeline" : "record-list"}">${active.items.length ? active.items.slice(0, active.limit || active.items.length).map(active.value === "timeline" ? timelineItem : entryRow).join("") : empty(active.empty)}</div>
      </div>
    </section>
  </div>`;
}

function renderCalendar() {
  const date = state.calendarMonth;
  const start = startOfCalendarGrid(date);
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 0);
  const cellCount = Math.ceil((end.getDate() + (date.getDay() + 6) % 7) / 7) * 7;
  const first = ymd(date);
  const focusDate = monthStart(state.selectedDate).getTime() === date.getTime() ? state.selectedDate : first;
  const currentDay = today();
  const cells = [];
  for (let i = 0; i < cellCount; i += 1) {
    const cellDate = new Date(start);
    cellDate.setDate(start.getDate() + i);
    const iso = ymd(cellDate);
    const items = entriesForDate(iso);
    cells.push(`<button class="calendar-cell ${cellDate.getMonth() !== date.getMonth() ? "outside" : ""} ${iso === state.selectedDate ? "selected" : ""} ${iso === currentDay ? "is-today" : ""}" data-date="${iso}" tabindex="${iso === focusDate ? 0 : -1}" aria-pressed="${iso === state.selectedDate}" ${iso === currentDay ? 'aria-current="date"' : ""} aria-label="${iso}，${items.length} 条记录">
      <span class="cell-day"><span>${cellDate.getDate()}</span></span>
      <span class="calendar-density" aria-hidden="true">${[...new Set(items.map(item => item.type))].map(type => `<i class="type-${escapeAttribute(type)}"></i>`).join("")}</span>
      <span class="calendar-snippets">${items.slice(0, 2).map(item => `<span class="calendar-snippet type-${item.type}">${escapeHtml(item.title)}</span>`).join("")}${items.length > 2 ? `<span class="calendar-more">+${items.length - 2} 条</span>` : ""}</span>
    </button>`);
  }
  const selected = entriesForDate(state.selectedDate).sort(sortRecent);
  return `<div class="calendar-page span-2">
    <section class="panel calendar-month-panel">
      <div class="calendar-toolbar"><h2>${formatDate(ymd(date), { year: "numeric", month: "long" })}</h2><div><button class="text-button" data-date="${today()}">今天</button><button class="icon-button" id="calendarPrev" aria-label="上个月">${icon("chevron-left")}</button><button class="icon-button" id="calendarNext" aria-label="下个月">${icon("chevron-right")}</button></div></div>
      <div class="calendar-weekdays" aria-hidden="true">${["一", "二", "三", "四", "五", "六", "日"].map(day => `<span>${day}</span>`).join("")}</div>
      <div class="calendar-board" role="group" aria-label="月份日期，使用方向键切换">${cells.join("")}</div>
      <div class="calendar-day-jump"><button class="text-button" type="button" data-calendar-jump>查看当天 ${selected.length} 条记录${icon("chevron-right")}</button></div>
    </section>
    <section class="panel calendar-day-panel">
      <div class="collection-heading"><h2 id="selectedDayTitle" tabindex="-1">${formatDate(state.selectedDate, { month: "long", day: "numeric", weekday: "long" })}</h2><button class="icon-button" data-new-for-date="true" aria-label="在所选日期新建记录">${icon("plus")}</button></div>
      <div class="record-list">${selected.length ? selected.map(entryRow).join("") : empty("这一天没有记录")}</div>
    </section>
  </div>`;
}

function selectDay(date) {
  resetRecordSearch();
  state.selectedDate = date;
  state.calendarMonth = monthStart(date);
  render();
}

function shiftCalendarMonth(offset) {
  const previous = state.calendarMonth;
  const next = new Date(previous.getFullYear(), previous.getMonth() + offset, 1);
  if (state.view !== "calendar") {
    state.calendarMonth = next;
    render();
    return;
  }
  const selectedDay = Number(state.selectedDate.slice(8, 10));
  const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  next.setDate(Math.min(selectedDay, lastDay));
  selectDay(ymd(next));
}

function renderInbox() {
  const items = baseVisibleEntries().filter(item => item.status === "open" && item.type !== "log").sort(sortRecent);
  return `<section class="panel collection-page inbox-page span-2">${renderCollectionHeading("等待整理", items.length)}${renderActiveRecordFilter()}${renderListWithBulk(items, "目前没有待整理的记录")}</section>`;
}

function renderTodos() {
  const todos = baseVisibleEntries().filter(item => item.type === "todo").sort(sortSmart);
  const views = [
    { value: "open", label: "未开始", statuses: ["open", "paused"], empty: "没有未开始的待办" },
    { value: "doing", label: "进行中", statuses: ["doing"], empty: "没有进行中的待办" },
    { value: "done", label: "已完成", statuses: ["done", "solved"], empty: "完成的任务会留在这里" },
  ];
  const active = views.find(view => view.value === state.todoStatus) || views[0];
  const items = todos.filter(item => active.statuses.includes(item.status));
  return `<section class="panel collection-page todo-page span-2">
    <div class="collection-toolbar">
      <div class="workspace-tabs" role="tablist" aria-label="待办状态" data-ui-scroll="todo-tabs">
        ${views.map(view => {
          const selected = active.value === view.value;
          const count = todos.filter(item => view.statuses.includes(item.status)).length;
          return `<button type="button" class="workspace-tab ${selected ? "is-active" : ""}" data-todo-status="${view.value}" role="tab" aria-selected="${selected}" tabindex="${selected ? 0 : -1}" aria-controls="todoPane">${view.label}<span>${count}</span></button>`;
        }).join("")}
      </div>
      ${active.value === "done" ? `<button class="text-button" id="archiveDoneTodosButton">${icon("archive")}归档已完成</button>` : ""}
    </div>
    ${renderActiveRecordFilter()}<div id="todoPane" role="tabpanel" aria-label="${active.label}">${renderListWithBulk(items, active.empty)}</div>
  </section>`;
}

function renderIdeas() {
  const ideas = baseVisibleEntries().filter(item => item.type === "idea").sort(sortRecent);
  return `<section class="panel collection-page ideas-page span-2">${renderCollectionHeading("想法随记", ideas.length)}${renderActiveRecordFilter()}${renderListWithBulk(ideas, "还没有灵感记录")}</section>`;
}

function renderProblems() {
  const problems = baseVisibleEntries().filter(item => item.type === "problem").sort(sortSmart);
  const views = [{value:"active",label:"待解决"},{value:"solved",label:"已解决"},{value:"all",label:"全部"}];
  const active = views.some(view => view.value === state.problemStatus) ? state.problemStatus : "active";
  const matches = (item, value) => value === "all" || (value === "solved") === ["solved", "done"].includes(item.status);
  const items = problems.filter(item => matches(item, active));
  return `<section class="panel collection-page problems-page span-2">
    <div class="workspace-tabs" role="tablist" aria-label="问题状态">
      ${views.map(view => {
        const selected = active === view.value;
        const count = problems.filter(item => matches(item, view.value)).length;
        return `<button type="button" class="workspace-tab ${selected ? "is-active" : ""}" data-problem-status="${view.value}" role="tab" aria-selected="${selected}" tabindex="${selected ? 0 : -1}" aria-controls="problemPane">${view.label}<span>${count}</span></button>`;
      }).join("")}
    </div>
    ${renderActiveRecordFilter()}
    <div id="problemPane" role="tabpanel" aria-label="${views.find(view => view.value === active).label}">${renderListWithBulk(items, active === "solved" ? "还没有已解决的问题" : "没有待解决的问题")}</div>
  </section>`;
}

function renderReview() {
  const totals = state.stats?.totals || {};
  return `<div class="review-page span-2">
    <section class="panel review-overview"><div class="collection-heading"><h2>近 30 天活动</h2></div>
      <dl class="review-metrics">${[[totals.records,"记录"],[totals.completedTodos,"完成待办"],[totals.openProblems,"当前未解问题"],[totals.streak,"连续记录天数"]].map(([value,label]) => `<div><dt>${label}</dt><dd>${value || 0}</dd></div>`).join("")}</dl>
      <div class="review-trend"><div class="chart-legend"><span><i></i>全部记录</span><span><i></i>完成记录</span></div>${renderTrendChart(state.stats?.timeline || [], true)}</div>
    </section>
    <section class="panel review-reflection"><div class="collection-heading"><h2>回看与下一步</h2></div><div class="reflection-controls"><label><span class="sr-only">复盘范围</span><select id="reviewDays">${[[1,"今天"],[7,"近 7 天"],[14,"近 14 天"],[30,"近 30 天"]].map(([value,label]) => `<option value="${value}" ${Number(state.reviewDays || 7) === value ? "selected" : ""}>${label}</option>`).join("")}</select></label><button class="primary-button" id="runReviewButton">${icon("sparkles")}生成复盘</button></div>
      <div class="review-output">${state.aiReview ? renderReviewOutput(state.aiReview) : `<div class="reflection-empty">${icon("notebook")}<h3>尚无本次复盘</h3><p>选一个时间范围，生成进展和下一步摘要。</p></div>`}</div>
    </section>
  </div>`;
}

function renderSettings() {
  return `<div class="settings-page span-2">
    <section class="panel preference-section"><div class="collection-heading"><h2>常用偏好</h2></div>
      <div class="preference-fields"><label><span>默认首页</span><select id="settingDefaultView">${navItems.filter(([view]) => view !== "trash").map(([view,,label]) => `<option value="${view}" ${state.settings.defaultView === view ? "selected" : ""}>${label}</option>`).join("")}</select></label><label><span>每日复盘时间</span><input id="settingDailyReviewTime" type="time" value="${escapeAttribute(state.settings.dailyReviewTime || "22:30")}" /></label><label><span>提醒提前量 / 分钟</span><input id="settingNotificationLead" type="number" min="0" max="1440" step="5" value="${escapeAttribute(state.settings.notificationLeadMinutes || "0")}" /></label><label class="setting-check"><input id="settingCompactMode" type="checkbox" ${state.settings.compactMode === "true" ? "checked" : ""} /><span>使用更紧凑的列表间距</span></label></div>
      <div class="preference-footer"><button class="text-button" id="requestNotifyButton">${icon("bell")}开启浏览器通知</button><button class="primary-button" id="saveSettingsButton">保存偏好</button></div>
    </section>
    <section class="panel preference-section"><div class="collection-heading"><div><h2>数据与备份</h2><p>记录保存在本机，完整备份包含历史与附件</p></div><a class="ghost-button" href="/api/backup.zip" download>${icon("download")}完整 ZIP 备份</a></div>
      <details class="setting-disclosure" data-ui-key="settings-exchange"><summary>导出与数据交换</summary><div class="setting-disclosure-body"><div class="setting-transfer-row"><div><strong>JSON</strong><span>记录与日程本之间的数据交换</span></div><button class="ghost-button" id="exportButton">导出</button><label class="ghost-button" for="importFile">导入</label><input class="hidden" id="importFile" type="file" accept="application/json" /></div><div class="setting-transfer-row"><div><strong>ICS 日历</strong><span>与其他日历应用交换日程</span></div><button class="ghost-button" id="exportIcsButton">导出</button><label class="ghost-button" for="importIcsFile">导入</label><input class="hidden" id="importIcsFile" type="file" accept=".ics,text/calendar" /></div></div></details>
      <details class="setting-disclosure" data-ui-key="settings-restore"><summary>恢复备份与存储位置</summary><div class="setting-disclosure-body"><p class="settings-note">恢复会替换当前内容，执行前会展示确认信息并自动备份。</p><label class="ghost-button" for="restoreBackupFile">${icon("restore")}恢复 ZIP 备份</label><input class="hidden" id="restoreBackupFile" type="file" accept=".zip" /><p class="settings-note">数据库位置</p><span class="code-line">${escapeHtml(state.settings.databasePath || "")}</span></div></details>
    </section>
    <details class="panel preference-section settings-ai" data-ui-key="settings-ai"><summary><span><strong>AI 与智能助手</strong><small>${state.ai.configured ? "DeepSeek 已启用" : "当前使用本地规则"}</small></span><span class="connection-label ${state.ai.configured ? "connected" : ""}">${state.ai.configured ? "已配置" : "本地模式"}</span></summary><div class="setting-disclosure-body"><p class="settings-note">支持对话、思考模式、检索、联网搜索和文件分析。API key 仅保存在本机配置文件中。</p><p class="settings-note">当前模型：${escapeHtml(state.ai.model || "deepseek-chat")}</p><details class="setting-disclosure" data-ui-key="settings-ai-config"><summary>查看配置方式</summary><div class="setting-disclosure-body"><p class="settings-note">在项目的 .env.local 中设置，保存后重启日程本。</p><span class="code-line">DEEPSEEK_API_KEY=你的 key</span><span class="code-line">DEEPSEEK_MODEL=${escapeHtml(state.ai.model || "deepseek-chat")}</span></div></details></div></details>
    <details class="panel preference-section" data-ui-key="settings-shortcuts"><summary><span><strong>记录与快捷键</strong><small>输入、附件与研究资源</small></span></summary><div class="setting-disclosure-body"><div class="shortcut-row"><span>搜索记录</span><kbd>Ctrl K</kbd></div><div class="shortcut-row"><span>新建记录</span><kbd>Alt N</kbd></div><div class="shortcut-row"><span>保存快速记录</span><kbd>Ctrl Enter</kbd></div><p class="settings-note">内容支持 Markdown、公式和粘贴图片；编辑记录时可关联文件、实验目录、Git commit 与实验追踪链接。</p></div></details>
  </div>`;
}

function renderTrash() {
  const archived = state.entries.filter(item => item.archived).sort((a,b) => String(b.archived_at || b.updated_at).localeCompare(String(a.archived_at || a.updated_at)));
  return `<section class="panel collection-page trash-page span-2">${renderCollectionHeading("已归档", archived.length, "可随时恢复。彻底删除后无法撤销。", `<button class="text-button danger-text" id="emptyTrashButton" ${archived.length ? "" : "disabled"}>${icon("trash")}清空回收站</button>`)}<div class="record-list">${archived.length ? archived.map(trashRow).join("") : empty("回收站是空的")}</div></section>`;
}

function trashRow(entry) {
  return `<article class="entry-row trash-row" data-entry="${entry.id}"><div class="entry-main"><h3 class="entry-title"><span class="entry-title-text markdown-inline">${renderInlineMarkdownText(entry.title)}</span><span class="entry-type-label">${labels.type[entry.type]}</span></h3>${renderRecordPreview(entry)}<div class="entry-meta"><span>归档于 ${formatDateTime(entry.archived_at || entry.updated_at)}</span>${entry.project ? `<span>${renderInlineText(entry.project)}</span>` : ""}</div></div><div class="entry-actions"><button class="ghost-button" data-restore-entry="${entry.id}">${icon("restore")}恢复</button>${renderRecordMenu(entry, true)}</div></article>`;
}

function highlightRecordMatches(content, query) {
  const lower = query.toLowerCase();
  for (const block of content.querySelectorAll(".entry-title-text, .entry-meta, .entry-excerpt, .entry-content")) {
    if (block.closest(".record-details")) continue;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const matches = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.parentElement.closest("code,pre,svg,math,script,style") && node.data.toLowerCase().includes(lower)) matches.push(node);
    }
    for (const node of matches) {
      const mark = document.createElement("mark");
      const index = node.data.toLowerCase().indexOf(lower);
      mark.textContent = node.data.slice(index, index + query.length);
      node.replaceWith(node.data.slice(0, index), mark, node.data.slice(index + query.length));
    }
  }
}

function renderSearchResults() {
  const items = searchEntries();
  return `<section class="panel collection-page record-results span-2">
    <div class="collection-heading">
      <h2>搜索结果<span class="collection-count" role="status">${items.length} 条</span></h2>
      <button class="text-button" id="clearSearchButton">退出搜索${icon("x")}</button>
    </div>
    ${renderActiveRecordFilter()}${renderListWithBulk(items, state.activeFilter ? "未找到记录，试试移除筛选条件" : "未找到记录，试试更短的关键词")}
  </section>`;
}

function renderReviewOutput(review) {
  const block = (title, items) => items?.length ? `<strong>${title}</strong><ul>${items.map((item) => `<li>${renderInlineMarkdownText(item)}</li>`).join("")}</ul>` : "";
  return `
    <div class="markdown-body">${renderMarkdown(review.summary || "")}</div>
    ${block("亮点", review.highlights)}
    ${block("阻塞", review.blockers)}
    ${block("明日建议", review.tomorrow)}
    ${block("风险", review.risks)}
  `;
}

function entryRow(entry) {
  const done = ["done", "solved"].includes(entry.status);
  const selected = state.selectedEntries.has(entry.id);
  const actionLabel = done ? "重新打开" : ({ todo: "标为完成", problem: "标为已解决" }[entry.type] || "标为已处理");
  const aging = agingProblemDays(entry);
  const ownTypePage = state.view === "today" && !state.search.trim()
    ? {focus:"todo", ideas:"idea", problems:"problem"}[state.todaySection]
    : {todos:"todo", ideas:"idea", problems:"problem"}[state.view];
  const tags = entry.tags || [];
  const meta = [
    entry.priority && !["p2", "none"].includes(entry.priority) ? `<span class="entry-priority priority-${entry.priority}">${labels.priority[entry.priority]}</span>` : "",
    ["doing", "paused"].includes(entry.status) ? `<span class="entry-status status-${entry.status}">${labels.status[entry.status]}</span>` : "",
    aging >= 3 ? `<span class="aging-label">${icon("clock")}${aging} 天未更新</span>` : "",
    entry.project ? `<span>${renderInlineText(entry.project)}</span>` : "",
    entry.due_at ? `<span class="entry-due">${icon("calendar")}截止 ${formatDateTime(entry.due_at)}</span>` : "",
    entry.remind_at ? `<span>${icon("bell")}${formatDateTime(entry.remind_at)}</span>` : "",
    ...tags.slice(0,3).map(tag => `<span class="entry-tag">${renderTagText(tag)}</span>`),
    tags.length > 3 ? `<span title="${escapeAttribute(tags.join('、'))}">+${tags.length - 3} 个标签</span>` : "",
  ].filter(Boolean).join("");
  return `<article class="entry-row type-${entry.type} ${done ? "is-done" : ""} ${entry.status === "paused" ? "is-paused" : ""} ${selected ? "is-selected" : ""}" data-entry="${entry.id}">
    <div class="entry-state-actions">${state.selectedEntries.size ? `<button class="state-button select ${selected ? "selected" : ""}" data-select-entry="${entry.id}" aria-label="${selected ? "取消选择记录" : "选择记录"}">${selected ? icon("check") : ""}</button>` : ""}<button class="state-button ${done ? entry.status : ""}" data-toggle="${entry.id}" aria-label="${actionLabel}" title="${actionLabel}">${done ? icon("check") : ""}</button></div>
    <div class="entry-main"><h3 class="entry-title">${entry.pinned ? `<span class="entry-pinned" title="已置顶">${icon("pin")}</span>` : ""}<button class="entry-title-button" data-edit="${entry.id}"><span class="entry-title-text markdown-inline">${renderRecordTitle(entry.title)}</span></button>${ownTypePage !== entry.type ? `<span class="entry-type-label type-${entry.type}">${labels.type[entry.type]}</span>` : ""}</h3>${renderRecordPreview(entry)}${meta ? `<div class="entry-meta">${meta}</div>` : ""}</div>
    <div class="entry-actions">${renderRecordMenu(entry)}</div>
  </article>`;
}

function renderRecordTitle(title) {
  return renderInlineMarkdownText(title).replace(/<\/?a\b[^>]*>/gi, "").replace(/<img\b[^>]*>/gi, "[图片]");
}

function renderRecordPreview(entry) {
  const source = String(entry.content || "");
  const title = String(entry.title || "").trim();
  const lines = source.trim().split(/\r?\n/);
  const first = lines[0]?.replace(/^#{1,6}\s+/, "").trim();
  if (first === title) lines.shift();
  const body = lines.join("\n").trim();
  const resources = entry.resources || {};
  const resourceCount = [resources.files, resources.dirs, resources.trackers].reduce((n,list) => n + (Array.isArray(list) ? list.length : 0), resources.git ? 1 : 0);
  if (!body && !resourceCount) return "";
  const complex = body.length > 240 || lines.length > 4 || /!\[|<\w|```|\|.+\||\$\$/.test(body);
  const full = complex ? renderEntryContent(body) : "";
  const excerpt = body.replace(/```[\s\S]*?```/g, "[代码]")
    .replace(/\$\$[\s\S]*?\$\$/g, "[公式]")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "[图片]")
    .replace(/<[^>]*>/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^[#>*-]+\s*/gm, "")
    .replace(/\s+/g, " ").trim();
  const term = state.search.trim().toLowerCase();
  const match = term ? excerpt.toLowerCase().indexOf(term) : -1;
  const start = match > 148 ? match - 48 : 0;
  const preview = (start ? "…" : "") + excerpt.slice(start, start + 179) + (excerpt.length > start + 179 ? "…" : "");
  return `<div class="record-preview">${body ? complex ? `<p class="entry-excerpt">${escapeHtml(preview)}</p>` : renderEntryContent(body) : ""}${complex || resourceCount ? `<details class="record-details" data-ui-key="record-${escapeAttribute(entry.id)}"><summary>${complex ? "展开内容" : "关联资源"}${resourceCount ? ` · ${resourceCount} 项资源` : ""}</summary><div class="record-details-body">${full}${resourceCount ? renderResources(resources) : ""}</div></details>` : ""}</div>`;
}

function renderRecordMenu(entry, archived = false) {
  const selected = state.selectedEntries.has(entry.id);
  return `<details class="record-menu"><summary aria-label="记录更多操作" title="更多操作">${icon("more-horizontal")}</summary><div class="record-menu-items">
    ${archived ? `<button class="danger-text" data-hard-delete-entry="${entry.id}">${icon("trash")}彻底删除</button>` : `
      <button data-edit="${entry.id}">${icon("edit")}编辑记录</button>
      <button data-select-entry="${entry.id}">${icon("check")}${selected ? "取消选择" : "选择记录"}</button>
      <button data-pin-entry="${entry.id}">${icon("pin")}${entry.pinned ? "取消置顶" : "置顶"}</button>
      <button data-dismiss="${entry.id}">${icon("clock")}${entry.status === "paused" ? "恢复推进" : "暂缓"}</button>
      ${entry.type === "idea" ? `<button data-promote="${entry.id}">${icon("plus")}转为待办</button>` : ""}
      <button class="danger-text" data-delete-entry="${entry.id}">${icon("trash")}移入回收站</button>`}
  </div></details>`;
}

function renderCollectionHeading(title, count, hint = "", action = "") {
  return `<div class="collection-heading"><div><h2>${escapeHtml(title)}<span class="collection-count">${count}</span></h2>${hint ? `<p>${escapeHtml(hint)}</p>` : ""}</div>${action}</div>`;
}

function renderActiveRecordFilter() {
  if (!state.activeFilter) return "";
  const label = quickFilters[state.activeFilter]?.[1] || state.activeFilter;
  return `<div class="active-filter"><span>当前过滤：${escapeHtml(label)}</span><button class="text-button" data-clear-record-filter="true">${icon("x")}清除</button></div>`;
}

function timelineItem(entry) {
  return `
    <article class="timeline-item" data-entry="${entry.id}">
      <span class="timeline-time">${timeFromEntry(entry)}</span>
      <span class="timeline-node ${entry.type}"></span>
      <div>
        <h3 class="entry-title"><button class="entry-title-button" data-edit="${entry.id}"><span class="entry-title-text markdown-inline">${renderRecordTitle(entry.title)}</span></button></h3>
        ${renderRecordPreview(entry)}
      </div>
      <button class="chip-button" data-edit="${entry.id}">${labels.type[entry.type]}</button>
    </article>
  `;
}

function empty(text) {
  return `<div class="empty-state"><span class="empty-state-mark" aria-hidden="true">${icon("notebook")}</span><p>${escapeHtml(text)}</p></div>`;
}

function selectedActiveEntries() {
  return state.entries.filter((entry) => !entry.archived && state.selectedEntries.has(entry.id));
}

function renderBulkToolbar() {
  const selected = selectedActiveEntries();
  if (!selected.length) return "";
  return `
    <div class="bulk-toolbar">
      <strong>已选择 ${selected.length} 条</strong>
      <button class="ghost-button" data-clear-selection="true">${icon("x")}取消选择</button>
      <button class="danger-button" data-batch-archive="selected">${icon("archive")}归档所选</button>
    </div>
  `;
}

function renderListWithBulk(items, emptyText) {
  const key=[state.view,state.todoStatus,state.activeFilter,state.search,emptyText].join("|");
  state.listPages ||= {};
  const page=Math.min(state.listPages[key] || 0,Math.max(0,Math.ceil(items.length/100)-1));
  const visible=items.slice(page*100,(page+1)*100);
  const controls=items.length>100 ? `<div class="list-pagination"><button class="ghost-button" data-list-page="${escapeAttribute(key)}" data-list-direction="-1" ${page===0 ? "disabled" : ""}>上一页</button><span>${page+1} / ${Math.ceil(items.length/100)} 页 · 共 ${items.length} 条</span><button class="ghost-button" data-list-page="${escapeAttribute(key)}" data-list-direction="1" ${(page+1)*100>=items.length ? "disabled" : ""}>下一页</button></div>` : "";
  const grouped = ["inbox", "ideas"].includes(state.view) && !state.search.trim();
  let previousDate = "";
  const rows = visible.map(entry => {
    const date = (entry.created_at || entry.capture_date || "").slice(0, 10);
    let heading = "";
    if (grouped && date && previousDate !== date) {
      heading = `<h3 class="record-date">${date === today() ? "今天" : escapeHtml(formatDate(date, { year: "numeric", month: "short", day: "numeric" }))}</h3>`;
      previousDate = date;
    }
    return heading + entryRow(entry);
  }).join("");
  return `${renderBulkToolbar()}<div class="record-list">${items.length ? rows : empty(emptyText)}</div>${controls}`;
}

function typeColor(type) {
  return { todo: "#b55735", idea: "#ac7a36", problem: "#ac5649", log: "#537482" }[type] || "#8a929c";
}

function sortSmart(a, b) {
  const priority = { p1: 1, p2: 2, p3: 3, none: 4 };
  return (
    priority[a.priority] - priority[b.priority] ||
    String(a.due_at || a.remind_at || a.created_at).localeCompare(String(b.due_at || b.remind_at || b.created_at))
  );
}

function sortRecent(a, b) {
  return String(b.created_at).localeCompare(String(a.created_at));
}

function entryText(entry) {
  const resources = entry.resources || {};
  return [
    entry.title,
    entry.content,
    entry.project,
    ...(entry.tags || []),
    ...(resources.files || []),
    ...(resources.dirs || []),
    resources.git || "",
    ...(resources.trackers || []),
  ]
    .filter(Boolean)
    .join(" ");
}

function semanticTokens(value) {
  const text = String(value || "").toLowerCase();
  const tokens = new Set();
  const ascii = text.match(/[a-z0-9][a-z0-9._/-]{1,}/g) || [];
  ascii.forEach((token) => {
    tokens.add(token);
    if (token.length > 4) tokens.add(token.replace(/(?:ing|ed|es|s)$/i, ""));
  });
  const chinese = text.match(/[\u4e00-\u9fff]+/g) || [];
  chinese.forEach((chunk) => {
    if (chunk.length <= 2) {
      tokens.add(chunk);
      return;
    }
    for (let index = 0; index < chunk.length - 1; index += 1) {
      tokens.add(chunk.slice(index, index + 2));
    }
    for (let index = 0; index < chunk.length - 2; index += 1) {
      tokens.add(chunk.slice(index, index + 3));
    }
  });
  return tokens;
}

function tokenSimilarity(a, b) {
  return tokenOverlap(semanticTokens(a), semanticTokens(b));
}

function tokenOverlap(left, right) {
  if (!left.size || !right.size) return 0;
  let overlap = 0;
  left.forEach((token) => {
    if (right.has(token)) overlap += 1;
  });
  return overlap / Math.sqrt(left.size * right.size);
}

function similarEntriesFor(entry, limit = 4) {
  const base = entryText(entry);
  return state.entries
    .filter((item) => !item.archived && item.id !== entry.id)
    .map((item) => ({ item, score: tokenSimilarity(base, entryText(item)) }))
    .filter(({ score }) => score >= 0.1)
    .sort((a, b) => b.score - a.score || String(b.item.updated_at).localeCompare(String(a.item.updated_at)))
    .slice(0, limit);
}

function daysSinceDate(value) {
  const parsed = new Date(value || today());
  if (Number.isNaN(parsed.getTime())) return 0;
  return Math.floor((Date.now() - parsed.getTime()) / 86400000);
}

function agingProblemDays(entry) {
  if (entry.type !== "problem" || ["solved", "done", "paused"].includes(entry.status) || entry.archived) return 0;
  return daysSinceDate(entry.updated_at || entry.capture_date);
}

async function createCapture() {
  if (state.creating) return;
  const editor = $("#captureContent");
  const submit = $("#captureSubmit");
  const content = editor.value.trim();
  if (!content) {
    toast("先写一点内容。");
    editor.focus();
    return;
  }
  state.creating = true;
  editor.readOnly = true;
  submit.disabled = true;
  submit.textContent = "保存中…";
  try {
    state.captureRequestId ||= crypto.randomUUID();
    const payload = {
      requestId: state.captureRequestId,
      type: $("#captureType").value,
      priority: $("#capturePriority").value,
      project: $("#captureProject").value.trim(),
      tags: splitTags($("#captureTags").value),
      content,
      title: content.split(/\n/)[0].slice(0, 80),
      capture_date: state.selectedDate,
      due_at: $("#captureDue").value || null,
      remind_at: $("#captureRemind").value || null,
    };
    const created = await api("/api/entries", { method: "POST", body: JSON.stringify(payload) });
    if (!state.entries.some(entry => entry.id === created.id)) state.entries.unshift(created);
    for (const id of ["captureContent", "captureTags", "captureProject", "captureDue", "captureRemind"]) $(`#${id}`).value = "";
    $("#aiSuggestion").classList.add("hidden");
    localStorage.removeItem("daybookCaptureDraft");
    state.captureRequestId = "";
    render();
    toast("已保存记录");
    refreshStats().then(renderRail).catch(() => toast("记录已保存，统计暂未更新"));
  } finally {
    state.creating = false;
    editor.readOnly = false;
    submit.disabled = false;
    submit.innerHTML = `${icon("plus")}记录`;
  }
}

async function refreshStats() {
  state.stats = await api("/api/stats?days=30");
}

async function patchEntry(id, payload) {
  const updated = await api(`/api/entries/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
  state.entries = state.entries.map((item) => (item.id === id ? updated : item));
  await refreshStats();
  render();
}

async function toggleEntry(id) {
  const entry = state.entries.find((item) => item.id === id);
  if (!entry) return;
  let status = "done";
  if (entry.type === "problem") status = entry.status === "solved" ? "open" : "solved";
  else status = entry.status === "done" ? "open" : "done";
  await patchEntry(id, { status });
}

async function dismissEntry(id) {
  const entry = state.entries.find((item) => item.id === id);
  if (!entry) return;
  const status = entry.status === "paused" ? "open" : "paused";
  await patchEntry(id, { status });
  toast(status === "paused" ? "已打叉暂缓。" : "已取消暂缓。");
}

function setEditorMode(mode) {
  state.editorMode = ["write", "preview", "split"].includes(mode) ? mode : "split";
  const composer = $("#editComposer");
  if (composer) {
    composer.classList.remove("mode-write", "mode-preview", "mode-split");
    composer.classList.add(`mode-${state.editorMode}`);
  }
  $$("[data-editor-mode]").forEach((button) => {
    const active = button.dataset.editorMode === state.editorMode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

let previewTimer;
let lastPreview;
function updateWritingCount() {
  const value = $("#editContent").value;
  $("#writingCount").textContent = `${Array.from(value.replace(/\s/g, "")).length.toLocaleString("zh-CN")} 字符`;
}

function scheduleEditPreview() {
  clearTimeout(previewTimer);
  if (state.editorMode !== "write") previewTimer = setTimeout(renderEditPreview, 140);
}

function toggleWritingMode(active) {
  const dialog = $("#entryDialog");
  const button = $("#writingModeButton");
  dialog.classList.toggle("writing-mode", active);
  button.setAttribute("aria-pressed", String(active));
  button.innerHTML = active ? `${icon("collapse")}退出专注` : `${icon("expand")}专注写作`;
  if (!dialog.open) return;
  const title = $("#editTitle");
  autoResizeTextarea(title);
  if (active && state.editorMode === "preview") setEditorMode("write");
  const target = state.editorMode === "preview" ? button : $("#editContent");
  target.focus({ preventScroll: true });
  $(".dialog-body", dialog).scrollTop = 0;
}

$("#entryDialog").addEventListener("invalid", event => {
  if (event.target.closest(".dialog-grid, .resource-editor")) toggleWritingMode(false);
}, true);

$("#entryDialog").addEventListener("close", () => {
  clearTimeout(previewTimer);
  lastPreview = undefined;
  toggleWritingMode(false);
});
$("#editContent").addEventListener("compositionstart", () => clearTimeout(previewTimer));
$("#editContent").addEventListener("compositionend", scheduleEditPreview);

// Follow the writer through a long document. Scrolling the preview alone
// never moves the insertion point or scrolls the surrounding dialog.
function followEditorScroll() {
  if (state.editorMode !== "split") return;
  const editor = $("#editContent");
  const preview = $("#editPreview");
  const distance = editor.scrollHeight - editor.clientHeight;
  if (distance > 0) preview.scrollTop = (preview.scrollHeight - preview.clientHeight) * editor.scrollTop / distance;
}
$("#editContent").addEventListener("scroll", followEditorScroll);

function renderEditPreview() {
  clearTimeout(previewTimer);
  updateWritingCount();
  const preview = $("#editPreview");
  const text = $("#editContent").value;
  if (state.editorMode === "write" || text === lastPreview) return;
  lastPreview = text;
  preview.innerHTML = text.trim() ? renderEntryContent(text) : '<p class="preview-empty">正文会在此实时预览</p>';
  scheduleMathTypeset(preview);
  followEditorScroll();
}

function renderSimilarEntries(entry) {
  const target = $("#similarEntries");
  if (!target) return;
  const similar = similarEntriesFor(entry);
  target.innerHTML = similar.length
    ? similar
        .map(
          ({ item, score }) => `
            <button class="similar-item" type="button" data-edit="${item.id}">
              <strong>${renderInlineMarkdownText(item.title)}</strong>
              <span>${labels.type[item.type]} · ${(score * 100).toFixed(0)}% 相似 · ${item.capture_date}</span>
            </button>
          `,
        )
        .join("")
    : `<div class="empty-state">暂时没有明显相似记录</div>`;
}

function openEdit(id) {
  const entry = state.entries.find((item) => item.id === id);
  if (!entry) return;
  $("#dialogTitle").textContent = "编辑记录";
  state.editingId = id;
  $("#deleteEntryButton").disabled=false;
  $("#editTitle").value = entry.title;
  $("#editContent").value = entry.content;
  $("#editType").value = entry.type;
  $("#editStatus").value = entry.status;
  $("#editPriority").value = entry.priority;
  $("#editDate").value = entry.capture_date;
  $("#editDue").value = entry.due_at ? localInputTime(entry.due_at) : "";
  $("#editRemind").value = entry.remind_at ? localInputTime(entry.remind_at) : "";
  $("#editProject").value = entry.project || "";
  $("#editTags").value = (entry.tags || []).join(", ");
  resourcesToDialog(entry.resources || {});
  renderPickers();
  setEditorMode(state.editorMode);
  renderEditPreview();
  renderSimilarEntries(entry);
  if (!$("#entryDialog").open) $("#entryDialog").showModal();
  $("#entryDialog .dialog-body").scrollTop = 0;
  $("#editTitle").focus({ preventScroll: true });
  queueAutoResizeTextareas($("#entryDialog"));
}

async function saveEdit() {
  if (state.saving) return;
  state.saving=true;
  try {
  const id = state.editingId;
  const fields = {
    title: $("#editTitle").value.trim(),
    content: $("#editContent").value.trim(),
    type: $("#editType").value,
    status: $("#editStatus").value,
    priority: $("#editPriority").value,
    capture_date: $("#editDate").value,
    due_at: $("#editDue").value || null,
    remind_at: $("#editRemind").value || null,
    project: $("#editProject").value.trim(),
    tags: splitTags($("#editTags").value),
    resources: resourcesFromDialog(),
  };
  if (id) await patchEntry(id,fields);
  else {
    const created=await api("/api/entries",{method:"POST",body:JSON.stringify({...fields,requestId:state.newEntryRequestId})});
    state.entries.unshift(created); await refreshStats(); render();
  }
  $("#entryDialog").close();
  toast("已保存。");
  } catch(error) { toast("保存失败："+error.message); } finally { state.saving=false; }
}

async function deleteEntry(id, { hard = false } = {}) {
  if (!id) return;
  const entry = state.entries.find((item) => item.id === id);
  if (hard) {
    if (!confirm("彻底删除这条记录吗？这个操作不能撤销。")) return;
    await api(`/api/entries/${id}?hard=true`, { method: "DELETE" });
    state.entries = state.entries.filter((item) => item.id !== id);
    state.selectedEntries.delete(id);
    await refreshStats();
    render();
    toast("已彻底删除。");
    return;
  }
  const archived = await api(`/api/entries/${id}`, { method: "DELETE" });
  state.entries = state.entries.map((item) => (item.id === id ? archived : item));
  state.lastArchivedEntries = entry ? [entry] : [];
  state.selectedEntries.delete(id);
  await refreshStats();
  render();
  toast("已移入回收站。", {
    id: `restore-${id}`,
    label: "撤销",
    run: () => restoreEntry(id),
  });
}

async function archiveEditingEntry() {
  const id = state.editingId;
  if (!id) return;
  await deleteEntry(id);
  $("#entryDialog").close();
}

async function restoreEntry(id, { silent = false } = {}) {
  if (!id) return;
  const restored = await api(`/api/entries/${id}`, { method: "PATCH", body: JSON.stringify({ archived: false }) });
  state.entries = state.entries.map((item) => (item.id === id ? restored : item));
  await refreshStats();
  render();
  if (!silent) toast("已恢复。");
}

async function restoreMany(ids) {
  const restored = [];
  for (const id of ids) {
    const entry = await api(`/api/entries/${id}`, { method: "PATCH", body: JSON.stringify({ archived: false }) });
    restored.push(entry);
  }
  const byId = new Map(restored.map((entry) => [entry.id, entry]));
  state.entries = state.entries.map((entry) => byId.get(entry.id) || entry);
  await refreshStats();
  render();
  toast(`已恢复 ${restored.length} 条。`);
}

async function batchArchive(ids) {
  const cleaned = [...new Set(ids.filter(Boolean))];
  if (!cleaned.length) return;
  const result = await api("/api/entries/batch-archive", { method: "POST", body: JSON.stringify({ ids: cleaned }) });
  const updated = new Map((result.entries || []).map((entry) => [entry.id, entry]));
  state.lastArchivedEntries = state.entries.filter((entry) => updated.has(entry.id));
  state.entries = state.entries.map((entry) => updated.get(entry.id) || entry);
  cleaned.forEach((id) => state.selectedEntries.delete(id));
  await refreshStats();
  render();
  toast(`已归档 ${result.archived || 0} 条。`, {
    id: "restore-batch",
    label: "撤销",
    run: () => restoreMany((result.entries || []).map((entry) => entry.id)),
  });
}

async function archiveDoneTodos() {
  const ids = state.entries
    .filter((entry) => !entry.archived && entry.type === "todo" && entry.status === "done")
    .map((entry) => entry.id);
  if (!ids.length) {
    toast("没有已完成待办可归档。");
    return;
  }
  await batchArchive(ids);
}

async function emptyTrash() {
  const archived = state.entries.filter((entry) => entry.archived);
  if (!archived.length) return;
  if (!confirm(`彻底删除回收站中的 ${archived.length} 条记录吗？这个操作不能撤销。`)) return;
  for (const entry of archived) {
    await api(`/api/entries/${entry.id}?hard=true`, { method: "DELETE" });
  }
  state.entries = state.entries.filter((entry) => !entry.archived);
  await refreshStats();
  render();
  toast("回收站已清空。");
}

async function togglePin(id) {
  const entry = state.entries.find((item) => item.id === id);
  if (!entry) return;
  await patchEntry(id, { pinned: !entry.pinned });
}

async function promoteIdea(id) {
  const entry = state.entries.find((item) => item.id === id);
  if (!entry) return;
  const created = await api("/api/entries", {
    method: "POST",
    body: JSON.stringify({
      type: "todo",
      priority: entry.priority === "none" ? "p2" : entry.priority,
      project: entry.project,
      tags: entry.tags,
      title: `推进：${entry.title}`,
      content: `由灵感转化：${entry.content}`,
      capture_date: today(),
    }),
  });
  state.entries.unshift(created);
  await refreshStats();
  render();
  toast("已转成待办。");
}

async function runAiSuggest() {
  const content = $("#captureContent").value.trim();
  if (!content) {
    toast("先写下要解析的内容。");
    return;
  }
  $("#aiSuggestButton").disabled = true;
  try {
    const suggestion = await api("/api/ai/suggest", {
      method: "POST",
      body: JSON.stringify({ content, context: "用户是人工智能方向研究生，偏科研实验、论文阅读、代码实现和问题复盘。" }),
    });
    $("#captureType").value = suggestion.type || "todo";
    $("#capturePriority").value = suggestion.priority || "p2";
    $("#captureProject").value = suggestion.project || "";
    $("#captureTags").value = (suggestion.tags || []).join(", ");
    $("#captureDue").value = suggestion.due_at ? localInputTime(suggestion.due_at) : "";
    $("#captureRemind").value = suggestion.remind_at ? localInputTime(suggestion.remind_at) : "";
    renderPickers();
    queueAutoResizeTextareas($("#capturePanel"));
    $("#aiSuggestion").classList.remove("hidden");
    $("#aiSuggestion").classList.add("markdown-body");
    $("#aiSuggestion").innerHTML = renderMarkdown([
      `标题建议：${suggestion.title}`,
      suggestion.note ? `说明：${suggestion.note}` : "",
      suggestion.subtasks?.length ? `可拆分：${suggestion.subtasks.join("；")}` : "",
    ]
      .filter(Boolean)
      .join("\n"));
    scheduleMathTypeset($("#capturePanel"));
    toast("AI 已解析并填入字段。");
  } catch (error) {
    toast(error.message.includes("DEEPSEEK_API_KEY") ? "DeepSeek 未启用：当前可用本地规则解析，请在本地设置 DEEPSEEK_API_KEY 后升级。" : error.message);
  } finally {
    $("#aiSuggestButton").disabled = false;
  }
}

async function runAiReview() {
  const days = Number($("#reviewDays")?.value || 1);
  const button = $("#runReviewButton");
  if (button) button.disabled = true;
  try {
    state.aiReview = await api("/api/ai/review", {
      method: "POST",
      body: JSON.stringify({ date: state.selectedDate, days }),
    });
    renderContent();
  } catch (error) {
    toast(error.message.includes("DEEPSEEK_API_KEY") ? "DeepSeek 未启用：当前可用本地复盘，请在本地设置 DEEPSEEK_API_KEY 后升级。" : error.message);
  } finally {
    if (button) button.disabled = false;
  }
}

async function askAi() {
  const question = $("#aiQuestion").value.trim();
  if (!question) {
    toast("先输入问题。");
    return;
  }
  $("#aiAskButton").disabled = true;
  $("#aiAnswer").textContent = "正在检索并回答...";
  try {
    const result = await api("/api/ai/ask", { method: "POST", body: JSON.stringify({ question }) });
    $("#aiAnswer").classList.add("markdown-body");
    $("#aiAnswer").innerHTML = renderMarkdown(result.answer || "没有回答。");
    scheduleMathTypeset($("#aiAnswer"));
  } catch (error) {
    $("#aiAnswer").innerHTML = "";
    toast(error.message.includes("DEEPSEEK_API_KEY") ? "DeepSeek 未启用：当前可用本地检索，请在本地设置 DEEPSEEK_API_KEY 后升级。" : error.message);
  } finally {
    $("#aiAskButton").disabled = false;
  }
}

async function exportJson() {
  const data = await api("/api/export");
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `research-daybook-${today()}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function importJson(file) {
  if (!file) return;
  const text = await file.text();
  const payload = JSON.parse(text);
  const preview=await api("/api/import",{method:"POST",body:JSON.stringify({...payload,preview:true})});
  if (!await confirmImportPreview(preview)) return;
  const result = await api("/api/import", { method: "POST", body: JSON.stringify(payload) });
  toast(`已导入 ${result.imported || 0} 条记录。`);
  await loadAll();
}

async function exportIcs() {
  const response = await fetch("/api/calendar.ics");
  if (!response.ok) throw new Error(`导出失败：${response.status}`);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `research-daybook-${today()}.ics`;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function importIcs(file) {
  if (!file) return;
  const text = await file.text();
  const result = await api("/api/import-ics", { method: "POST", body: JSON.stringify({ text }) });
  toast(`已导入 ${result.imported || 0} 个日历事件。`);
  await loadAll();
}

async function saveSettings() {
  const payload = {
    defaultView: $("#settingDefaultView").value,
    dailyReviewTime: $("#settingDailyReviewTime").value || "22:30",
    notificationLeadMinutes: String(Math.max(0, Math.min(1440, Number($("#settingNotificationLead").value || 0)))),
    compactMode: $("#settingCompactMode").checked ? "true" : "false",
  };
  state.settings = await api("/api/settings", { method: "PATCH", body: JSON.stringify(payload) });
  render();
  toast("设置已保存。");
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

function insertAtCursor(textarea, text) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  textarea.value = `${textarea.value.slice(0, start)}${text}${textarea.value.slice(end)}`;
  const next = start + text.length;
  textarea.selectionStart = next;
  textarea.selectionEnd = next;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

async function uploadAsset(file) {
  const data = await fileToDataUrl(file);
  return api("/api/assets", {
    method: "POST",
    body: JSON.stringify({ filename: file.name || "pasted-image.png", mime: file.type || "image/png", data }),
  });
}

async function handleImagePaste(event) {
  const textarea = event.target;
  if (!(textarea instanceof HTMLTextAreaElement)) return;
  if (!["captureContent", "editContent"].includes(textarea.id)) return;
  const files = [...(event.clipboardData?.files || [])].filter((file) => file.type.startsWith("image/"));
  if (!files.length) return;
  event.preventDefault();
  for (const file of files) {
    const asset = await uploadAsset(file);
    const alt = (file.name || "pasted image").replace(/\.[^.]+$/, "");
    insertAtCursor(textarea, `\n![${alt}](${asset.url})\n`);
  }
  toast(files.length === 1 ? "图片已保存并插入。" : `已保存并插入 ${files.length} 张图片。`);
}

async function requestNotificationPermission() {
  if (!("Notification" in window)) {
    toast("当前浏览器不支持桌面通知。");
    return;
  }
  const permission = await Notification.requestPermission();
  toast(permission === "granted" ? "浏览器通知已开启。" : "浏览器通知未开启。");
}

async function checkReminders() {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const now = Date.now();
  const leadMs = Math.max(0, Number(state.settings.notificationLeadMinutes || 0)) * 60 * 1000;
  let reminderEntries;
  try { reminderEntries=(await api("/api/reminders?lead="+Math.round(leadMs/60000))).entries || []; } catch { return; }
  for (const entry of reminderEntries) {
    if (entry.archived || !entry.remind_at || ["done", "solved", "paused"].includes(entry.status)) continue;
    const remindAt = new Date(entry.remind_at).getTime();
    if (Number.isNaN(remindAt)) continue;
    const notifyAt = remindAt - leadMs;
    const key = `daybook:notified:${entry.id}:${entry.remind_at}:lead-${leadMs}`;
    if (notifyAt <= now && !localStorage.getItem(key)) {
      new Notification("Research Daybook", { body: `${entry.title}\n提醒时间：${formatDateTime(entry.remind_at)}` });
      localStorage.setItem(key, "1");
      toast(`提醒：${entry.title}`, { id: `open-${entry.id}`, label: "打开", run: () => openEdit(entry.id) });
    }
  }
}

function notifyIfAllowed(title, body) {
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification(title, { body });
  }
}

function checkDailyPrompts() {
  const date = today();
  const planKey = `daybook:daily-plan:${date}`;
  if (!["gpu", "groupGpu", "gpuFiles", "agent"].includes(state.view) && !localStorage.getItem(planKey)) {
    localStorage.setItem(planKey, "1");
    const openTodos = state.entries.filter((entry) => !entry.archived && entry.type === "todo" && !["done", "solved", "paused"].includes(entry.status));
    if (state.view !== "today") toast(`今日计划：还有 ${openTodos.length} 个开放待办。`, {
      id: "open-today",
      label: "查看今日",
      run: () => activateView("today"),
    });
    notifyIfAllowed("Research Daybook 今日计划", `还有 ${openTodos.length} 个开放待办。`);
  }

  const reviewTime = state.settings.dailyReviewTime || "22:30";
  const reviewKey = `daybook:daily-review:${date}:${reviewTime}`;
  const now = new Date();
  const [hour, minute] = reviewTime.split(":").map((part) => Number(part));
  if (Number.isFinite(hour) && Number.isFinite(minute)) {
    const target = new Date();
    target.setHours(hour, minute, 0, 0);
    if (now >= target && !localStorage.getItem(reviewKey)) {
      localStorage.setItem(reviewKey, "1");
      toast("到了每日复盘时间。", {
        id: "open-review",
        label: "生成复盘",
        run: async () => {
          await activateView("review");
          await runAiReview();
        },
      });
      notifyIfAllowed("Research Daybook 每日复盘", "可以回看今天做了什么、卡在哪里、明天先推什么。");
    }
  }
}

function applyTemplate() {
  const templates = [
    "今天完成：\n阻塞：\n明天第一件事：",
    "论文想法：\n可能方法：\n需要验证：",
    "问题：\n现象：\n已排除：\n下一步：",
  ];
  const textarea = $("#captureContent");
  const current = textarea.value.trim();
  textarea.value = current ? `${current}\n\n${templates[0]}` : templates[Math.floor(Math.random() * templates.length)];
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  textarea.focus();
}



async function allEntryPages() {
  const entries=[]; let offset=0;
  while (true) {
    const payload=await api("/api/entries?limit=1000&order=date&include_archived=true&offset="+offset);
    const rows=payload.entries || []; entries.push(...rows);
    if (rows.length<1000) break;
    offset+=rows.length;
  }
  return {entries};
}

function openNewEntry() {
  if (document.querySelector("dialog[open]")) return;
  $("#dialogTitle").textContent = "新建记录";
  state.editingId=null; state.newEntryRequestId=crypto.randomUUID();
  for (const id of ["editTitle","editContent","editDue","editRemind","editProject","editTags"]) $("#"+id).value="";
  $("#editType").value=defaultRecordType(); $("#editStatus").value="open"; $("#editPriority").value="p2"; $("#editDate").value=state.selectedDate;
  resourcesToDialog({}); $("#deleteEntryButton").disabled=true;
  renderPickers(); setEditorMode(state.editorMode); renderEditPreview();
  $("#similarEntries").innerHTML=""; $("#entryDialog").showModal(); $("#editTitle").focus();
  $("#entryDialog .dialog-body").scrollTop = 0;
  queueAutoResizeTextareas($("#entryDialog"));
}

async function restoreZip(file) {
  if (!file) return;
  const data=(await fileToDataUrl(file)).split(",")[1];
  const preview=await api("/api/backup/restore",{method:"POST",body:JSON.stringify({data,preview:true})});
  if (!confirm("恢复将用备份中的 "+preview.entries+" 条记录替换当前数据库，并恢复 "+preview.files+" 个文件；监控任务将暂停。当前内容会先自动备份。确认恢复？")) return;
  await api("/api/backup/restore",{method:"POST",body:JSON.stringify({data,preview:false,confirmed:true})});
  localStorage.removeItem("researchAgentConversationId"); state.agent.conversationId=""; state.agent.workspaceLoaded=false;
  await loadAll(); toast("完整备份已恢复，监控任务保持暂停。");
}

async function confirmImportPreview(preview) {
  const dialog=document.createElement("dialog");dialog.className="import-preview-dialog";
  const value=v=>JSON.stringify(v)?.slice(0,500) || "空";
  dialog.innerHTML=`<form method="dialog"><h2>确认 JSON 合并导入</h2><p>共 ${preview.entries} 条记录；${preview.existing} 条已有记录将更新；${preview.tasks} 个监控任务将暂停。</p><div class="import-conflicts">${(preview.conflicts || []).map(c=>`<details><summary>${escapeHtml(c.title)} · ${escapeHtml(c.id)}</summary>${Object.entries(c.changes || {}).map(([k,v])=>`<p><strong>${escapeHtml(k)}</strong><br/><del>${escapeHtml(value(v.before))}</del><br/><ins>${escapeHtml(value(v.after))}</ins></p>`).join("") || "内容相同，保留来源数据。"}</details>`).join("")}</div>${preview.conflictsTruncated ? "<p>只展示前 100 项冲突，剩余记录也将按文件更新。</p>" : ""}<footer><button class="ghost-button" value="cancel">取消</button><button class="primary-button" value="confirm">确认导入</button></footer></form>`;
  document.body.append(dialog);dialog.showModal();
  return await new Promise(resolve=>dialog.addEventListener("close",()=>{const confirmed=dialog.returnValue==="confirm";dialog.remove();resolve(confirmed);},{once:true}));
}
