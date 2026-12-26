import { LIMITS, isWebUrl, sanitizeSettings } from "./core.js";
import {
  KEYS,
  getSettings,
  readList,
  safeSet,
  setSettingsCache,
  withLock,
} from "./store.js";

export const BACKUP_FORMAT = "tab-manager-backup";
export const BACKUP_VERSION = 1;

function cleanTabs(tabs) {
  const entries = [];
  for (const tab of Array.isArray(tabs) ? tabs : []) {
    if (!tab || typeof tab.url !== "string" || !isWebUrl(tab.url)) continue;
    if (tab.url.length > LIMITS.maxUrlLength) continue;
    entries.push({
      title: String(tab.title || "").slice(0, LIMITS.maxTitleLength),
      url: tab.url,
      pinned: Boolean(tab.pinned),
    });
    if (entries.length >= 500) break;
  }
  return entries;
}

function cleanSavedList(list, max) {
  const result = [];
  const usedIds = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== "object") continue;
    const tabs = cleanTabs(item.tabs);
    if (!tabs.length) continue;
    const createdAt = Number(item.createdAt);
    let id =
      typeof item.id === "string" && item.id.trim()
        ? item.id.trim().slice(0, 80)
        : crypto.randomUUID();
    if (usedIds.has(id)) id = crypto.randomUUID();
    usedIds.add(id);
    result.push({
      id,
      createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
      ...(typeof item.source === "string" ? { source: item.source.slice(0, 40) } : {}),
      tabs,
    });
    if (result.length >= max) break;
  }
  return result;
}

export async function exportData() {
  const [settings, snapshots, archives] = await Promise.all([
    getSettings(),
    readList(KEYS.snapshots),
    readList(KEYS.archives),
  ]);
  return {
    data: {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: Date.now(),
      app: "tab-manager",
      settings,
      snapshots,
      archives,
    },
  };
}

export async function importData(input) {
  const raw = input && typeof input === "object" ? input : null;
  if (!raw || raw.format !== BACKUP_FORMAT || raw.version !== BACKUP_VERSION) {
    throw new Error("invalid_backup");
  }
  return withLock(async () => {
    const current = await getSettings();
    // Syncing is a device preference; importing a backup must not toggle it.
    const settings = sanitizeSettings(
      { ...(raw.settings && typeof raw.settings === "object" ? raw.settings : {}) },
      { ...current, syncSettings: current.syncSettings },
    );
    settings.syncSettings = current.syncSettings;
    const snapshots = cleanSavedList(raw.snapshots, LIMITS.maxSnapshots);
    const archives = cleanSavedList(raw.archives, LIMITS.maxArchives);
    await safeSet({
      [KEYS.settings]: settings,
      [KEYS.snapshots]: snapshots,
      [KEYS.archives]: archives,
    });
    setSettingsCache(settings);
    return {
      settings,
      snapshots: snapshots.length,
      archives: archives.length,
    };
  });
}
