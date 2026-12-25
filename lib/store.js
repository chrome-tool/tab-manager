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
    await chrome.storage.local.set({ [KEYS.settings]: next });
    settingsCache = next;
    return next;
  });
}

export async function readList(key) {
  const data = await chrome.storage.local.get(key);
  return Array.isArray(data[key]) ? data[key] : [];
}

export async function prependCappedRaw(key, item, max = LIMITS.maxSnapshots) {
  const list = await readList(key);
  const next = [item, ...list].slice(0, max);
  await chrome.storage.local.set({ [key]: next });
  return next;
}

export async function prependCapped(key, item, max = LIMITS.maxSnapshots) {
  return withLock(() => prependCappedRaw(key, item, max));
}

export async function removeItemRaw(key, id) {
  const list = await readList(key);
  const next = list.filter((entry) => entry?.id !== id);
  await chrome.storage.local.set({ [key]: next });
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
    await chrome.storage.local.set({ [KEYS.runtime]: next });
    return next;
  });
}

export { DEFAULT_SETTINGS };
