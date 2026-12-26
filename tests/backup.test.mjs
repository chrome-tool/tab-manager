import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";

import { createFakeChrome } from "./helpers/fake-chrome.mjs";
import { DEFAULT_SETTINGS, LIMITS } from "../lib/core.js";
import { KEYS, setSettingsCache, updateSettings } from "../lib/store.js";
import { BACKUP_FORMAT, BACKUP_VERSION, exportData, importData } from "../lib/backup.js";

let env;

beforeEach(() => {
  env = createFakeChrome();
  globalThis.chrome = env.chrome;
  env.state.storage.settings = { ...DEFAULT_SETTINGS };
  env.state.storage.snapshots = [];
  env.state.storage.archives = [];
  setSettingsCache({ ...DEFAULT_SETTINGS });
});

function tabEntry(index, overrides = {}) {
  return {
    title: `Tab ${index}`,
    url: `https://example.com/${index}`,
    pinned: false,
    ...overrides,
  };
}

test("exportData returns a versioned backup containing settings, snapshots and archives", async () => {
  await updateSettings({
    theme: "dark",
    idleMinutes: 35,
    whitelist: ["example.com"],
    autoArchive: true,
  });
  env.state.storage.snapshots = [
    { id: "s1", createdAt: 10, tabs: [tabEntry(1)] },
  ];
  env.state.storage.archives = [
    { id: "a1", createdAt: 20, source: "auto", tabs: [tabEntry(2)] },
  ];

  const startedAt = Date.now();
  const { data } = await exportData();
  assert.equal(data.format, BACKUP_FORMAT);
  assert.equal(data.version, BACKUP_VERSION);
  assert.equal(data.app, "tab-manager");
  assert.ok(data.exportedAt >= startedAt && data.exportedAt <= Date.now());
  assert.equal(data.settings.theme, "dark");
  assert.equal(data.settings.idleMinutes, 35);
  assert.deepEqual(data.settings.whitelist, ["example.com"]);
  assert.equal(data.snapshots.length, 1);
  assert.equal(data.snapshots[0].id, "s1");
  assert.equal(data.archives.length, 1);
  assert.equal(data.archives[0].source, "auto");
});

test("importData rejects data that is not a supported backup", async () => {
  await assert.rejects(importData(null), /invalid_backup/);
  await assert.rejects(importData("nope"), /invalid_backup/);
  await assert.rejects(importData({}), /invalid_backup/);
  await assert.rejects(importData({ format: "other", version: 1 }), /invalid_backup/);
  await assert.rejects(importData({ format: BACKUP_FORMAT, version: 2 }), /invalid_backup/);
  await assert.rejects(importData({ format: BACKUP_FORMAT }), /invalid_backup/);
});

