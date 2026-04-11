const statusText = document.getElementById("statusText");
const settingsMeta = document.getElementById("settingsMeta");
const quickStats = document.getElementById("quickStats");
const panelToast = document.getElementById("panelToast");
const panelToastText = document.getElementById("panelToastText");
const panelToastClose = document.getElementById("panelToastClose");
const suspendNow = document.getElementById("suspendNow");
const groupNow = document.getElementById("groupNow");
const ungroupNow = document.getElementById("ungroupNow");
const dedupeNow = document.getElementById("dedupeNow");
const archiveNow = document.getElementById("archiveNow");
const autoSuspendMeta = document.getElementById("autoSuspendMeta");
const autoSuspendToggle = document.getElementById("autoSuspendToggle");
const autoSuspendState = document.getElementById("autoSuspendState");
const autoGroupToggle = document.getElementById("autoGroupToggle");
const autoGroupState = document.getElementById("autoGroupState");
const autoArchiveToggle = document.getElementById("autoArchiveToggle");
const autoArchiveState = document.getElementById("autoArchiveState");
const saveSnapshot = document.getElementById("saveSnapshot");
const snapshotList = document.getElementById("snapshotList");
const archiveList = document.getElementById("archiveList");
const autoArchiveMeta = document.getElementById("autoArchiveMeta");
let statusTimer = null;
let toastTimer = null;
let readyText = "Ready";
let currentLanguage = null;
let previewLanguage = null;
let nextBackgroundIdleAt = null;
let nextAutoArchiveAt = null;
let autoArchiveCountdownTimer = null;
let autoArchiveMetaState = {
  lastAutoArchive: null,
  autoArchiveEnabled: false,
  settings: {},
};

function t(key, substitutions) {
  return window.TabManagerI18n.t(key, substitutions);
}

async function applyLocale(language) {
  const nextLanguage = language || "system";
  if (currentLanguage === nextLanguage && window.TabManagerI18n.getLocale()) {
    return;
  }
  await window.TabManagerI18n.load(nextLanguage);
  window.TabManagerI18n.localizeDocument(document);
  readyText = t("statusReady");
  currentLanguage = nextLanguage;
}

function setStatus(text) {
  if (!statusText) {
    setSummary(text, "saving");
    return;
  }
  if (statusTimer) {
    clearTimeout(statusTimer);
    statusTimer = null;
  }
  statusText.textContent = text;
  if (text !== readyText) {
    statusTimer = setTimeout(() => {
      statusText.textContent = readyText;
    }, 1800);
  }
}

function setSummary(text, tone = "neutral") {
  if (!panelToast || !panelToastText) return;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  panelToastText.textContent = text;
  panelToast.classList.remove(
    "is-neutral",
    "is-success",
    "is-warning",
    "is-saving",
  );
  panelToast.classList.add(`is-${tone}`);
  panelToast.classList.remove("is-hidden");
  toastTimer = setTimeout(() => {
    panelToast.classList.add("is-hidden");
  }, 2200);
}

async function loadState() {
  const state = await chrome.runtime.sendMessage({ type: "get_state" });
  const activeLanguage = previewLanguage || state.settings?.language;
  await applyLocale(activeLanguage);
  renderSnapshots(state.snapshots || []);
  renderArchives(state.archives || []);
  nextBackgroundIdleAt = state.runtime?.nextBackgroundIdleAt || null;
  nextAutoArchiveAt = state.settings?.autoArchive
    ? state.runtime?.nextAutoArchiveAt || null
    : null;
  renderAutoArchiveMeta(state.runtime?.lastAutoArchive, state.settings || {});
  renderSettings(state.settings || {});
  await renderQuickStats();
}

