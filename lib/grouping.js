import { GROUP_COLORS, LIMITS, colorForHost, getGroupHost, isWebUrl } from "./core.js";
import { KEYS, withLock } from "./store.js";

const TAB_GROUP_ID_NONE = -1;

async function readBindings() {
  const data = await chrome.storage.local.get(KEYS.groupBindings);
  const raw = data[KEYS.groupBindings];
  const bindings = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (/^\d+$/.test(key) && typeof value === "string" && value) {
        bindings[key] = value;
      }
    }
  }
  return bindings;
}

async function writeBindings(bindings) {
  await chrome.storage.local.set({ [KEYS.groupBindings]: bindings });
}

async function pruneBindings(bindings) {
  let groups;
  try {
    groups = await chrome.tabGroups.query({});
  } catch {
    return;
  }
  const live = new Set(groups.map((group) => String(group.id)));
  for (const key of Object.keys(bindings)) {
    if (!live.has(key)) delete bindings[key];
  }
}

function hostOf(tab) {
  return isWebUrl(tab.url) ? getGroupHost(tab.url) : "";
}

/**
 * Groups one window using (and mutating) a shared bindings map: groupId -> host.
 * Only groups tracked in `bindings` are managed automatically; user-created groups
 * with custom names are never modified or merged.
 */
async function groupOneWindow(windowId, bindings) {
  const [tabsRaw, groups] = await Promise.all([
    chrome.tabs.query({ windowId }),
    chrome.tabGroups.query({ windowId }),
  ]);
  const tabs = [...tabsRaw].sort((a, b) => a.index - b.index);
  const result = { createdGroups: 0, attachedTabs: 0, mergedGroups: 0 };
  if (!tabs.length) return result;

  // Adopt legacy domain groups created before bindings existed: a group whose
  // title equals the shared host of all its members is treated as managed.
  for (const group of groups) {
    if (bindings[group.id]) continue;
    const title = String(group.title || "").trim().toLowerCase();
    if (!title) continue;
    const members = tabs.filter((tab) => tab.groupId === group.id);
    if (!members.length) continue;
    const hosts = new Set(members.map(hostOf).filter(Boolean));
    if (hosts.size === 1 && hosts.has(title)) {
      bindings[group.id] = title;
    }
  }

  // Merge duplicate managed groups for the same host inside this window.
  const groupsByHost = new Map();
  for (const group of groups) {
    const host = bindings[group.id];
    if (!host) continue;
    if (!groupsByHost.has(host)) groupsByHost.set(host, []);
    groupsByHost.get(host).push(group);
  }
  const countTabs = (groupId) => tabs.reduce((n, tab) => n + (tab.groupId === groupId ? 1 : 0), 0);
  for (const hostGroups of groupsByHost.values()) {
    if (hostGroups.length < 2) continue;
    hostGroups.sort((a, b) => countTabs(b.id) - countTabs(a.id));
    const [primary, ...duplicates] = hostGroups;
    for (const duplicate of duplicates) {
      const tabIds = tabs.filter((tab) => tab.groupId === duplicate.id).map((tab) => tab.id);
      if (tabIds.length) {
        try {
          await chrome.tabs.group({ groupId: primary.id, tabIds });
          result.attachedTabs += tabIds.length;
        } catch (err) {
          console.warn("groupOneWindow: merge failed", err);
        }
      }
      delete bindings[duplicate.id];
      result.mergedGroups += 1;
    }
  }

  // Attach ungrouped web tabs by host. Pinned tabs cannot belong to tab groups.
  const ungroupedByHost = new Map();
  for (const tab of tabs) {
    if (!isWebUrl(tab.url)) continue;
    if (tab.pinned) continue;
    if (tab.groupId !== TAB_GROUP_ID_NONE && tab.groupId !== undefined) continue;
    const host = hostOf(tab);
    if (!host) continue;
    if (!ungroupedByHost.has(host)) ungroupedByHost.set(host, []);
    ungroupedByHost.get(host).push(tab.id);
  }

  for (const [host, tabIds] of ungroupedByHost.entries()) {
    const existing = (groupsByHost.get(host) || []).find((group) => bindings[group.id] === host);
    try {
      if (existing) {
        await chrome.tabs.group({ groupId: existing.id, tabIds });
        result.attachedTabs += tabIds.length;
      } else if (tabIds.length >= 2) {
        const groupId = await chrome.tabs.group({ tabIds });
        await chrome.tabGroups.update(groupId, {
          title: host,
          color: colorForHost(host),
        });
        bindings[groupId] = host;
        result.createdGroups += 1;
        result.attachedTabs += tabIds.length;
      }
    } catch (err) {
      console.warn("groupOneWindow: attach failed", host, err);
    }
  }

  return result;
}

