import { THEMES, normalizeDomain } from "./lib/core.js";

const t = (key, substitutions) => window.TabManagerI18n.t(key, substitutions);
const $ = (id) => document.getElementById(id);

const el = {
  autoSuspend: $("autoSuspend"),
  idleMinutes: $("idleMinutes"),
  autoGroup: $("autoGroup"),
  autoArchive: $("autoArchive"),
  archiveIdleMinutes: $("archiveIdleMinutes"),
  includePinned: $("includePinned"),
  language: $("language"),
  syncSettings: $("syncSettings"),
  exportData: $("exportData"),
  importData: $("importData"),
  importFile: $("importFile"),
  presetButtons: [...document.querySelectorAll("button[data-preset]")],
  themeButtons: [...document.querySelectorAll("button[data-theme-option]")],
  whitelistInput: $("whitelistInput"),
  addWhitelist: $("addWhitelist"),
  whitelistError: $("whitelistError"),
  whitelistList: $("whitelistList"),
  toast: $("toast"),
  toastText: $("toastText"),
};

const state = {
  settings: null,
  appliedLanguage: undefined,
  whitelist: [],
  saveQueue: Promise.resolve(),
  importTimer: null,
};

let toastTimer = null;

function showToast(text, tone = "success") {
  el.toastText.textContent = text;
  el.toast.classList.remove("is-success", "is-error", "is-neutral");
  el.toast.classList.add(`is-${tone}`);
  el.toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, 2200);
}

function clampInputValue(input, fallback) {
  const text = input.value.trim();
  const n = Number(text);
  const value = text === "" || !Number.isFinite(n) ? fallback : Math.min(1440, Math.max(1, Math.round(n)));
  input.value = String(value);
  return value;
}

async function applyLocale(language) {
  const target = language || "system";
  if (state.appliedLanguage === target && window.TabManagerI18n.getLocale()) return false;
  await window.TabManagerI18n.load(target);
  window.TabManagerI18n.localizeDocument(document);
  state.appliedLanguage = target;
  return true;
}

