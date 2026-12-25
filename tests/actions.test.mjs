import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";

import { createFakeChrome } from "./helpers/fake-chrome.mjs";
import { DEFAULT_SETTINGS, GROUP_COLORS } from "../lib/core.js";
import { KEYS, setSettingsCache, updateSettings } from "../lib/store.js";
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
} from "../lib/actions.js";
import {
  createCustomGroup,
  detachIfHostChanged,
  groupByDomain,
  ungroupAllTabs,
} from "../lib/grouping.js";

let env;

function minutesAgo(minutes) {
  return Date.now() - minutes * 60_000;
}

function tabById(id) {
  return env.state.tabs.find((tab) => tab.id === id);
}

beforeEach(() => {
  env = createFakeChrome();
  globalThis.chrome = env.chrome;
  env.state.storage.settings = { ...DEFAULT_SETTINGS };
  setSettingsCache({ ...DEFAULT_SETTINGS });
});

test("suspendIdleTabs discards only eligible idle tabs and skips already discarded ones", async () => {
  const win = env.addWindow();
  const idle = env.addTab({ windowId: win.id, url: "https://a.com/1", lastAccessed: minutesAgo(30) });
  const fresh = env.addTab({ windowId: win.id, url: "https://b.com/1", lastAccessed: minutesAgo(5) });
  const activeOld = env.addTab({
    windowId: win.id,
    url: "https://c.com/",
    active: true,
    lastAccessed: minutesAgo(30),
  });
  const pinnedOld = env.addTab({
    windowId: win.id,
    url: "https://d.com/",
    pinned: true,
    lastAccessed: minutesAgo(30),
  });
  const whitelisted = env.addTab({
    windowId: win.id,
    url: "https://sub.keep.com/x",
    lastAccessed: minutesAgo(30),
  });
  const already = env.addTab({
    windowId: win.id,
    url: "https://e.com/",
    lastAccessed: minutesAgo(30),
    discarded: true,
  });
  await updateSettings({ idleMinutes: 20, whitelist: ["keep.com"] });

  const result = await suspendIdleTabs({ windowId: win.id });
  assert.equal(result.suspended, 1);
  assert.equal(result.idleMinutes, 20);
  assert.equal(tabById(idle.id).discarded, true);
  assert.equal(tabById(fresh.id).discarded, false);
  assert.equal(tabById(activeOld.id).discarded, false);
  assert.equal(tabById(pinnedOld.id).discarded, false);
  assert.equal(tabById(whitelisted.id).discarded, false);
  assert.equal(tabById(already.id).discarded, true);
});

test("archiveIdleTabs archives idle eligible tabs, skips archived URLs, and restore consumes the archive", async () => {
  const win = env.addWindow();
  const old = env.addTab({ windowId: win.id, url: "https://old.com/page", title: "Old page", lastAccessed: minutesAgo(120) });
  const fresh = env.addTab({ windowId: win.id, url: "https://fresh.com/", lastAccessed: minutesAgo(5) });
  const whitelisted = env.addTab({ windowId: win.id, url: "https://keep.com/", lastAccessed: minutesAgo(120) });
  const pinnedOld = env.addTab({ windowId: win.id, url: "https://pinned.com/", pinned: true, lastAccessed: minutesAgo(120) });
  await updateSettings({ archiveIdleMinutes: 60, whitelist: ["keep.com"], includePinned: false });

  const first = await archiveIdleTabs({ windowId: win.id, source: "manual" });
  assert.equal(first.archived, 1);
  assert.equal(first.closed, 1);
  assert.equal(first.idleMinutes, 60);
  assert.equal(tabById(old.id), undefined);
  assert.ok(tabById(fresh.id));
  assert.ok(tabById(whitelisted.id));
  assert.ok(tabById(pinnedOld.id));

  const stored = await chrome.storage.local.get(KEYS.archives);
  const archives = stored[KEYS.archives];
  assert.equal(archives.length, 1);
  assert.equal(archives[0].source, "manual");
  assert.deepEqual(archives[0].tabs, [
    { title: "Old page", url: "https://old.com/page", pinned: false },
  ]);

  // The same URL is not archived twice while it is still waiting in the archive.
  const duplicate = env.addTab({ windowId: win.id, url: "https://old.com/page", lastAccessed: minutesAgo(120) });
  const second = await archiveIdleTabs({ windowId: win.id, source: "auto" });
  assert.equal(second.archived, 0);
  assert.ok(tabById(duplicate.id));

  const before = env.state.tabs.length;
  const restored = await restoreArchive({ archiveId: archives[0].id, windowId: win.id });
  assert.equal(restored.restoredTabs, 1);
  assert.equal(env.state.tabs.length, before + 1);
  const newest = env.state.tabs[env.state.tabs.length - 1];
  assert.equal(newest.url, "https://old.com/page");
  assert.equal(newest.windowId, win.id);
  assert.equal(newest.active, false);
  assert.equal(newest.pinned, false);

  const afterRestore = await chrome.storage.local.get(KEYS.archives);
  assert.equal(afterRestore[KEYS.archives].length, 0);
  await assert.rejects(restoreArchive({ archiveId: archives[0].id, windowId: win.id }), /not_found/);
});

