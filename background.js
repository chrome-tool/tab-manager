const STORAGE_KEYS = {
  settings: "settings",
  snapshots: "snapshots",
  archives: "archives",
  runtime: "runtime",
};

const DEFAULT_SETTINGS = {
  autoSuspend: false,
  idleMinutes: 20,
  autoGroup: true,
  groupPinned: true,
  whitelist: [],
  autoArchive: false,
  archiveIdleMinutes: 60,
  language: "system",
};

const MAX_SNAPSHOTS = 50;
const MAX_ARCHIVES = 30;
let isIdleAutoRun = false;
let isAutoArchiveRun = false;
const autoGroupTimers = new Map();
const tabIdleSince = new Map();
let settingsCache = { ...DEFAULT_SETTINGS };
let settingsReadyPromise = null;
const IDLE_ALARM = "tab-idle-scan";
const AUTO_ARCHIVE_ALARM = "tab-manager-auto-archive";
const SCAN_INTERVAL_MINUTES = 1;

async function ensureIdleAlarm(settingsOverride) {
  const settings = settingsOverride || (await getSettings());
  const alarm = await chrome.alarms.get(IDLE_ALARM);
  const periodInMinutes = Math.max(0.1, Number(settings.idleMinutes) || 20);

  if (!settings.autoSuspend) {
    if (alarm) {
      await chrome.alarms.clear(IDLE_ALARM);
    }
    return;
  }

  if (!alarm || alarm.periodInMinutes !== periodInMinutes) {
    if (alarm) {
      await chrome.alarms.clear(IDLE_ALARM);
    }
    chrome.alarms.create(IDLE_ALARM, {
      periodInMinutes,
    });
  }
}

async function ensureAutoArchiveAlarm(settingsOverride) {
  const settings = settingsOverride || (await getSettings());
  const alarm = await chrome.alarms.get(AUTO_ARCHIVE_ALARM);
  const periodInMinutes = Math.max(
    0.1,
    Number(settings.archiveIdleMinutes) || 60,
  );

  if (!settings.autoArchive) {
    if (alarm) {
      await chrome.alarms.clear(AUTO_ARCHIVE_ALARM);
    }
    return;
  }

  if (!alarm || alarm.periodInMinutes !== periodInMinutes) {
    if (alarm) {
      await chrome.alarms.clear(AUTO_ARCHIVE_ALARM);
    }
    chrome.alarms.create(AUTO_ARCHIVE_ALARM, {
      periodInMinutes,
    });
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const data = await chrome.storage.local.get([STORAGE_KEYS.settings]);
  if (!data[STORAGE_KEYS.settings]) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.settings]: DEFAULT_SETTINGS,
    });
  }
  settingsCache = {
    ...DEFAULT_SETTINGS,
    ...(data[STORAGE_KEYS.settings] || {}),
  };
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.log(err);
  }
  await ensureIdleAlarm(settingsCache);
  await ensureAutoArchiveAlarm(settingsCache);
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureSettingsCache();
  await ensureIdleAlarm(settingsCache);
  await ensureAutoArchiveAlarm(settingsCache);
});

chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch (err) {
    console.log(err);
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === IDLE_ALARM) {
    await autoSuspendAndGroup();
    return;
  }
  if (alarm.name === AUTO_ARCHIVE_ALARM) {
    await runAutoArchive();
    return;
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes[STORAGE_KEYS.settings]?.newValue) {
    settingsCache = {
      ...DEFAULT_SETTINGS,
      ...changes[STORAGE_KEYS.settings].newValue,
    };
    ensureIdleAlarm(settingsCache).catch((err) => {
      console.log(err);
    });
    ensureAutoArchiveAlarm(settingsCache).catch((err) => {
      console.log(err);
    });
  }
});

