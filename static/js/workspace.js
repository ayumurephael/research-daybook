/* Keep interface state when a view refreshes its data. */
(() => {
  const drawer = document.getElementById("overviewDrawer");
  const overviewButton = document.getElementById("overviewButton");
  const navigationToggle = document.getElementById("navigationToggle");
  const sidebar = navigationToggle.closest(".sidebar");
  const sidebarBody = document.getElementById("sidebarBody");
  const narrowScreen = matchMedia("(max-width: 860px)");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let viewAnimation;

  function snapshot(content) {
    const details = new Map();
    const scroll = new Map();
    for (const node of content.querySelectorAll("details[data-ui-key]")) {
      details.set(node.dataset.uiKey, node.open);
    }
    for (const node of content.querySelectorAll("[data-ui-scroll]")) {
      if (node.scrollLeft || node.scrollTop) scroll.set(node.dataset.uiScroll, [node.scrollLeft, node.scrollTop]);
    }
    const active = document.activeElement;
    const activeDetail = active?.matches("summary") && content.contains(active) ? active.parentElement.dataset.uiKey : null;
    const activeScroll = content.contains(active) ? active.dataset.uiScroll : null;
    let gpuControl = null;
    if (["gpu","groupGpu"].includes(content.dataset.view) && active?.matches("button") && content.contains(active)) {
      const card = active.closest(".ie-gpu-unit");
      const key = ["unitSort","gpuFilter","monitorHost","groupFilter","groupAction","groupJob"].find(name => active.dataset[name] != null);
      if (active.id || key) gpuControl = { id:active.id, key, value:active.dataset[key], card:card?.dataset.uiKey };
    }
    return { details, scroll, activeDetail, activeScroll, gpuControl };
  }

  function restore(content, saved) {
    if (saved.gpuControl) {
      const {id,key,value,card} = saved.gpuControl;
      const button = id ? document.getElementById(id) : [...content.querySelectorAll("button")].find(node => node.dataset[key] === value && node.closest(".ie-gpu-unit")?.dataset.uiKey === card);
      button?.focus({preventScroll:true});
    }
    for (const node of content.querySelectorAll("details[data-ui-key]")) {
      const key = node.dataset.uiKey;
      if (saved.details.has(key)) node.open = saved.details.get(key);
      if (key === saved.activeDetail) node.querySelector("summary")?.focus({ preventScroll: true });
    }
    for (const node of content.querySelectorAll("[data-ui-scroll]")) {
      const key = node.dataset.uiScroll;
      if (saved.scroll.has(key)) {
        [node.scrollLeft, node.scrollTop] = saved.scroll.get(key);
      }
      if (key === saved.activeScroll) node.focus({ preventScroll: true });
    }
  }

  function enterView(content) {
    window.scrollTo({ top: 0, behavior: "instant" });
    viewAnimation?.cancel();
    if (!reducedMotion.matches) {
      viewAnimation = content.animate([{ opacity: .58, translate: "0 5px" }, { opacity: 1, translate: "0 0" }], {
        duration: 205,
        easing: "cubic-bezier(.2,.7,.25,1)",
      });
    }
  }
  function watchTranscript(transcript) {
    const jump = document.getElementById("agentJump");
    if (!jump || !transcript || !transcript.querySelector(".agent-message")) return;
    const update = () => {
      jump.hidden = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 64;
    };
    transcript.addEventListener("scroll", update, { passive: true });
    jump.addEventListener("click", () => {
      transcript.scrollTo({ top: transcript.scrollHeight, behavior: reducedMotion.matches ? "instant" : "smooth" });
      document.getElementById("agentComposer")?.focus({ preventScroll: true });
    });
    update();
  }
  window.daybookWorkspace = { snapshot, restore, enterView, watchTranscript };

  const app = document.getElementById("app");
  const back = document.getElementById("backToTop");
  function updateScroll() {
    app.toggleAttribute("data-scrolled", window.scrollY > 6);
    back.hidden = window.scrollY < innerHeight * .7;
  }
  window.addEventListener("scroll", updateScroll, { passive: true });
  window.addEventListener("resize", updateScroll);
  back.addEventListener("click", () => {
    document.getElementById("viewTitle").focus({preventScroll:true});
    window.scrollTo({top:0, behavior:reducedMotion.matches ? "instant" : "smooth"});
  });
  updateScroll();

  function setNavigationOpen(open) {
    sidebar.dataset.open = String(open);
    navigationToggle.setAttribute("aria-expanded", String(open));
  }

  function closeOverview() {
    if (drawer.open) drawer.close();
    overviewButton.setAttribute("aria-expanded", "false");
  }
  window.closeDaybookOverview = closeOverview;
  drawer.addEventListener("close", () => overviewButton.setAttribute("aria-expanded", "false"));
  drawer.addEventListener("click", event => {
    if (event.target !== drawer) return;
    const box = drawer.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) closeOverview();
  });

  function closeRecordMenus(except) {
    document.querySelectorAll(".record-menu[open]").forEach(menu => {
      if (menu !== except) menu.open = false;
    });
  }

  function positionRecordMenu(menu) {
    const items = menu.querySelector(".record-menu-items");
    if (!items || !menu.open) return;
    const anchor = menu.querySelector("summary").getBoundingClientRect();
    const margin = 12;
    const gap = 7;
    const width = Math.min(220, innerWidth - 2 * margin);
    items.style.width = `${width}px`;
    const below = innerHeight - anchor.bottom - gap - margin;
    const above = anchor.top - gap - margin;
    const opensAbove = below < items.scrollHeight && above > below;
    items.style.maxHeight = `${Math.max(40, opensAbove ? above : below)}px`;
    const top = opensAbove ? anchor.top - gap - items.offsetHeight : anchor.bottom + gap;
    items.style.left = `${Math.max(margin, Math.min(anchor.right - width, innerWidth - width - margin))}px`;
    items.style.top = `${Math.max(margin, Math.min(top, innerHeight - items.offsetHeight - margin))}px`;
    menu.dataset.placement = opensAbove ? "above" : "below";
  }

  document.addEventListener("toggle", event => {
    const menu = event.target;
    if (!menu.matches?.(".record-menu")) return;
    if (!menu.open) {
      delete menu.dataset.placement;
      return;
    }
    closeRecordMenus(menu);
    positionRecordMenu(menu);
  }, true);

  document.addEventListener("click", event => {
    const button = event.target.closest("button");
    const history = document.querySelector(".agent-conversation-tools[open]");
    if (history && !history.contains(event.target)) history.open = false;
    if (button?.hasAttribute("data-history-id")) {
      openAgentHistoryItem(button);
      return;
    }
    if (button === navigationToggle) {
      setNavigationOpen(navigationToggle.getAttribute("aria-expanded") !== "true");
    } else if (button === overviewButton) {
      if (!drawer.open) drawer.showModal();
      overviewButton.setAttribute("aria-expanded", "true");
    } else if (button?.id === "closeOverviewButton") {
      closeOverview();
    } else if (button?.dataset.newForDate) {
      openNewEntry();
    } else if (button?.hasAttribute("data-calendar-jump")) {
      const heading = document.getElementById("selectedDayTitle");
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: "start", behavior: reducedMotion.matches ? "instant" : "smooth" });
    } else if (button?.dataset.problemStatus) {
      state.problemStatus = button.dataset.problemStatus;
      renderContent();
    } else if (button?.dataset.clearRecordFilter) {
      state.activeFilter = "";
      render();
    }

    if (narrowScreen.matches && button && sidebarBody.contains(button) && button.matches("[data-view], [data-date], [data-filter]")) {
      setNavigationOpen(false);
      if (event.detail === 0) queueMicrotask(() => document.getElementById("viewTitle").focus({ preventScroll: true }));
    }
    if (narrowScreen.matches && sidebar.dataset.open === "true" && !sidebar.contains(event.target)) setNavigationOpen(false);
    if (event.detail === 0 && button?.matches(".workspace-tab")) {
      queueMicrotask(() => document.querySelector('#content .workspace-tab[aria-selected="true"]')?.focus());
    }
    const recordMenu = event.target.closest(".record-menu");
    closeRecordMenus(recordMenu && !button ? recordMenu : null);

    const summary = event.target.closest("summary");
    const disclosure = summary?.parentElement;
    if (!disclosure?.matches("details:not(.record-menu)") || disclosure.open) return;
    requestAnimationFrame(() => {
      if (!disclosure.isConnected || !disclosure.open) return;
      if (!reducedMotion.matches) {
        for (const child of disclosure.children) {
          if (child !== summary) child.animate([{ opacity: .5, translate: "0 -4px" }, { opacity: 1, translate: "0 0" }], { duration: 170, easing: "ease-out" });
        }
      }
      if (disclosure.matches(".agent-conversation-tools")) {
        disclosure.querySelector("input")?.focus({ preventScroll: true });
      } else if (disclosure.id === "capturePanel") {
        document.getElementById("captureContent").focus({ preventScroll: true });
        queueAutoResizeTextareas(disclosure);
      } else if (disclosure.matches(".capture-more")) queueAutoResizeTextareas(disclosure);
    });
  });

  document.addEventListener("change", event => {
    if (event.target.id === "reviewDays") state.reviewDays = Number(event.target.value);
  });

  document.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && event.target.id === "captureContent") {
      const capture = event.target.closest("details");
      capture.open = false;
      capture.querySelector("summary").focus({ preventScroll: true });
      event.preventDefault(); event.stopImmediatePropagation(); return;
    }
    const history = event.target.closest(".agent-conversation-tools[open]");
    if (history && event.key === "Escape") {
      event.preventDefault(); event.stopImmediatePropagation();
      history.open = false;
      history.querySelector("summary").focus();
      return;
    }
    if (history && event.target.id === "agentConversationSearch" && event.key === "Enter") {
      event.preventDefault();
      document.getElementById("agentSearchConversations").click();
      return;
    }
    const day = event.target.closest(".calendar-cell, .week-bars button");
    const shift = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (day && shift && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      const date = new Date(`${day.dataset.date}T12:00:00`);
      date.setDate(date.getDate() + shift);
      const iso = ymd(date);
      selectDay(iso);
      document.querySelector(`.calendar-cell[data-date="${CSS.escape(iso)}"], .week-bars button[data-date="${CSS.escape(iso)}"]`)?.focus({ preventScroll: false });
      return;
    }
    if (event.key === "Escape" && drawer.open) {
      event.preventDefault(); event.stopImmediatePropagation(); closeOverview(); return;
    }
    if (event.key === "Escape" && narrowScreen.matches && sidebar.dataset.open === "true" && sidebar.contains(event.target)) {
      event.preventDefault(); event.stopImmediatePropagation(); setNavigationOpen(false); navigationToggle.focus(); return;
    }
    const menu = event.target.closest(".record-menu");
    if (menu && event.key === "Escape") {
      event.preventDefault(); event.stopImmediatePropagation();
      menu.open = false; menu.querySelector("summary").focus(); return;
    }
    if (menu && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      menu.open = true;
      positionRecordMenu(menu);
      const options = [...menu.querySelectorAll("button:not(:disabled)")];
      if (!options.length) return;
      const index = options.indexOf(document.activeElement);
      if (event.key === "Home" || (event.key === "ArrowDown" && index < 0)) options[0].focus();
      else if (event.key === "End" || index < 0) options.at(-1).focus();
      else options[(index + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length].focus();
      return;
    }
    const tab = event.target.closest(".workspace-tab");
    if (tab && ["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const tabs = [...tab.parentElement.querySelectorAll(".workspace-tab")];
      const index = tabs.indexOf(tab);
      const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
      tabs[next].click();
    }
  });

  document.addEventListener("focusout", event => {
    const menu = event.target.closest(".record-menu");
    if (menu) setTimeout(() => { if (!menu.contains(document.activeElement)) menu.open = false; }, 0);
  });
  window.addEventListener("resize", () => document.querySelectorAll(".record-menu[open]").forEach(positionRecordMenu));
  document.addEventListener("scroll", event => {
    if (!event.target.closest?.(".record-menu-items")) closeRecordMenus();
  }, true);
})();
