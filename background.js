import { DEFAULT_SETTINGS, sanitizeSettings, selectIdleTabIds } from "./lib/core.js";
import {
  KEYS,
  getSettings,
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

const SCAN_ALARM = "tab-manager-scan";
const SCAN_PERIOD_MINUTES = 1;
const AUTO_GROUP_DEBOUNCE_MS = 600;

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

async function afterSettingsChanged(before, after) {
  await ensureScanAlarm();
  if (after.autoGroup && !before.autoGroup) {
    await groupByDomain({});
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
  create_custom_group: (message) => createCustomGroup(message.payload),
  save_snapshot: (message) => saveSnapshot({ windowId: message.windowId }),
  restore_snapshot: (message) =>
    restoreSnapshot({ snapshotId: message.snapshotId, windowId: message.windowId }),
  delete_snapshot: (message) => deleteSnapshot(message.snapshotId),
  restore_archive: (message) =>
    restoreArchive({ archiveId: message.archiveId, windowId: message.windowId }),
  delete_archive: (message) => deleteArchive(message.archiveId),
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
  // Persist a normalised schema, which also migrates older keys such as `groupPinned`.
  await chrome.storage.local.set({
    [KEYS.settings]: stored ? sanitizeSettings(stored) : { ...DEFAULT_SETTINGS },
  });
  setSettingsCache(stored ? sanitizeSettings(stored) : DEFAULT_SETTINGS);
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.warn("setPanelBehavior failed", err);
  }
  await ensureScanAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  ensureScanAlarm().catch((err) => console.warn(err));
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
  if (areaName !== "local" || !changes[KEYS.settings]?.newValue) return;
  setSettingsCache(changes[KEYS.settings].newValue);
  ensureScanAlarm().catch((err) => console.warn(err));
});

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
