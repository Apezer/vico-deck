import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  AlertTriangle, BatteryMedium, Check, Bluetooth, Calculator, ChevronDown, CircleHelp, Clipboard, Command, Download,
  Eraser, FolderOpen, Gauge, Globe2, Keyboard, Layers3, Mail, Mic, Monitor, Moon, Palette, Pencil,
  Play, Plus, Power, RefreshCw, Rocket, Save, Settings, SlidersHorizontal, AudioLines, Speech,
  Sparkles, Sun, Trash2, Undo2, Upload, Usb, Volume2, WifiOff, X
} from "lucide-react";
import { isVicoUsbDevice, VicoBleDevice, VicoDevice } from "./device";
import ClaudePage from "./ClaudePage";
import MusicPage from "./music/MusicPage";
import { normalizeMusicSettings } from "./music/music";
import { hasMusicShortcut } from "./music/music-shortcut";
import SpeechPage from "./SpeechPage";
import MicrophonePage from "./microphone/MicrophonePage";
import { createMicFeed } from "./microphone/mic-state.js";
import { BleLiveMic } from "./ble-live-mic.js";
import FirmwarePage from "./FirmwarePage";
import SoftwareUpdateDialog, { UpdateAction, UpdateStatus, useSoftwareUpdate } from "./SoftwareUpdate";
import DeviceConnectionCenter, { ConnectionNotice } from "./DeviceConnectionCenter";
import { AUTO_CONNECT_INTERVALS, AutoConnectionManager } from "./auto-connection";
import GlobalSpeechController from "./GlobalSpeechController";
import { useRecorder } from "./useRecorder";
import Onboarding from "./onboarding/Onboarding";
import { useOnboarding } from "./onboarding/useOnboarding";
import LiveOledCanvas, { OledFrameCanvas } from "./LiveOledCanvas";
import OledPixelCanvas from "./OledPixelCanvas";
import { OLED_CONTENT_OPTIONS, renderRuntimePreview } from "./oled-runtime-preview";
import { drawGfxText } from "./gfx-font";
import {
  bitmapFromBase64,
  bitmapToBase64,
  createBlankBitmap,
  getBitmapPixel,
  importImageBitmap,
  invertBitmap,
  ssd1306PageBufferToBitmap
} from "./oled-bitmap";
import { astronautPageFrames } from "./astronaut-animation";
import { encodeVani } from "./animation-format";
import { convertGifFile } from "./gif-converter";
import { compileMapping } from "./profile-protocol";
import { syncLabels } from "./profile-sync";
import { useProfileSync } from "./useProfileSync";
import { createInputFeedback } from "./input-feedback";
import { shortcutDisplayLabel, shortcutFromKeyboardEvent, virtualDesktopActions } from "./key-shortcut";
import { buildPersistentRuntimeBitmapPackets, buildRgbSettingsPacket, buildRuntimeBitmapPackets, buildRuntimeSettingsPacket, buildRuntimeStatusPackets } from "./runtime-protocol";
import defaultProfiles from "../shared/default-profiles.json";
import bongoCatGifUrl from "./assets/gif-examples/bongo-cat.gif?url";
import horseGifUrl from "./assets/gif-examples/horse.gif?url";
import musicCatGifUrl from "./assets/gif-examples/music-cat.gif?url";

const HELP_URL = "https://www.vicovico.xyz/manual.html";

const fallbackConfig = {
  schemaVersion: 5,
  startAtLogin: false, minimizeToTray: true, closeToTray: true,
  autoConnect: true, autoConnectIntervalSeconds: 30, lastTransport: null,
  autoStartBleMic: false,
  onlinePresenceEnabled: true,
  speechShortcut: "CommandOrControl+Alt+I",
  oledRuntime: { page:"brand", autoClaude:true },
  rgb: { effect:0, brightness:50, speed:100, enabled:true, color:"#D6FF38", randomColor:false },
  activeProfile: "preset-1",
  profiles: structuredClone(defaultProfiles)
};

const actionGroups = [
  { label: "键盘", options: [
    ["keyboard", "ARROW_LEFT", "左方向键"], ["keyboard", "ARROW_DOWN", "下方向键"],
    ["keyboard", "ARROW_RIGHT", "右方向键"], ["keyboard", "ARROW_UP", "上方向键"],
    ["keyboard", "ENTER", "Enter"], ["keyboard", "BACKSPACE", "Backspace"],
    ["keyboard", "ESC", "Esc"], ["keyboard", "TAB", "Tab"], ["keyboard", "SPACE", "空格"],
    ["keyboard", "DELETE", "Delete"], ["keyboard", "HOME", "Home"], ["keyboard", "END", "End"],
    ["keyboard", "PAGE_UP", "Page Up"], ["keyboard", "PAGE_DOWN", "Page Down"],
    ["shortcut", "Ctrl+Win", "Ctrl + Win"], ["layer", "FN", "Fn"]
  ]},
  { label: "编辑与办公", options: [
    ["shortcut", "Ctrl+C", "复制"], ["shortcut", "Ctrl+V", "粘贴"], ["shortcut", "Ctrl+X", "剪切"],
    ["shortcut", "Ctrl+Z", "撤销"], ["shortcut", "Ctrl+Shift+Z", "重做"],
    ["shortcut", "Ctrl+S", "保存"], ["shortcut", "Ctrl+F", "查找"], ["shortcut", "Ctrl+A", "全选"]
  ]},
  { label: "媒体", options: [
    ["media", "PREVIOUS_TRACK", "上一曲"], ["media", "PLAY_PAUSE", "播放 / 暂停"],
    ["media", "NEXT_TRACK", "下一曲"], ["media", "STOP", "停止"], ["media", "VOLUME_UP", "音量 +"],
    ["media", "VOLUME_DOWN", "音量 -"], ["media", "MUTE", "静音"]
  ]},
  { label: "语音输入", options: [
    ["voice", "PUSH_TO_TALK", "按住说话"]
  ]},
  { label: "应用与网页", options: [
    ["media", "CALCULATOR", "计算器"], ["system", "FILE_EXPLORER", "文件资源管理器"],
    ["media", "LOCAL_BROWSER", "此电脑"], ["media", "EMAIL_READER", "默认邮件"],
    ["media", "WWW_HOME", "默认浏览器"], ["media", "WWW_SEARCH", "网页搜索"],
    ["media", "WWW_BACK", "网页后退"], ["media", "WWW_BOOKMARKS", "浏览器收藏夹"]
  ]},
  { label: "虚拟桌面", options: virtualDesktopActions },
  { label: "Windows 系统", options: [
    ["system", "LOCK_SCREEN", "锁定屏幕"], ["system", "SHOW_DESKTOP", "显示桌面"],
    ["system", "SCREENSHOT", "截图"], ["system", "WINDOWS_SETTINGS", "Windows 设置"],
    ["system", "TASK_MANAGER", "任务管理器"], ["system", "RUN_DIALOG", "运行"],
    ["system", "CLIPBOARD_HISTORY", "剪贴板历史"], ["system", "WINDOWS_SEARCH", "系统搜索"],
    ["system", "EMOJI_PANEL", "表情面板"], ["system", "DO_NOTHING", "无操作"]
  ]}
];

const physicalKeySlots = [
  { key:8, area:"up" },
  { key:7, area:"left" },
  { key:6, area:"down" },
  { key:5, area:"right" },
  { key:1, area:"aux1" },
  { key:2, area:"aux2" },
  { key:3, area:"aux3" },
  { key:4, area:"enter" }
];

const RGB_EFFECTS = [
  { id:"off", name:"关闭", description:"关闭全部 RGB 灯光并在键盘中记住该状态", className:"off" },
  { id:6, name:"常亮", description:"保持你选择的固定颜色", className:"static" },
  { id:0, name:"彩虹流光", description:"连续变化的全色相渐变", className:"rainbow" },
  { id:1, name:"呼吸", description:"柔和明暗循环", className:"breathing" },
  { id:2, name:"彗星", description:"单点移动并保留拖尾", className:"comet" },
  { id:3, name:"逐键点亮", description:"灯光依次扫过每个按键", className:"wipe" },
  { id:4, name:"火焰", description:"暖色随机闪烁", className:"fire" },
  { id:5, name:"纯色渐变", description:"整块灯光缓慢变色", className:"solid" },
  { id:7, name:"七彩呼吸", description:"每完成一次呼吸后切换一种颜色", className:"rainbow-breathing" },
  { id:8, name:"按键渐隐", description:"按下对应按键时点亮灯珠，然后按设定速度缓慢熄灭", className:"key-fade" }
];

const GIF_EXAMPLES = [
  { id:"astronaut", name:"宇航员", description:"20 帧线条动画", builtIn:true },
  { id:"bongo-cat", name:"Bongo Cat", description:"4 帧敲击动画", url:bongoCatGifUrl },
  { id:"music-cat", name:"Music Cat", description:"16 帧像素猫", url:musicCatGifUrl },
  { id:"horse", name:"奔跑的马", description:"12 帧轮廓动画", url:horseGifUrl, invert:true }
];

function astronautAnimationProject() {
  const pageFrames = astronautPageFrames();
  const delays = Array(pageFrames.length).fill(100);
  return {
    name:"宇航员",
    vani:encodeVani(pageFrames, delays),
    bitmaps:pageFrames.map(ssd1306PageBufferToBitmap),
    delays,
    sourceFrames:pageFrames.length,
    duration:delays.reduce((total, value) => total + value, 0),
    startedAt:Date.now()
  };
}

function animationFrameAt(project, now) {
  if (!project?.bitmaps?.length) return createBlankBitmap();
  const total = project.delays.reduce((sum, delay) => sum + delay, 0) || 1;
  let cursor = Math.max(0, now.getTime() - Number(project.startedAt || 0)) % total;
  for (let index = 0; index < project.bitmaps.length; index += 1) {
    if (cursor < project.delays[index]) return project.bitmaps[index];
    cursor -= project.delays[index];
  }
  return project.bitmaps.at(-1);
}

function colorHueOffset(hexColor) {
  const match = /^#?([0-9a-f]{6})$/i.exec(hexColor || "");
  if (!match) return 0;
  const value = Number.parseInt(match[1], 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta === 0) return -76;
  let hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  hue = Math.round(hue * 60);
  if (hue < 0) hue += 360;
  // 预览图中的基准灯光为约 76° 的黄绿色。
  return hue - 76;
}

function Toggle({ value, onChange, disabled }) {
  return <button disabled={disabled} className={`toggle ${value ? "on" : ""}`} onClick={() => onChange(!value)}><span /></button>;
}

// 复用 OLED 品牌页的 5×7 字形，四个字母加三列间距共 23 列。
function buildWordmark() {
  const bitmap = createBlankBitmap();
  drawGfxText(bitmap, "VICO", 0, 0);
  let path = "";
  for (let y = 0; y < 7; y++) {
    for (let x = 0; x < 23; x++) {
      if (getBitmapPixel(bitmap, x, y)) path += `M${x} ${y}h1v1h-1z`;
    }
  }
  return path;
}

const vicoWordmark = buildWordmark();

function BrandIcon() {
  return <img className="brand-mark" src={`${import.meta.env.BASE_URL}vico-keyboard.png`} alt=""/>;
}

function Brand() {
  return <div className="brand">
    <img className="brand-mark" src={`${import.meta.env.BASE_URL}vico-keycap-v5.png`} alt=""/>
    <div>
      <svg className="brand-wordmark" viewBox="0 0 23 7" width="69" height="21"
        fill="currentColor" shapeRendering="crispEdges" role="img" aria-label="VICO">
        <path d={vicoWordmark}/>
      </svg>
      <small>DECK</small>
    </div>
  </div>;
}

/** Claude Code 官方像素机器人标志；使用 SVG 保证侧边栏小尺寸下仍然清晰。 */
function ClaudeCodeIcon({ size = 18 }) {
  return <svg
    className="claude-code-icon"
    width={size + 4}
    height={size}
    viewBox="3 0 26 16"
    fill="currentColor"
    preserveAspectRatio="none"
    shapeRendering="crispEdges"
    aria-hidden="true"
  >
    <rect x="6" y="1" width="20" height="3"/>
    <rect x="6" y="4" width="3" height="3"/>
    <rect x="11" y="4" width="10" height="3"/>
    <rect x="23" y="4" width="3" height="3"/>
    <rect x="3" y="7" width="26" height="2"/>
    <rect x="4" y="9" width="24" height="1"/>
    <rect x="6" y="10" width="20" height="2"/>
    <rect x="8" y="12" width="1" height="3"/>
    <rect x="11" y="12" width="1" height="3"/>
    <rect x="20" y="12" width="1" height="3"/>
    <rect x="23" y="12" width="1" height="3"/>
  </svg>;
}

