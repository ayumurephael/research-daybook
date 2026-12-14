function safeMarkdownUrl(value) {
  const url = String(value || "").trim().replace(/^<|>$/g, "");
  const compact = url.replace(/[\u0000-\u001f\s]+/g, "").toLowerCase();
  if (!url || compact.startsWith("javascript:") || compact.startsWith("vbscript:")) return "";
  if (compact.startsWith("data:") && !compact.startsWith("data:image/")) return "";
  return url;
}

function renderMathInline(tex) {
  return `<span class="math-inline">\\(${escapeHtml(tex.trim())}\\)</span>`;
}

function renderMathBlock(tex) {
  return `<div class="math-block">\\[${escapeHtml(tex.trim())}\\]</div>`;
}

function renderInlineMarkdown(value) { return escapeHtml(value); }

function renderFallbackMarkdown(value) { return "<p>"+escapeHtml(value).replace(/\\n/g,"<br>")+"</p>"; }

const markdownEngines = { safe: null, html: null };

function markdownItMathPlugin(md) {
  function scanClosingDollar(source, start) {
    let cursor = start;
    while (cursor < source.length) {
      const found = source.indexOf("$", cursor);
      if (found < 0) return -1;
      let slashCount = 0;
      for (let index = found - 1; index >= 0 && source[index] === "\\"; index -= 1) slashCount += 1;
      if (slashCount % 2 === 0) return found;
      cursor = found + 1;
    }
    return -1;
  }

  function mathInlineDollar(state, silent) {
    const start = state.pos;
    if (state.src[start] !== "$" || state.src[start + 1] === "$") return false;
    const end = scanClosingDollar(state.src, start + 1);
    if (end < 0 || end >= state.posMax) return false;
    const content = state.src.slice(start + 1, end);
    if (!content.trim()) return false;
    if (!silent) {
      const token = state.push("math_inline", "math", 0);
      token.content = content;
      token.markup = "$";
    }
    state.pos = end + 1;
    return true;
  }

  function mathInlineParen(state, silent) {
    const start = state.pos;
    if (state.src.slice(start, start + 2) !== "\\(") return false;
    const end = state.src.indexOf("\\)", start + 2);
    if (end < 0 || end >= state.posMax) return false;
    const content = state.src.slice(start + 2, end);
    if (!content.trim()) return false;
    if (!silent) {
      const token = state.push("math_inline", "math", 0);
      token.content = content;
      token.markup = "\\(";
    }
    state.pos = end + 2;
    return true;
  }

  function makeMathBlockRule(openMarker, closeMarker) {
    return function mathBlock(state, startLine, endLine, silent) {
      let start = state.bMarks[startLine] + state.tShift[startLine];
      let end = state.eMarks[startLine];
      let line = state.src.slice(start, end);
      const trimmed = line.trim();
      if (!trimmed.startsWith(openMarker)) return false;
      if (silent) return true;

      const collected = [];
      let nextLine = startLine + 1;
      const sameLine = trimmed.slice(openMarker.length);
      if (sameLine.trim().endsWith(closeMarker) && sameLine.trim().length > closeMarker.length) {
        collected.push(sameLine.trim().slice(0, -closeMarker.length));
      } else {
        if (sameLine) collected.push(sameLine);
        let found = false;
        for (; nextLine < endLine; nextLine += 1) {
          start = state.bMarks[nextLine] + state.tShift[nextLine];
          end = state.eMarks[nextLine];
          line = state.src.slice(start, end);
          const closeIndex = line.indexOf(closeMarker);
          if (closeIndex >= 0) {
            collected.push(line.slice(0, closeIndex));
            found = true;
            nextLine += 1;
            break;
          }
          collected.push(line);
        }
        if (!found) return false;
      }

      const token = state.push("math_block", "math", 0);
      token.block = true;
      token.content = collected.join("\n").trim();
      token.markup = openMarker;
      state.line = nextLine;
      return true;
    };
  }

  md.inline.ruler.before("escape", "math_inline_paren", mathInlineParen);
  md.inline.ruler.before("escape", "math_inline_dollar", mathInlineDollar);
  md.block.ruler.before("fence", "math_block_bracket", makeMathBlockRule("\\[", "\\]"), {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
  md.block.ruler.before("fence", "math_block_dollar", makeMathBlockRule("$$", "$$"), {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
  md.renderer.rules.math_inline = (tokens, index) => renderMathInline(tokens[index].content);
  md.renderer.rules.math_block = (tokens, index) => `${renderMathBlock(tokens[index].content)}\n`;
}

function getMarkdownEngine({ html = false } = {}) {
  const key = html ? "html" : "safe";
  if (markdownEngines[key]) return markdownEngines[key];
  if (typeof window === "undefined" || !window.markdownit) return null;

  const engine = window.markdownit({
    html,
    linkify: true,
    typographer: true,
    breaks: false,
  });
  engine.use(markdownItMathPlugin);

  const defaultLinkOpen = engine.renderer.rules.link_open || ((tokens, index, options, env, self) => self.renderToken(tokens, index, options));
  engine.renderer.rules.link_open = (tokens, index, options, env, self) => {
    const targetIndex = tokens[index].attrIndex("target");
    if (targetIndex < 0) tokens[index].attrPush(["target", "_blank"]);
    else tokens[index].attrs[targetIndex][1] = "_blank";

    const relIndex = tokens[index].attrIndex("rel");
    if (relIndex < 0) tokens[index].attrPush(["rel", "noreferrer"]);
    else tokens[index].attrs[relIndex][1] = "noreferrer";

    return defaultLinkOpen(tokens, index, options, env, self);
  };

  const defaultImage = engine.renderer.rules.image || ((tokens, index, options, env, self) => self.renderToken(tokens, index, options));
  engine.renderer.rules.image = (tokens, index, options, env, self) => {
    const loadingIndex = tokens[index].attrIndex("loading");
    if (loadingIndex < 0) tokens[index].attrPush(["loading", "lazy"]);
    return defaultImage(tokens, index, options, env, self);
  };

  engine.renderer.rules.table_open = () => '<div class="markdown-table-wrap"><table>';
  engine.renderer.rules.table_close = () => "</table></div>";
  markdownEngines[key] = engine;
  return engine;
}

function extractMarkdownFootnotes(markdown) {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  const kept = [];
  const definitions = new Map();

  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^\[\^([^\]]+)\]:\s*(.*)$/);
    if (!match) {
      kept.push(lines[index]);
      continue;
    }

    const id = match[1].trim();
    const noteLines = [match[2]];
    while (index + 1 < lines.length && /^(?: {2,}|\t)/.test(lines[index + 1])) {
      index += 1;
      noteLines.push(lines[index].replace(/^(?: {2,}|\t)/, ""));
    }
    definitions.set(id, noteLines.join("\n").trim());
  }

  const used = [];
  const usedById = new Map();
  const source = kept.join("\n").replace(/\[\^([^\]]+)\]/g, (match, rawId) => {
    const id = rawId.trim();
    if (!definitions.has(id)) return match;
    if (!usedById.has(id)) {
      usedById.set(id, used.length);
      used.push({ id, content: definitions.get(id) });
    }
    return `DAYBOOKFNREF${usedById.get(id)}TOKEN`;
  });

  return { source, footnotes: used };
}

