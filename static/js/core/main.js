function toast(message, action = null) {
  const node = document.createElement("div");
  node.className = "toast";
  node.innerHTML = `<span>${escapeHtml(message)}</span>${action ? `<button class="chip-button" type="button" data-toast-action="${escapeAttribute(action.id)}">${escapeHtml(action.label)}</button>` : ""}`;
  if (action) node._daybookAction = action.run;
  $("#toastHost").append(node);
  setTimeout(() => node.remove(), 3600);
}

const pendingButtons = new WeakSet();

document.addEventListener("click", async (event) => {
  const target = event.target.closest("button, label");
  if (!event.target.closest("[data-picker]")) closePickers();
  if (!event.target.closest("[data-gpu-select]")) closeGpuSelects();
  if (!target) return;
  if (target.disabled || pendingButtons.has(target)) return;
  if (target instanceof HTMLButtonElement) pendingButtons.add(target);
  try {
  if (target.dataset.retryLoad != null) { await bootDaybook(); return; }

  if(target.dataset.listPage) {state.listPages[target.dataset.listPage]=Math.max(0,(state.listPages[target.dataset.listPage] || 0)+Number(target.dataset.listDirection));renderContent();return;}
  if (target.dataset.toastAction) {
    const toastNode = target.closest(".toast");
    if (typeof toastNode?._daybookAction === "function") await toastNode._daybookAction();
    toastNode?.remove();
    return;
  }

  if (target.dataset.pickerToggle) {
    const picker = target.closest("[data-picker]");
    const willOpen = !picker.classList.contains("open");
    closePickers(target.dataset.pickerToggle);
    picker.classList.toggle("open", willOpen);
    if (willOpen) positionEditorPicker(picker);
    target.setAttribute("aria-expanded", willOpen ? "true" : "false");
    return;
  }

  if (target.dataset.gpuSelectToggle) {
    const select = target.closest("[data-gpu-select]");
    const willOpen = !select.classList.contains("open");
    closeGpuSelects(target.dataset.gpuSelectToggle);
    select.classList.toggle("open", willOpen);
    target.setAttribute("aria-expanded", willOpen ? "true" : "false");
    return;
  }

  if (target.dataset.gpuSelectSet) {
    const kind = target.dataset.gpuSelectSet;
    const value = target.dataset.gpuSelectValue || "";
    if (kind === "account") {
      state.gpu.account = value;
      localStorage.setItem("thuIeGpuDashboardAccount", state.gpu.account);
    } else if (kind === "port") {
      state.gpu.port = value;
      localStorage.setItem("thuIeGpuDashboardPort", state.gpu.port);
    }
    state.gpu.payload = null;
    state.gpu.loadedOnce = false;
    state.gpu.lastIdleSignature = "";
    localStorage.removeItem("thuIeGpuIdleSignature");
    closeGpuSelects();
    await refreshGpuStatus();
    return;
  }

  if (target.id === "writingModeButton") {
    toggleWritingMode(!$("#entryDialog").classList.contains("writing-mode"));
    return;
  }
  if (target.dataset.editorMode) {
    setEditorMode(target.dataset.editorMode);
    renderEditPreview();
    return;
  }

  if (target.dataset.pickerSet) {
    const input = document.getElementById(target.dataset.pickerSet);
    if (input) input.value = target.dataset.pickerValue;
    closePickers();
    renderPickers();
    if (event.detail === 0) $(`[data-picker-toggle="${CSS.escape(target.dataset.pickerSet)}"]`)?.focus({ preventScroll: true });
    return;
  }

  if (target.dataset.todaySection) {
    state.todaySection = target.dataset.todaySection;
    localStorage.setItem("daybookTodaySection", state.todaySection);
    renderContent();
    return;
  }

  if (target.dataset.todoStatus) {
    state.todoStatus = target.dataset.todoStatus;
    localStorage.setItem("daybookTodoStatus", state.todoStatus);
    renderContent();
    return;
  }

  if (target.dataset.view) {
    const view = target.dataset.view;
    resetRecordSearch();
    const activated = activateView(view);
    if (event.detail === 0 && target.matches(".nav-item") && !matchMedia("(max-width: 860px)").matches && state.view === view) {
      $(`#nav [data-view="${CSS.escape(view)}"]`)?.focus({ preventScroll: true });
    }
    await activated;
    return;
  }

  if (target.dataset.date) {
    const date = target.dataset.date;
    const calendarCell = target.matches(".calendar-cell");
    const weekControl = target.closest("#dayWeek") && event.detail === 0;
    const weekStep = target.matches(".week-step") && target.getAttribute("aria-label");
    selectDay(date);
    if (weekControl) {
      const selector = weekStep ? `.week-step[aria-label="${weekStep}"]` : '.week-bars [aria-pressed="true"]';
      $(selector)?.focus({ preventScroll: true });
    }
    if (calendarCell) $(`.calendar-cell[data-date="${CSS.escape(date)}"]`)?.focus({ preventScroll: true });
    return;
  }

  if (target.dataset.filter) {
    state.activeFilter = state.activeFilter === target.dataset.filter ? "" : target.dataset.filter;
    render();
    return;
  }

  if (target.dataset.tag) {
    $("#globalSearch").value = target.dataset.tag;
    applyRecordQuery();
    return;
  }

  if (target.dataset.selectEntry) {
    const id = target.dataset.selectEntry;
    if (state.selectedEntries.has(id)) state.selectedEntries.delete(id);
    else state.selectedEntries.add(id);
    render();
    return;
  }

  if (target.dataset.clearSelection) {
    state.selectedEntries.clear();
    render();
    return;
  }

  if (target.dataset.batchArchive === "selected") {
    await batchArchive([...state.selectedEntries]);
    return;
  }

  if (target.dataset.pinEntry) {
    await togglePin(target.dataset.pinEntry);
    return;
  }

  if (target.dataset.edit) {
    openEdit(target.dataset.edit);
    return;
  }

  if (target.dataset.toggle) {
    await toggleEntry(target.dataset.toggle);
    return;
  }

  if (target.dataset.dismiss) {
    await dismissEntry(target.dataset.dismiss);
    return;
  }

  if (target.dataset.promote) {
    await promoteIdea(target.dataset.promote);
    return;
  }

  if (target.dataset.deleteEntry) {
    await deleteEntry(target.dataset.deleteEntry);
    return;
  }

  if (target.dataset.restoreEntry) {
    await restoreEntry(target.dataset.restoreEntry);
    return;
  }

  if (target.dataset.hardDeleteEntry) {
    await deleteEntry(target.dataset.hardDeleteEntry, { hard: true });
    return;
  }

  if (target.dataset.gpuFilter) {
    state.gpu.filter = target.dataset.gpuFilter;
    updateGpuResults();
    return;
  }

  if (target.dataset.gpuStep) {
    const kind = target.dataset.gpuStep;
    const delta = Number(target.dataset.gpuStepValue || 0);
    const current = kind === "mem" ? state.gpu.idleMemGiB : state.gpu.idleUtil;
    setGpuThreshold(kind, current + delta);
    return;
  }

  if (target.id === "agentUploadButton") {
    $("#agentAttachments")?.click();
    return;
  }
  if (target.dataset.agentPrompt) {
    const composer = $("#agentComposer");
    if (composer) {
      composer.value = [composer.value.trimEnd(), target.dataset.agentPrompt].filter(Boolean).join("\n");
      saveAgentDraft(composer.value);
      composer.focus();
      autoResizeTextarea(composer);
    }
    return;
  }

  if (target.dataset.trustHost) {await approveGpuHostKey(target.dataset.trustHost,target.dataset.trustFingerprint);return;}
  if (target.dataset.agentCancel) { await cancelAgentAction(target.dataset.agentCancel); return; }
  if (target.dataset.agentCopy) { const m=state.agent.messages.find(m=>String(m.id)===target.dataset.agentCopy); await navigator.clipboard.writeText(m?.content || ""); toast("已复制"); return; }
  if (target.dataset.agentRetry) { await retryAgentMessage(target.dataset.agentRetry); return; }
  if (target.dataset.agentAck) { await acknowledgeAgentEvent(target.dataset.agentAck); return; }
  if (target.dataset.agentRemoveFile) {
    state.agent.attachments = state.agent.attachments.filter(f => String(f.id) !== target.dataset.agentRemoveFile);
    refreshAgentFiles();
    return;
  }
  if (target.id==="agentStopButton") { await stopAgentGeneration(); return; }
  if (target.id==="agentOlderMessages") { await loadOlderAgentMessages(); return; }
  if (target.id==="agentSearchConversations") { await moreAgentConversations(true); return; }
  if (target.id==="agentMoreConversations") { await moreAgentConversations(); return; }
  if (target.dataset.agentConfirm) {
    await confirmAgentAction(target.dataset.agentConfirm);
    return;
  }

  if (target.dataset.agentTask && target.dataset.agentTaskAction) {
    await changeAgentTask(target.dataset.agentTask, target.dataset.agentTaskAction);
    return;
  }

  if (target.id === "newEntryButton") {
    openNewEntry();
  } else if (target.id === "captureSubmit") {
    await createCapture();
  } else if (target.id === "aiSuggestButton") {
    await runAiSuggest();
  } else if (target.id === "templateButton") {
    applyTemplate();
  } else if (target.id === "refreshButton") {
    await loadAll();
    toast("已刷新。");
  } else if (target.id === "notifyButton" || target.id === "requestNotifyButton") {
    await requestNotificationPermission();
  } else if (["prevMonth", "calendarPrev", "nextMonth", "calendarNext"].includes(target.id)) {
    const previous = target.id === "prevMonth" || target.id === "calendarPrev";
    shiftCalendarMonth(previous ? -1 : 1);
    document.getElementById(target.id)?.focus({ preventScroll: true });
  } else if (target.id === "runReviewButton") {
    await runAiReview();
  } else if (target.id === "aiAskButton") {
    await askAi();
  } else if (target.id === "clearSearchButton") {
    clearSearchField($("#globalSearch"));
  } else if (target.id === "exportButton") {
    await exportJson();
  } else if (target.id === "exportIcsButton") {
    await exportIcs();
  } else if (target.id === "saveSettingsButton") {
    await saveSettings();
  } else if (target.id === "emptyTrashButton") {
    await emptyTrash();
  } else if (target.id === "archiveDoneTodosButton") {
    await archiveDoneTodos();
  } else if (target.id === "gpuRefreshButton") {
    await refreshGpuStatus();
  } else if (target.id === "gpuViewModeButton") {
    state.gpu.viewMode = state.gpu.viewMode === "compact" ? "detail" : "compact";
    localStorage.setItem("thuIeGpuViewMode", state.gpu.viewMode);
    renderContent();
  } else if (target.id === "gpuReloadConfigButton") {
    state.gpu.config = null;
    state.gpu.payload = null;
    state.gpu.loadedOnce = false;
    await ensureGpuView();
  } else if (target.id === "agentSendButton") {
    await sendAgentMessage();
  } else if (target.id === "agentRenameConversation") {
    beginAgentConversationRename();
  } else if (target.id === "agentSaveConversationTitle") {
    await saveAgentConversationRename();
  } else if (target.id === "agentCancelConversationTitle") {
    cancelAgentConversationRename();
  } else if (target.id === "agentNewConversation") {
    state.agent.conversationId = "";
    state.agent.currentConversation=null; state.agent.attachments=[];
    state.agent.messages = [];
    state.agent.draft = loadAgentDraft("");
    state.agent.renaming = false;
    state.agent.renameValue = "";
    localStorage.removeItem("researchAgentConversationId");
    renderContent();
  } else if (target.id === "deleteEntryButton") {
    await archiveEditingEntry();
  } else if (target.id === "cancelEditButton" || target.id === "dialogClose") {
    $("#entryDialog").close();
  }
  } catch (error) {
    toast(error.message);
  } finally {
    pendingButtons.delete(target);
  }
});