function Sidebar({ page, setPage, hasUpdate, onOpenUpdate, micPhase, onStopMic }) {
  const devices = [
    ["keys", Keyboard, "按键配置"], ["oled", Monitor, "OLED 显示"], ["rgb", Palette, "RGB 灯光"],
    ["microphone", Mic, "麦克风"], ["profiles", Layers3, "配置文件"], ["firmware", Download, "固件升级"]
  ];
  const apps = [
    ["music", AudioLines, "音乐律动"], ["claude", ClaudeCodeIcon, "Claude Code"], ["speech", Speech, "语音识别"], ["settings", Settings, "设置"]
  ];
  const openHelp = () => {
    if (window.vico?.openExternal) {
      void window.vico.openExternal(HELP_URL);
      return;
    }
    window.open(HELP_URL, "_blank", "noopener,noreferrer");
  };

  const navButton = ([id, Icon, label]) => (
    <button key={id} data-guide={`nav-${id}`} className={page === id ? "active" : ""} onClick={() => setPage(id)}>
      <Icon size={18}/><span>{label}</span>
    </button>
  );
  return <aside className="sidebar">
    <Brand />
    <nav>
      <p>设备</p>
      {devices.map(navButton)}
      <p>应用</p>
      {apps.map(item => item[0] === "settings" ? (
        <div className="settings-nav" key={item[0]}>
          {navButton(item)}
          {hasUpdate && <button type="button" className="update-badge" onClick={onOpenUpdate}
            aria-label="查看 VicoDeck 新版本" title="查看软件更新">NEW</button>}
        </div>
      ) : navButton(item))}
    </nav>
    {micPhase !== "idle" ? <button type="button" className="sidebar-help wireless-stop" onClick={onStopMic}>
      <Mic size={17}/><span className="sidebar-help-copy"><b>{micPhase === "live" ? "蓝牙正在采音" : micPhase === "paused" ? "通话麦克风已暂停" : "等待开启麦克风"}</b><span>点击停止</span></span>
    </button> : <button type="button" className="sidebar-help" onClick={openHelp} aria-label="打开 Vico Keyboard 在线使用说明">
      <CircleHelp size={17}/><span className="sidebar-help-copy"><b>需要帮助？</b><span>查看连接与固件指南</span></span>
    </button>}
  </aside>;
}

function Header({ usbStatus, bleStatus, bleConnecting, syncState, sync, onOpenConnection }) {
  const usbConnected = usbStatus.state === "connected";
  const usbConnecting = usbStatus.state === "connecting";
  const bleConnected = bleStatus.state === "connected";
  const connected = usbConnected || bleConnected;
  const connecting = usbConnecting || bleConnecting;
  const activeStatus = usbConnected ? usbStatus : bleStatus;
  const mode = usbConnected ? "USB" : bleConnected ? "蓝牙" : null;
  const battery = Number.isFinite(activeStatus?.batteryPercent) ? `${activeStatus.batteryPercent}%` : null;
  return <header className="topbar">
    <div className="crumb"><span>Vico Keyboard</span><ChevronDown size={15}/></div>
    <div className="top-actions">
      <button
        className={`connection-summary ${connected ? "connected" : connecting ? "connecting" : "disconnected"}`}
        data-guide="connection"
        onClick={onOpenConnection}
        aria-haspopup="dialog"
      >
        <span className="connection-summary-icon">{bleConnected || bleConnecting ? <Bluetooth size={16}/> : <Usb size={16}/>}</span>
        <span className="connection-summary-copy">
          <b>{connected ? activeStatus?.name || "Vico Keyboard" : connecting ? "正在连接 Vico Keyboard" : "Vico Keyboard 未连接"}</b>
          <small>{connected ? `${mode}${battery ? ` · ${battery}` : ""}` : connecting ? "请在设备窗口中完成选择" : "USB 或蓝牙"}</small>
        </span>
        <ChevronDown size={14}/>
      </button>
      <button data-guide="sync" className={`connect-btn profile-sync ${syncState}`} onClick={sync}
        title={syncState === "unknown" ? "无法读取键盘配置，点击可写入当前预设" : "仅同步当前预设的按键和旋钮按下功能"}
        disabled={!["dirty", "error", "unknown"].includes(syncState)}>
        {["saving", "checking"].includes(syncState) ? <RefreshCw className="spin" size={15}/> :
          ["synced", "success"].includes(syncState) ? <Check size={15}/> :
          ["error", "invalid", "unknown"].includes(syncState) ? <AlertTriangle size={15}/> : <Save size={15}/>}
        {syncState === "unknown" ? "手动同步" : syncLabels[syncState]}
      </button>
    </div>
  </header>;
}

function DeviceSelectionDialog({ request, onSelect }) {
  if (!request) return null;
  const bluetooth = request.type === "bluetooth";
  const serial = request.type === "serial";
  const formatId = (value) => Number(value || 0).toString(16).toUpperCase().padStart(4, "0");
  return <div className="device-picker-backdrop" onMouseDown={() => onSelect("")}>
    <section className="device-picker" onMouseDown={(event) => event.stopPropagation()}>
      <div className="device-picker-head">
        <div className="device-picker-icon">{bluetooth ? <Bluetooth/> : <Usb/>}</div>
        <div><span>{bluetooth ? "BLUETOOTH GATT" : serial ? "USB FIRMWARE" : "USB WEBHID"}</span><h2>{serial ? "选择固件下载端口" : "选择要连接的设备"}</h2></div>
        <button className="ghost square" onClick={() => onSelect("")}><X size={19}/></button>
      </div>
      <p className="device-picker-help">
        {bluetooth
          ? "这里只显示名称为 Vico Keyboard 的设备。"
          : serial
            ? "这里只显示 Espressif 或 Vico 的 USB 串口；选择后还会验证芯片必须为 ESP32-S3。"
            : "带 USB 麦克风的键盘可能显示为 TinyUSB HID，选择后会自动验证 Vico 固件身份。"}
      </p>
      {serial && <div className="device-picker-port-tip" role="note">
        <AlertTriangle aria-hidden="true"/>
        <div>
          <b>找不到烧录端口？</b>
          <span>请关闭小键盘电源，等待几秒后重新打开，再重新点击“开始 USB 升级”。</span>
        </div>
      </div>}
      <div className="device-picker-list">
        {request.devices.length === 0 && <div className="device-picker-empty">
          {bluetooth
            ? "正在扫描 Vico Keyboard…请确认模式拨片位于 BLE、键盘正在广播，并且 Windows 蓝牙已开启。"
            : serial
              ? "没有发现下载端口。请先将模式拨片切到蓝牙侧并重新插拔 USB；仍未出现时，再按住 BOOT、短按 RST。"
            : "没有发现 Vico Keyboard，请确认模式与连接状态，并重新插拔设备。"}
        </div>}
        {request.devices.map((device) => <button key={device.id} onClick={() => onSelect(device.id)}>
          <span className="device-choice-icon">{bluetooth ? <Bluetooth/> : serial ? <Usb/> : <Keyboard/>}</span>
          <span className="device-choice-copy">
            <b>{device.name}</b>
            <small>{bluetooth ? `设备 ID · ${device.id.slice(-8)}` : `${serial && device.portName ? `${device.portName} · ` : ""}VID ${formatId(device.vendorId)} · PID ${formatId(device.productId)}`}</small>
          </span>
          {device.recommended ? <em>VICO</em> : <small>其他设备</small>}
        </button>)}
      </div>
      <div className="device-picker-foot"><button className="secondary" onClick={() => onSelect("")}>取消</button></div>
    </section>
  </div>;
}

function DeviceHero({ connected, mode, batteryPercent, connecting, onOpenConnection, brandBitmap }) {
  const battery = Number.isFinite(batteryPercent) ? `${batteryPercent}%` : "--%";
  return <section className="device-hero">
    <div>
      <div className="eyebrow"><span className="live-dot"/> VICO 8 · ESP32-S3</div>
      <h1>让每一次触发，<br/><em>都恰到好处。</em></h1>
      <p>8 个可编程按键、可配置旋钮与一块属于你的 OLED。<br/>为常用动作创建更短、更自然的路径。</p>
      {!connected && !connecting && <button className="hero-connect" onClick={onOpenConnection}><Power size={17}/>连接 Vico Keyboard</button>}
    </div>
    <div className="device-visual">
      <div className="glow"/>
      <div className="keyboard-shell">
        <div className="mini-oled" aria-hidden="true"><OledFrameCanvas bitmap={brandBitmap}/></div>
        <span className="mini-key mini-up">↑</span>
        <div className="mini-knob"><i/></div>
        <span className="mini-key mini-left">←</span>
        <span className="mini-key mini-down">↓</span>
        <span className="mini-key mini-right">→</span>
        <span className="mini-key mini-aux1"/>
        <span className="mini-key mini-aux2"/>
        <span className="mini-key mini-aux3"/>
        <span className="mini-key mini-enter">ENTER</span>
      </div>
      <div className="connection-tag">{connected ? <><BatteryMedium size={16}/> {battery} · {mode}</> : connecting ? <><RefreshCw className="spin" size={16}/> 正在连接</> : <><WifiOff size={16}/> 等待连接</>}</div>
    </div>
  </section>;
}

function KeyActionIcon({ type, value }) {
  if (type === "voice") return <Mic/>;
  if (value === "CALCULATOR") return <Calculator/>;
  if (value === "FILE_EXPLORER" || value === "LOCAL_BROWSER") return <FolderOpen/>;
  if (value === "EMAIL_READER") return <Mail/>;
  if (String(value).startsWith("WWW_")) return <Globe2/>;
  if (value === "CLIPBOARD_HISTORY") return <Clipboard/>;
  if (type === "media") return <Volume2/>;
  if (type === "system") return <Power/>;
  return <Command/>;
}

function KeyEditor({ mapping, onClose, onChange }) {
  const [custom, setCustom] = useState(mapping.type === "shortcut" ? mapping.value : "");
  const [capturing, setCapturing] = useState(false);
  const [shortcutMessage, setShortcutMessage] = useState("");
  const captureButton = useRef(null);

  useEffect(() => {
    if (capturing) captureButton.current?.focus();
  }, [capturing]);

  const applyShortcut = (shortcut) => {
    try {
      const next = { ...mapping, type:"shortcut", value:shortcut, label:shortcutDisplayLabel(shortcut) };
      compileMapping(next);
      setCustom(shortcut);
      setShortcutMessage("快捷键已记录，可同步到键盘");
      onChange(next);
    } catch (error) {
      setShortcutMessage(error.message || "快捷键格式无效");
    }
  };

  const captureShortcut = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.code === "Escape" && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey) {
      setCapturing(false);
      setShortcutMessage("已取消录制");
      return;
    }
    const shortcut = shortcutFromKeyboardEvent(event);
    if (!shortcut) {
      setShortcutMessage("请在修饰键后继续按一个普通按键");
      return;
    }
    setCapturing(false);
    applyShortcut(shortcut);
  };

  return <div className="drawer-backdrop" onMouseDown={onClose}>
    <aside className="drawer" onMouseDown={(e) => e.stopPropagation()}>
      <div className="drawer-head"><div><span>{mapping.key === 9 ? "KNOB PRESS" : `KEY ${mapping.key}`}</span><h2>设置按键功能</h2></div><button className="ghost square" aria-label="关闭按键设置" onClick={onClose}><X size={20}/></button></div>
      {actionGroups.map((group) => <section className="action-section" key={group.label}>
        <h3>{group.label}</h3>
        <div className="action-grid">{group.options.map(([type, value, label, hint]) =>
          <button key={value} className={mapping.value === value ? "selected" : ""} onClick={() => {
            setCapturing(false);
            setShortcutMessage("");
            setCustom(type === "shortcut" ? value : "");
            onChange({ ...mapping, type, value, label });
          }}>
            <span><KeyActionIcon type={type} value={value}/></span><b>{label}</b><small>{hint ?? value}</small>
          </button>)}
        </div>
      </section>)}
      <section className="action-section shortcut-recorder-section">
        <h3>录制任意快捷键</h3>
        <button
          ref={captureButton}
          type="button"
          className={`key-shortcut-recorder ${capturing ? "capturing" : ""}`}
          onClick={() => {
            setCapturing(true);
            setShortcutMessage("请直接按下组合键；Esc 取消");
          }}
          onKeyDown={capturing ? captureShortcut : undefined}
        >
          <Command size={18}/>
          <span><b>{capturing ? "正在等待按键…" : shortcutDisplayLabel(custom) || "点击开始录制"}</b><small>{capturing ? "支持 Ctrl、Shift、Alt、Win 与一个普通按键" : "点击后直接按下真实组合键"}</small></span>
        </button>
        <div className="shortcut-input"><Command size={16}/><input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="也可以手动输入，例如 Ctrl+Shift+P"/><button onClick={() => applyShortcut(custom)}>应用</button></div>
        {shortcutMessage && <p className={`shortcut-recorder-message ${/无效|不支持|只能|不能为空/.test(shortcutMessage) ? "error" : ""}`}>{shortcutMessage}</p>}
      </section>
    </aside>
  </div>;
}