function enhanceMarkdownHtml(html) {
  return html
    .replace(/<li>\s*<p>\[([ xX])\]\s+/g, (_, checked) => `<li class="task-list-item"><p><input type="checkbox" disabled ${checked.toLowerCase() === "x" ? "checked" : ""}>`)
    .replace(/<li>\[([ xX])\]\s+/g, (_, checked) => `<li class="task-list-item"><input type="checkbox" disabled ${checked.toLowerCase() === "x" ? "checked" : ""}>`);
}

function applyMarkdownFootnotes(html, footnotes, engine) {
  if (!footnotes.length) return html;
  let output = html;
  footnotes.forEach((note, index) => {
    const number = index + 1;
    const ref = `<sup class="footnote-ref" id="fnref-${escapeAttribute(note.id)}"><a href="#fn-${escapeAttribute(note.id)}">${number}</a></sup>`;
    output = output.replaceAll(`DAYBOOKFNREF${index}TOKEN`, ref);
  });
  const list = footnotes
    .map((note, index) => {
      const number = index + 1;
      const body = engine ? engine.renderInline(note.content) : renderInlineMarkdown(note.content);
      return `<li id="fn-${escapeAttribute(note.id)}"><span class="footnote-number">${number}.</span> ${body} <a class="footnote-backref" href="#fnref-${escapeAttribute(note.id)}">↩</a></li>`;
    })
    .join("");
  return `${output}<section class="markdown-footnotes"><ol>${list}</ol></section>`;
}

