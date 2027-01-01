/* Remote previews are display-only. Never run a notebook or load embedded resources. */
(() => {
  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }

  const empty = message => node("p", "rf-rich-empty", message);
  const note = message => node("span", "rf-rich-note", message);

  // Count records, not physical lines. Never allocate the hidden tail of a large cell.
  function delimited({text, delimiter, truncated}) {
    const rows = [];
    let row = [], field = "", quoted = false;
    const push = () => {
      if (row.length < 60) row.push(field);
      else truncated = true;
      field = "";
    };
    const append = char => {
      if (field.length < 4096) field += char;
      else truncated = true;
    };
    const end = Math.min(text.length, 2 * 1024 * 1024);
    for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < end; i++) {
      if (rows.length >= 500) { truncated = true; break; }
      const char = text[i];
      if (quoted) {
        if (char !== '"') append(char);
        else if (text[i + 1] === '"') { append('"'); i++; }
        else quoted = false;
      } else if (char === '"' && !field) quoted = true;
      else if (char === delimiter) push();
      else if (char === "\n" || char === "\r") {
        if (char === "\r" && text[i + 1] === "\n") i++;
        push();
        rows.push(row);
        row = [];
      } else append(char);
    }
    if (row.length || field || (text.endsWith('"') && rows.length < 500)) {
      push();
      rows.push(row);
    }
    return {rows, truncated: truncated || quoted || text.length > end};
  }

  function column(index) {
    let name = "";
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
      name = String.fromCharCode(65 + (n - 1) % 26) + name;
    }
    return name;
  }

  function renderSheet(root, scroll, preview) {
    const workbook = preview.kind === "workbook";
    const sheets = workbook ? preview.sheets : [delimited(preview)];
    const bar = node("div", "rf-rich-bar");
    const status = node("div", "rf-rich-summary");
    status.setAttribute("role", "status");
    const tabs = node("div", "rf-rich-sheets");
    if (workbook) {
      tabs.setAttribute("role", "group");
      tabs.setAttribute("aria-label", "工作表");
      bar.append(tabs);
    }
    bar.append(status);
    root.prepend(bar);

    function show(index) {
      const sheet = sheets[index];
      const rows = sheet?.rows || [];
      const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
      for (const button of tabs.children) {
        button.setAttribute("aria-pressed", String(button === tabs.children[index]));
      }
      scroll.setAttribute("aria-label", sheet?.name || "表格");
      scroll.replaceChildren();
      scroll.scrollTo(0, 0);
      status.replaceChildren();
      if (sheet?.truncated || preview.truncated) status.append(note("仅显示部分内容"));
      status.append(node("span", "", rows.length + " 行 × " + width + " 列"));
      if (!width) {
        scroll.append(empty(sheet ? "表格中没有数据" : "没有可见的工作表"));
        return;
      }
      const table = node("table", "rf-rich-grid");
      table.setAttribute("aria-label", sheet.name || "数据预览");
      const header = table.createTHead().insertRow();
      header.append(node("th", "", "#"));
      for (let i = 0; i < width; i++) {
        const th = node("th", "", column(i));
        th.scope = "col";
        header.append(th);
      }
      const body = table.createTBody();
      // Large sheets need known column widths so off-screen rows can skip layout.
      const widths = rows.length * width > 2400 && CSS.supports("content-visibility", "auto")
        ? Array(width).fill(96) : null;
      rows.forEach((row, n) => {
        const tr = body.insertRow();
        const th = node("th", "", n + 1);
        th.scope = "row";
        tr.append(th);
        for (let c = 0; c < width; c++) {
          const value = String(row[c] ?? "");
          const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?$/i.test(value);
          if (widths && widths[c] < 300) {
            const units = value.length > 34 ? 35 : value.replace(/[^\x00-\x7f]/g, "xx").length;
            widths[c] = Math.max(widths[c], Math.min(300, 28 + units * 8));
          }
          tr.append(node("td", number ? "rf-rich-number" : "", value));
        }
      });
      if (widths) {
        table.classList.add("rf-rich-large");
        table.style.width = (48 + widths.reduce((sum, w) => sum + w, 0)) + "px";
        table.style.setProperty("--rf-columns", widths.map(w => "minmax(" + w + "px, 1fr)").join(" "));
      }
      scroll.append(table);
    }

    if (workbook) sheets.forEach((sheet, index) => {
      const tab = node("button", "", sheet.name);
      tab.type = "button";
      tab.title = sheet.name;
      tab.addEventListener("click", () => show(index));
      tabs.append(tab);
    });
    show(0);
  }

  let parser;
  function markdown(text) {
    if (!parser) {
      parser = window.markdownit({html: false, linkify: false});
      const rules = parser.renderer.rules;
      // No href or src attributes may be derived from Markdown in a remote file.
      rules.link_open = () => '<span class="rf-rich-link">';
      rules.link_close = () => "</span>";
      rules.image = (tokens, i) => '<span class="rf-rich-figure">图片 · ' +
        parser.utils.escapeHtml(tokens[i].content || "未加载") + "</span>";
      rules.table_open = () => '<div class="markdown-table-wrap"><table>';
      rules.table_close = () => "</table></div>";
    }
    const block = node("div", "markdown-body");
    block.innerHTML = parser.render(text);
    return block;
  }

  function wordBlock(block) {
    if (block.type !== "table") {
      const heading = Number.isInteger(block.level) && block.level >= 1 && block.level <= 6;
      return node(heading ? "h" + block.level : "p", "", block.text);
    }
    const wrap = node("div", "markdown-table-wrap");
    const table = node("table");
    const body = table.createTBody();
    for (const row of block.rows) {
      const tr = body.insertRow();
      for (const value of row) tr.insertCell().textContent = value;
    }
    wrap.append(table);
    return wrap;
  }

  function notebookCell(cell) {
    if (cell.type === "markdown") return markdown(cell.source);
    const code = cell.type === "code";
    const section = node("section", "rf-rich-cell");
    const caption = code ? "In [" + (cell.count ?? " ") + "]" : "Raw";
    section.append(node("span", "rf-rich-count", caption), node("pre", "rf-rich-input", cell.source));
    for (const output of cell.outputs || []) {
      if (output.text != null) section.append(node("pre", "rf-rich-output", output.text));
      else if (/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(output.image)) {
        const image = node("img", "rf-rich-plot");
        image.alt = "笔记本输出图像";
        image.loading = "lazy";
        image.src = output.image;
        section.append(image);
      }
    }
    return section;
  }

  window.renderRemoteContent = (host, preview) => {
    const root = node("div", "rf-rich");
    const scroll = node("div", "rf-rich-scroll");
    scroll.tabIndex = 0;
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", "文档预览");
    root.append(scroll);
    host.replaceChildren(root);
    if (["workbook", "table"].includes(preview.kind)) return renderSheet(root, scroll, preview);

    const article = node("article", "rf-rich-paper");
    scroll.append(article);
    let truncated = preview.truncated;
    if (preview.kind === "word") {
      article.classList.add("markdown-body", "rf-rich-word");
      for (const block of preview.blocks) article.append(wordBlock(block));
    } else if (preview.kind === "markdown") {
      const source = preview.text.slice(0, 256 * 1024);
      if (source.trim()) article.append(markdown(source));
      if (source.length < preview.text.length) truncated = true;
    } else if (preview.kind === "notebook") {
      for (const cell of preview.cells) article.append(notebookCell(cell));
    }
    if (!article.children.length) article.append(empty("没有可预览的内容"));
    if (truncated) root.prepend(note("仅显示部分内容，请下载原文件查看完整内容。"));
  };
})();