function KeysPage({ profile, profiles, syncStates, saveState, selectProfile, updateProfile, rememberMappings, syncing, usbStatus, bleStatus, bleConnecting, onOpenConnection, liveOledFrame, inputRef, onGuidePress, onEditing }) {
  const [selected, setSelected] = useState(null);
  useEffect(() => { onEditing(Boolean(selected)); }, [selected, onEditing]);
  const usbConnected = usbStatus.state === "connected";
  const bleConnected = bleStatus.state === "connected";
  const activeStatus = usbConnected ? usbStatus : bleStatus;
  const current = syncStates[profile.slot];
  const [input, setInput] = useState({ mask:0, angle:0 });
  const source = usbConnected ? "usb" : bleConnected ? "ble" : null;
  const batteryPercent = source ? activeStatus?.batteryPercent : undefined;
  const brandBitmap = useMemo(() => renderRuntimePreview({
    page:"brand", connectionMode:source?.toUpperCase() || "ADV", batteryPercent
  }), [source, batteryPercent]);
  useEffect(() => {
    setInput({ mask:0, angle:0 });
    if (!source) return;
    const feedback = createInputFeedback(setInput);
    inputRef.current = (from, event) => {
      if (from !== source) return;
      feedback.receive(event);
      // 输入快照的第 1～8 位对应按键，第 9 位对应旋钮按下。
      if (event.mask) onGuidePress?.(1 + Math.floor(Math.log2(event.mask)));
    };
    return () => {
      inputRef.current = null;
      feedback.dispose();
    };
  }, [inputRef, source, onGuidePress]);
  const pressed = key => (input.mask & (1 << (key - 1))) !== 0;
  const dot = key => current.changed.includes(key) && <i className="pending-dot" aria-label="未同步" title="未同步"/>;
  const knobMapping = profile.mappings.find((item) => item.key === 9);
  // 每次点选立即保存到本地，整套预设只记录首次修改前的按键。
  const changeMapping = next => {
    rememberMappings(profile);
    updateProfile({ ...profile, mappings:profile.mappings.map(item => item.key === next.key ? next : item) });
    setSelected(next);
  };
  // 从键盘切换预设时也关闭旧预设的编辑器。
  useEffect(() => { setSelected(null); }, [profile.id]);
  return <>
    <DeviceHero
      connected={usbConnected || bleConnected}
      mode={usbConnected ? "USB" : bleConnected ? "蓝牙" : null}
      batteryPercent={batteryPercent}
      brandBitmap={brandBitmap}
      connecting={usbStatus.state === "connecting" || bleConnecting}
      onOpenConnection={onOpenConnection}
    />
    <section className="content-section">
      <div className="section-title"><div><p>按键布局</p><h2>选择一个按键进行配置</h2></div><div className="layer-control" data-guide="profiles"><span>当前预设</span><label className="profile-select"><select aria-label="选择当前预设" value={profile.id} onChange={(event) => { setSelected(null); selectProfile(event.target.value); }}>{profiles.map((item) => <option className={syncStates[item.slot].pending ? "pending" : ""} key={item.id} value={item.id}>P{item.slot + 1} · {item.name}{syncStates[item.slot].pending ? "  ●" : ""}</option>)}</select><ChevronDown size={14}/></label></div></div>
      <div className="sync-note" role="status">
        {saveState === "failed" ? "本地保存失败，请检查磁盘权限" : current.pending ? <>
          <i className="pending-dot"/>
          {current.changed.length > 0 && `${current.changed.length} 个按键有修改 · `}
          {saveState === "saved" ? "已保存到本地" : "正在保存到本地"}，尚未同步到键盘
          {current.state === "offline" && !current.localOnly && "（与上次连接时比较）"}
        </> : current.state === "unknown" ? "无法核对键盘配置，可重新连接或手动同步" :
          current.state === "offline" ? "连接键盘后可检查同步状态" : syncLabels[current.state]}
        {current.restoreMappings && <button type="button" className="discard-mappings" disabled={syncing}
          title="取消当前预设所有未同步的按键和旋钮修改，不会写入键盘"
          onClick={() => updateProfile({ ...profile, mappings:current.restoreMappings })}>
          <Undo2 size={13}/>取消修改
        </button>}
      </div>
      <div className="physical-key-layout">
        <div className="layout-oled">
          <LiveOledCanvas frame={usbConnected ? liveOledFrame : null} brandBitmap={brandBitmap}/>
        </div>
        {knobMapping && <button data-guide="key-9" type="button" className="layout-knob" data-held={pressed(9)} onClick={() => setSelected(knobMapping)}>
          {dot(9)}<div style={{ "--knob-angle":input.angle + "deg" }}/><span>旋钮按下</span><b>{knobMapping.label}</b><small>{knobMapping.value}</small>
        </button>}
        {physicalKeySlots.map((slot) => {
          const mapping = profile.mappings.find((item) => item.key === slot.key);
          if (!mapping) return null;
          return <button
            key={mapping.key}
            data-guide={`key-${mapping.key}`}
            className={`key-card physical-key-card slot-${slot.area}`}
            data-held={pressed(mapping.key)}
            onClick={() => setSelected(mapping)}
          >
            <div className="key-top"><span>KEY {mapping.key}{dot(mapping.key)}</span><SlidersHorizontal size={15}/></div>
            <div className={`keycap ${slot.area === "enter" ? "tall" : ""}`}><b>{mapping.label.length <= 4 ? mapping.label : mapping.key}</b><i/></div>
            <b className="action-label">{mapping.label}</b><small>{mapping.value}</small>
          </button>;
        })}
      </div>
    </section>
    {selected && profile.mappings.includes(selected) && <KeyEditor mapping={selected}
      onClose={() => setSelected(null)} onChange={changeMapping}/>}
  </>;
}

