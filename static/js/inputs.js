/* A search field has one focus surface. Keep the native input for editing and undo. */
function searchClearButton() {
  return `<button type="button" class="search-clear" aria-label="清空搜索" title="清空搜索 (Esc)">${icon("x")}</button>`;
}

function clearSearchField(input) {
  if (!input || input.disabled) return;
  input.focus({ preventScroll: true });
  if (!input.value) return;
  input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

// IMEs can end with compositionend alone or a matching, non-composing input.
function bindLiveSearch(id, update) {
  const committed = new WeakMap();
  function apply(event) {
    const input = event.target;
    if (input.id !== id || event.isComposing) return;
    if (event.type === "compositionend") {
      committed.set(input, input.value);
      setTimeout(() => committed.delete(input), 0);
    } else if (committed.get(input) === input.value) {
      committed.delete(input);
      return;
    }
    update(input);
  }
  document.addEventListener("input", apply);
  document.addEventListener("compositionend", apply);
}

document.addEventListener("click", event => {
  const field = event.target.closest("[data-search-field]");
  if (!field) return;
  const input = field.querySelector('input[type="search"]');
  if (event.target.closest(".search-clear")) clearSearchField(input);
  else if (event.target !== input) input?.focus();
});

// Clear before surrounding dialogs, file panels or history disclosures handle Escape.
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
  const input = event.target;
  if (!input.matches?.('[data-search-field] input[type="search"]') || !input.value) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  clearSearchField(input);
}, true);

// Build highlights from escaped text, never by replacing inside generated HTML.
function markSearchText(value, query) {
  if (!query) return escapeHtml(value);
  const source = String(value);
  const index = source.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return escapeHtml(source);
  return escapeHtml(source.slice(0,index)) + "<mark>" + escapeHtml(source.slice(index,index+query.length))
    + "</mark>" + escapeHtml(source.slice(index+query.length));
}