test("restoreArchive falls back to another normal window and creates one when none exist", async () => {
  const win1 = env.addWindow();
  env.addTab({ windowId: win1.id, url: "https://saved.com/a", lastAccessed: minutesAgo(120) });
  await updateSettings({ archiveIdleMinutes: 60 });
  await archiveIdleTabs({ windowId: win1.id });
  const [{ id: archiveId }] = (await chrome.storage.local.get(KEYS.archives)).archives;
  assert.ok(archiveId);

  // Original window is gone; a second window exists.
  env.state.windows = env.state.windows.filter((win) => win.id !== win1.id);
  env.state.tabs = env.state.tabs.filter((tab) => tab.windowId !== win1.id);
  const win2 = env.addWindow({ focused: true });
  const fallback = await restoreArchive({ archiveId, windowId: win1.id });
  assert.equal(fallback.restoredTabs, 1);
  assert.equal(env.state.tabs[0].windowId, win2.id);

  // Same setup again, but now every window is closed: a new window is created.
  env.state.tabs[0].lastAccessed = minutesAgo(120);
  await archiveIdleTabs({ windowId: win2.id });
  const [{ id: archiveId2 }] = (await chrome.storage.local.get(KEYS.archives)).archives;
  env.state.windows = [];
  env.state.tabs = [];
  const created = await restoreArchive({ archiveId: archiveId2, windowId: win2.id });
  assert.equal(created.restoredTabs, 1);
  assert.equal(env.state.windows.length, 1);
  assert.equal(env.state.tabs.length, 1);
  assert.equal(env.state.tabs[0].url, "https://saved.com/a");
  assert.equal(env.state.tabs[0].windowId, env.state.windows[0].id);
});

test("archiveTabsByIds archives web tabs from a selection and reports skipped tabs", async () => {
  const win = env.addWindow();
  const web = env.addTab({ windowId: win.id, url: "https://web.com/", title: "Web" });
  const internal = env.addTab({ windowId: win.id, url: "chrome://extensions" });

  const result = await archiveTabsByIds([web.id, internal.id, web.id, 9999]);
  assert.equal(result.archived, 1);
  assert.equal(result.closed, 1);
  assert.equal(result.skipped, 1);
  assert.equal(tabById(web.id), undefined);
  assert.ok(tabById(internal.id));

  const stored = await chrome.storage.local.get(KEYS.archives);
  assert.equal(stored.archives.length, 1);
  assert.equal(stored.archives[0].source, "selection");
  assert.deepEqual(stored.archives[0].tabs, [{ title: "Web", url: "https://web.com/", pinned: false }]);

  await assert.rejects(archiveTabsByIds([]), /no_tabs/);
  await assert.rejects(archiveTabsByIds([internal.id, 9999]), /no_archivable_tabs/);

  await deleteArchive(stored.archives[0].id);
  const after = await chrome.storage.local.get(KEYS.archives);
  assert.deepEqual(after[KEYS.archives], []);
});

