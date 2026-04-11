const idleMinutes = document.getElementById("idleMinutes");
const autoSuspend = document.getElementById("autoSuspend");
const autoGroup = document.getElementById("autoGroup");
const groupPinned = document.getElementById("groupPinned");
const autoArchive = document.getElementById("autoArchive");
const archiveIdleMinutes = document.getElementById("archiveIdleMinutes");
const language = document.getElementById("language");
const whitelistInput = document.getElementById("whitelistInput");
const addWhitelist = document.getElementById("addWhitelist");
const whitelistList = document.getElementById("whitelistList");
const saveHint = document.getElementById("saveHint");
const saveHintText = document.getElementById("saveHintText");
const saveHintClose = document.getElementById("saveHintClose");
const chipSuspend = document.getElementById("chipSuspend");
const chipArchive = document.getElementById("chipArchive");
const chipGrouping = document.getElementById("chipGrouping");
const presetButtons = document.querySelectorAll("button[data-preset]");
let currentLanguage = null;
let previewLanguage = null;
let saveHintTimer = null;
let currentSaveHintKey = "saveHintInitial";
let currentSaveHintTone = "neutral";
let currentSaveHintText = "";
let saveOperationId = 0;
let liveUpdateTimer = null;
let pendingLivePayload = {};
let whitelistEntries = [];

function t(key, substitutions) {
  return window.TabManagerI18n.t(key, substitutions);
}

async function applyLocale(nextLanguage) {
  const targetLanguage = nextLanguage || "system";
  if (currentLanguage === targetLanguage && window.TabManagerI18n.getLocale()) {
    return;
  }
  await window.TabManagerI18n.load(targetLanguage);
  window.TabManagerI18n.localizeDocument(document);
  renderSaveHint();
  currentLanguage = targetLanguage;
}

async function loadState() {
  const state = await chrome.runtime.sendMessage({ type: "get_state" });
  const settings = state.settings || {};
  const activeLanguage = previewLanguage || settings.language;
  await applyLocale(activeLanguage);
  idleMinutes.value = settings.idleMinutes || 20;
  autoSuspend.checked = settings.autoSuspend;
  autoGroup.checked = settings.autoGroup;
  groupPinned.checked = settings.groupPinned;
  autoArchive.checked = settings.autoArchive;
  archiveIdleMinutes.value = settings.archiveIdleMinutes || 60;
  language.value = activeLanguage || "system";
  whitelistEntries = [...(settings.whitelist || [])];
  renderWhitelist();
  renderHeroChips(settings);
}

function setSaveHint(messageKey, tone = "neutral") {
  currentSaveHintKey = messageKey;
  currentSaveHintTone = tone;
  currentSaveHintText = "";
  renderSaveHint();
}

function setSaveHintText(text, tone = "neutral") {
  currentSaveHintKey = "";
  currentSaveHintTone = tone;
  currentSaveHintText = text;
  renderSaveHint();
}

function renderSaveHint() {
  saveHintText.textContent = currentSaveHintText || t(currentSaveHintKey);
  saveHint.classList.remove(
    "is-neutral",
    "is-success",
    "is-warning",
    "is-saving",
  );
  saveHint.classList.add(`is-${currentSaveHintTone}`);
  const shouldShow =
    currentSaveHintTone !== "neutral" ||
    currentSaveHintKey !== "saveHintInitial" ||
    Boolean(currentSaveHintText);
  saveHint.classList.toggle("is-hidden", !shouldShow);
}

function renderChip(node, labelKey, modeKey, modeClass) {
  if (!node) return;
  node.textContent = `${t(labelKey)} · ${t(modeKey)}`;
  node.classList.remove("is-on", "is-off", "is-neutral");
  node.classList.add(modeClass);
}

