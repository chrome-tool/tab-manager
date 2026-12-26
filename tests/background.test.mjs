import test from "node:test";
import assert from "node:assert/strict";

import { createFakeChrome, sendMessageToBackground, waitFor } from "./helpers/fake-chrome.mjs";
import { DEFAULT_SETTINGS } from "../lib/core.js";
import { setSettingsCache } from "../lib/store.js";

const env = createFakeChrome();
globalThis.chrome = env.chrome;
await import("../background.js");

const listeners = env.events.message._listeners;
assert.equal(listeners.length, 1, "background should register exactly one message listener");

function send(message) {
  return sendMessageToBackground(listeners[0], message);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function reset() {
  env.state.windows = [];
  env.state.tabs = [];
  env.state.groups = [];
  env.state.alarms.clear();
  env.state.storage = { settings: { ...DEFAULT_SETTINGS, autoGroup: false } };
  env.state.syncStorage = {};
  env.state.contextMenus = [];
  setSettingsCache(env.state.storage.settings);
  env.state.sidePanelBehavior = null;
  env.state.openedPanels = [];
  // Let the background module know synced settings disappeared with the reset.
  env.events.storageChanged._emit({ settings: { oldValue: {}, newValue: undefined } }, "sync");
}

function minutesAgo(minutes) {
  return Date.now() - minutes * 60_000;
}

test("unknown messages are rejected and get_state returns a clean snapshot", async () => {
  reset();
  const unknown = await send({ type: "nope" });
  assert.deepEqual(unknown, { ok: false, error: "unknown_message" });

  const state = await send({ type: "get_state" });
  assert.equal(state.ok, true);
  assert.deepEqual(state.settings, { ...DEFAULT_SETTINGS, autoGroup: false });
  assert.deepEqual(state.snapshots, []);
  assert.deepEqual(state.archives, []);
  assert.deepEqual(state.runtime, { nextScanAt: null, lastScan: null });
});

test("set_settings sanitises input, manages the scan alarm and reports validation errors", async () => {
  reset();
  const res = await send({
    type: "set_settings",
    payload: {
      autoSuspend: true,
      idleMinutes: 5,
      includePinned: true,
      theme: "dark",
      whitelist: ["https://www.Example.com/path", "example.com", "bad domain", 42],
      bogus: "ignored",
    },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.settings, {
    ...DEFAULT_SETTINGS,
    autoGroup: false,
    autoSuspend: true,
    idleMinutes: 5,
    includePinned: true,
    theme: "dark",
    whitelist: ["example.com"],
  });
  assert.equal("bogus" in res.settings, false);
  assert.equal(env.state.alarms.has("tab-manager-scan"), true);

  const state = await send({ type: "get_state" });
  assert.ok(state.runtime.nextScanAt > Date.now());

  // Legacy groupPinned patches migrate to includePinned.
  const legacy = await send({ type: "set_settings", payload: { groupPinned: false } });
  assert.equal(legacy.settings.includePinned, false);
  assert.equal("groupPinned" in legacy.settings, false);

  // Turning autoSuspend off clears the alarm because autoArchive is still off.
  const off = await send({ type: "set_settings", payload: { autoSuspend: false } });
  assert.equal(off.ok, true);
  assert.equal(env.state.alarms.has("tab-manager-scan"), false);

  // Auto archive alone is enough to need the scan alarm.
  const archive = await send({ type: "set_settings", payload: { autoArchive: true } });
  assert.equal(archive.ok, true);
  assert.equal(env.state.alarms.has("tab-manager-scan"), true);
});

test("scan alarm suspends idle tabs in all normal windows and records runtime stats", async () => {
  reset();
  const win = env.addWindow();
  const active = env.addTab({ windowId: win.id, url: "https://active.com/", active: true, lastAccessed: minutesAgo(90) });
  const idle = env.addTab({ windowId: win.id, url: "https://idle.com/", lastAccessed: minutesAgo(30) });
  const fresh = env.addTab({ windowId: win.id, url: "https://fresh.com/", lastAccessed: minutesAgo(5) });
  const pinned = env.addTab({ windowId: win.id, url: "https://pinned.com/", pinned: true, lastAccessed: minutesAgo(90) });
  assert.ok(active && pinned);

  await send({ type: "set_settings", payload: { autoSuspend: true, idleMinutes: 20 } });
  const before = Date.now();
  env.events.alarm._emit({ name: "tab-manager-scan" });
  const lastScan = await waitFor(async () => {
    const data = await chrome.storage.local.get("runtime");
    const scan = data.runtime?.lastScan;
    return scan && scan.timestamp >= before ? scan : null;
  });

  assert.equal(lastScan.scanned, 4);
  assert.equal(lastScan.suspended, 1);
  assert.equal(lastScan.archived, 0);
  const tabs = await chrome.tabs.query({ windowId: win.id });
  assert.equal(tabs.find((tab) => tab.id === idle.id).discarded, true);
  assert.equal(tabs.find((tab) => tab.id === fresh.id).discarded, false);
  assert.equal(tabs.find((tab) => tab.id === active.id).discarded, false);
  assert.equal(tabs.find((tab) => tab.id === pinned.id).discarded, false);
});

test("scan alarm archives idle tabs to Saved and removes them from the window", async () => {
  reset();
  const win = env.addWindow();
  const active = env.addTab({ windowId: win.id, url: "https://active.com/", active: true });
  const old = env.addTab({
    windowId: win.id,
    url: "https://old.com/page",
    title: "Old page",
    lastAccessed: minutesAgo(120),
  });
  const pinnedOld = env.addTab({
    windowId: win.id,
    url: "https://pinned.com/",
    pinned: true,
    lastAccessed: minutesAgo(120),
  });
  assert.ok(active && pinnedOld);

  await send({ type: "set_settings", payload: { autoArchive: true, archiveIdleMinutes: 60 } });
  const before = Date.now();
  env.events.alarm._emit({ name: "tab-manager-scan" });
  const lastScan = await waitFor(async () => {
    const data = await chrome.storage.local.get("runtime");
    const scan = data.runtime?.lastScan;
    return scan && scan.timestamp >= before ? scan : null;
  });

  assert.equal(lastScan.archived, 1);
  assert.equal(lastScan.suspended, 0);
  const remaining = await chrome.tabs.query({ windowId: win.id });
  assert.equal(remaining.some((tab) => tab.id === old.id), false);
  assert.equal(remaining.some((tab) => tab.id === pinnedOld.id), true);

  const state = await send({ type: "get_state" });
  assert.equal(state.archives.length, 1);
  assert.equal(state.archives[0].source, "auto");
  assert.deepEqual(state.archives[0].tabs, [
    { title: "Old page", url: "https://old.com/page", pinned: false },
  ]);
});

test("enabling autoGroup groups existing tabs and navigation moves managed tabs between groups", async () => {
  reset();
  const win = env.addWindow();
  const ghA = env.addTab({ windowId: win.id, url: "https://github.com/a", active: true });
  const ghB = env.addTab({ windowId: win.id, url: "https://gist.github.com/b" });
  const googleC = env.addTab({ windowId: win.id, url: "https://google.com/" });
  const googleD = env.addTab({ windowId: win.id, url: "https://mail.google.com/" });

  const enabled = await send({ type: "set_settings", payload: { autoGroup: true } });
  assert.equal(enabled.ok, true);

  const groups = await chrome.tabGroups.query({ windowId: win.id });
  const githubGroup = groups.find((group) => group.title === "github.com");
  const googleGroup = groups.find((group) => group.title === "google.com");
  assert.ok(githubGroup, "github group created");
  assert.ok(googleGroup, "google group created");
  const tabById = (id) => env.state.tabs.find((tab) => tab.id === id);
  assert.equal(tabById(ghA.id).groupId, githubGroup.id);
  assert.equal(tabById(ghB.id).groupId, githubGroup.id);
  assert.equal(tabById(googleC.id).groupId, googleGroup.id);
  assert.equal(tabById(googleD.id).groupId, googleGroup.id);

  // Navigating a member of the github group to google.com detaches it, then the
  // debounced auto-group pass re-attaches it to the existing google group.
  await chrome.tabs.update(ghB.id, { url: "https://google.com/search?q=tabs" });
  await waitFor(() => tabById(ghB.id).groupId === -1);
  await waitFor(() => tabById(ghB.id).groupId === googleGroup.id);
  assert.equal(tabById(ghA.id).groupId, githubGroup.id);
  const after = await chrome.tabGroups.query({ windowId: win.id });
  assert.equal(after.find((group) => group.id === githubGroup.id).title, "github.com");

  // Let the debounced auto-group timer triggered by group changes settle.
  await sleep(700);
});

test("onInstalled migrates legacy settings, enables the side panel action and creates the alarm", async () => {
  reset();
  env.state.storage.settings = {
    groupPinned: true,
    idleMinutes: 99999,
    autoSuspend: true,
    whitelist: ["https://www.Example.com/path"],
  };
  await Promise.all(env.events.installed._emit({ reason: "update" }));

  const stored = env.state.storage.settings;
  assert.equal(stored.includePinned, true);
  assert.equal("groupPinned" in stored, false);
  assert.equal(stored.idleMinutes, 1440);
  assert.equal(stored.autoGroup, true);
  assert.deepEqual(stored.whitelist, ["example.com"]);
  assert.deepEqual(env.state.sidePanelBehavior, { openPanelOnActionClick: true });
  assert.equal(env.state.alarms.has("tab-manager-scan"), true);
  assert.deepEqual(
    env.state.contextMenus.map((menu) => menu.id),
    ["tm-root", "tm-archive-tab", "tm-suspend-tab", "tm-never-touch", "tm-separator", "tm-save-snapshot"],
  );
  assert.equal(env.state.contextMenus[0].title, "menuRoot");
  assert.equal(env.state.contextMenus[1].parentId, "tm-root");
  assert.equal(env.state.contextMenus[1].title, "menuArchiveTab");

  // A fresh install writes defaults rather than leaving storage empty.
  reset();
  delete env.state.storage.settings;
  await Promise.all(env.events.installed._emit({ reason: "install" }));
  assert.deepEqual(env.state.storage.settings, { ...DEFAULT_SETTINGS });
  assert.equal(env.state.alarms.has("tab-manager-scan"), false);
});

test("onStartup creates menus, groups tabs and runs an immediate scan when automation is enabled", async () => {
  reset();
  env.state.storage.settings = {
    ...DEFAULT_SETTINGS,
    autoGroup: true,
    autoSuspend: true,
    idleMinutes: 20,
    autoArchive: false,
  };
  setSettingsCache(env.state.storage.settings);
  const win = env.addWindow();
  const ghA = env.addTab({ windowId: win.id, url: "https://github.com/a", title: "GitHub A" });
  const ghB = env.addTab({ windowId: win.id, url: "https://gist.github.com/b", title: "Gist B" });
  const idle = env.addTab({
    windowId: win.id,
    url: "https://idle.com/",
    title: "Idle",
    lastAccessed: minutesAgo(90),
  });
  env.addTab({ windowId: win.id, url: "https://fresh.com/", title: "Fresh", lastAccessed: minutesAgo(5) });

  env.events.startup._emit();
  await waitFor(async () => {
    const groups = await chrome.tabGroups.query({ windowId: win.id });
    const data = await chrome.storage.local.get("runtime");
    return groups.some((group) => group.title === "github.com") && Boolean(data.runtime?.lastScan);
  });

  const groups = await chrome.tabGroups.query({ windowId: win.id });
  const githubGroup = groups.find((group) => group.title === "github.com");
  assert.ok(githubGroup);
  assert.equal(env.state.tabs.find((tab) => tab.id === ghA.id).groupId, githubGroup.id);
  assert.equal(env.state.tabs.find((tab) => tab.id === ghB.id).groupId, githubGroup.id);
  assert.equal(env.state.tabs.find((tab) => tab.id === idle.id).discarded, true);
  const runtime = (await chrome.storage.local.get("runtime")).runtime;
  assert.equal(runtime.lastScan.scanned, 4);
  assert.equal(runtime.lastScan.suspended, 1);
  assert.equal(runtime.lastScan.archived, 0);
  assert.ok(env.state.contextMenus.some((menu) => menu.id === "tm-root"));
  assert.ok(env.state.contextMenus.some((menu) => menu.id === "tm-save-snapshot"));
});

test("context menu actions archive, suspend, whitelist and save a snapshot", async () => {
  reset();
  const win = env.addWindow();
  const active = env.addTab({
    windowId: win.id,
    url: "https://active.com/page",
    title: "Active",
    active: true,
    lastAccessed: minutesAgo(120),
  });
  const idle = env.addTab({
    windowId: win.id,
    url: "https://idle.com/",
    title: "Idle",
    lastAccessed: minutesAgo(120),
  });
  const site = env.addTab({ windowId: win.id, url: "https://sub.keepme.com/x", title: "Site" });

  // Suspend this tab: inactive only.
  env.events.contextMenuClicked._emit(
    { menuItemId: "tm-suspend-tab" },
    await chrome.tabs.get(idle.id),
  );
  await waitFor(() => env.state.tabs.find((tab) => tab.id === idle.id)?.discarded === true);
  env.events.contextMenuClicked._emit(
    { menuItemId: "tm-suspend-tab" },
    await chrome.tabs.get(active.id),
  );
  await sleep(25);
  assert.equal(env.state.tabs.find((tab) => tab.id === active.id).discarded, false);
  // Clicking suspend on an already discarded tab is a harmless no-op.
  env.events.contextMenuClicked._emit(
    { menuItemId: "tm-suspend-tab" },
    await chrome.tabs.get(idle.id),
  );

  // Never touch this site: adds the host once.
  env.events.contextMenuClicked._emit(
    { menuItemId: "tm-never-touch" },
    await chrome.tabs.get(site.id),
  );
  await waitFor(() => env.state.storage.settings.whitelist.includes("sub.keepme.com"));
  env.events.contextMenuClicked._emit(
    { menuItemId: "tm-never-touch" },
    await chrome.tabs.get(site.id),
  );
  await sleep(25);
  assert.deepEqual(env.state.storage.settings.whitelist, ["sub.keepme.com"]);

  // Archive this tab: explicitly allows archiving the active tab.
  env.events.contextMenuClicked._emit(
    { menuItemId: "tm-archive-tab" },
    await chrome.tabs.get(active.id),
  );
  await waitFor(async () => {
    const data = await chrome.storage.local.get("archives");
    return data.archives?.length === 1;
  });
  assert.equal(env.state.tabs.some((tab) => tab.id === active.id), false);
  let stored = await chrome.storage.local.get("archives");
  assert.equal(stored.archives[0].source, "context");
  assert.deepEqual(stored.archives[0].tabs, [
    { title: "Active", url: "https://active.com/page", pinned: false },
  ]);

  // Save window snapshot from the tab context menu.
  env.events.contextMenuClicked._emit(
    { menuItemId: "tm-save-snapshot" },
    await chrome.tabs.get(site.id),
  );
  await waitFor(async () => {
    const data = await chrome.storage.local.get("snapshots");
    return data.snapshots?.length === 1;
  });
  stored = await chrome.storage.local.get("snapshots");
  assert.equal(stored.snapshots[0].tabs.length, 2);
  assert.equal(
    stored.snapshots[0].tabs.some((tab) => tab.url === "https://idle.com/"),
    true,
  );
});

test("keyboard commands open the side panel, save a snapshot and suspend idle tabs", async () => {
  reset();
  const win = env.addWindow({ focused: true });
  const active = env.addTab({
    windowId: win.id,
    url: "https://active.com/",
    title: "Active",
    active: true,
  });
  const idle = env.addTab({
    windowId: win.id,
    url: "https://idle.com/",
    title: "Idle",
    lastAccessed: minutesAgo(90),
  });

  env.events.command._emit("open-panel");
  await waitFor(() => env.state.openedPanels.length === 1);
  assert.deepEqual(env.state.openedPanels[0], { windowId: win.id });

  env.events.command._emit("save-snapshot");
  await waitFor(async () => {
    const data = await chrome.storage.local.get("snapshots");
    return data.snapshots?.length === 1;
  });
  const snap = (await chrome.storage.local.get("snapshots")).snapshots[0];
  assert.equal(snap.tabs.length, 2);

  env.events.command._emit("suspend-idle");
  await waitFor(() => env.state.tabs.find((tab) => tab.id === idle.id)?.discarded === true);
  assert.equal(env.state.tabs.find((tab) => tab.id === active.id).discarded, false);
});

test("export_data and import_data round-trip and import refreshes the scan alarm", async () => {
  reset();
  const win = env.addWindow();
  env.addTab({ windowId: win.id, url: "https://one.com/", title: "One" });
  const saved = await send({ type: "save_snapshot", windowId: win.id });
  assert.equal(saved.ok, true);

  const exported = await send({ type: "export_data" });
  assert.equal(exported.ok, true);
  assert.equal(exported.data.format, "tab-manager-backup");
  assert.equal(exported.data.version, 1);
  assert.equal(exported.data.snapshots.length, 1);
  assert.equal(env.state.alarms.has("tab-manager-scan"), false);

  const imported = await send({
    type: "import_data",
    data: {
      ...exported.data,
      settings: { ...exported.data.settings, theme: "dark", autoArchive: true, archiveIdleMinutes: 45 },
      snapshots: [],
      archives: [
        {
          id: "imported-archive",
          createdAt: 1,
          source: "selection",
          tabs: [{ title: "Imported", url: "https://imported.com/", pinned: false }],
        },
      ],
    },
  });
  assert.equal(imported.ok, true);
  assert.equal(imported.snapshots, 0);
  assert.equal(imported.archives, 1);
  assert.equal(imported.settings.theme, "dark");
  assert.equal(imported.settings.autoArchive, true);
  assert.equal(env.state.storage.settings.autoArchive, true);
  assert.equal(env.state.alarms.has("tab-manager-scan"), true);
  const stored = await chrome.storage.local.get(["snapshots", "archives"]);
  assert.deepEqual(stored.snapshots, []);
  assert.equal(stored.archives[0].id, "imported-archive");

  const invalid = await send({ type: "import_data", data: { format: "not-a-backup" } });
  assert.deepEqual(invalid, { ok: false, error: "invalid_backup" });
});

test("message router maps storage quota failures to storage_full without closing tabs", async () => {
  reset();
  const win = env.addWindow();
  const tab = env.addTab({ windowId: win.id, url: "https://example.com/", title: "Example" });
  const original = chrome.storage.local.set;
  chrome.storage.local.set = async () => {
    throw new Error("QUOTA_BYTES quota exceeded");
  };
  let result;
  try {
    result = await send({ type: "archive_tabs", tabIds: [tab.id] });
  } finally {
    chrome.storage.local.set = original;
  }
  assert.deepEqual(result, { ok: false, error: "storage_full" });
  assert.ok(env.state.tabs.some((entry) => entry.id === tab.id));
});

test("enabling settings sync pushes local settings and disabling stops pushes", async () => {
  reset();
  const enabled = await send({
    type: "set_settings",
    payload: { syncSettings: true, theme: "dark", idleMinutes: 37 },
  });
  assert.equal(enabled.ok, true);
  await waitFor(async () => {
    const data = await chrome.storage.sync.get("settings");
    return data.settings?.theme === "dark";
  });
  let synced = (await chrome.storage.sync.get("settings")).settings;
  assert.deepEqual(synced, enabled.settings);
  assert.equal(synced.syncSettings, true);

  await send({ type: "set_settings", payload: { theme: "light" } });
  await waitFor(async () => {
    const data = await chrome.storage.sync.get("settings");
    return data.settings?.theme === "light";
  });

  // Turning sync off leaves synced data alone; later local changes stay local.
  await send({ type: "set_settings", payload: { syncSettings: false } });
  synced = (await chrome.storage.sync.get("settings")).settings;
  assert.equal(synced.theme, "light");
  assert.equal(synced.syncSettings, true);
  await send({ type: "set_settings", payload: { theme: "system", idleMinutes: 12 } });
  await sleep(40);
  synced = (await chrome.storage.sync.get("settings")).settings;
  assert.equal(synced.theme, "light");
  assert.equal(synced.idleMinutes, 37);
  const local = (await chrome.storage.local.get("settings")).settings;
  assert.equal(local.theme, "system");
  assert.equal(local.syncSettings, false);
});

test("remote sync changes apply through updateSettings without being echoed back", async () => {
  reset();
  await send({
    type: "set_settings",
    payload: { syncSettings: true, theme: "dark", idleMinutes: 37, autoGroup: false },
  });
  await waitFor(async () => {
    const data = await chrome.storage.sync.get("settings");
    return data.settings?.theme === "dark";
  });
  const current = (await chrome.storage.sync.get("settings")).settings;
  const remote = {
    ...current,
    theme: "light",
    idleMinutes: 15,
    autoArchive: true,
    archiveIdleMinutes: 30,
  };

  let syncWrites = 0;
  const originalSyncSet = chrome.storage.sync.set;
  chrome.storage.sync.set = async (items) => {
    syncWrites += 1;
    return originalSyncSet(items);
  };
  try {
    // Simulate another device writing directly to synced storage.
    await originalSyncSet({ settings: remote });
    await waitFor(async () => {
      const data = await chrome.storage.local.get("settings");
      return (
        data.settings?.theme === "light" &&
        data.settings?.idleMinutes === 15 &&
        data.settings?.autoArchive === true &&
        env.state.alarms.has("tab-manager-scan")
      );
    });
    await sleep(40);
    assert.equal(syncWrites, 0, "applying remote settings must not write back to sync");
    const local = (await chrome.storage.local.get("settings")).settings;
    assert.equal(local.archiveIdleMinutes, 30);
    assert.equal(local.syncSettings, true);
    const synced = (await chrome.storage.sync.get("settings")).settings;
    assert.equal(synced.theme, "light");

    // A subsequent local change is still pushed.
    await send({ type: "set_settings", payload: { theme: "dark" } });
    await waitFor(() => syncWrites === 1);
    assert.equal((await chrome.storage.sync.get("settings")).settings.theme, "dark");
  } finally {
    chrome.storage.sync.set = originalSyncSet;
  }
});

test("sync events are ignored while sync is off and remote changes apply on startup", async () => {
  reset();
  await chrome.storage.sync.set({
    settings: { ...DEFAULT_SETTINGS, syncSettings: true, theme: "dark", idleMinutes: 4 },
  });
  await sleep(40);
  let local = (await chrome.storage.local.get("settings")).settings;
  assert.equal(local.syncSettings, false);
  assert.equal(local.theme, "system");
  assert.equal(local.idleMinutes, 20);

  // Now enable local sync, then simulate a browser startup with newer remote values.
  env.state.storage.settings = {
    ...DEFAULT_SETTINGS,
    syncSettings: true,
    autoGroup: false,
    theme: "dark",
    autoSuspend: false,
    autoArchive: false,
  };
  setSettingsCache(env.state.storage.settings);
  env.state.syncStorage.settings = {
    ...env.state.storage.settings,
    theme: "light",
    idleMinutes: 45,
    autoGroup: true,
  };
  const win = env.addWindow();
  env.addTab({ windowId: win.id, url: "https://github.com/a", title: "GH A" });
  env.addTab({ windowId: win.id, url: "https://gist.github.com/b", title: "GH B" });

  let syncWrites = 0;
  const originalSyncSet = chrome.storage.sync.set;
  chrome.storage.sync.set = async (items) => {
    syncWrites += 1;
    return originalSyncSet(items);
  };
  try {
    env.events.startup._emit();
    await waitFor(async () => {
      const data = await chrome.storage.local.get("settings");
      const groups = await chrome.tabGroups.query({ windowId: win.id });
      return (
        data.settings?.theme === "light" &&
        data.settings?.idleMinutes === 45 &&
        groups.some((group) => group.title === "github.com")
      );
    });
    await sleep(40);
    assert.equal(syncWrites, 0);
    local = (await chrome.storage.local.get("settings")).settings;
    assert.equal(local.autoGroup, true);
    assert.equal(local.syncSettings, true);
  } finally {
    chrome.storage.sync.set = originalSyncSet;
  }
});

test("a fresh install adopts remote synced settings when sync was enabled", async () => {
  reset();
  delete env.state.storage.settings;
  env.state.syncStorage.settings = {
    ...DEFAULT_SETTINGS,
    syncSettings: true,
    theme: "dark",
    idleMinutes: 25,
    autoGroup: false,
  };
  await Promise.all(env.events.installed._emit({ reason: "install" }));
  const stored = env.state.storage.settings;
  assert.equal(stored.syncSettings, true);
  assert.equal(stored.theme, "dark");
  assert.equal(stored.idleMinutes, 25);
  assert.equal(stored.autoGroup, false);
});
