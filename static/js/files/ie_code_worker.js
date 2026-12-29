// Tokenization runs outside the editor's input and scroll handlers.
importScripts("/vendor/highlight/highlight.min.js");
const extras = new Set(["latex","matlab","dockerfile","powershell","julia","groovy","cmake"]);
const aliases = Object.freeze({sh:"bash",zsh:"bash",shellscript:"bash",shell:"bash",py:"python",js:"javascript",
  ts:"typescript",jsx:"javascript",tsx:"typescript",jsonl:"json",toml:"ini",yml:"yaml",tex:"latex",ps1:"powershell",
  docker:"dockerfile",md:"markdown",html:"xml","c++":"cpp","c#":"csharp"});
// Shell grammars usually leave external commands and their flags unstyled.
const bash = hljs.getLanguage("bash");
hljs.registerLanguage("daybook-bash", api => api.inherit(bash, {aliases:[],contains:[...bash.contains,
  {scope:"title.function",match:/(?<![\w./-])(?:python(?:\d+(?:\.\d+)*)?|pip\d*|conda|mamba|uv|torchrun|accelerate|git|docker|srun|sbatch|squeue|nvidia-smi|cmake|pytest|jupyter)(?=\s|$)/},
  {scope:"attribute",match:/(?<![\w./-])--?[a-zA-Z][\w-]*(?=[=\s]|$)/},
]}));
const escape = value => value.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
function tokens(source, requested) {
  const name = String(requested).toLowerCase();
  const language = Object.hasOwn(aliases,name) ? aliases[name] : name;
  const lang = language === "bash" ? "daybook-bash" : language;
  if (extras.has(lang) && !hljs.getLanguage(lang)) importScripts(`/vendor/highlight/languages/${lang}.min.js`);
  return lang && hljs.getLanguage(lang) ? hljs.highlight(source,{language:lang,ignoreIllegals:true}).value : escape(source);
}
function markdown(source) {
  // CommonMark allows backtick and tilde fences, and a closing fence can be longer than its opener.
  const output = [], chunk = [];
  let fence = null;
  const flush = lang => { if (chunk.length) { output.push(tokens(chunk.join("\n"),lang)); chunk.length = 0; } };
  for (const line of source.split("\n")) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!marker) { chunk.push(line); continue; }
    const [,run,info] = marker;
    if (!fence && (run[0] !== "`" || !info.includes("`"))) {
      flush("markdown");
      fence = {char:run[0],length:run.length,lang:info.trim().split(/\s+/)[0]};
    } else if (fence && run[0] === fence.char && run.length >= fence.length && !info.trim()) {
      flush(fence.lang); fence = null;
    } else { chunk.push(line); continue; }
    output.push(`<span class="hljs-meta">${escape(line)}</span>`);
  }
  flush(fence ? fence.lang : "markdown");
  return output.join("\n");
}
function balancedLines(html) {
  // Each virtual line can be mounted independently, including inside multiline tokens.
  const stack = [], lines = [];
  let line = "", end = 0;
  for (const match of html.matchAll(/\n|<span class="[\w -]+">|<\/span>/g)) {
    line += html.slice(end,match.index);
    const tag = match[0];
    if (tag === "\n") {
      lines.push(line + "</span>".repeat(stack.length)); line = stack.join("");
    } else {
      if (tag === "</span>") stack.pop(); else stack.push(tag);
      line += tag;
    }
    end = match.index + tag.length;
  }
  lines.push(line + html.slice(end) + "</span>".repeat(stack.length));
  return lines;
}
self.onmessage = ({data}) => {
  try {
    const html = data.grammar === "markdown" ? markdown(data.text) : tokens(data.text,data.grammar);
    self.postMessage({lines:balancedLines(html)});
  } catch {
    self.postMessage({lines:null});
  }
};