$("#captureContent").addEventListener("keydown", async (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  try {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    await createCapture();
  }
  } catch(error) {toast(error.message);}

});

$(".search-box").insertAdjacentHTML("beforeend", searchClearButton());
let recordSearchTimer;
$("#globalSearch").addEventListener("compositionstart", () => clearTimeout(recordSearchTimer));
function resetRecordSearch() {
  clearTimeout(recordSearchTimer);
  state.search = "";
  $("#globalSearch").value = "";
}

function applyRecordQuery() {
  clearTimeout(recordSearchTimer);
  const query = $("#globalSearch").value;
  if (state.search === query) return;
  state.search = query;
  if ($(".search-box").classList.contains("hidden")) return;
  renderContent();
  if (query.trim() && window.scrollY > 0) window.scrollTo({ top: 0, behavior: "instant" });
}
bindLiveSearch("globalSearch", input => {
  clearTimeout(recordSearchTimer);
  if (!input.value.trim()) applyRecordQuery();
  else recordSearchTimer = setTimeout(applyRecordQuery, 95);
});

document.addEventListener("input", (event) => {
  const target = event.target;
  if (!target) return;
  if (target instanceof HTMLTextAreaElement) {
    autoResizeTextarea(target);
  }
  if (target.id === "editContent") {
    updateWritingCount();
    if (!event.isComposing) scheduleEditPreview();
  }
  if (target.id === "captureContent") {
    localStorage.setItem("daybookCaptureDraft", target.value);
    updateCaptureHint();
  }
  if (target.id === "agentComposer") {
    saveAgentDraft(target.value);
  } else if (target.id === "agentConversationTitleInput") {
    state.agent.renameValue = target.value;
  }
  if (target.id === "gpuWatchIndex") {
    const numeric = Number(target.value);
    state.gpu.watchIndex = target.value === "" || !Number.isFinite(numeric) ? "" : String(Math.max(0, Math.floor(numeric)));
    localStorage.setItem("thuIeGpuWatchIndex", state.gpu.watchIndex);
    state.gpu.lastIdleSignature = gpuIdleSignature();
    localStorage.setItem("thuIeGpuIdleSignature", state.gpu.lastIdleSignature);
  }
});