chrome.tabs.onCreated.addListener(async (tab) => {
  const settings = await getSettings();
  if (!tab.windowId) return;
  if (!tab.active && tab.id) {
    tabIdleSince.set(tab.id, Date.now());
  }
  if (settings.autoGroup) {
    scheduleAutoGroup(tab.windowId);
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  const settings = await getSettings();
  if (!tab.windowId) return;
  if (tab.active) {
    tabIdleSince.delete(tabId);
  } else if (!tabIdleSince.has(tabId)) {
    tabIdleSince.set(tabId, Date.now());
  }
  if (settings.autoGroup) {
    if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
      await ungroupIfDomainMismatch(tab);
    }
    scheduleAutoGroup(tab.windowId);
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  tabIdleSince.delete(tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabIdleSince.delete(tabId);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "get_state") {
    getState().then(sendResponse);
    return true;
  }

  if (message?.type === "set_settings") {
    updateSettings(message.payload).then(sendResponse);
    return true;
  }

  if (message?.type === "suspend_now") {
    suspendIdleTabs().then(sendResponse);
    return true;
  }

  if (message?.type === "group_now") {
    groupTabsByDomain().then(sendResponse);
    return true;
  }

  if (message?.type === "ungroup_now") {
    ungroupAllTabs().then(sendResponse);
    return true;
  }

  if (message?.type === "save_snapshot") {
    saveSnapshot().then(sendResponse);
    return true;
  }

  if (message?.type === "dedupe_now") {
    dedupeTabs().then(sendResponse);
    return true;
  }

  if (message?.type === "archive_now") {
    archiveOtherTabs().then(sendResponse);
    return true;
  }

  if (message?.type === "restore_snapshot") {
    restoreSnapshot(message.snapshotId).then(sendResponse);
    return true;
  }

  if (message?.type === "delete_snapshot") {
    deleteSnapshot(message.snapshotId).then(sendResponse);
    return true;
  }

  if (message?.type === "restore_archive") {
    restoreArchive(message.archiveId).then(sendResponse);
    return true;
  }

  if (message?.type === "delete_archive") {
    deleteArchive(message.archiveId).then(sendResponse);
    return true;
  }

  if (message?.type === "create_custom_group") {
    createCustomGroup(message.payload).then(sendResponse);
    return true;
  }

  if (message?.type === "get_tabs_for_panel") {
    getTabsForPanel().then(sendResponse);
    return true;
  }

  sendResponse({ ok: false, error: "Unknown message" });
  return false;
});

async function getState() {
  await ensureSettingsCache();
  const idleAlarm = await chrome.alarms.get(IDLE_ALARM);
  const archiveAlarm = await chrome.alarms.get(AUTO_ARCHIVE_ALARM);
  const data = await chrome.storage.local.get([
    STORAGE_KEYS.snapshots,
    STORAGE_KEYS.archives,
    STORAGE_KEYS.runtime,
  ]);
  return {
    settings: { ...settingsCache },
    snapshots: data[STORAGE_KEYS.snapshots] || [],
    archives: data[STORAGE_KEYS.archives] || [],
    runtime: {
      ...(data[STORAGE_KEYS.runtime] || {}),
      nextBackgroundIdleAt: idleAlarm?.scheduledTime || null,
      nextAutoArchiveAt: archiveAlarm?.scheduledTime || null,
    },
  };
}

async function updateSettings(payload) {
  await ensureSettingsCache();
  const settings = {
    ...settingsCache,
    ...payload,
    whitelist: Array.isArray(payload?.whitelist)
      ? payload.whitelist
      : settingsCache.whitelist,
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
  settingsCache = settings;
  await ensureAutoArchiveAlarm(settings);
  try {
    await chrome.runtime.sendMessage({
      type: "state_updated",
      language: settings.language,
    });
  } catch (err) {
    console.log(err);
  }
  if (payload?.autoGroup) {
    queueMicrotask(async () => {
      try {
        await autoSuspendAndGroup();
      } catch (err) {
        console.log(err);
      }
    });
  }
  return { ok: true, settings };
}

async function autoSuspendAndGroup() {
  if (isIdleAutoRun) return;
  isIdleAutoRun = true;
  try {
    const settings = await getSettings();
    const tabs = await getLastFocusedWindowTabs();
    if (settings.autoSuspend !== false) {
      await suspendIdleTabs(settings, tabs);
    }
    if (settings.autoGroup) {
      await groupTabsByDomain(tabs);
    }
  } finally {
    isIdleAutoRun = false;
  }
}

async function runAutoArchive() {
  if (isAutoArchiveRun) return;
  isAutoArchiveRun = true;
  try {
    const settings = await getSettings();
    if (!settings.autoArchive) return;
    const tabs = await getLastFocusedWindowTabs();
    await archiveOtherTabs(settings, tabs, { source: "auto" });
  } finally {
    isAutoArchiveRun = false;
  }
}

async function suspendIdleTabs(settingsOverride, tabsOverride) {
  const settings = settingsOverride || (await getSettings());
  const tabs = tabsOverride || (await chrome.tabs.query({}));
  const now = Date.now();
  const cutoff = settings.idleMinutes * 60 * 1000;
  const whitelist = new Set(
    (settings.whitelist || []).map((item) => item.toLowerCase()),
  );
  const discardIds = [];

  for (const tab of tabs) {
    if (tab.pinned && settings.groupPinned === false) continue;
    if (
      !tab.url ||
      tab.url.startsWith("chrome://") ||
      tab.url.startsWith("edge://")
    )
      continue;
    if (tab.active) continue;
    if (!Number.isFinite(tab.lastAccessed)) continue;
    if (now - tab.lastAccessed < cutoff) continue;

    try {
      const host = getHost(tab.url);
      if (whitelist.has(host)) continue;
    } catch (err) {
      console.log(err);
    }

    discardIds.push(tab.id);
  }

  if (discardIds.length) {
    await Promise.all(discardIds.map((id) => chrome.tabs.discard(id)));
  }

  return { ok: true, discarded: discardIds.length };
}

async function groupTabsByDomain(tabsOverride, windowId) {
  const tabs =
    tabsOverride || (await chrome.tabs.query(windowId ? { windowId } : {}));
  const groups = new Map();
  const tabGroups = await chrome.tabGroups.query(windowId ? { windowId } : {});
  const existingGroupsByHost = new Map();
  let createdGroups = 0;
  let attachedTabs = 0;
  let mergedGroups = 0;

  for (const group of tabGroups) {
    if (!group.title) continue;
    const groupKey = buildWindowHostKey(
      group.windowId,
      group.title.toLowerCase(),
    );
    if (!existingGroupsByHost.has(groupKey)) {
      existingGroupsByHost.set(groupKey, []);
    }
    existingGroupsByHost.get(groupKey).push(group.id);
  }

  for (const tab of tabs) {
    if (
      !tab.url ||
      tab.url.startsWith("chrome://") ||
      tab.url.startsWith("edge://")
    )
      continue;
    if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) continue;
    let host;
    try {
      host = getGroupHost(tab.url);
    } catch (err) {
      continue;
    }
    const hostKey = buildWindowHostKey(tab.windowId, host);
    if (!groups.has(hostKey)) {
      groups.set(hostKey, { host, tabIds: [] });
    }
    if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) continue;
    groups.get(hostKey).tabIds.push(tab.id);
  }

  for (const [groupKey, groupIds] of existingGroupsByHost.entries()) {
    if (groupIds.length < 2) continue;
    const [primaryGroupId, ...duplicateGroupIds] = groupIds;
    const duplicateTabIds = tabs
      .filter((tab) => duplicateGroupIds.includes(tab.groupId))
      .map((tab) => tab.id);

    if (duplicateTabIds.length) {
      await chrome.tabs.group({
        groupId: primaryGroupId,
        tabIds: duplicateTabIds,
      });
      attachedTabs += duplicateTabIds.length;
    }

    mergedGroups += duplicateGroupIds.length;
  }

  for (const [groupKey, groupInfo] of groups.entries()) {
    try {
      const existingGroupId = existingGroupsByHost.get(groupKey)?.[0];
      if (existingGroupId) {
        if (groupInfo.tabIds.length) {
          await chrome.tabs.group({
            tabIds: groupInfo.tabIds,
            groupId: existingGroupId,
          });
          attachedTabs += groupInfo.tabIds.length;
        }
        continue;
      }
      if (groupInfo.tabIds.length < 2) continue;
      const groupId = await chrome.tabs.group({ tabIds: groupInfo.tabIds });
      await chrome.tabGroups.update(groupId, { title: groupInfo.host });
      createdGroups += 1;
      attachedTabs += groupInfo.tabIds.length;
    } catch (err) {
      console.log(err);
    }
  }

  return {
    ok: true,
    createdGroups,
    attachedTabs,
    mergedGroups,
  };
}

