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

const icons = {
  home: `<path d="m3 10 9-7 9 7v10H3V10Zm6 10v-7h6v7"/>`,
  drive: `<path d="m3 13 3-9h12l3 9"/><rect x="2.5" y="12" width="19" height="8" rx="2"/><path d="M6 16h.1M10 16h.1"/>`,
  "more-horizontal": `<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>`,
  "calendar-days": `<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/>`,
  calendar: `<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 11h18"/>`,
  inbox: `<path d="M4 4h16l-2 12H6L4 4Z"/><path d="M8 16a4 4 0 0 0 8 0"/>`,
  "circle-check": `<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/>`,
  lightbulb: `<path d="M9 18h6"/><path d="M10 22h4"/><path d="M8 14a6 6 0 1 1 8 0c-.8.7-1.2 1.6-1.2 2.6H9.2c0-1-.4-1.9-1.2-2.6Z"/>`,
  "triangle-alert": `<path d="M12 3 2.5 20h19L12 3Z"/><path d="M12 9v5M12 17h.01"/>`,
  chart: `<path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/>`,
  settings: `<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.8 1.8 0 0 0 .36 1.98l.05.05a2 2 0 1 1-2.83 2.83l-.05-.05A1.8 1.8 0 0 0 15 19.4a1.8 1.8 0 0 0-1 .6 1.8 1.8 0 0 0-.4 1.1V21a2 2 0 1 1-4 0v-.07A1.8 1.8 0 0 0 8.6 19.4a1.8 1.8 0 0 0-1.98.36l-.05.05a2 2 0 1 1-2.83-2.83l.05-.05A1.8 1.8 0 0 0 4.6 15a1.8 1.8 0 0 0-.6-1 1.8 1.8 0 0 0-1.1-.4H3a2 2 0 1 1 0-4h.07A1.8 1.8 0 0 0 4.6 8.6a1.8 1.8 0 0 0-.36-1.98l-.05-.05a2 2 0 1 1 2.83-2.83l.05.05A1.8 1.8 0 0 0 9 4.6a1.8 1.8 0 0 0 1-.6 1.8 1.8 0 0 0 .4-1.1V3a2 2 0 1 1 4 0v.07A1.8 1.8 0 0 0 15.4 4.6a1.8 1.8 0 0 0 1.98-.36l.05-.05a2 2 0 1 1 2.83 2.83l-.05.05A1.8 1.8 0 0 0 19.4 9c.2.4.5.7.9 1h.7a2 2 0 1 1 0 4h-.07a1.8 1.8 0 0 0-1.53 1Z"/>`,
  server: `<rect x="4" y="4" width="16" height="6" rx="2"/><rect x="4" y="14" width="16" height="6" rx="2"/><path d="M8 7h.01M8 17h.01M12 7h4M12 17h4"/>`,
  activity: `<path d="M3 12h4l2.4-7 4.2 14 2.4-7h5"/><circle cx="12" cy="12" r="9"/>`,
  user: `<path d="M19 21a7 7 0 0 0-14 0"/><circle cx="12" cy="8" r="4"/>`,
  search: `<circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/>`,
  bell: `<path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/>`,
  plus: `<path d="M12 5v14M5 12h14"/>`,
  "chevron-left": `<path d="m15 18-6-6 6-6"/>`,
  "chevron-right": `<path d="m9 18 6-6-6-6"/>`,
  refresh: `<path d="M21 12a9 9 0 0 1-15.5 6.3L3 16"/><path d="M3 21v-5h5"/><path d="M3 12A9 9 0 0 1 18.5 5.7L21 8"/><path d="M21 3v5h-5"/>`,
  sparkles: `<path d="M12 3 9.6 8.7 4 11l5.6 2.3L12 19l2.4-5.7L20 11l-5.6-2.3L12 3Z"/><path d="M5 3v4M3 5h4M19 17v4M17 19h4"/>`,
  template: `<path d="M4 4h16v16H4z"/><path d="M4 9h16M9 4v16"/>`,
  edit: `<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z"/>`,
  archive: `<path d="M21 8v13H3V8"/><path d="M1 3h22v5H1z"/><path d="M10 12h4"/>`,
  check: `<path d="m5 12 4 4L19 6"/>`,
  x: `<path d="M18 6 6 18M6 6l12 12"/>`,
  flag: `<path d="M5 21V4h11l-1 4 1 4H5"/>`,
  clock: `<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>`,
  radio: `<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>`,
  tag: `<path d="M20 12 12 20 4 12V4h8l8 8Z"/><path d="M8 8h.01"/>`,
  pin: `<path d="m14 4 6 6-4 1-4 8-2-2 4-8 1-5Z"/><path d="m5 19 5-5"/>`,
  download: `<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>`,
  shield: `<path d="M12 3 20 6v5c0 5.2-3.3 8.5-8 10-4.7-1.5-8-4.8-8-10V6l8-3Z"/><path d="m9 12 2 2 4-5"/>`,
  "arrow-up": `<path d="M12 19V5"/><path d="m6 11 6-6 6 6"/>`,
  upload: `<path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M5 21h14"/>`,
  trash: `<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 15H6L5 6"/><path d="M10 11v6M14 11v6"/>`,
  notebook: `<path d="M6 3h12a2 2 0 0 1 2 2v16H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M8 3v18M11 8h5M11 12h5"/>`,
  target: `<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>`,
  minus: `<path d="M5 12h14"/>`,
  undo: `<path d="M3 7v6h6"/><path d="M21 17a8 8 0 0 0-13.7-5.7L3 15"/>`,
  restore: `<path d="M3 7h18"/><path d="M5 7l1 14h12l1-14"/><path d="M10 12h4"/><path d="M12 10v4"/>`,
  folder: `<path d="M3 6h6l2 2h10v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>`,
  file: `<path d="M6 3h8l4 4v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M14 3v5h5M8 12h6M8 16h6"/>`,
  "file-plus": `<path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-7-6Z"/><path d="M13 3v6h7M12 12v6m-3-3h6"/>`,
  "folder-plus": `<path d="M3 6h6l2 2h10v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M12 11v6m-3-3h6"/>`,
  collapse: `<rect x="4" y="4" width="13" height="13" rx="2"/><path d="M8 10.5h5M9 21h10a2 2 0 0 0 2-2V9"/>`,
  scissors: `<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="m8 8 12 12M8 16l12-12"/>`,
  copy: `<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2"/>`,
  clipboard: `<rect x="5" y="5" width="14" height="16" rx="2"/><rect x="8" y="3" width="8" height="4" rx="1"/><path d="M9 12h6m-6 4h6"/>`,
  "chevron-down": `<path d="m6 9 6 6 6-6"/>`,
  link: `<path d="M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1"/><path d="M14 11a5 5 0 0 0-7.1-.1l-2 2A5 5 0 0 0 12 20l1.1-1.1"/>`,
  image: `<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10.5" r="1.5"/><path d="m21 16-5-5L5 19"/>`,
  code: `<path d="m8 9-4 3 4 3"/><path d="m16 9 4 3-4 3"/><path d="m14 5-4 14"/>`,
  eye: `<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="3"/>`,
  columns: `<rect x="3" y="4" width="8" height="16" rx="1"/><rect x="13" y="4" width="8" height="16" rx="1"/>`,
  list: `<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>`,
};

function icon(name) {
  return `<span class="icon" aria-hidden="true"><svg viewBox="0 0 24 24">${icons[name] || icons.radio}</svg></span>`;
}

function autoResizeTextarea(textarea) {
  if (!(textarea instanceof HTMLTextAreaElement) || textarea.closest(".rf-code-stack, .xterm")) return;
  const computed = window.getComputedStyle(textarea);
  const maxHeight = Number.parseFloat(computed.maxHeight);
  textarea.style.height = "auto";
  const nextHeight = Math.ceil(textarea.scrollHeight);
  const capped = Number.isFinite(maxHeight) && maxHeight > 0 ? Math.min(nextHeight, maxHeight) : nextHeight;
  textarea.style.height = `${capped}px`;
  textarea.style.overflowY = Number.isFinite(maxHeight) && nextHeight > maxHeight ? "auto" : "hidden";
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

