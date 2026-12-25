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
  setSettingsCache(env.state.storage.settings);
  env.state.sidePanelBehavior = null;
  env.state.openedPanels = [];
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

  // A fresh install writes defaults rather than leaving storage empty.
  reset();
  delete env.state.storage.settings;
  await Promise.all(env.events.installed._emit({ reason: "install" }));
  assert.deepEqual(env.state.storage.settings, { ...DEFAULT_SETTINGS });
  assert.equal(env.state.alarms.has("tab-manager-scan"), false);
});
