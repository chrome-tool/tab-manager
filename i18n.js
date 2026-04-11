(function () {
  const state = {
    locale: null,
    messages: {},
  };

  function resolveLocale(language) {
    if (language && language !== "system") {
      return language;
    }
    const uiLanguage = (chrome.i18n.getUILanguage() || "en").toLowerCase();
    if (uiLanguage.startsWith("zh")) return "zh_CN";
    if (uiLanguage.startsWith("ja")) return "ja";
    if (uiLanguage.startsWith("es")) return "es";
    if (uiLanguage.startsWith("ko")) return "ko";
    if (uiLanguage.startsWith("fr")) return "fr";
    return "en";
  }

  async function load(language) {
    const locale = resolveLocale(language);
    if (state.locale === locale && Object.keys(state.messages).length) {
      return locale;
    }

    const response = await fetch(
      chrome.runtime.getURL(`_locales/${locale}/messages.json`),
    );
    state.messages = await response.json();
    state.locale = locale;
    return locale;
  }

  function getMessage(key, substitutions) {
    const entry = state.messages[key];
    if (!entry || !entry.message) {
      return key;
    }

    let message = entry.message;
    const values = Array.isArray(substitutions)
      ? substitutions
      : substitutions !== undefined
        ? [substitutions]
        : [];

    values.forEach((value, index) => {
      message = message.replace(
        new RegExp(`\\$${index + 1}\\$`, "g"),
        String(value),
      );
    });

    if (entry.placeholders) {
      Object.entries(entry.placeholders).forEach(([name, config]) => {
        const match = /\$(\d+)/.exec(config.content || "");
        if (!match) return;
        const value = values[Number(match[1]) - 1] ?? "";
        message = message.replace(
          new RegExp(`\\$${name}\\$`, "gi"),
          String(value),
        );
      });
    }

    return message;
  }

  function localizeDocument(root = document) {
    root.documentElement.lang = state.locale || "en";

    root.querySelectorAll("[data-i18n]").forEach((node) => {
      node.textContent = getMessage(node.dataset.i18n);
    });

    root.querySelectorAll("[data-i18n-placeholder]").forEach((node) => {
      node.setAttribute(
        "placeholder",
        getMessage(node.dataset.i18nPlaceholder),
      );
    });

    root.querySelectorAll("[data-i18n-tooltip]").forEach((node) => {
      const tooltip = getMessage(node.dataset.i18nTooltip);
      node.setAttribute("data-tooltip", tooltip);
      node.setAttribute("title", tooltip);
      node.setAttribute("aria-label", tooltip);
    });
  }

  window.TabManagerI18n = {
    load,
    t: getMessage,
    localizeDocument,
    resolveLocale,
    getLocale() {
      return state.locale;
    },
  };
})();