test("saveSnapshot, restoreSnapshot and deleteSnapshot keep snapshots until deleted", async () => {
  const win = env.addWindow();
  env.addTab({ windowId: win.id, url: "https://one.com/", title: "One" });
  const pinned = env.addTab({ windowId: win.id, url: "https://two.com/", title: "Two", pinned: true });
  env.addTab({ windowId: win.id, url: "chrome://settings" });
  assert.ok(pinned);

  const saved = await saveSnapshot({ windowId: win.id });
  assert.equal(saved.savedTabs, 2);
  const snapshotId = saved.snapshot.id;
  const stored = await chrome.storage.local.get(KEYS.snapshots);
  assert.equal(stored.snapshots.length, 1);
  assert.equal(stored.snapshots[0].tabs.length, 2);

  const before = env.state.tabs.length;
  const restored = await restoreSnapshot({ snapshotId, windowId: win.id });
  assert.equal(restored.restoredTabs, 2);
  assert.equal(env.state.tabs.length, before + 2);
  const createdPinned = env.state.tabs.slice(-2).find((tab) => tab.url === "https://two.com/");
  assert.equal(createdPinned.pinned, true);
  assert.equal(createdPinned.active, false);

  const stillThere = await chrome.storage.local.get(KEYS.snapshots);
  assert.equal(stillThere.snapshots.length, 1);

  await deleteSnapshot(snapshotId);
  const afterDelete = await chrome.storage.local.get(KEYS.snapshots);
  assert.deepEqual(afterDelete[KEYS.snapshots], []);

  await assert.rejects(restoreSnapshot({ snapshotId: "missing", windowId: win.id }), /not_found/);

  const emptyWin = env.addWindow();
  env.addTab({ windowId: emptyWin.id, url: "chrome://newtab" });
  await assert.rejects(saveSnapshot({ windowId: emptyWin.id }), /no_tabs_to_save/);
});

test("dedupeTabs closes duplicates while keeping active tabs and protecting whitelisted/pinned tabs", async () => {
  const win = env.addWindow();
  const dup1 = env.addTab({ windowId: win.id, url: "https://a.com/x?utm_source=1" });
  const activeDup = env.addTab({ windowId: win.id, url: "https://a.com/x", active: true });
  const dup3 = env.addTab({ windowId: win.id, url: "https://a.com/x#hash" });
  const w1 = env.addTab({ windowId: win.id, url: "https://w.com/" });
  const w2 = env.addTab({ windowId: win.id, url: "https://w.com/" });
  const pinned = env.addTab({ windowId: win.id, url: "https://b.com/", pinned: true });
  const plain = env.addTab({ windowId: win.id, url: "https://b.com/" });
  await updateSettings({ whitelist: ["w.com"], includePinned: false });

  const result = await dedupeTabs({ windowId: win.id });
  assert.equal(result.closed, 3);
  assert.equal(tabById(dup1.id), undefined);
  assert.ok(tabById(activeDup.id));
  assert.equal(tabById(dup3.id), undefined);
  assert.ok(tabById(w1.id));
  assert.ok(tabById(w2.id));
  assert.ok(tabById(pinned.id));
  assert.equal(tabById(plain.id), undefined);

  // With includePinned on, an active duplicate still wins; an inactive duplicate pinned tab closes.
  const pinned2 = env.addTab({ windowId: win.id, url: "https://b.com/", pinned: true });
  await updateSettings({ includePinned: true });
  const again = await dedupeTabs({ windowId: win.id });
  assert.equal(again.closed, 1);
  assert.ok(tabById(pinned.id));
  assert.equal(tabById(pinned2.id), undefined);
});

test("closeTabsByIds closes selected tabs and ignores unknown ids", async () => {
  const win = env.addWindow();
  const a = env.addTab({ windowId: win.id, url: "https://a.com/" });
  const b = env.addTab({ windowId: win.id, url: "https://b.com/" });
  const result = await closeTabsByIds([a.id, 9999]);
  assert.equal(result.closed, 1);
  assert.equal(tabById(a.id), undefined);
  assert.ok(tabById(b.id));
  await assert.rejects(closeTabsByIds([]), /no_tabs/);
});