async function ungroupIfDomainMismatch(tab) {
  if (!tab || !tab.url) return;
  if (tab.url.startsWith("chrome://") || tab.url.startsWith("edge://")) return;
  if (tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) return;
  let host;
  try {
    host = getGroupHost(tab.url);
  } catch (err) {
    return;
  }
  try {
    const group = await chrome.tabGroups.get(tab.groupId);
    if (group?.title && group.title !== host) {
      await chrome.tabs.ungroup(tab.id);
    }
  } catch (err) {
    console.log(err);
  }
}

function scheduleAutoGroup(windowId) {
  if (autoGroupTimers.has(windowId)) {
    clearTimeout(autoGroupTimers.get(windowId));
  }
  const timer = setTimeout(async () => {
    autoGroupTimers.delete(windowId);
    await groupTabsByDomain(null, windowId);
  }, 800);
  autoGroupTimers.set(windowId, timer);
}

async function ungroupAllTabs() {
  const groupedTabs = await chrome.tabs.query({});
  const toUngroup = groupedTabs
    .filter((tab) => tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)
    .map((tab) => tab.id);
  if (toUngroup.length) {
    await chrome.tabs.ungroup(toUngroup);
  }
  return { ok: true, ungrouped: toUngroup.length };
}

async function dedupeTabs() {
  const tabs = await chrome.tabs.query({});
  const byUrl = new Map();
  let closedTabs = 0;

  for (const tab of tabs) {
    if (
      !tab.url ||
      tab.url.startsWith("chrome://") ||
      tab.url.startsWith("edge://")
    )
      continue;
    const normalized = normalizeUrl(tab.url);
    if (!normalized) continue;
    if (!byUrl.has(normalized)) byUrl.set(normalized, []);
    byUrl.get(normalized).push(tab);
  }

  for (const [url, items] of byUrl.entries()) {
    if (items.length < 2) continue;
    const activeTab = items.find((tab) => tab.active);
    const keep = activeTab || items[0];
    const removeIds = items
      .filter((tab) => tab.id !== keep.id)
      .map((tab) => tab.id);
    if (removeIds.length) {
      await chrome.tabs.remove(removeIds);
      closedTabs += removeIds.length;
    }
  }

  return { ok: true, closedTabs };
}