/**
 * Groups ungrouped tabs by site. Pass `windowId` to target one window, or omit it
 * to process every normal window. Serialised through the storage lock.
 */
export async function groupByDomain({ windowId } = {}) {
  return withLock(async () => {
    let windowIds;
    if (Number.isInteger(windowId)) {
      windowIds = [windowId];
    } else {
      const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
      windowIds = windows.map((win) => win.id).filter(Number.isInteger);
    }

    const bindings = await readBindings();
    const total = { createdGroups: 0, attachedTabs: 0, mergedGroups: 0 };
    for (const id of windowIds) {
      try {
        const result = await groupOneWindow(id, bindings);
        total.createdGroups += result.createdGroups;
        total.attachedTabs += result.attachedTabs;
        total.mergedGroups += result.mergedGroups;
      } catch (err) {
        console.warn("groupByDomain: window failed", id, err);
      }
    }
    await pruneBindings(bindings);
    await writeBindings(bindings);
    return total;
  });
}

/**
 * If a tab currently sits in an auto-managed group for another site (e.g. after
 * navigating to a new domain), removes it from that group. Custom groups are ignored.
 */
export async function detachIfHostChanged(tab) {
  if (!tab || !Number.isInteger(tab.id) || !isWebUrl(tab.url)) return false;
  if (tab.groupId === undefined || tab.groupId === TAB_GROUP_ID_NONE) return false;

  const bindings = await readBindings();
  const boundHost = bindings[tab.groupId];
  if (!boundHost) return false;

  const host = getGroupHost(tab.url);
  if (host && host === boundHost) return false;

  try {
    await chrome.tabs.ungroup(tab.id);
    return true;
  } catch (err) {
    console.warn("detachIfHostChanged: ungroup failed", err);
    return false;
  }
}

export async function ungroupAllTabs({ windowId } = {}) {
  return withLock(async () => {
    const tabs = Number.isInteger(windowId)
      ? await chrome.tabs.query({ windowId })
      : await chrome.tabs.query({ windowType: "normal" });
    const grouped = tabs.filter(
      (tab) => tab.groupId !== undefined && tab.groupId !== TAB_GROUP_ID_NONE,
    );
    if (!grouped.length) return { ungrouped: 0 };

    const ids = grouped.map((tab) => tab.id);
    for (let i = 0; i < ids.length; i += 100) {
      await chrome.tabs.ungroup(ids.slice(i, i + 100));
    }
    const bindings = await readBindings();
    await pruneBindings(bindings);
    await writeBindings(bindings);
    return { ungrouped: ids.length };
  });
}

export async function createCustomGroup(payload) {
  return withLock(async () => {
    const raw = payload && typeof payload === "object" ? payload : {};
    const tabIds = [
      ...new Set((Array.isArray(raw.tabIds) ? raw.tabIds : []).filter(Number.isInteger)),
    ];
    if (!tabIds.length) throw new Error("no_tabs");

    const looked = await Promise.all(tabIds.map((id) => chrome.tabs.get(id).catch(() => null)));
    // Pinned tabs cannot be grouped by Chrome; skip them instead of failing the request.
    const tabs = looked.filter((tab) => tab && !tab.pinned);
    if (!tabs.length) throw new Error("no_groupable_tabs");

    const windowIds = new Set(tabs.map((tab) => tab.windowId));
    if (windowIds.size > 1) throw new Error("mixed_windows");

    const name = String(raw.name || "").trim().slice(0, LIMITS.maxNameLength) || "Group";
    const color = GROUP_COLORS.includes(raw.color) ? raw.color : "blue";

    // chrome.tabs.group creates a new group id, which must never inherit a stale
    // binding, and managed groups emptied by this move get pruned.
    const groupId = await chrome.tabs.group({ tabIds: tabs.map((tab) => tab.id) });
    await chrome.tabGroups.update(groupId, { title: name, color });
    const bindings = await readBindings();
    delete bindings[groupId];
    await pruneBindings(bindings);
    await writeBindings(bindings);
    return { groupId, name, color, tabCount: tabs.length };
  });
}