function OledPage({
  profile, updateProfile, runtime, updateRuntime, systemStatus, claudeStatus,
  usbStatus,
  deviceConnected, deviceMode, batteryPercent, batteryMillivolts,
  onOpenConnection,
  onSaveCustomBitmap, savingCustomBitmap,
  onUploadAnimation, onDeleteAnimation, animationUploading, animationUploadProgress
}) {
  const oled = profile.oled;
  const usbConnected = usbStatus?.state === "connected";
  const [tool, setTool] = useState("draw");
  const [importMessage, setImportMessage] = useState("");
  const [previewNow, setPreviewNow] = useState(() => new Date());
  const [animationProject, setAnimationProject] = useState(astronautAnimationProject);
  const [animationSourceFile, setAnimationSourceFile] = useState(null);
  const [animationConverting, setAnimationConverting] = useState(false);
  const [animationMessage, setAnimationMessage] = useState("当前使用内置宇航员示例");
  const [animationOptions, setAnimationOptions] = useState({
    fit:"balanced", zoom:140, background:"black", dither:"bayer", threshold:128, invert:false, maximumFps:10
  });
  const imageInputRef = useRef(null);
  const gifInputRef = useRef(null);
  const set = (patch) => updateProfile({ ...profile, oled: { ...oled, ...patch } });
  const setBitmap = (bitmap) => set({ mode:"custom", bitmap });
  const selectContent = (page) => {
    if (page === "custom" && oled.mode !== "custom") {
      set({ mode:"custom", bitmap:oled.bitmap || bitmapToBase64(createBlankBitmap()) });
    }
    // 自定义画布必须保持可见，不能被后台 Coding 状态临时覆盖。
    updateRuntime({ ...runtime, page, autoClaude:page === "custom" ? false : runtime.autoClaude });
  };
  const importImage = async (event) => {
    const [file] = event.target.files || [];
    event.target.value = "";
    if (!file) return;
    try {
      const bitmap = await importImageBitmap(file);
      setBitmap(bitmapToBase64(bitmap));
      setImportMessage(`${file.name} 已转换为 1-bit 位图`);
    } catch (error) {
      setImportMessage(error.message);
    }
  };
  const selectedPage = runtime.page === "auto" ? "brand" : runtime.page;
  const claudeOverrides = selectedPage !== "custom" && runtime.autoClaude && (
    ["ready", "working", "tool", "waiting", "error"].includes(claudeStatus?.state) ||
    (claudeStatus?.state === "done" && Date.now() - Number(claudeStatus.updatedAt || 0) < 5000)
  );
  const previewPage = claudeOverrides ? "claude" : selectedPage;
  const convertAnimation = async (file, optionOverrides = {}) => {
    if (!file) return;
    setAnimationConverting(true);
    setAnimationMessage("正在解析 GIF…");
    try {
      const options = { ...animationOptions, ...optionOverrides };
      const converted = await convertGifFile(file, options);
      setAnimationSourceFile(file);
      setAnimationProject({ ...converted, name:file.name, startedAt:Date.now() });
      setAnimationMessage(
        `${converted.sourceFrames} 原始帧 → ${converted.bitmaps.length} OLED 帧 · ` +
        `${Math.ceil(converted.vani.length / 1024)} KiB`
      );
    } catch (error) {
      setAnimationMessage(error.message || "GIF 转换失败");
    } finally {
      setAnimationConverting(false);
    }
  };
  const chooseGifExample = async (example) => {
    if (example.builtIn) {
      setAnimationSourceFile(null);
      setAnimationProject(astronautAnimationProject());
      setAnimationMessage("宇航员 · 20 帧 · 内置示例");
      return;
    }
    try {
      const response = await fetch(example.url);
      const file = new File([await response.blob()], `${example.id}.gif`, { type:"image/gif" });
      const nextOptions = { ...animationOptions, invert:Boolean(example.invert) };
      setAnimationOptions(nextOptions);
      await convertAnimation(file, nextOptions);
    } catch (error) {
      setAnimationMessage(error.message || "示例动画读取失败");
    }
  };
  useEffect(() => {
    if (previewPage !== "claude" && previewPage !== "animation") return undefined;
    const interval = previewPage === "animation" ? 50 : 180;
    const timer = setInterval(() => setPreviewNow(new Date()), interval);
    return () => clearInterval(timer);
  }, [previewPage]);
  const runtimePreviewBitmap = useMemo(() => renderRuntimePreview({
    page:previewPage,
    systemStatus,
    claudeStatus,
    profileSlot:profile.slot,
    connected:deviceConnected,
    connectionMode:deviceMode,
    batteryPercent,
    batteryMillivolts,
    now:previewNow
  }), [previewPage, systemStatus, claudeStatus, profile.slot, deviceConnected, deviceMode, batteryPercent, batteryMillivolts, previewNow]);
  const animationPreviewBitmap = useMemo(
    () => animationFrameAt(animationProject, previewNow),
    [animationProject, previewNow]
  );
  const metricValue = (value) => Number.isFinite(value) ? `${Math.round(value)}%` : "--";
  return <section className="page-pad">
    <div className="page-heading oled-page-heading">
      <div className="icon-box"><Monitor/></div>
      <div><span>OLED STUDIO</span><h1>设计你的显示界面</h1><p>预览会实时呈现最终的 128 × 64 单色画面。</p></div>
    </div>
    {!deviceConnected && <ConnectionNotice
      icon={Monitor}
      title="当前仅显示本地预览"
      description="连接 Vico Keyboard 后，OLED 页面、亮度和状态信息会自动同步到小键盘。"
      onOpenConnection={onOpenConnection}
    />}
    <div className="oled-grid">
      <div className="oled-preview-card">
        <div className="card-label"><span>设备实时预览</span><span>128 × 64 · 1-BIT</span></div>
        <OledPixelCanvas
          oled={selectedPage === "custom" ? { ...oled, mode:"custom" } : oled}
          tool={tool}
          onBitmapChange={setBitmap}
          previewBitmap={selectedPage === "custom"
            ? null
            : selectedPage === "animation" && !claudeOverrides
              ? animationPreviewBitmap
              : runtimePreviewBitmap}
        />
        <p>{selectedPage === "custom"
          ? "拖动鼠标绘制；每个小方块对应 OLED 上的一个真实像素。"
          : selectedPage === "animation" && !claudeOverrides
            ? "软件与固件使用同一份 128×64 单色动画帧和播放时间。"
            : claudeOverrides
              ? "Coding 自动覆盖正在生效；结束后会返回所选页面。"
              : "预览和键盘固件使用相同的像素坐标；性能数据约每秒更新一次。"}</p>
      </div>
      <div className="settings-card">
        <h2>显示内容</h2>
        <label htmlFor="oled-content-select">OLED 显示内容</label>
        <div className="oled-select-wrap" data-guide="oled">
          <select id="oled-content-select" value={selectedPage} onChange={(event) => selectContent(event.target.value)}>
            {OLED_CONTENT_OPTIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
          <ChevronDown size={15}/>
        </div>

        {selectedPage === "system" && <div className="performance-live">
          <div className="performance-live-head"><span className="live-dot"/>电脑性能实时数据</div>
          {[["CPU", systemStatus.cpu],["GPU", systemStatus.gpu],["内存", systemStatus.memory]].map(([label, value]) => <div className="performance-metric" key={label}>
            <div><span>{label}</span><b>{metricValue(value)}</b></div>
            <i><span style={{ width:Number.isFinite(value) ? `${Math.max(0, Math.min(100, value))}%` : "0%" }}/></i>
          </div>)}
          <small>{systemStatus.online === false ? "电脑监控服务离线" : "由 VicoDeck 后台服务持续采集"}</small>
        </div>}

        {selectedPage === "animation" && <div className="gif-animation-tools">
          <div className="gif-section-title">示例动画</div>
          <div className="gif-example-grid">
            {GIF_EXAMPLES.map((example) => <button
              type="button"
              key={example.id}
              disabled={animationConverting || animationUploading}
              onClick={() => chooseGifExample(example)}
            >
              <b>{example.name}</b>
              <span>{example.description}</span>
            </button>)}
          </div>

          <div className="gif-section-title">导入与转换</div>
          <div className="gif-action-row">
            <button
              type="button"
              disabled={animationConverting || animationUploading}
              onClick={() => gifInputRef.current?.click()}
            ><Upload size={14}/>选择本地 GIF</button>
            {animationSourceFile && <button
              type="button"
              disabled={animationConverting || animationUploading}
              onClick={() => convertAnimation(animationSourceFile)}
            ><RefreshCw size={14}/>应用参数</button>}
          </div>
          <input
            ref={gifInputRef}
            type="file"
            accept="image/gif,.gif"
            hidden
            onChange={(event) => {
              const [file] = event.target.files || [];
              event.target.value = "";
              if (file) convertAnimation(file);
            }}
          />

          <div className="gif-option-grid">
            <label>画面适配<select value={animationOptions.fit} onChange={(event) => setAnimationOptions((current) => ({ ...current, fit:event.target.value }))}><option value="balanced">均衡放大（推荐）</option><option value="contain">完整显示</option><option value="stretch">不裁剪铺满（会变形）</option><option value="cover">填满裁剪</option></select></label>
            <label>空白背景<select value={animationOptions.background} onChange={(event) => setAnimationOptions((current) => ({ ...current, background:event.target.value }))}><option value="black">黑色</option><option value="white">白色</option></select></label>
            <label>黑白算法<select value={animationOptions.dither} onChange={(event) => setAnimationOptions((current) => ({ ...current, dither:event.target.value }))}><option value="threshold">普通阈值</option><option value="bayer">Bayer 抖动</option><option value="floyd">Floyd-Steinberg</option></select></label>
            <label>最大帧率<select value={animationOptions.maximumFps} onChange={(event) => setAnimationOptions((current) => ({ ...current, maximumFps:Number(event.target.value) }))}><option value="5">5 FPS</option><option value="10">10 FPS</option><option value="15">15 FPS</option></select></label>
            <label className="gif-check"><input type="checkbox" checked={animationOptions.invert} onChange={(event) => setAnimationOptions((current) => ({ ...current, invert:event.target.checked }))}/>反相显示</label>
          </div>
          {animationOptions.fit === "balanced" && <>
            <div className="range-label"><label>放大比例</label><b>{animationOptions.zoom}%</b></div>
            <input className="range" type="range" min="100" max="200" step="5" value={animationOptions.zoom} onChange={(event) => setAnimationOptions((current) => ({ ...current, zoom:Number(event.target.value) }))}/>
          </>}
          <div className="range-label"><label>二值化阈值</label><b>{animationOptions.threshold}</b></div>
          <input className="range" type="range" min="32" max="224" value={animationOptions.threshold} onChange={(event) => setAnimationOptions((current) => ({ ...current, threshold:Number(event.target.value) }))}/>
          <p className="gif-convert-message">{animationConverting ? "正在转换，请稍候…" : animationMessage}</p>

          <button
            className="pixel-save-button"
            disabled={!usbConnected || !usbStatus?.animation?.supported || animationConverting || animationUploading}
            onClick={() => onUploadAnimation(animationProject.vani)}
          >
            {animationUploading ? <RefreshCw className="spin" size={14}/> : <Save size={14}/>}
            {animationUploading ? `正在写入键盘 ${animationUploadProgress}%` : "保存动画到键盘"}
          </button>
          {animationUploading && <div className="gif-upload-progress"><i style={{ width:`${animationUploadProgress}%` }}/></div>}
          <div className="gif-device-state">
            <span>{usbStatus?.animation?.stored
              ? `键盘已保存 ${Math.ceil(usbStatus.animation.storedBytes / 1024)} KiB 动画`
              : "键盘当前使用内置示例"}</span>
            {usbConnected && usbStatus?.animation?.stored && <button
              className="danger-subtle"
              disabled={animationUploading}
              onClick={onDeleteAnimation}
            ><Trash2 size={13}/>删除设备动画</button>}
          </div>
          {!usbConnected && <p className="pixel-help">动画文件较大，第一版需要通过 USB 配置通道保存。</p>}
          {usbConnected && !usbStatus?.animation?.supported && <p className="pixel-help">当前固件不支持动画存储，请先更新键盘固件。</p>}
        </div>}

        {selectedPage === "custom" && <div className="pixel-tools custom-pixel-tools">
          <div className="pixel-tool-row">
            <button className={tool === "draw" ? "active" : ""} onClick={() => setTool("draw")}><Pencil size={14}/>画笔</button>
            <button className={tool === "erase" ? "active" : ""} onClick={() => setTool("erase")}><Eraser size={14}/>橡皮</button>
            <button onClick={() => setBitmap(bitmapToBase64(invertBitmap(bitmapFromBase64(oled.bitmap))))}>反相</button>
          </div>
          <div className="pixel-tool-row">
            <button onClick={() => imageInputRef.current?.click()}><Upload size={14}/>导入图片</button>
            <button className="danger-subtle" onClick={() => setBitmap(bitmapToBase64(createBlankBitmap()))}><Trash2 size={14}/>清空</button>
          </div>
          <button
            className="pixel-save-button"
            disabled={!deviceConnected || savingCustomBitmap}
            onClick={onSaveCustomBitmap}
          >
            {savingCustomBitmap ? <RefreshCw className="spin" size={14}/> : <Save size={14}/>}
            {savingCustomBitmap ? "正在保存…" : "保存到键盘"}
          </button>
          <input ref={imageInputRef} type="file" accept="image/png,image/jpeg,image/webp,image/bmp" hidden onChange={importImage}/>
          <p className="pixel-help">编辑会临时同步到屏幕预览；点击“保存到键盘”后写入设备缓存，断开软件或键盘重启后仍然保留。</p>
          {importMessage && <p className="pixel-import-message">{importMessage}</p>}
        </div>}

        {selectedPage !== "animation" &&
          <div className="setting-row compact"><div><b>Coding 自动覆盖</b><span>{selectedPage === "custom" ? "自定义像素画显示期间保持关闭" : "Claude Code 工作、等待或出错时自动切换到 Coding"}</span></div><Toggle disabled={selectedPage === "custom"} value={runtime.autoClaude} onChange={(value) => updateRuntime({ ...runtime, autoClaude:value })}/></div>
        }
        <div className="runtime-help">选择后会立即通过 USB 或蓝牙同步到键盘；键盘端可使用 Fn + KEY5 切换到下一个 OLED 页面。</div>
        {selectedPage !== "animation" && <>
          <div className="range-label"><label>屏幕亮度</label><b>{oled.brightness}%</b></div><input className="range" type="range" min="10" max="100" value={oled.brightness} onChange={(e) => set({ brightness:Number(e.target.value) })}/>
        </>}
      </div>
    </div>
  </section>;
}

function RgbPage({ settings, updateSettings, usbStatus, bleStatus, onOpenConnection }) {
  const usbConnected = usbStatus?.state === "connected";
  const bleConnected = bleStatus?.state === "connected";
  const connected = usbConnected || bleConnected;
  // “关闭”复用协议中已有的 enabled 位，不占用新的灯效编号。这样旧版固件也
  // 能正确熄灯；再次选择任意灯效时会恢复上一次的亮度、速度和颜色。
  const selectedEffectValue = settings.enabled ? String(settings.effect) : "off";
  const effect = settings.enabled
    ? RGB_EFFECTS.find((item) => item.id === settings.effect) || RGB_EFFECTS[1]
    : RGB_EFFECTS[0];
  const effectIsOff = !settings.enabled;
  const effectIsStatic = settings.effect === 6;
  const effectIsKeyFade = settings.effect === 8;
  const effectUsesSelectedColor = settings.effect === 1 || settings.effect === 6 || effectIsKeyFade;
  const previewDurationSeconds = Math.max(.35, 2.6 * 100 / settings.speed);
  const previewStyle = {
    "--rgb-brightness":settings.enabled ? Math.max(.25, settings.brightness / 100) : 0,
    "--rgb-speed":`${previewDurationSeconds}s`,
    "--rgb-fire-speed":`${Math.max(.12, .9 * 100 / settings.speed)}s`,
    "--rgb-solid-speed":`${Math.max(1.5, 6.2 * 100 / settings.speed)}s`,
    "--rgb-rainbow-breathe-speed":`${Math.max(2.1, 15.6 * 100 / settings.speed)}s`,
    "--rgb-custom-hue":`${colorHueOffset(settings.color)}deg`,
    "--rgb-custom-color":settings.color || "#D6FF38"
  };
  const set = (patch) => updateSettings({ ...settings, ...patch });

  return <section className="page-pad rgb-page">
    <div className="page-heading rgb-page-heading">
      <div className="icon-box"><Palette/></div>
      <div><span>RGB LIGHTING</span><h1>设计你的键盘灯光</h1><p>灯效参数通过 USB 或蓝牙 GATT 实时同步，并保存在键盘中。</p></div>
    </div>

    {!connected && <ConnectionNotice
      icon={Palette}
      title="当前为本地灯效预览"
      description="连接 Vico Keyboard 后，灯效模式、亮度、速度和颜色会自动同步。"
      onOpenConnection={onOpenConnection}
    />}

    <div className="rgb-layout">
      <div className="rgb-preview-card">
        <div className="card-label"><span>灯光实时预览</span><span>8 × WS2812B · GPIO8</span></div>
        <div className={`rgb-product-preview effect-${effect.className} ${effectIsKeyFade && settings.randomColor ? "random-color" : ""} ${settings.enabled ? "enabled" : "disabled"}`} style={previewStyle}>
          <img src={`${import.meta.env.BASE_URL}rgb-keyboard-layout.png`} alt="Vico Keyboard RGB 灯光布局：OLED、八个按键与无灯光旋钮"/>
          <span className="rgb-led-layer" aria-hidden="true">
            {Array.from({ length:8 }, (_, index) => <i
              className={`rgb-led rgb-led-key-${index + 1}`}
              key={index}
              style={{
                "--led-index":index,
                "--led-delay":`${-(previewDurationSeconds * index / 8)}s`,
                "--fire-delay":`${-(index * .11)}s`
              }}
            />)}
          </span>
        </div>
        <div className="rgb-preview-meta"><div><span>当前灯效</span><b>{effect.name}</b></div><div><span>亮度</span><b>{settings.enabled ? `${settings.brightness}%` : "OFF"}</b></div><div><span>速度</span><b>{effectIsOff || effectIsStatic ? "—" : `${settings.speed}%`}</b></div></div>
      </div>

      <div className="rgb-settings-card">
        <div className="rgb-master-row"><div><b>RGB 灯光</b><span>关闭后键盘会立即熄灭并记住设置</span></div><Toggle value={settings.enabled} onChange={(enabled) => set({ enabled })}/></div>
        <h2>灯光模式</h2>
        <div className="rgb-mode-select" data-guide="rgb">
          <select aria-label="选择灯光模式" value={selectedEffectValue} onChange={(event) => {
            const value = event.target.value;
            if (value === "off") set({ enabled:false });
            else set({ effect:Number(value), enabled:true });
          }}>
            {RGB_EFFECTS.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
          </select>
          <ChevronDown size={15}/>
        </div>
        <p className="rgb-mode-description">{effect.description}</p>
        {!effectIsOff && effectUsesSelectedColor && <div className="rgb-color-control">
          <div><label htmlFor="rgb-static-color">{settings.effect === 1 ? "呼吸颜色" : settings.effect === 6 ? "常亮颜色" : "按键颜色"}</label><b>{effectIsKeyFade && settings.randomColor ? "随机" : settings.color?.toUpperCase?.() || "#D6FF38"}</b></div>
          <label className={`rgb-color-picker ${effectIsKeyFade && settings.randomColor ? "disabled" : ""}`} htmlFor="rgb-static-color">
            <input disabled={effectIsKeyFade && settings.randomColor} id="rgb-static-color" type="color" value={settings.color || "#D6FF38"} onChange={(event) => set({ color:event.target.value.toUpperCase() })}/>
            <span style={{ background:settings.color || "#D6FF38" }}/><em>选择颜色</em>
          </label>
          {effectIsKeyFade && <div className="rgb-random-color-row"><div><b>每次随机颜色</b><span>每次按键都生成一种新的颜色</span></div><Toggle value={settings.randomColor === true} onChange={(randomColor) => set({ randomColor })}/></div>}
          <small>{settings.effect === 1 ? "键盘会使用这个颜色完成连续的明暗呼吸。" : settings.effect === 6 ? "键盘会持续保持这个颜色，直到你修改模式或关闭灯光。" : settings.randomColor ? "不同按键可以同时保留各自生成的颜色并独立渐隐。" : "按下哪个按键，就使用这个颜色点亮对应灯珠。"}</small>
        </div>}
        <div className={`rgb-range-control ${effectIsOff ? "disabled" : ""}`}>
          <div><label htmlFor="rgb-brightness">亮度</label><b>{settings.brightness}%</b></div>
          <input id="rgb-brightness" className="range" type="range" min="25" max="100" step="1" value={settings.brightness} onChange={(event) => set({ brightness:Number(event.target.value) })}/>
          <small>较低亮度可以明显延长电池续航。</small>
        </div>
        <div className={`rgb-range-control ${effectIsOff || effectIsStatic ? "disabled" : ""}`}>
          <div><label htmlFor="rgb-speed">动画速度</label><b>{settings.speed}%</b></div>
          <input disabled={effectIsOff || effectIsStatic} id="rgb-speed" className="range" type="range" min="50" max="200" step="5" value={settings.speed} onChange={(event) => set({ speed:Number(event.target.value) })}/>
          <small>{effectIsOff ? "关闭模式不使用动画速度。" : effectIsStatic ? "常亮模式不需要动画速度。" : "100% 为标准速度；仅影响动态灯效。"}</small>
        </div>
        <div className={`rgb-sync-state ${connected ? "online" : ""}`}><i/><span>{connected ? `修改会立即通过 ${usbConnected ? "USB" : "蓝牙 GATT"} 保存到键盘` : "等待连接，设置已保存在软件中"}</span></div>
      </div>
    </div>
  </section>;
}

function ProfilesPage({ config, status, syncStates, syncing, onSelectProfile, onRenameProfile, onSyncCurrent, onSyncAll }) {
  const [editingProfileId, setEditingProfileId] = useState(null);
  const [editingName, setEditingName] = useState("");
  const renameCancelled = useRef(false);
  const connected = status.state === "connected";
  const canWrite = item => ["dirty", "unknown"].includes(item.state);
  const active = config.profiles.find(p => p.id === config.activeProfile) || config.profiles[0];
  const beginRename = (profile) => {
    renameCancelled.current = false;
    setEditingProfileId(profile.id);
    setEditingName(profile.name || "");
  };
  const finishRename = (profile) => {
    if (editingProfileId !== profile.id) return;
    if (renameCancelled.current) {
      renameCancelled.current = false;
      return;
    }
    const name = editingName.trim().slice(0, 24);
    if (name && name !== profile.name) onRenameProfile(profile.id, name);
    setEditingProfileId(null);
    setEditingName("");
  };
  const cancelRename = () => {
    renameCancelled.current = true;
    setEditingProfileId(null);
    setEditingName("");
  };
  return <section className="page-pad">
    <div className="page-heading"><div className="icon-box"><Layers3/></div><div><span>PROFILES</span><h1>五套预设</h1><p>离线切换：Fn + KEY1/2/3 对应 P1/P2/P3，Fn + KEY7/KEY6 对应 P4/P5。</p></div><div className="profile-actions push"><button className="secondary" disabled={!connected || syncing || !canWrite(syncStates[active.slot])} onClick={onSyncCurrent}>同步当前</button><button className="primary" disabled={!connected || syncing || !syncStates.some(canWrite) || syncStates.some(s => s.state === "invalid")} onClick={onSyncAll}>{syncing ? "同步中…" : "同步全部"}</button></div></div>
    <div className="profile-list">{config.profiles.map((p, i) => {
      const item = syncStates[p.slot];
      const syncState = item.pending ? "未同步" : syncLabels[item.state];
      const stateLabel = status.activeProfile === p.slot ? `键盘当前 · ${syncState}` : syncState;
      const editing = editingProfileId === p.id;
      return <div key={p.id} className={`profile-card ${p.id === config.activeProfile ? "active" : ""}`}>
        <div
          className="profile-select-button"
          role="button"
          tabIndex={0}
          onClick={() => onSelectProfile(p.id)}
          onKeyDown={(event) => {
            if (!editing && (event.key === "Enter" || event.key === " ")) onSelectProfile(p.id);
          }}
          aria-label={`编辑 P${i + 1} ${p.name}`}
        >
          <div className="profile-number">0{i+1}</div>
          <div className="profile-copy"><span>{stateLabel}</span>
            {editing
              ? <input
                  className="profile-name-input"
                  value={editingName}
                  maxLength={24}
                  autoFocus
                  aria-label={`修改 P${i + 1} 名称`}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => setEditingName(event.target.value)}
                  onBlur={() => finishRename(p)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                    if (event.key === "Escape") { event.preventDefault(); cancelRename(); }
                  }}
                />
              : <h3>{p.name}</h3>}
            <p>8 个按键 + 旋钮 · P{i + 1} · {p.id === config.activeProfile ? "正在编辑" : "点击编辑"}</p>
          </div>
          <ChevronDown className="profile-chevron"/>
        </div>
        {!editing && <button className="profile-rename-button" aria-label={`重命名 ${p.name}`} title="修改预设名称" onClick={() => beginRename(p)}><Pencil size={14}/></button>}
      </div>;
    })}</div>
  </section>;
}

