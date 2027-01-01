/* Remote GPU file explorer. Credentials and SFTP handles stay on the local server. */
(() => {
  const API = "/api/ie-files";
  const PAGE_SIZE = 80;
  const sortNames = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
  const dateFormat = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const h = escapeHtml;
  const attr = escapeAttribute;
  const leaf = path => path.split("/").at(-1);
  const parent = path => path.split("/").slice(0, -1).join("/");
  const typeLabel = kind => ({ directory: "文件夹", file: "文件", link: "符号链接" })[kind] || "特殊文件";

  let explorer;
  let monitorSelection;
  let menu;

  const button = (action, label, symbol, extra = "", className = "rf-button") =>
    `<button type="button" class="${className}" data-rf-action="${action}" ${extra}>${typeof symbol === "object" ? daybookFileTypes.glyph(symbol.name,symbol.kind) : symbol ? icon(symbol) : ""}${h(label)}</button>`;
  const time = value => value == null ? "—" : dateFormat.format(new Date(typeof value === "number" ? value * 1000 : value));
  function fileSize(bytes) {
    if (bytes == null) return "—";
    if (bytes < 1024) return `${bytes} B`;
    const order = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / 1024 ** order).toLocaleString("en-US", { maximumFractionDigits: 1 })} ${["B", "KiB", "MiB", "GiB", "TiB"][order]}`;
  }

  function closeMenu(refocus = false) {
    if (!menu) return;
    const { node, trigger } = menu;
    node.remove();
    trigger.setAttribute("aria-expanded", "false");
    menu = null;
    if (refocus && trigger.isConnected) trigger.focus({ preventScroll: true });
  }

  function openFileNavigation(trigger) {
    const dialog = document.createElement("dialog");
    dialog.className = "file-navigation";
    dialog.setAttribute("aria-labelledby", "fileNavigationTitle");
    dialog.innerHTML = `<header><h2 id="fileNavigationTitle">切换栏目</h2><button type="button" class="icon-button" aria-label="关闭栏目">${icon("x")}</button></header><nav aria-label="日程本栏目"></nav>`;
    dialog.querySelector("nav").append(...[...document.querySelector("#nav").children].map(group => group.cloneNode(true)));
    document.body.append(dialog);
    trigger.setAttribute("aria-expanded", "true");
    dialog.addEventListener("click", event => {
      if (event.target.closest("button")) dialog.close();
      else if (event.target === dialog) {
        const r = dialog.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
      }
    });
    dialog.addEventListener("close", () => {
      trigger.setAttribute("aria-expanded", "false");
      dialog.remove();
      if (trigger.isConnected) trigger.focus({preventScroll:true});
    }, { once: true });
    dialog.showModal();
    dialog.querySelector('[aria-current="page"]')?.focus();
  }

  class Explorer {
    constructor(content) {
      this.account = "";
      this.port = "";
      this.locations = [];
      this.remoteRoot = "";
      this.path = "";
      this.mode = "files";
      this.query = "";
      this.page = 0;
      this.order = { key: "name", asc: true };
      this.hidden = localStorage.getItem("ieFilesHidden") === "true";
      this.cache = new Map();
      this.expanded = new Set([""]);
      this.expanding = new Map();
      this.parentReads = new Map();
      this.targetVersion = 0;
      this.root = document.createElement("section");
      this.root.className = "rf-shell span-2";
      this.root.setAttribute("aria-label", "远程文件管理");
      this.root.innerHTML = `
        <div class="rf-commandbar"><button type="button" class="rf-open-nav" aria-haspopup="dialog" aria-expanded="false" title="切换日程本栏目">${icon("list")}<span>栏目</span></button><div class="rf-connection"></div></div>
        <div class="rf-storage">
          <span>存储位置</span>
          <div class="rf-roots" role="group" aria-label="选择存储位置"></div>
          ${button("roots-refresh", "", "refresh", 'aria-label="重新检测存储位置" title="重新检测存储位置"', "rf-icon-button")}
        </div>
        <div class="rf-delete-jobs" role="region" aria-label="远程删除进度" hidden></div>
        <div class="rf-workspace">
          <details id="ieFileTree" class="rf-tree" ${matchMedia("(min-width: 980px)").matches ? "open" : ""}>
            <summary>${icon("folder")}<span>目录</span>${icon("chevron-down")}</summary>
            <div class="rf-tree-tools" role="group" aria-label="目录树快捷操作">
              ${button("tree-touch", "", "file-plus", 'aria-label="目录树新建文件" title="新建文件"', "rf-icon-button")}
              ${button("tree-mkdir", "", "folder-plus", 'aria-label="目录树新建文件夹" title="新建文件夹"', "rf-icon-button")}
              ${button("tree-refresh", "", "refresh", 'aria-label="刷新目录树" title="刷新目录树"', "rf-icon-button")}
              ${button("tree-collapse", "", "collapse", 'aria-label="折叠所有文件夹" title="折叠所有文件夹"', "rf-icon-button")}
            </div>
            <div class="rf-tree-body" aria-label="文件夹导航"></div>
            <div class="rf-tree-footer"></div>
          </details>
          <div class="pane-divider pane-divider-tree" tabindex="0" role="separator" aria-label="目录树宽度" aria-orientation="vertical" aria-controls="ieFileTree" title="拖动调整目录树宽度，双击还原"></div>
          <div class="rf-pane">
            <div class="rf-editor-host"></div>
            <div class="rf-directory">
            <div class="rf-location">
              <div class="rf-up"></div>
              <nav class="rf-crumbs" aria-label="当前路径"></nav>
              ${button("refresh", "", "refresh", 'aria-label="刷新目录" title="刷新目录"', "rf-icon-button")}
            </div>
            <div class="rf-toolbar">
              <div class="rf-filter" data-search-field>${icon("search")}<input id="ieFilesFilter" type="search" aria-keyshortcuts="Control+K Meta+K" aria-label="筛选当前目录" placeholder="筛选当前目录" autocomplete="off" spellcheck="false" /><span class="rf-filter-count" aria-hidden="true"></span>${searchClearButton()}</div>
              <label class="rf-hidden"><input type="checkbox" data-rf-hidden ${this.hidden ? "checked" : ""}/>隐藏项</label>
              <div class="rf-create">
                ${button("touch", "新建文件", "file")}
                ${button("mkdir", "新建文件夹", "plus")}
                ${button("pick-upload", "上传文件", "upload", "", "rf-button rf-primary")}
                <input type="file" data-rf-upload hidden />
              </div>
            </div>
            <div class="rf-transfer" role="status" hidden></div>
            <div class="rf-list" aria-label="当前目录文件"></div>
            <div class="rf-status" role="status"></div>
            </div>
            <div class="rf-terminal-host"></div>
          </div>
        </div>
        <dialog class="rf-dialog" aria-labelledby="rf-dialog-title"></dialog>`;
      content.replaceChildren(this.root);
      const navButton = this.root.querySelector(".rf-open-nav");
      navButton.addEventListener("click", () => openFileNavigation(navButton));
      this.dialog = this.root.querySelector("dialog");
      this.filter = this.root.querySelector("#ieFilesFilter");
      this.editor = new window.IEFileEditor(this);
      RemoteRaster.bind(this);
      this.terminal = new window.IEFileTerminal(this);
      this.actions = new window.IEFileActions(this);
      this.deletions = new window.IEFileDeletions(this);
      window.attachFileTreeResize(this.at(".rf-workspace"), this.at(".pane-divider-tree"), this.at(".rf-tree"));
      const desktop = matchMedia("(min-width: 980px)");
      desktop.addEventListener("change", event => { this.at(".rf-tree").open = event.matches; });
      this.root.addEventListener("click", event => this.handleClick(event));
      this.root.addEventListener("change", event => this.handleChange(event));
      this.root.addEventListener("contextmenu", event => this.contextMenu(event));
      this.root.addEventListener("keydown", event => this.fileKeys(event));
      let composing = false;
      const applyFilter = event => {
        if (composing || event.isComposing || this.filter.value === this.query) return;
        this.query = this.filter.value;
        this.page = 0;
        this.drawList();
        this.at(".rf-list").scrollTop = 0;
      };
      this.filter.addEventListener("input", applyFilter);
      this.filter.addEventListener("compositionstart", () => { composing = true; });
      this.filter.addEventListener("compositionend", event => { composing = false; applyFilter(event); });
      this.filter.addEventListener("keydown", event => {
        if (composing || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
        if (event.key !== "ArrowDown" && !(event.key === "Escape" && !this.filter.value)) return;
        const row = this.at(".rf-table button.rf-name, .rf-table .rf-more button:enabled");
        if (!row && event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        (row || this.at('[data-rf-action="refresh"]'))?.focus();
      });
      this.dialog.addEventListener("cancel", event => {
        if (this.dialogPending) event.preventDefault();
      });
      this.dialog.addEventListener("close", () => {
        if (this.dialog.open || this.returnFocus === null) return;
        const next = this.returnFocus?.isConnected ? this.returnFocus : this.at('[data-rf-action="refresh"]');
        next?.focus({ preventScroll: true });
      });
      void this.readConfig();
    }

    at(selector) { return this.root.querySelector(selector); }

    url(action, params = {}) {
      return `${API}/${action}?${new URLSearchParams({ account: this.account, port: this.port, root: this.remoteRoot, ...params })}`;
    }

    get readOnly() {
      return Boolean(this.locations.find(item => item.path === this.remoteRoot)?.readOnly);
    }

    get username() {
      return this.targets?.accounts?.find(item => item.id === this.account)?.username || "";
    }

    async readConfig() {
      this.configError = "";
      this.at(".rf-connection").innerHTML = '<span class="rf-connection-id">远程文件</span><span class="rf-badge" role="status">读取连接配置…</span>';
      this.draw();
      try {
        this.options = await api(`${API}/config`);
        const choice = monitorSelection || { cluster: localStorage.getItem("remoteFilesCluster") ||
          (this.options.accounts?.length || !this.options.group?.accounts?.length ? "ie" : "group") };
        monitorSelection = null;
        this.selectCluster(choice);
      } catch (error) {
        this.configError = error.message;
        this.draw();
        this.at(".rf-badge").textContent = "配置不可用";
      }
    }

    selectCluster(choice) {
      this.cluster = choice.cluster === "group" ? "group" : "ie";
      this.targets = this.cluster === "group" ? this.options.group : this.options;
      const accounts = this.targets?.accounts || [], ports = this.targets?.ports || [];
      const account = choice.account || localStorage.getItem("ieFilesAccount");
      const port = choice.port || localStorage.getItem("ieFilesPort");
      this.account = (accounts.find(item => item.id === account) || accounts[0])?.id || "";
      this.port = String((ports.find(item => String(item.port) === String(port)) || ports[0])?.port || "");
      localStorage.setItem("remoteFilesCluster", this.cluster);
      this.configError = this.targets?.error || (!this.account || !this.port ? "请检查该集群的连接配置。" : "");
      this.drawConnection();
      if (this.configError) {
        this.clearLocation();
        this.locations = [];
        this.loading = false;
        this.draw();
        return;
      }
      if (this.cluster === "ie") {
        localStorage.setItem("ieFilesAccount", this.account);
        localStorage.setItem("ieFilesPort", this.port);
      }
      void this.readRoots();
    }

    drawConnection() {
      const option = (value, label, selected) =>
        `<option value="${attr(value)}"${String(value) === selected ? " selected" : ""}>${h(label)}</option>`;
      const group = this.cluster === "group";
      const targets = this.configError ? "" : group ?
        `<span class="rf-group-target">${icon("user")}${h(this.username)}</span>${groupEntrySelect(this.targets,this.targets.ports[0].host)}` :
        `<div class="rf-targets">
          <label><span>账号</span><select data-rf-target="account" aria-label="SSH 账号">${this.targets.accounts.map(a => option(a.id, a.username, this.account)).join("")}</select></label>
          <label><span>SSH 入口</span><select data-rf-target="port" aria-label="SSH 入口">${this.targets.ports.map(p => option(p.port, p.host ? `${p.host} · ${p.port}` : p.port, this.port)).join("")}</select></label>
        </div>`;
      this.at(".rf-connection").innerHTML = `
        <div class="rf-clusters" role="group" aria-label="选择 GPU 集群">
          ${[["ie","THU IE GPU"], ["group","Group GPU"]].map(([id,label]) =>
            `<button type="button" data-rf-action="cluster" data-rf-key="${id}" aria-pressed="${this.cluster === id}">${label}</button>`).join("")}
        </div>
        ${targets}
        <span class="rf-badge" role="status"></span>
        ${group ? button("connection", "连接设置", "settings") : ""}
        ${button("terminal", group ? "登录终端" : "终端", "code", 'aria-pressed="false" title="打开远程 SSH 登录终端"')}`;
    }

    basePath() {
      return this.remoteRoot;
    }

    get storageKey() { return `ieFilesRoot:${this.account}:${this.port}`; }

    drawRoots() {
      const strip = this.at(".rf-roots");
      const focused = strip.contains(document.activeElement) ? document.activeElement.dataset.rfPath : "";
      strip.innerHTML = this.locations.map(({ path, label, available, reason, readOnly }) => `
        <button type="button" class="rf-root" data-rf-action="root" data-rf-path="${attr(path)}"
          ${["主目录", "数据盘"].includes(label) ? "data-standard" : ""}
          aria-pressed="${this.remoteRoot === path}" title="${attr([path, reason].filter(Boolean).join(" · "))}"
          ${!available || this.writing ? "disabled" : ""}>
          ${icon(label === "主目录" ? "home" : "drive")}<b>${h(label)}${readOnly ? " · 只读" : ""}</b><code>${h(path)}</code>
          ${available ? "" : `<small>${h(reason)}</small>`}
        </button>`).join("");
      if (!this.locations.length) strip.textContent = this.loading ? "正在检测目录…" : "尚未选择目录";
      if (focused) [...strip.children].find(node => node.dataset.rfPath === focused)?.focus({preventScroll:true});
      if (strip.dataset.active !== this.remoteRoot) {
        strip.dataset.active = this.remoteRoot;
        strip.querySelector('[aria-pressed="true"]')?.scrollIntoView({block: "nearest", inline: "nearest"});
      }
      this.at('[data-rf-action="roots-refresh"]').disabled = Boolean(!this.account || this.writing || this.loading);
    }

    clearLocation() {
      RemoteRaster.cancel();
      this.targetVersion++;
      this.dirRequest?.abort();
      this.remoteRoot = "";
      this.deletions.sync();
      this.data = this.rootItem = null;
      this.path = this.selected = this.error = "";
      this.mode = "files";
      this.cache.clear();
      this.parentReads.clear();
      for (const request of this.expanding.values()) request.abort();
      this.expanding.clear();
      this.expanded = new Set([""]);
      this.editor.showDirectory();
      this.editor.drawTabs();
      this.at(".rf-tree").scrollTop = 0;
    }

    async readRoots() {
      this.clearLocation();
      this.locations = [];
      const version = this.targetVersion;
      const request = this.dirRequest = new AbortController();
      this.loading = true;
      this.draw();
      try {
        const { roots } = await api(this.url("roots"), { signal: request.signal });
        if (version !== this.targetVersion || request.signal.aborted) return;
        this.locations = roots;
        const saved = localStorage.getItem(this.storageKey);
        const available = roots.filter(item => item.available);
        const match = available.find(item => item.path === saved);
        const next = match || available[0];
        if (!next) throw new Error("此入口没有可访问的存储位置，请切换入口或检查目录配置。");
        if (saved && !match) toast("上次使用的目录不可用，已打开 " + next.path);
        await this.openRoot(next.path);
      } catch (error) {
        if (version !== this.targetVersion || request.signal.aborted) return;
        this.error = error.message;
        this.loading = false;
        this.draw();
      }
    }

    async openRoot(path) {
      if (this.writing || !this.locations.some(item => item.available && item.path === path)) return;
      this.clearLocation();
      this.remoteRoot = path;
      this.editor.drawTabs();
      await this.navigate("");
      if (this.remoteRoot === path && this.data) localStorage.setItem(this.storageKey, path);
    }

    async navigate(path, mode = "files", keepFilter = false) {
      RemoteRaster.cancel();
      if (!this.remoteRoot) return;
      this.editor.showDirectory();
      const version = this.targetVersion;
      const request = new AbortController();
      this.dirRequest?.abort();
      this.dirRequest = request;
      this.path = path;
      this.selected = path;
      this.mode = mode;
      this.page = 0;
      this.data = null;
      this.error = "";
      this.loading = true;
      if (!keepFilter) {
        this.query = "";
        this.filter.value = "";
      }
      this.draw();
      try {
        const data = await api(this.url(mode === "trash" ? "trash" : "list", { path }), { signal: request.signal });
        if (version !== this.targetVersion || request.signal.aborted) return;
        if (data.root !== this.remoteRoot) throw new Error("存储位置已变化，请重新检测目录。");
        this.data = data;
        this.deletions.sync();
        if (mode === "files") {
          this.addFolders(path, data);
          this.expanded.add(path);
        }
      } catch (error) {
        if (request.signal.aborted || version !== this.targetVersion) return;
        this.error = error.message;
        if (mode === "files") this.cache.delete(path);
      } finally {
        if (!request.signal.aborted && version === this.targetVersion) {
          this.loading = false;
          this.draw();
        }
      }
    }

    addFolders(path, data) {
      const children = [...data.items].sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || sortNames.compare(a.name, b.name));
      this.cache.set(path, children);
      if (this.cache.size > 100) {
        const old = [...this.cache.keys()].find(key => key && path !== key && !path.startsWith(key + "/"));
        if (old) {
          this.cache.delete(old);
          this.expanded.delete(old);
        }
      }
      if (!path) this.rootItem = data.directory;
    }

    async toggleFolder(path) {
      if (this.expanding.has(path)) return;
      if (this.expanded.delete(path)) {
        this.drawTree();
        return;
      }
      if (this.cache.has(path)) {
        this.expanded.add(path);
        this.drawTree();
        return;
      }
      const version = this.targetVersion;
      const request = new AbortController();
      this.expanding.set(path, request);
      this.drawTree();
      try {
        const data = await api(this.url("list", { path }), { signal: request.signal });
        if (version !== this.targetVersion || request.signal.aborted) return;
        this.addFolders(path, data);
        this.expanded.add(path);
      } catch (error) {
        if (!request.signal.aborted && version === this.targetVersion && this.root.isConnected) toast(error.message);
      } finally {
        if (this.expanding.get(path) === request) {
          this.expanding.delete(path);
          this.drawTree();
        }
      }
    }

    drawTree() {
      const tree = this.at(".rf-tree-body");
      const scroll = tree.scrollTop;
      const focused = tree.contains(document.activeElement) ? document.activeElement.dataset : null;
      const item = (path, name, depth, kind = "directory") => {
        const expanded = this.expanded.has(path);
        const children = this.cache.get(path);
        const isActive = this.mode === "files" && (this.editor.tab ? this.editor.tab.item.path === path : this.path === path);
        const attribute = `data-rf-path="${attr(path)}"`;
        const folder = kind === "directory";
        const visible = expanded && children && depth < 24 ? children.filter(child => this.hidden || !child.name.startsWith(".")) : [];
        const disabled = this.expanding.has(path) || (!path && !this.account) || (children && !children.length);
        const cut = this.actions.clipboard?.move && this.actions.clipboard.scope === this.actions.scope &&
          this.actions.clipboard.item.path === path;
        return `<div class="rf-tree-row ${isActive ? "is-active" : ""} ${path && path === this.selected ? "is-selected" : ""} ${cut ? "is-cut" : ""}" style="--rf-depth:${Math.min(depth, 9)}">
          ${folder ? button("expand", "", expanded ? "chevron-down" : "chevron-right", `${attribute} aria-label="${expanded ? "折叠" : "展开"} ${attr(name)}" aria-expanded="${expanded}" ${disabled ? "disabled" : ""}`, "rf-tree-toggle") : '<span class="rf-tree-spacer"></span>'}
          ${button(folder ? "open" : "tree-file", name, {name,kind}, `${attribute} title="${attr(name)}" ${isActive ? 'aria-current="location"' : ""} ${!this.account ? "disabled" : ""}`, `rf-tree-item ${folder ? "" : "rf-tree-file"}`)}
        </div>${visible.slice(0, 120).map(child => item(child.path, child.name, depth + 1, child.kind)).join("")}
        ${visible.length > 120 ? button("open", `查看其余 ${visible.length - 120} 项`, "", attribute, "rf-tree-more") : ""}`;
      };
      tree.innerHTML = this.remoteRoot ? item("", this.remoteRoot.split("/").at(-1), 0) : "";
      this.at(".rf-tree-footer").innerHTML = this.readOnly ? "" : button("trash-view", "远程回收站", "trash",
        `${this.mode === "trash" ? 'aria-current="location"' : ""} ${!this.remoteRoot ? "disabled" : ""}`, "rf-tree-item");
      tree.scrollTop = scroll;
      if (focused) [...tree.querySelectorAll("button")].find(el =>
        el.dataset.rfAction === focused.rfAction && el.dataset.rfPath === focused.rfPath
      )?.focus({ preventScroll: true });
    }

    drawLocation() {
      const crumbs = this.at(".rf-crumbs");
      this.at(".rf-up").innerHTML = button("up", "", "arrow-up",
        `title="返回上一级" aria-label="返回上一级" ${this.path || this.mode === "trash" ? "" : "disabled"}`, "rf-icon-button");
      if (this.mode === "trash") {
        crumbs.innerHTML = `${button("open", this.basePath(), "", 'data-rf-path=""', "rf-crumb")} ${icon("chevron-right")} <span aria-current="location">远程回收站</span>`;
        return;
      }
      const parts = this.path ? this.path.split("/") : [];
      const root = this.basePath() || "账号目录";
      crumbs.innerHTML = parts.length ? button("open", root, "", 'data-rf-path=""', "rf-crumb") : `<span aria-current="location">${h(root)}</span>`;
      parts.forEach((part, index) => {
        crumbs.insertAdjacentHTML("beforeend", icon("chevron-right") + (index === parts.length - 1 ?
          `<span aria-current="location" title="${attr(part)}">${h(part)}</span>` :
          button("open", part, "", `data-rf-path="${attr(parts.slice(0, index + 1).join("/"))}"`, "rf-crumb")));
      });
      crumbs.scrollLeft = crumbs.scrollWidth;
    }

    visibleItems() {
      const query = this.query.trim().toLocaleLowerCase();
      return (this.data?.items || []).filter(item =>
        (this.mode === "trash" || this.hidden || !item.name.startsWith(".")) &&
        (!query || (this.mode === "trash" ? item.path : item.name).toLocaleLowerCase().includes(query))
      ).sort((a, b) => {
        if (a.kind !== b.kind && (a.kind === "directory" || b.kind === "directory")) return a.kind === "directory" ? -1 : 1;
        const { key, asc } = this.order;
        const dates = this.mode === "trash" ? Date.parse(a.removedAt) - Date.parse(b.removedAt) : (a.modified || 0) - (b.modified || 0);
        const byKey = key === "date" ? dates : key === "size" ? (a.size || 0) - (b.size || 0) : 0;
        return (asc ? 1 : -1) * (byKey || sortNames.compare(a.name, b.name));
      });
    }

    row(item, inTrash) {
      const itemKey = `data-rf-key="${attr(item.id || item.path)}"`;
      const name = `<span class="rf-file-glyph is-${item.kind}">${daybookFileTypes.glyph(item.name,item.kind)}</span><span class="rf-file-text"><span>${markSearchText(item.name, this.query.trim())}</span>${inTrash ? `<small title="${attr(item.path)}">${markSearchText(parent(item.path) || this.basePath(), this.query.trim())}</small>` : ""}</span>`;
      const normal = item.kind === "file" || item.kind === "directory";
      return `<tr class="${!inTrash && item.path === this.selected ? "is-selected" : ""}">
        <td>${normal && !inTrash ? `<button type="button" class="rf-name" data-rf-action="item" ${itemKey} title="${attr(item.name)}">${name}</button>` :
          `<span class="rf-name" title="${attr(inTrash ? item.path : typeLabel(item.kind))}">${name}</span>`}</td>
        <td class="rf-size">${item.kind === "file" ? fileSize(item.size) : "—"}</td>
        <td class="rf-date">${h(time(inTrash ? item.removedAt : item.modified))}</td>
        <td class="rf-more">${button("menu", "", "more-horizontal",
          `${itemKey} aria-label="操作 ${attr(item.name)}" title="更多操作" aria-haspopup="menu" aria-expanded="false" ${this.writing ? "disabled" : ""}`, "rf-icon-button")}</td>
      </tr>`;
    }

    drawList() {
      closeMenu();
      const list = this.at(".rf-list");
      const status = this.at(".rf-status");
      const problem = this.configError || this.error;
      const items = this.visibleItems();
      const inTrash = this.mode === "trash";
      const ready = Boolean(this.data);
      const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
      this.page = Math.min(this.page, pages - 1);
      const start = this.page * PAGE_SIZE;
      const busy = this.loading || (!this.options && !this.configError);
      const hiddenCount = !inTrash && !this.hidden && ready ? this.data.items.filter(item => item.name.startsWith(".")).length : 0;
      this.at(".rf-filter-count").textContent = this.query.trim() && ready && !busy && !problem ? `${items.length} 项` : "";
      list.setAttribute("aria-busy", String(Boolean(busy)));
      if (problem || busy || !items.length) {
        const title = problem ? "暂时无法读取文件" : busy ? "正在读取文件…" : this.query.trim() ? "没有匹配的项目" : inTrash ? "远程回收站为空" : "此处没有可见文件";
        const hint = this.data?.truncated ? "仅筛选了已加载的项目，请在文件夹中搜索。" :
          hiddenCount ? "试试其他名称，或勾选「隐藏项」再查找。" : "试试其他名称。";
        const description = problem || (busy ? (this.account ? "正在通过 SFTP 读取当前目录" : "") : this.query.trim() ? hint : inTrash ? "移到此处的文件和文件夹可以恢复到原位置。" : this.readOnly ? "共享区为只读。可以打开隐藏项查看。" : "可以打开隐藏项，或在此处新建文件夹和上传文件。");
        const action = problem ? button("refresh", "重试", "refresh") : !busy && this.query.trim() ? button("clear-filter", "清除筛选", "") : "";
        list.innerHTML = `<div class="rf-empty">${busy ? '<span class="loading-indicator" aria-hidden="true"></span>' : `<span class="rf-empty-icon">${icon(problem ? "triangle-alert" : inTrash ? "trash" : this.query ? "search" : "folder")}</span>`}<strong>${title}</strong>${description ? `<p>${h(description)}</p>` : ""}${action}</div>`;
      } else {
        const header = (key, label, className = "") => {
          const active = this.order.key === key;
          return `<th scope="col" class="${className}" ${active ? `aria-sort="${this.order.asc ? "ascending" : "descending"}"` : ""}>${button("sort", label, active ? "chevron-down" : "", `data-rf-key="${key}"`, `rf-sort ${active && this.order.asc ? "is-ascending" : ""}`)}</th>`;
        };
        list.innerHTML = `<table class="rf-table" aria-label="${inTrash ? "远程回收站项目" : "文件和文件夹"}"><thead><tr>${header("name", "名称")}${header("size", "大小", "rf-size")}${header("date", inTrash ? "移入时间" : "修改时间", "rf-date")}<th scope="col"><span class="sr-only">操作</span></th></tr></thead><tbody>${items.slice(start, start + PAGE_SIZE).map(item => this.row(item, inTrash)).join("")}</tbody></table>`;
      }
      status.innerHTML = ready ? `<span>${this.query.trim() ? "匹配 " : ""}${items.length} 项${hiddenCount ? ` · ${hiddenCount} 个隐藏项` : ""}${this.data.truncated ? " · 此目录仅显示部分项目" : ""}</span>
        ${inTrash ? '<span>回收站中的项目仍占用远程空间</span>' : ""}
        ${pages > 1 ? `<div class="rf-pages">${button("page", "", "chevron-left", `data-rf-key="-1" aria-label="上一页" ${this.page === 0 ? "disabled" : ""}`, "rf-icon-button")}<span>${this.page + 1} / ${pages}</span>${button("page", "", "chevron-right", `data-rf-key="1" aria-label="下一页" ${this.page + 1 === pages ? "disabled" : ""}`, "rf-icon-button")}</div>` : ""}` : "";
    }

    draw() {
      this.drawRoots();
      this.drawTree();
      this.drawLocation();
      this.drawList();
      const badge = this.at(".rf-badge");
      if (this.options) {
        badge.textContent = this.configError ? "配置不可用" : this.loading ? "正在连接" : this.error ? "目录读取失败" : this.data ? "已连接" : "等待连接";
        badge.dataset.state = this.configError || this.error ? "error" : this.data ? "ready" : "waiting";
      }
      this.filter.disabled = !this.data;
      const terminal = this.at('[data-rf-action="terminal"]');
      if (terminal) {
        terminal.disabled = !this.remoteRoot || this.readOnly;
        terminal.hidden = this.readOnly;
      }
      for (const el of this.root.querySelectorAll('[data-rf-action="tree-touch"], [data-rf-action="tree-mkdir"]')) el.hidden = this.readOnly;
      for (const el of this.root.querySelectorAll(".rf-clusters button")) el.disabled = Boolean(this.writing);
      this.at(".rf-hidden").hidden = this.mode === "trash";
      this.at(".rf-create").hidden = this.mode === "trash" || this.readOnly;
      for (const element of this.root.querySelectorAll(".rf-create button, .rf-tree-tools button, .rf-targets select")) {
        element.disabled = Boolean(this.writing || (element.tagName === "BUTTON" && !this.data));
      }
    }

    handleChange(event) {
      const { target } = event;
      if (target.dataset.rfTarget) {
        if (this.writing || this[target.dataset.rfTarget] === target.value) return;
        if (this.terminal.session || this.terminal.connecting) {
          this.confirmTargetChange(target);
          return;
        }
        this.terminal.close(false);
        this[target.dataset.rfTarget] = target.value;
        localStorage.setItem("ieFilesAccount", this.account);
        localStorage.setItem("ieFilesPort", this.port);
        void this.readRoots();
      } else if (target.matches("[data-rf-hidden]")) {
        this.hidden = target.checked;
        localStorage.setItem("ieFilesHidden", String(this.hidden));
        this.page = 0;
        this.drawTree();
        this.drawList();
      } else if (target.matches("[data-rf-upload]")) {
        const file = target.files[0];
        target.value = "";
        if (file) void this.upload(file);
      }
    }

    confirmTargetChange(select) {
      const next = select.value;
      select.value = this[select.dataset.rfTarget];
      select.dispatchEvent(new Event("change", { bubbles: true }));
      this.confirmSwitch(() => {
        select.value = next;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }

    confirmSwitch(proceed) {
      if (!this.terminal.session && !this.terminal.connecting) {
        this.terminal.close(false);
        proceed();
        return;
      }
      this.returnFocus = document.activeElement;
      this.dialog.className = "rf-dialog";
      this.dialog.innerHTML = this.heading("切换 SSH 连接", "server") + `
        <div class="rf-dialog-body"><p>切换会断开当前的 SSH 终端。</p></div>
        <footer class="rf-dialog-foot">${button("close", "保持当前连接", "", "autofocus")}<button type="button" class="rf-button rf-primary" data-rf-confirm-switch>断开并切换</button></footer>`;
      this.dialog.querySelector("[data-rf-confirm-switch]").addEventListener("click", () => {
        this.dialog.close();
        this.terminal.close(false);
        proceed();
      });
      this.dialog.showModal();
    }

    handleClick(event) {
      const target = event.target.closest("[data-rf-action]");
      if (!target || target.disabled) return;
      event.stopPropagation();
      const { rfAction: action, rfPath: path, rfKey: key } = target.dataset;
      const item = key && this.data?.items.find(row => (row.id || row.path) === key);
      if (action !== "menu") closeMenu();
      if (action === "cluster" && key !== this.cluster && !this.writing) {
        this.confirmSwitch(() => this.selectCluster({cluster: key}));
      }
      if (action === "connection") openGroupConnection(() => {
        if (this.cluster === "group" && !this.writing) this.confirmSwitch(() => this.readRoots());
      });
      if (action === "root" && path !== this.remoteRoot) this.confirmSwitch(() => this.openRoot(path));
      if (action === "roots-refresh") this.confirmSwitch(() => this.readRoots());
      if (action === "open") void this.navigate(path);
      if (action === "tree-file") {
        const child = this.treeItem(path);
        this.selectTree(path);
        if (child) this.editor.open(child);
      }
      if (action === "tree-touch" || action === "tree-mkdir") {
        this.operationDialog(action === "tree-touch" ? "touch" : "mkdir", null, target, this.treeDirectory());
      }
      if (action === "tree-refresh") void this.refreshTree();
      if (action === "tree-collapse") {
        this.expanded = new Set([""]);
        this.drawTree();
      }
      if (action === "terminal") this.terminal.toggle();
      if (action === "clear-filter") clearSearchField(this.filter);
      if (action === "up") void this.navigate(this.mode === "trash" ? "" : parent(this.path));
      if (action === "expand") void this.toggleFolder(path);
      if (action === "trash-view") void this.navigate("", "trash");
      if (action === "refresh" && this.account && !this.configError) {
        if (this.remoteRoot) void this.navigate(this.path, this.mode, true);
        else void this.readRoots();
      }
      if (action === "refresh" && this.configError) void this.readConfig();
      if (action === "mkdir" || action === "touch") this.operationDialog(action, null, target);
      if (action === "pick-upload") this.at("[data-rf-upload]").click();
      if (action === "sort") {
        this.order = { key, asc: this.order.key === key ? !this.order.asc : key === "name" };
        this.page = 0;
        this.drawList();
        this.at(`[data-rf-action="sort"][data-rf-key="${key}"]`)?.focus({ preventScroll: true });
      }
      if (action === "page") {
        this.page = Math.max(0, this.page + Number(key));
        this.drawList();
        (this.at(`[data-rf-action="page"][data-rf-key="${key}"]:not(:disabled)`) || this.at('.rf-pages button:not(:disabled)'))?.focus();
      }
      if (action === "item" && item?.kind === "directory") void this.navigate(item.path);
      if (action === "item" && item?.kind === "file") {
        this.selectTree(item.path);
        this.editor.open(item);
      }
      if (action === "menu" && item) this.openMenu(item, target);
      if (action === "close" && !this.dialogPending) this.dialog.close();
    }

    downloadLink(item, className, role = "", source = null) {
      const { account, port, root } = source || { account: this.account, port: this.port, root: this.remoteRoot };
      return `<a class="${className}" href="${attr(this.url("download", { path: item.path, account, port, root }))}" download ${role}>${icon("download")}下载文件</a>`;
    }

    treeItem(path) {
      if (!path) return { ...this.rootItem, path: "", name: this.remoteRoot.split("/").at(-1), kind: "directory" };
      return this.cache.get(parent(path))?.find(item => item.path === path);
    }

    treeDirectory() {
      if (this.mode === "trash") return "";
      const selected = this.treeItem(this.selected);
      return selected ? selected.kind === "directory" ? selected.path : parent(selected.path) : this.path;
    }

    selectTree(path) {
      this.selected = path;
      for (const element of this.root.querySelectorAll(".rf-tree-row, .rf-table tbody tr")) {
        const control = element.querySelector(".rf-tree-item, [data-rf-action='menu']");
        element.classList.toggle("is-selected", Boolean(path && (control?.dataset.rfPath ?? control?.dataset.rfKey) === path));
      }
    }

    async reveal(item) {
      if (!item.path) return this.navigate("");
      await this.navigate(parent(item.path));
      const index = this.visibleItems().findIndex(row => row.path === item.path);
      if (index < 0) return;
      this.selected = item.path;
      this.page = Math.floor(index / PAGE_SIZE);
      this.draw();
      this.at(`[data-rf-action="menu"][data-rf-key="${CSS.escape(item.path)}"]`)?.closest("tr")?.scrollIntoView({ block: "nearest" });
    }

    async refreshTree() {
      const path = this.treeDirectory();
      this.forgetBranch(path);
      if (this.mode === "files" && this.path === path && !this.editor.tab) return this.navigate(path, "files", true);
      await this.toggleFolder(path);
    }

    contextItem(target) {
      const tree = target.closest(".rf-tree-row");
      const trigger = tree?.querySelector(".rf-tree-item") || target.closest(".rf-table tbody tr")?.querySelector("[data-rf-action='menu']");
      if (!trigger || this.writing || !this.account) return null;
      const item = tree ? this.treeItem(trigger.dataset.rfPath) :
        this.data?.items.find(entry => (entry.id || entry.path) === trigger.dataset.rfKey);
      return item ? { item, trigger, inTrash: !tree && this.mode === "trash" } : null;
    }

    contextMenu(event) {
      const context = this.contextItem(event.target);
      if (!context) return;
      event.preventDefault();
      const { item, trigger, inTrash } = context;
      this.selectTree(item.path);
      const treeEdge = trigger.closest(".rf-tree")?.getBoundingClientRect().right;
      this.openMenu(item, trigger, inTrash, { x: Math.max(event.clientX + 6, treeEdge ? treeEdge - 13 : 0), y: event.clientY });
    }

    navigateKeys(event, item) {
      if (event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return false;
      const control = event.target.closest("button.rf-tree-item, button.rf-name");
      if (!control) return false;
      const tree = control.classList.contains("rf-tree-item");
      const key = event.key;
      if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(key) &&
          !(tree && ["ArrowLeft", "ArrowRight"].includes(key))) return false;
      event.preventDefault();
      const nodes = [...this.root.querySelectorAll(tree ? ".rf-tree-body .rf-tree-item" : ".rf-table button.rf-name")];
      const index = nodes.indexOf(control);
      if (key === "ArrowLeft" || key === "ArrowRight") {
        const open = item.kind === "directory" && this.expanded.has(item.path);
        if (item.kind === "directory" && open === (key === "ArrowLeft")) {
          void this.toggleFolder(item.path);
        } else if (key === "ArrowLeft") {
          nodes.find(node => node.dataset.rfPath === parent(item.path))?.focus();
        } else if (open && nodes[index + 1] && parent(nodes[index + 1].dataset.rfPath) === item.path) {
          nodes[index + 1].focus();
        }
      } else {
        const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: nodes.length - 1 };
        nodes[next[key]]?.focus();
      }
      return true;
    }

    fileKeys(event) {
      if (event.isComposing || this.dialog.open || event.target.matches("input, textarea")) return;
      const context = this.contextItem(event.target);
      if (!context) return;
      const { item, trigger, inTrash } = context;
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        this.openMenu(item, trigger, inTrash);
        return;
      }
      if (inTrash || this.navigateKeys(event, item)) return;
      const key = event.key.toLowerCase();
      let action;
      if (event.shiftKey && event.altKey) action = { r: "reveal", f: item.kind === "directory" ? "find" : "", c: "copy-path", l: "copy-relative" }[key];
      else if (event.ctrlKey || event.metaKey) action = { x: "cut", c: "copy", v: "paste" }[key];
      else if (item.path && ["file", "directory"].includes(item.kind)) action = { f2: "rename", delete: "delete" }[key];
      if (!action) return;
      if (action === "paste" && !this.actions.canPaste()) return;
      event.preventDefault();
      const destination = action === "paste" && item.kind !== "directory" ? { path: parent(item.path), kind: "directory" } : item;
      this.runMenuAction(action, destination, trigger);
    }

    runMenuAction(action, item, trigger) {
      if (item) void this.actions.execute(action, item, trigger).catch(error => toast(error.message));
    }

    openMenu(item, trigger, inTrash = this.mode === "trash", point = null) {
      if (!point && menu?.trigger === trigger) return closeMenu(true);
      closeMenu();
      const option = (action, label, symbol, shortcut = "", disabled = false) => `
        <button type="button" data-rf-action="${action}" role="menuitem" class="rf-menu-item ${["delete", "purge"].includes(action) ? "is-danger" : ""}" ${disabled ? "disabled" : ""}>
          ${icon(symbol)}<span>${h(label)}</span>${shortcut ? `<kbd aria-hidden="true">${h(shortcut)}</kbd>` : ""}
        </button>`;
      const node = document.createElement("div");
      node.className = "rf-menu";
      node.setAttribute("role", "menu");
      node.setAttribute("aria-label", `操作 ${item.name}`);
      node.innerHTML = inTrash ? option("restore", "恢复到原位置", "undo") + (item.kind === "file" ? option("purge", "永久删除文件", "trash") : "") :
        this.actions.options(item, option);
      document.body.append(node);
      const rect = trigger.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      node.style.left = `${Math.max(10, Math.min(innerWidth - box.width - 10, point?.x ?? rect.right - box.width))}px`;
      const top = point?.y ?? (rect.bottom + box.height + 14 <= innerHeight ? rect.bottom + 5 : rect.top - box.height - 5);
      node.style.top = `${Math.max(10, Math.min(innerHeight - box.height - 10, top))}px`;
      menu = { node, trigger };
      trigger.setAttribute("aria-expanded", "true");
      const choices = [...node.querySelectorAll('[role="menuitem"]:not(:disabled)')];
      choices[0]?.focus({ preventScroll: true });
      node.addEventListener("keydown", event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeMenu(true);
        } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const index = choices.indexOf(document.activeElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1 :
            (index + (event.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length;
          choices[next]?.focus();
        }
      });
      node.addEventListener("focusout", event => {
        if (event.relatedTarget && !node.contains(event.relatedTarget) && event.relatedTarget !== trigger) closeMenu();
      });
      node.addEventListener("click", event => {
        const selected = event.target.closest("[role=menuitem]");
        if (!selected) return;
        event.stopPropagation();
        if (selected instanceof HTMLAnchorElement) {
          setTimeout(() => closeMenu(true), 0);
          return;
        }
        closeMenu(true);
        const action = selected.dataset.rfAction;
        if (action === "restore") void this.restore(item);
        else if (action === "purge") this.operationDialog(action, item, trigger);
        else this.runMenuAction(action, item, trigger);
      });
    }

    heading(title, glyphName = "file") {
      return `<header class="rf-dialog-head"><span class="rf-dialog-glyph">${icon(glyphName)}</span><h2 id="rf-dialog-title">${h(title)}</h2>${button("close", "", "x", 'title="关闭" aria-label="关闭"', "rf-icon-button")}</header>`;
    }

    operationDialog(action, item, trigger, directory = this.path) {
      if (this.readOnly) return;
      if (this.writing) return;
      if (["delete", "trash", "rename"].includes(action) && this.editor.affected(item.path).some(tab => tab.saving || this.editor.isDirty(tab))) {
        toast("该项目有正在保存或未保存的文件。请先处理草稿。");
        return;
      }
      const removing = ["delete", "trash", "purge"].includes(action);
      const title = { touch: "新建文件", mkdir: "新建文件夹", rename: "重命名", trash: "移到回收站", delete: "彻底删除", purge: "永久删除文件" }[action];
      const targetPath = [this.basePath(), item?.path ?? directory].filter(Boolean).join("/");
      const copy = action === "trash" ? "可从当前目录所属的远程回收站恢复。请输入完整名称确认。" : removing ? item.kind === "directory"
        ? "会从服务器删除此文件夹及其中全部内容，无法撤销。请输入完整文件夹名称确认。"
        : "会从服务器删除此文件，无法撤销。请输入完整文件名确认。" : "";
      this.returnFocus = trigger;
      this.dialog.className = "rf-dialog";
      this.dialog.innerHTML = this.heading(title, removing ? "trash" : "folder") + `
        <form>
          <div class="rf-dialog-body">
            <div class="rf-operation-target"><span>${h(this.username)} · SSH ${h(this.port)}</span><strong>${h(targetPath)}</strong></div>
            ${copy ? `<p>${h(copy)}</p>` : ""}
            <label>${removing ? "完整名称" : "名称"}<input name="name" type="text" required maxlength="255" autocomplete="off" spellcheck="false" value="${attr(action === "rename" ? item.name : "")}" /></label>
            <p class="rf-operation-status" role="status" hidden></p>
            <progress class="rf-single-delete-progress" aria-label="文件删除进度" hidden></progress>
            <p class="rf-dialog-error" role="alert" hidden></p>
          </div>
          <footer class="rf-dialog-foot">${button("close", "取消", "")}<button class="rf-button ${removing ? "rf-danger" : "rf-primary"}" type="submit" ${removing ? "disabled" : ""}>${h(title)}</button></footer>
        </form>`;
      this.dialog.showModal();
      const form = this.dialog.querySelector("form");
      const name = form.elements.name;
      const problem = form.querySelector(".rf-dialog-error");
      const submit = form.querySelector('[type="submit"]');
      const progress = form.querySelector(".rf-operation-status");
      const singleMeter = form.querySelector(".rf-single-delete-progress");
      const singleFile = action === "delete" && item.kind === "file";
      let checkDirectory = false;
      if (removing) name.addEventListener("input", () => { submit.disabled = this.dialogPending || (!checkDirectory && name.value !== item.name); });
      if (name) {
        name.focus();
        if (action === "rename") name.select();
      }
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (this.dialogPending) return;
        if (checkDirectory && !singleFile) {
          this.dialog.close();
          void this.navigate(parent(item.path), "files", true);
          return;
        }
        if (removing && !checkDirectory && name.value !== item.name) {
          problem.textContent = "请输入与目标完全一致的名称。";
          problem.hidden = false;
          name.focus();
          return;
        }
        if (action === "rename" && name.value === item.name) return this.dialog.close();
        this.dialogPending = true;
        this.writing = true;
        const controls = form.querySelectorAll("button, input");
        controls.forEach(el => { el.disabled = true; });
        const request = singleFile ? new AbortController() : null;
        const deadline = singleFile ? setTimeout(() => request.abort(), 22000) : null;
        const verifying = checkDirectory;
        submit.textContent = verifying ? "正在核对…" : action === "delete" ? "正在删除…" : "处理中…";
        if (action === "delete") {
          progress.textContent = verifying ? "正在读取这个路径的文件状态…" : singleFile ? "正在等待服务器确认删除结果…" : "正在核对并删除文件夹中的项目…";
          progress.hidden = false;
          singleMeter.hidden = !singleFile || verifying;
        }
        problem.hidden = true;
        try {
          if (verifying) {
            const status = await api(this.url("stat", { path: item.path, root: this.basePath() }), { signal: request.signal });
            if (status.exists === false) {
              this.applyDeletion(item);
              toast("已核对，文件已不在原位置");
            } else if (status.exists === true && status.item?.path === item.path) {
              this.updateItem(status.item, this.account, this.port);
              toast(status.item.rev === item.rev ? "已核对，文件仍在原位置" : "已核对，该路径的项目已变化");
            } else {
              throw new Error("无法确认文件状态，请稍后再核对。");
            }
            this.dialog.close();
            return;
          }
          if (action === "delete" && item.kind === "directory") {
            await this.deletions.start(item, name.value);
            this.dialog.close();
            return;
          }
          const result = await this.change(action, item, name?.value, directory, request?.signal);
          if (action === "delete" && result?.path !== item.path) {
            checkDirectory = true;
            throw new Error("服务器没有返回所选路径的删除结果。请核对目录。");
          }
          this.dialog.close();
          if (action === "delete" || action === "trash") {
            this.applyDeletion(item);
            toast(action === "trash" ? "已移到回收站" : "已彻底删除");
            return;
          }
          if (action === "rename") {
            for (const tab of this.editor.affected(item.path)) this.editor.close(tab, false);
            this.forgetBranch(item.path);
          }
          toast({ touch: "已新建文件", mkdir: "已新建文件夹", rename: "已重命名", purge: "文件已永久删除" }[action]);
          const changedFrom = action === "rename" ? parent(item.path) : directory;
          await this.navigate(changedFrom, item ? this.mode : "files", true);
          if (action === "touch") {
            const created = this.data?.items.find(candidate => candidate.path === result.path);
            if (created) this.editor.open(created);
          }
        } catch (error) {
          const noReply = singleFile && (request.signal.aborted || error instanceof TypeError);
          checkDirectory ||= action === "delete" && (noReply || error.status === 504 || error.status === 404);
          problem.textContent = noReply ? (verifying ? "未收到文件状态，可以稍后再核对。" : "尚未收到服务器确认，请核对文件状态。") : error.message;
          problem.hidden = false;
        } finally {
          clearTimeout(deadline);
          progress.hidden = true;
          singleMeter.hidden = true;
          this.dialogPending = false;
          this.writing = false;
          controls.forEach(el => { el.disabled = false; });
          if (removing) submit.disabled = !checkDirectory && name.value !== item.name;
          name.readOnly = checkDirectory;
          submit.textContent = checkDirectory ? (singleFile ? "核对文件状态" : "核对目录") : title;
          if (checkDirectory) {
            submit.classList.replace("rf-danger", "rf-primary");
            submit.focus();
          }
          if (!this.dialog.open) this.draw();
        }
      });
    }

    forgetBranch(path) {
      for (const key of this.cache.keys()) {
        if (!path || key === path || key.startsWith(path + "/")) {
          this.cache.delete(key);
          this.expanded.delete(key);
        }
      }
    }

    updateItem(item, account, port, root = this.remoteRoot) {
      if (account !== this.account || port !== this.port || root !== this.remoteRoot) return;
      const directory = parent(item.path);
      if (this.mode === "files" && this.path === directory && this.data) {
        this.data.items = this.data.items.map(candidate => candidate.path === item.path ? item : candidate);
        this.addFolders(this.path, this.data);
        this.drawList();
      } else if (this.cache.has(directory)) {
        this.cache.set(directory, this.cache.get(directory).map(candidate => candidate.path === item.path ? item : candidate));
      }
    }

    applyDeletion(item) {
      const directory = parent(item.path);
      const deleted = path => path === item.path || path?.startsWith(item.path + "/");
      for (const tab of this.editor.affected(item.path)) {
        if (tab.saving || this.editor.isDirty(tab)) this.editor.notice(tab, "远程路径已被删除，可以复制此处的草稿。");
        else this.editor.close(tab, false);
      }
      for (const [path, request] of this.expanding) {
        if (path === directory || deleted(path)) {
          request.abort();
          this.expanding.delete(path);
        }
      }
      this.forgetBranch(item.path);
      const siblings = this.cache.get(directory);
      if (siblings) this.cache.set(directory, siblings.filter(child => child.path !== item.path));
      if (deleted(this.selected)) this.selected = directory;
      if (this.actions.clipboard?.scope === this.actions.scope && deleted(this.actions.clipboard.item.path)) {
        this.actions.clipboard = null;
      }
      if (this.mode === "files" && (deleted(this.path) || (this.path === directory && this.loading))) {
        void this.navigate(directory, "files", true);
      } else if (this.mode === "files" && this.path === directory && this.data) {
        this.data = { ...this.data, items: this.data.items.filter(child => child.path !== item.path) };
        if (this.data.truncated) void this.refillDirectory(directory, this.data);
      }
      const previous = directory && this.treeItem(directory);
      if (previous) void this.syncParentMetadata(previous);
    }

    async refillDirectory(path, snapshot) {
      try {
        const data = await api(this.url("list", { path, root: this.basePath() }));
        if (this.data !== snapshot) return;
        this.data = data;
        this.addFolders(path, data);
        this.draw();
      } catch { /* The confirmed local change is already visible. */ }
    }

    async syncParentMetadata(previous) {
      const path = previous.path;
      const token = Symbol();
      this.parentReads.set(path, token);
      try {
        const { item } = await api(this.url("stat", { path, root: this.basePath() }));
        if (!item || this.parentReads.get(path) !== token || this.treeItem(path) !== previous) return;
        if (this.mode === "files" && this.data?.directory?.path === path) this.data.directory = item;
        this.updateItem(item, this.account, this.port);
      } catch { /* A later directory refresh will read fresh metadata. */ }
      finally {
        if (this.parentReads.get(path) === token) this.parentReads.delete(path);
      }
    }

    change(action, item, name, directory, signal) {
      return api(`${API}/operations`, {
        method: "POST", signal,
        body: JSON.stringify({
          action, account: this.account, port: this.port, root: this.basePath(),
          path: item?.path ?? directory ?? this.path, directory, rev: item?.rev, id: item?.id, name, confirm: name,
          kind: action === "delete" ? item?.kind : undefined,
        }),
      });
    }

    async restore(item) {
      if (this.writing) return;
      this.writing = true;
      this.draw();
      try {
        await this.change("restore", item);
        this.cache.delete(parent(item.path));
        toast("已恢复到原位置");
        if (this.mode === "trash") await this.navigate("", "trash", true);
      } catch (error) {
        toast(error.message);
      } finally {
        this.writing = false;
        this.draw();
      }
    }

    async upload(file) {
      if (this.readOnly) return;
      if (this.writing || this.mode !== "files" || !this.data) return;
      if (file.size > this.options.uploadLimit) return toast(`单个文件最多上传 ${fileSize(this.options.uploadLimit)}`);
      const path = this.path;
      const transfer = this.at(".rf-transfer");
      transfer.hidden = false;
      transfer.innerHTML = `<span>${h(file.name)}</span><progress max="100" value="0" aria-label="上传进度"></progress><span>连接中…</span>`;
      const progress = transfer.querySelector("progress");
      const label = transfer.lastElementChild;
      this.writing = true;
      this.draw();
      try {
        await new Promise((resolve, reject) => {
          const request = new XMLHttpRequest();
          request.open("POST", this.url("upload", { path, name: file.name, root: this.basePath() }));
          request.responseType = "json";
          request.setRequestHeader("Content-Type", "application/octet-stream");
          request.upload.addEventListener("progress", event => {
            if (!event.lengthComputable) return;
            progress.value = Math.round(event.loaded / event.total * 100);
            label.textContent = progress.value < 100 ? `${progress.value}%` : "等待服务器确认…";
          });
          request.addEventListener("load", () => request.status === 201 ? resolve() : reject(new Error(request.response?.error || "上传失败。")));
          request.addEventListener("error", () => reject(new Error("上传连接已中断，请刷新并检查目录状态。")));
          request.send(file);
        });
        toast("文件已上传");
        if (this.path === path && this.mode === "files") await this.navigate(path, "files", true);
      } catch (error) {
        toast(error.message);
      } finally {
        this.writing = false;
        transfer.hidden = true;
        this.draw();
      }
    }
  }

  document.addEventListener("click", event => {
    if (menu && !menu.node.contains(event.target) && !menu.trigger.contains(event.target)) closeMenu();
    if (event.target.closest("[data-group-files-from-monitor]")) monitorSelection = { cluster: "group" };
    else if (event.target.closest("[data-ie-files-from-monitor]")) {
      monitorSelection = { cluster: "ie", account: state.gpu.account, port: state.gpu.port };
    } else return;
    void activateView("gpuFiles").catch(error => toast(error.message));
  });
  window.addEventListener("resize", () => closeMenu());
  document.addEventListener("daybook:resize-panes", () => closeMenu());
  window.addEventListener("scroll", event => {
    if (menu && !(event.target instanceof Node && menu.node.contains(event.target))) closeMenu();
  }, true);

  window.ieFileWorkspace = {
    mount(content) {
      closeMenu();
      if (!explorer) explorer = new Explorer(content);
      else if (explorer.root.parentElement !== content) content.replaceChildren(explorer.root);
      explorer.deletions.show(true);
      if (monitorSelection && explorer.options) {
        const choice = monitorSelection;
        monitorSelection = null;
        if (explorer.writing) { toast("文件操作进行中，请完成后再切换集群。"); return; }
        if (choice.cluster !== explorer.cluster || (choice.account && choice.account !== explorer.account) ||
            (choice.port && String(choice.port) !== explorer.port) || explorer.error) {
          explorer.confirmSwitch(() => explorer.selectCluster(choice));
        }
      }
    },
    changeEntry(select) {
      const alias = select.value;
      select.value = state.view === "gpuFiles" ? explorer.targets.ports[0].host : state.groupGpu.config.ssh_host;
      // Keep the enhanced select in sync if the user cancels a terminal switch.
      select.dispatchEvent(new Event("change"));
      if (alias === select.value) return;
      const proceed = () => void switchGroupEntry(alias);
      if (explorer?.cluster === "group") {
        if (explorer.writing || explorer.editor.inScope().some(tab => tab.saving || explorer.editor.isDirty(tab))) {
          return toast("请先保存打开的文件并完成当前操作，再切换入口。");
        }
        if (explorer.terminal.session || explorer.terminal.connecting) {
          if (state.view !== "gpuFiles") {
            if (!confirm("切换入口会断开远程文件中的 Group GPU 登录终端。继续切换？")) return;
            explorer.terminal.close(false);
          } else return explorer.confirmSwitch(proceed);
        }
      }
      proceed();
    },
    entryReady() {
      if (explorer?.cluster === "group") explorer.drawConnection();
    },
    async groupEntryChanged() {
      if (!explorer?.options) return;
      const options = await api(`${API}/config`);
      explorer.options = options;
      if (explorer.cluster === "group") {
        explorer.selectCluster({ cluster: "group" });
      }
    },
    leave() { RemoteRaster.cancel(); closeMenu(); explorer?.deletions.show(false); },
    focusFilter() {
      if (!explorer?.root.isConnected || explorer.dialog.open || document.activeElement?.closest(".rf-terminal-host")) return;
      const { editor, filter } = explorer;
      if (editor.tab?.area) return editor.toggleFind(editor.tab, true);
      if (filter.disabled) return toast("请先打开可用目录。");
      editor.showDirectory();
      filter.focus();
      filter.select();
    },
  };

  document.addEventListener("keydown", event => {
    if (!explorer?.root.isConnected || event.isComposing || document.querySelector("dialog[open]")) return;
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() === "s" && explorer.editor.tab && !event.target.closest?.(".rf-terminal-host")) {
      event.preventDefault();
      void explorer.editor.save(explorer.editor.tab);
    } else if (event.key === "`") {
      event.preventDefault();
      explorer.terminal.toggle();
    }
  });
  window.addEventListener("beforeunload", event => {
    if (!explorer?.editor.dirty) return;
    event.preventDefault();
    event.returnValue = "";
  });
  window.addEventListener("pagehide", () => explorer?.terminal.close(false));
})();
