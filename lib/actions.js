import {
  LIMITS,
  isEligibleForCleanup,
  isWebUrl,
  matchesIdleThreshold,
  normalizeUrl,
  planDedupe,
  selectIdleTabIds,
} from "./core.js";
import {
  KEYS,
  getSettings,
  prependCapped,
  prependCappedRaw,
  readList,
  removeItem,
  withLock,
} from "./store.js";

function toEntry(tab) {
  return {
    title: tab.title || "",
    url: tab.url,
    pinned: Boolean(tab.pinned),
  };
}

async function resolveTargetWindowId(windowId) {
  if (Number.isInteger(windowId)) {
    try {
      const win = await chrome.windows.get(windowId);
      if (win && win.type === "normal") return windowId;
    } catch {
      // fall through to the last focused normal window
    }
  }
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    if (win && Number.isInteger(win.id)) return win.id;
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

async function queryTabsInScope(windowId) {
  if (Number.isInteger(windowId)) {
    try {
      const tabs = await chrome.tabs.query({ windowId });
      return tabs.sort((a, b) => a.index - b.index);
    } catch {
      return [];
    }
  }
  return chrome.tabs.query({ windowType: "normal" });
}

async function closeTabIds(tabIds) {
  if (!tabIds.length) return 0;
  const results = await Promise.allSettled(tabIds.map((id) => chrome.tabs.remove(id)));
  return results.filter((result) => result.status === "fulfilled").length;
}

async function collectArchivedUrls() {
  const archives = await readList(KEYS.archives);
  const urls = new Set();
  for (const archive of archives) {
    for (const tab of Array.isArray(archive?.tabs) ? archive.tabs : []) {
      const normalized = normalizeUrl(tab?.url);
      if (normalized) urls.add(normalized);
    }
  }
  return urls;
}

/**
 * Reopens saved tab entries in the target window. If no normal window exists,
 * creates one with the first tab. Returns how many tabs were reopened.
 */
async function reopenEntries(entries, windowId) {
  const valid = (Array.isArray(entries) ? entries : []).filter((tab) => isWebUrl(tab?.url));
  if (!valid.length) return { restoredTabs: 0, validCount: 0 };

  let targetWindowId = await resolveTargetWindowId(windowId);
  let restoredTabs = 0;
  for (const tab of valid) {
    try {
      if (targetWindowId === undefined) {
        const createdWindow = await chrome.windows.create({ url: tab.url, focused: true });
        if (createdWindow && Number.isInteger(createdWindow.id)) {
          targetWindowId = createdWindow.id;
          const createdTab = Array.isArray(createdWindow.tabs) ? createdWindow.tabs[0] : null;
          if (tab.pinned && createdTab && Number.isInteger(createdTab.id)) {
            await chrome.tabs.update(createdTab.id, { pinned: true }).catch(() => {});
          }
          restoredTabs += 1;
        }
        continue;
      }
      await chrome.tabs.create({
        url: tab.url,
        active: false,
        pinned: Boolean(tab.pinned),
        windowId: targetWindowId,
      });
      restoredTabs += 1;
    } catch (err) {
      console.warn("reopenEntries: failed to reopen tab", err);
    }
  }
  return { restoredTabs, validCount: valid.length };
}

/** Suspends tabs idle longer than `settings.idleMinutes` in a window (or all normal windows). */
export async function suspendIdleTabs({ windowId } = {}) {
  const settings = await getSettings();
  const tabs = await queryTabsInScope(windowId);
  const ids = selectIdleTabIds(tabs, settings, settings.idleMinutes, Date.now(), {
    skipDiscarded: true,
  });
  const results = await Promise.allSettled(ids.map((id) => chrome.tabs.discard(id)));
  const suspended = results.filter((result) => result.status === "fulfilled").length;
  return { suspended, idleMinutes: settings.idleMinutes };
}

/**
 * Archives tabs idle longer than `settings.archiveIdleMinutes` and closes them.
 * Respects whitelist, pinned-tab settings and skips URLs already waiting in the archive.
 * Runs under the storage lock so a background scan and a manual click can't both
 * archive (and duplicate) the same tabs.
 */
export async function archiveIdleTabs({ windowId, source = "manual" } = {}) {
  return withLock(async () => {
    const settings = await getSettings();
    const tabs = await queryTabsInScope(windowId);
    const now = Date.now();
    const archivedUrls = await collectArchivedUrls();
    const chosen = tabs.filter((tab) => {
      if (!isEligibleForCleanup(tab, settings)) return false;
      if (!matchesIdleThreshold(tab, settings.archiveIdleMinutes, now)) return false;
      const normalized = normalizeUrl(tab.url);
      return Boolean(normalized) && !archivedUrls.has(normalized);
    });

    if (!chosen.length) {
      return { archived: 0, closed: 0, idleMinutes: settings.archiveIdleMinutes };
    }

    const archive = {
      id: crypto.randomUUID(),
      createdAt: now,
      source,
      tabs: chosen.map(toEntry),
    };
    await prependCappedRaw(KEYS.archives, archive, LIMITS.maxArchives);
    const closed = await closeTabIds(chosen.map((tab) => tab.id));
    return { archived: chosen.length, closed, idleMinutes: settings.archiveIdleMinutes };
  });
}

/** Archives an explicit selection of tabs (from the panel bulk bar). */
export async function archiveTabsByIds(tabIds) {
  const ids = [...new Set((Array.isArray(tabIds) ? tabIds : []).filter(Number.isInteger))];
  if (!ids.length) throw new Error("no_tabs");

  const looked = await Promise.all(ids.map((id) => chrome.tabs.get(id).catch(() => null)));
  const tabs = looked.filter(Boolean);
  if (!tabs.length) throw new Error("no_tabs");

  const archivable = tabs.filter((tab) => isWebUrl(tab.url));
  if (!archivable.length) throw new Error("no_archivable_tabs");

  const archive = {
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    source: "selection",
    tabs: archivable.map(toEntry),
  };
  await prependCapped(KEYS.archives, archive, LIMITS.maxArchives);
  const closed = await closeTabIds(archivable.map((tab) => tab.id));
  return { archived: archivable.length, closed, skipped: tabs.length - archivable.length };
}

export async function restoreArchive({ archiveId, windowId } = {}) {
  const archives = await readList(KEYS.archives);
  const archive = archives.find((entry) => entry?.id === archiveId);
  if (!archive) throw new Error("not_found");

  const { restoredTabs, validCount } = await reopenEntries(archive.tabs, windowId);
  if (validCount > 0 && restoredTabs === 0) throw new Error("restore_failed");
  // Restoring puts the tabs back into the browser, so the archive entry is consumed.
  await removeItem(KEYS.archives, archiveId);
  return { restoredTabs };
}

export async function deleteArchive(archiveId) {
  await removeItem(KEYS.archives, archiveId);
  return { deleted: true };
}

export async function saveSnapshot({ windowId } = {}) {
  const tabs = await queryTabsInScope(windowId);
  const entries = tabs.filter((tab) => isWebUrl(tab.url)).map(toEntry);
  if (!entries.length) throw new Error("no_tabs_to_save");

  const snapshot = {
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    tabs: entries,
  };
  await prependCapped(KEYS.snapshots, snapshot, LIMITS.maxSnapshots);
  return { snapshot, savedTabs: entries.length };
}

export async function restoreSnapshot({ snapshotId, windowId } = {}) {
  const snapshots = await readList(KEYS.snapshots);
  const snapshot = snapshots.find((entry) => entry?.id === snapshotId);
  if (!snapshot) throw new Error("not_found");

  const { restoredTabs, validCount } = await reopenEntries(snapshot.tabs, windowId);
  if (validCount > 0 && restoredTabs === 0) throw new Error("restore_failed");
  return { restoredTabs };
}

export async function deleteSnapshot(snapshotId) {
  await removeItem(KEYS.snapshots, snapshotId);
  return { deleted: true };
}

/** Closes duplicate tabs in a window (or all normal windows), keeping the active copy. */
export async function dedupeTabs({ windowId } = {}) {
  const [settings, tabs] = await Promise.all([getSettings(), queryTabsInScope(windowId)]);
  const closeIds = planDedupe(tabs, settings);
  const closed = await closeTabIds(closeIds);
  return { closed };
}

export async function closeTabsByIds(tabIds) {
  const ids = [...new Set((Array.isArray(tabIds) ? tabIds : []).filter(Number.isInteger))];
  if (!ids.length) throw new Error("no_tabs");
  const closed = await closeTabIds(ids);
  return { closed };
}
