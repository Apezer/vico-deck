const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, shell, dialog, clipboard, safeStorage, globalShortcut, screen } = require("electron");
const { execFile } = require("node:child_process");
const fs = require("fs");
const fsp = require("node:fs/promises");
const path = require("path");
const { promisify } = require("node:util");
const defaultProfiles = require("../shared/default-profiles.json");
const { normalizeProfileInputs } = require("./profile-config.cjs");
const {
  getHooksState,
  installHooks,
  startStatusServer
} = require("./claude-monitor.cjs");
const { startSystemMonitor } = require("./system-monitor.cjs");
const { CredentialStore } = require("./credential-store.cjs");
const { createProviderRegistry } = require("./speech/provider-registry.cjs");
const { SpeechManager } = require("./speech/speech-manager.cjs");
const { SpeechSettingsStore } = require("./speech/speech-settings-store.cjs");
const { autoUpdater } = require("electron-updater");
const { UpdateService } = require("./update-service.cjs");
const { OnlinePresenceService } = require("./online-presence-service.cjs");
const { FirmwareService } = require("./firmware-service.cjs");
const { parseUsbId, isVicoFirmwarePort, isVicoHidCandidate } = require("./usb-device.cjs");

// 发布版标识必须和安装快捷方式一致；开发版独立分组，避免复用已安装版本的图标。
const windowsAppId = app.isPackaged ? "com.vico.keyboard" : "com.vico.keyboard.dev";
if (process.platform === "win32") app.setAppUserModelId(windowsAppId);

let mainWindow;
let tray;
let isQuitting = false;
let claudeStatusServer;
let systemMonitor;
let speechService;
let speechBusy = false;
let speechOverlayWindow;
let speechOverlayHideTimer;
let speechOverlayReady = false;
let speechOverlayUpdateInFlight = false;
let pendingSpeechOverlayUpdate = null;
// 一次语音会话期间锁定显示器，避免状态切换或鼠标跨屏导致悬浮窗跳动。
let speechOverlayDisplayId = null;
let speechOverlayPositioned = false;
let speechShortcutState = "idle";
let speechTargetWindowHandle = "0";
let speechShortcutRegistered = false;
let activeSpeechShortcut = "CommandOrControl+Alt+I";
let pendingDeviceSelection = null;
let pendingAutomaticBluetoothSelection = null;
let automaticBleAttempt = null;
let deviceSelectionSequence = 0;
let bleBridgeWindow = null;
let bleBridgeReady = null;
let rendererFailureDialogOpen = false;
let updateService;
let firmwareService;
let onlinePresenceService;
let latestClaudeStatus = {
  state: "offline",
  tool: "",
  text: "Waiting for Claude Code",
  event: "None",
  updatedAt: 0
};
let latestSystemStatus = {
  cpu: 0,
  gpu: null,
  memory: 0,
  temperature: null,
  online: true,
  updatedAt: 0
};
const hasSingleInstanceLock = app.requestSingleInstanceLock();
const execFileAsync = promisify(execFile);
const DEFAULT_SPEECH_SHORTCUT = "CommandOrControl+Alt+I";
if (!hasSingleInstanceLock) app.quit();

const defaults = {
  schemaVersion: 5,
  startAtLogin: false,
  minimizeToTray: true,
  closeToTray: true,
  launchMinimized: false,
  autoConnect: true,
  autoStartBleMic: false,
  autoConnectIntervalSeconds: 30,
  onlinePresenceEnabled: true,
  lastTransport: null,
  theme: "dark",
  speechShortcut: DEFAULT_SPEECH_SHORTCUT,
  oledRuntime: { page:"brand", autoClaude:true },
  rgb: { effect:0, brightness:50, speed:100, enabled:true, color:"#D6FF38", randomColor:false },
  activeProfile: "preset-1",
  profiles: structuredClone(defaultProfiles)
};

function configPath() {
  return path.join(app.getPath("userData"), "settings.json");
}

function readConfig() {
  try {
    const saved = JSON.parse(fs.readFileSync(configPath(), "utf8"));
    if (saved.schemaVersion >= 2 && saved.profiles?.length === 5) {
      const profiles = normalizeProfileInputs(saved.profiles, defaultProfiles, {
        replaceTemporaryPlayPause:saved.schemaVersion === 4
      });

      // 早期五预设迁移会将 P5 标记为“旧配置”。该名称只是迁移提示，
      // 不应永久显示为预设名称；保留用户原有按键内容，仅恢复默认名称。
      if (profiles[4]?.name === "旧配置") {
        profiles[4].name = defaultProfiles[4].name;
      }

      return {
        ...structuredClone(defaults),
        ...saved,
        schemaVersion: defaults.schemaVersion,
        profiles
      };
    }

    // 安装新的五槽位固定模型时，将之前的活动布局保存在 P5。
    // P1 始终保留为必需的导航预设。
    const migrated = structuredClone(defaults);
    const legacy = saved.profiles?.find((profile) => profile.id === saved.activeProfile) || saved.profiles?.[0];
    if (legacy?.mappings?.length === 8) {
      migrated.profiles[4] = {
        ...migrated.profiles[4],
        name: defaultProfiles[4].name,
        mappings: structuredClone(legacy.mappings),
        oled: { ...migrated.profiles[4].oled, ...legacy.oled }
      };
    }
    return {
      ...migrated,
      schemaVersion: defaults.schemaVersion,
      profiles: normalizeProfileInputs(migrated.profiles, defaultProfiles),
      startAtLogin: saved.startAtLogin ?? migrated.startAtLogin,
      minimizeToTray: saved.minimizeToTray ?? migrated.minimizeToTray,
      closeToTray: saved.closeToTray ?? migrated.closeToTray,
      launchMinimized: saved.launchMinimized ?? migrated.launchMinimized,
      theme: saved.theme ?? migrated.theme
    };
  } catch (error) {
    const config = structuredClone(defaults);
    // 只有设置文件从未创建时才自动开始。升级用户和读取异常均不强制引导。
    if (error.code === "ENOENT") config.onboarding = { version:1, state:"active", step:"welcome" };
    return config;
  }
}

