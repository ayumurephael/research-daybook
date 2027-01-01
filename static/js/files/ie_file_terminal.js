/* A terminal dock bound to the currently selected SSH account and entry. */
(() => {
  const route = "/api/ie-files/terminal/";
  let resources;
  function loadTerminal() {
    if (resources) return resources;
    const include = file => new Promise((resolve, reject) => {
      const css = file.endsWith(".css");
      const node = document.createElement(css ? "link" : "script");
      const url = "/vendor/xterm/" + file;
      node.onload = resolve;
      node.onerror = () => { node.remove(); reject(new Error("无法加载终端界面。")); };
      if (css) { node.rel = "stylesheet"; node.href = url; }
      else node.src = url;
      document.head.append(node);
    });
    resources = Promise.all([include("xterm.js").then(() => include("addon-fit.js")), include("xterm.css")])
      .catch(error => { resources = null; throw error; });
    return resources;
  }

  function post(action, body) {
    return api(route + action, { method: "POST", body: JSON.stringify(body) });
  }

  window.IEFileTerminal = class {
    constructor(explorer) {
      this.explorer = explorer;
      this.host = explorer.at(".rf-terminal-host");
      this.host.hidden = true;
      this.host.innerHTML = `
        <header class="rf-terminal-header"><div><strong>终端</strong><span role="status"></span></div>
          <button class="rf-button" type="button" data-term-connect>${icon("refresh")}重新连接</button>
          <button class="rf-icon-button" type="button" data-term-close title="断开并关闭终端" aria-label="关闭终端">${icon("x")}</button>
        </header>
        <div class="rf-terminal-surface" aria-label="远程 SSH 终端"></div>`;
      this.surface = this.host.querySelector(".rf-terminal-surface");
      this.status = this.host.querySelector('[role="status"]');
      this.connectButton = this.host.querySelector("[data-term-connect]");
      this.connectButton.addEventListener("click", () => { void this.connect(); });
      this.host.querySelector("[data-term-close]").addEventListener("click", () => this.close());
      this.epoch = 0;
      this.input = "";
    }

    get visible() { return !this.host.hidden; }
    toggle() {
      if (this.explorer.readOnly) return;
      if (this.visible) this.close();
      else if (this.explorer.remoteRoot) this.show(this.explorer.mode === "trash" ? "" : this.explorer.path);
    }

    show(directory) {
      if (this.explorer.readOnly) return;
      this.directory = directory;
      this.host.hidden = false;
      const button = this.explorer.at('[data-rf-action="terminal"]');
      button?.setAttribute("aria-pressed", "true");
      void this.connect();
      if (matchMedia("(max-width: 979px)").matches) this.host.scrollIntoView({ block: "nearest" });
    }

    dimensions() {
      return {
        cols: Math.min(500, Math.max(10, this.term.cols)),
        rows: Math.min(150, Math.max(3, this.term.rows)),
      };
    }

    setStatus(message) {
      this.status.textContent = message;
      this.connectButton.hidden = Boolean(this.session || this.connecting);
    }

    async connect() {
      if (this.session || this.connecting || !this.explorer.account || this.explorer.readOnly) return;
      const epoch = ++this.epoch;
      const { account, port, username } = this.explorer;
      this.connecting = true;
      this.setStatus(`正在连接 ${username} · SSH ${port}…`);
      try {
        const font = getComputedStyle(this.host).getPropertyValue("--font-code").trim() || "monospace";
        await Promise.all([
          loadTerminal(),
          document.fonts.load(`14px ${font}`, "M中文").catch(() => {}),
        ]);
        if (epoch !== this.epoch) return;
        this.term?.dispose();
        this.surface.replaceChildren();
        const term = new window.Terminal({
          fontFamily: font, fontSize: 14, lineHeight: 1.15,
          fontWeight: "400",
          cursorBlink: true, scrollback: 2500,
          theme: { background: "#172238", foreground: "#e6ebf9", cursor: "#c2d2fc",
            selectionBackground: "#3b6fa2", selectionForeground: "#ffffff",
            black: "#182237", blue: "#90aaff",
            green: "#a6dbc2", cyan: "#a2dae6", magenta: "#d4b2ee", red: "#fb9e9f", yellow: "#f4d3a0" },
        });
        this.term = term;
        const fit = new window.FitAddon.FitAddon();
        term.loadAddon(fit);
        term.open(this.surface);
        fit.fit();
        this.observer?.disconnect();
        this.observer = new ResizeObserver(() => {
          if (!this.visible || !this.host.isConnected) return;
          fit.fit();
          this.schedule(0);
        });
        this.observer.observe(this.surface);
        term.onData(data => {
          if (!this.session) return;
          if (this.input.length + data.length > 65_536) {
            this.setStatus("一次粘贴过长，请分段输入。");
            return;
          }
          this.input += data;
          this.schedule(0);
        });
        const result = await post("open", { account, port, directory: this.directory, root: this.explorer.basePath(), ...this.dimensions() });
        if (epoch !== this.epoch) {
          this.release(result.session);
          return;
        }
        this.connecting = false;
        this.session = result.session;
        const current = this.directory == null ? "" : ` · ${[this.explorer.basePath(), this.directory].filter(Boolean).join("/")}`;
        this.setStatus(`${username} · SSH ${port}${current}`);
        term.focus();
        this.schedule(0);
      } catch (error) {
        if (epoch !== this.epoch) return;
        this.connecting = false;
        this.setStatus(error.message);
      }
    }

    schedule(delay) {
      clearTimeout(this.timer);
      if (this.session && !this.inFlight) this.timer = setTimeout(() => { void this.pump(); }, delay);
    }

    async pump() {
      if (!this.session || this.inFlight) return;
      const session = this.session;
      this.inFlight = true;
      let split = Math.min(this.input.length, 4096);
      if (split < this.input.length && /[\uD800-\uDBFF]/.test(this.input[split - 1])) split--;
      const input = this.input.slice(0, split);
      this.input = this.input.slice(split);
      let delay = 360;
      try {
        const result = await post("io", { session, input, ...this.dimensions() });
        if (session !== this.session) return;
        if (result.data) {
          this.term.write(Uint8Array.from(atob(result.data), char => char.charCodeAt(0)));
          delay = 100;
        }
        if (result.closed) {
          this.session = null;
          this.setStatus("SSH 会话已结束");
        }
      } catch (error) {
        if (session === this.session) {
          this.session = null;
          this.input = "";
          this.release(session);
          this.setStatus(error.message);
        }
      } finally {
        this.inFlight = false;
        this.schedule(this.input ? 0 : delay);
      }
    }

    release(session) {
      if (!session) return;
      void fetch(route + "close", { method: "POST", keepalive: true,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session }) }).catch(() => {});
    }

    close(returnFocus = true) {
      if (!this.visible) return;
      this.epoch++;
      clearTimeout(this.timer);
      this.release(this.session);
      this.session = null;
      this.connecting = false;
      this.input = "";
      this.observer?.disconnect();
      this.term?.dispose();
      this.term = null;
      this.surface.replaceChildren();
      this.host.hidden = true;
      const button = this.explorer.at('[data-rf-action="terminal"]');
      button?.setAttribute("aria-pressed", "false");
      if (returnFocus) button?.focus({ preventScroll: true });
    }
  };
})();
