import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const locales = ["en", "zh_CN", "ja", "es", "ko", "fr"];

function readLocale(locale) {
  return JSON.parse(fs.readFileSync(path.join(root, "_locales", locale, "messages.json"), "utf8"));
}

test("all locales have the same keys as English", () => {
  const en = readLocale("en");
  const enKeys = Object.keys(en).sort();
  for (const locale of locales) {
    const messages = readLocale(locale);
    assert.deepEqual(Object.keys(messages).sort(), enKeys, `${locale} keys differ from en`);
    for (const [key, entry] of Object.entries(messages)) {
      assert.equal(typeof entry.message, "string", `${locale}.${key} message missing`);
      assert.ok(entry.message.length > 0, `${locale}.${key} message empty`);
    }
  }
});

test("manifest placeholders exist in every locale", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const manifestText = JSON.stringify(manifest);
  const referenced = [...manifestText.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)].map((m) => m[1]);
  assert.ok(referenced.length > 0);
  for (const locale of locales) {
    const messages = readLocale(locale);
    for (const key of referenced) {
      assert.ok(messages[key], `${locale} missing manifest key ${key}`);
    }
  }
});

test("positional placeholders in used strings stay within call arity", () => {
  // Calls in the code pass N arguments; make sure no message references $N+1.
  const en = readLocale("en");
  const arity = {
    summaryStats: 3,
    visibleCount: 2,
    selectTabAria: 1,
    windowBadge: 1,
    windowBadgeTitle: 1,
    closeTabAria: 1,
    selectionCount: 1,
    toastGroupedCreated: 2,
    scanNext: 1,
    scanLast: 3,
    toastUngrouped: 1,
    tabsCountShort: 1,
    moreTabs: 1,
    snapshotTitle: 1,
    archiveTitle: 1,
    toastSnapshotRestored: 1,
    toastArchiveRestored: 1,
    toastArchivedTabs: 1,
    toastClosedTabs: 1,
    toastIdleMinutes: 1,
    toastArchiveMinutes: 1,
    toastSuspended: 1,
    toastNoIdle: 1,
    toastDedupe: 1,
    toastSnapshotSaved: 1,
    removeDomain: 1,
    toastDomainAdded: 1,
    toastDomainRemoved: 1,
  };
  for (const locale of locales) {
    const messages = readLocale(locale);
    for (const [key, max] of Object.entries(arity)) {
      const used = [...messages[key].message.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
      for (const index of used) {
        assert.ok(index >= 1 && index <= max, `${locale}.${key} uses $${index}, max ${max}`);
      }
    }
  }
});

test("manifest is a valid MV3 module service worker", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.type, "module");
  assert.equal(manifest.background.service_worker, "background.js");
  assert.ok(manifest.permissions.includes("sidePanel"));
  assert.ok(manifest.permissions.includes("tabGroups"));
  for (const iconPath of Object.values(manifest.icons)) {
    assert.ok(fs.existsSync(path.join(root, iconPath)), `missing icon ${iconPath}`);
  }
});