function writeConfig(config) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(config, null, 2), "utf8");
  return config;
}

function cancelPendingDeviceSelection() {
  if (!pendingDeviceSelection) return;
  pendingDeviceSelection.callback("");
  pendingDeviceSelection = null;
}

/**
 * 自动连接时不打开设备选择窗口，只在扫描结果中接受名称完全匹配的
 * Vico Keyboard。超时后通过空设备 ID 结束本轮 Web Bluetooth 请求。
 */
function finishAutomaticBluetoothSelection(deviceId = "") {
  if (!pendingAutomaticBluetoothSelection) return;
  const { callback, timer } = pendingAutomaticBluetoothSelection;
  pendingAutomaticBluetoothSelection = null;
  clearTimeout(timer);
  callback?.(deviceId);
}

function beginAutomaticBluetoothSelection(timeoutMs = 8000) {
  finishAutomaticBluetoothSelection();
  const timer = setTimeout(() => finishAutomaticBluetoothSelection(), timeoutMs);
  timer.unref?.();
  pendingAutomaticBluetoothSelection = { callback:null, timer };
}

function handleAutomaticBluetoothSelection(devices, callback) {
  if (!pendingAutomaticBluetoothSelection) return false;
  pendingAutomaticBluetoothSelection.callback = callback;
  const keyboard = devices.find((device) => /^vico keyboard$/i.test(device.deviceName || ""));
  if (keyboard?.deviceId) finishAutomaticBluetoothSelection(keyboard.deviceId);
  return true;
}

function requestDeviceSelection(type, devices, callback) {
  const allowedDevices = devices.filter((device) => {
    if (type === "bluetooth") return /^vico keyboard$/i.test(device.deviceName || "");
    if (type === "serial") return isVicoFirmwarePort(device);
    return isVicoHidCandidate(device);
  });
  const normalized = allowedDevices.map((device) => {
    const isBluetooth = type === "bluetooth";
    const isSerial = type === "serial";
    const name = isBluetooth
      ? device.deviceName
      : isSerial
        ? device.displayName || device.portName
        : device.productName || device.name;
    const vendorId = parseUsbId(device.vendorId);
    const productId = parseUsbId(device.productId);
    return {
      id:isSerial ? device.portId : device.deviceId,
      name:name || (isBluetooth ? "未命名蓝牙设备" : isSerial ? "ESP32-S3 下载端口" : "未命名 HID 设备"),
      portName:isSerial ? device.portName || "" : "",
      vendorId,
      productId,
      recommended:isSerial
        ? isVicoFirmwarePort(device) || /vico|esp32/i.test(name || "")
        : /vico keyboard|vico/i.test(name || "")
    };
  }).sort((a, b) => Number(b.recommended) - Number(a.recommended));

  if (type === "bluetooth" && pendingDeviceSelection?.type === "bluetooth") {
    pendingDeviceSelection.callback = callback;
    pendingDeviceSelection.deviceIds = new Set(normalized.map((device) => device.id));
    sendToMainWindow("device:selection-requested", {
      requestId: pendingDeviceSelection.requestId,
      type,
      devices: normalized
    });
    return;
  }

  cancelPendingDeviceSelection();
  const requestId = `${type}-${Date.now()}-${deviceSelectionSequence += 1}`;
  pendingDeviceSelection = {
    requestId,
    type,
    callback,
    deviceIds: new Set(normalized.map((device) => device.id))
  };
  sendToMainWindow("device:selection-requested", {
    requestId,
    type,
    devices: normalized
  });
}

/**
 * 创建只负责 Web Bluetooth 的隐藏窗口。
 * 物理断线时销毁该窗口，可以连同 Chromium 的失效 GATT 对象一起释放；
 * 主界面及用户配置不会因此刷新。
 */
