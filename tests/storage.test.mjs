import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";

import { createFakeChrome } from "./helpers/fake-chrome.mjs";
import { DEFAULT_SETTINGS } from "../lib/core.js";
import {
  KEYS,
  prependCapped,
  prependCappedRaw,
  safeSet,
  setSettingsCache,
  updateSettings,
} from "../lib/store.js";

let env;

beforeEach(() => {
  env = createFakeChrome();
  globalThis.chrome = env.chrome;
  env.state.storage.settings = { ...DEFAULT_SETTINGS };
  setSettingsCache({ ...DEFAULT_SETTINGS });
});

function failLocalSet(message = "QUOTA_BYTES quota exceeded", failures = Infinity) {
  const original = chrome.storage.local.set;
  let calls = 0;
  chrome.storage.local.set = async (items) => {
    calls += 1;
    if (calls <= failures) throw new Error(message);
    return original(items);
  };
  return {
    calls: () => calls,
    restore: () => {
      chrome.storage.local.set = original;
    },
  };
}

test("safeSet converts quota failures into a storage_full error", async () => {
  const fault = failLocalSet();
  try {
    await assert.rejects(safeSet({ [KEYS.snapshots]: [] }), (err) => {
      assert.equal(err.code, "storage_full");
      return true;
    });
    await assert.rejects(updateSettings({ theme: "dark" }), (err) => {
      assert.equal(err.code, "storage_full");
      return true;
    });
    assert.equal(env.state.storage.settings.theme, "system");
  } finally {
    fault.restore();
  }
});

test("safeSet leaves non-quota errors untouched", async () => {
  const fault = failLocalSet("disk I/O failure");
  try {
    await assert.rejects(safeSet({ a: 1 }), /disk I\/O failure/);
  } finally {
    fault.restore();
  }
});

test("prependCappedRaw drops the oldest entries one by one until the write fits", async () => {
  env.state.storage[KEYS.snapshots] = [
    { id: "old-1", createdAt: 3, tabs: [] },
    { id: "old-2", createdAt: 2, tabs: [] },
    { id: "old-3", createdAt: 1, tabs: [] },
  ];
  const original = chrome.storage.local.set;
  let calls = 0;
  const attempts = [];
  chrome.storage.local.set = async (items) => {
    calls += 1;
    attempts.push(items[KEYS.snapshots].map((entry) => entry.id));
    if (calls <= 2) throw new Error("QUOTA_BYTES quota exceeded");
    return original(items);
  };
  try {
    const next = await prependCappedRaw(KEYS.snapshots, { id: "new", createdAt: 4, tabs: [] }, 10);
    assert.deepEqual(next.map((entry) => entry.id), ["new", "old-1"]);
    assert.deepEqual(attempts, [
      ["new", "old-1", "old-2", "old-3"],
      ["new", "old-1", "old-2"],
      ["new", "old-1"],
    ]);
    const stored = await chrome.storage.local.get(KEYS.snapshots);
    assert.deepEqual(stored.snapshots.map((entry) => entry.id), ["new", "old-1"]);
  } finally {
    chrome.storage.local.set = original;
  }
});

test("prependCappedRaw reports storage_full when a single entry cannot fit and keeps old data", async () => {
  env.state.storage[KEYS.snapshots] = [{ id: "old", createdAt: 1, tabs: [] }];
  const fault = failLocalSet();
  try {
    await assert.rejects(
      prependCapped(KEYS.snapshots, { id: "huge", createdAt: 2, tabs: [] }, 10),
      (err) => {
        assert.equal(err.code, "storage_full");
        return true;
      },
    );
    assert.ok(fault.calls() >= 2);
  } finally {
    fault.restore();
  }
  const stored = await chrome.storage.local.get(KEYS.snapshots);
  assert.deepEqual(stored.snapshots.map((entry) => entry.id), ["old"]);
});
