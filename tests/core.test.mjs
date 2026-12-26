import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SETTINGS,
  GROUP_COLORS,
  THEMES,
  clampMinutes,
  colorForHost,
  filterAndRankTabs,
  getGroupHost,
  getHost,
  isEligibleForCleanup,
  isWebUrl,
  isWhitelisted,
  matchesIdleThreshold,
  normalizeDomain,
  normalizeUrl,
  planDedupe,
  sanitizeSettings,
  selectIdleTabIds,
} from "../lib/core.js";

const NOW = 1_700_000_000_000;
const MIN = 60_000;

function tab(id, overrides = {}) {
  return {
    id,
    windowId: 1,
    index: id,
    url: `https://example.com/page-${id}`,
    title: `Page ${id}`,
    active: false,
    pinned: false,
    discarded: false,
    lastAccessed: NOW - 30 * MIN,
    ...overrides,
  };
}

test("isWebUrl only accepts http(s)", () => {
  assert.equal(isWebUrl("https://example.com"), true);
  assert.equal(isWebUrl("http://example.com"), true);
  assert.equal(isWebUrl("chrome://extensions"), false);
  assert.equal(isWebUrl("file:///C:/tmp/a.html"), false);
  assert.equal(isWebUrl("about:blank"), false);
  assert.equal(isWebUrl(undefined), false);
});

test("getHost strips www and lowercases", () => {
  assert.equal(getHost("https://WWW.Example.com/path?q=1"), "example.com");
  assert.equal(getHost("https://sub.example.com/"), "sub.example.com");
  assert.equal(getHost("not a url"), "");
});

test("getGroupHost maps subdomains to their registrable site", () => {
  assert.equal(getGroupHost("https://github.com/a"), "github.com");
  assert.equal(getGroupHost("https://gist.github.com/a"), "github.com");
  assert.equal(getGroupHost("https://www.bbc.co.uk/news"), "bbc.co.uk");
  assert.equal(getGroupHost("https://mail.google.com"), "google.com");
  assert.equal(getGroupHost("https://a.b.example.com.cn/x"), "example.com.cn");
  assert.equal(getGroupHost("https://news.sina.com.cn"), "sina.com.cn");
  assert.equal(getGroupHost("http://localhost:3000/"), "localhost");
  assert.equal(getGroupHost("http://192.168.1.10:8080/"), "192.168.1.10");
  assert.equal(getGroupHost("http://[::1]:3000/"), "[::1]");
  assert.equal(getGroupHost("chrome://settings"), "");
});

test("getGroupHost keeps shared-hosting subdomains separate via multi-label suffixes", () => {
  // Shared hosting: each subdomain is an independent site.
  assert.equal(getGroupHost("https://alice.github.io/project"), "alice.github.io");
  assert.equal(getGroupHost("https://bob.github.io/"), "bob.github.io");
  assert.notEqual(getGroupHost("https://alice.github.io/"), getGroupHost("https://bob.github.io/"));
  assert.equal(
    getGroupHost("https://raw.githubusercontent.com/user/repo/main/a.js"),
    "raw.githubusercontent.com",
  );
  assert.equal(getGroupHost("https://team.vercel.app/"), "team.vercel.app");
  assert.equal(getGroupHost("https://app.netlify.app/"), "app.netlify.app");
  assert.equal(getGroupHost("https://my-app.herokuapp.com/"), "my-app.herokuapp.com");
  assert.equal(getGroupHost("https://demo.pages.dev/"), "demo.pages.dev");
  assert.equal(getGroupHost("https://api.workers.dev/"), "api.workers.dev");
  assert.equal(getGroupHost("https://notes.blogspot.com/"), "notes.blogspot.com");
  assert.equal(getGroupHost("https://notes.blogspot.co.uk/"), "notes.blogspot.co.uk");
  assert.equal(getGroupHost("https://site.wordpress.com/"), "site.wordpress.com");
  assert.equal(getGroupHost("https://docs.readthedocs.io/"), "docs.readthedocs.io");
  assert.equal(getGroupHost("https://demo.notion.site/"), "demo.notion.site");
  assert.equal(getGroupHost("https://foo.translate.goog/"), "foo.translate.goog");
  assert.equal(getGroupHost("https://project.web.app/"), "project.web.app");
  assert.equal(getGroupHost("https://a.b.appspot.com/"), "b.appspot.com");
  // The longest matching suffix wins when suffixes overlap (blogspot.co.uk vs co.uk).
  assert.equal(getGroupHost("https://myblog.blogspot.co.uk/post"), "myblog.blogspot.co.uk");
  // Regular multi-label suffixes keep the normal eTLD+1 behaviour.
  assert.equal(getGroupHost("https://news.bbc.co.uk/"), "bbc.co.uk");
  assert.equal(getGroupHost("https://a.b.example.com.cn/"), "example.com.cn");
  assert.equal(getGroupHost("https://www.example.com/"), "example.com");
});

