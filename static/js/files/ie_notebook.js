/* Convert saved Jupyter cells to plain data. No kernel, HTML output, widgets or external URLs. */
(() => {
  const MiB = 1024 * 1024;
  const invalid = () => new Error("笔记本结构无效，请检查 .ipynb 文件中的单元格和输出格式。");

  function parse(text) {
    if (typeof text !== "string") throw invalid();
    if (text.length > 32 * MiB || (text.length > 10 * MiB && new Blob([text]).size > 32 * MiB)) {
      throw new Error("笔记本超过 32 MiB，请下载原文件查看。");
    }
    // Bound structural overhead before JSON.parse allocates dense arrays or deeply nested data.
    let string = false, depth = 0, tokens = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (string && char === "\\") i++;
      else if (char === '"') string = !string;
      else if (!string) {
        if (char === "{" || char === "[") { depth++; tokens++; }
        else if (char === "}" || char === "]") depth--;
        else if (char === "," || char === ":") tokens++;
        if (depth > 100 || tokens > 500000) throw new Error("笔记本结构过于复杂，请下载原文件查看。");
      }
    }
    let data;
    try { data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); }
    catch { throw new Error("笔记本不是有效的 JSON 文件，可能已损坏或未保存完整。"); }
    if (!Array.isArray(data?.cells) || data.nbformat !== 4) {
      throw new Error("无法识别笔记本，目前仅支持包含 cells 的 Jupyter 4.x 格式。");
    }
    return data.cells;
  }

  // Check dimensions before setting an image src. Reject animations and compressed PNG metadata.
  function dimensions(bytes, png) {
    const u16 = i => bytes.charCodeAt(i) * 256 + bytes.charCodeAt(i + 1);
    const u32 = i => u16(i) * 65536 + u16(i + 2);
    if (png) {
      if (!bytes.startsWith("\x89PNG\r\n\x1a\n") || u32(8) !== 13 || bytes.slice(12, 16) !== "IHDR") return;
      let pixels = false;
      for (let i = 33; i + 12 <= bytes.length; i += 12 + u32(i)) {
        const type = bytes.slice(i + 4, i + 8);
        if (["IHDR", "acTL", "fcTL", "fdAT", "iCCP", "zTXt", "iTXt"].includes(type)) return;
        if (type === "IDAT") pixels = true;
        if (type === "IEND" && pixels && u32(i) === 0) return [u32(16), u32(20)];
      }
    } else if (u16(0) === 0xffd8) {
      for (let i = 2; i + 4 < bytes.length;) {
        if (bytes.charCodeAt(i++) !== 0xff) return;
        while (bytes.charCodeAt(i) === 0xff) i++;
        const marker = bytes.charCodeAt(i++);
        const size = u16(i);
        if (size < 2 || i + size > bytes.length) return;
        if (marker >= 0xc0 && marker <= 0xc2 && size >= 8) return [u16(i + 5), u16(i + 3)];
        if (marker < 0xc4 || marker === 0xda || marker === 0xd9) return;
        i += size;
      }
    }
  }

  window.previewNotebook = text => {
    const cells = parse(text);
    const result = {kind: "notebook", cells: [], truncated: cells.length > 200};
    let chars = 240000, outputs = 100, bytes = 8 * MiB, pixels = 16000000;

    // The nbformat multiline string representation may be either a string or an array of fragments.
    function read(value, separator = "") {
      const parts = Array.isArray(value) ? value : [value];
      const limit = Math.min(chars, 32768);
      let content = "";
      for (let i = 0; i < parts.length; i++) {
        if (typeof parts[i] !== "string") throw invalid();
        const space = limit - content.length;
        const prefix = i ? separator : "";
        content += prefix.slice(0, space) + parts[i].slice(0, Math.max(space - prefix.length, 0));
        if (prefix.length + parts[i].length > space) { result.truncated = true; break; }
      }
      chars -= content.length;
      return content;
    }

    function picture(mime, value) {
      const parts = Array.isArray(value) ? value : [value];
      let length = 0;
      for (const part of parts) {
        if (typeof part !== "string") return;
        length += part.length;
        if (length > Math.ceil(bytes / 3) * 4) return;
      }
      const base64 = parts.join("").replace(/\s/g, "");
      let raw;
      try { raw = atob(base64); } catch { return; }
      if (!raw.length || raw.length > bytes) return;
      bytes -= raw.length;
      const [w, h] = dimensions(raw, mime === "image/png") || [];
      if (!w || !h || w > 8192 || h > 8192 || w * h > pixels) return;
      pixels -= w * h;
      return {image: "data:" + mime + ";base64," + base64};
    }

    function output(item) {
      if (!item || typeof item !== "object") throw invalid();
      const data = item.data || {};
      const mime = ["image/png", "image/jpeg"].find(key => data[key] != null);
      if (mime) {
        const image = picture(mime, data[mime]);
        if (image) return image;
        result.truncated = true;
        return {text: "已略过无法识别或超出预览限制的图片。"};
      }
      let plain;
      if (item.output_type === "error") {
        plain = item.traceback?.length ? read(item.traceback, "\n") :
          read([item.ename || "Error", item.evalue || ""], ": ");
      } else if (item.text != null || data["text/plain"] != null) {
        plain = read(item.text ?? data["text/plain"]);
      } else {
        result.truncated = true;
        return {text: "此输出格式无法在只读预览中显示。"};
      }
      return {text: plain.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")};
    }

    for (const cell of cells.slice(0, 200)) {
      if (chars <= 0) { result.truncated = true; break; }
      const type = cell?.cell_type;
      if (!["markdown", "code", "raw"].includes(type)) throw invalid();
      const source = read(cell.source);
      const count = Number.isSafeInteger(cell.execution_count) ? cell.execution_count : null;
      const saved = type === "code" ? cell.outputs ?? [] : [];
      if (!Array.isArray(saved)) throw invalid();
      const shown = [];
      for (const item of saved) {
        if (!outputs || !chars) { result.truncated = true; break; }
        shown.push(output(item));
        outputs--;
      }
      result.cells.push({type, source, count, outputs: shown});
    }
    return result;
  };
})();
