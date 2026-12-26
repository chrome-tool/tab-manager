// Pure helpers shared by the background service worker, extension pages and tests.
// Keep this file free of chrome.* calls so it can be imported in Node for unit tests.

export const DEFAULT_SETTINGS = Object.freeze({
  autoSuspend: false,
  idleMinutes: 20,
  autoGroup: true,
  includePinned: false,
  whitelist: [],
  autoArchive: false,
  archiveIdleMinutes: 60,
  language: "system",
  theme: "system",
  syncSettings: false,
});

export const LANGUAGES = ["system", "en", "zh_CN", "ja", "es", "ko", "fr"];
export const THEMES = ["system", "light", "dark"];

export const GROUP_COLORS = [
  "grey",
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
];

// Chrome tab group colours, approximated for extension UI surfaces.
export const GROUP_COLOR_HEX = {
  grey: "#5f6368",
  blue: "#1a73e8",
  red: "#d93025",
  yellow: "#f9ab00",
  green: "#1e8e3e",
  pink: "#d01884",
  purple: "#9334e6",
  cyan: "#007b83",
  orange: "#fa903e",
};

export const LIMITS = Object.freeze({
  minMinutes: 1,
  maxMinutes: 1440,
  maxSnapshots: 50,
  maxArchives: 30,
  maxNameLength: 40,
  maxTitleLength: 300,
  maxUrlLength: 8192,
  maxRestoreTabs: 200,
});