document.addEventListener("paste", (event) => {
  handleImagePaste(event).catch((error) => toast(`图片保存失败：${error.message}`));
});

$("#entryDialog form").addEventListener("submit", async (event) => {
  try {
  event.preventDefault();
  await saveEdit();
  } catch(error) {toast(error.message);}

});

document.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (handleCustomSelectKeydown(event)) return;
  if (event.key === "Enter" && event.target.id === "globalSearch") {
    event.preventDefault();
    applyRecordQuery();
    return;
  }
  if (event.key === "Enter" && ["gpuIdleMem","gpuIdleUtil"].includes(event.target.id)) {
    event.preventDefault();
    event.target.dispatchEvent(new Event("change", { bubbles: true }));
    event.target.select();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    if (document.querySelector("dialog[open]")) return;
    if (event.target.closest(".rf-terminal-host, .xterm")) return;
    event.preventDefault();
    if (state.view === "gpuFiles") {
      window.ieFileWorkspace.focusFilter();
      return;
    }
    if (state.view === "agent") {
      const history = $(".agent-conversation-tools");
      if (history) {
        history.open = true;
        $("#agentConversationSearch").focus();
        $("#agentConversationSearch").select();
      }
      return;
    }
    if (state.view === "gpu" || state.view === "groupGpu") {
      const input = $(state.view === "gpu" ? "#ieGpuSearch" : "#labSearch");
      input?.focus();
      input?.select();
      return;
    }
    if ($(".search-box").classList.contains("hidden")) activateView("today").catch(error => toast(error.message));
    $("#globalSearch").focus();
    $("#globalSearch").select();
  } else if (event.altKey && event.key.toLowerCase() === "q" && !document.querySelector("dialog[open]")) {
    const capture = $("#capturePanel");
    if (!capture.classList.contains("hidden")) {
      event.preventDefault();
      capture.open = true;
      $("#captureContent").focus();
      queueAutoResizeTextareas(capture);
    }
  } else if (event.altKey && event.key.toLowerCase() === "n") {
    if (state.view === "gpuFiles" || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    openNewEntry();
  } else if (event.key === "Escape") {
    if (event.defaultPrevented) return;
    if ($("#entryDialog").open) {
      if ($("#entryDialog").classList.contains("writing-mode")) {
        event.preventDefault();
        toggleWritingMode(false);
      }
      return; // Let the native dialog handle ordinary Escape.
    }
    if (document.querySelector("dialog[open]")) return;
    if (state.search && !$(".search-box").classList.contains("hidden") && !event.target.matches("input,textarea,select")) {
      clearSearchField($("#globalSearch"));
    } else {
      closeGpuSelects();
    }
  }
  if (event.target?.id === "agentComposer" && event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    sendAgentMessage();
  }
  if (event.target?.id === "agentConversationTitleInput" && event.key === "Enter") {
    event.preventDefault();
    saveAgentConversationRename();
  } else if (event.target?.id === "agentConversationTitleInput" && event.key === "Escape") {
    event.preventDefault();
    cancelAgentConversationRename();
  }
});