async function saveSnapshot() {
  const { snapshots } = await getState();
  const tabs = await chrome.tabs.query({});
  const snapshot = {
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    tabs: tabs
      .filter((tab) => tab.url)
      .map((tab) => ({
        title: tab.title || "",
        url: tab.url,
        pinned: tab.pinned,
      })),
  };
  const next = [snapshot, ...snapshots].slice(0, MAX_SNAPSHOTS);
  await chrome.storage.local.set({ [STORAGE_KEYS.snapshots]: next });
  return { ok: true, snapshot, savedTabs: snapshot.tabs.length };
}

async function restoreSnapshot(snapshotId) {
  const { snapshots } = await getState();
  const snapshot = snapshots.find((s) => s.id === snapshotId);
  if (!snapshot) return { ok: false, error: "not_found" };

  for (const tab of snapshot.tabs) {
    await chrome.tabs.create({
      url: tab.url,
      pinned: tab.pinned,
      active: false,
    });
  }

  return { ok: true, restoredTabs: snapshot.tabs.length };
}

async function deleteSnapshot(snapshotId) {
  const { snapshots } = await getState();
  const next = snapshots.filter((s) => s.id !== snapshotId);
  await chrome.storage.local.set({ [STORAGE_KEYS.snapshots]: next });
  return { ok: true };
}

async function archiveIdleTabs(settingsOverride, tabsOverride, options = {}) {
  const state = await getState();
  const settings = settingsOverride || state.settings;
  const tabs = tabsOverride || (await chrome.tabs.query({}));
  const { archiveTabs, closableTabIds, scannedTabs, skippedTabs } =
    collectArchivableTabs(tabs, settings, true);

  if (!archiveTabs.length) {
    if (options.source === "auto") {
      await chrome.storage.local.set({
        [STORAGE_KEYS.runtime]: {
          ...(state.runtime || {}),
          lastAutoArchive: {
            timestamp: Date.now(),
            scanned: scannedTabs,
            archived: 0,
            closed: 0,
            skipped: skippedTabs,
          },
        },
      });
    }
    return { ok: true, archived: 0, closed: 0 };
  }

  const archive = {
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    tabs: archiveTabs,
  };

  const next = [archive, ...state.archives].slice(0, MAX_ARCHIVES);
  await chrome.storage.local.set({ [STORAGE_KEYS.archives]: next });

  const closedTabIds = [];
  for (const tabId of closableTabIds) {
    try {
      await chrome.tabs.remove(tabId);
      closedTabIds.push(tabId);
    } catch (err) {
      console.log(err);
    }
  }

  if (options.source === "auto") {
    await chrome.storage.local.set({
      [STORAGE_KEYS.runtime]: {
        ...(state.runtime || {}),
        lastAutoArchive: {
          timestamp: Date.now(),
          scanned: scannedTabs,
          archived: archiveTabs.length,
          closed: closedTabIds.length,
          skipped: skippedTabs,
        },
      },
    });
  }

  return {
    ok: true,
    archived: archiveTabs.length,
    closed: closedTabIds.length,
  };
}

