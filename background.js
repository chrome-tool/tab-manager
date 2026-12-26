import {
  DEFAULT_SETTINGS,
  getHost,
  isWhitelisted,
  sanitizeSettings,
  selectIdleTabIds,
} from "./lib/core.js";
import {
  KEYS,
  getSettings,
  safeSet,
  setSettingsCache,
  updateRuntime,
  updateSettings,
} from "./lib/store.js";
import {
  archiveIdleTabs,
  archiveTabsByIds,
  closeTabsByIds,
  dedupeTabs,
  deleteArchive,
  deleteSnapshot,
  reopenClosedTabs,
  restoreArchive,
  restoreSnapshot,
  saveSnapshot,
  suspendIdleTabs,
} from "./lib/actions.js";
import {
  createCustomGroup,
  detachIfHostChanged,
  groupByDomain,
  ungroupAllTabs,
} from "./lib/grouping.js";
import { exportData, importData } from "./lib/backup.js";

const SCAN_ALARM = "tab-manager-scan";
const SCAN_PERIOD_MINUTES = 1;
const AUTO_GROUP_DEBOUNCE_MS = 600;

const MENU = Object.freeze({
  root: "tm-root",
  archive: "tm-archive-tab",
  suspend: "tm-suspend-tab",
  neverTouch: "tm-never-touch",
  separator: "tm-separator",
  saveSnapshot: "tm-save-snapshot",
});

let scanRunning = false;
const autoGroupTimers = new Map();

async function ensureScanAlarm() {
  const settings = await getSettings();
  const needed = Boolean(settings.autoSuspend || settings.autoArchive);
  const alarm = await chrome.alarms.get(SCAN_ALARM);

  if (!needed) {
    if (alarm) await chrome.alarms.clear(SCAN_ALARM);
    return;
  }
  if (!alarm) {
    await chrome.alarms.create(SCAN_ALARM, { periodInMinutes: SCAN_PERIOD_MINUTES });
  }
}

async function runScan() {
  if (scanRunning) return;
  scanRunning = true;
  try {
    const settings = await getSettings();
    if (!settings.autoSuspend && !settings.autoArchive) return;

    const now = Date.now();
    const tabs = await chrome.tabs.query({ windowType: "normal" });
    let suspended = 0;
    let archived = 0;

    if (settings.autoSuspend) {
      const ids = selectIdleTabIds(tabs, settings, settings.idleMinutes, now, {
        skipDiscarded: true,
      });
      if (ids.length) {
        const results = await Promise.allSettled(ids.map((id) => chrome.tabs.discard(id)));
        suspended = results.filter((result) => result.status === "fulfilled").length;
      }
    }

    if (settings.autoArchive) {
      const result = await archiveIdleTabs({ source: "auto" });
      archived = result.archived || 0;
    }

    await updateRuntime({
      lastScan: { timestamp: now, scanned: tabs.length, suspended, archived },
    });
  } catch (err) {
    console.warn("runScan failed", err);
  } finally {
    scanRunning = false;
  }
}