function renderMarkdownWithEngine(markdown, { html = false } = {}) {
  const engine = getMarkdownEngine({ html });
  if (!engine) return renderFallbackMarkdown(markdown);
  const prepared = extractMarkdownFootnotes(markdown);
  const rendered = enhanceMarkdownHtml(engine.render(prepared.source));
  return applyMarkdownFootnotes(rendered, prepared.footnotes, engine);
}

function renderMarkdown(markdown) {
  return renderMarkdownWithEngine(markdown, { html: false });
}

function renderInlineMarkdownText(markdown) {
  const engine = getMarkdownEngine({ html: false });
  if (!engine) return renderInlineMarkdown(markdown);
  return engine.renderInline(String(markdown ?? ""));
}

function renderInlineText(markdown, fallback = "-") {
  const value = String(markdown ?? "");
  if (!value.trim()) return escapeHtml(fallback);
  return `<span class="markdown-inline">${renderInlineMarkdownText(value)}</span>`;
}

function renderTagText(tag) {
  return `<span class="markdown-inline">#${renderInlineMarkdownText(tag)}</span>`;
}

function containsRawHtmlSyntax(value) {
  const source = String(value ?? "");
  return /<!doctype\s+html/i.test(source) || /<\/?(?:[a-z][a-z0-9-]*|svg|math)(?=[\s>/])[\s\S]*?>/i.test(source) || /<!--[\s\S]*?-->/.test(source) || /<!\[CDATA\[[\s\S]*?\]\]>/.test(source);
}

function isFullHtmlDocument(value) {
  return /^\s*(?:<!doctype\s+html[^>]*>\s*)?<html(?:\s|>)/i.test(String(value ?? ""));
}

// Keep sandboxed HTML defaults in sync with the workspace. A document's own styles still win.
function htmlFrameTypography() {
  const theme = getComputedStyle(document.documentElement);
  const variables = ["--font", "--font-display", "--font-code"].map(name =>
    `${name}:${theme.getPropertyValue(name)};`
  ).join("");
  return `
    :root { ${variables} --font-en: var(--font); --font-zh: var(--font); }
    html, button, input, select, textarea { font-family: var(--font); }
    h1, h2, h3, h4, h5, h6 { font-family: var(--font-display); }
    pre, code, samp, kbd { font-family: var(--font-code); }
  `;
}