test("normalizeDomain accepts domains and URLs, rejects junk", () => {
  assert.equal(normalizeDomain("Example.com"), "example.com");
  assert.equal(normalizeDomain("https://www.example.com/path?x=1"), "example.com");
  assert.equal(normalizeDomain("  mail.google.com  "), "mail.google.com");
  assert.equal(normalizeDomain("example.com:8080"), "example.com");
  assert.equal(normalizeDomain("localhost"), "localhost");
  assert.equal(normalizeDomain("http://[::1]:3000/path"), "[::1]");
  assert.equal(normalizeDomain("[2001:db8::1]"), "[2001:db8::1]");
  assert.equal(isWhitelisted("[::1]", ["[::1]"]), true);
  assert.equal(normalizeDomain(""), "");
  assert.equal(normalizeDomain("not a domain"), "");
  assert.equal(normalizeDomain("exa_mple.com"), "");
  assert.equal(normalizeDomain("-bad.com"), "");
  assert.equal(normalizeDomain("bad..com"), "");
  assert.equal(normalizeDomain("chrome://settings"), "");
  assert.equal(normalizeDomain("42"), "");
  assert.equal(normalizeDomain(42), "");
});

test("normalizeUrl canonicalizes tracking params, hash and param order", () => {
  assert.equal(
    normalizeUrl("https://Example.com/path/?b=2&a=1&utm_source=x#section"),
    "https://example.com/path/?a=1&b=2",
  );
  assert.equal(
    normalizeUrl("https://example.com/?a=1&gclid=abc"),
    "https://example.com/?a=1",
  );
  assert.equal(normalizeUrl("https://example.com/?utm_source=x"), "https://example.com/");
  assert.notEqual(normalizeUrl("https://example.com/a"), normalizeUrl("https://example.com/b"));
  assert.equal(normalizeUrl("chrome://settings"), null);
  assert.equal(normalizeUrl("nonsense"), null);
});

test("isWhitelisted matches exact domains and subdomains only", () => {
  const list = ["example.com", "google.com"];
  assert.equal(isWhitelisted("example.com", list), true);
  assert.equal(isWhitelisted("mail.example.com", list), true);
  assert.equal(isWhitelisted("notexample.com", list), false);
  assert.equal(isWhitelisted("example.com.evil.org", list), false);
  assert.equal(isWhitelisted("other.org", list), false);
  assert.equal(isWhitelisted("example.com", []), false);
});

test("matchesIdleThreshold uses lastAccessed", () => {
  assert.equal(matchesIdleThreshold({ lastAccessed: NOW - 10 * MIN }, 10, NOW), true);
  assert.equal(matchesIdleThreshold({ lastAccessed: NOW - 9 * MIN }, 10, NOW), false);
  assert.equal(matchesIdleThreshold({}, 10, NOW), false);
});

test("isEligibleForCleanup applies active, scheme, pinned and whitelist rules", () => {
  const settings = { includePinned: false, whitelist: ["keep.com"] };
  assert.equal(isEligibleForCleanup(tab(1), settings), true);
  assert.equal(isEligibleForCleanup(tab(1, { active: true }), settings), false);
  assert.equal(isEligibleForCleanup(tab(1, { pinned: true }), settings), false);
  assert.equal(
    isEligibleForCleanup(tab(1, { pinned: true }), { ...settings, includePinned: true }),
    true,
  );
  assert.equal(
    isEligibleForCleanup(tab(1, { url: "https://sub.keep.com/x" }), settings),
    false,
  );
  assert.equal(
    isEligibleForCleanup(tab(1, { url: "chrome://extensions" }), settings),
    false,
  );
});

