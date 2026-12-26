import { DEFAULT_SETTINGS, LIMITS, sanitizeSettings } from "./core.js";

export const KEYS = Object.freeze({
  settings: "settings",
  snapshots: "snapshots",
  archives: "archives",
  runtime: "runtime",
  groupBindings: "groupBindings",
});

// Serialises read-modify-write cycles on chrome.storage.local so concurrent
// actions (auto scan + manual click) cannot lose snapshots or archives.
// Functions ending in `Raw` assume the caller already holds the lock.
let lockTail = Promise.resolve();

export function withLock(task) {
  const run = lockTail.then(task, task);
  lockTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function codedError(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

function isQuotaError(err) {
  return /quota/i.test(String(err?.message || err));
}

/**
 * Writes to chrome.storage.local and converts quota failures into a stable
 * `storage_full` error that the UI can explain.
 */
export async function safeSet(items) {
  try {
    await chrome.storage.local.set(items);
  } catch (err) {
    if (isQuotaError(err)) throw codedError("storage_full");
    throw err;
  }
}

let settingsCache = null;

export async function getSettings() {
  if (settingsCache) return settingsCache;
  const data = await chrome.storage.local.get(KEYS.settings);
  settingsCache = sanitizeSettings(data[KEYS.settings]);
  return settingsCache;
}

export function setSettingsCache(raw) {
  settingsCache = sanitizeSettings(raw);
  return settingsCache;
}

export async function updateSettings(patch) {
  return withLock(async () => {
    const current = await getSettings();
    const next = sanitizeSettings(patch, current);
    await safeSet({ [KEYS.settings]: next });
    settingsCache = next;
    return next;
  });
}

export async function readList(key) {
  const data = await chrome.storage.local.get(key);
  return Array.isArray(data[key]) ? data[key] : [];
}

/**
 * Prepends a capped entry to a list. When the browser storage quota is hit, the
 * oldest entries are dropped one by one until the write fits; if a single entry
 * is still too large, `storage_full` is thrown.
 */
export async function prependCappedRaw(key, item, max = LIMITS.maxSnapshots) {
  const list = await readList(key);
  let next = [item, ...list].slice(0, max);
  for (;;) {
    try {
      await safeSet({ [key]: next });
      return next;
    } catch (err) {
      if (err?.code !== "storage_full" || next.length <= 1) throw err;
      next = next.slice(0, next.length - 1);
    }
  }
}

export async function prependCapped(key, item, max = LIMITS.maxSnapshots) {
  return withLock(() => prependCappedRaw(key, item, max));
}

export async function removeItemRaw(key, id) {
  const list = await readList(key);
  const next = list.filter((entry) => entry?.id !== id);
  await safeSet({ [key]: next });
  return next;
}

export async function removeItem(key, id) {
  return withLock(() => removeItemRaw(key, id));
}

export async function updateRuntime(patch) {
  return withLock(async () => {
    const data = await chrome.storage.local.get(KEYS.runtime);
    const current =
      data[KEYS.runtime] && typeof data[KEYS.runtime] === "object" ? data[KEYS.runtime] : {};
    const next = { ...current, ...patch };
    await safeSet({ [KEYS.runtime]: next });
    return next;
  });
}

export { DEFAULT_SETTINGS };
