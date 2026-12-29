/* Shared select menus. Native selects remain the source of form values/events. */
(() => {
  let openMenu = null;
  let sequence = 0;
  const controls = new WeakMap();
  const close = (focus = false) => {
    if (!openMenu) return;
    const { menu, trigger } = openMenu;
    menu.remove();
    trigger.setAttribute("aria-expanded", "false");
    openMenu = null;
    if (focus && trigger.isConnected) trigger.focus();
  };
  function update(select) {
    const control = controls.get(select);
    if (!control) return;
    control.label.textContent = select.selectedOptions[0]?.textContent || "请选择";
    control.trigger.setAttribute("aria-label", `${control.name}，${control.label.textContent}`);
    control.trigger.disabled = select.disabled;
  }
  function position() {
    if (!openMenu) return;
    const { menu, trigger } = openMenu;
    if (!trigger.isConnected) return close();
    const box = trigger.getBoundingClientRect();
    const width = Math.min(Math.max(box.width, 210), innerWidth - 24);
    menu.style.width = `${width}px`;
    menu.style.left = `${Math.max(12, Math.min(box.left, innerWidth - width - 12))}px`;
    const below = innerHeight - box.bottom - 18;
    const above = box.top - 18;
    const up = below < Math.min(menu.scrollHeight, 250) && above > below;
    menu.dataset.placement = up ? "above" : "below";
    menu.style.maxHeight = `${Math.max(80, Math.min(340, up ? above : below))}px`;
    menu.style.top = up ? "auto" : `${box.bottom + 7}px`;
    menu.style.bottom = up ? `${innerHeight - box.top + 7}px` : "auto";
  }
  function open(select, focusIndex = select.selectedIndex) {
    const control = controls.get(select);
    if (!control || select.disabled) return;
    if (openMenu?.select === select) return close();
    close(); closePickers(); closeGpuSelects();
    const menu = document.createElement("div");
    menu.className = "native-options";
    menu.id = control.trigger.getAttribute("aria-controls");
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", control.name);
    [...select.options].forEach((option, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `native-option${option.selected ? " selected" : ""}`;
      button.disabled = option.disabled || option.parentElement.disabled;
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", String(option.selected));
      button.dataset.nativeOption = String(index);
      button.innerHTML = `<span>${escapeHtml(option.textContent)}</span><span aria-hidden="true">${option.selected ? icon("check") : ""}</span>`;
      menu.append(button);
    });
    (select.closest("dialog[open]") || document.body).append(menu);
    openMenu = { select, menu, trigger: control.trigger };
    control.trigger.setAttribute("aria-expanded", "true");
    position();
    const options = [...menu.querySelectorAll("button:not(:disabled)")];
    const target = menu.querySelector(`[data-native-option="${focusIndex}"]:not(:disabled)`) || options[0];
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }
  function enhance(root = document) {
    if (openMenu && !openMenu.select.isConnected) close();
    root.querySelectorAll("select:not([data-native-enhanced])").forEach((select) => {
      if (select.multiple || select.size > 1) return;
      select.dataset.nativeEnhanced = "true";
      const wrapper = document.createElement("span");
      wrapper.className = "enhanced-select";
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "enhanced-select-trigger";
      trigger.setAttribute("aria-haspopup", "listbox");
      trigger.setAttribute("aria-expanded", "false");
      trigger.setAttribute("aria-controls", `daybookSelect${++sequence}`);
      const labelCopy = select.labels?.[0]?.cloneNode(true);
      labelCopy?.querySelectorAll("select, button, .enhanced-select").forEach((node) => node.remove());
      const name = select.getAttribute("aria-label") || labelCopy?.textContent.trim() || "选项";
      trigger.setAttribute("aria-label", name);
      trigger.innerHTML = `<span class="native-selected-label"></span><span class="native-select-caret">${icon("chevron-right")}</span>`;
      const label = trigger.querySelector(".native-selected-label");
      select.before(wrapper);
      wrapper.append(select, trigger);
      select.classList.add("native-select-source");
      select.tabIndex = -1;
      select.setAttribute("aria-hidden", "true");
      controls.set(select, { trigger, label, name });
      trigger.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); open(select); });
      trigger.addEventListener("keydown", (event) => {
        if (["ArrowDown", "ArrowUp"].includes(event.key)) {
          event.preventDefault(); event.stopPropagation();
          open(select, event.key === "ArrowUp" ? select.options.length - 1 : select.selectedIndex);
        }
      });
      select.addEventListener("change", () => update(select));
      update(select);
    });
  }
  document.addEventListener("click", (event) => {
    const option = event.target.closest("[data-native-option]");
    if (option && openMenu) {
      event.preventDefault(); event.stopImmediatePropagation();
      const select = openMenu.select;
      select.selectedIndex = Number(option.dataset.nativeOption);
      update(select); close(true);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (openMenu && !openMenu.menu.contains(event.target) && !openMenu.trigger.contains(event.target)) close();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (!openMenu) return;
    const options = [...openMenu.menu.querySelectorAll("button:not(:disabled)")];
    const current = options.indexOf(document.activeElement);
    const directions = { ArrowDown: Math.min(options.length - 1, current + 1), ArrowUp: Math.max(0, current - 1), Home: 0, End: options.length - 1 };
    if (event.key in directions) {
      event.preventDefault(); event.stopImmediatePropagation();
      options[directions[event.key]]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault(); event.stopImmediatePropagation(); close(true);
    } else if (event.key === "Tab") close(true);
  }, true);
  window.addEventListener("resize", position);
  window.addEventListener("scroll", position, true);
  new MutationObserver(records => {
    let scan = false;
    for (const record of records) {
      if (record.type === "attributes") {
        const select = record.target;
        if (select.disabled && openMenu?.select === select) close();
        update(select);
      } else if (!scan) {
        scan = [...record.addedNodes].some(node => node.nodeType === 1 && (node.matches("select") || node.querySelector("select")));
      }
    }
    if (scan) enhance();
    else if (openMenu && !openMenu.select.isConnected) close();
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
  enhance();
  window.daybookUiMenusOpen = () => Boolean(openMenu || document.querySelector(".gpu-select.open, .visual-select.open, .record-menu[open]"));
})();
