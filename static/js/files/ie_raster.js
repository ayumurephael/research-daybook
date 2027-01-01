/* One speculative file handle per page. Only a click can request the body. */
(() => {
  const limit = 32 * 1024 * 1024;
  const accepts = item => item.kind === "file" && /\.(png|jpe?g|webp)$/i.test(item.name) &&
    item.size > 0 && item.size <= limit;
  let hint, dwell;

  function cancel() {
    clearTimeout(dwell);
    if (!hint) return;
    clearTimeout(hint.timer);
    hint.controller.abort();
    hint = undefined;
  }

  function request(path, signal, mode) {
    return fetch(path, {signal, headers: {"X-Preview-Mode": mode}, cache: "no-store"});
  }

  function bind(explorer) {
    const selector = '[data-rf-action="tree-file"],button[data-rf-action="item"]';
    explorer.root.addEventListener("pointerover", event => {
      const button = event.target.closest(selector);
      if (!button || button.contains(event.relatedTarget) || event.buttons || event.pointerType !== "mouse") return;
      cancel();
      const item = button.dataset.rfPath ? explorer.treeItem(button.dataset.rfPath) :
        explorer.data?.items.find(row => row.path === button.dataset.rfKey);
      if (!item || !accepts(item) || explorer.editor.affected(item.path).length) return;
      const scope = explorer.editor.scope;
      dwell = setTimeout(() => {
        if (!button.isConnected || !button.matches(":hover") || scope !== explorer.editor.scope ||
            explorer.writing || explorer.dialog.open || document.hidden) return;
        const controller = new AbortController();
        const path = explorer.url("raster", {path:item.path, root:explorer.basePath()});
        hint = {controller, scope, item, timer:setTimeout(cancel, 2850),
          response:request(path, controller.signal, "prepare").catch(() => null)};
      }, 190);
    });
    explorer.root.addEventListener("pointerout", event => {
      const button = event.target.closest(selector);
      if (button && !button.contains(event.relatedTarget)) cancel();
    });
    document.addEventListener("visibilitychange", () => { if (document.hidden) cancel(); });
    window.addEventListener("pagehide", cancel);
  }

  async function open(tab, path, signal) {
    const ready = hint;
    if (ready && ready.scope === tab.scope && ready.item.path === tab.item.path && ready.item.rev === tab.item.rev) {
      hint = undefined;
      clearTimeout(ready.timer);
      const abort = () => ready.controller.abort();
      signal.addEventListener("abort", abort, {once:true});
      try {
        const response = await ready.response;
        const token = response?.headers.get("X-Preview-Intent");
        if (token && response.ok && !signal.aborted) {
          const result = await api("/api/ie-files/activate", {signal,headers:{"X-Preview-Intent":token}});
          if (result.ready) return response;
        }
      } catch (error) {
        if (signal.aborted) throw error;
      }
      signal.removeEventListener("abort", abort);
      abort();
    }
    cancel();
    return request(path, signal, "open");
  }

  async function receive(tab, path, signal, show) {
    const response = await open(tab, path, signal);
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || "图片读取失败，请重试。");
    }
    const bytes = Number(response.headers.get("X-Preview-Bytes"));
    const type = response.headers.get("X-Preview-Type");
    if (!Number.isInteger(bytes) || bytes < 1 || bytes > limit || !/^image\/(jpeg|png|webp)$/.test(type)) {
      throw new Error("图片信息不完整，请重新读取。");
    }
    const rev = response.headers.get("X-Preview-Rev");
    const stream = response.body.getReader();
    const header = new Uint8Array(4);
    const body = new Uint8Array(bytes + 2);
    let thumb, received = 0, position = 0, last = -1;
    const failure = () => new Error("图片传输中断、格式无效或文件已变化，请重新读取。");
    try {
      for (;;) {
        const {done, value} = await stream.read();
        if (done) break;
        let offset = 0;
        if (position < 4) {
          offset = Math.min(4 - position, value.length);
          header.set(value.subarray(0,offset),position);
          position += offset;
          if (position < 4) continue;
          const length = new DataView(header.buffer).getUint32(0);
          if (length > 240 * 1024) throw failure();
          thumb = new Uint8Array(length);
        }
        if (position < 4 + thumb.length) {
          const n = Math.min(4 + thumb.length - position, value.length - offset);
          thumb.set(value.subarray(offset,offset+n),position-4);
          position += n;
          offset += n;
          if (position === 4 + thumb.length && !signal.aborted) {
            show({image:new Blob([thumb], {type:"image/jpeg"}), temporary:true, rev});
          }
        }
        if (received + value.length - offset > body.length) throw failure();
        body.set(value.subarray(offset),received);
        received += value.length - offset;
        const pct = Math.min(99, Math.floor(received * 100 / bytes));
        if (pct !== last && !signal.aborted) {
          const target = tab.panel.querySelector(".rf-load-label");
          if (target) target.textContent = (thumb.length ? "缩略图 · " : "") +
            (received >= bytes ? "正在校验原图…" : `正在读取原图 ${pct}%`);
          const progress = tab.panel.querySelector(".rf-load-progress");
          if (progress) {
            progress.hidden = false;
            progress.value = pct;
          }
          last = pct;
        }
      }
      if (received !== bytes+2 || body[bytes] !== 79 || body[bytes+1] !== 75) throw failure();
      return {image:new Blob([body.subarray(0,bytes)], {type}), rev};
    } catch (error) {
      if (error instanceof TypeError) throw failure();
      throw error;
    } finally {
      stream.cancel().catch(() => {});
    }
  }
  window.RemoteRaster = {accepts, bind, cancel, receive};
})();
