/* Remote files stay in their original tab and account. Never embed active documents. */
(() => {
  const images = /\.(png|jpe?g|gif|webp|bmp|tiff?|ico|svg)$/i;
  const formats = { md: "Markdown", markdown: "Markdown", mdown: "Markdown", csv: "CSV", tsv: "TSV",
    ipynb: "Jupyter", docx: "Word", xlsx: "Excel", pdf: "PDF" };
  const extension = name => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() || "";
  const url = (tab, action, extra = {}) => `/api/ie-files/${action}?${new URLSearchParams({
    account: tab.account, port: tab.port, root: tab.root, path: tab.item.path, ...extra,
  })}`;
  const source = (tab, signal) => api(url(tab, "document"), {signal});

  async function read(path, signal) {
    const response = await fetch(path, {signal});
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "无法读取文件，请重新读取或下载。");
    }
    return response;
  }

  function svgURL(blob) {
    const reader = new FileReader();
    return new Promise((resolve, reject) => {
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("无法读取 SVG。"));
      reader.readAsDataURL(new Blob([blob], {type: "image/svg+xml"}));
    });
  }

  async function picture(response, svg) {
    const blob = await response.blob();
    return {
      image: svg ? await svgURL(blob) : blob,
      pages: Number(response.headers.get("X-Preview-Pages")),
      rev: response.headers.get("X-Preview-Rev"),
    };
  }

  async function load(tab, signal, show) {
    const {item} = tab;
    const ext = extension(item.name);
    const format = Object.hasOwn(formats, ext) ? formats[ext] : (images.test(item.name) ? ext.toUpperCase() : "");
    if (["doc", "xls"].includes(ext)) throw new Error("旧版 Office 文件请下载后打开。");
    if (["zip","gz","xz","zst","7z","rar","tar","npy","npz","pt","pth","h5","hdf5","parquet","exe","bin"].includes(ext)) {
      throw new Error("暂不支持这种文件的预览，请下载原文件。");
    }
    if (RemoteRaster.accepts(item)) {
      const preview = await RemoteRaster.receive(tab, url(tab, "raster"), signal,
        partial => show({item, format, ext, preview:partial}));
      return {item, format, ext, preview};
    }
    if (images.test(item.name) || ext === "pdf") {
      try {
        const response = await read(url(tab, "view"), signal);
        return {item, format, ext, preview: await picture(response, ext === "svg")};
      } catch (error) {
        // A malformed or interactive SVG can still be inspected and fixed as XML.
        if (ext !== "svg" || signal.aborted || item.size > 1024 * 1024) throw error;
        const xml = await source(tab, signal);
        if (xml.text == null) throw error;
        return {...xml, format, ext, previewError: error.message};
      }
    }
    if (ext === "docx" || ext === "xlsx") {
      return {...await api(url(tab, "view"), {signal}), format, ext};
    }
    if (ext === "ipynb") {
      const response = await read(url(tab, "view"), signal);
      if (response.headers.get("Content-Type")?.startsWith("application/json")) {
        return {...await response.json(), format, ext};
      }
      const raw = await response.arrayBuffer();
      let text;
      try { text = new TextDecoder("utf-8", {fatal: true}).decode(raw); }
      catch { throw new Error("笔记本需要 UTF-8 编码，请下载原文件查看。"); }
      return {item, format, ext, preview: previewNotebook(text)};
    }
    const file = (ext === "csv" || ext === "tsv") && item.size > 64 * 1024
      ? await api(url(tab, "document", {sample:1}), {signal})
      : await source(tab, signal);
    return {...file, format: file.text == null ? "" : format, ext};
  }

  const control = (key, title, glyph) => `<button type="button" data-preview="${key}" title="${title}" aria-label="${title}" class="rf-icon-button">${icon(glyph)}</button>`;

  function media(host, tab, report) {
    const initial = tab.data.preview;
    const pdf = initial.pages > 0;
    host.innerHTML = `<div class="rf-view-controls">
      ${pdf ? `<div class="rf-view-group">${control("previous","上一页","chevron-left")}
        <input type="number" class="rf-page-number" inputmode="numeric" aria-label="跳转页码" min="1" max="${initial.pages}" value="1">
        <span>/ ${initial.pages}</span>${control("next","下一页","chevron-right")}</div>` : ""}
      <div class="rf-view-group">${control("out","缩小","minus")}
        <button type="button" data-preview="actual" title="原始大小" aria-label="恢复原始大小"></button>
        ${control("in","放大","plus")}</div>
      <div class="rf-view-group"><button type="button" data-preview="fit">适应窗口</button>
        <button type="button" data-preview="width">适应宽度</button></div>
      </div><div class="rf-view-stage ${pdf ? "is-paper" : ""}" role="region" tabindex="0" aria-label="${pdf ? "PDF 页面" : "图片预览"}">
        <div class="rf-view-canvas"><img draggable="false" alt=""></div></div>`;
    const stage = host.querySelector(".rf-view-stage");
    let img = stage.querySelector("img");
    const controls = host.querySelector(".rf-view-controls");
    const button = key => controls.querySelector(`[data-preview="${key}"]`);
    const number = controls.querySelector("input");
    const status = tab.panel.querySelector(".rf-cursor");
    let page = 1, mode = "fit", zoom = 1, objectURL, request, disposed = false, pending = false;
    let drag, temporary = initial.temporary;
    if (temporary) {
      status.innerHTML = '<span class="rf-load-label" role="status">缩略图 · 正在读取原图</span><progress class="rf-load-progress" aria-label="原图传输进度" max="100" value="0"></progress>';
    }
    function layout(keepCenter = false) {
      if (!img.naturalWidth || !stage.clientWidth || !stage.clientHeight) return;
      const w = img.naturalWidth, h = img.naturalHeight;
      const x = (stage.scrollLeft + stage.clientWidth / 2) / stage.scrollWidth;
      const y = (stage.scrollTop + stage.clientHeight / 2) / stage.scrollHeight;
      const widthScale = Math.max(1, stage.clientWidth - 40) / w;
      const fitLimit = temporary && Math.max(w, h) === 960 ? Infinity : 1;
      if (mode === "fit") zoom = Math.min(fitLimit, widthScale, Math.max(1, stage.clientHeight - 40) / h);
      if (mode === "width") zoom = widthScale;
      img.style.width = Math.max(1, Math.round(w * zoom)) + "px";
      img.style.height = Math.max(1, Math.round(h * zoom)) + "px";
      button("actual").textContent = Math.max(1, Math.round(zoom * 100)) + "%";
      for (const key of ["fit","width"]) button(key).setAttribute("aria-pressed", String(mode === key));
      button("out").disabled = zoom <= 0.01;
      button("in").disabled = zoom >= 16;
      stage.classList.toggle("is-zoomed", stage.scrollWidth > stage.clientWidth || stage.scrollHeight > stage.clientHeight);
      if (keepCenter) stage.scrollTo(stage.scrollWidth * x - stage.clientWidth / 2, stage.scrollHeight * y - stage.clientHeight / 2);
      if (!temporary) status.textContent = pdf ? `第 ${page} / ${initial.pages} 页` : `${w} × ${h} px`;
    }
    function paging(busy) {
      if (!pdf) return;
      pending = busy;
      stage.setAttribute("aria-busy", String(busy));
      number.value = page;
      number.disabled = busy;
      button("previous").disabled = busy || page === 1;
      button("next").disabled = busy || page === initial.pages;
    }
    function display(value) {
      if (objectURL) URL.revokeObjectURL(objectURL);
      objectURL = typeof value === "string" ? null : URL.createObjectURL(value);
      img.alt = pdf ? `${tab.item.name} · 第 ${page} 页` : tab.item.name;
      img.src = objectURL || value;
      stage.scrollTo(0,0);
      paging(false);
    }
    async function go(target) {
      if (!pdf || pending) return;
      if (!Number.isInteger(target) || target < 1 || target > initial.pages || page === target) {
        number.value = page;
        return;
      }
      request = new AbortController();
      paging(true);
      report("");
      try {
        const result = await read(url(tab, "view", {page: target, rev: initial.rev}), request.signal);
        const blob = await result.blob();
        if (disposed) return;
        page = target;
        display(blob);
      } catch (error) {
        if (!disposed) { paging(false); report(error.message); }
      }
    }
    img.onload = () => layout();
    img.onerror = () => { if (!disposed) report("无法显示这张图片，请下载原文件查看。"); };
    controls.addEventListener("click", event => {
      const key = event.target.closest("[data-preview]")?.dataset.preview;
      if (!key) return;
      if (key === "previous" || key === "next") return void go(page + (key === "next" ? 1 : -1));
      mode = key;
      if (key === "in") zoom = Math.min(16, zoom * 1.25);
      if (key === "out") zoom = Math.max(0.01, zoom / 1.25);
      if (key === "actual") zoom = 1;
      layout(key !== "fit" && key !== "width");
      if (key === "width") stage.scrollTo(0, 0);
    });
    number?.addEventListener("change", () => go(number.valueAsNumber));
    number?.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); void go(number.valueAsNumber); }
    });
    stage.addEventListener("keydown", event => {
      if (pdf && ["ArrowLeft","ArrowRight"].includes(event.key)) {
        event.preventDefault();
        void go(page + (event.key === "ArrowRight" ? 1 : -1));
      }
    });
    stage.addEventListener("pointerdown", event => {
      if (!stage.classList.contains("is-zoomed") || event.button || event.pointerType === "touch") return;
      drag = {x: event.clientX + stage.scrollLeft, y: event.clientY + stage.scrollTop};
      stage.setPointerCapture(event.pointerId);
    });
    stage.addEventListener("pointermove", event => {
      if (drag) stage.scrollTo(drag.x - event.clientX, drag.y - event.clientY);
    });
    stage.addEventListener("lostpointercapture", () => { drag = null; });
    const observer = new ResizeObserver(() => layout());
    observer.observe(stage);
    display(initial.image);
    if (temporary) {
      tab.replaceThumbnail = async original => {
        const next = new Image();
        const url = URL.createObjectURL(original);
        next.alt = img.alt;
        next.draggable = false;
        next.src = url;
        try { await next.decode(); }
        catch { URL.revokeObjectURL(url); throw new Error("原图解码失败，请下载查看。"); }
        if (disposed) { URL.revokeObjectURL(url); return; }
        if (mode !== "fit" && mode !== "width" && img.naturalWidth) {
          zoom *= img.naturalWidth / next.naturalWidth;
        }
        const old = objectURL;
        objectURL = url;
        temporary = false;
        next.style.cssText = img.style.cssText;
        img.replaceWith(next);
        img = next;
        layout(true);
        if (old) URL.revokeObjectURL(old);
      };
    }
    return () => {
      disposed = true;
      tab.replaceThumbnail = null;
      observer.disconnect();
      request?.abort();
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  }

  function render(host, tab, report) {
    const {ext, preview, previewError, readOnly} = tab.data;
    const text = tab.area?.value;
    if (previewError) throw new Error(previewError);
    if (preview?.image) return media(host, tab, report);
    const truncated = readOnly === "large" || readOnly === "sample";
    if (preview) renderRemoteContent(host, preview);
    else if (ext === "ipynb") renderRemoteContent(host, previewNotebook(text));
    else if (ext === "csv" || ext === "tsv") renderRemoteContent(host, {kind: "table", text, delimiter: ext === "csv" ? "," : "\t", truncated});
    else renderRemoteContent(host, {kind: "markdown", text, truncated});
  }

  window.RemotePreview = {load, source, render, images, svgURL, read};
})();
