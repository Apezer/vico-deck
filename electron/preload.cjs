const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("vico", {
  cable: {
    setup:() => ipcRenderer.invoke("cable:setup"),
    cancelSetup:() => ipcRenderer.send("cable:setup-cancel"),
    probe:() => ipcRenderer.invoke("cable:probe"),
    start:id => ipcRenderer.invoke("cable:start", id),
    pcm:(id, bytes) => ipcRenderer.send("cable:pcm", id, bytes),
    stop:id => ipcRenderer.send("cable:stop", id),
    onLost:callback => {
      const listener = (_, id) => callback(id);
      ipcRenderer.on("cable:lost", listener);
      return () => ipcRenderer.removeListener("cable:lost", listener);
    }
  },
  micTest: {
    onLevel:callback => {
      const listener = (_, level) => callback(level);
      ipcRenderer.on("cable-test:level", listener);
      return () => ipcRenderer.removeListener("cable-test:level", listener);
    },
    outputs:() => ipcRenderer.invoke("cable-test:outputs"),
    record:source => ipcRenderer.invoke("cable-test:record", source),
    play:id => ipcRenderer.invoke("cable-test:play", id),
    stop:() => ipcRenderer.invoke("cable-test:stop")
  },
  music: {
    watch: options => ipcRenderer.send("music:watch", options),
    control: action => ipcRenderer.send("music:control", action),
    importLrc: (key, text) => ipcRenderer.invoke("music:import", key, text),
    subscribe(callback) {
      const listener = (_event, value) => callback(value);
      ipcRenderer.on("music:update", listener);
      return () => ipcRenderer.removeListener("music:update", listener);
    }
  },
  getConfig: () => ipcRenderer.invoke("config:get"),
  saveConfig: (config) => ipcRenderer.invoke("config:save", config),
  getAutostart: () => ipcRenderer.invoke("autostart:get"),
  setAutostart: (enabled) => ipcRenderer.invoke("autostart:set", enabled),
  minimize: () => ipcRenderer.invoke("window:minimize"),
  hide: () => ipcRenderer.invoke("window:hide"),
  getVersion: () => ipcRenderer.invoke("app:version"),
  updates: {
    getState: () => ipcRenderer.invoke("updater:state"),
    check: () => ipcRenderer.invoke("updater:check"),
    download: () => ipcRenderer.invoke("updater:download"),
    install: () => ipcRenderer.invoke("updater:install"),
    onStateChanged: (callback) => {
      const listener = (_event, value) => callback(value);
      ipcRenderer.on("updater:state-changed", listener);
      return () => ipcRenderer.removeListener("updater:state-changed", listener);
    }
  },
  onlinePresence: {
    getState: () => ipcRenderer.invoke("online:state"),
    refresh: () => ipcRenderer.invoke("online:refresh"),
    onStateChanged: (callback) => {
      const listener = (_event, value) => callback(value);
      ipcRenderer.on("online:state-changed", listener);
      return () => ipcRenderer.removeListener("online:state-changed", listener);
    }
  },
  firmware: {
    getCatalog: (refresh = false) => ipcRenderer.invoke("firmware:catalog", refresh),
    getBundle: (version, writeMode) => ipcRenderer.invoke("firmware:bundle", version, writeMode),
    selectLocal: (writeMode) => ipcRenderer.invoke("firmware:local-source", writeMode)
  },
  selectDevice: (requestId, deviceId) => ipcRenderer.invoke("device:select", { requestId, deviceId }),
  onDeviceSelection: (callback) => {
    const listener = (_event, request) => callback(request);
    ipcRenderer.on("device:selection-requested", listener);
    return () => ipcRenderer.removeListener("device:selection-requested", listener);
  },
  ble: {
    command: (type, payload = {}) => ipcRenderer.invoke("ble:command", { type, ...payload }),
    onEvent: (callback) => {
      const listener = (_event, value) => callback(value);
      ipcRenderer.on("ble:event", listener);
      return () => ipcRenderer.removeListener("ble:event", listener);
    }
  },
  getClaudeStatus: () => ipcRenderer.invoke("claude:status:get"),
  getClaudeHooksState: () => ipcRenderer.invoke("claude:hooks:get"),
  installClaudeHooks: () => ipcRenderer.invoke("claude:hooks:install"),
  onClaudeStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("claude:status", listener);
    return () => ipcRenderer.removeListener("claude:status", listener);
  },
  getSystemStatus: () => ipcRenderer.invoke("system:status:get"),
  onSystemStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("system:status", listener);
    return () => ipcRenderer.removeListener("system:status", listener);
  },
  openExternal: (url) => ipcRenderer.invoke("external:open", url),
  speech: {
    check: () => ipcRenderer.invoke("speech:check"),
    setProvider: (providerId) => ipcRenderer.invoke("speech:provider:set", providerId),
    saveProvider: (providerId, credential, config) => ipcRenderer.invoke("speech:provider:save", {
      providerId,
      credential,
      config
    }),
    clearCredential: (providerId) => ipcRenderer.invoke("speech:credential:clear", providerId),
    setShortcut: (shortcut) => ipcRenderer.invoke("speech:shortcut:set", shortcut),
    transcribeRecording: (bytes, settings) => ipcRenderer.invoke("speech:recording", bytes, settings),
    transcribeFile: (settings) => ipcRenderer.invoke("speech:file", settings),
    cancel: () => ipcRenderer.invoke("speech:cancel"),
    copyText: (text) => ipcRenderer.invoke("speech:copy", text),
    saveText: (text) => ipcRenderer.invoke("speech:save", text),
    updateShortcutState: (state) => ipcRenderer.invoke("speech:shortcut:state", state),
    completeShortcut: (text) => ipcRenderer.invoke("speech:shortcut:result", text),
    onShortcut: (callback) => {
      const listener = (_event, value) => callback(value);
      ipcRenderer.on("speech:shortcut", listener);
      return () => ipcRenderer.removeListener("speech:shortcut", listener);
    },
    onProgress: (callback) => {
      const listener = (_event, value) => callback(value);
      ipcRenderer.on("speech:progress", listener);
      return () => ipcRenderer.removeListener("speech:progress", listener);
    }
  }
});