async function archiveOtherTabs(settingsOverride, tabsOverride, options = {}) {
  const state = await getState();
  const settings = settingsOverride || state.settings;
  const tabs = tabsOverride || (await getLastFocusedWindowTabs());
  const existingArchiveUrls = new Set(
    (state.archives || [])
      .flatMap((archive) => archive.tabs || [])
      .map((tab) => normalizeUrl(tab.url))
      .filter(Boolean),
  );
  const { archiveTabs, closableTabIds } = collectArchivableTabs(
    tabs,
    settings,
    false,
    existingArchiveUrls,
  );

  if (!archiveTabs.length) {
    if (options.source === "auto") {
      await chrome.storage.local.set({
        [STORAGE_KEYS.runtime]: {
          ...(state.runtime || {}),
          lastAutoArchive: {
            timestamp: Date.now(),
            scanned: tabs.length,
            archived: 0,
            closed: 0,
            skipped: tabs.length,
          },
        },
      });
    }
    return { ok: true, archived: 0, closed: 0 };
  }

  const archive = {
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    tabs: archiveTabs,
  };

  const next = [archive, ...state.archives].slice(0, MAX_ARCHIVES);
  await chrome.storage.local.set({ [STORAGE_KEYS.archives]: next });

  const closedTabIds = [];
  for (const tabId of closableTabIds) {
    try {
      await chrome.tabs.remove(tabId);
      closedTabIds.push(tabId);
      tabIdleSince.delete(tabId);
    } catch (err) {
      console.log(err);
    }
  }

  if (options.source === "auto") {
    await chrome.storage.local.set({
      [STORAGE_KEYS.runtime]: {
        ...(state.runtime || {}),
        lastAutoArchive: {
          timestamp: Date.now(),
          scanned: tabs.length,
          archived: archiveTabs.length,
          closed: closedTabIds.length,
          skipped: Math.max(0, tabs.length - archiveTabs.length),
        },
      },
    });
  }

  return {
    ok: true,
    archived: archiveTabs.length,
    closed: closedTabIds.length,
  };
}

async function getLastFocusedWindowTabs() {
  try {
    const win = await chrome.windows.getLastFocused({ populate: true });
    if (!win || win.type !== "normal" || !Array.isArray(win.tabs)) {
      return [];
    }
    return win.tabs;
  } catch (err) {
    return await chrome.tabs.query({ lastFocusedWindow: true });
  }
}

async function restoreArchive(archiveId) {
  const { archives } = await getState();
  const archive = archives.find((a) => a.id === archiveId);
  if (!archive) return { ok: false, error: "not_found" };

  for (const tab of archive.tabs) {
    await chrome.tabs.create({
      url: tab.url,
      pinned: tab.pinned,
      active: false,
    });
  }

  return { ok: true, restoredTabs: archive.tabs.length };
}

async function deleteArchive(archiveId) {
  const { archives } = await getState();
  const next = archives.filter((a) => a.id !== archiveId);
  await chrome.storage.local.set({ [STORAGE_KEYS.archives]: next });
  return { ok: true };
}

function getHost(url) {
  const parsed = new URL(url);
  return parsed.hostname.replace(/^www\./, "").toLowerCase();
}

function getGroupHost(url) {
  const host = getHost(url);
  const parts = host.split(".");
  if (parts.length <= 2) return host;

  const compoundSuffixes = new Set([
    "co.uk",
    "org.uk",
    "gov.uk",
    "ac.uk",
    "co.jp",
    "ne.jp",
    "or.jp",
    "com.au",
    "net.au",
    "org.au",
    "co.kr",
  ]);

  const lastTwo = parts.slice(-2).join(".");
  if (compoundSuffixes.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }

  return lastTwo;
}

function normalizeUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.toString();
  } catch (err) {
    return null;
  }
}

function buildWindowHostKey(windowId, host) {
  return `${windowId}:${host}`;
}