function renderSettings(settings) {
  const idle = settings.idleMinutes || 20;
  const autoGroup = settings.autoGroup
    ? t("metaAutoGroupOn")
    : t("metaAutoGroupOff");
  const whitelistCount = (settings.whitelist || []).length;
  const autoArchive = settings.autoArchive
    ? t("metaAutoArchiveOn")
    : t("metaAutoArchiveOff");
  settingsMeta.textContent = t("settingsMetaFormat", [
    String(idle),
    autoGroup,
    autoArchive,
    String(whitelistCount),
  ]);

  if (autoGroupToggle) {
    const enabled = settings.autoGroup;
    autoGroupToggle.checked = enabled;
    if (autoGroupState) {
      autoGroupState.textContent = enabled ? t("stateOn") : t("stateOff");
      autoGroupState.classList.toggle("on", enabled);
    }
  }

  if (autoSuspendToggle) {
    const enabled = settings.autoSuspend;
    autoSuspendToggle.checked = enabled;
    if (autoSuspendState) {
      autoSuspendState.textContent = enabled ? t("stateOn") : t("stateOff");
      autoSuspendState.classList.toggle("on", enabled);
    }
  }

  if (autoArchiveToggle) {
    const enabled = settings.autoArchive;
    autoArchiveToggle.checked = enabled;
    if (autoArchiveState) {
      autoArchiveState.textContent = enabled ? t("stateOn") : t("stateOff");
      autoArchiveState.classList.toggle("on", enabled);
    }
  }

  renderTimedActionMeta(settings);
}

async function renderQuickStats() {
  try {
    const tabs = await chrome.tabs.query({});
    const groups = await chrome.tabGroups.query({});
    quickStats.textContent = t("statsFormat", [
      String(tabs.length),
      String(groups.length),
    ]);
  } catch (err) {
    quickStats.textContent = "";
  }
}

function renderSnapshots(snapshots) {
  snapshotList.innerHTML = "";
  if (!snapshots.length) {
    snapshotList.innerHTML = `<div class="snapshot-meta">${t("emptySnapshots")}</div>`;
    return;
  }

  snapshots.slice(0, 5).forEach((snapshot) => {
    const div = document.createElement("div");
    div.className = "snapshot";
    div.innerHTML = `
      <div class="snapshot-title">${t("snapshotSavedAt", formatDate(snapshot.createdAt))}</div>
      <div class="snapshot-meta">${t("tabsCount", String(snapshot.tabs.length))}</div>
      <div class="snapshot-actions">
        <button data-restore="${snapshot.id}">${t("restore")}</button>
        <button data-delete="${snapshot.id}" class="ghost">${t("delete")}</button>
      </div>
    `;
    div.querySelector("button").addEventListener("click", async () => {
      const response = await chrome.runtime.sendMessage({
        type: "restore_snapshot",
        snapshotId: snapshot.id,
      });
      setSummary(
        response?.restoredTabs
          ? t("summarySnapshotRestored", String(response.restoredTabs))
          : t("summarySnapshotRestoredFallback"),
        response?.restoredTabs ? "success" : "warning",
      );
      setStatus(t("statusSnapshotRestored"));
      await renderQuickStats();
    });
    div
      .querySelector("button[data-delete]")
      .addEventListener("click", async (event) => {
        event.stopPropagation();
        await chrome.runtime.sendMessage({
          type: "delete_snapshot",
          snapshotId: snapshot.id,
        });
        setSummary(t("summarySnapshotDeleted"), "success");
        setStatus(t("statusSnapshotDeleted"));
        await loadState();
      });
    snapshotList.appendChild(div);
  });
}

function renderArchives(archives) {
  archiveList.innerHTML = "";
  if (!archives.length) {
    archiveList.innerHTML = `<div class="snapshot-meta">${t("emptyArchives")}</div>`;
    return;
  }

  archives.slice(0, 5).forEach((archive) => {
    const div = document.createElement("div");
    div.className = "snapshot";
    div.innerHTML = `
      <div class="snapshot-title">${t("archiveSavedAt", formatDate(archive.createdAt))}</div>
      <div class="snapshot-meta">${t("tabsCount", String(archive.tabs.length))}</div>
      <div class="snapshot-actions">
        <button data-restore="${archive.id}">${t("restore")}</button>
        <button data-delete="${archive.id}" class="ghost">${t("delete")}</button>
      </div>
    `;
    div.querySelector("button").addEventListener("click", async () => {
      const response = await chrome.runtime.sendMessage({
        type: "restore_archive",
        archiveId: archive.id,
      });
      setSummary(
        response?.restoredTabs
          ? t("summaryArchiveRestored", String(response.restoredTabs))
          : t("summaryArchiveRestoredFallback"),
        response?.restoredTabs ? "success" : "warning",
      );
      setStatus(t("statusArchiveRestored"));
      await renderQuickStats();
    });
    div
      .querySelector("button[data-delete]")
      .addEventListener("click", async (event) => {
        event.stopPropagation();
        await chrome.runtime.sendMessage({
          type: "delete_archive",
          archiveId: archive.id,
        });
        setSummary(t("summaryArchiveDeleted"), "success");
        setStatus(t("statusArchiveDeleted"));
        await loadState();
      });
    archiveList.appendChild(div);
  });
}

