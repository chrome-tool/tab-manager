(function () {
  const state = {
    locale: null,
    messages: {},
    fallback: {},
  };

  const LOCALE_ALIASES = {
    zh: "zh_CN",
    "zh-cn": "zh_CN",
    "zh-sg": "zh_CN",
    "zh-tw": "zh_CN",
    "zh-hk": "zh_CN",
    ja: "ja",
    es: "es",
    ko: "ko",
    fr: "fr",
  };

  function resolveLocale(language) {
    if (language && language !== "system") {
      return language;
    }
    const uiLanguage = (chrome.i18n.getUILanguage() || "en").toLowerCase();
    const exact = LOCALE_ALIASES[uiLanguage];
    if (exact) return exact;
    const prefix = uiLanguage.split("-")[0];
    return LOCALE_ALIASES[prefix] || "en";
  }

  async function fetchMessages(locale) {
    try {
      const response = await fetch(
        chrome.runtime.getURL(`_locales/${locale}/messages.json`),
      );
      if (!response.ok) return {};
      return await response.json();
    } catch {
      return {};
    }
  }

  async function load(language) {
    const locale = resolveLocale(language);
    if (state.locale === locale && Object.keys(state.messages).length) {
      return locale;
    }
    if (!Object.keys(state.fallback).length) {
      state.fallback = await fetchMessages("en");
    }
    state.messages =
      locale === "en" ? state.fallback : await fetchMessages(locale);
    state.locale = locale;
    return locale;
  }

  function format(message, entry, values) {
    if (entry.placeholders) {
      let output = message;
      for (const [name, config] of Object.entries(entry.placeholders)) {
        const match = /\$(\d+)/.exec(config.content || "");
        const value = match ? values[Number(match[1]) - 1] ?? "" : "";
        output = output.split(`$${name}$`).join(String(value));
      }
      return output;
    }
    // Single pass so replacement values containing "$2" are not substituted again.
    return message.replace(/\$(\d+)/g, (whole, index) => {
      const value = values[Number(index) - 1];
      return value === undefined ? whole : String(value);
    });
  }

  function getMessage(key, substitutions) {
    const entry = state.messages[key] || state.fallback[key];
    if (!entry || !entry.message) return key;

    const values = Array.isArray(substitutions)
      ? substitutions
      : substitutions !== undefined
        ? [substitutions]
        : [];
    return format(entry.message, entry, values);
  }

  function localizeDocument(root = document) {
    root.documentElement.lang = (state.locale || "en").replace("_", "-");

    root.querySelectorAll("[data-i18n]").forEach((node) => {
      node.textContent = getMessage(node.dataset.i18n);
    });

    root.querySelectorAll("[data-i18n-placeholder]").forEach((node) => {
      node.setAttribute("placeholder", getMessage(node.dataset.i18nPlaceholder));
    });

    root.querySelectorAll("[data-i18n-aria-label]").forEach((node) => {
      node.setAttribute("aria-label", getMessage(node.dataset.i18nAriaLabel));
    });

    root.querySelectorAll("[data-i18n-title]").forEach((node) => {
      const text = getMessage(node.dataset.i18nTitle);
      node.setAttribute("title", text);
    });

    root.querySelectorAll("[data-i18n-tooltip]").forEach((node) => {
      const text = getMessage(node.dataset.i18nTooltip);
      node.setAttribute("title", text);
      node.setAttribute("data-tooltip", text);
    });
  }

  /** BCP 47 tag for Intl formatters based on the active locale. */
  function getIntlLocale() {
    const map = {
      en: "en-US",
      zh_CN: "zh-CN",
      ja: "ja-JP",
      es: "es-ES",
      ko: "ko-KR",
      fr: "fr-FR",
    };
    return map[state.locale] || undefined;
  }

  /**
   * Picks a pluralized key (`${baseKey}_one`, `${baseKey}_other`, ...) using
   * Intl.PluralRules for the active locale, falling back to `_other` and then
   * the base key when no plural variants exist.
   */
  function getPluralMessage(baseKey, count, substitutions) {
    const numeric = Number(count);
    const safeCount = Number.isFinite(numeric) ? numeric : 0;
    let category = "other";
    try {
      const locale = getIntlLocale() || "en";
      category = new Intl.PluralRules(locale).select(safeCount) || "other";
    } catch {
      category = "other";
    }
    const values = Array.isArray(substitutions)
      ? substitutions
      : substitutions !== undefined
        ? [substitutions]
        : [String(safeCount)];
    const candidates = [`${baseKey}_${category}`, `${baseKey}_other`, baseKey];
    for (const key of candidates) {
      if (state.messages[key] || state.fallback[key]) return getMessage(key, values);
    }
    return baseKey;
  }

  window.TabManagerI18n = {
    load,
    t: getMessage,
    tPlural: getPluralMessage,
    localizeDocument,
    resolveLocale,
    getIntlLocale,
    getLocale() {
      return state.locale;
    },
  };
})();