test("selectIdleTabIds filters by idle time, eligibility and discarded state", () => {
  const settings = { includePinned: false, whitelist: ["keep.com"] };
  const tabs = [
    tab(1, { lastAccessed: NOW - 25 * MIN }),
    tab(2, { lastAccessed: NOW - 5 * MIN }),
    tab(3, { lastAccessed: NOW - 25 * MIN, active: true }),
    tab(4, { lastAccessed: NOW - 25 * MIN, pinned: true }),
    tab(5, { lastAccessed: NOW - 25 * MIN, discarded: true }),
    tab(6, { lastAccessed: NOW - 25 * MIN, url: "https://keep.com/" }),
    tab(7, { lastAccessed: NOW - 25 * MIN, url: "chrome://settings" }),
  ];
  assert.deepEqual(selectIdleTabIds(tabs, settings, 20, NOW), [1, 5]);
  assert.deepEqual(selectIdleTabIds(tabs, settings, 20, NOW, { skipDiscarded: true }), [1]);
  assert.deepEqual(
    selectIdleTabIds(tabs, { ...settings, includePinned: true }, 20, NOW, {
      skipDiscarded: true,
    }),
    [1, 4],
  );
});

test("planDedupe keeps active/pinned copies and respects whitelist and includePinned", () => {
  const tabs = [
    tab(1, { url: "https://a.com/x?utm_source=1" }),
    tab(2, { url: "https://a.com/x", active: true }),
    tab(3, { url: "https://a.com/x" }),
    tab(4, { url: "https://b.com/", pinned: true }),
    tab(5, { url: "https://b.com/" }),
    tab(6, { url: "https://w.com/" }),
    tab(7, { url: "https://w.com/" }),
  ];
  assert.deepEqual(planDedupe(tabs, { whitelist: ["w.com"] }), [1, 3, 5]);
  assert.deepEqual(planDedupe(tabs, { whitelist: ["w.com"], includePinned: false }), [1, 3, 5]);
  // When the pinned tab is kept, it is never closed; with includePinned the other copy can go.
  const pinnedFirst = [tab(4, { url: "https://b.com/", pinned: true }), tab(5, { url: "https://b.com/" })];
  assert.deepEqual(planDedupe(pinnedFirst), [5]);
  const twoPinned = [
    tab(4, { url: "https://b.com/", pinned: true }),
    tab(5, { url: "https://b.com/", pinned: true }),
  ];
  assert.deepEqual(planDedupe(twoPinned), []);
  assert.deepEqual(planDedupe(twoPinned, { includePinned: true }), [5]);
  // Non-web tabs are ignored.
  assert.deepEqual(
    planDedupe([tab(1, { url: "chrome://settings" }), tab(2, { url: "chrome://settings" })]),
    [],
  );
});

test("filterAndRankTabs ranks title prefix, title, host and URL matches", () => {
  const tabs = [
    tab(1, { title: "Other", url: "https://www.example.com/github" }),
    tab(2, { title: "GitHub issues", url: "https://github.com/issues" }),
    tab(3, { title: "My github page", url: "https://foo.com/" }),
    tab(4, { title: "Unrelated", url: "https://bar.com/" }),
  ];
  const ranked = filterAndRankTabs(tabs, "git");
  assert.deepEqual(
    ranked.map((t) => t.id),
    [2, 3, 1],
  );
  const empty = filterAndRankTabs(tabs, "   ");
  assert.deepEqual(
    empty.map((t) => t.id),
    [1, 2, 3, 4],
  );
  assert.notEqual(empty, tabs);
  assert.deepEqual(
    filterAndRankTabs(tabs, "GitHub").map((t) => t.id),
    [2, 3, 1],
  );
});

test("clampMinutes rounds and clamps to 1..1440", () => {
  assert.equal(clampMinutes(0, 20), 1);
  assert.equal(clampMinutes(-5, 20), 1);
  assert.equal(clampMinutes(9.6, 20), 10);
  assert.equal(clampMinutes(5000, 20), 1440);
  assert.equal(clampMinutes("abc", 20), 20);
  assert.equal(clampMinutes(undefined, 60), 60);
});