function scheduleAutoGroup(windowId) {
  if (!Number.isInteger(windowId)) return;
  const existing = autoGroupTimers.get(windowId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(async () => {
    autoGroupTimers.delete(windowId);
    try {
      const settings = await getSettings();
      if (!settings.autoGroup) return;
      await groupByDomain({ windowId });
    } catch (err) {
      console.warn("auto group failed", err);
    }
  }, AUTO_GROUP_DEBOUNCE_MS);
  autoGroupTimers.set(windowId, timer);
}

async function handleNavigation(tab) {
  if (!tab || !Number.isInteger(tab.windowId)) return;
  const settings = await getSettings();
  if (!settings.autoGroup) return;
  await detachIfHostChanged(tab);
  scheduleAutoGroup(tab.windowId);
}

/* ------------------------------------------------------------------ */
/* Settings sync (chrome.storage.sync)                                 */
/* ------------------------------------------------------------------ */

function serializeSettings(settings) {
  return JSON.stringify(settings);
}

let lastSyncedSettings = null;
let applyingRemoteSettings = false;

async function pushSettingsToSync(settings) {
  if (!settings?.syncSettings || !chrome.storage.sync) return;
  const text = serializeSettings(settings);
  if (lastSyncedSettings === text) return;
  lastSyncedSettings = text;
  try {
    await chrome.storage.sync.set({ [KEYS.settings]: settings });
  } catch (err) {
    if (lastSyncedSettings === text) lastSyncedSettings = null;
    console.warn("settings sync push failed", err);
  }
}

async function applyRemoteSettings(raw) {
  const current = await getSettings();
  if (!current.syncSettings) return;
  const clean = sanitizeSettings(
    { ...(raw && typeof raw === "object" ? raw : {}), syncSettings: true },
    current,
  );
  if (serializeSettings(clean) === serializeSettings(current)) return;

  applyingRemoteSettings = true;
  try {
    const next = await updateSettings(clean);
    lastSyncedSettings = serializeSettings(next);
    await ensureScanAlarm();
    if (next.autoGroup && !current.autoGroup) {
      await groupByDomain({}).catch((err) => console.warn("auto group after sync failed", err));
    }
  } finally {
    applyingRemoteSettings = false;
  }
}

async function pullSyncedSettings() {
  if (!chrome.storage.sync) return;
  const local = await getSettings();
  if (!local.syncSettings) return;
  try {
    const data = await chrome.storage.sync.get(KEYS.settings);
    if (data?.[KEYS.settings]) await applyRemoteSettings(data[KEYS.settings]);
  } catch (err) {
    console.warn("settings sync pull failed", err);
  }
}

/* ------------------------------------------------------------------ */
/* Context menus + keyboard commands                                   */
/* ------------------------------------------------------------------ */

function menuTitle(key, fallback) {
  try {
    return chrome.i18n?.getMessage?.(key) || fallback;
  } catch {
    return fallback;
  }
}

function setupContextMenus() {
  if (!chrome.contextMenus?.create) return;
  const create = (props) => {
    try {
      chrome.contextMenus.create(props, () => {
        // Reading lastError avoids unchecked runtime.lastError warnings.
        void chrome.runtime?.lastError;
      });
    } catch (err) {
      console.warn("contextMenus.create failed", props.id, err);
    }
  };
  chrome.contextMenus.removeAll(() => {
    create({
      id: MENU.root,
      title: menuTitle("menuRoot", "Tab Manager"),
      contexts: ["tab", "page"],
    });
    create({
      id: MENU.archive,
      parentId: MENU.root,
      title: menuTitle("menuArchiveTab", "Archive this tab"),
      contexts: ["tab"],
    });
    create({
      id: MENU.suspend,
      parentId: MENU.root,
      title: menuTitle("menuSuspendTab", "Suspend this tab"),
      contexts: ["tab"],
    });
    create({
      id: MENU.neverTouch,
      parentId: MENU.root,
      title: menuTitle("menuNeverTouchSite", "Never touch this site"),
      contexts: ["tab"],
    });
    create({
      id: MENU.separator,
      parentId: MENU.root,
      type: "separator",
      contexts: ["tab", "page"],
    });
    create({
      id: MENU.saveSnapshot,
      parentId: MENU.root,
      title: menuTitle("menuSaveSnapshot", "Save window snapshot"),
      contexts: ["tab", "page"],
    });
  });
}

async function handleContextMenuClick(info, tab) {
  const itemId = info?.menuItemId;
  if (itemId === MENU.archive) {
    if (!tab || !Number.isInteger(tab.id)) return;
    await archiveTabsByIds([tab.id], { allowActive: true });
    return;
  }
  if (itemId === MENU.suspend) {
    if (!tab || !Number.isInteger(tab.id) || tab.active || tab.discarded) return;
    await chrome.tabs.discard(tab.id);
    return;
  }
  if (itemId === MENU.neverTouch) {
    if (!tab || typeof tab.url !== "string") return;
    const host = getHost(tab.url);
    if (!host) return;
    const settings = await getSettings();
    const whitelist = Array.isArray(settings.whitelist) ? settings.whitelist : [];
    if (isWhitelisted(host, whitelist)) return;
    await updateSettings({ whitelist: [...whitelist, host] });
    return;
  }
  if (itemId === MENU.saveSnapshot) {
    const windowId = Number.isInteger(tab?.windowId) ? tab.windowId : undefined;
    await saveSnapshot({ windowId });
  }
}

async function focusedNormalWindowId() {
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    if (win && Number.isInteger(win.id)) return win.id;
  } catch {
    // ignore
  }
  try {
    const win = await chrome.windows.getCurrent();
    if (win && win.type === "normal" && Number.isInteger(win.id)) return win.id;
  } catch {
    // ignore
  }
  try {
    const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
    const first = Array.isArray(windows) ? windows.find((win) => Number.isInteger(win?.id)) : null;
    if (first) return first.id;
  } catch {
    // ignore
  }
  return undefined;
}