function formatCountdown(targetTime) {
  if (!targetTime) return "";
  const remainingMs = Math.max(0, targetTime - Date.now());
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function updateAutoSuspendMeta(settings) {
  if (!autoSuspendMeta) return;

  if (settings.autoSuspend) {
    if (!nextBackgroundIdleAt || Date.now() >= nextBackgroundIdleAt) {
      const idleMinutes = Number(settings.idleMinutes || 20);
      nextBackgroundIdleAt = Date.now() + idleMinutes * 60 * 1000;
    }
    autoSuspendMeta.textContent = `${t("suspendIdleTabs")} · ${t("nextBackgroundScanIn", formatCountdown(nextBackgroundIdleAt))}`;
    autoSuspendMeta.style.display = "block";
  } else {
    autoSuspendMeta.textContent = "";
    autoSuspendMeta.style.display = "none";
  }
}

function updateAutoArchiveMeta(settings) {
  if (!autoArchiveMeta) return;
  const { lastAutoArchive, autoArchiveEnabled } = autoArchiveMetaState;

  if (!autoArchiveEnabled && !lastAutoArchive?.timestamp) {
    autoArchiveMeta.textContent = "";
    autoArchiveMeta.style.display = "none";
    return;
  }

  const parts = [];
  if (autoArchiveEnabled) {
    if (!nextAutoArchiveAt || Date.now() >= nextAutoArchiveAt) {
      const periodInMinutes = Number(settings.archiveIdleMinutes) || 60;
      nextAutoArchiveAt = Date.now() + periodInMinutes * 60 * 1000;
    }
    parts.push(t("nextBackgroundScanIn", formatCountdown(nextAutoArchiveAt)));
  }
  if (lastAutoArchive?.timestamp) {
    const time = new Date(lastAutoArchive.timestamp).toLocaleTimeString();
    const result = t("autoArchiveRunStats", [
      String(lastAutoArchive.scanned || 0),
      String(lastAutoArchive.archived || 0),
      String(lastAutoArchive.skipped || 0),
    ]);
    parts.push(`${time} · ${result}`);
  }

  autoArchiveMeta.textContent = `${t("autoArchiveTitle")} · ${parts.join(" · ")}`;
  autoArchiveMeta.style.display = "block";
}

function renderTimedActionMeta(settings) {
  updateAutoSuspendMeta(settings);
  updateAutoArchiveMeta(settings);
}

function syncAutoArchiveCountdownTimer() {
  if (autoArchiveCountdownTimer) {
    clearInterval(autoArchiveCountdownTimer);
    autoArchiveCountdownTimer = null;
  }
  if (
    nextBackgroundIdleAt ||
    (autoArchiveMetaState.autoArchiveEnabled && nextAutoArchiveAt)
  ) {
    autoArchiveCountdownTimer = setInterval(() => {
      renderTimedActionMeta(autoArchiveMetaState.settings);
    }, 1000);
  }
}

function renderAutoArchiveMeta(lastAutoArchive, settings) {
  autoArchiveMetaState = {
    lastAutoArchive,
    autoArchiveEnabled: settings.autoArchive,
    settings,
  };
  renderTimedActionMeta(settings);
  syncAutoArchiveCountdownTimer();
}

function formatDate(timestamp) {
  return new Date(timestamp).toLocaleString();
}

if (suspendNow) {
  suspendNow.addEventListener("click", async () => {
    setStatus(t("statusSuspending"));
    const response = await chrome.runtime.sendMessage({ type: "suspend_now" });
    setStatus(
      response?.discarded
        ? t("statusSuspendedTabs", String(response.discarded))
        : t("statusNoIdleTabs"),
    );
    setSummary(
      response?.discarded
        ? t("summarySuspendedTabs", String(response.discarded))
        : t("summaryNoSuspendedTabs"),
      response?.discarded ? "success" : "warning",
    );
    await renderQuickStats();
  });
}

if (groupNow) {
  groupNow.addEventListener("click", async () => {
    setStatus(t("statusGrouping"));
    const response = await chrome.runtime.sendMessage({ type: "group_now" });
    const touched =
      (response?.attachedTabs || 0) + (response?.mergedGroups || 0);
    setStatus(touched ? t("statusTabsGrouped") : t("statusNoGroupingChanges"));
    setSummary(
      touched
        ? t("summaryGroupingChanged", [
            String(response.attachedTabs || 0),
            String(response.createdGroups || 0),
            String(response.mergedGroups || 0),
          ])
        : t("summaryGroupingClean"),
      touched ? "success" : "warning",
    );
    await renderQuickStats();
  });
}

if (ungroupNow) {
  ungroupNow.addEventListener("click", async () => {
    setStatus(t("statusUngrouping"));
    const response = await chrome.runtime.sendMessage({ type: "ungroup_now" });
    setStatus(
      response?.ungrouped
        ? t("statusUngroupedTabs", String(response.ungrouped))
        : t("statusNoGroupedTabs"),
    );
    setSummary(
      response?.ungrouped
        ? t("summaryUngroupedTabs", String(response.ungrouped))
        : t("summaryNoUngroupedTabs"),
      response?.ungrouped ? "success" : "warning",
    );
    await renderQuickStats();
  });
}

if (dedupeNow) {
  dedupeNow.addEventListener("click", async () => {
    setStatus(t("statusClosingDuplicates"));
    const response = await chrome.runtime.sendMessage({ type: "dedupe_now" });
    setStatus(
      response?.closedTabs
        ? t("statusClosedDuplicates", String(response.closedTabs))
        : t("statusNoDuplicates"),
    );
    setSummary(
      response?.closedTabs
        ? t("summaryClosedDuplicates", String(response.closedTabs))
        : t("summaryNoDuplicates"),
      response?.closedTabs ? "success" : "warning",
    );
    await renderQuickStats();
  });
}

if (archiveNow) {
  archiveNow.addEventListener("click", async () => {
    setStatus(t("statusArchiving"));
    const response = await chrome.runtime.sendMessage({ type: "archive_now" });
    setStatus(
      response?.archived
        ? t("statusArchivedTabs", String(response.archived))
        : t("statusNoArchivedTabs"),
    );
    setSummary(
      response?.archived
        ? t("summaryArchivedTabs", [
            String(response.archived),
            String(response.closed || 0),
          ])
        : t("summaryNoArchivedTabs"),
      response?.archived ? "success" : "warning",
    );
    await loadState();
  });
}

if (saveSnapshot) {
  saveSnapshot.addEventListener("click", async () => {
    const response = await chrome.runtime.sendMessage({
      type: "save_snapshot",
    });
    setStatus(
      response?.savedTabs
        ? t("statusSavedTabs", String(response.savedTabs))
        : t("statusSnapshotSaved"),
    );
    setSummary(
      response?.savedTabs
        ? t("summarySnapshotSaved", String(response.savedTabs))
        : t("summarySnapshotSavedFallback"),
      response?.savedTabs ? "success" : "warning",
    );
    await loadState();
  });
}

if (autoGroupToggle) {
  autoGroupToggle.addEventListener("change", async () => {
    const next = autoGroupToggle.checked;
    await chrome.runtime.sendMessage({
      type: "set_settings",
      payload: { autoGroup: next },
    });
    if (next) {
      const response = await chrome.runtime.sendMessage({ type: "group_now" });
      setSummary(
        t("summaryAutoGroupEnabled", [
          String(response?.attachedTabs || 0),
          String(response?.createdGroups || 0),
          String(response?.mergedGroups || 0),
        ]),
        "success",
      );
    } else {
      setSummary(t("summaryAutoGroupDisabled"), "success");
    }
    setStatus(next ? t("statusAutoGroupOn") : t("statusAutoGroupOff"));
    if (autoGroupState) {
      autoGroupState.textContent = next ? t("stateOn") : t("stateOff");
      autoGroupState.classList.toggle("on", next);
    }
    await loadState();
  });
}

if (autoSuspendToggle) {
  autoSuspendToggle.addEventListener("change", async () => {
    const next = autoSuspendToggle.checked;
    await chrome.runtime.sendMessage({
      type: "set_settings",
      payload: { autoSuspend: next },
    });
    if (autoSuspendState) {
      autoSuspendState.textContent = next ? t("stateOn") : t("stateOff");
      autoSuspendState.classList.toggle("on", next);
    }
    setStatus(next ? t("statusAutoSuspendOn") : t("statusAutoSuspendOff"));
    setSummary(
      next ? t("summaryAutoSuspendEnabled") : t("summaryAutoSuspendDisabled"),
      "success",
    );

    const settings = await chrome.runtime.sendMessage({ type: "get_settings" });
    if (next && settings?.settings) {
      const idleMinutes = settings.settings.idleMinutes || 20;
      nextBackgroundIdleAt = Date.now() + idleMinutes * 60 * 1000;
    } else {
      nextBackgroundIdleAt = null;
    }

    await loadState();
  });
}

if (autoArchiveToggle) {
  autoArchiveToggle.addEventListener("change", async () => {
    const next = autoArchiveToggle.checked;
    await chrome.runtime.sendMessage({
      type: "set_settings",
      payload: { autoArchive: next },
    });
    if (autoArchiveState) {
      autoArchiveState.textContent = next ? t("stateOn") : t("stateOff");
      autoArchiveState.classList.toggle("on", next);
    }
    setStatus(next ? t("metaAutoArchiveOn") : t("metaAutoArchiveOff"));
    setSummary(
      next ? t("summaryAutoArchiveEnabled") : t("summaryAutoArchiveDisabled"),
      "success",
    );
    await loadState();
  });
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes.settings || changes.snapshots || changes.archives) {
    loadState();
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "state_updated") {
    if (
      previewLanguage &&
      message.language &&
      message.language === previewLanguage
    ) {
      previewLanguage = null;
    }
    loadState();
  }
  if (message?.type === "preview_language") {
    previewLanguage = message.language || "system";
    applyLocale(message.language);
  }
});

