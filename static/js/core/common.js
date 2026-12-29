const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  view: "today",
  entries: [],
  stats: null,
  settings: {},
  ai: { configured: false },
  agent: {
    status: null,
    conversationId: localStorage.getItem("researchAgentConversationId") || "",
    conversations: [],
    messages: [],
    tasks: [],
    events: [],
    loading: false,
    workspaceLoaded: false,
    sending: false,
    attachments: [],
    thinking: localStorage.getItem("agentThinking")==="true",
    requestId: "",
    hasMore: false,
    uploading: false,
    streamed: null,
    operationsOpen: false,
    error: "",
    poller: null,
    lastEventId: Number(localStorage.getItem("researchAgentLastEventId") || 0),
    draft: localStorage.getItem(`researchAgentDraft:${localStorage.getItem("researchAgentConversationId") || "new"}`) || "",
    renaming: false,
    renameValue: "",
  },
  selectedDate: today(),
  calendarMonth: monthStart(today()),
  search: "",
  activeFilter: "",
  editingId: null,
  selectedEntries: new Set(),
  lastArchivedEntries: [],
  editorMode: "split",
  todoStatus: localStorage.getItem("daybookTodoStatus") || "open",
  todaySection: localStorage.getItem("daybookTodaySection") || "focus",
  aiReview: null,
  gpu: {
    config: null,
    payload: null,
    filter: "all",
    account: "",
    port: "",
    loading: false,
    loadedOnce: false,
    timer: null,
    auto: true,
    interval: 20000,
    idleMemGiB: 2,
    idleUtil: 5,
    viewMode: localStorage.getItem("thuIeGpuViewMode") || "detail",
    sort: "index",
    search: "",
    history: [],
    idleNotify: localStorage.getItem("thuIeGpuIdleNotify") === "true",
    watchIndex: localStorage.getItem("thuIeGpuWatchIndex") || "",
    requestId: 0,
    lastIdleSignature: localStorage.getItem("thuIeGpuIdleSignature") || "",
    error: "",
  },
  groupGpu: {
    config: null,
    payload: null,
    loading: false,
    loadedOnce: false,
    error: "",
    timer: null,
    history: [],
    filter: "all", sort: "index", search: "",
    dense: localStorage.getItem("groupGpuDense") === "true",
    auto: localStorage.getItem("groupGpuAutoRefresh") !== "false",
  },
};