test("sanitizeSettings fills defaults and ignores unknown keys", () => {
  const settings = sanitizeSettings(undefined);
  assert.deepEqual(settings, { ...DEFAULT_SETTINGS });
  assert.deepEqual(Object.keys(settings).sort(), Object.keys(DEFAULT_SETTINGS).sort());
  assert.equal(settings.includePinned, false);
  assert.equal(settings.idleMinutes, 20);
  assert.equal(settings.archiveIdleMinutes, 60);
  assert.equal(settings.syncSettings, false);

  const synced = sanitizeSettings({ syncSettings: true });
  assert.equal(synced.syncSettings, true);
  const kept = sanitizeSettings({ theme: "dark" }, { syncSettings: true });
  assert.equal(kept.syncSettings, true);
  assert.equal(kept.theme, "dark");
});

test("sanitizeSettings migrates legacy groupPinned to includePinned", () => {
  const migratedOn = sanitizeSettings({ groupPinned: true });
  assert.equal(migratedOn.includePinned, true);
  assert.equal("groupPinned" in migratedOn, false);

  const migratedOff = sanitizeSettings({ groupPinned: false }, { groupPinned: true });
  assert.equal(migratedOff.includePinned, false);

  // Unrelated patches keep the value from a legacy settings object.
  const currentLegacy = sanitizeSettings({ idleMinutes: 30 }, { groupPinned: true });
  assert.equal(currentLegacy.includePinned, true);
  assert.equal(currentLegacy.idleMinutes, 30);

  const keptFromCurrent = sanitizeSettings({ idleMinutes: 12 }, { includePinned: true });
  assert.equal(keptFromCurrent.includePinned, true);

  // Explicit includePinned wins over the legacy alias in the same patch.
  const explicitWins = sanitizeSettings({ groupPinned: true, includePinned: false });
  assert.equal(explicitWins.includePinned, false);
});

test("sanitizeSettings validates numbers, language and whitelist", () => {
  const next = sanitizeSettings({
    autoSuspend: 1,
    idleMinutes: "0.2",
    archiveIdleMinutes: 99999,
    language: "xx",
    whitelist: ["https://www.Example.com/x", "example.com", "bad domain", 42, "42", "sub.test.org"],
    extra: "ignored",
  });
  assert.equal(next.autoSuspend, true);
  assert.equal(next.idleMinutes, 1);
  assert.equal(next.archiveIdleMinutes, 1440);
  assert.equal(next.language, "system");
  assert.deepEqual(next.whitelist, ["example.com", "sub.test.org"]);
  assert.equal("extra" in next, false);

  const lang = sanitizeSettings({ language: "zh_CN" });
  assert.equal(lang.language, "zh_CN");
  const badLang = sanitizeSettings({ language: "klingon" }, { ...DEFAULT_SETTINGS, language: "ja" });
  assert.equal(badLang.language, "ja");

  assert.deepEqual(THEMES, ["system", "light", "dark"]);
  assert.equal(next.theme, "system");
  assert.equal(sanitizeSettings({ theme: "dark" }).theme, "dark");
  assert.equal(sanitizeSettings({ theme: "neon" }, { ...DEFAULT_SETTINGS, theme: "dark" }).theme, "dark");
  assert.equal(sanitizeSettings({ idleMinutes: 30 }, { ...DEFAULT_SETTINGS, theme: "light" }).theme, "light");

  // Applying a partial patch keeps existing values.
  const patched = sanitizeSettings({ autoArchive: true }, { ...DEFAULT_SETTINGS, idleMinutes: 45 });
  assert.equal(patched.autoArchive, true);
  assert.equal(patched.idleMinutes, 45);
  assert.equal(patched.autoSuspend, false);
});

test("colorForHost is deterministic and returns valid Chrome group colors", () => {
  for (const host of ["github.com", "google.com", "example.com", ""]) {
    const color = colorForHost(host);
    assert.equal(GROUP_COLORS.includes(color), true);
    assert.equal(colorForHost(host), color);
  }
});
