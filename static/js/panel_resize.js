// Desktop splitters share drag, keyboard, cancellation and width persistence.
// Only the main navigation has a collapsed state; the file tree keeps its own width.
(() => {
  class PanelResize {
    constructor(frame, handle, panel, {key, property, initial, limits, toggle = null}) {
      Object.assign(this, {frame, handle, panel, key, property, initial, limits, toggle});
      const previous = Number(localStorage.getItem(key));
      this.preferred = Number.isFinite(previous) && previous > 0 ? previous : null;
      this.collapsed = Boolean(toggle && localStorage.getItem("daybookNavigationCollapsed") === "true");
      this.paintFold(this.collapsed);
      for (const control of [handle, toggle].filter(Boolean)) {
        control.addEventListener("pointerdown", event => this.start(event));
        control.addEventListener("pointermove", event => this.move(event));
        control.addEventListener("pointerup", event => {
          if (event.pointerId === this.drag?.id) this.finish(true, event.clientX);
        });
        for (const name of ["pointercancel","lostpointercapture"]) {
          control.addEventListener(name, event => {
            if (event.pointerId === this.drag?.id) this.finish(false);
          });
        }
      }
      toggle?.addEventListener("click", event => {
        if (event.detail && this.ignoreClick) { this.ignoreClick = false; return; }
        this.fold(!this.collapsed);
      });
      handle.addEventListener("dblclick", () => {
        this.saveWidth(null);
        this.fold(false);
      });
      handle.addEventListener("keydown", event => this.keydown(event));
      toggle?.addEventListener("keydown", event => {
        if (event.key === "Escape" && this.drag) this.finish(false);
      });
      window.addEventListener("resize", () => this.refresh(), {passive:true});
      window.addEventListener("blur", () => this.finish(false));
      this.observer = new ResizeObserver(() => this.refresh());
      this.observer.observe(frame);
      this.observer.observe(handle);
      this.refresh();
    }
    get enabled() { return this.frame.isConnected && this.handle.getClientRects().length > 0; }
    get width() { return Math.round(this.panel.getBoundingClientRect().width); }
    paintFold(closed) {
      if (!this.toggle) return;
      this.frame.dataset.navCollapsed = String(closed);
      this.toggle.setAttribute("aria-expanded", String(!closed));
      const label = closed ? "展开侧边栏" : "收起侧边栏";
      this.toggle.setAttribute("aria-label", label);
      this.toggle.title = `${label}，拖动可调整宽度`;
    }
    apply(width, closed = false) {
      const [min,max] = this.limits(this.frame.clientWidth);
      const size = closed ? 0 : Math.max(min, Math.min(max, Math.round(width)));
      this.paintFold(closed);
      if (size) this.frame.style.setProperty(this.property, `${size}px`);
      this.handle.setAttribute("aria-valuemin", String(this.toggle ? 0 : min));
      this.handle.setAttribute("aria-valuemax", String(max));
      this.handle.setAttribute("aria-valuenow", String(size));
      this.handle.setAttribute("aria-valuetext", closed ? "已收起" : `${size} 像素`);
      return size;
    }
    refresh() {
      if (this.drag || !this.enabled) return;
      this.apply(this.preferred ?? this.initial, this.collapsed);
    }
    saveWidth(width) {
      this.preferred = width;
      if (width == null) localStorage.removeItem(this.key);
      else localStorage.setItem(this.key, String(width));
    }
    fold(closed, animate = true) {
      if (this.toggle && closed !== this.collapsed) {
        this.collapsed = closed;
        localStorage.setItem("daybookNavigationCollapsed", String(closed));
        if (animate) {
          this.frame.dataset.navMotion = "true";
          clearTimeout(this.motionTimer);
          this.motionTimer = setTimeout(() => delete this.frame.dataset.navMotion, 200);
        }
      }
      this.refresh();
    }
    start(event) {
      if (event.button !== 0 || !event.isPrimary || !this.enabled || this.drag) return;
      event.preventDefault();
      this.ignoreClick = false;
      const control = event.currentTarget;
      control.focus({preventScroll:true});
      this.drag = {id:event.pointerId, control, x:event.clientX, latest:event.clientX,
        width:this.collapsed ? 0 : this.width, moved:false};
      control.setPointerCapture(event.pointerId);
    }
    preview(x) {
      const raw = this.drag.width + x - this.drag.x;
      const [min] = this.limits(this.frame.clientWidth);
      return this.apply(raw, Boolean(this.toggle && raw <= min / 2));
    }
    move(event) {
      const drag = this.drag;
      if (!drag || drag.id !== event.pointerId) return;
      drag.latest = event.clientX;
      if (!drag.moved && Math.abs(drag.latest - drag.x) < 4) return;
      if (!drag.moved) {
        drag.moved = true;
        this.handle.dataset.dragging = "true";
        delete this.frame.dataset.navMotion;
        document.body.classList.add("layout-resizing");
        document.dispatchEvent(new Event("daybook:resize-panes"));
      }
      if (this.tick) return;
      this.tick = requestAnimationFrame(() => {
        this.tick = null;
        if (this.drag) this.preview(this.drag.latest);
      });
    }
    finish(commit, end) {
      if (!this.drag) return;
      const drag = this.drag;
      cancelAnimationFrame(this.tick); this.tick = null;
      const moved = drag.moved || (commit && Math.abs(end - drag.x) >= 4);
      const size = commit && moved && this.enabled ? this.preview(end) : null;
      this.drag = null;
      this.ignoreClick = moved || !commit;
      delete this.handle.dataset.dragging;
      document.body.classList.remove("layout-resizing");
      if (drag.control.hasPointerCapture(drag.id)) drag.control.releasePointerCapture(drag.id);
      if (size != null) {
        if (size > 0) this.saveWidth(size);
        this.fold(size === 0, false);
      } else this.refresh();
    }
    keydown(event) {
      if (!this.enabled) return;
      if (event.key === "Escape" && this.drag) {
        event.preventDefault(); this.finish(false); return;
      }
      if (!["ArrowLeft","ArrowRight","Home","End","Enter"," "].includes(event.key)) return;
      if (event.key === " " && !this.toggle) return;
      event.preventDefault(); event.stopPropagation();
      const [min,max] = this.limits(this.frame.clientWidth);
      if (this.toggle) {
        if (event.key === "Enter" || event.key === " ") { this.fold(!this.collapsed); return; }
        if (event.key === "Home" || (event.key === "ArrowLeft" && (this.collapsed || this.width <= min))) { this.fold(true); return; }
        if (event.key === "ArrowRight" && this.collapsed) { this.fold(false); return; }
      } else if (event.key === "Enter") { this.saveWidth(null); this.refresh(); return; }
      const step = event.shiftKey ? 32 : 12;
      const width = event.key === "Home" ? min : event.key === "End" ? max : this.width + (event.key === "ArrowLeft" ? -step : step);
      this.saveWidth(Math.max(min, Math.min(max,width)));
      this.fold(false);
    }
  }
  const app = document.getElementById("app");
  const nav = document.getElementById("daybookNavigation");
  const navGrip = document.getElementById("navWidthGrip");
  if (app && nav && navGrip) new PanelResize(app,navGrip,nav,{
    key:"daybookNavigationWidth", property:"--daybook-nav-width", initial:242, toggle:document.getElementById("navFoldButton"),
    limits:width => [184, Math.max(184, Math.min(416, Math.round(width * .32), width - 592))],
  });
  window.attachFileTreeResize = (frame,handle,panel) => new PanelResize(frame,handle,panel,{
    key:"daybookFileTreeWidth", property:"--daybook-tree-width", initial:246,
    limits:width => [182, Math.max(182, Math.min(512, width - 370))],
  });
})();