function createBleBridgeWindow() {
  if (bleBridgeWindow && !bleBridgeWindow.isDestroyed()) return bleBridgeReady;
  bleBridgeWindow = new BrowserWindow({
    width: 320,
    height: 200,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "ble-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  const bridge = bleBridgeWindow;
  bridge.webContents.on("select-bluetooth-device", (event, deviceList, callback) => {
    event.preventDefault();
    if (bridge !== bleBridgeWindow) return callback("");
    if (handleAutomaticBluetoothSelection(deviceList, callback)) return;
    requestDeviceSelection("bluetooth", deviceList, callback);
  });
  // USB 可能在页面加载期间就绪。窗口关闭时也要结束等待，并处理被中断的加载。
  bleBridgeReady = Promise.race([
    bridge.loadFile(path.join(__dirname, "ble-bridge.html")),
    new Promise(resolve => bridge.once("closed", resolve))
  ]);
  bridge.on("closed", () => {
    if (bleBridgeWindow !== bridge) return;
    destroyBleBridgeWindow();
  });
  return bleBridgeReady;
}

function destroyBleBridgeWindow({ defer = false } = {}) {
  // 立刻解除旧窗口的所有权；延后销毁时不能复用或误关新建的窗口。
  const bridge = bleBridgeWindow;
  bleBridgeWindow = null;
  bleBridgeReady = null;
  automaticBleAttempt?.cancel();
  automaticBleAttempt = null;
  finishAutomaticBluetoothSelection();
  if (pendingDeviceSelection?.type === "bluetooth") cancelPendingDeviceSelection();
  const dispose = () => {
    if (bridge && !bridge.isDestroyed()) bridge.destroy();
  };
  if (defer) setImmediate(dispose);
  else dispose();
}

async function runBleBridgeCommand(request) {
  // 仅终止同一轮自动发现。无论正在加载、扫描还是发现 GATT 服务，都释放旧窗口。
  if (request?.type === "cancel-auto-connect") {
    if (!automaticBleAttempt || automaticBleAttempt.id !== request.attemptId) return false;
    destroyBleBridgeWindow();
    return true;
  }
  const allowedCommands = new Set(["restore", "auto-connect", "connect", "disconnect", "write"]);
  if (!request || !allowedCommands.has(request.type)) throw new Error("蓝牙命令无效");
  if (request.type === "write") {
    if (!Array.isArray(request.packets) || request.packets.length > 64) throw new Error("蓝牙数据无效");
    request = {
      type:"write",
      packets:request.packets.map((packet) => {
        if (!Array.isArray(packet) || packet.length > 512) throw new Error("蓝牙数据包无效");
        return packet.map((value) => Number(value) & 0xff);
      })
    };
  }
  const automatic = request.type === "auto-connect" ? { id:request.attemptId } : null;
  if (automatic && (pendingDeviceSelection || automaticBleAttempt)) return { state:"disconnected" };
  const ready = createBleBridgeWindow();
  const bridge = bleBridgeWindow;
  if (automatic) {
    // WebContents 被销毁后，原生 GATT 请求不一定会返回，主动结束对应的 IPC。
    automatic.cancelled = new Promise(resolve => {
      automatic.cancel = () => resolve({ state:"disconnected" });
    });
    automaticBleAttempt = automatic;
  }
  const serialized = JSON.stringify(request).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
  try {
    await ready;
    if (automatic && automaticBleAttempt !== automatic) return { state:"disconnected" };
    if (bridge !== bleBridgeWindow) {
      throw new Error("蓝牙连接已取消");
    }
    if (automatic) beginAutomaticBluetoothSelection();
    const result = bridge.webContents.executeJavaScript(
      `window.vicoBleBridge.execute(${serialized})`,
      true
    );
    return await (automatic ? Promise.race([result, automatic.cancelled]) : result);
  } finally {
    if (automatic && automaticBleAttempt === automatic) {
      automaticBleAttempt = null;
      finishAutomaticBluetoothSelection();
    }
  }
}

function createWindow({ forceShow = false } = {}) {
  const config = readConfig();
  // 任务栏需要可由 Windows 直接读取的文件，不能指向 app.asar 内的资源。
  const iconRoot = app.isPackaged ? process.resourcesPath : app.getAppPath();
  const iconPath = path.join(iconRoot, "asserts", "vico-keyboard-rounded.ico");
  const shouldShow = forceShow || !(config.launchMinimized && process.argv.includes("--hidden"));
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1060,
    minHeight: 680,
    show: false,
    backgroundColor: "#090b0f",
    icon: iconPath,
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#090b0f", symbolColor: "#8a919e", height: 46 },
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  // 在首次显示前指定独立的圆角图标路径，避免任务栏复用旧图标或 EXE 的缓存。
  if (process.platform === "win32") {
    mainWindow.setAppDetails({
      appId: windowsAppId,
      appIconPath: iconPath,
      appIconIndex: 0,
      relaunchDisplayName: app.isPackaged ? "VicoDeck" : "VicoDeck (开发版)",
      relaunchCommand: app.isPackaged
        ? `"${process.execPath}"`
        : `"${process.execPath}" "${app.getAppPath()}"`
    });
  }
  if (shouldShow) mainWindow.show();

  // Web Bluetooth 的设备选择事件属于发起请求的 WebContents，而不是 Session。
  // 扫描期间 Electron 会多次触发该事件，requestDeviceSelection() 会复用同一请求
  // 并持续更新软件内的设备列表，直到用户选择设备或主动取消。
  mainWindow.webContents.on("select-bluetooth-device", (event, deviceList, callback) => {
    event.preventDefault();
    requestDeviceSelection("bluetooth", deviceList, callback);
  });

  // 渲染进程崩溃时直接给出可恢复提示。这里只显示本次错误，不创建日志文件，
  // details 仅用于帮助用户截图反馈崩溃原因和退出码。
  mainWindow.webContents.on("did-start-loading", stopMicServices);
  mainWindow.webContents.once("destroyed", stopMicServices);
  mainWindow.webContents.on("render-process-gone", async (_event, details) => {
    stopMicServices();
    if (isQuitting || rendererFailureDialogOpen || details.reason === "clean-exit") return;
    rendererFailureDialogOpen = true;
    try {
      const options = {
        type:"error",
        title:"VicoDeck 显示异常",
        message:"VicoDeck 的界面进程意外停止",
        detail:`原因：${details.reason || "unknown"}\n退出码：${details.exitCode ?? "unknown"}\n\n可以重新加载界面继续使用；本提示不会在电脑上生成日志文件。`,
        buttons:["重新加载", "退出软件"],
        defaultId:0,
        cancelId:1,
        noLink:true
      };
      const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      const result = owner
        ? await dialog.showMessageBox(owner, options)
        : await dialog.showMessageBox(options);
      if (result.response === 0) {
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
          mainWindow.webContents.reload();
        } else {
          createWindow({ forceShow:true });
        }
      } else {
        isQuitting = true;
        app.quit();
      }
    } finally {
      rendererFailureDialogOpen = false;
    }
  });

  if (app.isPackaged) {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  } else {
    mainWindow.loadURL("http://localhost:5173");
  }

  mainWindow.on("close", (event) => {
    const current = readConfig();
    if (!isQuitting && current.closeToTray) {
      event.preventDefault();
      mainWindow.hide();
      return;
    }
    if (!isQuitting) {
      // 后台蓝牙桥接窗口也属于 BrowserWindow，因此不能依赖 window-all-closed
      // 判断主窗口关闭。关闭托盘模式时直接退出整个应用并清理后台服务。
      event.preventDefault();
      isQuitting = true;
      app.quit();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
    cancelPendingDeviceSelection();
  });

  return mainWindow;
}

/** 显示可用的主窗口；原窗口已销毁时重新创建，避免托盘回调访问失效对象。 */
function showMainWindow() {
  if (isQuitting) return null;
  if (!app.isReady()) {
    app.whenReady().then(showMainWindow);
    return null;
  }
  if (!mainWindow || mainWindow.isDestroyed()) createWindow({ forceShow:true });
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  return mainWindow;
}

/**
 * 向主窗口发送消息。重新创建窗口时等待页面加载完成，确保渲染进程已注册监听器。
 */
function sendToMainWindow(channel, payload) {
  const target = showMainWindow();
  if (!target) return;
  const send = () => {
    if (!target.isDestroyed()) target.webContents.send(channel, payload);
  };
  if (target.webContents.isLoading()) target.webContents.once("did-finish-load", send);
  else send();
}

function createTray() {
  const iconPath = path.join(__dirname, "..", "asserts", "vico-keyboard.png");
  const icon = nativeImage.createFromPath(iconPath).resize({ width: 20, height: 20 });
  tray = new Tray(icon);
  tray.setToolTip("VicoDeck");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "打开 VicoDeck", click:showMainWindow },
    { type: "separator" },
    { label: "退出", click: () => { isQuitting = true; app.quit(); } }
  ]));
  tray.on("double-click", showMainWindow);
}

