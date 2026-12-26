// In-memory mock of the subset of chrome.* APIs used by lib/* and background.js.
// Intended for unit tests only.

function makeEvent() {
  const listeners = [];
  return {
    addListener(fn) {
      listeners.push(fn);
    },
    removeListener(fn) {
      const index = listeners.indexOf(fn);
      if (index >= 0) listeners.splice(index, 1);
    },
    hasListener(fn) {
      return listeners.includes(fn);
    },
    _listeners: listeners,
    _emit(...args) {
      return listeners.map((fn) => fn(...args));
    },
  };
}

export function createFakeChrome() {
  const state = {
    windows: [],
    tabs: [],
    groups: [],
    storage: {},
    syncStorage: {},
    alarms: new Map(),
    nextTabId: 1,
    nextGroupId: 100,
    nextWindowId: 1,
    sidePanelBehavior: null,
    openedPanels: [],
    contextMenus: [],
  };

  const events = {
    tabsCreated: makeEvent(),
    tabsUpdated: makeEvent(),
    tabsRemoved: makeEvent(),
    tabsActivated: makeEvent(),
    tabsMoved: makeEvent(),
    tabsAttached: makeEvent(),
    tabsDetached: makeEvent(),
    tabsReplaced: makeEvent(),
    groupsCreated: makeEvent(),
    groupsUpdated: makeEvent(),
    groupsRemoved: makeEvent(),
    groupsMoved: makeEvent(),
    windowsCreated: makeEvent(),
    windowsRemoved: makeEvent(),
    storageChanged: makeEvent(),
    alarm: makeEvent(),
    message: makeEvent(),
    installed: makeEvent(),
    startup: makeEvent(),
    actionClicked: makeEvent(),
    command: makeEvent(),
    contextMenuClicked: makeEvent(),
  };

  function normalWindows() {
    return state.windows.filter((win) => win.type === "normal");
  }

  function focusedWindow() {
    const normal = normalWindows();
    return normal.find((win) => win.focused) || normal[0];
  }

  function reindex(windowId) {
    state.tabs
      .filter((tab) => tab.windowId === windowId)
      .sort((a, b) => a.index - b.index)
      .forEach((tab, index) => {
        tab.index = index;
      });
  }

  function liveGroups(windowId) {
    const idsInUse = new Set(
      state.tabs.filter((tab) => tab.groupId !== undefined && tab.groupId !== -1).map((tab) => tab.groupId),
    );
    return state.groups.filter(
      (group) => idsInUse.has(group.id) && (windowId === undefined || group.windowId === windowId),
    );
  }

  function dropEmptyGroups() {
    const idsInUse = new Set(
      state.tabs.filter((tab) => tab.groupId !== undefined && tab.groupId !== -1).map((tab) => tab.groupId),
    );
    for (const group of [...state.groups]) {
      if (!idsInUse.has(group.id)) {
        state.groups = state.groups.filter((entry) => entry.id !== group.id);
        events.groupsRemoved._emit(group);
      }
    }
  }

  function tabSnapshot(tab) {
    return { ...tab };
  }

  function createTabInternal({ windowId, url, active = false, pinned = false, title, groupId = -1, discarded = false, lastAccessed = Date.now() }) {
    const tab = {
      id: state.nextTabId++,
      windowId,
      index: state.tabs.filter((entry) => entry.windowId === windowId).length,
      url,
      title: title ?? url,
      active: Boolean(active),
      pinned: Boolean(pinned),
      discarded: Boolean(discarded),
      groupId,
      lastAccessed,
      favIconUrl: "",
    };
    if (tab.active) {
      for (const other of state.tabs) {
        if (other.windowId === windowId) other.active = false;
      }
    }
    state.tabs.push(tab);
    reindex(windowId);
    events.tabsCreated._emit(tabSnapshot(tab));
    return tab;
  }

  function makeStorageArea(areaName) {
    const storeOf = () => (areaName === "sync" ? state.syncStorage : state.storage);
    return {
      async get(keys) {
        const store = storeOf();
        if (keys === undefined || keys === null) return { ...store };
        if (typeof keys === "string") {
          return keys in store ? { [keys]: store[keys] } : {};
        }
        if (Array.isArray(keys)) {
          const result = {};
          for (const key of keys) {
            if (key in store) result[key] = store[key];
          }
          return result;
        }
        const result = {};
        if (typeof keys === "object") {
          for (const [key, fallback] of Object.entries(keys)) {
            result[key] = key in store ? store[key] : fallback;
          }
        }
        return result;
      },
      async set(items) {
        const store = storeOf();
        const changes = {};
        for (const [key, value] of Object.entries(items)) {
          changes[key] = { oldValue: store[key], newValue: value };
          store[key] = value;
        }
        events.storageChanged._emit(changes, areaName);
      },
      async remove(keys) {
        const store = storeOf();
        const list = Array.isArray(keys) ? keys : [keys];
        const changes = {};
        for (const key of list) {
          if (key in store) {
            changes[key] = { oldValue: store[key], newValue: undefined };
            delete store[key];
          }
        }
        events.storageChanged._emit(changes, areaName);
      },
    };
  }

  const chrome = {
    storage: {
      local: makeStorageArea("local"),
      sync: makeStorageArea("sync"),
      onChanged: events.storageChanged,
    },
    i18n: {
      getMessage(key) {
        return key;
      },
      getUILanguage() {
        return "en";
      },
    },
    contextMenus: {
      onClicked: events.contextMenuClicked,
      removeAll(callback) {
        state.contextMenus = [];
        if (typeof callback === "function") callback();
      },
      create(props, callback) {
        state.contextMenus.push({ ...props });
        if (typeof callback === "function") callback();
      },
    },
    commands: {
      onCommand: events.command,
    },

    tabs: {
      onCreated: events.tabsCreated,
      onUpdated: events.tabsUpdated,
      onRemoved: events.tabsRemoved,
      onActivated: events.tabsActivated,
      onMoved: events.tabsMoved,
      onAttached: events.tabsAttached,
      onDetached: events.tabsDetached,
      onReplaced: events.tabsReplaced,
      async query(queryInfo = {}) {
        return state.tabs
          .filter((tab) => {
            if (queryInfo.windowId !== undefined && tab.windowId !== queryInfo.windowId) return false;
            if (queryInfo.active !== undefined && tab.active !== queryInfo.active) return false;
            if (queryInfo.pinned !== undefined && tab.pinned !== queryInfo.pinned) return false;
            if (queryInfo.windowType !== undefined) {
              const win = state.windows.find((entry) => entry.id === tab.windowId);
              if (!win || win.type !== queryInfo.windowType) return false;
            }
            return true;
          })
          .sort((a, b) => a.index - b.index)
          .map(tabSnapshot);
      },
      async get(tabId) {
        const tab = state.tabs.find((entry) => entry.id === tabId);
        if (!tab) throw new Error(`No tab with id: ${tabId}`);
        return tabSnapshot(tab);
      },
      async create(createInfo = {}) {
        let windowId = createInfo.windowId;
        if (windowId === undefined) {
          const win = focusedWindow();
          if (!win) throw new Error("No current window");
          windowId = win.id;
        }
        const win = state.windows.find((entry) => entry.id === windowId);
        if (!win) throw new Error(`No window with id: ${windowId}`);
        const tab = createTabInternal({
          windowId,
          url: createInfo.url ?? "chrome://newtab/",
          active: createInfo.active ?? true,
          pinned: createInfo.pinned ?? false,
        });
        if (tab.active) {
          events.tabsActivated._emit({ tabId: tab.id, windowId });
        }
        return tabSnapshot(tab);
      },
      async remove(tabIds) {
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        for (const id of ids) {
          const index = state.tabs.findIndex((entry) => entry.id === id);
          if (index < 0) throw new Error(`No tab with id: ${id}`);
          const [tab] = state.tabs.splice(index, 1);
          events.tabsRemoved._emit(tab.id, { windowId: tab.windowId, isWindowClosing: false });
          dropEmptyGroups();
          reindex(tab.windowId);
          const remaining = state.tabs.filter((entry) => entry.windowId === tab.windowId);
          if (tab.active && remaining.length) {
            remaining.sort((a, b) => a.index - b.index);
            remaining[0].active = true;
          }
        }
      },
      async discard(tabId) {
        const tab = state.tabs.find((entry) => entry.id === tabId);
        if (!tab) throw new Error(`No tab with id: ${tabId}`);
        if (tab.active) throw new Error("Cannot discard active tab");
        if (tab.discarded) throw new Error("Tab is already discarded");
        tab.discarded = true;
        return tabSnapshot(tab);
      },
      async update(tabId, updateInfo = {}) {
        const tab = state.tabs.find((entry) => entry.id === tabId);
        if (!tab) throw new Error(`No tab with id: ${tabId}`);
        Object.assign(tab, updateInfo);
        events.tabsUpdated._emit(tab.id, updateInfo, tabSnapshot(tab));
        return tabSnapshot(tab);
      },
      async group(options = {}) {
        const tabIds = Array.isArray(options.tabIds) ? options.tabIds : [options.tabIds];
        const tabs = tabIds.map((id) => {
          const tab = state.tabs.find((entry) => entry.id === id);
          if (!tab) throw new Error(`No tab with id: ${id}`);
          if (tab.pinned) throw new Error("Cannot group pinned tab");
          return tab;
        });
        let groupId = options.groupId;
        if (groupId === -1 || groupId === undefined) {
          const windowId = tabs[0]?.windowId;
          groupId = state.nextGroupId++;
          const group = { id: groupId, windowId, title: "", color: "grey", collapsed: false };
          state.groups.push(group);
          events.groupsCreated._emit(group);
        } else {
          const group = state.groups.find((entry) => entry.id === groupId);
          if (!group) throw new Error(`No group with id: ${groupId}`);
          for (const tab of tabs) {
            if (tab.windowId !== group.windowId) throw new Error("Tabs must be in the same window as group");
          }
        }
        for (const tab of tabs) {
          tab.groupId = groupId;
          events.tabsUpdated._emit(tab.id, { groupId }, tabSnapshot(tab));
        }
        dropEmptyGroups();
        return groupId;
      },
      async ungroup(tabIds) {
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        for (const id of ids) {
          const tab = state.tabs.find((entry) => entry.id === id);
          if (!tab) throw new Error(`No tab with id: ${id}`);
          tab.groupId = -1;
        }
        dropEmptyGroups();
      },
    },

    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      onCreated: events.groupsCreated,
      onUpdated: events.groupsUpdated,
      onRemoved: events.groupsRemoved,
      onMoved: events.groupsMoved,
      async query(queryInfo = {}) {
        return liveGroups(queryInfo.windowId).map((group) => ({ ...group }));
      },
      async update(groupId, updateInfo = {}) {
        const group = state.groups.find((entry) => entry.id === groupId);
        if (!group) throw new Error(`No group with id: ${groupId}`);
        Object.assign(group, updateInfo);
        events.groupsUpdated._emit({ ...group });
        return { ...group };
      },
    },

    windows: {
      onCreated: events.windowsCreated,
      onRemoved: events.windowsRemoved,
      async get(windowId) {
        const win = state.windows.find((entry) => entry.id === windowId);
        if (!win) throw new Error(`No window with id: ${windowId}`);
        return { ...win };
      },
      async getCurrent() {
        const win = focusedWindow();
        if (!win) throw new Error("No current window");
        return { ...win };
      },
      async getLastFocused({ windowTypes } = {}) {
        const windows = normalWindows().filter(
          (win) => !windowTypes || windowTypes.includes(win.type),
        );
        const win = windows.find((entry) => entry.focused) || windows[0];
        if (!win) throw new Error("No last focused window");
        return { ...win };
      },
      async getAll({ windowTypes } = {}) {
        return state.windows
          .filter((win) => !windowTypes || windowTypes.includes(win.type))
          .map((win) => ({ ...win }));
      },
      async create({ url, focused = true } = {}) {
        const win = { id: state.nextWindowId++, type: "normal", focused: false };
        state.windows.push(win);
        if (focused) {
          for (const other of state.windows) other.focused = other.id === win.id;
        }
        const tab = createTabInternal({ windowId: win.id, url: url ?? "chrome://newtab/", active: true });
        return { ...win, tabs: [tabSnapshot(tab)] };
      },
      async update(windowId, updateInfo = {}) {
        const win = state.windows.find((entry) => entry.id === windowId);
        if (!win) throw new Error(`No window with id: ${windowId}`);
        if (updateInfo.focused) {
          for (const other of state.windows) other.focused = other.id === windowId;
        }
        Object.assign(win, { ...updateInfo, focused: updateInfo.focused ?? win.focused });
        return { ...win };
      },
    },

    alarms: {
      onAlarm: events.alarm,
      async get(name) {
        return state.alarms.get(name);
      },
      async create(name, info = {}) {
        const alarm = {
          name,
          scheduledTime: Date.now() + (info.delayInMinutes ?? info.periodInMinutes ?? 1) * 60_000,
          periodInMinutes: info.periodInMinutes,
        };
        state.alarms.set(name, alarm);
        return alarm;
      },
      async clear(name) {
        return state.alarms.delete(name);
      },
    },

    sidePanel: {
      async setPanelBehavior(behavior) {
        state.sidePanelBehavior = behavior;
      },
      async open(options) {
        state.openedPanels.push(options);
      },
    },

    action: {
      onClicked: events.actionClicked,
    },

    runtime: {
      onMessage: events.message,
      onInstalled: events.installed,
      onStartup: events.startup,
      onConnect: makeEvent(),
      lastError: null,
    },
  };

  function addWindow({ id, type = "normal", focused = false } = {}) {
    const win = { id: id ?? state.nextWindowId++, type, focused };
    state.windows.push(win);
    return win;
  }

  function addTab(overrides = {}) {
    const windowId = overrides.windowId ?? normalWindows()[0]?.id ?? addWindow().id;
    const tab = {
      windowId,
      url: overrides.url ?? "https://example.com/",
      title: overrides.title,
      active: false,
      pinned: false,
      groupId: -1,
      discarded: false,
      lastAccessed: Date.now(),
      ...overrides,
    };
    return createTabInternal(tab);
  }

  function addGroup({ id, windowId, title = "", color = "grey", tabIds = [] } = {}) {
    const groupId = id ?? state.nextGroupId++;
    const group = { id: groupId, windowId, title, color, collapsed: false };
    state.groups.push(group);
    for (const tabId of tabIds) {
      const tab = state.tabs.find((entry) => entry.id === tabId);
      if (tab) tab.groupId = groupId;
    }
    return group;
  }

  return { chrome, state, events, addWindow, addTab, addGroup };
}

export function sendMessageToBackground(listener, message) {
  return new Promise((resolve) => {
    const returned = listener(message, {}, (response) => resolve(response));
    if (returned !== true) {
      // Handler responded synchronously or did not handle the message.
      // If it already responded, resolve got the value; otherwise resolve undefined.
      queueMicrotask(() => {
        if (returned === false) resolve(undefined);
      });
    }
  });
}

export async function waitFor(predicate, { timeoutMs = 1500, intervalMs = 10 } = {}) {
  const started = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