function renderHeroChips(settings) {
  renderChip(
    chipArchive,
    "settingsChipArchive",
    settings.autoArchive ? "stateOn" : "stateOff",
    settings.autoArchive ? "is-on" : "is-off",
  );
  renderChip(
    chipGrouping,
    "settingsChipGrouping",
    settings.autoGroup !== false ? "stateOn" : "stateOff",
    settings.autoGroup !== false ? "is-on" : "is-off",
  );
  if (settings.autoSuspend !== false) {
    renderChip(chipSuspend, "settingsChipSuspend", "minutes", "is-neutral");
    chipSuspend.textContent = `${t("settingsChipSuspend")} · ${settings.idleMinutes || 20}${t("minutes")}`;
  } else {
    renderChip(chipSuspend, "settingsChipSuspend", "stateOff", "is-off");
  }
}

function scheduleHintReset(operationId) {
  if (saveHintTimer) {
    clearTimeout(saveHintTimer);
  }
  saveHintTimer = setTimeout(() => {
    if (operationId !== saveOperationId) {
      return;
    }
    saveHint.classList.add("is-hidden");
    currentSaveHintKey = "saveHintInitial";
    currentSaveHintTone = "neutral";
    currentSaveHintText = "";
  }, 1800);
}

function describeLanguage(value) {
  if (value === "zh_CN") return t("languageChinese");
  if (value === "ja") return t("languageJapanese");
  if (value === "es") return t("languageSpanish");
  if (value === "ko") return t("languageKorean");
  if (value === "fr") return t("languageFrench");
  if (value === "en") return t("languageEnglish");
  return t("languageSystem");
}

function describeLivePayload(payload) {
  if ("autoGroup" in payload) {
    return `${t("autoGroupTitle")} · ${payload.autoGroup ? t("stateOn") : t("stateOff")}`;
  }
  if ("autoSuspend" in payload) {
    return `${t("autoSuspendTitle")} · ${payload.autoSuspend ? t("stateOn") : t("stateOff")}`;
  }
  if ("groupPinned" in payload) {
    return `${t("includePinnedTitle")} · ${payload.groupPinned ? t("stateOn") : t("stateOff")}`;
  }
  if ("autoArchive" in payload) {
    return `${t("autoArchiveTitle")} · ${payload.autoArchive ? t("stateOn") : t("stateOff")}`;
  }
  if ("idleMinutes" in payload) {
    return `${t("suspendTabsIdleFor")} · ${payload.idleMinutes}${t("minutes")}`;
  }
  if ("archiveIdleMinutes" in payload) {
    return `${t("autoArchiveEveryLabel")} · ${payload.archiveIdleMinutes}${t("minutes")}`;
  }
  if ("language" in payload) {
    return `${t("languageLabel")} · ${describeLanguage(payload.language)}`;
  }
  if ("whitelist" in payload) {
    return t("whitelistTitle");
  }
  return t("saveHintAutosaved");
}

async function updateLiveSettings(payload, successText) {
  const operationId = ++saveOperationId;
  const summaryText = describeLivePayload(payload);
  setSaveHintText(`${summaryText} · ${t("saving")}`, "saving");
  try {
    await chrome.runtime.sendMessage({ type: "set_settings", payload });
    chrome.runtime.sendMessage(
      { type: "state_updated", language: payload.language },
      () => {
        void chrome.runtime.lastError;
      },
    );
    if (operationId !== saveOperationId) {
      return;
    }
    setSaveHintText(successText || summaryText, "success");
    scheduleHintReset(operationId);
  } catch (error) {
    if (operationId !== saveOperationId) {
      return;
    }
    setSaveHint("saveHintInitial", "warning");
  }
}

function scheduleLiveUpdate(payload) {
  pendingLivePayload = {
    ...pendingLivePayload,
    ...payload,
  };

  if (liveUpdateTimer) {
    clearTimeout(liveUpdateTimer);
  }

  liveUpdateTimer = setTimeout(async () => {
    const nextPayload = { ...pendingLivePayload };
    pendingLivePayload = {};
    liveUpdateTimer = null;
    await updateLiveSettings(nextPayload);
  }, 180);
}

presetButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const preset = btn.dataset.preset;
    if (preset === "light") idleMinutes.value = 60;
    if (preset === "balanced") idleMinutes.value = 20;
    if (preset === "aggressive") idleMinutes.value = 10;
    scheduleLiveUpdate({ idleMinutes: Number(idleMinutes.value) || 20 });
  });
});

language.addEventListener("change", async () => {
  previewLanguage = language.value || "system";
  await applyLocale(language.value || "system");
  chrome.runtime.sendMessage(
    { type: "preview_language", language: language.value || "system" },
    () => {
      void chrome.runtime.lastError;
    },
  );
  scheduleLiveUpdate({ language: language.value || "system" });
  previewLanguage = null;
});

autoSuspend.addEventListener("change", () => {
  scheduleLiveUpdate({ autoSuspend: autoSuspend.checked });
});

autoGroup.addEventListener("change", () => {
  scheduleLiveUpdate({ autoGroup: autoGroup.checked });
});

groupPinned.addEventListener("change", () => {
  scheduleLiveUpdate({ groupPinned: groupPinned.checked });
});

autoArchive.addEventListener("change", () => {
  scheduleLiveUpdate({ autoArchive: autoArchive.checked });
});

archiveIdleMinutes.addEventListener("change", () => {
  scheduleLiveUpdate({
    archiveIdleMinutes: Number(archiveIdleMinutes.value) || 20,
  });
});

idleMinutes.addEventListener("change", () => {
  scheduleLiveUpdate({ idleMinutes: Number(idleMinutes.value) || 60 });
});

saveHintClose.addEventListener("click", () => {
  if (saveHintTimer) {
    clearTimeout(saveHintTimer);
    saveHintTimer = null;
  }
  saveHint.classList.add("is-hidden");
});

function normalizeDomainInput(value) {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return "";

  try {
    const withProtocol = trimmed.includes("://")
      ? trimmed
      : `https://${trimmed}`;
    return new URL(withProtocol).hostname.replace(/^www\./, "").toLowerCase();
  } catch (error) {
    return trimmed
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0]
      .trim();
  }
}

function renderWhitelist() {
  if (!whitelistList) return;
  whitelistList.innerHTML = "";

  if (!whitelistEntries.length) {
    const empty = document.createElement("div");
    empty.className = "whitelist-empty";
    empty.textContent = t("emptyWhitelist");
    whitelistList.appendChild(empty);
    return;
  }

  whitelistEntries.forEach((domain) => {
    const row = document.createElement("div");
    row.className = "whitelist-item";
    row.innerHTML = `
      <span class="whitelist-domain">${domain}</span>
      <button type="button" class="ghost" data-remove="${domain}">${t("delete")}</button>
    `;
    row.querySelector("[data-remove]").addEventListener("click", async () => {
      whitelistEntries = whitelistEntries.filter((item) => item !== domain);
      renderWhitelist();
      await updateLiveSettings(
        { whitelist: whitelistEntries },
        `${t("whitelistTitle")} · ${t("delete")}`,
      );
    });
    whitelistList.appendChild(row);
  });
}

async function addWhitelistDomain() {
  const normalized = normalizeDomainInput(whitelistInput.value);
  if (!normalized) return;
  if (whitelistEntries.includes(normalized)) {
    whitelistInput.value = "";
    return;
  }

  whitelistEntries = [...whitelistEntries, normalized];
  whitelistInput.value = "";
  renderWhitelist();
  await updateLiveSettings(
    { whitelist: whitelistEntries },
    `${t("whitelistTitle")} · ${normalized}`,
  );
}

addWhitelist.addEventListener("click", async () => {
  await addWhitelistDomain();
});

whitelistInput.addEventListener("keydown", async (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  await addWhitelistDomain();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes.settings) {
    loadState();
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "state_updated") {
    if (
      previewLanguage &&
      message.language &&
      message.language === previewLanguage
    ) {
      previewLanguage = null;
    }
    loadState();
  }
  if (message?.type === "preview_language") {
    previewLanguage = message.language || "system";
    applyLocale(previewLanguage);
  }
});

loadState();