function parseSpeechShortcut(value) {
  if (typeof value !== "string" || value.length > 64) throw new Error("快捷键格式无效");
  const tokens = value.split("+").map((token) => token.trim()).filter(Boolean);
  const modifiers = new Set();
  let primaryKey = "";
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (["commandorcontrol", "control", "ctrl"].includes(lower)) modifiers.add("CommandOrControl");
    else if (["alt", "option"].includes(lower)) modifiers.add("Alt");
    else if (lower === "shift") modifiers.add("Shift");
    else if (["super", "meta"].includes(lower)) modifiers.add("Super");
    else if (!primaryKey) primaryKey = token.length === 1 ? token.toUpperCase() : token;
    else throw new Error("快捷键只能包含一个普通按键");
  }
  if (!modifiers.size || !primaryKey) throw new Error("快捷键必须包含修饰键和一个普通按键");

  const namedKeys = new Map([
    ["space", ["Space", 0x20]], ["tab", ["Tab", 0x09]], ["enter", ["Enter", 0x0d]],
    ["escape", ["Escape", 0x1b]], ["backspace", ["Backspace", 0x08]],
    ["delete", ["Delete", 0x2e]], ["insert", ["Insert", 0x2d]],
    ["home", ["Home", 0x24]], ["end", ["End", 0x23]],
    ["pageup", ["PageUp", 0x21]], ["pagedown", ["PageDown", 0x22]],
    ["up", ["Up", 0x26]], ["down", ["Down", 0x28]],
    ["left", ["Left", 0x25]], ["right", ["Right", 0x27]]
  ]);
  let canonicalKey;
  let primaryVirtualKey;
  if (/^[A-Z0-9]$/.test(primaryKey)) {
    canonicalKey = primaryKey;
    primaryVirtualKey = primaryKey.charCodeAt(0);
  } else if (/^F(?:[1-9]|1[0-9]|2[0-4])$/i.test(primaryKey)) {
    const number = Number(primaryKey.slice(1));
    canonicalKey = `F${number}`;
    primaryVirtualKey = 0x6f + number;
  } else {
    const named = namedKeys.get(primaryKey.toLowerCase());
    if (!named) throw new Error("暂不支持这个普通按键，请使用字母、数字、F1～F24 或常用功能键");
    [canonicalKey, primaryVirtualKey] = named;
  }

  const order = ["CommandOrControl", "Alt", "Shift", "Super"];
  const canonicalModifiers = order.filter((modifier) => modifiers.has(modifier));
  const modifierVirtualKeys = canonicalModifiers.map((modifier) => ({
    CommandOrControl:0x11,
    Alt:0x12,
    Shift:0x10,
    Super:0x5b
  })[modifier]);
  return {
    accelerator:[...canonicalModifiers, canonicalKey].join("+"),
    virtualKeys:[...modifierVirtualKeys, primaryVirtualKey]
  };
}

function shortcutLabel(value = activeSpeechShortcut) {
  return value.replace("CommandOrControl", "Ctrl").replaceAll("+", " + ");
}

