import {
  GROUP_COLOR_HEX,
  THEMES,
  filterAndRankTabs,
  getGroupHost,
  getHost,
  isWebUrl,
} from "./lib/core.js";

const t = (key, substitutions) => window.TabManagerI18n.t(key, substitutions);
const $ = (id) => document.getElementById(id);
const SVG_NS = "http://www.w3.org/2000/svg";

const ICONS = {
  globe: [
    ["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M3 12h18" }],
    ["path", { d: "M12 3c2.5 2.5 4 5.7 4 9s-1.5 6.5-4 9c-2.5-2.5-4-5.7-4-9s1.5-6.5 4-9z" }],
  ],
  close: [["path", { d: "M6 6l12 12M18 6L6 18" }]],
  moon: [["path", { d: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" }]],
  sun: [
    ["circle", { cx: 12, cy: 12, r: 4 }],
    ["path", { d: "M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" }],
  ],
  pin: [
    ["path", { d: "M12 17v5" }],
    ["path", { d: "M9 3h6l-1 7 3 3v2H7v-2l3-3-1-7z" }],
  ],
  search: [
    ["circle", { cx: 11, cy: 11, r: 7 }],
    ["path", { d: "M20 20l-3.5-3.5" }],
  ],
  tabs: [
    ["rect", { x: 3, y: 4, width: 18, height: 16, rx: 3 }],
    ["path", { d: "M3 9h18" }],
  ],
  archive: [
    ["rect", { x: 3, y: 4, width: 18, height: 4, rx: 1 }],
    ["path", { d: "M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8" }],
    ["path", { d: "M10 12h4" }],
  ],
  snapshot: [
    ["path", { d: "M4 7h16" }],
    ["rect", { x: 4, y: 7, width: 16, height: 13, rx: 2 }],
    ["path", { d: "M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" }],
  ],
};

const ERROR_KEYS = {
  no_tabs: "errorNoTabs",
  no_archivable_tabs: "errorNoArchivable",
  no_groupable_tabs: "errorNoGroupable",
  no_tabs_to_save: "errorNoTabsToSave",
  mixed_windows: "errorMixedWindows",
  not_found: "errorNotFound",
};

const els = {
  summary: $("summary"),
  navBtns: [...document.querySelectorAll(".nav-btn")],
  views: {
    tabs: $("view-tabs"),
    automate: $("view-automate"),
    saved: $("view-saved"),
  },
  savedCount: $("savedCount"),
  tabSearch: $("tabSearch"),
  searchClear: $("searchClear"),
  scopeSwitch: $("scopeSwitch"),
  scopeWindow: $("scopeWindow"),
  scopeAll: $("scopeAll"),
  resultCount: $("resultCount"),
  tabList: $("tabList"),
  listHint: $("listHint"),
  bulkBar: $("bulkBar"),
  bulkCount: $("bulkCount"),
  bulkSelectAll: $("bulkSelectAll"),
  bulkClear: $("bulkClear"),
  bulkGroup: $("bulkGroup"),
  bulkArchive: $("bulkArchive"),
  bulkClose: $("bulkClose"),
  groupEditor: $("groupEditor"),
  groupName: $("groupName"),
  groupColors: $("groupColors"),
  groupCancel: $("groupCancel"),
  groupCreate: $("groupCreate"),
  autoSuspendToggle: $("autoSuspendToggle"),
  idleMinutesInline: $("idleMinutesInline"),
  suspendMeta: $("suspendMeta"),
  autoGroupToggle: $("autoGroupToggle"),
  autoArchiveToggle: $("autoArchiveToggle"),
  archiveMinutesInline: $("archiveMinutesInline"),
  archiveMeta: $("archiveMeta"),
  lastScanMeta: $("lastScanMeta"),
  actionSuspend: $("actionSuspend"),
  actionArchive: $("actionArchive"),
  actionGroup: $("actionGroup"),
  actionDedupe: $("actionDedupe"),
  actionUngroup: $("actionUngroup"),
  ungroupLabel: $("ungroupLabel"),
  themeToggle: $("themeToggle"),
  openOptions: $("openOptions"),
  openOptions2: $("openOptions2"),
  paneSnapshots: $("paneSnapshots"),
  paneArchive: $("paneArchive"),
  snapCount: $("snapCount"),
  archCount: $("archCount"),
  snapshotsPane: $("snapshotsPane"),
  archivePane: $("archivePane"),
  saveSnapshotBtn: $("saveSnapshotBtn"),
  snapshotList: $("snapshotList"),
  archiveList: $("archiveList"),
  toast: $("toast"),
  toastText: $("toastText"),
};

const state = {
  settings: null,
  snapshots: [],
  archives: [],
  runtime: { nextScanAt: null, lastScan: null },
  appliedLanguage: undefined,
  view: "tabs",
  savedPane: "snapshots",
  scope: "window",
  windowId: null,
  windowOrder: new Map(),
  windowCount: 1,
  tabs: [],
  groups: new Map(),
  query: "",
  visibleTabs: [],
  focusedIndex: -1,
  selected: new Set(),
  groupColor: "blue",
  ungroupArmed: false,
  ungroupTimer: null,
};

/* ------------------------------------------------------------------ */
/* Small utilities                                                     */
/* ------------------------------------------------------------------ */

function makeIcon(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of ICONS[name] || []) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
      node.setAttribute(key, String(value));
    }
    svg.appendChild(node);
  }
  return svg;
}