function htmlFrameCss() {
  return `
    ${htmlFrameTypography()}
    :root {
      --surface: #fffefa;
      --surface-soft: #f7f7f1;
      --text: #222e27;
      --muted: #58655e;
      --line: #e0e3d9;
      --accent: #205d49;
      --accent-strong: #134534;
    }
    html, body { margin: 0; padding: 0; background: transparent; color: var(--muted); font-family: var(--font); font-size: 14px; line-height: 1.8; letter-spacing: 0; }
    body { overflow-wrap: anywhere; padding: 1px 0 5px; }
    body > :first-child { margin-top: 0; }
    body > :last-child { margin-bottom: 0; }
    p { margin: 0.35rem 0; }
    h1, h2, h3, h4, h5, h6 { margin: 0.75rem 0 0.35rem; color: var(--text); font-weight: 650; line-height: 1.45; }
    h1 { font-size: 1.35em; }
    h2 { font-size: 1.22em; }
    h3 { font-size: 1.12em; }
    ul, ol { margin: 0.4rem 0; padding-left: 1.35rem; }
    li { margin: 0.22rem 0; }
    blockquote { margin: 0.5rem 0; padding: 7px 10px; border-left: 3px solid var(--accent); border-radius: 0 10px 10px 0; background: var(--surface-soft); color: var(--text); }
    hr { height: 1px; margin: 0.75rem 0; border: 0; background: var(--line); }
    a { color: var(--accent-strong); font-weight: 700; text-decoration: none; border-bottom: 1px solid rgba(4, 100, 95, 0.25); }
    img, video, canvas, svg, iframe { max-width: 100%; }
    img, video, iframe { border-radius: 10px; }
    code { border: 1px solid var(--line); border-radius: 5px; background: #f3f4f6; color: #20242a; padding: 1px 5px; font-size: 0.92em; }
    pre { margin: 0.55rem 0; border: 1px solid var(--line); border-radius: 10px; background: #f8fafc; overflow: auto; }
    pre code { display: block; min-width: max-content; border: 0; background: transparent; padding: 10px 12px; line-height: 1.55; white-space: pre; }
    .markdown-table-wrap { max-width: 100%; margin: 0.55rem 0; overflow-x: auto; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
    table { width: 100%; border-collapse: collapse; }
    th, td { border-bottom: 1px solid var(--line); padding: 7px 9px; text-align: left; vertical-align: top; white-space: normal; }
    th { color: var(--text); background: var(--surface-soft); font-weight: 800; }
    tr:last-child td { border-bottom: 0; }
    .task-list-item { display: flex; align-items: flex-start; gap: 7px; list-style: none; margin-left: -1.15rem; }
    .task-list-item input { width: 14px; height: 14px; margin: 1px 0 0; accent-color: #168353; }
    .math-inline { color: var(--text); font-family: var(--font-en); white-space: nowrap; }
    .math-block { margin: 0.65rem 0; padding: 8px 10px; border: 1px solid var(--line); border-radius: 10px; background: #fbfcff; color: var(--text); overflow-x: auto; text-align: center; }
    .markdown-footnotes { margin-top: 0.8rem; padding-top: 0.55rem; border-top: 1px solid var(--line); color: var(--muted); font-size: 0.94em; }
  `;
}

function htmlFrameMathScripts(html) {
  if (!/(math-inline|math-block)/.test(html)) return "";
  return `<script>window.MathJax={tex:{inlineMath:[["\\\\(","\\\\)"]],displayMath:[["\\\\[","\\\\]"]],processEscapes:true},svg:{fontCache:"global"},options:{skipHtmlTags:["script","noscript","style","textarea","pre","code"]}};<\/script><script async src="${LOCAL_MATHJAX_SRC}"><\/script>`;
}

