# Tab Manager

A Chrome side-panel tab manager that keeps tab-heavy sessions under control. Version 2.0.0 is a ground-up rework of the panel around three focused views — **Tabs**, **Automate**, and **Saved** — backed by a shared background module layer and a test suite.

Requires **Chrome 121 or newer** (idle detection uses `chrome.tabs.Tab.lastAccessed`).

---

## Installation

1. Open `chrome://extensions`
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked** and select the `tab-manager` folder
4. Pin the extension and click its toolbar icon to open the side panel
5. After changing code, click **Reload** on the extension card in `chrome://extensions`

> To publish, zip the folder contents and upload through the [Chrome Developer Dashboard](https://chrome.google.com/webstore/devconsole).

---

## The Side Panel

The panel always targets the window it is open in. The header shows the live tab count, sleeping count, and group count at a glance, plus a quick **theme toggle** (switches between light and dark mode) and a settings gear that opens the options page. Settings, whitelist, language, and theme live on the separate options page too.

### 1. Tabs

Search, inspect, jump to, and batch-manage open tabs.

- **Search** — filters by title, host, and URL with highlighted matches and relevance ranking (title prefix → title contains → host prefix → host contains → URL contains).
- **Scope switch** — choose **This window** or **All windows**. The switch only appears when more than one normal window is open; tabs from other windows show a window badge.
- **Row controls** — click a row to switch to that tab; click the checkbox (or Ctrl/Cmd-click a row) to select it; click the `×` button to close a single tab. Rows show the favicon, title, host, and badges for active, pinned, sleeping, group, and window.
- **Keyboard** — from the search box: `↑` / `↓` move through results, `Enter` opens the focused tab, `Space` toggles its selection, `Esc` clears the search (or selection).
- **Bulk bar** — appears when at least one tab is selected. It shows the selected count, **Select all visible**, **Clear**, and three actions:
  - **Group** — opens an inline form (name + color) and creates a custom group from the selected tabs.
  - **Archive** — moves the selected tabs into **Saved → Archive** and closes them.
  - **Close** — closes the selected tabs.
- **Empty states** distinguish "no tabs" from "no search results" and explain what to do next.

### 2. Automate

Three automation cards plus one-click cleanup. Toggles and thresholds save immediately.

| Card | What it does |
|------|--------------|
| **Suspend idle tabs** | Every minute, discards (sleeps) idle tabs in all normal windows. Tabs keep their place and reload when clicked. |
| **Group by domain** | Groups tabs from the same site together, including as new tabs open and when tabs navigate. |
| **Archive idle tabs** | Every minute, moves tabs idle longer than the archive threshold out of the window and into the archive list. |

Toggle labels are explicit ("On"/"Off" state shown visually) and each card has its own minute input (1–1440).

**Clean up this window** runs on demand against the panel's window:

- **Suspend idle** — discards tabs idle past the suspend threshold.
- **Archive idle** — archives tabs idle past the archive threshold.
- **Group by domain** — groups ungrouped tabs by site right now.
- **Close duplicates** — closes duplicate tabs using the rules below.
- **Ungroup all tabs** — removes every tab group in the window (two-step confirm).

### 3. Saved

Two panes toggled at the top:

- **Snapshots** — **Save this window** captures every web tab in the current window (up to 50 snapshots, newest first). Each entry shows the relative time, tab count, and an expandable preview. **Restore** reopens all its tabs in the current window and keeps the snapshot. **Delete** removes it (two-step confirm).
- **Archive** — tabs moved here by auto-archive, **Archive idle**, or bulk **Archive** (up to 30 batches, newest first). Entries are tagged by source (auto / manual / selection). **Restore** reopens the tabs in the current window and removes that archive batch, since the tabs are live again. **Delete** discards the batch (two-step confirm).

If no normal Chrome window exists when restoring, a new window is created. Restored tabs reopen in the background with their original pinned state; only `http(s)` URLs are saved or restored.

---

## Behaviour Rules

### Idle thresholds

- Idle time is measured from `tab.lastAccessed` against the current time.
- The suspend threshold (`idleMinutes`, default 20) applies to background suspension.
- The archive threshold (`archiveIdleMinutes`, default 60) applies to both automatic archiving and the manual **Archive idle** / **Archive idle now** actions.
- Background scanning uses a single `chrome.alarms` alarm (`tab-manager-scan`) that fires every minute and only exists while auto-suspend or auto-archive is enabled. A scan suspends idle tabs first, then archives.

### Never touched

Every cleanup action (suspend, archive, auto-archive, dedupe) skips:

- the active tab
- non-`http(s)` pages (`chrome://`, `edge://`, extension pages, etc.)
- whitelisted sites — an entry covers the domain and all of its subdomains
- pinned tabs, unless **Include pinned tabs** is enabled (off by default)

Auto-archive and manual **Archive idle** also skip any URL that already sits in the archive, so an idle tab cannot be archived twice.

On pages that Chrome cannot discard reliably (for example pages playing audio), the discard call simply fails for that tab and the scan moves on; the tab is left alone and no error is surfaced.

### Duplicate cleanup

URLs are canonicalised before comparison: host is case-insensitive, the hash is ignored, tracking parameters (`utm_*`, `gclid`, `fbclid`, `msclkid`, `mc_cid`, `mc_eid`, `igshid`, `yclid`, `_hsenc`, `_hsmi`) are removed, and remaining query parameters are sorted.

Within each duplicate set the kept tab is: the active tab, otherwise a pinned tab, otherwise the first tab. Pinned duplicates are only closed when **Include pinned tabs** is on, and whitelisted hosts are never deduplicated.

### Grouping

- Sites are derived from the host, reducing to the registrable domain (`mail.google.com` → `google.com`, `news.bbc.co.uk` → `bbc.co.uk`). IP addresses, IPv6 hosts, ports, and `localhost` are used as-is.
- The background stores a `groupBindings` map of `groupId → site` for groups it creates. Only bound groups are auto-managed.
- **Custom groups are never touched.** Groups you create in the panel (or manually in Chrome with your own title) are not renamed, merged, or reattached; tabs inside them are left where they are. Pinned tabs are never grouped, because Chrome does not allow pinned tabs in groups.
- Tabs are grouped once at least two ungrouped tabs share a site in a window. Later ungrouped tabs for an existing managed group join it automatically.
- **Navigation:** when a tab that sits in a managed group navigates to another site, it is detached from the old group, then the debounced auto-group pass can attach it to the group for its new site.
- **Duplicates merged:** if a window has two managed groups for the same site, the smaller one is folded into the larger one.
- **Legacy adoption:** groups created before v2.0.0 whose title matches the shared site of all their members are adopted as managed the first time grouping runs. Renamed or custom-titled groups are left alone.
- **Ungroup all** ungroups every grouped tab in the window. Stale bindings are pruned on later grouping passes and when custom groups are created; empty managed groups disappear automatically.

Enabling **Group by domain** immediately runs a grouping pass over all normal windows and keeps working in the background as tabs open and navigate (with a short debounce).

---

## Settings Page

Open via the gear icon in the panel header or the link under **Automate**. Changes save automatically with a confirmation toast.

- **Idle suspension** — enable/disable, idle minutes (1–1440), and quick presets: **Light · 60 min**, **Balanced · 20 min**, **Aggressive · 10 min**.
- **Tab grouping** — enable/disable automatic grouping by site.
- **Archive idle tabs** — enable/disable and archive threshold in minutes (1–1440).
- **Cleanup rules** — **Include pinned tabs** (applies to suspend, archive, and duplicate cleanup; off by default).
- **Appearance & language** — **Theme**: System (follows Chrome/OS), Light, or Dark; the choice applies instantly to the options page, the side panel, and the header quick-toggle. **Language**: Follow browser, English, 简体中文, 日本語, Español, 한국어, Français.
- **Never touch these sites** — add domains, URLs, or `www.` values (normalised to a plain hostname, including IPv6 hosts); duplicates and invalid input are rejected with an inline message. Subdomains are covered automatically.

All settings, whitelist entries, and stored lists are validated and normalised before saving. Legacy settings from v1 (`groupPinned`) are migrated to `includePinned` on install/update.

Dark mode can be automatic (`System`, following `prefers-color-scheme`) or forced explicitly with the **Dark** / **Light** theme buttons or the panel header's sun/moon toggle. Both pages share dark-ready CSS variable sets, so every card, list, badge, toast, and form control switches together. All markup is CSP-safe with no inline scripts or handlers.

### Interface notes

- **Theme**: `System` / `Light` / `Dark`, stored as `settings.theme` and applied via `<html data-theme="...">`. Before the page script runs there is no attribute, so `System` behaves correctly with no flash.
- **Language**: Follow browser plus 5 explicit languages; every UI string is localized in all 6 locales.
- **Keyboard**: `↑` / `↓` / `Enter` / `Space` / `Esc` in the panel; `Ctrl/Cmd+click` multi-selects; two-step inline confirmation for destructive actions.
- **CSP**: no inline scripts or styles; all rows are built with DOM APIs and `textContent`.

---

## Permissions

| Permission | Purpose |
|------------|---------|
| `storage` | Settings, snapshots, archives, runtime stats, group bindings |
| `tabs` | Read tab state and URL/title/access time; discard, group, close, and create tabs |
| `tabGroups` | Read, create, update, and ungroup tab groups |
| `alarms` | One periodic scan alarm while auto-suspend or auto-archive is enabled |
| `sidePanel` | Provide the side-panel UI and open it from the toolbar action |

---

## Project Structure

```
tab-manager/
├── manifest.json          MV3 manifest (module service worker, v2.0.0)
├── background.js          Service worker: alarms, event wiring, message router
├── lib/
│   ├── core.js            Pure helpers: URLs, hosts, whitelist, idle/cleanup rules, settings
│   ├── store.js           Storage lock, settings cache, list/runtime persistence
│   ├── actions.js         Suspend, archive, restore, snapshot, dedupe, close
│   └── grouping.js        Domain grouping, group bindings, custom groups
├── panel.html/css/js      Side panel UI (Tabs / Automate / Saved)
├── options.html/css/js    Settings page
├── i18n.js                Locale loader and DOM localizer
├── _locales/              en, zh_CN, ja, es, ko, fr message catalogs
├── icon/                  icon16/32/48/128 + original icon.png
├── images/                Reference screenshots
├── tests/                 Node test suites + fake Chrome harness
│   ├── core.test.mjs
│   ├── actions.test.mjs
│   ├── background.test.mjs
│   ├── locales.test.mjs
│   └── helpers/fake-chrome.mjs
└── package.json           Scripts and ESM config (no runtime dependencies)
```

### Architecture notes

- The service worker is an ES module and registers listeners synchronously at top level. All UI requests go through one message router returning `{ ok: true, ... }` or `{ ok: false, error }`.
- Read-modify-write operations on `chrome.storage.local` run through a promise lock so a background scan and a manual click cannot lose snapshots/archives or archive the same tabs twice.
- The panel reads tabs, groups, and windows directly from Chrome APIs and refreshes on debounced tab/group/storage events; the service worker is only needed for mutations, state, and automation.
- All user-facing strings live in `_locales/*/messages.json` (same keys in every locale). `i18n.js` falls back to English and supports positional (`$1`) and named placeholders.

---

## Development

Requires Node.js 20+ for the tests; there are no npm dependencies and no build step.

```powershell
# Run all tests (38 tests across core, actions, background, locales)
node --test tests/

# Syntax-check the main scripts
node --check background.js
node --check panel.js
node --check options.js
node --check i18n.js
```

`npm test` runs the same Node test command. The tests import `background.js` and `lib/` modules with `globalThis.chrome` replaced by the in-memory fake in `tests/helpers/fake-chrome.mjs`, covering action rules, locking/restore paths, the message router, alarm scheduling, legacy migration, and locale parity.

---

## Known Limitations

- Chrome 121+ is required for `Tab.lastAccessed`; on older versions background idle detection would not work.
- Grouping uses an eTLD+1 heuristic (covering common second-level suffixes such as `com.cn`, `co.uk`, `com.au`) rather than the full Public Suffix List; unusual multi-level suffixes may group one level too high or low.
- The single-minute background alarm is subject to Chrome's alarm scheduling, so scans can run slightly late under heavy load or when the browser sleeps.
- Discarding relies on Chrome's `tabs.discard`; tabs Chrome refuses to discard (e.g. capturing/playing audio) stay active and are retried on later scans.
- Snapshot and archive history is capped at 50 and 30 entries respectively; the oldest entries drop off.