document.addEventListener("dblclick", (event) => {
  if (event.target.closest("button, input, textarea, select, label")) return;
  const row = event.target.closest("[data-entry]");
  if (row?.dataset.entry) openEdit(row.dataset.entry);
});

document.addEventListener("change", async (event) => {
  try {
  if (event.target.id === "restoreBackupFile") {
    try { await restoreZip(event.target.files[0]); } catch(error) { toast("恢复失败："+error.message); }
    event.target.value="";
  } else if (event.target.id === "agentAttachments") {
    await uploadAgentAttachments(event.target.files);
  } else if (event.target.id === "agentThinking") {
    state.agent.thinking=event.target.checked; localStorage.setItem("agentThinking",String(state.agent.thinking));
  } else if (event.target.id === "importFile") {
    try {
      await importJson(event.target.files[0]);
    } catch (error) {
      toast(`导入失败：${error.message}`);
    } finally {
      event.target.value = "";
    }
  } else if (event.target.id === "importIcsFile") {
    try {
      await importIcs(event.target.files[0]);
    } catch (error) {
      toast(`ICS 导入失败：${error.message}`);
    } finally {
      event.target.value = "";
    }
  } else if (["gpuIdleMem", "gpuIdleUtil"].includes(event.target.id)) {
    const kind = event.target.id === "gpuIdleMem" ? "mem" : "util";
    if (!event.target.value) syncGpuThresholdFields(kind);
    else setGpuThreshold(kind, event.target.value);
  } else if (event.target.id === "gpuWatchIndex") {
    event.target.value = state.gpu.watchIndex;
  } else if (event.target.id === "gpuAccountSelect") {
    state.gpu.account = event.target.value;
    localStorage.setItem("thuIeGpuDashboardAccount", state.gpu.account);
    state.gpu.payload = null;
    state.gpu.loadedOnce = false;
    await refreshGpuStatus();
  } else if (event.target.id === "gpuPortFilter") {
    state.gpu.port = event.target.value;
    localStorage.setItem("thuIeGpuDashboardPort", state.gpu.port);
    state.gpu.payload = null;
    state.gpu.loadedOnce = false;
    await refreshGpuStatus();
  } else if (event.target.id === "gpuAutoRefresh") {
    state.gpu.auto = event.target.checked;
    resetGpuTimer();
  } else if (event.target.id === "gpuIdleNotify") {
    state.gpu.idleNotify = event.target.checked;
    localStorage.setItem("thuIeGpuIdleNotify", String(state.gpu.idleNotify));
    state.gpu.lastIdleSignature = gpuIdleSignature();
    localStorage.setItem("thuIeGpuIdleSignature", state.gpu.lastIdleSignature);
    if (state.gpu.idleNotify) await requestNotificationPermission();
  } else if (event.target.id === "gpuRefreshInterval") {
    state.gpu.interval = Number(event.target.value || 20000);
    resetGpuTimer();
  } else if (event.target.id === "agentConversationSelect") {
    state.agent.conversationId = event.target.value;
    state.agent.messages = [];
    if (state.agent.conversationId) {
      localStorage.setItem("researchAgentConversationId", state.agent.conversationId);
      await loadAgentConversation();
    } else {
      localStorage.removeItem("researchAgentConversationId");
      state.agent.draft = loadAgentDraft("");
    }
    state.agent.renaming = false;
    state.agent.renameValue = "";
    renderContent();
  }
  } catch(error) {toast(error.message);}

});