function registerSpeechShortcut(value) {
  const parsed = parseSpeechShortcut(value);
  if (parsed.accelerator === activeSpeechShortcut && globalShortcut.isRegistered(activeSpeechShortcut)) {
    speechShortcutRegistered = true;
    return { shortcut:activeSpeechShortcut, registered:true };
  }
  const registered = globalShortcut.register(parsed.accelerator, () => {
    handleSpeechShortcut().catch((error) => {
      speechShortcutState = "idle";
      updateSpeechOverlay("error", "语音快捷键失败", error.message || "请重试", 2600);
    });
  });
  if (!registered) throw new Error("快捷键已被其他软件占用，请换一个组合键");
  if (speechShortcutRegistered && activeSpeechShortcut !== parsed.accelerator) {
    globalShortcut.unregister(activeSpeechShortcut);
  }
  activeSpeechShortcut = parsed.accelerator;
  speechShortcutRegistered = true;
  return { shortcut:activeSpeechShortcut, registered:true };
}

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;
  const speechUserData = app.getPath("userData");
  speechService = new SpeechManager({
    providers:createProviderRegistry(),
    credentialStores:{
      // 豆包继续使用旧路径，现有用户升级后无需重新输入 API Key。
      doubao:new CredentialStore(path.join(speechUserData, "doubao-api-key.bin"), safeStorage),
      dashscope:new CredentialStore(path.join(speechUserData, "speech-credentials", "dashscope-api-key.bin"), safeStorage),
      mimo:new CredentialStore(path.join(speechUserData, "speech-credentials", "mimo-api-key.bin"), safeStorage),
      "mimo-token-plan":new CredentialStore(path.join(speechUserData, "speech-credentials", "mimo-token-plan-api-key.bin"), safeStorage)
    },
    settingsStore:new SpeechSettingsStore(path.join(speechUserData, "speech-settings.json"))
  });
  speechService.onProgress = (progress) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("speech:progress", progress);
    if (speechShortcutState === "processing" && progress?.event === "partial-result") {
      const partialText = String(progress.text || "").trim();
      if (partialText) {
        updateSpeechOverlay(
          "processing",
          "正在流式识别",
          partialText.length > 34 ? `…${partialText.slice(-34)}` : partialText
        );
      }
    }
  };

  createWindow();
  createTray();
  updateService = new UpdateService({ app, autoUpdater, getWindow:() => mainWindow });
  updateService.start();
  firmwareService = new FirmwareService();
  onlinePresenceService = new OnlinePresenceService({
    appVersion:app.getVersion(),
    storagePath:path.join(speechUserData, "online-presence.json"),
    onState:(state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("online:state-changed", state);
      }
    }
  });
  onlinePresenceService.configure(readConfig().onlinePresenceEnabled !== false);
  try {
    registerSpeechShortcut(readConfig().speechShortcut || DEFAULT_SPEECH_SHORTCUT);
  } catch {
    activeSpeechShortcut = DEFAULT_SPEECH_SHORTCUT;
    try { registerSpeechShortcut(DEFAULT_SPEECH_SHORTCUT); } catch { speechShortcutRegistered = false; }
  }

  claudeStatusServer = startStatusServer((status) => {
    latestClaudeStatus = status;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("claude:status", status);
    }
  });
  systemMonitor = startSystemMonitor((status) => {
    latestSystemStatus = status;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("system:status", status);
    }
  });

  // WebHID 访问仅限用户明确选择的设备。
  const deviceSession = mainWindow.webContents.session;
  deviceSession.setPermissionCheckHandler((_wc, permission) =>
    permission === "hid" || permission === "serial" || permission === "bluetooth" ||
      permission === "bluetoothScanning" || permission === "media"
  );
  deviceSession.setDevicePermissionHandler((details) =>
    details.deviceType === "hid" || details.deviceType === "serial" || details.deviceType === "bluetooth"
  );
  // 语音输入页只申请麦克风权限，不允许摄像头等其他媒体权限。
  deviceSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const bluetoothWindow = bleBridgeWindow && webContents === bleBridgeWindow.webContents;
    if (bluetoothWindow && (permission === "bluetooth" || permission === "bluetoothScanning")) {
      callback(true);
      return;
    }
    if (webContents === mainWindow.webContents && permission === "serial") {
      callback(true);
      return;
    }
    const mediaTypes = details?.mediaTypes || [];
    const audioOnly = mediaTypes.length > 0 && mediaTypes.every((type) => type === "audio");
    callback(webContents === mainWindow.webContents && permission === "media" && audioOnly);
  });
  deviceSession.on("select-hid-device", (event, details, callback) => {
    event.preventDefault();
    requestDeviceSelection("usb", details.deviceList, callback);
  });
  deviceSession.on("select-serial-port", (event, portList, webContents, callback) => {
    event.preventDefault();
    if (webContents !== mainWindow.webContents) {
      callback("");
      return;
    }
    requestDeviceSelection("serial", portList, callback);
  });
  app.on("activate", () => {
    showMainWindow();
  });
});

app.on("second-instance", () => {
  showMainWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    const config = readConfig();
    if (!config.closeToTray) app.quit();
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  claudeStatusServer?.close();
  systemMonitor?.close();
  speechService?.cancel();
  onlinePresenceService?.stop();
  updateService?.stop();
  destroyBleBridgeWindow();
});

require("./music/service.cjs").install({ app, ipcMain, window:() => mainWindow });
const cable = require("./cable.cjs").install({ app, ipcMain, window:() => mainWindow });
const micTest = require("./cable-test.cjs").install({ app, ipcMain, window:() => mainWindow });
const cableSetup = require("./cable-setup.cjs").install({ app, ipcMain, window:() => mainWindow });

function stopMicServices() {
  micTest.stop();
  cable.stop();
  cableSetup.stop();
}