function shortcutLabel(value) {
  return String(value || "CommandOrControl+Alt+I")
    .replace("CommandOrControl", "Ctrl")
    .replaceAll("+", " + ");
}

function shortcutFromEvent(event) {
  const aliases = {
    " ":"Space", ArrowUp:"Up", ArrowDown:"Down", ArrowLeft:"Left", ArrowRight:"Right",
    Esc:"Escape", Del:"Delete"
  };
  let key = aliases[event.key] || event.key;
  if (["Control", "Alt", "Shift", "Meta"].includes(key)) return null;
  if (/^[a-z0-9]$/i.test(key)) key = key.toUpperCase();
  else if (!/^F(?:[1-9]|1[0-9]|2[0-4])$/i.test(key) &&
      !["Space", "Tab", "Enter", "Escape", "Backspace", "Delete", "Insert", "Home", "End", "PageUp", "PageDown", "Up", "Down", "Left", "Right"].includes(key)) {
    throw new Error("该按键暂不支持，请使用字母、数字、F1～F24 或常用功能键");
  }
  const modifiers = [];
  if (event.ctrlKey) modifiers.push("CommandOrControl");
  if (event.altKey) modifiers.push("Alt");
  if (event.shiftKey) modifiers.push("Shift");
  if (event.metaKey) modifiers.push("Super");
  if (!modifiers.length) throw new Error("快捷键至少需要 Ctrl、Alt、Shift 或 Win 中的一个修饰键");
  return [...modifiers, key].join("+");
}