const LOCAL_MATHJAX_SRC = "/vendor/mathjax/tex-svg-full.js";
const initialHashHasView = Boolean(decodeURIComponent(location.hash.replace(/^#\/?/, "")));

const labels = {
  type: { todo: "待办", idea: "科研灵感", problem: "待解决问题", log: "今日记录" },
  status: { open: "未开始", doing: "进行中", done: "已完成", solved: "已解决", paused: "暂停" },
  priority: { p1: "P1 高", p2: "P2 中", p3: "P3 低", none: "无" },
};

const pickerOptions = {
  type: [
    { value: "todo", label: "待办", icon: "circle-check", tone: "todo" },
    { value: "idea", label: "科研灵感", icon: "lightbulb", tone: "idea" },
    { value: "problem", label: "待解决问题", icon: "triangle-alert", tone: "problem" },
    { value: "log", label: "今日记录", icon: "notebook", tone: "log" },
  ],
  priority: [
    { value: "p1", label: "P1 高", icon: "flag", tone: "p1" },
    { value: "p2", label: "P2 中", icon: "target", tone: "p2" },
    { value: "p3", label: "P3 低", icon: "clock", tone: "p3" },
    { value: "none", label: "无", icon: "minus", tone: "none" },
  ],
  status: [
    { value: "open", label: "未开始", icon: "radio", tone: "open" },
    { value: "doing", label: "进行中", icon: "target", tone: "doing" },
    { value: "paused", label: "暂停", icon: "x", tone: "paused" },
    { value: "done", label: "已完成", icon: "check", tone: "done" },
    { value: "solved", label: "已解决", icon: "circle-check", tone: "solved" },
  ],
};

const navItems = [
  ["today", "Today", "今日", "calendar-days"],
  ["agent", "Research Agent", "智能助手", "sparkles"],
  ["calendar", "Calendar", "日历", "calendar"],
  ["inbox", "Inbox", "收件箱", "inbox"],
  ["todos", "Todos", "待办", "circle-check"],
  ["ideas", "Ideas", "灵感", "lightbulb"],
  ["problems", "Problems", "问题池", "triangle-alert"],
  ["review", "Review", "复盘", "chart"],
  ["settings", "Settings", "设置", "settings"],
  ["trash", "Trash", "回收站", "trash"],
  ["groupGpu", "Group GPU", "Group GPU", "columns"],
  ["gpu", "THU IE GPU", "THU 工业工程系 GPU", "server"],
  ["gpuFiles", "Remote GPU Files", "远程文件", "folder"],
];

const initialHashView = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
if (navItems.some(([view]) => view === initialHashView)) {
  state.view = initialHashView;
}

const quickFilters = {
  "priority:p1": ["flag", "高优先级"],
  "due:today": ["clock", "今天到期"],
  "status:open": ["radio", "未完成"],
  "type:problem": ["triangle-alert", "未解决问题"],
  "type:idea": ["lightbulb", "近期灵感"],
  untagged: ["tag", "未加标签"],
};

// A 24-unit drawing grid keeps small controls and larger navigation marks aligned.
const icons = (() => {
  const tint = 'fill="currentColor" fill-opacity="var(--icon-wash, .12)"';
  const detail = 'stroke="var(--icon-detail, currentColor)"';
  const dot = (x, y, r = 1.2) =>
    `<circle cx="${x}" cy="${y}" r="${r}" fill="var(--icon-detail, currentColor)" stroke="none"/>`;
  const file = `<path d="M13.7 2.75H7A2.25 2.25 0 0 0 4.75 5v14A2.25 2.25 0 0 0 7 21.25h10A2.25 2.25 0 0 0 19.25 19V8.3Z"/><path d="M13.5 3v3.75c0 1 .75 1.75 1.75 1.75H19" ${tint}/>`;
  const folder = `<path d="M2.5 9V6.5a2.25 2.25 0 0 1 2.25-2.25h4.4c.65 0 1.1.2 1.55.65l1.8 1.85H19a2.5 2.5 0 0 1 2.5 2.5V11" ${tint}/><path d="M2.5 9.5h19v7.75a2.5 2.5 0 0 1-2.5 2.5H5a2.5 2.5 0 0 1-2.5-2.5Z"/>`;
  const tray = '<path d="M4 16v2.25c0 1.1.9 2 2 2h12a2 2 0 0 0 2-2V16"/>';
  return {
    // Journal, assistant and research navigation
    "calendar-days": `<path d="M2.5 16h19M6.75 20h10.5"/><path d="M6.75 16a5.25 5.25 0 0 1 10.5 0Z" ${detail} ${tint}/><path d="M12 3.25v3M4 7l2 2m14-2-2 2" ${detail}/>`,
    sparkles: `<path d="M10.25 3.25C11.35 9.6 13.4 11.8 19 13c-5.6 1.2-7.65 3.4-8.75 9-1.1-5.6-3.15-7.8-8.5-9 5.35-1.2 7.4-3.4 8.5-9.75Z" ${tint}/><path d="M18.75 1.5c.53 2.63 1.35 3.47 4 4-2.65.53-3.47 1.37-4 4-.53-2.63-1.35-3.47-4-4 2.65-.53 3.47-1.37 4-4Z" fill="var(--icon-detail, currentColor)" stroke="none"/>`,
    calendar: `<rect x="3" y="4.75" width="18" height="16.25" rx="2.75"/><path d="M7.5 2.75v4M16.5 2.75v4M3.25 10H20.5"/>${dot(8,14)}${dot(12,14)}${dot(16,14)}${dot(8,17.5)}${dot(12,17.5)}`,
    inbox: `<path d="m2.5 13 3-7.4A2 2 0 0 1 7.35 4.25h9.3a2 2 0 0 1 1.85 1.35l3 7.4"/><path d="M2.5 13h5.75a3.85 3.85 0 0 0 7.5 0h5.75v4.25A2.75 2.75 0 0 1 18.75 20H5.25a2.75 2.75 0 0 1-2.75-2.75Z" ${tint}/>`,
    "circle-check": `<circle cx="12" cy="12" r="9.25"/><path d="m7.75 12.2 2.9 2.9 5.95-6.2" ${detail} stroke-width="1.9"/>`,
    lightbulb: `<path d="M9 17.5c0-1.6-.6-2.35-1.85-3.6a6.75 6.75 0 1 1 9.7 0C15.6 15.15 15 15.9 15 17.5Z" ${tint}/><path d="m10 9 2 2 2-2m-2 2v6.25M10 21h4" ${detail}/>`,
    "triangle-alert": `<path d="M10.2 4.5a2.07 2.07 0 0 1 3.6 0l7.45 12.9a2 2 0 0 1-1.76 3.1H4.51a2 2 0 0 1-1.76-3.1Z"/><path d="M12 9v4.3" ${detail}/>${dot(12,16.6)}`,
    chart: `<path d="M3.5 4.25v13.5c0 1.1.9 2 2 2H21"/><path d="M8 15.5v-4m5 4V5m5 10.5V8.25" stroke-width="2.3" ${detail}/>`,
    notebook: `<path d="M12 6.25c-2.6-1.6-6.35-2.1-9.5-1.5V18c3.2-.6 6.9-.1 9.5 1.5 2.6-1.6 6.3-2.1 9.5-1.5V4.75c-3.15-.6-6.9-.1-9.5 1.5Zm0 0V19"/><path d="M6 9q1.45 0 2.5.4M6 12.5q1.45 0 2.5.4" ${detail}/>`,
    columns: `<rect x="3" y="4" width="18" height="16" rx="2.75"/><path d="M10.25 4.25v15.5" ${detail}/><path d="M10 4H5.75A2.75 2.75 0 0 0 3 6.75v10.5A2.75 2.75 0 0 0 5.75 20H10Z" stroke="none" ${tint}/><path d="M14 9h3.25M14 13h2"/>`,
    server: `<rect x="2.75" y="3.5" width="18.5" height="6.75" rx="2.25"/><rect x="2.75" y="13.75" width="18.5" height="6.75" rx="2.25"/>${dot(7,6.875)}${dot(7,17.125)}<path d="M13.5 6.875h3.75M13.5 17.125h3.75"/>`,
    folder,
    settings: `<path d="M3 7.25h3.5m5 0H21M3 16.75h9.5m5 0H21"/><g ${detail} ${tint}><circle cx="9" cy="7.25" r="2.75"/><circle cx="15" cy="16.75" r="2.75"/></g>`,
    trash: `<path d="M3 6.25h18M8.5 6V4.75c0-1.1.9-2 2-2h3a2 2 0 0 1 2 2V6M5 6.5l1 12.35a2.5 2.5 0 0 0 2.5 2.4h7a2.5 2.5 0 0 0 2.5-2.4L19 6.5"/><path d="m9.5 10.25.35 7m4.65-7-.35 7" ${detail}/>`,

    // Filters, metadata and record actions
    home: `<path d="m2.5 10.25 8-6.25a2.4 2.4 0 0 1 3 0l8 6.25M5 8.5v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-10"/><path d="M9.5 20.25V15a2.5 2.5 0 0 1 5 0v5.25" ${tint}/>`,
    activity: `<path d="M2 12h4.5l2.75-8 5.25 16 3-8H22"/>`,
    user: `<circle cx="12" cy="7.5" r="4.5" ${tint}/><path d="M4 20.5a8.65 8.65 0 0 1 16 0"/>`,
    search: `<circle cx="10.5" cy="10.5" r="7.25"/><path d="m15.75 15.75 5 5" stroke-width="2"/>`,
    bell: `<path d="M12 2v1.75M6 10a6 6 0 0 1 12 0c0 2.6.8 4.15 2 5.9.55.8.05 1.85-.85 1.85H4.85c-.9 0-1.4-1.05-.85-1.85C5.2 14.15 6 12.6 6 10Z"/><path d="M9.75 20.75a3.15 3.15 0 0 0 4.5 0" ${detail}/>`,
    flag: `<path d="M5 21.5V4"/><path d="M5 4c5.5-4 9 3 15-.5l-2 5 2 5c-6 3.5-9.5-3.5-15 .5Z" ${tint}/>`,
    clock: `<circle cx="12" cy="12" r="9.25"/><path d="M12 6.75V12l3.75 2.5" ${detail}/>`,
    radio: `<circle cx="12" cy="12" r="8.5"/>${dot(12,12,3.25)}`,
    tag: `<path d="M4.75 3.25h6.65a2 2 0 0 1 1.41.58l7.35 7.35a2.1 2.1 0 0 1 0 3l-6 6a2.1 2.1 0 0 1-3 0l-7.33-7.35a2 2 0 0 1-.58-1.41V4.75a1.5 1.5 0 0 1 1.5-1.5Z"/>${dot(8,8,1.55)}`,
    pin: `<path d="m14 2.75 7.25 7.25m-8.75 9.25L4.75 11.5l5.5-1.75 5-5.5 4.5 4.5-5.5 5Z" ${tint}/><path d="m8.5 15.5-5.25 5.25"/>`,
    template: `<rect x="3" y="3.5" width="18" height="17" rx="2.5"/><path d="M3.25 9.25h17.5M10 9.5v10.75"/><path d="M3.75 8.75V6a1.75 1.75 0 0 1 1.75-1.75h13A1.75 1.75 0 0 1 20.25 6v2.75Z" stroke="none" ${tint}/>`,
    edit: `<path d="m4.5 15.5 11.7-11.7a2.88 2.88 0 0 1 4 4L8.5 19.5l-5.5 1.5ZM14 6l4 4M4.75 15.5l3.75 3.75"/><path d="M13 20.75h7.5" ${detail}/>`,
    archive: `<rect x="2.5" y="3.5" width="19" height="5" rx="1.5" ${tint}/><path d="M4.5 8.5V18a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5V8.5M9.5 13h5"/>`,
    shield: `<path d="M12 2.5c2.5 1.6 5.2 2.7 8 3.25v5.1c0 4.9-3.1 8.8-8 10.65-4.9-1.85-8-5.75-8-10.65v-5.1c2.8-.55 5.5-1.65 8-3.25Z"/><path d="m8.75 12 2.1 2.1 4.65-4.6" ${detail}/>`,
    target: `<circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="5.25"/>${dot(12,12,1.75)}`,
    undo: `<path d="M8.75 4.25 3 10l5.75 5.75M3.5 10h11.75a5.25 5.25 0 0 1 0 10.5H12"/>`,
    restore: `<path d="M3.25 9A9 9 0 1 1 4 16M3.25 3.75V9H8.5"/><path d="M12 7.25v5l3.25 2.25" ${detail}/>`,

    // Directional and toolbar marks
    "more-horizontal": `${dot(5,12,1.6)}${dot(12,12,1.6)}${dot(19,12,1.6)}`,
    plus: '<path d="M12 4.5v15M4.5 12h15"/>',
    minus: '<path d="M4.5 12h15"/>',
    check: '<path d="m4.5 12.25 4.75 4.8 10.25-10.3" stroke-width="2.1"/>',
    x: '<path d="m5.75 5.75 12.5 12.5m0-12.5-12.5 12.5"/>',
    "chevron-left": '<path d="m14.75 5.5-6.5 6.5 6.5 6.5"/>',
    "chevron-right": '<path d="m9.25 5.5 6.5 6.5-6.5 6.5"/>',
    "chevron-down": '<path d="m5.5 9.25 6.5 6.5 6.5-6.5"/>',
    "arrow-up": '<path d="M12 20V4M5.5 10.5 12 4l6.5 6.5" stroke-width="2"/>',
    refresh: '<path d="M3.25 10a9 9 0 0 1 15.2-4.25l2.3 2.5M15.5 8.25h5.25V3M20.75 14a9 9 0 0 1-15.2 4.25l-2.3-2.5M8.5 15.75H3.25V21"/>',
    list: `<path d="M8.5 5.75h12M8.5 12h12M8.5 18.25h12"/>${dot(4,5.75,1.3)}${dot(4,12,1.3)}${dot(4,18.25,1.3)}`,

    // Remote files and editing
    drive: `<path d="m2.75 13.75 2.5-8a2.25 2.25 0 0 1 2.15-1.5h9.2c1 0 1.8.55 2.15 1.5l2.5 8"/><rect x="2.5" y="12" width="19" height="7.75" rx="2.5" ${tint}/>${dot(7,16)}${dot(10.75,16)}`,
    download: `${tray}<path d="M12 3v12M7.5 10.5 12 15l4.5-4.5" ${detail}/>`,
    upload: `${tray}<path d="M12 15V3M7.5 7.5 12 3l4.5 4.5" ${detail}/>`,
    file: `${file}<path d="M8.75 12.5h6.5M8.75 16.5h4.5"/>`,
    "file-plus": `${file}<path d="M12 11.75v6m-3-3h6" ${detail}/>`,
    "folder-plus": `${folder}<path d="M12 12.5V17m-2.25-2.25h4.5" ${detail}/>`,
    expand: `<path d="M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5"/>`,
    collapse: `<rect x="3" y="3" width="13.5" height="13.5" rx="2.25"/><path d="M7 9.75h5.5M8 21h10.5a2.5 2.5 0 0 0 2.5-2.5V8"/>`,
    scissors: `<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="m8.25 8 12.5 11.25M8.25 16 20.75 4.75"/>`,
    copy: `<path d="M4.75 15.75A2.25 2.25 0 0 1 2.75 13.5V5A2.25 2.25 0 0 1 5 2.75h8.5A2.25 2.25 0 0 1 15.75 5"/><rect x="8" y="8" width="13.25" height="13.25" rx="2.5" ${tint}/>`,
    clipboard: `<rect x="8.5" y="2.5" width="7" height="4.5" rx="1.65" ${tint}/><path d="M8 4.75H7A2.25 2.25 0 0 0 4.75 7v12A2.25 2.25 0 0 0 7 21.25h10A2.25 2.25 0 0 0 19.25 19V7A2.25 2.25 0 0 0 17 4.75h-1M9 11.75h6M9 16h4"/>`,
    link: '<path d="m9 15 6-6m-4.25-1.5 3-3a4.25 4.25 0 0 1 6 6l-3 3m-3.5 3-3 3a4.25 4.25 0 0 1-6-6l3-3"/>',
    image: `<rect x="2.75" y="4.25" width="18.5" height="15.5" rx="2.5"/>${dot(8,9.5,1.8)}<path d="m5 19.5 8.25-8a2 2 0 0 1 2.75 0l5 4.75"/>`,
    code: `<path d="m6.75 7.75-4.5 4.25 4.5 4.25m10.5-8.5 4.5 4.25-4.5 4.25"/><path d="m14 4-4 16" ${detail}/>`,
    eye: `<path d="M1.75 12C4.5 7.5 8 5.25 12 5.25S19.5 7.5 22.25 12C19.5 16.5 16 18.75 12 18.75S4.5 16.5 1.75 12Z"/><circle cx="12" cy="12" r="3" ${tint}/>`,
  };
})();

function icon(name) {
  const key = typeof name === "string" && Object.hasOwn(icons, name) ? name : "radio";
  return `<span class="icon" data-icon="${key}" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false">${icons[key]}</svg></span>`;
}

function autoResizeTextarea(textarea) {
  if (!(textarea instanceof HTMLTextAreaElement) || textarea.closest(".rf-code-stack, .xterm")) return;
  // The long-form editor uses a fixed reading viewport. Resizing it on every
  // character would move the caret and the surrounding form while typing.
  if (textarea.id === "editContent" || !textarea.getClientRects().length) return;
  const computed = getComputedStyle(textarea);
  const maxHeight = parseFloat(computed.maxHeight) || Infinity;
  const border = parseFloat(computed.borderTopWidth) + parseFloat(computed.borderBottomWidth);
  const scroll = textarea.scrollTop;
  textarea.style.height = "0";
  const height = Math.ceil(textarea.scrollHeight + border);
  textarea.style.height = `${Math.min(height, maxHeight)}px`;
  textarea.style.overflowY = height > maxHeight ? "auto" : "hidden";
  if (scroll) textarea.scrollTop = scroll;
}

function autoResizeTextareas(root = document) {
  $$("textarea", root).forEach(autoResizeTextarea);
}

function queueAutoResizeTextareas(root = document) {
  requestAnimationFrame(() => autoResizeTextareas(root));
}

function viewFromHash() {
  const value = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
  return navItems.some(([view]) => view === value) ? value : "";
}

async function activateView(view, updateHash = true) {
  if (!navItems.some(([item]) => item === view)) return;
  state.view = view;
  if (updateHash && location.hash !== `#${view}`) {
    history.replaceState(null, "", `#${view}`);
  }
  render();
  if (state.view === "groupGpu") await ensureGroupGpuView();
  else resetGroupGpuTimer();
  if (state.view === "gpu") {
    await ensureGpuView();
  } else {
    resetGpuTimer();
  }
  if (state.view === "agent") await ensureAgentView();
}

function today() {
  return ymd(new Date());
}

function ymd(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function monthStart(iso) {
  const [year, month] = iso.split("-").map(Number);
  return new Date(year, month - 1, 1);
}

function startOfCalendarGrid(date) {
  const first = new Date(date.getFullYear(), date.getMonth(), 1);
  const day = first.getDay() || 7;
  first.setDate(first.getDate() - day + 1);
  return first;
}

function formatDate(iso, options = {}) {
  if (!iso) return "";
  const date = new Date(`${iso.slice(0, 10)}T00:00:00`);
  return new Intl.DateTimeFormat("zh-CN", options).format(date);
}

function formatDateTime(value) {
  if (!value) return "-";
  const date=new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("zh-CN",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false});
}
function localInputTime(value) {
  if (!value) return "";
  const date=new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return ymd(date)+"T"+String(date.getHours()).padStart(2,"0")+":"+String(date.getMinutes()).padStart(2,"0");
}
function timeFromEntry(entry) {
  const value = entry.due_at || entry.remind_at || entry.created_at;
  if (!value) return "全天";
  const match = String(value).match(/T(\d{2}:\d{2})/);
  return match ? match[1] : "全天";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replaceAll("`", "&#96;");
}