setInterval(checkReminders, 30 * 1000);
setInterval(checkDailyPrompts, 60 * 1000);

window.addEventListener("message", handleHtmlFrameMessage);

window.addEventListener("resize", () => queueAutoResizeTextareas($("#entryDialog")?.open ? document : $("#app")));

window.addEventListener("hashchange", async () => {
  try {
  if (location.hash.startsWith("#record/")) {
    const id=decodeURIComponent(location.hash.slice(8));
    if (!state.entries.some(e=>e.id===id)) { const result=await api("/api/entries?id="+encodeURIComponent(id)+"&include_archived=true"); state.entries.push(...result.entries); }
    openEdit(id); return;
  }
  const view = viewFromHash();
  if (view && view !== state.view) {
    await activateView(view, false);
  }
  } catch(error) {toast(error.message);}

});

$("#captureContent").value=localStorage.getItem("daybookCaptureDraft") || "";

async function bootDaybook() {
  const content = $("#content");
  content.setAttribute("aria-busy", "true");
  content.innerHTML = '<div class="page-loading" role="status"><span class="loading-indicator" aria-hidden="true"></span>正在加载日程本…</div>';
  try {
    await loadAll();
  } catch (error) {
    console.error(error);
    content.innerHTML = `<section class="page-error panel"><h2>暂时无法加载日程本</h2><p>${escapeHtml(error.message)}</p><button class="primary-button" type="button" data-retry-load>${icon("refresh")}重新加载</button></section>`;
  } finally {
    content.removeAttribute("aria-busy");
  }
}

bootDaybook();


document.addEventListener("dragover",event=>{if(state.view==="agent" && event.dataTransfer?.types.includes("Files"))event.preventDefault();});
document.addEventListener("drop",event=>{if(state.view==="agent" && event.dataTransfer?.files.length){event.preventDefault();uploadAgentAttachments(event.dataTransfer.files);}});
document.addEventListener("paste",event=>{if(event.target.id==="agentComposer"){const files=[...event.clipboardData.items].filter(i=>i.kind==="file").map(i=>i.getAsFile());if(files.length){event.preventDefault();uploadAgentAttachments(files);}}});
document.addEventListener("toggle",event=>{if(event.target.id==="agentOperationDetails")state.agent.operationsOpen=event.target.open;},true);