function SettingsPage({ config, setConfig, version, update, autoConnection, usbStatus, bleStatus, onRetryAutoConnection, onReplayGuide }) {
  const [capturingShortcut, setCapturingShortcut] = useState(false);
  const [shortcutMessage, setShortcutMessage] = useState("");
  const [onlineState, setOnlineState] = useState({
    status:"connecting", online:null, updatedAt:0, message:"正在获取在线人数…"
  });
  const shortcutButton = useRef(null);
  const setAutostart = async (value) => {
    const actual = window.vico ? await window.vico.setAutostart(value) : value;
    setConfig(current => ({ ...current, startAtLogin:actual }));
  };
  const rows = [
    ["开机时启动 VicoDeck", "登录 Windows 后自动在后台运行", config.startAtLogin, setAutostart],
    ["关闭窗口时最小化到托盘", "保持按键服务与设备连接", config.closeToTray, (v) => setConfig({ ...config, closeToTray:v })],
    ["启动时隐藏主窗口", "配合开机自启动安静运行", config.launchMinimized, (v) => setConfig({ ...config, launchMinimized:v })]
  ];
  // 下拉框始终使用配置值。设备已连接时管理器不会重新发布连接状态，
  // 如果优先读取其旧状态，用户刚选择的新间隔会在界面上跳回旧值。
  const configuredAutoConnectInterval = Number(config.autoConnectIntervalSeconds);
  const autoConnectInterval = AUTO_CONNECT_INTERVALS.includes(configuredAutoConnectInterval)
    ? configuredAutoConnectInterval
    : 30;
  const connectedTransport = usbStatus?.state === "connected"
    ? "usb"
    : bleStatus?.state === "connected" ? "ble" : null;
  const connectionIndicatorState = connectedTransport
    ? "connected"
    : usbStatus?.state === "connecting" || bleStatus?.state === "connecting" || autoConnection.state === "connecting"
      ? "connecting"
      : "disconnected";
  const connectionIndicatorLabel = connectionIndicatorState === "connected"
    ? "小键盘已连接"
    : connectionIndicatorState === "connecting" ? "正在连接小键盘" : "小键盘未连接";
  const autoConnectStatus = connectedTransport
    ? connectedTransport === "ble" ? "已通过蓝牙连接" : "已通过 USB 连接"
    : autoConnection.state === "connecting" ? "正在按 USB → 蓝牙顺序搜索小键盘…"
      : autoConnection.state === "retrying" ? `未发现设备，将按 ${autoConnectInterval} 秒间隔继续尝试`
        : autoConnection.state === "paused" ? "已因用户主动断开而暂停"
          : config.autoConnect ? "正在等待已授权的小键盘" : "自动连接已关闭";
  useEffect(() => {
    if (capturingShortcut) shortcutButton.current?.focus();
  }, [capturingShortcut]);
  useEffect(() => {
    window.vico?.onlinePresence?.getState?.().then(setOnlineState).catch(() => {
      setOnlineState({ status:"offline", online:null, updatedAt:0, message:"在线人数暂不可用" });
    });
    return window.vico?.onlinePresence?.onStateChanged?.(setOnlineState);
  }, []);

  const saveShortcut = async (shortcut) => {
    setShortcutMessage("正在注册快捷键…");
    try {
      const response = window.vico?.speech?.setShortcut
        ? await window.vico.speech.setShortcut(shortcut)
        : { ok:true, data:{ shortcut } };
      if (!response?.ok) throw new Error(response?.error || "快捷键注册失败");
      setConfig((current) => ({ ...current, speechShortcut:response.data.shortcut }));
      setShortcutMessage(`已启用 ${shortcutLabel(response.data.shortcut)}`);
    } catch (error) {
      setShortcutMessage(error.message || "快捷键注册失败");
    } finally {
      setCapturingShortcut(false);
    }
  };

  const captureShortcut = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
      setCapturingShortcut(false);
      setShortcutMessage("已取消修改");
      return;
    }
    try {
      const shortcut = shortcutFromEvent(event);
      if (shortcut) saveShortcut(shortcut);
    } catch (error) {
      setShortcutMessage(error.message);
    }
  };

  return <section className="page-pad settings-page">
    <div className="page-heading"><div className="icon-box"><Settings/></div><div><span>PREFERENCES</span><h1>应用设置</h1><p>控制后台服务、启动方式与更新策略。</p></div></div>
    <div className="settings-block">
      <div data-guide="startup">
        <h2>启动与后台</h2>
        {rows.map(([title, sub, value, change]) => <div className="setting-row" key={title}>
          <div><b>{title}</b><span>{sub}</span></div><Toggle value={value} onChange={change}/>
        </div>)}
      </div>
      <div className="setting-row auto-connect-setting" data-guide="auto-connect">
        <div><b className="auto-connect-title"><i className={`auto-connect-indicator ${connectionIndicatorState}`} aria-hidden="true"/><span className="sr-only">{connectionIndicatorLabel}</span>自动连接 Vico Keyboard</b><span>软件启动、键盘唤醒或物理断线后，按 USB → 蓝牙顺序自动发现并连接小键盘</span><small>{autoConnectStatus}</small></div>
        <div className="auto-connect-controls">
          <label><span>尝试间隔</span><select disabled={!config.autoConnect} value={autoConnectInterval} onChange={(event) => setConfig({ ...config, autoConnectIntervalSeconds:Number(event.target.value) })}>{AUTO_CONNECT_INTERVALS.map((seconds) => <option value={seconds} key={seconds}>{seconds < 60 ? `${seconds} 秒` : `${seconds / 60} 分钟`}</option>)}</select></label>
          <button className="secondary" disabled={!config.autoConnect || autoConnection.state === "connecting" || autoConnection.state === "connected"} onClick={onRetryAutoConnection}><RefreshCw size={14}/>立即尝试</button>
          <Toggle value={config.autoConnect} onChange={(value) => setConfig({ ...config, autoConnect:value })}/>
        </div>
      </div>
    </div>
    <div className="settings-block"><h2>语音输入</h2>
      <div className="setting-row speech-shortcut-setting">
        <div><b>按住说话快捷键</b><span>按下开始录音，松开后识别并输入到原聊天框</span>{shortcutMessage && <small>{shortcutMessage}</small>}</div>
        <div className="speech-shortcut-actions">
          <button ref={shortcutButton} className={`shortcut-capture ${capturingShortcut ? "capturing" : ""}`} onClick={() => { setCapturingShortcut(true); setShortcutMessage("请直接按下新的组合键，Esc 取消"); }} onKeyDown={capturingShortcut ? captureShortcut : undefined}>{capturingShortcut ? "请按新快捷键…" : shortcutLabel(config.speechShortcut)}</button>
          {config.speechShortcut !== "CommandOrControl+Alt+I" && <button className="secondary" onClick={() => saveShortcut("CommandOrControl+Alt+I")}>恢复默认</button>}
        </div>
      </div>
    </div>
    <div className="settings-block"><h2>帮助与引导</h2>
      <div className="setting-row"><div><b>新手引导</b><span>跟随高亮提示，了解按键、屏幕、灯光、后台运行和软件更新。</span></div>
        <button className="secondary" onClick={onReplayGuide}><Play size={14}/>重新体验</button>
      </div>
    </div>
    <div className="settings-block"><h2>设备与更新</h2>
      <div className="setting-row update-setting" data-guide="updates">
        <div><b>VicoDeck</b><span>版本 {version} · Electron / WebHID</span>
          <UpdateStatus update={update}/>
        </div>
        <UpdateAction update={update}/>
      </div>
      <div className="setting-row online-presence-setting">
        <div><b className="online-presence-title"><i className={`online-presence-indicator ${onlineState.status}`} aria-hidden="true"/>匿名在线人数</b><span>仅发送随机匿名标识、软件版本和心跳时间，不包含设备信息或使用内容</span><small className={`online-presence-status ${onlineState.status}`}>{config.onlinePresenceEnabled === false ? "匿名在线统计已关闭" : onlineState.message}</small></div>
        <div className="online-presence-controls">
          <span className={`online-count ${onlineState.status}`}>{Number.isInteger(onlineState.online) ? `${onlineState.online} 人在线` : "— 人在线"}</span>
          <button className="secondary" disabled={config.onlinePresenceEnabled === false || onlineState.status === "connecting"} onClick={() => window.vico?.onlinePresence?.refresh?.()} aria-label="刷新在线人数"><RefreshCw className={onlineState.status === "connecting" ? "spin" : ""} size={14}/>刷新</button>
          <Toggle value={config.onlinePresenceEnabled !== false} onChange={(value) => setConfig({ ...config, onlinePresenceEnabled:value })}/>
        </div>
      </div>
      <div className="setting-row"><div><b>设备通信协议</b><span>64-byte HID Feature Report · 草案 v1</span></div><span className="tag">开发模式</span></div>
    </div>
  </section>;
}