test("importData sanitizes settings, cleans and caps lists, and replaces stored data", async () => {
  await updateSettings({ syncSettings: true, theme: "light", idleMinutes: 30 });
  const snapshots = [];
  for (let index = 0; index < LIMITS.maxSnapshots + 8; index += 1) {
    snapshots.push({
      id: index === 0 ? "dup" : index === 1 ? "dup" : `snap-${index}`,
      createdAt: index,
      tabs: [
        tabEntry(index, { title: `T${index} ` + "x".repeat(400) }),
        { title: "Internal", url: "chrome://settings" },
        { title: "Bad scheme", url: "javascript:alert(1)" },
        { title: "Missing url" },
      ],
    });
  }
  // Entries with no valid web tabs are dropped before the list cap applies.
  snapshots.unshift({ id: "empty", createdAt: 0, tabs: [{ url: "chrome://newtab" }] });
  const archives = [];
  for (let index = 0; index < LIMITS.maxArchives + 5; index += 1) {
    archives.push({
      id: `arch-${index}`,
      createdAt: index,
      source: "auto",
      tabs: [tabEntry(index)],
    });
  }

  const result = await importData({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: Date.now(),
    settings: {
      autoSuspend: 1,
      idleMinutes: 99999,
      autoGroup: false,
      autoArchive: true,
      archiveIdleMinutes: 0,
      includePinned: true,
      whitelist: ["https://www.Example.com/path", "example.com", "bad domain", "sub.test.org"],
      language: "ja",
      theme: "dark",
      syncSettings: true,
      unknownKey: "ignored",
    },
    snapshots,
    archives,
  });

  assert.equal(result.snapshots, LIMITS.maxSnapshots);
  assert.equal(result.archives, LIMITS.maxArchives);
  // syncSettings is a per-device preference and must not be toggled by import.
  assert.equal(result.settings.syncSettings, true);
  assert.equal(result.settings.autoSuspend, true);
  assert.equal(result.settings.idleMinutes, 1440);
  assert.equal(result.settings.autoGroup, false);
  assert.equal(result.settings.autoArchive, true);
  assert.equal(result.settings.archiveIdleMinutes, 1);
  assert.equal(result.settings.includePinned, true);
  assert.equal(result.settings.language, "ja");
  assert.equal(result.settings.theme, "dark");
  assert.equal("unknownKey" in result.settings, false);
  assert.deepEqual(result.settings.whitelist, ["example.com", "sub.test.org"]);

  const stored = await chrome.storage.local.get([KEYS.settings, KEYS.snapshots, KEYS.archives]);
  assert.deepEqual(stored.settings, result.settings);
  assert.equal(stored.snapshots.length, LIMITS.maxSnapshots);
  assert.equal(stored.snapshots[0].id, "dup");
  assert.notEqual(stored.snapshots[1].id, "dup");
  assert.ok(stored.snapshots.every((entry) => entry.id !== "empty"));
  assert.equal(stored.snapshots[0].tabs.length, 1);
  assert.equal(stored.snapshots[0].tabs[0].url, "https://example.com/0");
  assert.equal(stored.snapshots[0].tabs[0].title.length, LIMITS.maxTitleLength);
  assert.equal(stored.archives.length, LIMITS.maxArchives);
  assert.equal(stored.archives[0].id, "arch-0");
  assert.equal(stored.archives[0].source, "auto");

  // The settings cache is updated for subsequent actions.
  const [exported] = await Promise.all([exportData()]);
  assert.equal(exported.data.settings.theme, "dark");
  assert.equal(exported.data.snapshots.length, LIMITS.maxSnapshots);

  // An empty backup is still valid and clears saved lists without touching sync preference.
  const cleared = await importData({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    settings: {},
    snapshots: [],
    archives: [],
  });
  assert.equal(cleared.settings.syncSettings, true);
  assert.equal(cleared.settings.theme, "dark");
  assert.equal(cleared.snapshots, 0);
  assert.equal(cleared.archives, 0);
  const after = await chrome.storage.local.get([KEYS.snapshots, KEYS.archives]);
  assert.deepEqual(after.snapshots, []);
  assert.deepEqual(after.archives, []);
});

test("importData keeps syncSettings off when the device was not syncing", async () => {
  const result = await importData({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    settings: { syncSettings: true, theme: "dark" },
    snapshots: [],
    archives: [],
  });
  assert.equal(result.settings.syncSettings, false);
  assert.equal(env.state.storage.settings.syncSettings, false);
});

test("importData surfaces storage_full and leaves existing data intact", async () => {
  env.state.storage.snapshots = [{ id: "keep", createdAt: 1, tabs: [tabEntry(1)] }];
  const original = chrome.storage.local.set;
  chrome.storage.local.set = async () => {
    throw new Error("QUOTA_BYTES quota exceeded");
  };
  try {
    await assert.rejects(
      importData({
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        settings: { theme: "dark" },
        snapshots: [],
        archives: [],
      }),
      (err) => {
        assert.equal(err.code, "storage_full");
        return true;
      },
    );
  } finally {
    chrome.storage.local.set = original;
  }
  const stored = await chrome.storage.local.get([KEYS.settings, KEYS.snapshots]);
  assert.equal(stored.settings.theme, "system");
  assert.equal(stored.snapshots[0].id, "keep");
});