test("groupByDomain groups ungrouped tabs by site, ignores pinned/internal tabs and custom groups", async () => {
  const win = env.addWindow();
  const gh1 = env.addTab({ windowId: win.id, url: "https://github.com/a" });
  const gh2 = env.addTab({ windowId: win.id, url: "https://gist.github.com/b" });
  const google = env.addTab({ windowId: win.id, url: "https://google.com/" });
  const pinnedGh = env.addTab({ windowId: win.id, url: "https://github.com/pinned", pinned: true });
  const internal = env.addTab({ windowId: win.id, url: "chrome://settings" });

  const customTabA = env.addTab({ windowId: win.id, url: "https://notion.so/a" });
  const customTabB = env.addTab({ windowId: win.id, url: "https://slack.com/b" });
  const custom = env.addGroup({
    windowId: win.id,
    title: "Work",
    color: "purple",
    tabIds: [customTabA.id, customTabB.id],
  });

  const result = await groupByDomain({ windowId: win.id });
  assert.equal(result.createdGroups, 1);
  assert.equal(result.attachedTabs, 2);
  assert.equal(result.mergedGroups, 0);

  const groups = await chrome.tabGroups.query({ windowId: win.id });
  assert.equal(groups.length, 2);
  const githubGroup = groups.find((group) => group.title === "github.com");
  assert.ok(githubGroup);
  assert.ok(GROUP_COLORS.includes(githubGroup.color));
  assert.equal(tabById(gh1.id).groupId, githubGroup.id);
  assert.equal(tabById(gh2.id).groupId, githubGroup.id);
  assert.equal(tabById(google.id).groupId, -1);
  assert.equal(tabById(pinnedGh.id).groupId, -1);
  assert.equal(tabById(internal.id).groupId, -1);
  assert.equal(tabById(customTabA.id).groupId, custom.id);
  assert.equal(tabById(customTabB.id).groupId, custom.id);

  const storedBindings = (await chrome.storage.local.get(KEYS.groupBindings)).groupBindings;
  assert.deepEqual(storedBindings, { [githubGroup.id]: "github.com" });

  // Renamed auto-managed groups stay bound and keep their custom name.
  await chrome.tabGroups.update(githubGroup.id, { title: "Code" });
  const gh3 = env.addTab({ windowId: win.id, url: "https://github.com/c" });
  const second = await groupByDomain({ windowId: win.id });
  assert.equal(second.createdGroups, 0);
  assert.equal(second.attachedTabs, 1);
  assert.equal(tabById(gh3.id).groupId, githubGroup.id);
  const renamed = (await chrome.tabGroups.query({ windowId: win.id })).find(
    (group) => group.id === githubGroup.id,
  );
  assert.equal(renamed.title, "Code");
});

test("groupByDomain adopts legacy domain-titled groups and merges duplicate managed groups", async () => {
  const win = env.addWindow();
  const a = env.addTab({ windowId: win.id, url: "https://github.com/a" });
  const b = env.addTab({ windowId: win.id, url: "https://github.com/b" });
  const legacy = env.addGroup({
    id: 50,
    windowId: win.id,
    title: "github.com",
    color: "red",
    tabIds: [a.id, b.id],
  });
  const c = env.addTab({ windowId: win.id, url: "https://github.com/c" });

  await groupByDomain({ windowId: win.id });
  assert.equal(tabById(c.id).groupId, legacy.id);
  let bindings = (await chrome.storage.local.get(KEYS.groupBindings)).groupBindings;
  assert.deepEqual(bindings, { 50: "github.com" });

  // Two managed groups for the same host get merged into the larger one.
  const g50tabs = env.state.tabs.filter((tab) => tab.groupId === 50).length;
  assert.equal(g50tabs, 3);
  const d = env.addTab({ windowId: win.id, url: "https://github.com/d" });
  const e = env.addTab({ windowId: win.id, url: "https://github.com/e" });
  const duplicate = env.addGroup({
    id: 51,
    windowId: win.id,
    title: "github.com",
    color: "blue",
    tabIds: [d.id, e.id],
  });
  assert.ok(duplicate);
  env.state.storage.groupBindings = { 50: "github.com", 51: "github.com" };
  const result = await groupByDomain({ windowId: win.id });
  assert.equal(result.mergedGroups, 1);
  assert.equal(result.attachedTabs, 2);
  assert.equal(tabById(d.id).groupId, 50);
  assert.equal(tabById(e.id).groupId, 50);
  const groups = await chrome.tabGroups.query({ windowId: win.id });
  assert.equal(groups.length, 1);
  bindings = (await chrome.storage.local.get(KEYS.groupBindings)).groupBindings;
  assert.deepEqual(bindings, { 50: "github.com" });
});