export function isWebUrl(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

export function getHost(url) {
  if (!isWebUrl(url)) return "";
  try {
    return new URL(url).hostname
      .toLowerCase()
      .replace(/^www\./, "")
      .replace(/\.$/, "");
  } catch {
    return "";
  }
}

// Second-level labels that commonly appear under country-code TLDs, e.g. com.cn, co.uk.
const SECOND_LEVEL_LABEL =
  /^(?:com|co|net|org|gov|gob|edu|ac|or|ne|go|mil|gouv|idv|nom|sch|info|biz|nic|web)\.[a-z]{2}$/;

// Subset of the Public Suffix List for shared hosting platforms where a naive
// eTLD+1 heuristic would merge unrelated sites (alice.github.io vs bob.github.io).
const MULTI_LABEL_SUFFIXES = new Set([
  "github.io",
  "githubusercontent.com",
  "gitlab.io",
  "bitbucket.io",
  "vercel.app",
  "netlify.app",
  "herokuapp.com",
  "appspot.com",
  "cloudfront.net",
  "pages.dev",
  "workers.dev",
  "blogspot.com",
  "blogspot.co.uk",
  "wordpress.com",
  "tumblr.com",
  "neocities.org",
  "azurewebsites.net",
  "firebaseapp.com",
  "web.app",
  "glitch.me",
  "repl.co",
  "onrender.com",
  "fly.dev",
  "railway.app",
  "now.sh",
  "surge.sh",
  "readthedocs.io",
  "readthedocs.org",
  "sourceforge.io",
  "notion.site",
  "webflow.io",
  "squarespace.com",
  "wixsite.com",
  "translate.goog",
]);

/**
 * Returns the "site" used for grouping: eTLD+1 for normal domains, the host for
 * IPs/localhost. Uses a built-in suffix subset covering common ccTLD
 * second-level patterns and shared hosting platforms instead of a full PSL.
 */
export function getGroupHost(url) {
  const host = getHost(url);
  if (!host) return "";
  if (host.includes(":") || host.startsWith("[")) return host;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return host;

  const parts = host.split(".");
  if (parts.length <= 2) return host;

  for (let labels = Math.min(4, parts.length - 1); labels >= 2; labels -= 1) {
    const suffix = parts.slice(-labels).join(".");
    if (MULTI_LABEL_SUFFIXES.has(suffix)) {
      return parts.slice(-(labels + 1)).join(".");
    }
  }

  const lastTwo = parts.slice(-2).join(".");
  if (SECOND_LEVEL_LABEL.test(lastTwo)) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

function isValidHost(host) {
  if (!host || host.length > 253) return false;
  if (host.includes("..") || host.startsWith(".") || host.startsWith("-") || host.endsWith("-")) {
    return false;
  }
  return host.split(".").every((label) => /^[a-z0-9-]{1,63}$/.test(label));
}

/**
 * Normalises user input for the whitelist: accepts domains, URLs, and values with
 * a leading "www."; returns "" when the value is not a valid hostname.
 */
export function normalizeDomain(value) {
  if (typeof value !== "string") return "";
  const raw = value.trim().toLowerCase();
  if (!raw) return "";
  // Only plain domains/URLs; other schemes (chrome://, file://) are not valid entries.
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//.test(raw);
  if (hasScheme && !/^https?:\/\//.test(raw)) return "";
  try {
    const url = new URL(hasScheme ? raw : `https://${raw}`);
    let host = url.hostname.toLowerCase().replace(/\.$/, "");
    // URL keeps IPv6 hosts bracketed, which is also what getHost returns.
    if (host.startsWith("[") && host.endsWith("]")) {
      return host;
    }
    host = host.replace(/^www\./, "");
    // URL turns bare numbers like "42" into "0.0.0.42"; require an explicit dot
    // (or localhost) so only real hostnames get through.
    const rawHostPart = raw.replace(/^https?:\/\//, "").split(/[/?#:]/)[0];
    if (!rawHostPart.includes(".") && host !== "localhost") return "";
    return isValidHost(host) ? host : "";
  } catch {
    return "";
  }
}

/**
 * Canonical form of an http(s) URL for duplicate detection: lower-cased host,
 * no hash, tracking query parameters removed, remaining params sorted.
 */
export function normalizeUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  parsed.hash = "";
  const tracking = [];
  for (const key of parsed.searchParams.keys()) {
    if (/^(utm_.*|gclid|fbclid|msclkid|mc_cid|mc_eid|igshid|yclid|_hsenc|_hsmi)$/i.test(key)) {
      tracking.push(key);
    }
  }
  for (const key of tracking) parsed.searchParams.delete(key);
  parsed.searchParams.sort();
  return parsed.toString();
}

export function isWhitelisted(host, whitelist) {
  const target = String(host || "").toLowerCase();
  if (!target) return false;
  for (const entry of Array.isArray(whitelist) ? whitelist : []) {
    const domain = String(entry || "").toLowerCase();
    if (!domain) continue;
    if (target === domain || target.endsWith(`.${domain}`)) return true;
  }
  return false;
}

export function matchesIdleThreshold(tab, minutes, now = Date.now()) {
  if (!Number.isFinite(tab?.lastAccessed)) return false;
  return now - tab.lastAccessed >= minutes * 60_000;
}

/** Shared eligibility rules for suspend / archive (active, whitelist, pinned, scheme). */
export function isEligibleForCleanup(tab, settings) {
  if (!tab || !Number.isInteger(tab.id)) return false;
  if (!isWebUrl(tab.url)) return false;
  if (tab.active) return false;
  if (tab.pinned && !settings?.includePinned) return false;
  if (isWhitelisted(getHost(tab.url), settings?.whitelist)) return false;
  return true;
}

export function selectIdleTabIds(tabs, settings, minutes, now = Date.now(), options = {}) {
  const { skipDiscarded = false } = options;
  const ids = [];
  for (const tab of tabs || []) {
    if (skipDiscarded && tab.discarded) continue;
    if (!isEligibleForCleanup(tab, settings)) continue;
    if (!matchesIdleThreshold(tab, minutes, now)) continue;
    ids.push(tab.id);
  }
  return ids;
}

/**
 * Returns the ids of duplicate tabs to close. In each URL group the active tab is
 * kept, otherwise a pinned tab, otherwise the first tab. Whitelisted hosts are
 * never closed, and pinned tabs are only closed when `options.includePinned` is on.
 */
export function planDedupe(tabs, options = {}) {
  const includePinned = Boolean(options.includePinned);
  const whitelist = Array.isArray(options.whitelist) ? options.whitelist : [];
  const byUrl = new Map();
  for (const tab of tabs || []) {
    if (!isWebUrl(tab.url) || !Number.isInteger(tab.id)) continue;
    const key = normalizeUrl(tab.url);
    if (!key) continue;
    if (!byUrl.has(key)) byUrl.set(key, []);
    byUrl.get(key).push(tab);
  }
  const closeIds = [];
  for (const group of byUrl.values()) {
    if (group.length < 2) continue;
    const keep =
      group.find((tab) => tab.active) || group.find((tab) => tab.pinned) || group[0];
    for (const tab of group) {
      if (tab.id === keep.id) continue;
      if (tab.pinned && !includePinned) continue;
      if (isWhitelisted(getHost(tab.url), whitelist)) continue;
      closeIds.push(tab.id);
    }
  }
  return closeIds;
}

/** Ranks search results: title prefix, title contains, host prefix, host contains, URL contains. */
export function filterAndRankTabs(tabs, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [...(tabs || [])];

  const ranked = [];
  let index = 0;
  for (const tab of tabs || []) {
    const title = String(tab.title || "").toLowerCase();
    const host = getHost(tab.url).toLowerCase();
    const url = String(tab.url || "").toLowerCase();
    let score = -1;
    if (title.startsWith(q)) score = 0;
    else if (title.includes(q)) score = 1;
    else if (host.startsWith(q)) score = 2;
    else if (host.includes(q)) score = 3;
    else if (url.includes(q)) score = 4;
    if (score >= 0) ranked.push({ tab, score, index });
    index += 1;
  }
  ranked.sort((a, b) => a.score - b.score || a.index - b.index);
  return ranked.map((item) => item.tab);
}

export function clampMinutes(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(LIMITS.maxMinutes, Math.max(LIMITS.minMinutes, Math.round(n)));
}

/**
 * Produces a clean settings object containing only known keys with validated values.
 * Accepts the legacy `groupPinned` key as an alias for `includePinned`.
 */
export function sanitizeSettings(patch, current = DEFAULT_SETTINGS) {
  const source = patch && typeof patch === "object" ? patch : {};
  const rawCurrent = current && typeof current === "object" ? current : {};
  const cur = { ...DEFAULT_SETTINGS, ...rawCurrent };
  // Legacy settings stored `groupPinned`; treat it as `includePinned` when present.
  const baseIncludePinned =
    "includePinned" in rawCurrent
      ? Boolean(rawCurrent.includePinned)
      : "groupPinned" in rawCurrent
        ? Boolean(rawCurrent.groupPinned)
        : DEFAULT_SETTINGS.includePinned;
  const next = {
    autoSuspend: Boolean(cur.autoSuspend),
    idleMinutes: clampMinutes(cur.idleMinutes, DEFAULT_SETTINGS.idleMinutes),
    autoGroup: Boolean(cur.autoGroup),
    includePinned: baseIncludePinned,
    whitelist: [...(Array.isArray(cur.whitelist) ? cur.whitelist : [])],
    autoArchive: Boolean(cur.autoArchive),
    archiveIdleMinutes: clampMinutes(cur.archiveIdleMinutes, DEFAULT_SETTINGS.archiveIdleMinutes),
    language: LANGUAGES.includes(cur.language) ? cur.language : DEFAULT_SETTINGS.language,
    theme: THEMES.includes(cur.theme) ? cur.theme : DEFAULT_SETTINGS.theme,
    syncSettings: Boolean(cur.syncSettings),
  };

  if ("autoSuspend" in source) next.autoSuspend = Boolean(source.autoSuspend);
  if ("autoGroup" in source) next.autoGroup = Boolean(source.autoGroup);
  if ("autoArchive" in source) next.autoArchive = Boolean(source.autoArchive);
  if ("includePinned" in source) next.includePinned = Boolean(source.includePinned);
  else if ("groupPinned" in source) next.includePinned = Boolean(source.groupPinned);
  if ("syncSettings" in source) next.syncSettings = Boolean(source.syncSettings);
  if ("idleMinutes" in source) next.idleMinutes = clampMinutes(source.idleMinutes, next.idleMinutes);
  if ("archiveIdleMinutes" in source) {
    next.archiveIdleMinutes = clampMinutes(source.archiveIdleMinutes, next.archiveIdleMinutes);
  }
  if ("language" in source && LANGUAGES.includes(source.language)) {
    next.language = source.language;
  }
  if ("theme" in source && THEMES.includes(source.theme)) {
    next.theme = source.theme;
  }
  if ("whitelist" in source && Array.isArray(source.whitelist)) {
    const seen = new Set();
    for (const entry of source.whitelist) {
      const domain = normalizeDomain(entry);
      if (domain) seen.add(domain);
    }
    next.whitelist = [...seen];
  } else {
    const seen = new Set();
    for (const entry of next.whitelist) {
      const domain = normalizeDomain(entry);
      if (domain) seen.add(domain);
    }
    next.whitelist = [...seen];
  }
  return next;
}

export function colorForHost(host) {
  const value = String(host || "");
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  return GROUP_COLORS[hash % GROUP_COLORS.length];
}