async function handleCommand(command) {
  if (command === "open-panel") {
    const windowId = await focusedNormalWindowId();
    if (Number.isInteger(windowId) && chrome.sidePanel?.open) {
      await chrome.sidePanel.open({ windowId });
    }
    return;
  }
  if (command === "save-snapshot") {
    const windowId = await focusedNormalWindowId();
    await saveSnapshot({ windowId });
    return;
  }
  if (command === "suspend-idle") {
    const windowId = await focusedNormalWindowId();
    await suspendIdleTabs({ windowId });
  }
}

/* ------------------------------------------------------------------ */
/* Storage changes, startup and messages                               */
/* ------------------------------------------------------------------ */

async function afterSettingsChanged(before, after) {
  await ensureScanAlarm();
  if (after.autoGroup && !before.autoGroup) {
    await groupByDomain({});
  }
}

async function startupTasks() {
  setupContextMenus();
  lastSyncedSettings = null;
  await pullSyncedSettings();
  await ensureScanAlarm();
  const settings = await getSettings();
  if (settings.autoGroup) {
    await groupByDomain({}).catch((err) => console.warn("startup group failed", err));
  }
  if (settings.autoSuspend || settings.autoArchive) {
    await runScan();
  }
}

async function getState() {
  const [settings, alarm, data] = await Promise.all([
    getSettings(),
    chrome.alarms.get(SCAN_ALARM),
    chrome.storage.local.get([KEYS.snapshots, KEYS.archives, KEYS.runtime]),
  ]);
  const runtime = data[KEYS.runtime] && typeof data[KEYS.runtime] === "object" ? data[KEYS.runtime] : {};
  return {
    settings,
    snapshots: Array.isArray(data[KEYS.snapshots]) ? data[KEYS.snapshots] : [],
    archives: Array.isArray(data[KEYS.archives]) ? data[KEYS.archives] : [],
    runtime: {
      nextScanAt: alarm?.scheduledTime || null,
      lastScan: runtime.lastScan || null,
    },
  };
}

