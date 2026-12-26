/* File tabs, textual editing and SFTP metadata. */
(() => {
  const h = escapeHtml;
  const a = escapeAttribute;
  const formatTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "medium" });
  const date = value => value == null ? "—" : formatTime.format(new Date(value * 1000));
  const readOnly = {
    shared: "共享区为只读，可查找文字或下载文件。",
    binary: "此文件无法以 UTF-8 文本打开。你可以下载并使用对应的工具查看。",
    large: "该文件超过 1 MiB。以下为前 192 KiB，可下载完整文件。",
    mixed: "文件包含混合换行符，以只读方式展示，避免保存时更改原格式。",
  };
  const btn = (action, label, glyph, extra = "", cls = "rf-button") =>
    `<button type="button" class="${cls}" data-ed="${action}" ${extra}>${typeof glyph === "object" ? daybookFileTypes.glyph(glyph.name,glyph.kind) : glyph ? icon(glyph) : ""}${h(label)}</button>`;
  const label = kind => ({ file: "文件", directory: "文件夹", link: "符号链接" })[kind] || "特殊文件";
  const docPath = (root, path) => [root, path].filter(Boolean).join("/");

  window.IEFileEditor = class {
    constructor(explorer) {
      this.explorer = explorer;
      this.host = explorer.at(".rf-editor-host");
      this.host.innerHTML = '<div class="rf-tabs" role="tablist" aria-label="打开的文件" hidden></div><div class="rf-documents"></div>';
      this.tabbar = this.host.querySelector(".rf-tabs");
      this.panels = this.host.querySelector(".rf-documents");
      this.directory = explorer.at(".rf-directory");
      this.tabs = new Map();
      this.host.addEventListener("click", event => this.click(event));
      this.host.addEventListener("keydown", event => this.keydown(event));
    }

    get scope() { return JSON.stringify([this.explorer.account, this.explorer.port, this.explorer.basePath()]); }
    get tab() { return this.tabs.get(this.active); }
    get dirty() { return [...this.tabs.values()].some(tab => this.isDirty(tab)); }
    isDirty(tab) { return !!tab.area && tab.area.value !== tab.baseline; }
    inScope() { return [...this.tabs.values()].filter(tab => tab.scope === this.scope); }
    affected(path) { return this.inScope().filter(tab => tab.item.path === path || tab.item.path.startsWith(path + "/")); }

    showDirectory(refocus = false) {
      if (!this.active) return;
      this.active = null;
      this.drawTabs(refocus);
    }

    open(item, { properties = false, line = null } = {}) {
      const key = this.scope + item.path;
      let tab = this.tabs.get(key);
      if (!tab) {
        const panel = document.createElement("section");
        panel.className = "rf-doc-panel";
        panel.setAttribute("role", "tabpanel");
        panel.setAttribute("aria-label", item.name);
        this.panels.append(panel);
        tab = { key, scope: this.scope, username: this.explorer.username, account: this.explorer.account, port: this.explorer.port,
          root: this.explorer.basePath(), item, panel, focusOnLoad: !properties, props: properties || item.kind !== "file" };
        this.tabs.set(key, tab);
        if (item.kind === "file") void this.load(tab);
        else this.drawPanel(tab);
      } else if (properties) {
        tab.props = true;
        this.drawProperties(tab);
      }
      this.active = key;
      this.drawTabs();
      if (line) this.jump(tab, line);
      if (!properties && tab.area) tab.area.focus({ preventScroll: true });
    }

    drawTabs(restoreFocus = false) {
      const visible = this.inScope();
      if (this.active && this.tab?.scope !== this.scope) this.active = null;
      const dir = !this.tab;
      this.tabbar.hidden = !visible.length;
      this.directory.hidden = !dir;
      for (const tab of this.tabs.values()) tab.panel.hidden = tab !== this.tab;
      this.tabbar.innerHTML = `
        ${btn("directory", "目录", "folder", `role="tab" aria-selected="${dir}"`, "rf-tab-directory")}
        ${visible.map(tab => `<div class="rf-tab-wrap ${tab === this.tab ? "is-active" : ""}" data-ed-key="${a(tab.key)}">
          ${btn("tab", tab.item.name, tab.item, `role="tab" aria-selected="${tab === this.tab}" title="${a(docPath(tab.root, tab.item.path))}"`, "rf-tab")}
          ${btn("close-tab", "", this.isDirty(tab) ? "radio" : "x", `aria-label="${this.isDirty(tab) ? "有未保存修改，关闭" : "关闭"} ${a(tab.item.name)}"`, "rf-tab-close")}
        </div>`).join("")}`;
      const selected = this.tabbar.querySelector('[aria-selected="true"]');
      if (selected) {
        const box = this.tabbar.getBoundingClientRect();
        const position = selected.getBoundingClientRect();
        if (position.left < box.left) this.tabbar.scrollLeft += position.left - box.left;
        else if (position.right > box.right) this.tabbar.scrollLeft += position.right - box.right + 28;
        if (restoreFocus) selected.focus({ preventScroll: true });
      }
      if (this.tab?.area) { this.updateCursor(this.tab); this.tab.surface?.paint(); }
      this.explorer.drawTree();
    }

    async load(tab) {
      tab.request?.abort();
      const request = new AbortController();
      tab.request = request;
      tab.loading = true;
      tab.message = "";
      this.drawPanel(tab);
      try {
        const query = new URLSearchParams({ account: tab.account, port: tab.port, root: tab.root, path: tab.item.path });
        const result = await api(`/api/ie-files/document?${query}`, { signal: request.signal });
        if (request.signal.aborted) return;
        Object.assign(tab, { item: result.item, data: result, baseline: result.text ?? "" });
      } catch (error) {
        if (request.signal.aborted) return;
        tab.message = error.message;
        tab.data = null;
      } finally {
        if (!request.signal.aborted) {
          tab.loading = false;
          this.drawPanel(tab);
          this.drawTabs();
          if (tab.pendingLine) this.jump(tab, tab.pendingLine);
          if (tab.focusOnLoad && tab === this.tab) tab.area?.focus({ preventScroll: true });
          tab.focusOnLoad = false;
        }
      }
    }

    drawPanel(tab) {
      const { panel, item, data } = tab;
      tab.surface?.dispose();
      tab.surface = null;
      tab.area = null;
      const text = data?.text != null;
      const language = text ? daybookFileTypes.language(item.name, data.text.slice(0,220).split("\n",1)[0]) : null;
      panel.innerHTML = `
        <header class="rf-doc-toolbar">
          <span class="rf-doc-path" title="${a(docPath(tab.root, item.path))}">${h(docPath(tab.root, item.path))}</span>
          <div class="rf-doc-actions">
            ${text ? btn("find", "查找", "search") : ""}
            ${item.kind === "file" ? btn("properties", "属性", "columns", `aria-pressed="${tab.props}"`) : ""}
            ${item.kind === "file" ? btn("reload", "", "refresh", 'title="从服务器重新读取" aria-label="从服务器重新读取"', "rf-icon-button") : ""}
            ${btn("more", "", "more-horizontal", 'title="文件操作" aria-label="文件操作" aria-haspopup="menu" aria-expanded="false"', "rf-icon-button")}
            ${text && !data.readOnly ? btn("save", "保存", "check", 'disabled title="Ctrl / Cmd + S"', "rf-button rf-primary") : ""}
          </div>
        </header>
        <div class="rf-find" hidden><label>${icon("search")}<input type="search" placeholder="在文件中查找" aria-label="在文件中查找" /></label>
          ${btn("next", "下一个", "chevron-right")}<span role="status"></span>${btn("hide-find", "", "x", 'aria-label="关闭查找"', "rf-icon-button")}</div>
        <div class="rf-doc-body ${tab.props ? "has-properties" : ""} ${item.kind !== "file" ? "properties-only" : ""}">
          <div class="rf-editor-surface">
            ${tab.loading ? '<div class="rf-empty" role="status"><span class="loading-indicator" aria-hidden="true"></span>正在读取文件…</div>' :
              text ? '<div class="rf-text-area"><pre class="rf-line-numbers" aria-hidden="true"></pre><div class="rf-code-stack"><span class="rf-current-line" aria-hidden="true" hidden></span><pre class="rf-highlight" aria-hidden="true"><code></code></pre><textarea spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off" wrap="off"></textarea></div></div>' :
                `<div class="rf-empty"><span class="rf-empty-icon">${daybookFileTypes.glyph(item.name,item.kind)}</span><strong>${h(item.name)}</strong><p>${h(tab.message || readOnly[data?.readOnly] || "")}</p>${item.kind === "file" ? this.explorer.downloadLink(item, "rf-button", "", tab) : ""}</div>`}
          </div>
          <aside class="rf-properties" aria-label="文件属性" ${tab.props ? "" : "hidden"}></aside>
        </div>
        <div class="rf-doc-notice" role="status" hidden></div>
        <footer class="rf-doc-status"><span>${language ? `<span class="rf-language">${h(language.label)}</span>` : ""}${h(data?.encoding || label(item.kind))} ${data?.newline ? `· ${h(data.newline)}` : ""}</span><span class="rf-cursor"></span></footer>`;
      panel.querySelector(".rf-find input").addEventListener("keydown", event => {
        if (event.key === "Enter") {
          event.preventDefault();
          this.find(tab);
        }
      });
      if (text) {
        const area = panel.querySelector("textarea");
        tab.area = area;
        area.value = tab.baseline;
        area.setSelectionRange(0,0);
        tab.lineCount = area.value.split("\n").length;
        area.readOnly = Boolean(data.readOnly);
        area.setAttribute("aria-label", `${area.readOnly ? "预览" : "编辑"} ${item.name}`);
        const gutter = panel.querySelector(".rf-line-numbers");
        tab.surface = new DaybookCodeSurface(area,language,() => this.drawGutter(tab,gutter));
        area.addEventListener("input", () => {
          tab.lineCount = area.value.split("\n").length;
          this.updateCursor(tab);
          this.updateSave(tab);
          const dirty = this.isDirty(tab);
          if (tab.wasDirty !== dirty) {
            tab.wasDirty = dirty;
            this.drawTabs();
          }
        });
        for (const event of ["click", "keyup", "select"]) area.addEventListener(event, () => this.updateCursor(tab));
        this.updateCursor(tab);
      }
      this.drawProperties(tab);
      this.notice(tab, tab.message || (text ? readOnly[data.readOnly] : ""));
    }

    drawProperties(tab) {
      const { item, panel } = tab;
      const aside = panel.querySelector(".rf-properties");
      if (!aside) return;
      aside.hidden = !tab.props;
      panel.querySelector(".rf-doc-body").classList.toggle("has-properties", tab.props);
      panel.querySelector('[data-ed="properties"]')?.setAttribute("aria-pressed", String(tab.props));
      const properties = [
        ["名称", item.name], ["类型", label(item.kind)], ["账号 / 入口", `${tab.username} · ${tab.port}`],
        ["路径", docPath(tab.root, item.path)], ["大小", item.kind !== "directory" && item.size != null ? item.size.toLocaleString("en-US") + " B" : "—"],
        ["修改时间", date(item.modified)], ["访问时间", date(item.accessed)], ["所有者 UID", item.uid ?? "—"],
        ["所属组 GID", item.gid ?? "—"], ["权限", item.permissions ? `${item.permissions} · ${item.mode}` : "—"],
      ];
      if (tab.data?.encoding) properties.push(["编码", tab.data.encoding], ["换行", tab.data.newline]);
      const short = new Set(["类型", "大小", "所有者 UID", "所属组 GID", "编码", "换行"]);
      aside.innerHTML = `<h3>属性</h3><dl>${properties.map(([key, value]) =>
        `<div class="${short.has(key) ? "rf-prop-short" : ""}"><dt>${h(key)}</dt><dd${key === "路径" || key === "权限" ? ' class="rf-code-value"' : ""}>${h(value)}</dd></div>`).join("")}</dl>`;
    }

    updateCursor(tab) {
      const left = tab.area.value.slice(0, tab.area.selectionStart);
      const cursorLine = left.split("\n").length;
      tab.surface?.markLine(cursorLine - 1);
      this.drawGutter(tab, tab.panel.querySelector(".rf-line-numbers"));
      tab.panel.querySelector(".rf-cursor").textContent = `行 ${cursorLine}，列 ${left.length - left.lastIndexOf("\n")} · ${tab.lineCount} 行`;
    }

    drawGutter(tab, gutter) {
      const lines = tab.lineCount;
      const first = Math.max(0, Math.floor(tab.area.scrollTop / 22) - 1);
      const count = Math.min(lines - first, Math.ceil(tab.area.clientHeight / 22) + 4);
      const start = Math.min(first, Math.max(0, lines - 1));
      const visible = `${lines}:${start}:${count}`;
      if (gutter.dataset.visible !== visible) {
        gutter.dataset.visible = visible;
        gutter.innerHTML = `<span style="height:${lines * 22}px"><span style="top:${start * 22}px">${Array.from({ length: Math.max(0, count) }, (_, n) => start + n + 1).join("\n")}</span></span>`;
      }
      gutter.scrollTop = tab.area.scrollTop;
    }

    updateSave(tab) {
      const save = tab.panel.querySelector('[data-ed="save"]');
      if (save) {
        save.disabled = tab.saving || !this.isDirty(tab);
        save.lastChild.textContent = tab.saving ? "保存中…" : "保存";
      }
    }

    notice(tab, message, error = false) {
      const node = tab.panel.querySelector(".rf-doc-notice");
      node.textContent = message || "";
      node.hidden = !message;
      node.dataset.error = String(error);
    }

    async save(tab) {
      if (!tab?.data?.version || tab.saving || !this.isDirty(tab) || tab.data.readOnly) return;
      const text = tab.area.value;
      tab.saving = true;
      this.updateSave(tab);
      this.notice(tab, "");
      try {
        const result = await api("/api/ie-files/save", { method: "POST", body: JSON.stringify({
          account: tab.account, port: tab.port, root: tab.root, path: tab.item.path, version: tab.data.version, text,
        }) });
        tab.data = result;
        tab.item = result.item;
        tab.baseline = result.text;
        tab.wasDirty = this.isDirty(tab);
        this.drawProperties(tab);
        this.explorer.updateItem(result.item, tab.account, tab.port, tab.root);
        this.notice(tab, "已保存到服务器。");
      } catch (error) {
        this.notice(tab, error.message, true);
      } finally {
        tab.saving = false;
        this.updateSave(tab);
        this.drawTabs();
      }
    }

    find(tab) {
      const field = tab.panel.querySelector(".rf-find input");
      const needle = field.value;
      if (!needle || !tab.area) return;
      const text = tab.area.value;
      const index = text.indexOf(needle, tab.area.selectionEnd);
      const found = index >= 0 ? index : text.indexOf(needle);
      tab.panel.querySelector(".rf-find [role='status']").textContent = found < 0 ? "无匹配" : "";
      if (found >= 0) {
        tab.area.focus({ preventScroll: true });
        tab.area.setSelectionRange(found, found + needle.length);
        tab.area.scrollTop = Math.max(0, (text.slice(0, found).split("\n").length - 3) * 22);
        this.updateCursor(tab);
      }
    }

    jump(tab, line) {
      if (!tab.area) { tab.pendingLine = line; return; }
      tab.pendingLine = null;
      const lines = tab.area.value.split("\n");
      if (line < 1 || line > lines.length) return;
      const start = lines.slice(0, line - 1).reduce((offset, text) => offset + text.length + 1, 0);
      tab.area.setSelectionRange(start, start + lines[line - 1].length);
      tab.area.scrollTop = Math.max(0, (line - 3) * 22);
      this.updateCursor(tab);
    }

    toggleFind(tab, show) {
      const bar = tab.panel.querySelector(".rf-find");
      bar.hidden = !show;
      if (show) bar.querySelector("input").focus();
      else tab.area?.focus();
    }

    close(tab, refocus = true) {
      if (!tab || tab.saving) return;
      const remaining = this.inScope().filter(item => item !== tab);
      if (this.active === tab.key) this.active = remaining.at(-1)?.key || null;
      tab.request?.abort();
      tab.surface?.dispose();
      tab.panel.remove();
      this.tabs.delete(tab.key);
      this.drawTabs(refocus);
    }

    confirmDiscard(tab, action, run) {
      if (!this.isDirty(tab)) return run();
      const dialog = this.explorer.dialog;
      this.explorer.returnFocus = document.activeElement;
      dialog.className = "rf-dialog";
      dialog.innerHTML = this.explorer.heading(action, "file") + `
        <div class="rf-dialog-body"><p>「${h(tab.item.name)}」有未保存的修改。继续会丢弃当前草稿。</p></div>
        <footer class="rf-dialog-foot"><button type="button" class="rf-button" data-rf-action="close" autofocus>保留草稿</button><button type="button" class="rf-button rf-danger" data-discard>${h(action)}</button></footer>`;
      dialog.querySelector("[data-discard]").addEventListener("click", () => { dialog.close(); run(); });
      dialog.showModal();
    }

    click(event) {
      const target = event.target.closest("[data-ed]");
      if (!target || target.disabled) return;
      event.stopPropagation();
      const action = target.dataset.ed;
      const tab = this.tabs.get(target.closest("[data-ed-key]")?.dataset.edKey) || this.tab;
      if (action === "directory") this.showDirectory(true);
      if (action === "tab") { this.active = tab.key; this.drawTabs(true); }
      if (action === "close-tab" && !tab.saving) this.confirmDiscard(tab, "丢弃并关闭", () => this.close(tab));
      if (action === "reload" && !tab.saving) this.confirmDiscard(tab, "重新读取", () => { void this.load(tab); });
      if (action === "save") void this.save(tab);
      if (action === "properties") { tab.props = !tab.props; this.drawProperties(tab); }
      if (action === "more") this.explorer.openMenu(tab.item, target, false);
      if (action === "find") this.toggleFind(tab, true);
      if (action === "hide-find") this.toggleFind(tab, false);
      if (action === "next") this.find(tab);
    }

    keydown(event) {
      if (event.target.matches('[role="tab"]') && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        const tabs = [...this.tabbar.querySelectorAll('[role="tab"]')];
        const current = tabs.indexOf(event.target);
        const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 :
          (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        event.preventDefault();
        tabs[next].click();
        return;
      }
      const tab = this.tab;
      if (event.isComposing || !tab?.area) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        this.toggleFind(tab, true);
      }
      if (event.target === tab.area && !tab.area.readOnly && event.key === "Tab" && !event.shiftKey) {
        event.preventDefault();
        tab.area.setRangeText("  ", tab.area.selectionStart, tab.area.selectionEnd, "end");
        tab.area.dispatchEvent(new Event("input"));
      }
    }
  };
})();