// Sandboxed previews have an opaque origin. Pass the public, bundled font slices
// they need without granting the frame access to the application origin.
const previewFontBytes = new Map();
function previewFontFile(url) {
  if (!previewFontBytes.has(url)) {
    const request = fetch(url).then(response => {
      if (!response.ok) throw new Error("Font unavailable");
      return response.arrayBuffer();
    }).catch(error => { previewFontBytes.delete(url); throw error; });
    previewFontBytes.set(url, request);
  }
  return previewFontBytes.get(url);
}
// Only the local, explicitly marked stylesheets may supply URLs to the font bridge.
function previewFontFaces() {
  const faces = [];
  for (const link of document.querySelectorAll("link[data-preview-fonts]")) {
    for (const rule of link.sheet?.cssRules || []) {
      if (rule.type !== CSSRule.FONT_FACE_RULE) continue;
      const css = rule.style;
      const src = css.getPropertyValue("src").match(/url\(["']?([^"')]+)["']?\)/)?.[1];
      if (!src) continue;
      const url = new URL(src, link.href);
      if (url.origin !== location.origin || !url.pathname.startsWith("/vendor/") || !url.pathname.endsWith(".woff2")) continue;
      const name = css.fontFamily.replace(/["']/g, "");
      const ranges = css.getPropertyValue("unicode-range");
      const intervals = ranges ? ranges.split(",").map(range =>
        range.trim().slice(2).split("-").map(part => parseInt(part, 16))
      ) : [];
      faces.push({ name, url: url.pathname, weight: css.fontWeight, style: css.fontStyle, ranges, intervals });
    }
  }
  return faces;
}

let previewFaces;
async function sendPreviewFonts(frame) {
  // A template is inert. Decode character references without running any preview scripts.
  const markup = document.createElement("template");
  markup.innerHTML = frame.srcdoc;
  markup.content.querySelectorAll("script,style,title").forEach(el => el.remove());
  const headings = [...markup.content.querySelectorAll("h1,h2,h3,h4,h5,h6")];
  const code = markup.content.querySelector("pre,code,kbd,samp");
  const slanted = "em,i,cite,var,dfn,address,[style*='italic']";
  const titleItalic = headings.some(el => el.matches(slanted) || el.querySelector(slanted));
  const codepoints = text => new Set(Array.from(text, char => char.codePointAt(0)));
  const titleChars = codepoints(headings.map(el => el.textContent).join(""));
  headings.forEach(el => el.remove());
  const bodyItalic = markup.content.querySelector(slanted);
  const bodyChars = codepoints(markup.content.textContent);
  previewFaces ??= previewFontFaces();
  await Promise.all(previewFaces.map(async ({name, url, weight, style, ranges, intervals}) => {
    if (name === "JetBrains Mono" && !code) return;
    const display = name.includes("Serif");
    if (style === "italic" && !(display ? titleItalic : bodyItalic)) return;
    const chars = display ? titleChars : bodyChars;
    if (!chars.size && name !== "JetBrains Mono") return;
    // Each slice covers a short, fixed set of codepoints, even for very long documents.
    if (intervals.length && !intervals.some(([start, end = start]) => {
      for (let n = start; n <= end; n++) if (chars.has(n)) return true;
      return false;
    })) return;
    const bytes = await previewFontFile(url);
    if (frame.isConnected) frame.contentWindow.postMessage({
      type: "daybook-preview-font", token: frame.dataset.htmlToken, name, bytes, weight, style, ranges
    }, "*");
  }));
}
document.addEventListener("load", event => {
  const frame = event.target;
  if (frame.matches?.("iframe[data-html-token]")) void sendPreviewFonts(frame).catch(() => {});
}, true);

function htmlFrameBridgeScript(token) {
  return `<script>
    (() => {
      const token = ${JSON.stringify(token)};
      window.addEventListener("message", async event => {
        const data = event.data;
        if (event.source !== parent || data?.token !== token || data.type !== "daybook-preview-font") return;
        const options = { weight: data.weight, style: data.style };
        if (data.ranges) options.unicodeRange = data.ranges;
        const face = await new FontFace(data.name, data.bytes, options).load();
        document.fonts.add(face);
        requestAnimationFrame(send);
      });
      const numericStyle = (element, property) => {
        const value = Number.parseFloat(getComputedStyle(element)[property]);
        return Number.isFinite(value) ? value : 0;
      };
      const contentHeight = () => {
        const body = document.body;
        if (!body) return 40;
        const bodyTop = body.getBoundingClientRect().top;
        let top = Number.POSITIVE_INFINITY;
        let bottom = Number.NEGATIVE_INFINITY;

        for (const element of body.children) {
          const tag = element.tagName.toLowerCase();
          if (tag === "script" || tag === "style") continue;
          const style = getComputedStyle(element);
          if (style.display === "none" || style.position === "fixed") continue;
          const rect = element.getBoundingClientRect();
          if (!rect.width && !rect.height) continue;
          top = Math.min(top, rect.top - numericStyle(element, "marginTop"));
          bottom = Math.max(bottom, rect.bottom + numericStyle(element, "marginBottom"));
        }

        if (!Number.isFinite(top) || !Number.isFinite(bottom)) {
          const range = document.createRange();
          range.selectNodeContents(body);
          const rect = range.getBoundingClientRect();
          range.detach();
          if (rect.height) {
            top = rect.top;
            bottom = rect.bottom;
          }
        }

        if (!Number.isFinite(top) || !Number.isFinite(bottom)) {
          return 40;
        }

        return Math.ceil(bottom - Math.min(top, bodyTop) + numericStyle(body, "paddingBottom") + 2);
      };
      const send = () => {
        const height = Math.max(contentHeight(), 40);
        parent.postMessage({ type: "daybook-html-height", token, height }, "*");
      };
      window.addEventListener("load", send);
      window.addEventListener("resize", send);
      if ("ResizeObserver" in window && document.body) new ResizeObserver(send).observe(document.body);
      setTimeout(send, 40);
      setTimeout(send, 300);
      setTimeout(send, 1200);
    })();
  <\/script>`;
}

function buildHtmlFrameDocument(bodyHtml, token) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><base target="_blank"><style>${htmlFrameCss()}</style>${htmlFrameMathScripts(bodyHtml)}</head><body>${bodyHtml}${htmlFrameBridgeScript(token)}</body></html>`;
}

function injectHtmlFrameBridge(documentHtml, token) {
  const defaults = `<style>${htmlFrameTypography()}</style>`;
  documentHtml = /<head(?:\s[^>]*)?>/i.test(documentHtml) ? documentHtml.replace(/<head(?:\s[^>]*)?>/i, head => head + defaults) : documentHtml.replace(/<html(?:\s[^>]*)?>/i, root => root + "<head>" + defaults + "</head>");
  const bridge = htmlFrameBridgeScript(token);
  if (/<\/body>/i.test(documentHtml)) return documentHtml.replace(/<\/body>/i, `${bridge}</body>`);
  return `${documentHtml}${bridge}`;
}

function createFrameToken() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `frame-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

function renderHtmlFrame(content) {
  const raw = String(content ?? "");
  const token = createFrameToken();
  const documentHtml = isFullHtmlDocument(raw) ? injectHtmlFrameBridge(raw, token) : buildHtmlFrameDocument(renderMarkdownWithEngine(raw, { html: true }), token);
  return `<iframe class="html-render-frame" title="HTML 渲染预览" sandbox="allow-scripts allow-forms allow-popups allow-downloads" referrerpolicy="no-referrer" loading="lazy" data-html-token="${escapeAttribute(token)}" srcdoc="${escapeAttribute(documentHtml)}"></iframe>`;
}

function renderEntryContent(content) {
  if (containsRawHtmlSyntax(content)) {
    return `<div class="entry-content html-render-host">${renderHtmlFrame(content)}</div>`;
  }
  return `<div class="entry-content markdown-body">${renderMarkdown(content)}</div>`;
}

function handleHtmlFrameMessage(event) {
  const data = event.data;
  if (!data || data.type !== "daybook-html-height" || !/^[a-z0-9-]+$/i.test(String(data.token || ""))) return;
  const frame = document.querySelector(`iframe[data-html-token="${data.token}"]`);
  if (!frame || frame.contentWindow !== event.source) return;
  const height = Math.max(72, Math.min(Math.ceil(Number(data.height) || 0) + 4, 2400));
  const current = Number.parseFloat(frame.style.height) || 0;
  if (Math.abs(current - height) < 2) return;
  frame.style.height = `${height}px`;
}

let mathJaxPromise = null;
let mathTypesetTimer = null;

function ensureMathJax() {
  if (window.MathJax?.typesetPromise) return Promise.resolve(window.MathJax);
  if (mathJaxPromise) return mathJaxPromise;

  window.MathJax = {
    tex: {
      inlineMath: [["\\(", "\\)"]],
      displayMath: [["\\[", "\\]"]],
      processEscapes: true,
    },
    svg: {
      fontCache: "global",
    },
    options: {
      skipHtmlTags: ["script", "noscript", "style", "textarea", "pre", "code"],
    },
    startup: {
      typeset: false,
    },
  };

  mathJaxPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = LOCAL_MATHJAX_SRC;
    script.async = true;
    script.onload = () => resolve(window.MathJax);
    script.onerror = () => reject(new Error("MathJax 加载失败"));
    document.head.appendChild(script);
  });

  return mathJaxPromise;
}

function scheduleMathTypeset(root = document.body) {
  if (!root || !root.querySelector?.(".math-inline, .math-block")) return;
  window.clearTimeout(mathTypesetTimer);
  mathTypesetTimer = window.setTimeout(() => {
    ensureMathJax()
      .then((mathJax) => mathJax.typesetPromise?.([root]))
      .catch(() => {});
  }, 40);
}