async function send(type, payload) {
  try {
    const response = await chrome.runtime.sendMessage({ type, ...payload });
    return response || { ok: false, error: "no_response" };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

function renderPresets() {
  const value = Number(el.idleMinutes.value);
  for (const button of el.presetButtons) {
    button.classList.toggle("is-active", Number(button.dataset.preset) === value);
  }
}

function renderWhitelist() {
  if (!state.whitelist.length) {
    const empty = document.createElement("div");
    empty.className = "whitelist-empty";
    empty.textContent = t("emptyWhitelist");
    el.whitelistList.replaceChildren(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const domain of state.whitelist) {
    const row = document.createElement("div");
    row.className = "whitelist-item";

    const name = document.createElement("span");
    name.className = "whitelist-domain";
    name.textContent = domain;

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "whitelist-remove";
    remove.textContent = t("remove");
    remove.setAttribute("aria-label", t("removeDomain", [domain]));
    remove.addEventListener("click", () => removeDomain(domain));

    row.append(name, remove);
    frag.appendChild(row);
  }
  el.whitelistList.replaceChildren(frag);
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = THEMES.includes(theme) ? theme : "system";
}

function renderTheme() {
  const value = state.settings?.theme || "system";
  for (const button of el.themeButtons) {
    const active = button.dataset.themeOption === value;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
}

function themeLabel(theme) {
  if (theme === "light") return t("themeLight");
  if (theme === "dark") return t("themeDark");
  return t("themeSystem");
}

function errorText(res) {
  if (res?.error === "invalid_backup") return t("errorImportInvalid");
  if (res?.error === "storage_full") return t("errorStorageFull");
  return t("errorGeneric");
}

function renderSettings(settings) {
  state.settings = settings;
  applyTheme(settings.theme);
  renderTheme();
  el.autoSuspend.checked = Boolean(settings.autoSuspend);
  el.autoGroup.checked = Boolean(settings.autoGroup);
  el.autoArchive.checked = Boolean(settings.autoArchive);
  el.includePinned.checked = Boolean(settings.includePinned);
  el.syncSettings.checked = Boolean(settings.syncSettings);
  if (document.activeElement !== el.idleMinutes) {
    el.idleMinutes.value = String(settings.idleMinutes);
  }
  if (document.activeElement !== el.archiveIdleMinutes) {
    el.archiveIdleMinutes.value = String(settings.archiveIdleMinutes);
  }
  if (document.activeElement !== el.language) {
    el.language.value = settings.language;
  }
  state.whitelist = [...(settings.whitelist || [])];
  renderPresets();
  renderWhitelist();
}

async function refresh() {
  const res = await send("get_state");
  if (!res.ok) {
    showToast(t("errorGeneric"), "error");
    return;
  }
  state.settings = res.settings;
  state.whitelist = [...(res.settings.whitelist || [])];
  const changed = await applyLocale(res.settings.language);
  renderSettings(res.settings);
  if (changed) renderWhitelist();
}

// Serialise saves so quick edits arrive in order. Each task handles its own
// errors, so one failed save never blocks the queue.
function save(patch, successText) {
  const task = async () => {
    try {
      const res = await send("set_settings", { payload: patch });
      if (!res.ok) {
        showToast(errorText(res), "error");
        await refresh();
        return;
      }
      state.settings = res.settings;
      const changed = await applyLocale(res.settings.language);
      renderSettings(res.settings);
      if (changed) renderWhitelist();
      showToast(successText || t("toastSaved"), "success");
    } catch (err) {
      console.error("Options save failed", err);
      showToast(t("errorGeneric"), "error");
    }
  };
  state.saveQueue = state.saveQueue.then(task, task);
  return state.saveQueue;
}

function showError(message) {
  el.whitelistError.textContent = message;
  el.whitelistError.hidden = !message;
}

async function addDomain() {
  const raw = el.whitelistInput.value.trim();
  if (!raw) {
    showError(t("invalidDomain"));
    el.whitelistInput.focus();
    return;
  }
  const domain = normalizeDomain(raw);
  if (!domain) {
    showError(t("invalidDomain"));
    el.whitelistInput.focus();
    return;
  }
  if (state.whitelist.includes(domain)) {
    showError(t("duplicateDomain"));
    el.whitelistInput.select();
    return;
  }
  showError("");
  el.whitelistInput.value = "";
  state.whitelist = [...state.whitelist, domain];
  renderWhitelist();
  await save({ whitelist: state.whitelist }, t("toastDomainAdded", [domain]));
}

async function removeDomain(domain) {
  state.whitelist = state.whitelist.filter((item) => item !== domain);
  renderWhitelist();
  await save({ whitelist: state.whitelist }, t("toastDomainRemoved", [domain]));
}

async function exportBackup() {
  el.exportData.disabled = true;
  try {
    const res = await send("export_data");
    if (!res.ok || !res.data) {
      showToast(errorText(res), "error");
      return;
    }
    const blob = new Blob([JSON.stringify(res.data, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `tab-manager-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(t("toastExported"), "success");
  } catch (err) {
    console.error("Export failed", err);
    showToast(t("errorGeneric"), "error");
  } finally {
    el.exportData.disabled = false;
  }
}

function resetImportArm() {
  if (state.importTimer) {
    clearTimeout(state.importTimer);
    state.importTimer = null;
  }
  el.importData.dataset.armed = "";
  el.importData.textContent = t("importData");
}

function armImport() {
  el.importData.dataset.armed = "true";
  el.importData.textContent = t("confirmImport");
  if (state.importTimer) clearTimeout(state.importTimer);
  state.importTimer = setTimeout(() => {
    state.importTimer = null;
    resetImportArm();
  }, 4000);
}

async function importBackupFile(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    showToast(t("errorImportInvalid"), "error");
    return;
  }
  const res = await send("import_data", { data });
  if (!res.ok) {
    showToast(errorText(res), "error");
    return;
  }
  showToast(t("toastImported"), "success");
  await refresh();
}

function bindEvents() {
  el.autoSuspend.addEventListener("change", () => {
    save({ autoSuspend: el.autoSuspend.checked });
  });
  el.autoGroup.addEventListener("change", () => {
    save({ autoGroup: el.autoGroup.checked });
  });
  el.autoArchive.addEventListener("change", () => {
    save({ autoArchive: el.autoArchive.checked });
  });
  el.includePinned.addEventListener("change", () => {
    save({ includePinned: el.includePinned.checked });
  });
  el.syncSettings.addEventListener("change", () => {
    const checked = el.syncSettings.checked;
    save({ syncSettings: checked }, t(checked ? "toastSyncOn" : "toastSyncOff"));
  });

  el.exportData.addEventListener("click", exportBackup);
  el.importData.addEventListener("click", () => {
    if (el.importData.dataset.armed !== "true") {
      armImport();
      return;
    }
    resetImportArm();
    el.importFile.click();
  });
  el.importFile.addEventListener("change", async () => {
    const file = el.importFile.files?.[0];
    el.importFile.value = "";
    if (file) await importBackupFile(file);
  });

  el.idleMinutes.addEventListener("change", () => {
    const value = clampInputValue(el.idleMinutes, state.settings?.idleMinutes ?? 20);
    renderPresets();
    if (value !== state.settings?.idleMinutes) {
      save({ idleMinutes: value }, t("toastIdleMinutes", [String(value)]));
    }
  });

  el.archiveIdleMinutes.addEventListener("change", () => {
    const value = clampInputValue(el.archiveIdleMinutes, state.settings?.archiveIdleMinutes ?? 60);
    if (value !== state.settings?.archiveIdleMinutes) {
      save({ archiveIdleMinutes: value }, t("toastArchiveMinutes", [String(value)]));
    }
  });

  for (const button of el.presetButtons) {
    button.addEventListener("click", () => {
      const value = Number(button.dataset.preset);
      el.idleMinutes.value = String(value);
      renderPresets();
      save({ idleMinutes: value }, t("toastIdleMinutes", [String(value)]));
    });
  }

  for (const button of el.themeButtons) {
    button.addEventListener("click", () => {
      const value = button.dataset.themeOption;
      if (!THEMES.includes(value) || state.settings?.theme === value) return;
      // Apply right away; the queued save below rolls back on failure.
      applyTheme(value);
      state.settings = { ...state.settings, theme: value };
      renderTheme();
      save({ theme: value }, t("toastThemeSet", [themeLabel(value)]));
    });
  }

  el.language.addEventListener("change", async () => {
    const value = el.language.value;
    await applyLocale(value);
    renderWhitelist();
    renderPresets();
    save({ language: value });
  });

  el.addWhitelist.addEventListener("click", addDomain);
  el.whitelistInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addDomain();
    }
  });
  el.whitelistInput.addEventListener("input", () => {
    if (!el.whitelistError.hidden) showError("");
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes.settings?.newValue) return;
    const settings = changes.settings.newValue;
    const languageChanged = settings.language !== state.settings?.language;
    state.settings = settings;
    renderSettings(settings);
    if (languageChanged) {
      applyLocale(settings.language).then((changed) => {
        if (changed) renderWhitelist();
      });
    }
  });
}

async function init() {
  bindEvents();
  try {
    const data = await chrome.storage.local.get("settings");
    applyTheme(data?.settings?.theme);
  } catch {
    applyTheme("system");
  }
  await refresh();
}

init().catch((err) => {
  console.error("Options init failed", err);
  showToast(t("errorGeneric"), "error");
});