const handlers = {
  get_state: () => getState(),

  set_settings: async (message) => {
    const before = await getSettings();
    const settings = await updateSettings(message.payload);
    await afterSettingsChanged(before, settings);
    // storage.onChanged normally pushes this, but make it deterministic for
    // environments where change events are delayed.
    await pushSettingsToSync(settings);
    return { settings };
  },

  suspend_now: (message) => suspendIdleTabs({ windowId: message.windowId }),
  archive_idle_now: (message) =>
    archiveIdleTabs({ windowId: message.windowId, source: "manual" }),
  group_now: (message) => groupByDomain({ windowId: message.windowId }),
  ungroup_now: (message) => ungroupAllTabs({ windowId: message.windowId }),
  dedupe_now: (message) => dedupeTabs({ windowId: message.windowId }),
  archive_tabs: (message) => archiveTabsByIds(message.tabIds),
  close_tabs: (message) => closeTabsByIds(message.tabIds),
  reopen_closed_tabs: (message) =>
    reopenClosedTabs({ tabs: message.tabs, windowId: message.windowId }),
  create_custom_group: (message) => createCustomGroup(message.payload),
  save_snapshot: (message) => saveSnapshot({ windowId: message.windowId }),
  restore_snapshot: (message) =>
    restoreSnapshot({
      snapshotId: message.snapshotId,
      windowId: message.windowId,
      newWindow: Boolean(message.newWindow),
    }),
  delete_snapshot: (message) => deleteSnapshot(message.snapshotId),
  restore_archive: (message) =>
    restoreArchive({
      archiveId: message.archiveId,
      windowId: message.windowId,
      newWindow: Boolean(message.newWindow),
    }),
  delete_archive: (message) => deleteArchive(message.archiveId),
  export_data: () => exportData(),
  import_data: async (message) => {
    const result = await importData(message.data);
    await ensureScanAlarm();
    return result;
  },
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handler = handlers[message?.type];
  if (!handler) {
    sendResponse({ ok: false, error: "unknown_message" });
    return false;
  }
  Promise.resolve()
    .then(() => handler(message))
    .then(
      (result) => sendResponse({ ok: true, ...(result || {}) }),
      (err) =>
        sendResponse({
          ok: false,
          error: (err && (err.code || err.message)) || String(err),
        }),
    );
  return true;
});

chrome.runtime.onInstalled.addListener(async () => {
  const data = await chrome.storage.local.get(KEYS.settings);
  const stored = data[KEYS.settings];
  let initial;
  if (stored) {
    initial = sanitizeSettings(stored);
  } else {
    let remote = null;
    try {
      const syncData = await chrome.storage.sync?.get(KEYS.settings);
      remote = syncData?.[KEYS.settings];
    } catch {
      remote = null;
    }
    initial = remote && remote.syncSettings ? sanitizeSettings(remote) : { ...DEFAULT_SETTINGS };
  }
  // Persist a normalised schema, which also migrates older keys such as `groupPinned`.
  await safeSet({ [KEYS.settings]: initial });
  setSettingsCache(initial);
  setupContextMenus();
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.warn("setPanelBehavior failed", err);
  }
  await ensureScanAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  startupTasks().catch((err) => console.warn("startup tasks failed", err));
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !Number.isInteger(tab.windowId) || !chrome.sidePanel.open) return;
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch (err) {
    console.warn("sidePanel.open failed", err);
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SCAN_ALARM) {
    runScan().catch((err) => console.warn(err));
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local") {
    if (!changes[KEYS.settings]?.newValue) return;
    const next = setSettingsCache(changes[KEYS.settings].newValue);
    ensureScanAlarm().catch((err) => console.warn(err));
    if (!applyingRemoteSettings) {
      pushSettingsToSync(next).catch((err) => console.warn(err));
    }
    return;
  }
  if (areaName === "sync") {
    const change = changes[KEYS.settings];
    if (!change) return;
    if (!change.newValue) {
      lastSyncedSettings = null;
      return;
    }
    applyRemoteSettings(change.newValue).catch((err) =>
      console.warn("applying synced settings failed", err),
    );
  }
});

if (chrome.contextMenus?.onClicked) {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    handleContextMenuClick(info, tab).catch((err) =>
      console.warn("context menu action failed", err),
    );
  });
}

if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener((command) => {
    handleCommand(command).catch((err) => console.warn("command failed", command, err));
  });
}

chrome.tabs.onCreated.addListener((tab) => {
  if (tab && Number.isInteger(tab.windowId)) scheduleAutoGroup(tab.windowId);
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (!tab || !Number.isInteger(tab.windowId)) return;
  if (changeInfo.url || changeInfo.status === "complete") {
    handleNavigation(tab).catch((err) => console.warn(err));
  } else if (changeInfo.groupId !== undefined) {
    scheduleAutoGroup(tab.windowId);
  }
});
