/* Directory deletion progress is counted by the server and survives a page refresh. */
(() => {
  const count = new Intl.NumberFormat("zh-CN");
  const active = job => !["complete", "failed"].includes(job.phase);
  const phaseName = { connecting: "连接中", scanning: "正在扫描", deleting: "正在删除", complete: "删除完成", failed: "删除已停止" };

  window.IEFileDeletions = class {
    constructor(explorer) {
      this.explorer = explorer;
      this.host = explorer.at(".rf-delete-jobs");
      this.jobs = new Map();
      this.rows = new Map();
      this.visible = true;
      try { this.dismissed = new Set(JSON.parse(sessionStorage.getItem("ieDismissedDeletes") || "[]")); }
      catch { this.dismissed = new Set(); }
      this.host.addEventListener("click", event => {
        const key = event.target.closest("[data-dismiss-delete]")?.dataset.dismissDelete;
        if (!key || !this.jobs.has(key) || active(this.jobs.get(key))) return;
        this.dismissed.add(key);
        try { sessionStorage.setItem("ieDismissedDeletes", JSON.stringify([...this.dismissed].slice(-100))); } catch {}
        this.draw();
      });
      document.addEventListener("visibilitychange", () => this.sync());
    }

    scope() {
      const app = this.explorer;
      return app.remoteRoot && !app.readOnly ? JSON.stringify([app.account, app.port, app.remoteRoot]) : "";
    }

    sync() {
      const scope = this.scope();
      clearTimeout(this.timer);
      if (this.scopeKey !== scope) {
        this.scopeKey = scope;
        this.jobs.clear();
        this.offline = false;
        this.draw();
      }
      this.read?.abort();
      if (scope && this.visible && !document.hidden) void this.poll();
    }

    async poll() {
      const app = this.explorer;
      const scope = this.scopeKey;
      const request = new AbortController();
      this.read = request;
      const timeout = setTimeout(() => request.abort(), 7000);
      try {
        const data = await api(app.url("delete-jobs", { root: app.remoteRoot }), { signal: request.signal });
        if (this.read !== request || this.scope() !== scope) return;
        this.offline = false;
        const previous = this.jobs;
        this.jobs = new Map(data.jobs.map(job => [job.id, job]));
        for (const job of this.jobs.values()) {
          const last = previous.get(job.id);
          if (job.phase === "complete" && last && active(last)) {
            void this.finish(job);
            toast("已彻底删除 " + job.path.split("/").at(-1));
          }
        }
        for (const [id, job] of previous) {
          if ((active(job) || job.untracked) && !this.jobs.has(id)) {
            this.jobs.set(id, { ...job, phase: "failed", untracked: true, message: "进度记录已不可用，请刷新原目录核对。" });
          }
        }
        this.draw();
      } catch {
        if (this.read === request && this.scope() === scope) { this.offline = true; this.draw(); }
      } finally {
        clearTimeout(timeout);
        if (this.read === request && this.scopeKey === scope && this.visible && !document.hidden) {
          const running = [...this.jobs.values()].some(active);
          this.timer = setTimeout(() => void this.poll(), running ? 800 : 5000);
        }
      }
    }

    async finish(job) {
      const app = this.explorer;
      const scope = this.scope();
      const item = app.treeItem(job.path);
      if (item && item.rev !== job.rev) {
        try {
          const status = await api(app.url("stat", { path: job.path, root: job.root }));
          if (scope !== this.scope()) return;
          if (status.exists) { app.updateItem(status.item, app.account, app.port); app.draw(); return; }
        } catch { return; }
      }
      app.applyDeletion({ path: job.path, kind: "directory" });
      app.draw();
    }

    async start(item, name) {
      const app = this.explorer;
      const payload = { account: app.account, port: app.port, root: app.basePath(), path: item.path,
        kind: "directory", confirm: name, rev: item.rev, requestId: crypto.randomUUID() };
      const request = new AbortController();
      const timer = setTimeout(() => request.abort(), 12000);
      try {
        const job = await api("/api/ie-files/delete-jobs", {
          method: "POST", body: JSON.stringify(payload), signal: request.signal,
        });
        if (!job.id || job.path !== item.path || job.root !== payload.root) throw new Error("无法确认删除任务。");
        this.jobs.set(job.id, job);
        this.draw();
      } catch (error) {
        if (request.signal.aborted || error instanceof TypeError) throw new Error("未收到任务回执，请先查看删除进度，再核对原目录。");
        throw error;
      } finally {
        clearTimeout(timer);
        this.sync();
      }
    }

    draw() {
      for (const [key, row] of this.rows) {
        if (!this.jobs.has(key) || this.dismissed.has(key)) { row.remove(); this.rows.delete(key); }
      }
      for (const job of this.jobs.values()) {
        if (this.dismissed.has(job.id)) continue;
        let row = this.rows.get(job.id);
        if (!row) {
          row = document.createElement("section");
          row.className = "rf-delete-job";
          row.innerHTML = '<div class="rf-job-text"><strong></strong><span class="rf-job-phase"></span></div>' +
            '<span class="rf-job-count"></span><progress></progress><small></small>' +
            '<button type="button" class="rf-icon-button rf-job-dismiss" title="收起结果" aria-label="收起删除结果">×</button>';
          row.querySelector("button").dataset.dismissDelete = job.id;
          this.rows.set(job.id, row);
          this.host.append(row);
        }
        row.dataset.phase = job.phase;
        const fullName = job.root + "/" + job.path;
        const name = row.querySelector("strong");
        name.textContent = job.path;
        name.title = fullName;
        row.querySelector(".rf-job-phase").textContent = phaseName[job.phase];
        const meter = row.querySelector("progress");
        meter.setAttribute("aria-label", job.path + " 删除进度");
        const determined = Number.isInteger(job.total) && job.total > 0;
        if (determined) { meter.max = job.total; meter.value = job.removed; }
        else meter.removeAttribute("value");
        meter.hidden = !determined && job.phase === "failed";
        const counter = determined ? `${count.format(job.removed)} / ${count.format(job.total)} 项`
          : job.phase === "connecting" ? "正在连接服务器" : `已扫描 ${count.format(job.scanned)} 项`;
        row.querySelector(".rf-job-count").textContent = counter;
        meter.setAttribute("aria-valuetext", phaseName[job.phase] + "，" + counter);
        const stale = Math.max(0, Math.floor(Date.now() / 1000 - job.updated));
        const note = job.message || (active(job) && this.offline ? "正在重新连接进度服务…" :
          active(job) && stale >= 12 ? `已 ${stale} 秒未收到新的计数，正在等待服务器。` : "");
        row.querySelector("small").textContent = note;
        row.querySelector("small").hidden = !note;
        row.querySelector("button").hidden = active(job);
      }
      this.host.hidden = !this.rows.size;
    }

    show(visible) { this.visible = visible; this.sync(); }
  };
})();