ipcMain.handle("config:get", () => readConfig());
ipcMain.handle("config:save", (_event, config) => {
  const saved = writeConfig(config);
  onlinePresenceService?.configure(saved.onlinePresenceEnabled !== false);
  return saved;
});
ipcMain.handle("autostart:get", () => app.getLoginItemSettings().openAtLogin);
ipcMain.handle("autostart:set", (_event, enabled) => {
  app.setLoginItemSettings({
    openAtLogin: enabled,
    openAsHidden: enabled,
    args: enabled ? ["--hidden"] : []
  });
  const config = readConfig();
  config.startAtLogin = enabled;
  writeConfig(config);
  return app.getLoginItemSettings().openAtLogin;
});
ipcMain.handle("window:minimize", () => mainWindow.minimize());
ipcMain.handle("window:hide", () => mainWindow.hide());
ipcMain.handle("app:version", () => app.getVersion());
ipcMain.handle("online:state", () => onlinePresenceService?.snapshot() || {
  status:"disabled", online:null, updatedAt:0, message:"在线统计服务正在初始化"
});
ipcMain.handle("online:refresh", () => onlinePresenceService?.refresh());
ipcMain.handle("updater:state", () => updateService?.snapshot() || {
  status:"idle",
  currentVersion:app.getVersion(),
  message:"更新服务正在初始化"
});
ipcMain.handle("updater:check", () => updateService.check());
ipcMain.handle("updater:download", () => updateService.download());
ipcMain.handle("updater:install", () => updateService.install());
ipcMain.handle("firmware:catalog", (event, refresh = false) => {
  if (event.sender !== mainWindow?.webContents) throw new Error("不允许的固件目录调用来源");
  return firmwareService.getCatalog(Boolean(refresh));
});
ipcMain.handle("firmware:bundle", (event, version, writeMode) => {
  if (event.sender !== mainWindow?.webContents) throw new Error("不允许的固件下载调用来源");
  return firmwareService.getBundle(version, writeMode);
});
ipcMain.handle("firmware:local-source", async (event, writeMode) => {
  if (event.sender !== mainWindow?.webContents) throw new Error("不允许的本地固件调用来源");
  const result = await dialog.showOpenDialog(mainWindow, {
    title:writeMode === "quick" ? "选择要写入 0x10000 的 BIN 固件" : "选择包含四个 BIN 镜像的文件夹",
    properties:writeMode === "quick" ? ["openFile", "dontAddToRecent"] : ["openDirectory", "dontAddToRecent"],
    filters:writeMode === "quick" ? [{ name:"ESP32 固件", extensions:["bin"] }] : undefined
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return firmwareService.getLocalBundle(result.filePaths[0], writeMode);
});
ipcMain.handle("device:select", (_event, selection) => {
  if (!pendingDeviceSelection || selection?.requestId !== pendingDeviceSelection.requestId) return false;
  const { callback, deviceIds } = pendingDeviceSelection;
  pendingDeviceSelection = null;
  const deviceId = typeof selection.deviceId === "string" && deviceIds.has(selection.deviceId)
    ? selection.deviceId
    : "";
  callback(deviceId);
  return true;
});
ipcMain.handle("ble:command", (event, request) => {
  if (event.sender !== mainWindow?.webContents) throw new Error("不允许的蓝牙调用来源");
  return runBleBridgeCommand(request);
});
ipcMain.on("ble:bridge-event", (event, value) => {
  if (!bleBridgeWindow || event.sender !== bleBridgeWindow.webContents) return;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("ble:event", value);
  if (value?.type === "unexpected-disconnect") {
    destroyBleBridgeWindow({ defer:true });
  }
});
ipcMain.handle("claude:status:get", () => latestClaudeStatus);
ipcMain.handle("system:status:get", () => latestSystemStatus);
ipcMain.handle("claude:hooks:get", () => getHooksState(app.getPath("userData")));
ipcMain.handle("claude:hooks:install", () => installHooks(app.getPath("userData")));
ipcMain.handle("external:open", (_event, url) => {
  if (typeof url === "string" && /^https?:\/\//.test(url)) return shell.openExternal(url);
});

function speechResult(operation) {
  return Promise.resolve().then(operation)
    .then((data) => ({ ok:true, data }))
    .catch((error) => ({ ok:false, error:error.message || "语音识别失败" }));
}

/** 创建不会抢走聊天框焦点的桌面语音悬浮窗。 */
function createSpeechOverlay() {
  const overlay = new BrowserWindow({
    width: 300,
    height: 82,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: { contextIsolation:true, nodeIntegration:false }
  });
  speechOverlayWindow = overlay;
  speechOverlayReady = false;
  speechOverlayUpdateInFlight = false;
  pendingSpeechOverlayUpdate = null;
  speechOverlayPositioned = false;
  overlay.setAlwaysOnTop(true, "status");
  overlay.setIgnoreMouseEvents(true);
  const html = `<!doctype html><html><head><meta charset="UTF-8"><style>
    *{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;font-family:"Microsoft YaHei UI",sans-serif}
    #card{height:70px;margin:6px;padding:10px 15px;display:flex;align-items:center;gap:13px;border:1px solid rgba(214,255,56,.42);border-radius:18px;background:rgba(12,16,21,.96);box-shadow:inset 0 1px 0 rgba(255,255,255,.035);color:#edf2f6}
    #icon{position:relative;width:43px;height:43px;flex:none;display:grid;place-items:center;border-radius:50%;background:rgba(214,255,56,.11);color:#d6ff38;box-shadow:0 0 18px rgba(214,255,56,.16)}
    #icon::before{content:"";position:absolute;inset:-6px;padding:2px;border-radius:50%;opacity:0;background:conic-gradient(from 0deg,transparent 0 18%,rgba(214,255,56,.18) 34%,#d6ff38 62%,#fff 72%,transparent 86%);-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;filter:drop-shadow(0 0 4px rgba(214,255,56,.85));pointer-events:none}
    #icon svg{width:23px;height:23px}b,span{display:block}b{font-size:13px;margin-bottom:5px}span{max-width:208px;overflow:hidden;text-overflow:ellipsis;font-size:10px;color:#929da8;white-space:nowrap}
    body[data-state="recording"] #icon{color:#ff7474;background:rgba(255,82,82,.13);animation:recording-glow 1.15s ease-in-out infinite}
    body[data-state="recording"] #card{border-color:rgba(255,102,102,.48)}
    body[data-state="processing"] #icon::before{opacity:1;animation:speech-ring 1.15s linear infinite}
    body[data-state="done"] #icon{color:#d6ff38}body[data-state="error"] #icon{color:#ff7474}
    @keyframes recording-glow{50%{box-shadow:0 0 25px currentColor}}@keyframes speech-ring{to{transform:rotate(360deg)}}
  </style></head><body data-state="recording"><div id="card"><div id="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/></svg></div><div><b id="title">正在录音</b><span id="message">松开快捷键后停止并识别</span></div></div><script>
    window.setSpeechState=(state,title,message)=>{document.body.dataset.state=state;document.getElementById("title").textContent=title;document.getElementById("message").textContent=message};
  </script></body></html>`;
  overlay.on("closed", () => {
    if (speechOverlayWindow !== overlay) return;
    speechOverlayWindow = null;
    speechOverlayReady = false;
    speechOverlayUpdateInFlight = false;
    pendingSpeechOverlayUpdate = null;
    speechOverlayPositioned = false;
  });
  overlay.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(html)}`)
    .then(() => {
      if (speechOverlayWindow !== overlay || overlay.isDestroyed()) return;
      speechOverlayReady = true;
      flushSpeechOverlayUpdate();
    })
    .catch(() => {});
}

/**
 * 串行刷新悬浮窗，并把等待期间到达的多个流式结果合并为最新状态。
 * Electron 在页面尚未加载完成时调用 executeJavaScript() 会为每次调用添加
 * did-stop-loading 监听器，因此这里始终保证最多只有一项脚本正在等待执行。
 */
function flushSpeechOverlayUpdate() {
  const overlay = speechOverlayWindow;
  if (!overlay || overlay.isDestroyed() || !speechOverlayReady ||
      speechOverlayUpdateInFlight || !pendingSpeechOverlayUpdate) return;

  const update = pendingSpeechOverlayUpdate;
  pendingSpeechOverlayUpdate = null;
  speechOverlayUpdateInFlight = true;
  const script = `window.setSpeechState(${JSON.stringify(update.state)},${JSON.stringify(update.title)},${JSON.stringify(update.message)})`;
  overlay.webContents.executeJavaScript(script).catch(() => {}).finally(() => {
    if (speechOverlayWindow !== overlay || overlay.isDestroyed()) return;
    speechOverlayUpdateInFlight = false;
    flushSpeechOverlayUpdate();
  });
}

function placeAndShowSpeechOverlay() {
  if (!speechOverlayWindow || speechOverlayWindow.isDestroyed()) createSpeechOverlay();
  // 一次会话只设置一次窗口坐标。流式结果更新期间重复 setBounds() 会在
  // Windows 非整数 DPI 缩放下反复进行像素换算，表现为浮窗缓慢漂移或抖动。
  if (!speechOverlayPositioned) {
    const displays = screen.getAllDisplays();
    let display = displays.find((item) => String(item.id) === String(speechOverlayDisplayId));
    if (!display) {
      display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      speechOverlayDisplayId = display.id;
    }
    const [width, height] = speechOverlayWindow.getSize();
    const x = Math.round(display.workArea.x + (display.workArea.width - width) / 2);
    const y = Math.round(display.workArea.y + display.workArea.height - height - 26);
    speechOverlayWindow.setBounds({ x, y, width, height }, false);
    speechOverlayPositioned = true;
  }
  if (!speechOverlayWindow.isVisible()) speechOverlayWindow.showInactive();
}

/** 新语音会话只在开始时选择一次鼠标所在显示器。 */
function beginSpeechOverlaySession(state, title, message) {
  speechOverlayDisplayId = null;
  speechOverlayPositioned = false;
  updateSpeechOverlay(state, title, message);
}

function updateSpeechOverlay(state, title, message, hideDelay = 0) {
  clearTimeout(speechOverlayHideTimer);
  placeAndShowSpeechOverlay();
  // 流式结果可能高频到达；尚未显示的旧结果没有排队价值，只保留最新一条。
  pendingSpeechOverlayUpdate = { state, title, message };
  flushSpeechOverlayUpdate();
  if (hideDelay > 0) {
    speechOverlayHideTimer = setTimeout(() => {
      speechOverlayWindow?.hide();
      speechOverlayDisplayId = null;
      speechOverlayPositioned = false;
    }, hideDelay);
  }
}

/** 记录快捷键按下前拥有输入焦点的窗口，识别完成后将焦点还给它。 */
async function getForegroundWindowHandle() {
  const script = "Add-Type 'using System; using System.Runtime.InteropServices; public static class VicoWindow { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); }'; [Console]::Out.Write([VicoWindow]::GetForegroundWindow().ToInt64())";
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide:true, timeout:4000 });
  const value = String(stdout).trim();
  return /^\d+$/.test(value) ? value : "0";
}

/** Electron 只上报全局快捷键按下事件，因此由 Windows 等待组合键释放。 */
async function waitForSpeechShortcutRelease() {
  const keyChecks = parseSpeechShortcut(activeSpeechShortcut).virtualKeys
    .map((key) => `(([VicoKeys]::GetAsyncKeyState(${key}) -band 0x8000) -ne 0)`)
    .join(" -and ");
  const script = `Add-Type 'using System.Runtime.InteropServices; public static class VicoKeys { [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int k); }'; while(${keyChecks}){Start-Sleep -Milliseconds 12}`;
  await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide:true,
    timeout:10 * 60 * 1000
  });
}

/** 恢复原窗口并发送 Ctrl+V；识别文本同时留在剪贴板中作为失败回退。 */
async function pasteSpeechText(text) {
  if (typeof text !== "string" || !text.trim() || text.length > 5e6) throw new Error("识别文本无效");
  clipboard.writeText(text.trim());
  const handle = /^\d+$/.test(speechTargetWindowHandle) ? speechTargetWindowHandle : "0";
  const script = `Add-Type 'using System; using System.Runtime.InteropServices; public static class VicoPaste { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c); [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e); }'; $h=[IntPtr]::new(${handle}); if($h -ne [IntPtr]::Zero){[VicoPaste]::ShowWindowAsync($h,5)|Out-Null;[VicoPaste]::SetForegroundWindow($h)|Out-Null}; Start-Sleep -Milliseconds 140; [VicoPaste]::keybd_event(0x11,0,0,[UIntPtr]::Zero);[VicoPaste]::keybd_event(0x56,0,0,[UIntPtr]::Zero);[VicoPaste]::keybd_event(0x56,0,2,[UIntPtr]::Zero);[VicoPaste]::keybd_event(0x11,0,2,[UIntPtr]::Zero)`;
  await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", script], { windowsHide:true, timeout:5000 });
}

async function handleSpeechShortcut() {
  // 按住快捷键时 Windows 会产生重复按键事件，只处理第一次回调。
  if (speechShortcutState !== "idle") return;

  speechShortcutState = "starting";
  beginSpeechOverlaySession("processing", "正在启动麦克风", `按住 ${shortcutLabel()} 说话`);
  try {
    // 焦点窗口捕获与按键释放监听并行执行，避免 PowerShell 启动时间延迟录音。
    const targetWindowPromise = getForegroundWindowHandle().catch(() => "0");
    const shortcutReleasePromise = waitForSpeechShortcutRelease();
    speechShortcutState = "recording";
    updateSpeechOverlay("recording", "正在录音", `松开 ${shortcutLabel()} 后停止并识别`);
    mainWindow?.webContents.send("speech:shortcut", { action:"start" });
    await shortcutReleasePromise;
    speechTargetWindowHandle = await targetWindowPromise;
    if (speechShortcutState === "recording") {
      speechShortcutState = "processing";
      updateSpeechOverlay("processing", "正在识别", "结果将自动输入到原聊天框");
      mainWindow?.webContents.send("speech:shortcut", { action:"stop" });
    }
  } catch (error) {
    speechShortcutState = "idle";
    updateSpeechOverlay("error", "无法启动语音输入", error.message || "请重试", 2600);
  }
}

function validateSpeechOptions(value = {}) {
  return {
    enableStreaming:Boolean(value.enableStreaming),
    enableDdc:value.enableDdc !== false,
    enablePunc:value.enablePunc !== false,
    enableItn:value.enableItn !== false,
    enableSpeakerInfo:Boolean(value.enableSpeakerInfo),
    enableChannelSplit:Boolean(value.enableChannelSplit),
    enableVad:value.enableVad !== false
  };
}

async function runSpeechExclusive(operation) {
  if (speechBusy) throw new Error("已有语音识别任务正在运行");
  speechBusy = true;
  try {
    return await operation();
  } finally {
    speechBusy = false;
  }
}

async function transcribeSpeechPath(audioPath, options) {
  return speechService.transcribe(audioPath, validateSpeechOptions(options));
}

ipcMain.handle("speech:check", () => speechResult(() => ({
  ...speechService.snapshot(),
  shortcut:activeSpeechShortcut,
  shortcutRegistered:speechShortcutRegistered
})));
ipcMain.handle("speech:provider:set", (_event, providerId) => speechResult(() => {
  if (speechShortcutState !== "idle") throw new Error("请先结束当前录音，再切换语音服务商");
  return {
    ...speechService.setActiveProvider(providerId),
    shortcut:activeSpeechShortcut,
    shortcutRegistered:speechShortcutRegistered
  };
}));
ipcMain.handle("speech:provider:save", (_event, value = {}) => speechResult(() => {
  if (speechShortcutState !== "idle") throw new Error("请先结束当前录音，再修改服务商设置");
  return {
    ...speechService.saveProvider(value.providerId, value),
    shortcut:activeSpeechShortcut,
    shortcutRegistered:speechShortcutRegistered
  };
}));
ipcMain.handle("speech:credential:clear", (_event, providerId) => speechResult(() => {
  if (speechShortcutState !== "idle") throw new Error("请先结束当前录音，再删除服务商密钥");
  return {
    ...speechService.clearCredential(providerId || speechService.snapshot().provider),
    shortcut:activeSpeechShortcut,
    shortcutRegistered:speechShortcutRegistered
  };
}));
ipcMain.handle("speech:shortcut:set", (_event, shortcut) => speechResult(() => {
  if (speechShortcutState !== "idle") throw new Error("请等待当前录音或识别结束后再修改快捷键");
  const result = registerSpeechShortcut(shortcut);
  const config = readConfig();
  writeConfig({ ...config, speechShortcut:result.shortcut });
  return result;
}));
ipcMain.handle("speech:recording", (_event, bytes, options) => speechResult(() =>
  runSpeechExclusive(async () => {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 100 * 1024 * 1024) {
      throw new Error("录音为空或超过 100 MB");
    }
    const tempDirectory = await fsp.mkdtemp(path.join(app.getPath("temp"), "vico-voice-"));
    const audioPath = path.join(tempDirectory, "keyboard-recording.wav");
    try {
      await fsp.writeFile(audioPath, bytes);
      return await transcribeSpeechPath(audioPath, options);
    } finally {
      await fsp.rm(tempDirectory, { recursive:true, force:true, maxRetries:5, retryDelay:100 });
    }
  })));
ipcMain.handle("speech:file", (_event, options) => speechResult(() =>
  runSpeechExclusive(async () => {
    const extensions = speechService.supportedExtensions();
    const result = await dialog.showOpenDialog(mainWindow, {
      title:"选择需要识别的音频",
      properties:["openFile"],
      filters:[{ name:"音频", extensions }]
    });
    if (result.canceled) return null;
    return {
      ...await transcribeSpeechPath(result.filePaths[0], options),
      source:path.basename(result.filePaths[0])
    };
  })));
ipcMain.handle("speech:cancel", () => speechResult(() => speechService?.cancel() || false));
ipcMain.handle("speech:shortcut:state", (_event, value = {}) => speechResult(async () => {
  const state = String(value.state || "");
  const keyboardSource = value.source === "keyboard";
  if (state === "recording") {
    if (keyboardSource && speechShortcutState === "idle") {
      speechTargetWindowHandle = await getForegroundWindowHandle().catch(() => "0");
      speechOverlayDisplayId = null;
      speechOverlayPositioned = false;
    }
    speechShortcutState = "recording";
    updateSpeechOverlay(
      "recording",
      "正在录音",
      keyboardSource ? "松开小键盘语音键后停止并识别" : `松开 ${shortcutLabel()} 后停止并识别`
    );
  } else if (state === "processing") {
    speechShortcutState = "processing";
    updateSpeechOverlay("processing", "正在识别", "结果将自动输入到原聊天框");
  } else if (state === "error") {
    speechShortcutState = "idle";
    speechTargetWindowHandle = "0";
    updateSpeechOverlay("error", "语音输入失败", String(value.message || "请检查麦克风和 API 设置"), 3200);
  }
  return true;
}));
ipcMain.handle("speech:shortcut:result", (_event, text) => speechResult(async () => {
  try {
    await pasteSpeechText(text);
    updateSpeechOverlay("done", "识别完成", "文字已输入到原聊天框", 1500);
    return true;
  } finally {
    speechShortcutState = "idle";
    speechTargetWindowHandle = "0";
  }
}));
ipcMain.handle("speech:copy", (_event, value) => speechResult(() => {
  if (typeof value !== "string" || value.length > 5e6) throw new Error("识别文本无效");
  clipboard.writeText(value);
  return true;
}));
ipcMain.handle("speech:save", (_event, value) => speechResult(async () => {
  if (typeof value !== "string" || value.length > 5e6) throw new Error("识别文本无效");
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath:"语音识别.txt",
    filters:[{ name:"文本", extensions:["txt"] }]
  });
  if (result.canceled) return null;
  await fsp.writeFile(result.filePath, `\ufeff${value}`, "utf8");
  return result.filePath;
}));