test("detachIfHostChanged only detaches tabs in auto-managed groups", async () => {
  const win = env.addWindow();
  env.addTab({ windowId: win.id, url: "https://github.com/a" });
  env.addTab({ windowId: win.id, url: "https://github.com/b" });
  await groupByDomain({ windowId: win.id });
  const [group] = await chrome.tabGroups.query({ windowId: win.id });
  const managedTab = env.state.tabs.find((tab) => tab.groupId === group.id);

  // Same host after navigation: keep the tab in its group.
  const sameHost = await detachIfHostChanged({
    id: managedTab.id,
    url: "https://github.com/other/page",
    groupId: group.id,
  });
  assert.equal(sameHost, false);
  assert.equal(tabById(managedTab.id).groupId, group.id);

  // Different host: detach from the managed group.
  const detached = await detachIfHostChanged({
    id: managedTab.id,
    url: "https://google.com/search",
    groupId: group.id,
  });
  assert.equal(detached, true);
  assert.equal(tabById(managedTab.id).groupId, -1);

  // Custom groups are never detached automatically.
  const customTab = env.addTab({ windowId: win.id, url: "https://notion.so/" });
  const custom = env.addGroup({ windowId: win.id, title: "Reading", tabIds: [customTab.id] });
  const customResult = await detachIfHostChanged({
    id: customTab.id,
    url: "https://example.org/",
    groupId: custom.id,
  });
  assert.equal(customResult, false);
  assert.equal(tabById(customTab.id).groupId, custom.id);
});

test("createCustomGroup skips pinned tabs, rejects invalid selections, and leaves managed bindings alone", async () => {
  const win = env.addWindow();
  const a = env.addTab({ windowId: win.id, url: "https://a.com/" });
  const b = env.addTab({ windowId: win.id, url: "https://b.com/" });
  const pinned = env.addTab({ windowId: win.id, url: "https://pinned.com/", pinned: true });

  const created = await createCustomGroup({
    tabIds: [a.id, b.id, pinned.id],
    name: "  My Group  ",
    color: "green",
  });
  assert.equal(created.tabCount, 2);
  assert.equal(created.name, "My Group");
  assert.equal(created.color, "green");
  assert.equal(tabById(a.id).groupId, created.groupId);
  assert.equal(tabById(b.id).groupId, created.groupId);
  assert.equal(tabById(pinned.id).groupId, -1);
  const group = (await chrome.tabGroups.query({ windowId: win.id })).find(
    (entry) => entry.id === created.groupId,
  );
  assert.equal(group.title, "My Group");
  assert.equal(group.color, "green");
  const bindings = (await chrome.storage.local.get(KEYS.groupBindings)).groupBindings;
  assert.equal(bindings?.[created.groupId], undefined);

  await assert.rejects(createCustomGroup({ tabIds: [pinned.id], name: "Nope" }), /no_groupable_tabs/);
  await assert.rejects(createCustomGroup({ tabIds: [], name: "Nope" }), /no_tabs/);

  const win2 = env.addWindow();
  const other = env.addTab({ windowId: win2.id, url: "https://c.com/" });
  await assert.rejects(createCustomGroup({ tabIds: [a.id, other.id], name: "Mixed" }), /mixed_windows/);
});

test("ungroupAllTabs ungroups every grouped tab and prunes bindings", async () => {
  const win = env.addWindow();
  env.addTab({ windowId: win.id, url: "https://github.com/a" });
  env.addTab({ windowId: win.id, url: "https://github.com/b" });
  await groupByDomain({ windowId: win.id });
  const customTab = env.addTab({ windowId: win.id, url: "https://notion.so/" });
  env.addGroup({ windowId: win.id, title: "Mine", tabIds: [customTab.id] });
  assert.equal(env.state.tabs.filter((tab) => tab.groupId !== -1).length, 3);

  const result = await ungroupAllTabs({ windowId: win.id });
  assert.equal(result.ungrouped, 3);
  assert.equal(env.state.tabs.every((tab) => tab.groupId === -1), true);
  assert.equal((await chrome.tabGroups.query({ windowId: win.id })).length, 0);
  const bindings = (await chrome.storage.local.get(KEYS.groupBindings)).groupBindings;
  assert.deepEqual(bindings, {});

  const empty = await ungroupAllTabs({ windowId: win.id });
  assert.equal(empty.ungrouped, 0);
});
