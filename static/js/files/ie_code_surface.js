// A native text control owns selection, IME, clipboard and undo. The paint layer mounts visible lines only.
(() => {
  let worker = null, running = null, timeout = null;
  const queue = new Map();
  function complete(lines) {
    clearTimeout(timeout);
    const job = running;
    running = null;
    if (job && lines && job.surface.revision === job.revision && !job.surface.disposed) {
      job.surface.colors = {source:job.source, lines};
      job.surface.paint();
    }
    startNext();
  }
  function restart() {
    worker?.terminate(); worker = null;
    complete(null);
  }
  function startNext() {
    if (running || !queue.size) return;
    const [surface, revision] = queue.entries().next().value;
    queue.delete(surface);
    if (surface.disposed || revision !== surface.revision) { startNext(); return; }
    if (!worker) {
      try { worker = new Worker("/js/files/ie_code_worker.js"); }
      catch { queue.clear(); return; }
      worker.onmessage = event => complete(event.data.lines);
      worker.onerror = event => { event.preventDefault(); restart(); };
    }
    running = {surface,revision,source:surface.lines};
    timeout = setTimeout(restart, 7000);
    worker.postMessage({grammar:surface.grammar,text:surface.area.value});
  }
  class CodeSurface {
    constructor(area, language, alignGutter) {
      this.area = area;
      this.frame = area.closest(".rf-code-stack");
      this.ink = this.frame.querySelector(".rf-highlight code");
      this.lineMark = this.frame.querySelector(".rf-current-line");
      this.grammar = language.grammar;
      this.revision = 0;
      this.onInput = () => this.update(false);
      this.onScroll = () => { this.paint(); alignGutter(); };
      this.startComposition = () => { this.frame.classList.add("is-composing"); };
      this.endComposition = () => { this.frame.classList.remove("is-composing"); this.update(false); };
      area.addEventListener("input", this.onInput);
      area.addEventListener("scroll", this.onScroll, {passive:true});
      area.addEventListener("compositionstart",this.startComposition);
      area.addEventListener("compositionend",this.endComposition);
      this.observer = new ResizeObserver(this.onScroll);
      this.observer.observe(area);
      this.frame.classList.add("has-code-paint");
      this.update(true);
    }
    update(immediate) {
      this.revision++;
      this.lines = this.area.value.split("\n");
      this.rendered = null;
      this.paint();
      clearTimeout(this.timer);
      queue.delete(this);
      if (!this.grammar) return;
      this.timer = setTimeout(() => { queue.set(this,this.revision); startNext(); },immediate ? 0 : 70);
    }
    markLine(index) {
      this.lineIndex = index;
      this.lineMark.hidden = this.area.selectionStart !== this.area.selectionEnd;
      this.lineMark.style.transform = `translateY(${index * 22 - this.area.scrollTop}px)`;
    }
    paint() {
      if (this.disposed || !this.lines) return;
      const area = this.area;
      if (!area.clientHeight) return;
      if (this.lineIndex != null) this.markLine(this.lineIndex);
      // The textarea, gutter and highlight layer share a fixed 22 CSS pixel line grid.
      const first = Math.max(0, Math.floor(area.scrollTop / 22) - 2);
      const last = Math.min(this.lines.length,first + Math.ceil(area.clientHeight / 22) + 6);
      this.ink.style.transform = `translate(${-area.scrollLeft}px,${first * 22 - area.scrollTop}px)`;
      const color = this.colors;
      if (this.rendered && this.rendered.first === first && this.rendered.last === last && this.rendered.color === color) return;
      const html = [];
      for (let i = first; i < last; i++) {
        html.push(color && this.lines[i] === color.source[i] && color.lines[i] != null ? color.lines[i] : escapeHtml(this.lines[i]));
      }
      this.ink.innerHTML = html.join("\n");
      this.rendered = {first,last,color};
    }
    dispose() {
      this.disposed = true;
      clearTimeout(this.timer);
      queue.delete(this); this.observer.disconnect();
      this.area.removeEventListener("input",this.onInput);
      this.area.removeEventListener("scroll",this.onScroll);
      this.area.removeEventListener("compositionstart",this.startComposition);
      this.area.removeEventListener("compositionend",this.endComposition);
      if (running?.surface === this) restart();
    }
  }
  window.DaybookCodeSurface = CodeSurface;
})();