function collectArchivableTabs(
  tabs,
  settings,
  requireIdleThreshold,
  existingArchiveUrls = new Set(),
) {
  const now = Date.now();
  const cutoff = settings.archiveIdleMinutes * 60 * 1000;
  const whitelist = new Set(
    (settings.whitelist || []).map((item) => item.toLowerCase()),
  );
  const archiveTabs = [];
  const closableTabIds = [];
  let scannedTabs = 0;
  let skippedTabs = 0;

  for (const tab of tabs) {
    scannedTabs += 1;
    if (tab.pinned && settings.groupPinned === false) {
      skippedTabs += 1;
      continue;
    }
    if (
      !tab.url ||
      tab.url.startsWith("chrome://") ||
      tab.url.startsWith("edge://")
    ) {
      skippedTabs += 1;
      continue;
    }
    if (tab.active) {
      skippedTabs += 1;
      continue;
    }
    if (requireIdleThreshold) {
      const idleSince = tab.id ? tabIdleSince.get(tab.id) : null;
      if (!idleSince) {
        if (tab.id) {
          tabIdleSince.set(tab.id, now);
        }
        skippedTabs += 1;
        continue;
      }
      if (now - idleSince < cutoff) {
        skippedTabs += 1;
        continue;
      }
    }

    try {
      const host = getHost(tab.url);
      if (whitelist.has(host)) {
        skippedTabs += 1;
        continue;
      }
    } catch (err) {
      skippedTabs += 1;
      continue;
    }

    const normalizedUrl = normalizeUrl(tab.url);
    if (normalizedUrl && existingArchiveUrls.has(normalizedUrl)) {
      skippedTabs += 1;
      continue;
    }

    archiveTabs.push({
      title: tab.title || "",
      url: tab.url,
      pinned: tab.pinned,
    });

    if (tab.id) {
      closableTabIds.push(tab.id);
    }
  }

  return { archiveTabs, closableTabIds, scannedTabs, skippedTabs };
}

async function getSettings() {
  await ensureSettingsCache();
  return settingsCache;
}

async function ensureSettingsCache() {
  if (settingsReadyPromise) {
    await settingsReadyPromise;
    return;
  }

  settingsReadyPromise = chrome.storage.local
    .get([STORAGE_KEYS.settings])
    .then((data) => {
      settingsCache = {
        ...DEFAULT_SETTINGS,
        ...(data[STORAGE_KEYS.settings] || {}),
      };
    })
    .finally(() => {
      settingsReadyPromise = null;
    });

  await settingsReadyPromise;
}

async function getTabsForPanel() {
  try {
    const tabs = await getLastFocusedWindowTabs();
    return {
      ok: true,
      tabs: tabs
        .filter((t) => t.url && !t.url.startsWith("chrome://") && !t.url.startsWith("edge://"))
        .map((t) => ({
          id:        t.id,
          windowId:  t.windowId,
          title:     t.title || "",
          url:       t.url,
          favIconUrl: t.favIconUrl || "",
          active:    t.active,
          pinned:    t.pinned,
          groupId:   t.groupId,
        })),
    };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

async function createCustomGroup(payload) {
  const { tabIds, name, color } = payload || {};

  if (!Array.isArray(tabIds) || tabIds.length === 0) {
    return { ok: false, error: "no_tabs" };
  }
  if (!name || !name.trim()) {
    return { ok: false, error: "no_name" };
  }

  const VALID_COLORS = new Set([
    "grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange",
  ]);
  const safeColor = VALID_COLORS.has(color) ? color : "blue";

  try {
    const groupId = await chrome.tabs.group({ tabIds });
    await chrome.tabGroups.update(groupId, {
      title: name.trim(),
      color: safeColor,
    });

    return { ok: true, groupId, name: name.trim(), color: safeColor, tabCount: tabIds.length };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}


const SITE_URL = "https://chrome-tool.github.io/";
const EXT_SLUG = "tab-manager";

function isFeatureUpdate(previousVersion) {
  const minor = (v) => (v || "").split(".").slice(0, 2).join(".");
  return minor(previousVersion) !== minor(chrome.runtime.getManifest().version);
}

function siteUrl(path, campaign) {
  const url = new URL(path, SITE_URL);
  url.searchParams.set("utm_source", "extension");
  url.searchParams.set("utm_medium", EXT_SLUG);
  url.searchParams.set("utm_campaign", campaign);
  url.searchParams.set("lang", chrome.i18n.getUILanguage());
  return url.href;
}

chrome.runtime.setUninstallURL(siteUrl("uninstall/", "uninstall"));

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === chrome.runtime.OnInstalledReason.INSTALL) {
    chrome.tabs.create({ url: siteUrl("welcome/", "install") });
  } else if (details.reason === chrome.runtime.OnInstalledReason.UPDATE && isFeatureUpdate(details.previousVersion)) {
    chrome.tabs.create({ url: siteUrl("changelog/", "update") });
  }
});
