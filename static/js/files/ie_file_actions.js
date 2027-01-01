/* Commands shared by the directory tree, file table and editor. */
(() => {
  const h = escapeHtml;
  const a = escapeAttribute;
  const parent = path => path.split("/").slice(0, -1).join("/");
  const imageFile = item => item.kind === "file" && RemotePreview.images.test(item.name);
  const formatDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
  const eventLabel = { touch: "新建文件", mkdir: "新建文件夹", save: "保存", upload: "上传", rename: "重命名",
    copy: "复制", move: "移动", trash: "移到回收站", restore: "恢复", purge: "永久删除", delete: "彻底删除" };

  window.IEFileActions = class {
    constructor(explorer) { this.explorer = explorer; }
    get scope() { const { account, port } = this.explorer; return `${account}:${port}:${this.explorer.basePath()}`; }
    permitted(action) {
      return !this.explorer.readOnly || ["open", "edit", "reveal", "images", "find", "properties", "copy-path", "copy-relative"].includes(action);
    }
    canPaste() { return !this.explorer.readOnly && this.clipboard?.scope === this.scope && !this.explorer.writing; }
    url(action, path, params = {}) {
      return this.explorer.url(action, { path, root: this.explorer.basePath(), ...params });
    }

    options(item, renderOption) {
      const option = (action, ...args) => this.permitted(action) && renderOption(action, ...args);
      const directory = item.kind === "directory";
      const normal = directory || item.kind === "file";
      const explorer = this.explorer;
      const root = !item.path;
      const group = children => children.filter(Boolean).join("");
      return [
        group([
          directory && option("open", "打开文件夹", "folder"),
          directory && option("touch", "在此新建文件", "file-plus"),
          directory && option("mkdir", "在此新建文件夹", "folder-plus"),
          item.kind === "file" && option("edit", "打开文件", "file"),
          item.kind === "file" && explorer.downloadLink(item, "rf-menu-item", 'role="menuitem"'),
          option("reveal", "在文件列表中定位", "target", "Shift Alt R"),
          (directory || imageFile(item)) && option("images", "图片预览", "image"),
          directory && option("terminal-here", "在终端中打开此目录", "code"),
        ]),
        group([
          directory && option("find", "在文件夹中搜索", "search", "Shift Alt F"),
          option("timeline", "查看操作时间线", "clock"),
          option("properties", "属性", "columns"),
          directory && option("chat", "添加目录到智能助手", "sparkles"),
        ]),
        group([
          normal && !root && option("cut", "剪切", "scissors", "Ctrl X"),
          normal && !root && option("copy", "复制", "copy", "Ctrl C"),
          directory && option("paste", "粘贴到此处", "clipboard", "Ctrl V", !this.canPaste()),
        ]),
        group([
          option("copy-path", "复制完整路径", "link", "Shift Alt C"),
          option("copy-relative", "复制相对路径", "link", "Shift Alt L"),
        ]),
        normal && !root ? group([
          option("rename", "重命名", "edit", "F2"),
          explorer.cluster === "group" && option("trash", "移到回收站", "trash"),
          option("delete", "彻底删除", "trash", "Del"),
        ]) : "",
      ].filter(Boolean).map(html => `<div class="rf-menu-group" role="group">${html}</div>`).join("");
    }

    async execute(action, item, trigger) {
      if (!this.permitted(action)) return;
      const app = this.explorer;
      if (action === "touch" || action === "mkdir") app.operationDialog(action, null, trigger, item.path);
      if (action === "open") await app.navigate(item.path);
      if (action === "reveal") await app.reveal(item);
      if (action === "edit") app.editor.open(item);
      if (action === "properties") app.editor.open(item, { properties: true });
      if (["rename", "trash", "delete"].includes(action)) app.operationDialog(action, item, trigger);
      if (action === "find") this.search(item, trigger);
      if (action === "images") await this.images(item, trigger);
      if (action === "timeline") await this.timeline(item, trigger);
      if (action === "terminal-here") this.terminalAt(item, trigger);
      if (action === "chat") await this.chat(item);
      if (action === "cut" || action === "copy") {
        if (!item.path || !["directory", "file"].includes(item.kind)) return;
        this.clipboard = { item, scope: this.scope, move: action === "cut" };
        app.drawTree();
        toast(action === "cut" ? "已剪切，选择目标文件夹后粘贴" : "已复制到文件工作区剪贴板");
      }
      if (action === "paste") await this.paste(item);
      if (action === "copy-path" || action === "copy-relative") {
        const path = action === "copy-relative" ? item.path || "." : [app.basePath(), item.path].filter(Boolean).join("/");
        await navigator.clipboard.writeText(path);
        toast("已复制路径");
      }
    }

    modal(title, symbol, body, trigger, wide = false) {
      const app = this.explorer;
      const dialog = app.dialog;
      app.returnFocus = trigger;
      dialog.className = wide ? "rf-dialog rf-dialog-wide" : "rf-dialog";
      dialog.innerHTML = app.heading(title, symbol) + body;
      dialog.showModal();
      return dialog;
    }

    async paste(directory) {
      const app = this.explorer;
      if (!this.canPaste() || directory.kind !== "directory") return;
      const { item, move } = this.clipboard;
      if (move && app.editor.affected(item.path).some(tab => tab.saving || app.editor.isDirty(tab))) {
        throw new Error("源文件有未保存的修改，请先保存再移动。");
      }
      app.writing = true;
      app.editor.showDirectory();
      const status = app.at(".rf-transfer");
      status.textContent = move ? "正在移动项目…" : "正在复制项目…";
      status.hidden = false;
      app.draw();
      try {
        await app.change(move ? "move" : "copy", item, undefined, directory.path);
        if (move) {
          this.clipboard = null;
          for (const tab of app.editor.affected(item.path)) app.editor.close(tab, false);
          const sourceParent = parent(item.path);
          const sourceItems = app.cache.get(sourceParent);
          if (sourceItems) app.cache.set(sourceParent, sourceItems.filter(child => child.path !== item.path));
          app.forgetBranch(item.path);
        }
        toast(move ? "已移动到目标文件夹" : "已复制到目标文件夹");
        await app.navigate(directory.path);
      } finally {
        status.hidden = true;
        app.writing = false;
        app.draw();
      }
    }

    search(item, trigger) {
      const folder = item.path || this.explorer.basePath();
      const dialog = this.modal("在文件夹中搜索", "search", `
        <form class="rf-find-folder">
          <div class="rf-find-field" data-search-field>${icon("search")}<input name="q" type="search" required maxlength="120" placeholder="搜索文件名" aria-label="在文件夹中搜索" autocomplete="off" spellcheck="false" autofocus>${searchClearButton()}</div>
          <label class="rf-hidden"><input name="content" type="checkbox">同时搜索内容</label>
          <button type="submit" class="rf-button rf-primary" disabled>搜索</button>
        </form>
        <div class="rf-action-results" aria-live="polite"></div>`, trigger, true);
      const form = dialog.querySelector("form");
      const view = dialog.querySelector(".rf-action-results");
      const field = form.elements.q, content = form.elements.content;
      const submit = form.querySelector('[type="submit"]');
      let request, composing = false;
      const reset = () => {
        request?.abort();
        request = null;
        view.onclick = null;
        submit.disabled = composing || !field.value.trim();
        field.placeholder = content.checked ? "搜索文件名或文本" : "搜索文件名";
        const hint = content.checked ? "搜索文件名及不超过 128 KiB 的文本文件内容" : "搜索本目录及子目录中的文件名";
        view.innerHTML = `<p>${h(folder)}</p><p>${hint}</p>`;
      };
      field.addEventListener("compositionstart", () => { composing = true; reset(); });
      field.addEventListener("compositionend", () => { composing = false; reset(); });
      field.addEventListener("input", event => { if (!composing && !event.isComposing) reset(); });
      content.addEventListener("change", reset);
      field.addEventListener("keydown", event => {
        if (event.isComposing || event.keyCode === 229 || composing || event.defaultPrevented) return;
        if (event.key === "ArrowDown" && view.querySelector(".rf-result")) {
          event.preventDefault();
          view.querySelector(".rf-result").focus();
        }
      });
      reset();
      form.addEventListener("submit", async event => {
        event.preventDefault();
        const query = field.value.trim();
        if (composing || !query || submit.disabled) return;
        request?.abort();
        const current = new AbortController();
        request = current;
        submit.disabled = true;
        view.onclick = null;
        view.innerHTML = "<p>正在搜索…</p>";
        try {
          const result = await api(this.url("search", item.path, {
            q: query,
            content: content.checked ? "1" : "0",
            hidden: this.explorer.hidden ? "1" : "0",
          }), { signal: current.signal });
          if (current.signal.aborted || !dialog.open || !view.isConnected) return;
          const count = result.results.length;
          const summary = count ? `找到 ${count} 项` : result.truncated ? "已扫描的范围内无匹配" : "未找到匹配项";
          view.innerHTML = `<p>${summary} · ${result.folders} 个目录${result.scanned ? ` · 扫描 ${result.scanned} 个文件` : ""}${result.truncated ? " · 已达到扫描上限，请缩小搜索范围" : ""}</p>` +
            result.results.map((match, index) => `<button class="rf-result" type="button" data-result="${index}">
              <strong>${markSearchText(match.item.name, query)}${match.line ? ` · 第 ${match.line} 行` : ""}</strong><small>${h(match.item.path)}</small>
              ${match.snippet ? `<code>${markSearchText(match.snippet, query)}</code>` : ""}</button>`).join("");
          view.onclick = event => {
            const row = event.target.closest("[data-result]");
            if (!row) return;
            const match = result.results[Number(row.dataset.result)];
            // A result takes focus to its destination, not the original menu trigger.
            this.explorer.returnFocus = null;
            dialog.close();
            if (match.item.kind === "directory") void this.explorer.navigate(match.item.path);
            else this.explorer.editor.open(match.item, { line: match.line });
          };
        } catch (error) {
          if (!current.signal.aborted) view.innerHTML = `<p role="alert">${h(error.message)}</p>`;
        } finally {
          if (request === current) {
            request = null;
            submit.disabled = !field.value.trim();
          }
        }
      });
      dialog.addEventListener("close", () => request?.abort(), { once: true });
    }

    async images(item, trigger) {
      if (imageFile(item)) return this.explorer.editor.open(item);
      const dialog = this.modal("图片预览", "image", '<div class="rf-action-results" role="status"><p>正在读取图片…</p></div>', trigger, true);
      const view = dialog.querySelector(".rf-action-results");
      try {
        const entries = (await api(this.url("list", item.path))).items.filter(imageFile).slice(0, 100);
        if (!entries.length) { view.innerHTML = "<p>这个目录没有可预览的图片。</p>"; return; }
        view.innerHTML = `<div class="rf-gallery"><label><span class="sr-only">选择要预览的图片</span><select>
          ${entries.map((entry, index) => `<option value="${index}">${h(entry.name)}</option>`).join("")}</select></label>
          <figure><img alt=""><figcaption></figcaption></figure></div>`;
        const select = view.querySelector("select");
        const image = view.querySelector("img");
        const caption = view.querySelector("figcaption");
        let pending;
        dialog.addEventListener("close", () => pending?.abort(), {once:true});
        const show = async () => {
          pending?.abort();
          pending = new AbortController();
          const {signal} = pending;
          const entry = entries[Number(select.value)];
          image.alt = entry.name;
          const path = this.url("image", entry.path);
          caption.innerHTML = this.explorer.downloadLink(entry, "rf-button");
          if (!/\.svg$/i.test(entry.name)) { image.src = path; return; }
          image.removeAttribute("src");
          try {
            const response = await RemotePreview.read(path, signal);
            const src = await RemotePreview.svgURL(await response.blob());
            if (!signal.aborted) image.src = src;
          } catch (error) {
            if (!signal.aborted) caption.insertAdjacentHTML("afterbegin", `<p>${h(error.message)}</p>`);
          }
        };
        image.addEventListener("error", () => { caption.insertAdjacentHTML("afterbegin", '<p>无法显示这张图片，可下载查看。</p>'); });
        select.addEventListener("change", show);
        show();
      } catch (error) {
        view.innerHTML = `<p role="alert">${h(error.message)}</p>`;
      }
    }

    async timeline(item, trigger) {
      const dialog = this.modal("操作时间线", "clock", '<div class="rf-action-results" role="status"><p>正在读取操作记录…</p></div>', trigger, true);
      const view = dialog.querySelector(".rf-action-results");
      try {
        const { items } = await api(this.url("timeline", item.path));
        view.innerHTML = items.length ? items.map(row => `<div class="rf-result">
          <strong>${h(eventLabel[row.action] || row.action)} · ${h(formatDate.format(new Date(row.at)))}</strong>
          <small>${h(row.source ? row.source + " → " + row.path : row.path)}</small></div>`).join("") :
          "<p>此处显示通过本机日程本完成的文件操作。当前没有记录。</p>";
      } catch (error) {
        view.innerHTML = `<p role="alert">${h(error.message)}</p>`;
      }
    }

    terminalAt(item, trigger) {
      const terminal = this.explorer.terminal;
      const start = () => { terminal.close(false); terminal.show(item.path); };
      if (!terminal.session && !terminal.connecting) return start();
      const dialog = this.modal("在目录中打开终端", "code", `
        <div class="rf-dialog-body"><p>打开新目录会断开当前终端。</p><strong class="rf-code-value">${h([this.explorer.basePath(), item.path].filter(Boolean).join("/"))}</strong></div>
        <footer class="rf-dialog-foot"><button type="button" class="rf-button" data-rf-action="close" autofocus>取消</button>
        <button type="button" class="rf-button rf-primary" data-open-terminal>断开并打开</button></footer>`, trigger);
      dialog.querySelector("[data-open-terminal]").addEventListener("click", () => { dialog.close(); start(); });
    }

    async chat(item) {
      const { username, cluster, port } = this.explorer;
      const path = [this.explorer.basePath(), item.path].filter(Boolean).join("/");
      await activateView("agent");
      const composer = document.getElementById("agentComposer");
      const reference = `${cluster === "group" ? "Group GPU" : "THU IE GPU"} · ${username} · SSH ${port}\n目录 ${path}`;
      const content = [composer?.value || state.agent.draft, reference].filter(Boolean).join("\n\n");
      saveAgentDraft(content);
      if (composer) {
        composer.value = content;
        autoResizeTextarea(composer);
        composer.focus();
      }
      toast("目录路径已加入消息草稿");
    }
  };
})();