export default function App() {
  const [config, setConfig] = useState(null);
  const [page, setPage] = useState("keys");
  const tour = useOnboarding(config, setConfig, page);
  const [status, setStatus] = useState({ state:"disconnected" });
  const [syncing, setSyncing] = useState(false);
  const [saveState, setSaveState] = useState("saving");
  const [toast, setToast] = useState("");
  const [version, setVersion] = useState("0.1.0");
  const [claudeStatus, setClaudeStatus] = useState({ state:"offline", tool:"", text:"Waiting for Claude Code", event:"None", updatedAt:0 });
  const [systemStatus, setSystemStatus] = useState({ cpu:0, gpu:null, memory:0, temperature:null, online:true, updatedAt:0 });
  const [bleStatus, setBleStatus] = useState({ state:"disconnected" });
  const [hooksState, setHooksState] = useState(null);
  const [activity, setActivity] = useState([]);
  const [bleConnecting, setBleConnecting] = useState(false);
  const [savingCustomBitmap, setSavingCustomBitmap] = useState(false);
  const [animationUploading, setAnimationUploading] = useState(false);
  const [animationUploadProgress, setAnimationUploadProgress] = useState(0);
  const [hooksInstalling, setHooksInstalling] = useState(false);
  const [deviceSelection, setDeviceSelection] = useState(null);
  const [connectionCenterOpen, setConnectionCenterOpen] = useState(false);
  const [liveOledFrame, setLiveOledFrame] = useState(null);
  // 断开时清掉上一台设备的画面，重连等待首帧时显示品牌页。
  useEffect(() => {
    if (status.state !== "connected") setLiveOledFrame(null);
  }, [status.state]);
  const inputRef = useRef(null);
  const musicKeyRef = useRef(null);
  const [voiceDeviceEvent, setVoiceDeviceEvent] = useState(null);
  const [voiceTransferActive, setVoiceTransferActive] = useState(false);
  const nativeRecorder = useRecorder({ monitor:false });
  const [changingMic, setChangingMic] = useState(false);
  const [firmwareBusy, setFirmwareBusy] = useState(false);
  const [updateOpen, setUpdateOpen] = useState(false);
  const update = useSoftwareUpdate(firmwareBusy || syncing || animationUploading || changingMic ||
    savingCustomBitmap || voiceTransferActive || nativeRecorder.recording);
  const [autoConnection, setAutoConnection] = useState({ state:"idle", intervalSeconds:30, nextAttemptAt:null });
  const deviceRef = useRef(null);
  const bleDeviceRef = useRef(null);
  const [micFeed] = useState(createMicFeed);
  const micPhase = useSyncExternalStore(micFeed.subscribe, micFeed.phase);
  const autoConnectionRef = useRef(null);
  const connectedTransportRef = useRef(null);
  const voiceTransferActiveRef = useRef(false);
  const saveTimer = useRef(null);
  const savedGuide = useRef(null);
  const savedAutoMic = useRef(false);
  const rgbSyncTimer = useRef(null);
  const lastDeviceProfile = useRef(null);
  const activeOledBitmap = config?.profiles
    ?.find((item) => item.id === config.activeProfile)
    ?.oled?.bitmap;

  useEffect(() => {
    const receiveRuntimeSettings = (oledRuntime) => {
      setConfig((current) => {
        if (!current || (current.oledRuntime?.page === oledRuntime.page &&
            current.oledRuntime?.autoClaude === oledRuntime.autoClaude)) return current;
        return { ...current, oledRuntime };
      });
    };
    const receiveVoiceEvent = (source, event) => {
      // 新固件在录音开始时附带触发键；按住期间不抢走按键页，松开后再展示识别进度。
      if (!event.native && event.type === "recording" && event.triggerKey) {
        inputRef.current?.(source, { mask:1 << (event.triggerKey - 1), timeout:event.maxSeconds * 1000 + 1500 });
      } else if (!event.native && (event.justStopped || event.type === "error" || event.type === "complete")) {
        inputRef.current?.(source, { mask:0 });
      }
      // UAC 音频不占用 Vendor HID，允许 OLED、按键与配置同步继续运行。
      setVoiceTransferActive(!event.native && (event.type === "recording" || event.type === "transfer"));
      setVoiceDeviceEvent({ ...event, receivedAt:Date.now() });
      if (event.type === "recording") {
        window.vico?.speech?.updateShortcutState?.({ state:"recording", source:"keyboard" });
      } else if (event.type === "transfer" && event.recording === false) {
        window.vico?.speech?.updateShortcutState?.({ state:"processing", source:"keyboard" });
      } else if (event.type === "error") {
        window.vico?.speech?.updateShortcutState?.({ state:"error", source:"keyboard", message:event.message });
      }
      if (event.type === "recording" && event.triggerKey && inputRef.current) return;
      if (event.type === "recording" || event.type === "complete" || event.type === "error" ||
          event.justStopped) {
        setPage("speech");
      }
    };
    deviceRef.current = new VicoDevice(setStatus, setLiveOledFrame, receiveRuntimeSettings,
      event => receiveVoiceEvent("usb", event), input => {
        inputRef.current?.("usb", input);
        musicKeyRef.current?.(input);
      }, nativeRecorder);
    bleDeviceRef.current = new VicoBleDevice(setBleStatus, () => {}, receiveRuntimeSettings,
      event => receiveVoiceEvent("ble", event), input => inputRef.current?.("ble", input));
    const ble = bleDeviceRef.current;
    const live = ble.liveMic = new BleLiveMic({
      cable:window.vico?.cable,
      send:packet => ble.sendLiveMicControl(packet),
      onChange:micFeed.publish
    });
    const stopLiveMic = () => live.stop();
    window.addEventListener("pagehide", stopLiveMic);
    autoConnectionRef.current = new AutoConnectionManager({
      restoreUsb:() => deviceRef.current.restore(),
      restoreBle:signal => ble.autoConnect(signal),
      hasUsb:async () => Boolean(navigator.hid && (await navigator.hid.getDevices()).some(isVicoUsbDevice)),
      disconnectUsb:() => deviceRef.current.disconnect(),
      disconnectBle:() => bleDeviceRef.current.disconnect(),
      isConnected:() => Boolean(deviceRef.current?.device?.opened || bleDeviceRef.current?.sessionActive),
      isBusy:() => voiceTransferActiveRef.current,
      onState:setAutoConnection,
      onConnected:(transport) => setConfig((current) => current && current.lastTransport !== transport
        ? { ...current, lastTransport:transport }
        : current)
    });
    Promise.all([
      window.vico?.getConfig?.() || fallbackConfig,
      window.vico?.getAutostart?.() ?? false,
      window.vico?.getVersion?.() || "0.1.0",
      window.vico?.getClaudeStatus?.(),
      window.vico?.getClaudeHooksState?.(),
      window.vico?.getSystemStatus?.()
    ]).then(([saved, autostart, appVersion, initialClaudeStatus, initialHooksState, initialSystemStatus]) => {
      const savedRuntime = saved?.oledRuntime || fallbackConfig.oledRuntime;
      const savedAutoConnectInterval = Number(saved?.autoConnectIntervalSeconds);
      savedAutoMic.current = saved?.autoStartBleMic === true;
      setConfig({
        ...fallbackConfig,
        ...saved,
        bleMicGainDb:live.setGainDb(saved?.bleMicGainDb),
        autoStartBleMic:saved?.autoStartBleMic === true,
        autoConnectIntervalSeconds:AUTO_CONNECT_INTERVALS.includes(savedAutoConnectInterval)
          ? savedAutoConnectInterval
          : fallbackConfig.autoConnectIntervalSeconds,
        lastTransport:saved?.lastTransport === "usb" || saved?.lastTransport === "ble"
          ? saved.lastTransport
          : null,
        oledRuntime:{
          ...savedRuntime,
          page:savedRuntime.page === "auto"
            ? "brand"
            : savedRuntime.page === "astronaut"
              ? "animation"
              : savedRuntime.page
        },
        rgb:{ ...fallbackConfig.rgb, ...(saved?.rgb || {}) },
        music:normalizeMusicSettings(saved?.music),
        startAtLogin:autostart
      });
      setVersion(appVersion);
      if (initialClaudeStatus) {
        setClaudeStatus(initialClaudeStatus);
      }
      setHooksState(initialHooksState || null);
      if (initialSystemStatus) setSystemStatus(initialSystemStatus);
    });

    const removeClaudeListener = window.vico?.onClaudeStatus?.((nextStatus) => {
      setClaudeStatus(nextStatus);
      setActivity((items) => [nextStatus.observed || nextStatus, ...items].slice(0, 10));
    });
    const removeSystemListener = window.vico?.onSystemStatus?.(setSystemStatus);
    const removeDeviceSelectionListener = window.vico?.onDeviceSelection?.(setDeviceSelection);
    // BLE 切换到 USB 时，USB HID 往往晚于 BLE 断线事件才完成枚举。
    // 监听真实的 HID connect 事件，设备一出现就立即重新运行 USB 优先连接流程。
    const handleUsbAvailable = (event) => {
      if (isVicoUsbDevice(event.device)) {
        autoConnectionRef.current?.notifyTransportAvailable();
      }
    };
    navigator.hid?.addEventListener("connect", handleUsbAvailable);
    return () => {
      removeClaudeListener?.();
      removeSystemListener?.();
      removeDeviceSelectionListener?.();
      window.removeEventListener("pagehide", stopLiveMic);
      live.dispose();
      ble.removeBridgeListener?.();
      navigator.hid?.removeEventListener("connect", handleUsbAvailable);
      deviceRef.current?.resetMicrophone();
      autoConnectionRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (!config || !autoConnectionRef.current) return;
    autoConnectionRef.current.configure({
      enabled:config.autoConnect !== false,
      intervalSeconds:config.autoConnectIntervalSeconds,
      lastTransport:config.lastTransport
    });
  }, [config?.autoConnect, config?.autoConnectIntervalSeconds, config?.lastTransport]);

  useEffect(() => {
    voiceTransferActiveRef.current = voiceTransferActive;
    autoConnectionRef.current?.setBusy(voiceTransferActive);
  }, [voiceTransferActive]);

  useEffect(() => {
    // 只有已连接的链路断开才触发切换；扫描失败、取消和 connecting 不能反复触发重连。
    const previous = connectedTransportRef.current;
    const current = status.state === "connected" ? "usb" : bleStatus.state === "connected" ? "ble" : null;
    connectedTransportRef.current = current;
    if (current) autoConnectionRef.current?.notifyConnected(current);
    else if (previous) autoConnectionRef.current?.notifyDisconnected(previous);
  }, [status.state, bleStatus.state, config?.autoConnect]);

  // 不依赖麦克风页是否打开。先完成蓝牙会话登记，且不要与烧录、语音输入抢占设备。
  const micBusy = voiceTransferActive || nativeRecorder.recording || syncing || animationUploading || firmwareBusy || changingMic;
  const bleMicConnected = bleStatus.state === "connected" && status.state !== "connected";
  const bleMicReady = bleStatus.voiceReady === true && !micBusy;
  useEffect(() => {
    void bleDeviceRef.current?.liveMic.syncAutoStart(config?.autoStartBleMic, bleMicConnected, bleMicReady);
  }, [config?.autoStartBleMic, bleMicConnected, bleMicReady]);

  // 本机增益等偏好变化无需触发键盘状态包重发。
  const configReady = Boolean(config);
  useEffect(() => {
    if (!configReady || voiceTransferActive) return;
    const packets = buildRuntimeStatusPackets(claudeStatus, systemStatus);
    deviceRef.current?.writeRuntimePackets(packets).catch(() => {});
    bleDeviceRef.current?.writeRuntimePackets(packets).catch(() => {});
  }, [configReady, claudeStatus, systemStatus, status.state, bleStatus.state, voiceTransferActive]);

  useEffect(() => {
    if (voiceTransferActive) return;
    bleDeviceRef.current?.writeClaudeStatus(claudeStatus).catch(() => {});
  }, [claudeStatus, bleStatus.state, voiceTransferActive]);

  useEffect(() => {
    if (!config?.oledRuntime || voiceTransferActive) return;
    const packet = buildRuntimeSettingsPacket(config.oledRuntime);
    deviceRef.current?.writeRuntimePacket(packet).catch(() => {});
    bleDeviceRef.current?.writeRuntimePacket(packet).catch(() => {});
  }, [config?.oledRuntime, status.state, bleStatus.state, voiceTransferActive]);

  useEffect(() => {
    if (config?.oledRuntime?.page !== "custom" || voiceTransferActive) return;
    const packets = buildRuntimeBitmapPackets(bitmapFromBase64(activeOledBitmap));
    deviceRef.current?.writeRuntimePackets(packets).catch(() => {});
    bleDeviceRef.current?.writeRuntimePackets(packets).catch(() => {});
  }, [config?.oledRuntime?.page, activeOledBitmap, status.state, bleStatus.state, voiceTransferActive]);

  useEffect(() => {
    if (!config?.rgb || voiceTransferActive) return;
    clearTimeout(rgbSyncTimer.current);
    // 滑块拖动时只发送最后一个值，避免大量过期设置堆积在 BLE 写入队列中。
    rgbSyncTimer.current = setTimeout(() => {
      const packet = buildRgbSettingsPacket(config.rgb);
      deviceRef.current?.writeRuntimePacket(packet).catch(() => {});
      bleDeviceRef.current?.writeRuntimePacket(packet).catch(() => {});
    }, 80);
    return () => clearTimeout(rgbSyncTimer.current);
  }, [config?.rgb, status.state, bleStatus.state, voiceTransferActive]);

  useEffect(() => {
    if (!config) return;
    clearTimeout(saveTimer.current);
    let cancelled = false;
    setSaveState("saving");
    const persist = async () => {
      try {
        const saved = await window.vico?.saveConfig?.(config);
        if (saved && !cancelled) {
          savedGuide.current = config.onboarding;
          savedAutoMic.current = config.autoStartBleMic;
        }
        if (!cancelled) setSaveState(saved ? "saved" : "failed");
      } catch {
        if (!cancelled) setSaveState("failed");
      }
    };
    // 关闭自动采音或完成引导后用户可能立即退出；普通设置仍然防抖。
    if (savedAutoMic.current !== config.autoStartBleMic ||
        (config.onboarding && savedGuide.current !== config.onboarding)) void persist();
    else saveTimer.current = setTimeout(persist, 350);
    return () => { cancelled = true; clearTimeout(saveTimer.current); };
  }, [config]);

  const profileDeviceStatus = status.state === "connected"
    ? status
    : bleStatus.state === "connected" ? bleStatus : { state:"disconnected" };

  useEffect(() => {
    if (profileDeviceStatus.state !== "connected" ||
        !Number.isInteger(profileDeviceStatus.activeProfile)) {
      lastDeviceProfile.current = null;
      return;
    }
    if (lastDeviceProfile.current === profileDeviceStatus.activeProfile) return;
    lastDeviceProfile.current = profileDeviceStatus.activeProfile;

    // 让所有页面跟随键盘端发起的预设切换（设置菜单或 Fn 组合键）。
    // 重新连接后也会立即对齐；当设备活动预设没有真正变化时，
    // 该引用可防止软件中的本地编辑选择被覆盖。
    setConfig((current) => {
      if (!current) return current;
      const target = current.profiles.find((item) => item.slot === profileDeviceStatus.activeProfile);
      return target && target.id !== current.activeProfile
        ? { ...current, activeProfile: target.id }
        : current;
    });
  }, [profileDeviceStatus.state, profileDeviceStatus.activeProfile]);

  const transportName = status.state === "connected" ? "usb" : bleStatus.state === "connected" ? "ble" : null;
  const { states:syncStates, feedback, finish, rememberMappings } = useProfileSync(config?.profiles, profileDeviceStatus, transportName);
  const profile = useMemo(() => config?.profiles.find((p) => p.id === config.activeProfile) || config?.profiles[0], [config]);
  if (!config || !profile) return <><GlobalSpeechController/><div className="loading"><BrandIcon/><p>正在准备你的工作台…</p></div></>;

  const currentState = syncStates[profile.slot].state;
  const hasFeedback = feedback?.transport === transportName && feedback.sent.some(p => p.mappings === profile.mappings);
  const syncState = syncing ? "saving" :
    hasFeedback && feedback.success && currentState === "synced" ? "success" :
    hasFeedback && !feedback.success && ["dirty", "unknown"].includes(currentState) ? "error" : currentState;

  const updateProfile = (next) => setConfig((current) => ({
    ...current,
    profiles:current.profiles.map((item) => item.id === next.id ? next : item)
  }));
  const renameProfile = (profileId, name) => setConfig((current) => ({
    ...current,
    profiles:current.profiles.map((item) => item.id === profileId ? { ...item, name } : item)
  }));
  const selectProfile = async (profileId) => {
    const target = config.profiles.find((item) => item.id === profileId);
    if (!target) return;

    // 立即选择以保证编辑操作流畅；USB 或蓝牙配置通道连接时，
    // 同时激活设备上的相同槽位。该命令不会覆盖预设的按键绑定。
    setConfig((current) => current
      ? { ...current, activeProfile: target.id }
      : current);
    const transport = status.state === "connected"
      ? deviceRef.current
      : bleStatus.state === "connected" ? bleDeviceRef.current : null;
    if (!transport) return;

    try {
      await transport.activateProfile(target.slot);
    } catch (error) {
      // 激活失败时恢复设备确认的槽位，避免两端静默显示不同的活动预设。
      const actualSlot = transport.connectedStatus?.activeProfile;
      setConfig((current) => {
        if (!current || !Number.isInteger(actualSlot)) return current;
        const actual = current.profiles.find((item) => item.slot === actualSlot);
        return actual ? { ...current, activeProfile: actual.id } : current;
      });
      setToast(error.message);
    }
  };
  const changeNativeMic = async (enabled) => {
    if (changingMic || voiceTransferActive || nativeRecorder.recording || syncing || animationUploading) return;
    const manager = autoConnectionRef.current;
    const usb = deviceRef.current;
    const current = usb.connectedStatus?.nativeMic;
    if (typeof current !== "boolean" || current === enabled) return;
    setChangingMic(true);
    // 暂停常规重连，避免设备枚举期间抢先尝试蓝牙。
    manager.pauseForManualDisconnect();
    try {
      await usb.setNativeMicrophone(enabled);
      await usb.disconnect();
      const deadline = Date.now() + 15000;
      await new Promise(resolve => setTimeout(resolve, 1000));
      while (Date.now() < deadline) {
        const devices = (await navigator.hid.getDevices()).filter(isVicoUsbDevice);
        if (devices.length > 1) break;
        if (devices.length === 1) {
          const info = await usb.open(devices[0]).catch(() => null);
          if (info) {
            if (info.nativeMic !== enabled) throw new Error("键盘已重连，但麦克风设置未生效");
            setToast(enabled ? "已开启 Windows 原生麦克风" : "已切换到 USB HID 语音输入");
            return;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 600));
      }
      setToast("设置已发送，请从连接设备中重新选择 USB 小键盘");
    } catch (error) {
      setToast(error.message);
    } finally {
      manager.beginManualConnect();
      manager.finishManualConnect(Boolean(usb.connectedStatus), "usb");
      setChangingMic(false);
    }
  };
  const connect = async () => {
    if (changingMic) return false;
    autoConnectionRef.current?.beginManualConnect();
    try {
      await deviceRef.current.request();
      if (bleStatus.state === "connected") bleDeviceRef.current.disconnect();
      autoConnectionRef.current?.finishManualConnect(true, "usb");
      setToast("Vico Keyboard 已通过 USB 连接");
      return true;
    } catch (error) {
      autoConnectionRef.current?.finishManualConnect(false);
      if (error.name !== "NotFoundError") setToast(error.message);
      return false;
    }
  };
  const disconnect = async () => {
    autoConnectionRef.current?.pauseForManualDisconnect();
    try {
      await deviceRef.current.disconnect();
      setToast("USB 配置通道已断开");
      return true;
    } catch (error) {
      setToast(error.message);
      return false;
    }
  };
  const syncProfiles = async (all) => {
    if (syncing || !transportName) return;
    const sent = all ? config.profiles : [profile];
    setSyncing(true);
    try {
      const transport = transportName === "usb" ? deviceRef.current : bleDeviceRef.current;
      if (all) await transport.syncAll(sent, config.activeProfile);
      else await transport.sync(profile);
      finish(sent, true);
      setToast(`${all ? "五套预设" : "当前预设"}已通过${transportName === "usb" ? " USB" : "蓝牙"}同步到键盘`);
    } catch (error) {
      finish(sent, false);
      setToast(error.message);
    } finally { setSyncing(false); }
  };
  const sync = () => syncProfiles(false);
  const syncAll = () => syncProfiles(true);
  const connectBle = async () => {
    if (changingMic) return false;
    autoConnectionRef.current?.beginManualConnect();
    setBleConnecting(true);
    try {
      await bleDeviceRef.current.request();
      if (status.state === "connected") await deviceRef.current.disconnect();
      autoConnectionRef.current?.finishManualConnect(true, "ble");
      setToast("Vico 蓝牙状态通道已连接");
      return true;
    } catch (error) {
      autoConnectionRef.current?.finishManualConnect(false);
      if (error.name !== "NotFoundError") setToast(error.message);
      return false;
    } finally { setBleConnecting(false); }
  };
  const disconnectBle = () => {
    autoConnectionRef.current?.pauseForManualDisconnect();
    bleDeviceRef.current.disconnect();
    setToast("Vico 蓝牙状态通道已断开");
    return true;
  };
  const setLiveMic = async enabled => {
    const ble = bleDeviceRef.current;
    if (!enabled) return ble.liveMic.stop();
    if (micBusy || deviceRef.current.device?.opened) return;
    // 未连接时沿用蓝牙设备选择器。用户取消选择或改切 USB 均不启动采音。
    if (!ble.sessionActive && !await connectBle()) return;
    if (!ble.sessionActive || ble.voiceExclusive || deviceRef.current.device?.opened) return;
    if (!ble.connectedStatus?.voiceReady) {
      setToast("蓝牙语音通道尚未就绪，请重新连接小键盘");
      return;
    }
    await ble.liveMic.start();
  };
  const changeAutoStartBleMic = enabled => {
    if (!enabled) bleDeviceRef.current.liveMic.stop();
    setConfig(current => ({ ...current, autoStartBleMic:enabled }));
  };
  const saveCustomBitmap = async () => {
    setSavingCustomBitmap(true);
    try {
      const bitmap = bitmapFromBase64(activeOledBitmap);
      const packets = buildPersistentRuntimeBitmapPackets(bitmap);
      // USB 与 BLE 不重复写同一台键盘；USB 可用时优先使用其稳定配置通道。
      const sent = status.state === "connected"
        ? await deviceRef.current.writeRuntimePackets(packets)
        : await bleDeviceRef.current.writeRuntimePackets(packets);
      if (!sent) throw new Error("请先通过 USB 或蓝牙连接 Vico Keyboard");
      setToast("自定义像素画已保存到键盘");
    } catch (error) {
      setToast(error.message || "自定义像素画保存失败");
    } finally {
      setSavingCustomBitmap(false);
    }
  };
  const uploadAnimation = async (vani) => {
    setAnimationUploading(true);
    setAnimationUploadProgress(0);
    try {
      const result = await deviceRef.current.uploadAnimation(vani, setAnimationUploadProgress);
      setToast(`GIF 动画已保存到键盘 · ${Math.ceil(result.bytes / 1024)} KiB`);
    } catch (error) {
      setToast(error.message || "GIF 动画上传失败");
    } finally {
      setAnimationUploading(false);
    }
  };
  const deleteAnimation = async () => {
    try {
      await deviceRef.current.deleteAnimation();
      setToast("键盘中的用户动画已删除，已恢复内置示例");
    } catch (error) {
      setToast(error.message || "删除动画失败");
    }
  };
  const selectDevice = async (deviceId) => {
    if (!deviceSelection) return;
    const requestId = deviceSelection.requestId;
    setDeviceSelection(null);
    await window.vico?.selectDevice?.(requestId, deviceId);
  };
  const installHooks = async () => {
    setHooksInstalling(true);
    try {
      const result = await window.vico.installClaudeHooks();
      setHooksState(result);
      setToast("Claude Code hooks 已安装，新会话将自动上报状态");
    } catch (error) { setToast(error.message); }
    finally { setHooksInstalling(false); }
  };
  const sendTestStatus = async () => {
    const testStatus = { state:"tool", tool:"Vico Test", text:"Status relay is working", event:"ManualTest", updatedAt:Date.now() };
    try {
      const packets = buildRuntimeStatusPackets(testStatus, systemStatus);
      const [usbSent, bleSent] = await Promise.all([
        deviceRef.current.writeRuntimePackets(packets),
        bleDeviceRef.current.writeRuntimePackets(packets)
      ]);
      if (!usbSent && !bleSent) throw new Error("请先通过 USB 或蓝牙连接 Vico Keyboard");
      setToast("测试状态已发送到 OLED");
    }
    catch (error) { setToast(error.message); }
  };
  const prepareFirmwareFlash = async () => {
    // WebHID/Web Bluetooth 句柄可能阻止设备重新枚举为下载端口；烧录前主动释放。
    await Promise.allSettled([
      deviceRef.current?.disconnect?.(),
      bleDeviceRef.current?.disconnect?.()
    ]);
  };

  return <><GlobalSpeechController/><div className="app-shell">
    <Sidebar page={page} setPage={setPage} hasUpdate={update.state.hasUpdate} onOpenUpdate={() => setUpdateOpen(true)}
      micPhase={micPhase} onStopMic={() => bleDeviceRef.current.liveMic.stop()}/>
    {updateOpen && <SoftwareUpdateDialog update={update} currentVersion={version} onClose={() => setUpdateOpen(false)}/>}
    <main className="main">
      <Header
        usbStatus={status}
        bleStatus={bleStatus}
        bleConnecting={bleConnecting || bleStatus.state === "connecting"}
        syncState={syncState}
        sync={sync}
        onOpenConnection={() => setConnectionCenterOpen(true)}
      />
      <div className="scroll-area">
        <MusicPage visible={page === "music"} status={status} deviceRef={deviceRef}
          musicKeyRef={musicKeyRef} shortcutEnabled={hasMusicShortcut(syncStates[status.activeProfile])}
          connect={() => setConnectionCenterOpen(true)} oledPage={config.oledRuntime.page}
          codingAlert={config.oledRuntime.autoClaude && ["waiting", "error"].includes(claudeStatus?.state)}
          busy={voiceTransferActive || nativeRecorder.recording || animationUploading || savingCustomBitmap || syncing || firmwareBusy || changingMic}
          settings={config.music} update={music => setConfig(current => ({ ...current, music }))}/>
        {page === "keys" && <KeysPage
          profile={profile}
          profiles={config.profiles}
          syncStates={syncStates}
          saveState={saveState}
          selectProfile={selectProfile}
          updateProfile={updateProfile}
          rememberMappings={rememberMappings}
          syncing={syncing}
          usbStatus={status}
          bleStatus={bleStatus}
          bleConnecting={bleConnecting || bleStatus.state === "connecting"}
          onOpenConnection={() => setConnectionCenterOpen(true)}
          liveOledFrame={liveOledFrame}
          inputRef={inputRef}
          onGuidePress={tour.onPress}
          onEditing={tour.setEditing}
        />}
        {page === "oled" && (
          <OledPage
            profile={profile}
            updateProfile={updateProfile}
            runtime={config.oledRuntime}
            updateRuntime={(oledRuntime) => setConfig((current) => ({ ...current, oledRuntime }))}
            systemStatus={systemStatus}
            claudeStatus={claudeStatus}
            usbStatus={status}
            deviceConnected={status.state === "connected" || bleStatus.state === "connected"}
            deviceMode={status.state === "connected" ? "USB" : bleStatus.state === "connected" ? "BLE" : "ADV"}
            batteryPercent={status.state === "connected" ? status.batteryPercent : bleStatus.batteryPercent}
            batteryMillivolts={status.state === "connected" ? status.batteryMillivolts : null}
            onOpenConnection={() => setConnectionCenterOpen(true)}
            onSaveCustomBitmap={saveCustomBitmap}
            savingCustomBitmap={savingCustomBitmap}
            onUploadAnimation={uploadAnimation}
            onDeleteAnimation={deleteAnimation}
            animationUploading={animationUploading}
            animationUploadProgress={animationUploadProgress}
          />
        )}
        {page === "rgb" && <RgbPage
          settings={config.rgb}
          updateSettings={(rgb) => setConfig((current) => ({ ...current, rgb }))}
          usbStatus={status}
          bleStatus={bleStatus}
          onOpenConnection={() => setConnectionCenterOpen(true)}
        />}
        {page === "profiles" && <ProfilesPage config={config} syncStates={syncStates} status={profileDeviceStatus} syncing={syncing} onSelectProfile={selectProfile} onRenameProfile={renameProfile} onSyncCurrent={sync} onSyncAll={syncAll}/>}
        {page === "firmware" && <FirmwarePage onPrepareFlash={prepareFirmwareFlash} onFlashBusy={setFirmwareBusy}/>}
        {page === "claude" && <ClaudePage claudeStatus={claudeStatus} usbStatus={status} bleStatus={bleStatus} hooksState={hooksState} activity={activity} installing={hooksInstalling} onOpenConnection={() => setConnectionCenterOpen(true)} onInstallHooks={installHooks} onSendTest={sendTestStatus}/>}
        {page === "microphone" && <MicrophonePage usbStatus={status} bleStatus={bleStatus} feed={micFeed}
          gainDb={config.bleMicGainDb} onGain={value => {
            const bleMicGainDb = bleDeviceRef.current.liveMic.setGainDb(value);
            setConfig(current => ({...current, bleMicGainDb}));
          }}
          onLiveMic={setLiveMic} autoStart={config.autoStartBleMic} onAutoStart={changeAutoStartBleMic}
          connecting={bleConnecting || status.state === "connecting"} onChangeNativeMic={changeNativeMic}
          changingMic={changingMic} locked={micBusy}/>}
        {page === "speech" && <SpeechPage deviceEvent={voiceDeviceEvent} usbStatus={status} bleStatus={bleStatus}
          wirelessActive={micPhase !== "idle"} changingMic={changingMic} onOpenMicrophone={() => setPage("microphone")}
          onConsumed={event => setVoiceDeviceEvent(current => current === event ? null : current)}
          onOpenConnection={() => setConnectionCenterOpen(true)}/>}
        {page === "settings" && <SettingsPage config={config} setConfig={setConfig} version={version} update={update} autoConnection={autoConnection} usbStatus={status} bleStatus={bleStatus} onReplayGuide={tour.replay} onRetryAutoConnection={() => autoConnectionRef.current?.retryNow()}/>}
      </div>
    </main>
    <DeviceConnectionCenter
      open={connectionCenterOpen}
      onClose={() => setConnectionCenterOpen(false)}
      usbStatus={status}
      bleStatus={bleStatus}
      bleConnecting={bleConnecting || bleStatus.state === "connecting"}
      onConnectUsb={connect}
      onDisconnectUsb={disconnect}
      onConnectBle={connectBle}
      onDisconnectBle={disconnectBle}
    />
    <DeviceSelectionDialog request={deviceSelection} onSelect={selectDevice}/>
    {tour.step && !connectionCenterOpen && !deviceSelection && <Onboarding
      tour={tour} syncState={syncState} connect={connect} connectBle={connectBle}
      mode={transportName === "usb" ? "USB" : transportName === "ble" ? "蓝牙" : null}
      connecting={status.state === "connecting" || bleConnecting || bleStatus.state === "connecting"}
    />}
    {toast && <div className="toast" onAnimationEnd={() => setToast("")}><Sparkles size={15}/>{toast}</div>}
  </div></>;
}