if (panelToastClose) {
  panelToastClose.addEventListener("click", () => {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (panelToast) {
      panelToast.classList.add("is-hidden");
    }
  });
}

loadState();

(function initSearchAndGroup() {
  const input = document.getElementById("sgInput");
  const clearBtn = document.getElementById("sgClearBtn");
  const selectedBadge = document.getElementById("sgSelectedBadge");
  const selectedCount = document.getElementById("sgSelectedCount");
  const list = document.getElementById("sgList");
  const groupBar = document.getElementById("sgGroupBar");
  const groupName = document.getElementById("sgGroupName");
  const colorPicker = document.getElementById("sgColorPicker");
  const createBtn = document.getElementById("sgCreateBtn");
  const feedback = document.getElementById("sgFeedback");

  if (!input || !list) return;

  let allTabs = [];
  let displayTabs = [];
  let selectedIds = new Set();
  let focusedIndex = -1;
  let selectedColor = "blue";
  let debounceTimer = null;
  const DEBOUNCE_MS = 80;
  const MAX_DISPLAY = 50;

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function highlight(text, query) {
    if (!query) return escapeHtml(text);
    const safeQ = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const parts = escapeHtml(text).split(
      new RegExp(
        `(${escapeHtml(query).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`,
        "gi",
      ),
    );

    const re = new RegExp(`(${safeQ})`, "gi");
    return escapeHtml(text).replace(re, "<mark>$1</mark>");
  }

  function getHost(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  }

  async function refreshCache() {
    try {
      const res = await chrome.runtime.sendMessage({
        type: "get_tabs_for_panel",
      });
      allTabs = res?.ok ? res.tabs : [];
    } catch {
      allTabs = [];
    }
  }

  function filterTabs(query) {
    const q = query.trim().toLowerCase();
    if (!q) return allTabs.slice(0, MAX_DISPLAY);

    const titlePrefix = [];
    const titleContain = [];
    const urlContain = [];

    for (const tab of allTabs) {
      const title = (tab.title || "").toLowerCase();
      const url = (tab.url || "").toLowerCase();
      if (title.startsWith(q)) titlePrefix.push(tab);
      else if (title.includes(q)) titleContain.push(tab);
      else if (url.includes(q)) urlContain.push(tab);
    }
    return [...titlePrefix, ...titleContain, ...urlContain].slice(
      0,
      MAX_DISPLAY,
    );
  }

  function render(query = "") {
    displayTabs = filterTabs(query);
    list.innerHTML = "";
    focusedIndex = -1;

    if (!displayTabs.length) {
      const empty = document.createElement("div");
      empty.className = "sg-empty";
      empty.textContent = query.trim()
        ? `No tabs matching "${query.trim()}"`
        : "No tabs open.";
      list.appendChild(empty);
      return;
    }

    for (const tab of displayTabs) {
      list.appendChild(buildItem(tab, query));
    }

    const hint = document.createElement("div");
    hint.className = "sg-hint-bar";
    hint.innerHTML =
      `<span class="sg-kbd">↑↓</span> navigate &nbsp;` +
      `<span class="sg-kbd">↵</span> jump &nbsp;` +
      `<span class="sg-kbd">Space</span> select &nbsp;` +
      `<span class="sg-kbd">Esc</span> clear`;
    list.appendChild(hint);
  }

  function buildItem(tab, query) {
    const item = document.createElement("div");
    item.className = "sg-item";
    item.dataset.tabId = tab.id;
    if (selectedIds.has(tab.id)) item.classList.add("is-selected");

    const cb = document.createElement("div");
    cb.className = "sg-checkbox";
    const tick = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    tick.setAttribute("viewBox", "0 0 8 8");
    tick.setAttribute("fill", "none");
    tick.classList.add("sg-checkbox-tick");
    const tp = document.createElementNS("http://www.w3.org/2000/svg", "path");
    tp.setAttribute("d", "M1 4l2 2 4-4");
    tp.setAttribute("stroke", "white");
    tp.setAttribute("stroke-width", "1.5");
    tp.setAttribute("stroke-linecap", "round");
    tp.setAttribute("stroke-linejoin", "round");
    tick.appendChild(tp);
    cb.appendChild(tick);

    let fav;
    if (tab.favIconUrl) {
      fav = document.createElement("img");
      fav.className = "sg-favicon";
      fav.src = tab.favIconUrl;
      fav.alt = "";
      fav.addEventListener("error", () => {
        const ph = document.createElement("div");
        ph.className = "sg-favicon-placeholder";
        fav.replaceWith(ph);
      });
    } else {
      fav = document.createElement("div");
      fav.className = "sg-favicon-placeholder";
    }

    const textWrap = document.createElement("div");
    textWrap.className = "sg-item-text";

    const titleEl = document.createElement("div");
    titleEl.className = "sg-item-title";
    titleEl.innerHTML = highlight(tab.title || "(no title)", query.trim());
    titleEl.title = tab.title || "(no title)";
    const hostEl = document.createElement("div");
    hostEl.className = "sg-item-host";
    hostEl.textContent = getHost(tab.url);
    hostEl.title = getHost(tab.url);

    textWrap.appendChild(titleEl);
    textWrap.appendChild(hostEl);

    item.appendChild(cb);
    item.appendChild(fav);
    item.appendChild(textWrap);

    if (tab.active) {
      const dot = document.createElement("div");
      dot.className = "sg-active-dot";
      item.appendChild(dot);
    }

    cb.addEventListener("click", (e) => {
      e.stopPropagation();
      handleItemClick(tab, item, true);
    });

    item.addEventListener("click", () => handleItemClick(tab, item, false));

    return item;
  }

  function handleItemClick(tab, item, clickedOnCheckbox) {
    if (clickedOnCheckbox || selectedIds.size > 0) {
      toggleSelect(tab.id, item);
      return;
    }

    chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }

  function toggleSelect(tabId, itemEl) {
    if (selectedIds.has(tabId)) {
      selectedIds.delete(tabId);
      itemEl?.classList.remove("is-selected");
    } else {
      selectedIds.add(tabId);
      itemEl?.classList.add("is-selected");
    }
    syncSelectionUI();
  }

  function syncSelectionUI() {
    const n = selectedIds.size;

    if (n > 0) {
      selectedCount.textContent = n;
      selectedBadge.hidden = false;
    } else {
      selectedBadge.hidden = true;
    }

    groupBar.hidden = n === 0;
  }

  function getVisibleItems() {
    return [...list.querySelectorAll(".sg-item")];
  }

  function setFocused(idx) {
    const items = getVisibleItems();
    items.forEach((el, i) => el.classList.toggle("is-focused", i === idx));
    if (idx >= 0 && idx < items.length) {
      items[idx].scrollIntoView({ block: "nearest" });
    }
    focusedIndex = idx;
  }

  input.addEventListener("keydown", (e) => {
    const items = getVisibleItems();
    const n = items.length;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setFocused(n ? (focusedIndex + 1) % n : -1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setFocused(n ? (focusedIndex - 1 + n) % n : -1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (focusedIndex >= 0 && focusedIndex < n) {
        const tabId = Number(items[focusedIndex].dataset.tabId);
        const tab = displayTabs.find((t) => t.id === tabId);
        if (tab) handleItemClick(tab, items[focusedIndex], false);
      }
    } else if (e.key === " " && focusedIndex >= 0) {
      e.preventDefault();
      const tabId = Number(items[focusedIndex].dataset.tabId);
      const tab = displayTabs.find((t) => t.id === tabId);
      if (tab) handleItemClick(tab, items[focusedIndex], true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (selectedIds.size > 0) {
        clearSelection();
      } else {
        clearInput();
      }
    }
  });

  input.addEventListener("input", () => {
    const q = input.value;
    clearBtn.hidden = !q;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => render(q), DEBOUNCE_MS);
  });

  input.addEventListener("focus", async () => {
    await refreshCache();
    render(input.value);
  });

  clearBtn.addEventListener("click", clearInput);

  function clearInput() {
    input.value = "";
    clearBtn.hidden = true;
    render("");
    input.focus();
  }

  function clearSelection() {
    selectedIds.clear();
    list
      .querySelectorAll(".sg-item.is-selected")
      .forEach((el) => el.classList.remove("is-selected"));
    syncSelectionUI();
  }

  colorPicker.querySelectorAll(".sg-swatch").forEach((swatch) => {
    swatch.addEventListener("click", () => {
      colorPicker.querySelectorAll(".sg-swatch").forEach((s) => {
        s.classList.remove("is-selected");
        s.setAttribute("aria-checked", "false");
      });
      swatch.classList.add("is-selected");
      swatch.setAttribute("aria-checked", "true");
      selectedColor = swatch.dataset.color;
    });
  });

  createBtn.addEventListener("click", async () => {
    let name = groupName.value.trim();
    if (!name) {
      name = "New Group";
    }
    const tabIds = [...selectedIds];

    const res = await chrome.runtime.sendMessage({
      type: "create_custom_group",
      payload: { tabIds, name, color: selectedColor },
    });

    if (res?.ok) {
      showFeedback(`✓ "${res.name}" created (${res.tabCount} tabs)`, "success");
      groupName.value = "";
      clearSelection();
      await refreshCache();
      render(input.value);
    } else {
      const msg =
        {
          no_tabs: "Select at least one tab.",
          no_name: "Enter a group name.",
        }[res?.error] || "Failed to create group.";
      showFeedback("✕ " + msg, "error");
    }
  });

  function showFeedback(text, tone) {
    feedback.textContent = text;
    feedback.className = `sg-feedback is-${tone}`;
    feedback.hidden = false;
    setTimeout(() => {
      feedback.hidden = true;
    }, 3000);
  }

  chrome.tabs.onCreated.addListener(async () => {
    await refreshCache();
    render(input.value);
  });
  chrome.tabs.onRemoved.addListener(async (tabId) => {
    selectedIds.delete(tabId);
    await refreshCache();
    render(input.value);
    syncSelectionUI();
  });
  chrome.tabs.onUpdated.addListener(async (_, changeInfo) => {
    if (changeInfo.title || changeInfo.status === "complete") {
      await refreshCache();
      render(input.value);
    }
  });
  refreshCache().then(() => render(""));
})();

window.addEventListener("beforeunload", () => {
  if (autoArchiveCountdownTimer) {
    clearInterval(autoArchiveCountdownTimer);
  }
  if (toastTimer) {
    clearTimeout(toastTimer);
  }
});
