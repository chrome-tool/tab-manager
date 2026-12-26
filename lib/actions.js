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
  safeSet,
  withLock,
} from "./store.js";

function toEntry(tab) {
  return {
    title: String(tab.title || "").slice(0, LIMITS.maxTitleLength),
    url: tab.url,
    pinned: Boolean(tab.pinned),
  };
}

function undoEntry(tab) {
  return {
    url: tab.url,
    title: String(tab.title || "").slice(0, LIMITS.maxTitleLength),
    pinned: Boolean(tab.pinned),
    windowId: tab.windowId,
    index: Number.isInteger(tab.index) ? tab.index : 0,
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

/**
 * Closes tabs and returns an undo description of the web tabs that were closed.
 */
async function closeTabIds(tabIds) {
  if (!tabIds.length) return { closed: 0, tabs: [] };
  const looked = await Promise.all(tabIds.map((id) => chrome.tabs.get(id).catch(() => null)));
  const results = await Promise.allSettled(tabIds.map((id) => chrome.tabs.remove(id)));
  const closedIds = new Set(tabIds.filter((_, index) => results[index].status === "fulfilled"));
  const tabs = looked
    .filter((tab) => tab && closedIds.has(tab.id) && isWebUrl(tab.url))
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map(undoEntry);
  return { closed: closedIds.size, tabs };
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

function isRestorableEntry(entry) {
  return (
    entry &&
    typeof entry.url === "string" &&
    isWebUrl(entry.url) &&
    entry.url.length <= LIMITS.maxUrlLength
  );
}

/**
 * Reopens saved tab entries. By default they are added to the target window
 * (falling back to the last focused normal window, then creating one), with the
 * first restored tab activated. `newWindow` always creates a fresh window.
 * Returns how many tabs were reopened and which entries failed.
 */
async function reopenEntries(entries, windowId, { newWindow = false, activateFirst = true } = {}) {
  const restorable = (Array.isArray(entries) ? entries : []).filter(isRestorableEntry);
  const list = restorable.slice(0, LIMITS.maxRestoreTabs);
  // Entries beyond the per-restore cap stay pending rather than being lost.
  const failedEntries = restorable.slice(LIMITS.maxRestoreTabs);
  if (!list.length) return { restoredTabs: 0, failedEntries };

  let targetWindowId;
  if (!newWindow) targetWindowId = await resolveTargetWindowId(windowId);

  let restoredTabs = 0;
  let firstCreated = false;
  for (const tab of list) {
    try {
      if (targetWindowId === undefined) {
        const createdWindow = await chrome.windows.create({ url: tab.url, focused: true });
        if (!createdWindow || !Number.isInteger(createdWindow.id)) {
          throw new Error("create_window_failed");
        }
        targetWindowId = createdWindow.id;
        const createdTab = Array.isArray(createdWindow.tabs) ? createdWindow.tabs[0] : null;
        if (tab.pinned && createdTab && Number.isInteger(createdTab.id)) {
          await chrome.tabs.update(createdTab.id, { pinned: true }).catch(() => {});
        }
        restoredTabs += 1;
        firstCreated = true;
        continue;
      }
      await chrome.tabs.create({
        url: tab.url,
        active: activateFirst && !firstCreated,
        pinned: Boolean(tab.pinned),
        windowId: targetWindowId,
      });
      restoredTabs += 1;
      firstCreated = true;
    } catch (err) {
      failedEntries.push(tab);
      console.warn("reopenEntries: failed to reopen tab", err);
    }
  }
  return { restoredTabs, failedEntries };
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
    const { closed } = await closeTabIds(chosen.map((tab) => tab.id));
    return { archived: chosen.length, closed, idleMinutes: settings.archiveIdleMinutes, archiveId: archive.id };
  });
}

/**
 * Archives an explicit selection of tabs (from the panel bulk bar or context
 * menu). Applies the same cleanup rules as automatic archive (whitelist, pinned
 * setting, web scheme). `allowActive` lets an explicit single-tab context-menu
 * action archive the currently active tab.
 */
export async function archiveTabsByIds(tabIds, { allowActive = false } = {}) {
  const ids = [...new Set((Array.isArray(tabIds) ? tabIds : []).filter(Number.isInteger))];
  if (!ids.length) throw new Error("no_tabs");

  return withLock(async () => {
    const settings = await getSettings();
    const looked = await Promise.all(ids.map((id) => chrome.tabs.get(id).catch(() => null)));
    const tabs = looked.filter(Boolean);
    if (!tabs.length) throw new Error("no_tabs");

    const archivable = tabs.filter((tab) => {
      if (!allowActive || !tab.active) return isEligibleForCleanup(tab, settings);
      return isEligibleForCleanup({ ...tab, active: false }, settings);
    });
    if (!archivable.length) throw new Error("no_archivable_tabs");

    const archive = {
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      source: allowActive ? "context" : "selection",
      tabs: archivable.map(toEntry),
    };
    await prependCappedRaw(KEYS.archives, archive, LIMITS.maxArchives);
    const { closed } = await closeTabIds(archivable.map((tab) => tab.id));
    return {
      archived: archivable.length,
      closed,
      skipped: tabs.length - archivable.length,
      archiveId: archive.id,
    };
  });
}

export async function restoreArchive({ archiveId, windowId, newWindow = false } = {}) {
  return withLock(async () => {
    const archives = await readList(KEYS.archives);
    const archive = archives.find((entry) => entry?.id === archiveId);
    if (!archive) throw new Error("not_found");

    const entries = Array.isArray(archive.tabs) ? archive.tabs : [];
    const { restoredTabs, failedEntries } = await reopenEntries(entries, windowId, {
      newWindow,
      activateFirst: true,
    });
    if (entries.length > 0 && restoredTabs === 0) throw new Error("restore_failed");

    // Only consume what was actually restored; failed entries stay in the
    // archive so the user can retry them later.
    let nextArchives;
    if (failedEntries.length === 0) {
      nextArchives = archives.filter((entry) => entry?.id !== archiveId);
    } else {
      nextArchives = archives.map((entry) =>
        entry?.id === archiveId ? { ...entry, tabs: failedEntries } : entry,
      );
    }
    await safeSet({ [KEYS.archives]: nextArchives });
    return { restoredTabs, failed: failedEntries.length };
  });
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

export async function restoreSnapshot({ snapshotId, windowId, newWindow = false } = {}) {
  const snapshots = await readList(KEYS.snapshots);
  const snapshot = snapshots.find((entry) => entry?.id === snapshotId);
  if (!snapshot) throw new Error("not_found");

  const entries = Array.isArray(snapshot.tabs) ? snapshot.tabs : [];
  const { restoredTabs, failedEntries } = await reopenEntries(entries, windowId, {
    newWindow,
    activateFirst: true,
  });
  if (entries.length > 0 && restoredTabs === 0) throw new Error("restore_failed");
  return { restoredTabs, failed: failedEntries.length };
}

export async function deleteSnapshot(snapshotId) {
  await removeItem(KEYS.snapshots, snapshotId);
  return { deleted: true };
}

/** Reopens tabs that were just closed (the panel's undo action). */
export async function reopenClosedTabs({ tabs, windowId } = {}) {
  const entries = (Array.isArray(tabs) ? tabs : []).filter(isRestorableEntry);
  if (!entries.length) throw new Error("no_tabs");
  const { restoredTabs, failedEntries } = await reopenEntries(entries, windowId, {
    newWindow: false,
    activateFirst: false,
  });
  if (restoredTabs === 0) throw new Error("restore_failed");
  return { restoredTabs, failed: failedEntries.length };
}

/** Closes duplicate tabs in a window (or all normal windows), keeping the active copy. */
export async function dedupeTabs({ windowId } = {}) {
  const [settings, tabs] = await Promise.all([getSettings(), queryTabsInScope(windowId)]);
  const closeIds = planDedupe(tabs, settings);
  return closeTabIds(closeIds);
}

export async function closeTabsByIds(tabIds) {
  const ids = [...new Set((Array.isArray(tabIds) ? tabIds : []).filter(Number.isInteger))];
  if (!ids.length) throw new Error("no_tabs");
  return closeTabIds(ids);
}