function makeEmptyState(iconName, titleText, descText, extraClass = "") {
  const wrap = document.createElement("div");
  wrap.className = `empty-state ${extraClass}`.trim();
  const icon = document.createElement("div");
  icon.className = "empty-icon";
  icon.appendChild(makeIcon(iconName));
  wrap.appendChild(icon);
  if (titleText) {
    const title = document.createElement("div");
    title.className = "empty-title";
    title.textContent = titleText;
    wrap.appendChild(title);
  }
  if (descText) {
    const desc = document.createElement("div");
    desc.className = "empty-desc";
    desc.textContent = descText;
    wrap.appendChild(desc);
  }
  return wrap;
}

function formatCountdown(targetTime) {
  if (!targetTime) return "";
  const remaining = Math.max(0, targetTime - Date.now());
  const totalSeconds = Math.ceil(remaining / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatClock(timestamp) {
  try {
    return new Intl.DateTimeFormat(window.TabManagerI18n.getIntlLocale(), {
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleTimeString();
  }
}

function formatDateTime(timestamp) {
  try {
    return new Intl.DateTimeFormat(window.TabManagerI18n.getIntlLocale(), {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

function highlightText(text, query) {
  const frag = document.createDocumentFragment();
  const source = String(text || "");
  const q = String(query || "").trim();
  if (!q) {
    frag.appendChild(document.createTextNode(source));
    return frag;
  }
  const pattern = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(pattern, "gi");
  let lastIndex = 0;
  let match;
  while ((match = re.exec(source)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    if (match.index > lastIndex) {
      frag.appendChild(document.createTextNode(source.slice(lastIndex, match.index)));
    }
    const mark = document.createElement("mark");
    mark.textContent = match[0];
    frag.appendChild(mark);
    lastIndex = re.lastIndex;
  }
  if (lastIndex < source.length) {
    frag.appendChild(document.createTextNode(source.slice(lastIndex)));
  }
  return frag;
}

async function send(type, payload = {}) {
  try {
    const response = await chrome.runtime.sendMessage({ type, ...payload });
    return response || { ok: false, error: "no_response" };
  } catch (err) {
    console.warn(`message ${type} failed`, err);
    return { ok: false, error: String(err?.message || err) };
  }
}

function errorText(result) {
  return t(ERROR_KEYS[result?.error] || "errorGeneric");
}

let toastTimer = null;
function showToast(text, tone = "success") {
  if (!text) return;
  els.toastText.textContent = text;
  els.toast.classList.remove("is-success", "is-warning", "is-error", "is-neutral");
  els.toast.classList.add(`is-${tone}`);
  els.toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2600);
}

async function withButton(button, task) {
  if (!button || button.disabled) return;
  button.disabled = true;
  try {
    await task();
  } finally {
    button.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* Locale + theme + state loading                                      */
/* ------------------------------------------------------------------ */

function effectiveDark() {
  const theme = document.documentElement.dataset.theme;
  if (theme === "dark") return true;
  if (theme === "light") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function updateThemeToggle() {
  if (!els.themeToggle) return;
  const dark = effectiveDark();
  // The icon shows the mode the button switches to.
  els.themeToggle.replaceChildren(makeIcon(dark ? "sun" : "moon"));
  const label = t(dark ? "themeToggleLight" : "themeToggleDark");
  els.themeToggle.setAttribute("aria-label", label);
  els.themeToggle.title = label;
  els.themeToggle.dataset.tooltip = label;
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = THEMES.includes(theme) ? theme : "system";
  updateThemeToggle();
}

async function toggleTheme() {
  const next = effectiveDark() ? "light" : "dark";
  // Apply immediately so the switch feels instant, then persist.
  applyTheme(next);
  if (state.settings) state.settings = { ...state.settings, theme: next };
  try {
    const res = await send("set_settings", { payload: { theme: next } });
    if (!res.ok) {
      showToast(errorText(res), "error");
      await refreshAll();
      return;
    }
    if (res.settings) {
      state.settings = res.settings;
      applyTheme(state.settings.theme);
    }
  } catch (err) {
    console.error("Theme toggle failed", err);
    showToast(t("errorGeneric"), "error");
    await refreshAll();
  }
}

async function applyLocale(language) {
  const target = language || "system";
  if (state.appliedLanguage === target && window.TabManagerI18n.getLocale()) {
    updateThemeToggle();
    return false;
  }
  await window.TabManagerI18n.load(target);
  window.TabManagerI18n.localizeDocument(document);
  state.appliedLanguage = target;
  updateThemeToggle();
  return true;
}

let stateSeq = 0;
let tabsSeq = 0;

async function refreshAll() {
  const seq = ++stateSeq;
  const res = await send("get_state");
  if (seq !== stateSeq) return;
  if (!res.ok) {
    showToast(errorText(res), "error");
    return;
  }
  state.settings = res.settings;
  state.snapshots = res.snapshots || [];
  state.archives = res.archives || [];
  state.runtime = res.runtime || { nextScanAt: null, lastScan: null };
  applyTheme(state.settings.theme);

  const languageChanged = await applyLocale(state.settings.language);
  if (seq !== stateSeq) return;
  if (languageChanged) resetUngroupArm();

  await refreshTabs();
  if (seq !== stateSeq) return;
  renderAutomate();
  renderSaved();
  renderCounts();
}

async function refreshTabs() {
  const seq = ++tabsSeq;
  try {
    let win = null;
    try {
      win = await chrome.windows.getCurrent();
    } catch {
      win = null;
    }
    const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
    if (seq !== tabsSeq) return;

    let windowId = state.windowId;
    if (win && Number.isInteger(win.id)) windowId = win.id;
    const windowOrder = new Map(windows.map((w, index) => [w.id, index + 1]));
    if (windows.length > 0 && !windows.some((w) => w.id === windowId)) {
      windowId = windows[0].id;
    }
    let scope = state.scope;
    if (windows.length <= 1) scope = "window";

    let tabs = [];
    let groups = [];
    if (scope === "all" && windows.length > 0) {
      const perWindow = await Promise.all(
        windows.map((w) => chrome.tabs.query({ windowId: w.id }).catch(() => [])),
      );
      tabs = perWindow
        .flat()
        .sort(
          (a, b) =>
            (windowOrder.get(a.windowId) ?? 999) - (windowOrder.get(b.windowId) ?? 999) ||
            a.index - b.index,
        );
      groups = await chrome.tabGroups.query({});
    } else if (Number.isInteger(windowId)) {
      tabs = await chrome.tabs.query({ windowId: windowId });
      tabs.sort((a, b) => a.index - b.index);
      groups = await chrome.tabGroups.query({ windowId: windowId });
    }
    if (seq !== tabsSeq) return;

    state.windowId = windowId;
    state.windowCount = windows.length;
    state.windowOrder = windowOrder;
    state.scope = scope;
    state.tabs = tabs;
    state.groups = new Map(groups.map((group) => [group.id, group]));
    const alive = new Set(tabs.map((tab) => tab.id));
    for (const id of [...state.selected]) {
      if (!alive.has(id)) state.selected.delete(id);
    }

    renderScope();
    renderTabs();
    renderBulkBar();
    renderCounts();
  } catch (err) {
    console.warn("refreshTabs failed", err);
  }
}

/* ------------------------------------------------------------------ */
/* Tabs view                                                           */
/* ------------------------------------------------------------------ */

function renderScope() {
  const multiple = state.windowCount > 1;
  els.scopeSwitch.hidden = !multiple;
  els.scopeWindow.classList.toggle("is-active", state.scope === "window");
  els.scopeAll.classList.toggle("is-active", state.scope === "all");
  els.scopeWindow.setAttribute("aria-pressed", String(state.scope === "window"));
  els.scopeAll.setAttribute("aria-pressed", String(state.scope === "all"));
}

function renderCounts() {
  const sleeping = state.tabs.filter((tab) => tab.discarded).length;
  els.summary.textContent = t("summaryStats", [
    String(state.tabs.length),
    String(state.groups.size),
    String(sleeping),
  ]);
  const savedTotal = state.snapshots.length + state.archives.length;
  els.savedCount.textContent = savedTotal ? String(savedTotal) : "";
  els.savedCount.hidden = savedTotal === 0;
  renderResultCount();
}

function renderResultCount() {
  const q = state.query.trim();
  els.resultCount.textContent = q
    ? t("visibleCount", [String(state.visibleTabs.length), String(state.tabs.length)])
    : "";
}

function buildBadge(text, className, options = {}) {
  const badge = document.createElement("span");
  badge.className = `badge ${className}`;
  badge.title = options.title || text;
  if (options.dot) {
    const dot = document.createElement("span");
    dot.className = "badge-dot";
    badge.appendChild(dot);
  }
  if (options.icon) badge.appendChild(makeIcon(options.icon));
  const label = document.createElement("span");
  label.className = "badge-label";
  label.textContent = text;
  badge.appendChild(label);
  return badge;
}

function buildGroupBadge(group) {
  const badge = document.createElement("span");
  badge.className = "badge badge-group";
  badge.style.setProperty("--group-color", GROUP_COLOR_HEX[group.color] || "#1a73e8");
  badge.title = group.title || t("badgeGroupFallback");
  const dot = document.createElement("span");
  dot.className = "badge-dot";
  badge.appendChild(dot);
  const label = document.createElement("span");
  label.className = "badge-label";
  label.textContent = group.title || t("badgeGroupFallback");
  badge.appendChild(label);
  return badge;
}

function buildFavicon(tab) {
  const wrap = document.createElement("span");
  wrap.className = "tab-icon";
  wrap.setAttribute("aria-hidden", "true");
  const url = tab.favIconUrl || "";
  const canLoad = !tab.discarded && /^(https?:|data:image\/)/i.test(url);
  if (canLoad) {
    const img = document.createElement("img");
    img.src = url;
    img.alt = "";
    img.loading = "lazy";
    img.addEventListener(
      "error",
      () => {
        wrap.replaceChildren(makeIcon("globe"));
      },
      { once: true },
    );
    wrap.appendChild(img);
  } else {
    wrap.appendChild(makeIcon("globe"));
  }
  return wrap;
}

function buildTabRow(tab) {
  const row = document.createElement("div");
  row.className = "tab-row";
  row.dataset.tabId = String(tab.id);
  row.setAttribute("role", "option");
  if (tab.active) row.classList.add("is-active");
  if (tab.discarded) row.classList.add("is-discarded");
  if (state.selected.has(tab.id)) row.classList.add("is-selected");
  row.setAttribute("aria-selected", String(state.selected.has(tab.id)));

  const check = document.createElement("input");
  check.type = "checkbox";
  check.className = "tab-check";
  check.checked = state.selected.has(tab.id);
  check.setAttribute("aria-label", t("selectTabAria", [tab.title || t("tabUntitled")]));
  check.addEventListener("click", (event) => event.stopPropagation());
  check.addEventListener("change", () => toggleSelect(tab.id, check.checked));
  row.appendChild(check);

  row.appendChild(buildFavicon(tab));

  const main = document.createElement("div");
  main.className = "tab-main";

  const titleEl = document.createElement("div");
  titleEl.className = "tab-title";
  titleEl.title = tab.title || "";
  titleEl.appendChild(highlightText(tab.title || t("tabUntitled"), state.query));
  main.appendChild(titleEl);

  const sub = document.createElement("div");
  sub.className = "tab-sub";
  const hostEl = document.createElement("span");
  hostEl.className = "tab-host";
  hostEl.textContent = (getHost(tab.url) || tab.url || "").slice(0, 60);
  sub.appendChild(hostEl);

  if (tab.active) sub.appendChild(buildBadge(t("badgeActive"), "badge-active", { dot: true }));
  if (tab.pinned) sub.appendChild(buildBadge(t("badgePinned"), "badge-pinned", { icon: "pin" }));
  if (tab.discarded) sub.appendChild(buildBadge(t("badgeSleeping"), "badge-sleep"));
  const group = state.groups.get(tab.groupId);
  if (group) sub.appendChild(buildGroupBadge(group));
  if (state.scope === "all" && tab.windowId !== state.windowId) {
    const ordinal = String(state.windowOrder.get(tab.windowId) ?? "?");
    sub.appendChild(
      buildBadge(t("windowBadge", [ordinal]), "badge-window", {
        title: t("windowBadgeTitle", [ordinal]),
      }),
    );
  }
  main.appendChild(sub);
  row.appendChild(main);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "tab-close";
  const closeLabel = t("closeTabAria", [tab.title || t("tabUntitled")]);
  closeBtn.setAttribute("aria-label", closeLabel);
  closeBtn.title = closeLabel;
  closeBtn.appendChild(makeIcon("close"));
  closeBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    closeSingleTab(tab.id);
  });
  row.appendChild(closeBtn);

  row.addEventListener("click", (event) => {
    if (event.ctrlKey || event.metaKey) {
      toggleSelect(tab.id, !state.selected.has(tab.id));
      return;
    }
    focusTab(tab);
  });

  return row;
}

function renderTabs() {
  const tabs = filterAndRankTabs(state.tabs, state.query);
  state.visibleTabs = tabs;
  state.focusedIndex = -1;

  const frag = document.createDocumentFragment();
  if (!tabs.length) {
    const hasQuery = Boolean(state.query.trim());
    frag.appendChild(
      makeEmptyState(
        hasQuery ? "search" : "tabs",
        "",
        hasQuery ? t("emptyNoResults") : t("emptyNoTabs"),
      ),
    );
  } else {
    for (const tab of tabs) frag.appendChild(buildTabRow(tab));
  }
  els.tabList.replaceChildren(frag);
  els.listHint.hidden = tabs.length === 0;
  renderResultCount();
}

function renderBulkBar() {
  const count = state.selected.size;
  els.bulkBar.hidden = count === 0;
  if (!count) {
    closeGroupEditor();
    return;
  }
  els.bulkCount.textContent = t("selectionCount", [String(count)]);
  const allSelected =
    state.visibleTabs.length > 0 &&
    state.visibleTabs.every((tab) => state.selected.has(tab.id));
  els.bulkSelectAll.hidden = allSelected;
}

function toggleSelect(tabId, checked) {
  if (checked) state.selected.add(tabId);
  else state.selected.delete(tabId);

  const row = els.tabList.querySelector(`.tab-row[data-tab-id="${tabId}"]`);
  if (row) {
    row.classList.toggle("is-selected", checked);
    row.setAttribute("aria-selected", String(checked));
    const box = row.querySelector(".tab-check");
    if (box) box.checked = checked;
  }
  renderBulkBar();
}

function clearSelection() {
  state.selected.clear();
  closeGroupEditor();
  renderTabs();
  renderBulkBar();
}

function openGroupEditor() {
  const selectedTabs = state.tabs.filter((tab) => state.selected.has(tab.id));
  if (!selectedTabs.length) {
    showToast(t("errorNoTabs"), "warning");
    return;
  }
  if (new Set(selectedTabs.map((tab) => tab.windowId)).size > 1) {
    showToast(t("bulkGroupMixed"), "warning");
    return;
  }
  if (!els.groupEditor.hidden) {
    els.groupName.focus();
    return;
  }
  els.groupEditor.hidden = false;
  if (!els.groupName.value.trim()) {
    const hosts = new Set(
      selectedTabs
        .filter((tab) => isWebUrl(tab.url))
        .map((tab) => getGroupHost(tab.url))
        .filter(Boolean),
    );
    if (hosts.size === 1) els.groupName.value = [...hosts][0];
  }
  els.groupName.focus();
  els.groupName.select();
}

function closeGroupEditor() {
  els.groupEditor.hidden = true;
  els.groupName.value = "";
}

async function createGroupFromSelection() {
  const tabIds = [...state.selected];
  if (!tabIds.length) {
    showToast(t("errorNoTabs"), "warning");
    return;
  }
  const name = els.groupName.value.trim() || t("newGroupDefault");
  const res = await send("create_custom_group", {
    payload: { tabIds, name, color: state.groupColor },
  });
  if (!res.ok) {
    showToast(errorText(res), "error");
    return;
  }
  showToast(t("toastGroupedCreated", [res.name, String(res.tabCount)]), "success");
  clearSelection();
  await refreshTabs();
}

async function focusTab(tab) {
  try {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } catch {
    showToast(t("tabFocusError"), "warning");
    scheduleTabsRefresh();
  }
}

async function closeSingleTab(tabId) {
  const res = await send("close_tabs", { tabIds: [tabId] });
  if (!res.ok) showToast(errorText(res), "error");
  scheduleTabsRefresh();
}

function setFocused(index) {
  const rows = els.tabList.querySelectorAll(".tab-row");
  rows.forEach((row, i) => row.classList.toggle("is-focused", i === index));
  state.focusedIndex = index;
  if (index >= 0 && rows[index]) {
    rows[index].scrollIntoView({ block: "nearest" });
  }
}

function clearSearch({ keepFocus = true } = {}) {
  els.tabSearch.value = "";
  state.query = "";
  els.searchClear.hidden = true;
  renderTabs();
  if (keepFocus) els.tabSearch.focus();
}

let searchDebounce = null;
function scheduleListRender() {
  if (searchDebounce) clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    searchDebounce = null;
    renderTabs();
  }, 40);
}

/* ------------------------------------------------------------------ */
/* Automate view                                                       */
/* ------------------------------------------------------------------ */

function renderAutomate() {
  const settings = state.settings;
  if (!settings) return;
  els.autoSuspendToggle.checked = Boolean(settings.autoSuspend);
  els.autoGroupToggle.checked = Boolean(settings.autoGroup);
  els.autoArchiveToggle.checked = Boolean(settings.autoArchive);
  if (document.activeElement !== els.idleMinutesInline) {
    els.idleMinutesInline.value = String(settings.idleMinutes);
  }
  if (document.activeElement !== els.archiveMinutesInline) {
    els.archiveMinutesInline.value = String(settings.archiveIdleMinutes);
  }
  renderAutomateMeta();
}

function renderAutomateMeta() {
  const settings = state.settings;
  if (!settings) return;
  const countdown = state.runtime.nextScanAt ? formatCountdown(state.runtime.nextScanAt) : "";
  els.suspendMeta.textContent =
    settings.autoSuspend && countdown ? t("scanNext", [countdown]) : "";
  els.archiveMeta.textContent =
    settings.autoArchive && countdown ? t("scanNext", [countdown]) : "";

  const last = state.runtime.lastScan;
  if (last && Number.isFinite(last.timestamp)) {
    els.lastScanMeta.textContent = t("scanLast", [
      formatClock(last.timestamp),
      String(last.suspended ?? 0),
      String(last.archived ?? 0),
    ]);
  } else if (settings.autoSuspend || settings.autoArchive) {
    els.lastScanMeta.textContent = t("scanNever");
  } else {
    els.lastScanMeta.textContent = "";
  }
}

async function updateSetting(payload, successToast) {
  const res = await send("set_settings", { payload });
  if (!res.ok) {
    showToast(errorText(res), "error");
    return false;
  }
  state.settings = res.settings;
  renderAutomate();
  if (successToast) showToast(successToast, "success");
  await refreshAll();
  return true;
}

function bindToggle(toggle, key, onKey, offKey) {
  toggle.addEventListener("change", async () => {
    const next = toggle.checked;
    toggle.disabled = true;
    try {
      const ok = await updateSetting(
        { [key]: next },
        next ? t(onKey) : t(offKey),
      );
      if (!ok) toggle.checked = !next;
    } finally {
      toggle.disabled = false;
    }
  });
}

async function commitMinutes(input, key, toastKey) {
  const fallback = state.settings?.[key] ?? 20;
  const trimmed = input.value.trim();
  const parsed = Number(trimmed);
  const raw = trimmed === "" || !Number.isFinite(parsed) ? fallback : parsed;
  const value = Math.min(1440, Math.max(1, Math.round(raw)));
  input.value = String(value);
  if (value === state.settings?.[key]) return;
  const ok = await updateSetting({ [key]: value }, t(toastKey, [String(value)]));
  if (!ok) input.value = String(state.settings?.[key] ?? fallback);
}

function resetUngroupArm() {
  state.ungroupArmed = false;
  if (state.ungroupTimer) {
    clearTimeout(state.ungroupTimer);
    state.ungroupTimer = null;
  }
  els.ungroupLabel.textContent = t("actionUngroupAll");
  els.actionUngroup.classList.remove("is-armed");
}

async function runUngroup() {
  els.actionUngroup.disabled = true;
  try {
    const res = await send("ungroup_now", { windowId: state.windowId });
    if (!res.ok) {
      showToast(errorText(res), "error");
      return;
    }
    showToast(
      res.ungrouped
        ? t("toastUngrouped", [String(res.ungrouped)])
        : t("toastUngroupedNone"),
      res.ungrouped ? "success" : "neutral",
    );
    await refreshTabs();
  } finally {
    els.actionUngroup.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* Saved view                                                          */
/* ------------------------------------------------------------------ */

function renderSaved() {
  els.snapCount.textContent = state.snapshots.length ? String(state.snapshots.length) : "";
  els.archCount.textContent = state.archives.length ? String(state.archives.length) : "";
  renderSavedPane();
  renderSnapshots();
  renderArchives();
  renderCounts();
}

function renderSavedPane() {
  const showSnapshots = state.savedPane === "snapshots";
  els.paneSnapshots.classList.toggle("is-active", showSnapshots);
  els.paneArchive.classList.toggle("is-active", !showSnapshots);
  els.paneSnapshots.setAttribute("aria-pressed", String(showSnapshots));
  els.paneArchive.setAttribute("aria-pressed", String(!showSnapshots));
  els.snapshotsPane.hidden = !showSnapshots;
  els.archivePane.hidden = showSnapshots;
}

function buildSavedCard(type, item, title) {
  const tabs = Array.isArray(item.tabs) ? item.tabs : [];
  const card = document.createElement("article");
  card.className = "saved-card";

  const head = document.createElement("div");
  head.className = "saved-head-row";
  const titleEl = document.createElement("div");
  titleEl.className = "saved-title";
  titleEl.textContent = title;
  titleEl.title = title;
  const meta = document.createElement("div");
  meta.className = "saved-meta";
  meta.textContent = t("tabsCountShort", [String(tabs.length)]);
  head.append(titleEl, meta);
  card.appendChild(head);

  if (tabs.length) {
    const preview = document.createElement("div");
    preview.className = "saved-preview";
    for (const tab of tabs.slice(0, 3)) {
      const line = document.createElement("div");
      line.className = "preview-line";
      line.textContent = tab.title || tab.url || t("tabUntitled");
      line.title = tab.url || "";
      preview.appendChild(line);
    }
    if (tabs.length > 3) {
      const more = document.createElement("div");
      more.className = "preview-more";
      more.textContent = t("moreTabs", [String(tabs.length - 3)]);
      preview.appendChild(more);
    }
    card.appendChild(preview);
  }

  const actions = document.createElement("div");
  actions.className = "saved-actions";
  const restoreBtn = document.createElement("button");
  restoreBtn.type = "button";
  restoreBtn.className = "btn btn-outline btn-sm";
  restoreBtn.dataset.action = type === "snapshot" ? "restore-snapshot" : "restore-archive";
  restoreBtn.dataset.id = item.id;
  restoreBtn.textContent = t("restore");
  const spacer = document.createElement("span");
  spacer.className = "spacer";
  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "btn btn-ghost btn-sm danger";
  deleteBtn.dataset.action = type === "snapshot" ? "delete-snapshot" : "delete-archive";
  deleteBtn.dataset.id = item.id;
  deleteBtn.textContent = t("delete");
  actions.append(restoreBtn, spacer, deleteBtn);
  card.appendChild(actions);

  return card;
}

function renderSnapshots() {
  if (!state.snapshots.length) {
    els.snapshotList.replaceChildren(
      makeEmptyState("snapshot", t("emptySnapshotsTitle"), t("emptySnapshotsDesc"), "saved-empty"),
    );
    return;
  }
  const frag = document.createDocumentFragment();
  for (const snapshot of state.snapshots) {
    frag.appendChild(
      buildSavedCard(
        "snapshot",
        snapshot,
        t("snapshotTitle", [formatDateTime(snapshot.createdAt)]),
      ),
    );
  }
  els.snapshotList.replaceChildren(frag);
}

function renderArchives() {
  if (!state.archives.length) {
    els.archiveList.replaceChildren(
      makeEmptyState("archive", t("emptyArchiveTitle"), t("emptyArchiveDesc"), "saved-empty"),
    );
    return;
  }
  const frag = document.createDocumentFragment();
  for (const archive of state.archives) {
    frag.appendChild(
      buildSavedCard(
        "archive",
        archive,
        t("archiveTitle", [formatDateTime(archive.createdAt)]),
      ),
    );
  }
  els.archiveList.replaceChildren(frag);
}

function armDelete(button) {
  button.dataset.armed = "true";
  button.classList.add("is-armed");
  button.textContent = t("confirmDelete");
  if (button._armTimer) clearTimeout(button._armTimer);
  button._armTimer = setTimeout(() => {
    if (button.isConnected) resetDelete(button);
  }, 3000);
}

function resetDelete(button) {
  if (button._armTimer) {
    clearTimeout(button._armTimer);
    button._armTimer = null;
  }
  button.dataset.armed = "";
  button.classList.remove("is-armed");
  button.textContent = t("delete");
}

async function handleSavedClick(event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;

  if (action === "restore-snapshot") {
    await withButton(button, async () => {
      const res = await send("restore_snapshot", { snapshotId: id, windowId: state.windowId });
      if (!res.ok) {
        showToast(errorText(res), "error");
        return;
      }
      showToast(t("toastSnapshotRestored", [String(res.restoredTabs)]), "success");
      await refreshAll();
    });
    return;
  }

  if (action === "restore-archive") {
    await withButton(button, async () => {
      const res = await send("restore_archive", { archiveId: id, windowId: state.windowId });
      if (!res.ok) {
        showToast(errorText(res), "error");
        return;
      }
      showToast(t("toastArchiveRestored", [String(res.restoredTabs)]), "success");
      await refreshAll();
    });
    return;
  }

  if (action === "delete-snapshot" || action === "delete-archive") {
    if (button.dataset.armed !== "true") {
      armDelete(button);
      return;
    }
    resetDelete(button);
    await withButton(button, async () => {
      const isSnapshot = action === "delete-snapshot";
      const res = await send(isSnapshot ? "delete_snapshot" : "delete_archive", {
        [isSnapshot ? "snapshotId" : "archiveId"]: id,
      });
      if (!res.ok) {
        showToast(errorText(res), "error");
        return;
      }
      showToast(isSnapshot ? t("toastSnapshotDeleted") : t("toastArchiveDeleted"), "success");
      await refreshAll();
    });
  }
}

/* ------------------------------------------------------------------ */
/* View switching + events                                             */
/* ------------------------------------------------------------------ */

function setView(view) {
  if (!els.views[view]) return;
  state.view = view;
  for (const button of els.navBtns) {
    const active = button.dataset.view === view;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
  }
  for (const [name, section] of Object.entries(els.views)) {
    section.hidden = name !== view;
  }
  if (view === "tabs") refreshTabs();
  else if (view === "automate") renderAutomate();
  else renderSaved();
}

let tabsRefreshTimer = null;
function scheduleTabsRefresh() {
  if (tabsRefreshTimer) clearTimeout(tabsRefreshTimer);
  tabsRefreshTimer = setTimeout(() => {
    tabsRefreshTimer = null;
    refreshTabs();
  }, 120);
}

let stateRefreshTimer = null;
function scheduleStateRefresh() {
  if (stateRefreshTimer) clearTimeout(stateRefreshTimer);
  stateRefreshTimer = setTimeout(() => {
    stateRefreshTimer = null;
    refreshAll();
  }, 80);
}

function bindEvents() {
  for (const button of els.navBtns) {
    button.addEventListener("click", () => setView(button.dataset.view));
  }
  els.themeToggle?.addEventListener("click", () => {
    toggleTheme();
  });
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  darkQuery.addEventListener?.("change", () => updateThemeToggle());
  document.querySelector(".nav")?.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const current = els.navBtns.indexOf(document.activeElement);
    if (current < 0) return;
    event.preventDefault();
    const step = event.key === "ArrowRight" ? 1 : -1;
    const next = els.navBtns[(current + step + els.navBtns.length) % els.navBtns.length];
    next.focus();
    setView(next.dataset.view);
  });

  const openOptions = () => chrome.runtime.openOptionsPage();
  els.openOptions.addEventListener("click", openOptions);
  els.openOptions2.addEventListener("click", openOptions);

  els.tabSearch.addEventListener("input", () => {
    state.query = els.tabSearch.value;
    els.searchClear.hidden = !state.query;
    scheduleListRender();
  });

  els.tabSearch.addEventListener("keydown", (event) => {
    const count = state.visibleTabs.length;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!count) return;
      setFocused((state.focusedIndex + 1) % count);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!count) return;
      setFocused((state.focusedIndex - 1 + count) % count);
    } else if (event.key === "Enter") {
      if (state.focusedIndex >= 0 && state.focusedIndex < count) {
        event.preventDefault();
        focusTab(state.visibleTabs[state.focusedIndex]);
      }
    } else if (event.key === " ") {
      if (state.focusedIndex >= 0 && state.focusedIndex < count) {
        event.preventDefault();
        const tab = state.visibleTabs[state.focusedIndex];
        toggleSelect(tab.id, !state.selected.has(tab.id));
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (state.selected.size > 0) clearSelection();
      else if (state.query) clearSearch();
      else els.tabSearch.blur();
    }
  });

  els.searchClear.addEventListener("click", () => clearSearch());

  els.scopeWindow.addEventListener("click", () => {
    if (state.scope === "window") return;
    state.scope = "window";
    state.selected.clear();
    state.focusedIndex = -1;
    refreshTabs();
  });

  els.scopeAll.addEventListener("click", () => {
    if (state.scope === "all") return;
    state.scope = "all";
    state.selected.clear();
    state.focusedIndex = -1;
    refreshTabs();
  });

  // Bulk bar
  els.bulkSelectAll.addEventListener("click", () => {
    for (const tab of state.visibleTabs) state.selected.add(tab.id);
    renderTabs();
    renderBulkBar();
  });
  els.bulkClear.addEventListener("click", clearSelection);
  els.bulkGroup.addEventListener("click", openGroupEditor);
  els.groupCancel.addEventListener("click", closeGroupEditor);

  els.groupColors.addEventListener("click", (event) => {
    const swatch = event.target.closest(".swatch");
    if (!swatch) return;
    state.groupColor = swatch.dataset.color;
    els.groupColors.querySelectorAll(".swatch").forEach((node) => {
      const selected = node === swatch;
      node.classList.toggle("is-selected", selected);
      node.setAttribute("aria-checked", String(selected));
    });
  });

  els.groupName.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      withButton(els.groupCreate, createGroupFromSelection);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeGroupEditor();
    }
  });

  els.groupCreate.addEventListener("click", () =>
    withButton(els.groupCreate, createGroupFromSelection),
  );

  els.bulkArchive.addEventListener("click", () =>
    withButton(els.bulkArchive, async () => {
      const tabIds = [...state.selected];
      if (!tabIds.length) {
        showToast(t("errorNoTabs"), "warning");
        return;
      }
      const res = await send("archive_tabs", { tabIds });
      if (!res.ok) {
        showToast(errorText(res), "error");
        return;
      }
      showToast(t("toastArchivedTabs", [String(res.archived)]), "success");
      clearSelection();
      await refreshAll();
    }),
  );

  els.bulkClose.addEventListener("click", () =>
    withButton(els.bulkClose, async () => {
      const tabIds = [...state.selected];
      if (!tabIds.length) {
        showToast(t("errorNoTabs"), "warning");
        return;
      }
      const res = await send("close_tabs", { tabIds });
      if (!res.ok) {
        showToast(errorText(res), "error");
        return;
      }
      showToast(t("toastClosedTabs", [String(res.closed)]), "success");
      clearSelection();
      await refreshAll();
    }),
  );

  // Automate view
  bindToggle(els.autoSuspendToggle, "autoSuspend", "toastAutoSuspendOn", "toastAutoSuspendOff");
  bindToggle(els.autoGroupToggle, "autoGroup", "toastAutoGroupOn", "toastAutoGroupOff");
  bindToggle(els.autoArchiveToggle, "autoArchive", "toastAutoArchiveOn", "toastAutoArchiveOff");

  els.idleMinutesInline.addEventListener("change", () => {
    commitMinutes(els.idleMinutesInline, "idleMinutes", "toastIdleMinutes");
  });
  els.archiveMinutesInline.addEventListener("change", () => {
    commitMinutes(els.archiveMinutesInline, "archiveIdleMinutes", "toastArchiveMinutes");
  });

  els.actionSuspend.addEventListener("click", () =>
    withButton(els.actionSuspend, async () => {
      const res = await send("suspend_now", { windowId: state.windowId });
      if (!res.ok) {
        showToast(errorText(res), "error");
        return;
      }
      if (res.suspended > 0) {
        showToast(t("toastSuspended", [String(res.suspended)]), "success");
      } else {
        showToast(t("toastNoIdle", [String(res.idleMinutes ?? 20)]), "neutral");
      }
      await refreshAll();
    }),
  );

  els.actionArchive.addEventListener("click", () =>
    withButton(els.actionArchive, async () => {
      const res = await send("archive_idle_now", { windowId: state.windowId });
      if (!res.ok) {
        showToast(errorText(res), "error");
        return;
      }
      if (res.archived > 0) {
        showToast(t("toastArchivedTabs", [String(res.archived)]), "success");
      } else {
        showToast(t("toastNoIdle", [String(res.idleMinutes ?? 60)]), "neutral");
      }
      await refreshAll();
      if (state.view === "tabs") refreshTabs();
    }),
  );

  els.actionGroup.addEventListener("click", () =>
    withButton(els.actionGroup, async () => {
      const res = await send("group_now", { windowId: state.windowId });
      if (!res.ok) {
        showToast(errorText(res), "error");
        return;
      }
      const touched =
        (res.createdGroups || 0) + (res.attachedTabs || 0) + (res.mergedGroups || 0);
      showToast(
        touched ? t("toastGroupDone") : t("toastGroupNone"),
        touched ? "success" : "neutral",
      );
      await refreshTabs();
    }),
  );

  els.actionDedupe.addEventListener("click", () =>
    withButton(els.actionDedupe, async () => {
      const res = await send("dedupe_now", { windowId: state.windowId });
      if (!res.ok) {
        showToast(errorText(res), "error");
        return;
      }
      showToast(
        res.closed > 0 ? t("toastDedupe", [String(res.closed)]) : t("toastDedupeNone"),
        res.closed > 0 ? "success" : "neutral",
      );
      await refreshAll();
      if (state.view === "tabs") refreshTabs();
    }),
  );

  els.actionUngroup.addEventListener("click", () => {
    if (els.actionUngroup.disabled) return;
    if (!state.ungroupArmed) {
      state.ungroupArmed = true;
      els.ungroupLabel.textContent = t("confirmUngroup");
      els.actionUngroup.classList.add("is-armed");
      state.ungroupTimer = setTimeout(resetUngroupArm, 3500);
      return;
    }
    resetUngroupArm();
    runUngroup();
  });

  // Saved view
  els.paneSnapshots.addEventListener("click", () => {
    state.savedPane = "snapshots";
    renderSavedPane();
  });
  els.paneArchive.addEventListener("click", () => {
    state.savedPane = "archive";
    renderSavedPane();
  });
  els.saveSnapshotBtn.addEventListener("click", () =>
    withButton(els.saveSnapshotBtn, async () => {
      const res = await send("save_snapshot", { windowId: state.windowId });
      if (!res.ok) {
        showToast(errorText(res), "error");
        return;
      }
      showToast(t("toastSnapshotSaved", [String(res.savedTabs)]), "success");
      await refreshAll();
    }),
  );
  els.snapshotList.addEventListener("click", handleSavedClick);
  els.archiveList.addEventListener("click", handleSavedClick);

  // Live updates
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes.settings || changes.snapshots || changes.archives || changes.runtime) {
      scheduleStateRefresh();
    }
  });

  for (const event of [
    chrome.tabs.onCreated,
    chrome.tabs.onRemoved,
    chrome.tabs.onActivated,
    chrome.tabs.onMoved,
    chrome.tabs.onAttached,
    chrome.tabs.onDetached,
    chrome.tabs.onReplaced,
    chrome.tabGroups.onCreated,
    chrome.tabGroups.onUpdated,
    chrome.tabGroups.onRemoved,
    chrome.tabGroups.onMoved,
    chrome.windows.onCreated,
    chrome.windows.onRemoved,
  ]) {
    event.addListener(() => scheduleTabsRefresh());
  }
  chrome.tabs.onUpdated.addListener(() => scheduleTabsRefresh());
}

async function init() {
  bindEvents();
  // Apply the saved theme before the first state round-trip to avoid a flash.
  try {
    const data = await chrome.storage.local.get("settings");
    applyTheme(data?.settings?.theme);
  } catch {
    applyTheme("system");
  }
  setInterval(() => {
    if (state.view === "automate") renderAutomateMeta();
  }, 1000);
  await refreshAll();
}

init().catch((err) => {
  console.error("Panel init failed", err);
  showToast(t("errorGeneric"), "error");
});
