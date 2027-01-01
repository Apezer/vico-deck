import { OLED_BITMAP_BYTES, renderOledTemplate } from "./oled-bitmap.js";
import {
  OledTwinReceiver,
  TWIN_COMMAND,
  VICO_HID_REPORT_ID,
  buildHidReport,
  parseHidReport
} from "./twin-protocol.js";
import {
  PROFILE_COMMAND,
  PROFILE_PROTOCOL_VERSION,
  buildBleProfilePacket,
  compileProfile,
  compiledProfileCrc,
  parseBleProfilePacket,
  uint32ToBytes
} from "./profile-protocol.js";
import { buildVoiceSessionPacket, parseRuntimeSettingsPacket } from "./runtime-protocol.js";
import { VoiceTransferReceiver } from "./voice-protocol.js";
import { NativeVoice, findVicoMicrophone } from "./native-voice.js";
import {
  ANIMATION_CHUNK_BYTES,
  ANIMATION_COMMAND,
  ANIMATION_ERRORS,
  uint32Bytes,
  validateAnimationForUpload
} from "./animation-protocol.js";
import keyboard from "../shared/usb-keyboard.json" with { type:"json" };

const VICO_USB_VENDOR_ID = Number(keyboard.vendorId);
const VICO_USB_PRODUCT_ID = Number(keyboard.productId);
const VICO_VENDOR_USAGE_PAGE = 0xff00;
const VICO_VENDOR_USAGE = 0x01;
const COMMAND = {
  ...TWIN_COMMAND,
  OLED_META: 0x20,
  OLED_BITMAP: 0x21,
  COMMIT: 0x30,
  RUNTIME_UPDATE: 0x40,
  SET_USB_MIC: 0x41,
  ...ANIMATION_COMMAND
};
const OLED_CHUNK_BYTES = 58;
const RUNTIME_SETTINGS_CHANGED = 0x92;
const BATTERY_STATUS_CHANGED = 0x93;
const VOICE_PACKET = 0x94;
const INPUT_STATE = 0x95;
const NATIVE_VOICE = 0x96;

// USB 与蓝牙仅外层封包不同，物理输入统一为八键位图、旋钮开关、有符号步数。
function dispatchInput(payload, onInput) {
  if (payload.length !== 3 || payload[1] > 1) return;
  onInput({ mask:payload[0] | (payload[1] << 8), steps:(payload[2] << 24) >> 24 });
}

export function isVicoUsbDevice(device) {
  const name = device?.productName?.trim().toLowerCase();
  const composite = name === keyboard.interfaceName.toLowerCase();
  return device?.vendorId === VICO_USB_VENDOR_ID
    && device?.productId === VICO_USB_PRODUCT_ID
    && (name === keyboard.name.toLowerCase() || composite)
    && !!device.collections?.some(
      (collection) => collection.usagePage === VICO_VENDOR_USAGE_PAGE
        && collection.usage === VICO_VENDOR_USAGE
        // TinyUSB HID 是通用接口名，必须同时具备 Vico 的双向报告才能发送 HELLO。
        && (!composite || [collection.inputReports, collection.outputReports].every(
          reports => reports?.some(report => report.reportId === VICO_HID_REPORT_ID)
        ))
    );
}

const PROFILE_ERRORS = [
  "成功", "预设编号无效", "按键编号无效", "按键配置无效",
  "没有进行中的同步", "预设数据不完整", "预设校验失败",
  "键盘存储失败", "键盘正忙"
];

export class VicoDevice {
  constructor(onStatus, onFrame = () => {}, onRuntimeSettings = () => {}, onVoice = () => {}, onInput = () => {}, recorder = null) {
    this.nativeVoice = recorder ? new NativeVoice(recorder, onVoice) : null;
    this.refreshMicrophone = this.refreshMicrophone.bind(this);
    this.onInput = onInput;
    this.device = null;
    this.onStatus = onStatus;
    this.onFrame = onFrame;
    this.onRuntimeSettings = onRuntimeSettings;
    this.onVoice = onVoice;
    this.twinReceiver = new OledTwinReceiver();
    this.voiceExclusive = false;
    this.voiceReceiver = new VoiceTransferReceiver((event) => {
      this.voiceExclusive = event.type === "recording" || event.type === "transfer";
      onVoice(event);
    });
    this.pendingHandshake = null;
    this.pendingCommand = null;
    this.connectedStatus = null;
    this.runtimeWriteQueue = Promise.resolve();
    this.animationUploading = false;
    this.handleDisconnect = this.handleDisconnect.bind(this);
    this.handleInputReport = this.handleInputReport.bind(this);
    navigator.hid?.addEventListener("disconnect", this.handleDisconnect);
  }

  async restore() {
    if (!navigator.hid) {
      const status = { state:"unsupported" };
      this.onStatus(status);
      return status;
    }
    if (this.device?.opened && this.connectedStatus) return this.connectedStatus;
    const devices = await navigator.hid.getDevices();
    const found = devices.find(isVicoUsbDevice);
    if (found) return this.open(found);
    return { state:"disconnected" };
  }

  async request() {
    if (!navigator.hid) throw new Error("当前环境不支持 WebHID");
    const grantedDevices = (await navigator.hid.getDevices()).filter(isVicoUsbDevice);
    if (grantedDevices.length === 1) {
      await this.open(grantedDevices[0]);
      return grantedDevices[0];
    }
    const [device] = await navigator.hid.requestDevice({
      filters: [{
        vendorId: VICO_USB_VENDOR_ID,
        productId: VICO_USB_PRODUCT_ID,
        usagePage: VICO_VENDOR_USAGE_PAGE,
        usage: VICO_VENDOR_USAGE
      }]
    });
    if (device) await this.open(device);
    return device;
  }

  async open(device) {
    if (!isVicoUsbDevice(device)) {
      if (device?.opened) await device.close();
      throw new Error("所选设备不是 Vico Keyboard，连接已取消");
    }

    this.onStatus({ state: "connecting", name: device.productName });
    try {
      if (!device.opened) await device.open();
      this.device?.removeEventListener("inputreport", this.handleInputReport);
      this.device = device;
      this.device.addEventListener("inputreport", this.handleInputReport);
      this.twinReceiver.reset();

      const info = await this.performHandshake();
      // Windows 有时先枚举 HID，稍后才出现音频输入。未找到唯一设备时保留 PCM。
      this.micId = info.nativeMic && this.nativeVoice ? await findVicoMicrophone().catch(() => null) : null;
      await this.send(COMMAND.DISPLAY_SUBSCRIBE, this.micId ? [1, 1] : [1]);
      this.connectedStatus = {
        musicUsb:info.musicUsb,
        nativeMic:info.nativeMic,
        nativeVoiceReady:Boolean(this.micId),
        state: "connected",
        name: keyboard.name,
        vendorId: device.vendorId,
        productId: device.productId,
        firmwareVersion: info.firmwareVersion,
        protocolVersion: info.protocolVersion,
        profileCount: info.profileCount,
        activeProfile: info.activeProfile,
        profileCrcs: info.profileCrcs,
        batteryPercent: info.batteryPercent,
        batteryMillivolts: info.batteryMillivolts,
        animation:info.animation
      };
      this.onStatus(this.connectedStatus);
      if (info.nativeMic && this.nativeVoice) {
        navigator.mediaDevices?.addEventListener?.("devicechange", this.refreshMicrophone);
        void this.refreshMicrophone();
      }
      return this.connectedStatus;
    } catch (error) {
      device.removeEventListener("inputreport", this.handleInputReport);
      if (device.opened) await device.close().catch(() => {});
      this.device = null;
      this.clearPendingCommand(new Error("设备连接已关闭"));
      this.onStatus({ state: "disconnected" });
      throw error;
    }
  }

  async refreshMicrophone() {
    clearTimeout(this.micRetry);
    const device = this.device;
    if (!device || !this.connectedStatus?.nativeMic) return;
    const id = await findVicoMicrophone().catch(() => null);
    if (this.device !== device || id === this.micId) return;
    this.nativeVoice.cancel("麦克风设备发生变化，录音已取消");
    try {
      await this.send(COMMAND.DISPLAY_SUBSCRIBE, [1, id ? 1 : 0]);
      if (device !== this.device) return;
      this.micId = id;
      this.publishProfileStatus({ nativeVoiceReady:Boolean(id) });
    } catch {
      // 正在传输 PCM 或动画时不改变本次传输路径。
      if (this.device === device && (this.voiceExclusive || this.animationUploading)) {
        this.micRetry = setTimeout(this.refreshMicrophone, 1000);
      }
    }
  }

  resetMicrophone() {
    clearTimeout(this.micRetry);
    navigator.mediaDevices?.removeEventListener?.("devicechange", this.refreshMicrophone);
    this.nativeVoice?.cancel("USB 已断开，录音已取消");
    if (this.nativeVoice) this.nativeVoice.sequence = null;
    this.micId = null;
  }

  async setNativeMicrophone(enabled) {
    if (typeof this.connectedStatus?.nativeMic !== "boolean") throw new Error("请通过 USB 连接支持麦克风设置的固件");
    if (this.nativeVoice?.session) throw new Error("请先停止录音");
    await this.requestCommand(COMMAND.SET_USB_MIC, [1, enabled ? 1 : 0]);
  }

  async performHandshake() {
    if (this.pendingHandshake) throw new Error("正在验证键盘身份");
    // 枚举中途断开时，sendReport 本身也可能没有返回。让断开、超时和
    // 发送失败都能结束同一次等待，避免自动连接器一直停在 USB 握手。
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Vico 固件未响应身份握手，请烧录支持数字孪生的新固件")),
          1800
        );
        this.pendingHandshake = { resolve, reject, timer };
        this.send(COMMAND.HELLO, [1]).catch(reject);
      });
    } finally {
      clearTimeout(this.pendingHandshake.timer);
      this.pendingHandshake = null;
    }
  }

  clearPendingCommand(error) {
    if (!this.pendingCommand) return;
    clearTimeout(this.pendingCommand.timer);
    if (error) this.pendingCommand.reject(error);
    this.pendingCommand = null;
  }

  publishProfileStatus(patch) {
    this.connectedStatus = { ...this.connectedStatus, ...patch };
    this.onStatus(this.connectedStatus);
  }

  handleInputReport(event) {
    if (event.device !== this.device || event.reportId !== VICO_HID_REPORT_ID) return;
    const parsed = parseHidReport(event.data);
    if (!parsed) return;
    if (parsed.command === INPUT_STATE) return dispatchInput(parsed.payload, this.onInput);
    if (parsed.command === NATIVE_VOICE && parsed.payload.length === 2) {
      return this.nativeVoice?.receive(parsed.payload, this.micId);
    }

    if (parsed.command === COMMAND.HELLO_ACK) {
      const payload = parsed.payload;
      const signature = new TextDecoder().decode(payload.slice(7, 11));
      if (payload.length >= 11 && signature === "VICO") {
        const profileCount = payload.length >= 12 ? payload[11] : 0;
        const batteryOffset = 13 + profileCount * 4;
        const batteryMillivolts = payload.length >= batteryOffset + 3
          ? payload[batteryOffset + 1] | (payload[batteryOffset + 2] << 8)
          : 0;
        const animationOffset = batteryOffset + 3;
        const animation = payload.length >= animationOffset + 14
          ? {
              supported:Boolean(payload[animationOffset] & 1),
              maximumBytes:(
                payload[animationOffset + 1] |
                (payload[animationOffset + 2] << 8) |
                (payload[animationOffset + 3] << 16) |
                (payload[animationOffset + 4] << 24)
              ) >>> 0,
              stored:Boolean(payload[animationOffset + 5]),
              storedBytes:(
                payload[animationOffset + 6] |
                (payload[animationOffset + 7] << 8) |
                (payload[animationOffset + 8] << 16) |
                (payload[animationOffset + 9] << 24)
              ) >>> 0,
              storedCrc:(
                payload[animationOffset + 10] |
                (payload[animationOffset + 11] << 8) |
                (payload[animationOffset + 12] << 16) |
                (payload[animationOffset + 13] << 24)
              ) >>> 0
            }
          : { supported:false, maximumBytes:0, stored:false, storedBytes:0, storedCrc:0 };
        this.pendingHandshake?.resolve({
          musicUsb:payload[animationOffset + 15] === 1,
          nativeMic:payload[animationOffset + 14] & 0x80 ? Boolean(payload[animationOffset + 14] & 1) : null,
          protocolVersion: payload[0],
          width: payload[1],
          height: payload[2],
          format: payload[3],
          firmwareVersion: `${payload[4]}.${payload[5]}.${payload[6]}`,
          profileCount,
          activeProfile: payload.length >= 13 ? payload[12] : 0,
          profileCrcs: Array.from({ length: payload.length >= 13 ? profileCount : 0 }, (_, index) => {
            const offset = 13 + index * 4;
            if (offset + 4 > payload.length) return null;
            return (
              payload[offset] |
              (payload[offset + 1] << 8) |
              (payload[offset + 2] << 16) |
              (payload[offset + 3] << 24)
            ) >>> 0;
          }),
          batteryPercent:batteryMillivolts > 0 ? Math.min(100, payload[batteryOffset]) : null,
          batteryMillivolts:batteryMillivolts || null,
          animation
        });
      } else {
        this.pendingHandshake?.reject(new Error("设备身份握手无效，连接已取消"));
      }
      return;
    }

    if (parsed.command === PROFILE_COMMAND.ACK && parsed.payload.length >= 4) {
      const [acknowledgedCommand, result, slot, activeProfile] = parsed.payload;
      if (this.pendingCommand?.command === acknowledgedCommand) {
        const pending = this.pendingCommand;
        clearTimeout(pending.timer);
        this.pendingCommand = null;
        if (result === 0) pending.resolve({ slot, activeProfile });
        else {
          const animationCommand = acknowledgedCommand >= ANIMATION_COMMAND.BEGIN &&
            acknowledgedCommand <= ANIMATION_COMMAND.CANCEL;
          const message = animationCommand ? ANIMATION_ERRORS[result] : PROFILE_ERRORS[result];
          pending.reject(new Error(message || `键盘返回错误 ${result}`));
        }
      }
      return;
    }

    if (parsed.command === PROFILE_COMMAND.ACTIVE_CHANGED && parsed.payload.length >= 1) {
      const activeProfile = parsed.payload[0];
      const profileCount = this.connectedStatus?.profileCount || 0;
      if (activeProfile < profileCount) this.publishProfileStatus({ activeProfile });
      return;
    }


    if (parsed.command === RUNTIME_SETTINGS_CHANGED && parsed.payload.length >= 2) {
      const pageNames = ["brand", "claude", "system", "clock", "device", "custom", "animation"];
      const page = pageNames[parsed.payload[0]];
      if (page) this.onRuntimeSettings({ page, autoClaude:parsed.payload[1] !== 0 });
      return;
    }

    if (parsed.command === BATTERY_STATUS_CHANGED && parsed.payload.length >= 3) {
      const batteryMillivolts = parsed.payload[1] | (parsed.payload[2] << 8);
      this.publishProfileStatus({
        batteryPercent:batteryMillivolts > 0 ? Math.min(100, parsed.payload[0]) : null,
        batteryMillivolts:batteryMillivolts || null
      });
      return;
    }

    if (parsed.command === VOICE_PACKET) {
      this.voiceReceiver.accept(parsed.payload);
      return;
    }

    const frame = this.twinReceiver.accept(parsed);
    if (frame) this.onFrame(frame);
  }

  handleDisconnect(event) {
    if (event.device === this.device) {
      this.resetMicrophone();
      this.device.removeEventListener("inputreport", this.handleInputReport);
      this.device = null;
      this.twinReceiver.reset();
      if (this.voiceExclusive) this.onVoice({ type:"error", message:"USB 连接已断开，语音录音已取消" });
      this.voiceReceiver.reset();
      this.voiceExclusive = false;
      this.animationUploading = false;
      this.pendingHandshake?.reject(new Error("键盘已断开"));
      this.clearPendingCommand(new Error("键盘已断开"));
      this.connectedStatus = null;
      this.onStatus({ state: "disconnected" });
    }
  }

  async disconnect() {
    this.resetMicrophone();
    const device = this.device;
    this.device = null;
    this.twinReceiver.reset();
    if (this.voiceExclusive) this.onVoice({ type:"error", message:"USB 连接已断开，语音录音已取消" });
    this.voiceReceiver.reset();
    this.voiceExclusive = false;
    this.animationUploading = false;
    this.pendingHandshake?.reject(new Error("键盘已断开"));
    this.clearPendingCommand(new Error("键盘已断开"));
    if (device?.opened) {
      await device.sendReport(
        VICO_HID_REPORT_ID,
        buildHidReport(COMMAND.DISPLAY_SUBSCRIBE, [0])
      ).catch(() => {});
    }
    device?.removeEventListener("inputreport", this.handleInputReport);
    if (device?.opened) await device.close();
    this.onStatus({ state: "disconnected" });
    this.connectedStatus = null;
  }

  async send(command, payload) {
    if (!this.device?.opened) throw new Error("请先连接键盘");
    if (this.voiceExclusive) throw new Error("键盘正在进行语音输入，请松开语音按键后再操作");
    if (this.animationUploading &&
      command !== COMMAND.DISPLAY_SUBSCRIBE &&
      !(command >= ANIMATION_COMMAND.BEGIN && command <= ANIMATION_COMMAND.CANCEL)) {
      throw new Error("正在上传 GIF 动画，请等待上传完成");
    }
    await this.device.sendReport(VICO_HID_REPORT_ID, buildHidReport(command, payload));
  }

  async requestCommand(command, payload, timeoutMs = 1800) {
    if (this.pendingCommand) throw new Error("上一条键盘命令尚未完成");

    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingCommand?.command === command) this.pendingCommand = null;
        reject(new Error(`键盘未确认命令 0x${command.toString(16)}`));
      }, timeoutMs);
      this.pendingCommand = { command, resolve, reject, timer };
    });

    try {
      await this.send(command, payload);
    } catch (error) {
      this.clearPendingCommand();
      throw error;
    }
    return response;
  }

  async sendOled(oled) {
    const frame = renderOledTemplate(oled);
    await this.send(COMMAND.OLED_META, [
      1, // 协议版本
      128,
      64,
      Math.max(0, Math.min(100, oled.brightness || 100)),
      1, // 格式：行优先、1 位、最高有效位优先
      OLED_BITMAP_BYTES & 0xff,
      OLED_BITMAP_BYTES >> 8
    ]);

    for (let offset = 0; offset < frame.length; offset += OLED_CHUNK_BYTES) {
      await this.send(COMMAND.OLED_BITMAP, [
        offset & 0xff,
        offset >> 8,
        ...frame.slice(offset, offset + OLED_CHUNK_BYTES)
      ]);
    }
  }

  async syncProfile(profile, activate = true) {
    if ((this.connectedStatus?.protocolVersion || 0) < 4) {
      throw new Error("键盘固件版本过旧，不支持旋钮和语音按键配置");
    }
    const slot = Number(profile.slot);
    if (!Number.isInteger(slot) || slot < 0 || slot >= 5) throw new Error("预设槽位无效");

    const compiled = compileProfile(profile);
    const crc = compiledProfileCrc(compiled);
    await this.requestCommand(PROFILE_COMMAND.BEGIN, [PROFILE_PROTOCOL_VERSION, slot]);
    for (const item of compiled) {
      await this.requestCommand(PROFILE_COMMAND.SET_KEY, [slot, item.key - 1, ...item.bytes]);
    }
    const ack = await this.requestCommand(PROFILE_COMMAND.COMMIT, [slot, activate ? 1 : 0, ...uint32ToBytes(crc)], 3500);

    const profileCrcs = [...(this.connectedStatus.profileCrcs || [])];
    profileCrcs[slot] = crc;
    this.publishProfileStatus({ profileCrcs, activeProfile:ack.activeProfile });
    return { slot, crc, activeProfile:ack.activeProfile, profileCrcs };
  }

  async syncAll(profiles, activeProfileId) {
    for (const profile of [...profiles].sort((a, b) => a.slot - b.slot)) {
      await this.syncProfile(profile, false);
    }
    const active = profiles.find((profile) => profile.id === activeProfileId) || profiles[0];
    const ack = await this.requestCommand(PROFILE_COMMAND.SET_ACTIVE, [active.slot]);
    this.publishProfileStatus({ activeProfile:ack.activeProfile });
    return { activeProfile:ack.activeProfile, profileCrcs:this.connectedStatus.profileCrcs };
  }

  /** 切换预设槽位，但不重写任何按键绑定。 */
  async activateProfile(slot) {
    if ((this.connectedStatus?.protocolVersion || 0) < 2) {
      throw new Error("键盘固件版本过旧，不支持预设切换");
    }
    const profileCount = this.connectedStatus?.profileCount || 5;
    if (!Number.isInteger(slot) || slot < 0 || slot >= profileCount) {
      throw new Error("预设槽位无效");
    }

    const ack = await this.requestCommand(PROFILE_COMMAND.SET_ACTIVE, [slot]);
    this.publishProfileStatus({ activeProfile:ack.activeProfile });
    return ack.activeProfile;
  }

  async sync(profile) {
    return this.syncProfile(profile, true);
  }

  /** 将软件已经转换完成的 VANI 文件可靠地写入键盘 SPIFFS。 */
  async uploadAnimation(bytes, onProgress = () => {}) {
    const capability = this.connectedStatus?.animation;
    if (!capability?.supported || (this.connectedStatus?.protocolVersion || 0) < 3) {
      throw new Error("键盘固件版本过旧，不支持 GIF 动画上传");
    }
    const source = validateAnimationForUpload(bytes, capability.maximumBytes);
    this.animationUploading = true;
    try {
      await this.send(COMMAND.DISPLAY_SUBSCRIBE, [0]);
      await this.requestCommand(
        ANIMATION_COMMAND.BEGIN,
        [...uint32Bytes(source.bytes.length), ...uint32Bytes(source.crc)],
        5000
      );
      for (let offset = 0; offset < source.bytes.length; offset += ANIMATION_CHUNK_BYTES) {
        const chunk = source.bytes.slice(offset, offset + ANIMATION_CHUNK_BYTES);
        await this.requestCommand(
          ANIMATION_COMMAND.CHUNK,
          [...uint32Bytes(offset), ...chunk],
          5000
        );
        onProgress(Math.round((offset + chunk.length) * 100 / source.bytes.length));
      }
      await this.requestCommand(ANIMATION_COMMAND.COMMIT, [], 15000);
      this.publishProfileStatus({
        animation:{
          ...capability,
          stored:true,
          storedBytes:source.bytes.length,
          storedCrc:source.crc
        }
      });
      return { bytes:source.bytes.length, crc:source.crc };
    } catch (error) {
      await this.send(ANIMATION_COMMAND.CANCEL, []).catch(() => {});
      throw error;
    } finally {
      this.animationUploading = false;
      await this.send(COMMAND.DISPLAY_SUBSCRIBE, [1]).catch(() => {});
    }
  }

  async deleteAnimation() {
    if (!this.connectedStatus?.animation?.supported) {
      throw new Error("键盘固件版本过旧，不支持 GIF 动画管理");
    }
    await this.requestCommand(ANIMATION_COMMAND.DELETE, [], 5000);
    this.publishProfileStatus({
      animation:{
        ...this.connectedStatus.animation,
        stored:false,
        storedBytes:0,
        storedCrc:0
      }
    });
  }

  // 音乐只走已握手的 USB，逐包让位于语音、配置事务和 GIF 上传。
  async writeMusic(packets, current) {
    const device = this.device;
    for (const [command, payload] of packets) {
      if (!current() || !device?.opened || device !== this.device || !this.connectedStatus?.musicUsb ||
          this.voiceExclusive || this.animationUploading || this.pendingCommand) return false;
      await this.send(command, payload);
    }
    return true;
  }

  async writeRuntimePacket(packet) {
    if (!this.device?.opened) return false;
    return this.writeRuntimePackets([packet]);
  }

  async writeRuntimePackets(packets) {
    if (!this.device?.opened || this.voiceExclusive) return false;
    this.runtimeWriteQueue = this.runtimeWriteQueue.catch(() => {}).then(async () => {
      for (const packet of packets) {
        if (this.voiceExclusive) return false;
        await this.send(COMMAND.RUNTIME_UPDATE, Array.from(packet));
      }
      return true;
    });
    return this.runtimeWriteQueue;
  }
}

export class VicoBleDevice {
  constructor(onStatus, onAck, onRuntimeSettings = () => {}, onVoice = () => {}, onInput = () => {}) {
    this.onInput = onInput;
    this.connectedStatus = null;
    this.sessionActive = false;
    this.onStatus = onStatus;
    this.onAck = onAck;
    this.onRuntimeSettings = onRuntimeSettings;
    this.onVoice = onVoice;
    this.runtimeWriteQueue = Promise.resolve();
    this.pendingProfileCommand = null;
    this.voiceExclusive = false;
    this.voiceReceiver = new VoiceTransferReceiver((event) => {
      this.voiceExclusive = event.type === "recording" || event.type === "transfer";
      // 若蓝牙恰好漏掉了暂停通知，录音开始包也应让实时通道静音。
      if (event.type === "recording") void this.liveMic?.pauseForVoice();
      onVoice(event);
    });
    this.disconnectPromise = Promise.resolve();
    this.removeBridgeListener = globalThis.window?.vico?.ble?.onEvent?.(
      (event) => this.handleBridgeEvent(event)
    );
  }

  clearConnectionState() {
    this.liveMic?.disconnected();
    if (this.voiceExclusive) this.onVoice({ type:"error", message:"蓝牙 GATT 已断开，语音录音已取消" });
    this.connectedStatus = null;
    this.sessionActive = false;
    this.runtimeWriteQueue = Promise.resolve();
    this.clearPendingProfileCommand(new Error("蓝牙 GATT 已断开"));
    this.voiceReceiver.reset();
    this.voiceExclusive = false;
  }

  bridge() {
    const bridge = globalThis.window?.vico?.ble;
    if (!bridge?.command) throw new Error("蓝牙后台服务尚未就绪，请重新启动软件");
    return bridge;
  }

  applyConnectedStatus(status) {
    this.connectedStatus = {
      state:"connected",
      name:status?.name || "Vico Keyboard",
      batteryPercent:status?.batteryPercent ?? null,
      protocolVersion:0,
      profileCount:0,
      activeProfile:null,
      profileCrcs:[],
      profilesLoading:true
    };
    this.sessionActive = true;
    this.onStatus(this.connectedStatus);
  }

  handleIncomingBytes(bytes) {
    const value = Uint8Array.from(bytes || []);
    if (value[0] === 0xa7) {
      this.liveMic?.receive(value);
      return;
    }
    let profilePacket = null;
    try {
      profilePacket = parseBleProfilePacket(value);
    } catch (error) {
      this.clearPendingProfileCommand(error);
      return;
    }
    if (profilePacket) {
      this.handleProfilePacket(profilePacket);
      return;
    }
    if (this.voiceReceiver.accept(value)) return;
    const runtimeSettings = parseRuntimeSettingsPacket(value);
    if (runtimeSettings) {
      this.onRuntimeSettings(runtimeSettings);
      return;
    }
    this.onAck?.(new TextDecoder().decode(value));
  }

  publishProfileStatus(patch) {
    if (!this.connectedStatus) return;
    this.connectedStatus = { ...this.connectedStatus, ...patch };
    this.onStatus(this.connectedStatus);
  }

  clearPendingProfileCommand(error) {
    if (!this.pendingProfileCommand) return;
    const pending = this.pendingProfileCommand;
    clearTimeout(pending.timer);
    this.pendingProfileCommand = null;
    pending.reject(error);
  }

  handleProfilePacket({ command, payload }) {
    if (command === INPUT_STATE) return dispatchInput(payload, this.onInput);
    if (command === PROFILE_COMMAND.ACTIVE_CHANGED && payload.length >= 1) {
      this.publishProfileStatus({ activeProfile:payload[0] });
      return;
    }

    const pending = this.pendingProfileCommand;
    if (!pending) return;

    if (command === PROFILE_COMMAND.HELLO_ACK && pending.command === PROFILE_COMMAND.HELLO &&
        payload.length >= 3) {
      clearTimeout(pending.timer);
      this.pendingProfileCommand = null;
      pending.resolve({
        protocolVersion:payload[0],
        profileCount:payload[1],
        activeProfile:payload[2]
      });
      return;
    }

    if (command === PROFILE_COMMAND.CRC && pending.command === PROFILE_COMMAND.GET_CRC &&
        payload.length >= 5 && payload[0] === pending.slot) {
      clearTimeout(pending.timer);
      this.pendingProfileCommand = null;
      pending.resolve({
        slot:payload[0],
        crc:(payload[1] | (payload[2] << 8) | (payload[3] << 16) | (payload[4] << 24)) >>> 0
      });
      return;
    }

    if (command === PROFILE_COMMAND.ACK && payload.length >= 4 && payload[0] === pending.command) {
      clearTimeout(pending.timer);
      this.pendingProfileCommand = null;
      const result = payload[1];
      if (result === 0) {
        pending.resolve({ slot:payload[2], activeProfile:payload[3] });
      } else {
        pending.reject(new Error(PROFILE_ERRORS[result] || `键盘返回错误 ${result}`));
      }
    }
  }

  async requestProfileCommand(command, payload = [], timeoutMs = 2500) {
    if (!this.sessionActive) throw new Error("请先连接键盘蓝牙 GATT");
    if (this.voiceExclusive) throw new Error("键盘正在进行语音输入，请松开语音按键后再操作");
    if (this.pendingProfileCommand) throw new Error("上一条蓝牙配置命令尚未完成");

    const slot = command === PROFILE_COMMAND.GET_CRC ? payload[0] : null;
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingProfileCommand?.command !== command) return;
        this.pendingProfileCommand = null;
        reject(new Error("键盘未响应蓝牙配置命令，请检查 GATT 连接"));
      }, timeoutMs);
      this.pendingProfileCommand = { command, slot, resolve, reject, timer };
    });

    try {
      await this.bridge().command("write", {
        packets:[Array.from(buildBleProfilePacket(command, payload))]
      });
    } catch (error) {
      if (this.pendingProfileCommand?.command === command) {
        clearTimeout(this.pendingProfileCommand.timer);
        this.pendingProfileCommand = null;
      }
      throw error;
    }
    return response;
  }

  async refreshProfileInfo() {
    const hello = await this.requestProfileCommand(PROFILE_COMMAND.HELLO);
    const profileCount = Math.min(5, hello.profileCount);
    const profileCrcs = Array(profileCount).fill(null);
    this.publishProfileStatus({ ...hello, profileCount });
    for (let slot = 0; slot < profileCount; slot += 1) {
      const item = await this.requestProfileCommand(PROFILE_COMMAND.GET_CRC, [slot]);
      profileCrcs[item.slot] = item.crc;
    }
    this.publishProfileStatus({ profileCrcs:[...profileCrcs] });
    return this.connectedStatus;
  }

  async initializeSession() {
    try {
      await this.refreshProfileInfo();
    } catch {
      // 保留蓝牙连接，允许用户手动写入或重新连接后再检查。
    }
    // 自动开启麦克风必须等到固件登记了本次语音通道，不能只看 GATT 是否连上。
    const voiceReady = await this.setVoiceSession(true).catch(() => false);
    this.publishProfileStatus({ profilesLoading:false, voiceReady });
  }

  handleBridgeEvent(event) {
    switch (event?.type) {
      case "connecting":
        this.onStatus({ state:"connecting", name:event.name || "Vico Keyboard" });
        break;
      case "connected":
        this.applyConnectedStatus(event.status);
        break;
      case "battery":
        if (this.connectedStatus) {
          this.connectedStatus = { ...this.connectedStatus, batteryPercent:event.batteryPercent };
          this.onStatus(this.connectedStatus);
        }
        break;
      case "data":
        this.handleIncomingBytes(event.bytes);
        break;
      case "unexpected-disconnect":
      case "disconnected":
        this.clearConnectionState();
        this.onStatus({ state:"disconnected" });
        break;
      default:
        break;
    }
  }

  async restore({ fast = false } = {}) {
    if (this.sessionActive && this.connectedStatus) return this.connectedStatus;
    const status = await this.bridge().command("restore", { fast:Boolean(fast) });
    if (status?.state === "connected") {
      this.applyConnectedStatus(status);
      await this.initializeSession();
    } else if (status?.state === "unsupported") {
      this.onStatus(status);
    }
    return status;
  }

  async autoConnect(signal) {
    if (this.sessionActive && this.connectedStatus) return this.connectedStatus;
    if (signal?.aborted) return null;
    const attemptId = crypto.randomUUID();
    const cancel = () => {
      this.onStatus({ state:"disconnected" });
      void this.bridge().command("cancel-auto-connect", { attemptId }).catch(() => {});
    };
    this.onStatus({ state:"connecting", name:"Vico Keyboard" });
    signal?.addEventListener("abort", cancel, { once:true });
    let status;
    try {
      status = await this.bridge().command("auto-connect", { attemptId });
    } catch (error) {
      if (signal?.aborted) return null;
      this.onStatus({ state:"disconnected" });
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
    if (signal?.aborted) return null;
    if (status?.state !== "connected") {
      this.onStatus(status || { state:"disconnected" });
      return status;
    }
    this.applyConnectedStatus(status);
    await this.initializeSession();
    return this.connectedStatus;
  }

  async request() {
    await this.disconnectPromise.catch(() => {});
    this.disconnectPromise = Promise.resolve();
    this.onStatus({ state:"connecting", name:"Vico Keyboard" });
    const status = await this.bridge().command("connect");
    this.applyConnectedStatus(status);
    await this.initializeSession();
    return status;
  }

  async syncProfile(profile, activate = true) {
    if ((this.connectedStatus?.protocolVersion || 0) < PROFILE_PROTOCOL_VERSION) {
      throw new Error("键盘固件版本过旧，不支持蓝牙预设同步");
    }
    const slot = Number(profile.slot);
    const profileCount = this.connectedStatus?.profileCount || 5;
    if (!Number.isInteger(slot) || slot < 0 || slot >= profileCount) {
      throw new Error("预设槽位无效");
    }

    const compiled = compileProfile(profile);
    const crc = compiledProfileCrc(compiled);
    await this.requestProfileCommand(PROFILE_COMMAND.BEGIN, [PROFILE_PROTOCOL_VERSION, slot]);
    for (const item of compiled) {
      await this.requestProfileCommand(PROFILE_COMMAND.SET_KEY, [slot, item.key - 1, ...item.bytes]);
    }
    const ack = await this.requestProfileCommand(
      PROFILE_COMMAND.COMMIT,
      [slot, activate ? 1 : 0, ...uint32ToBytes(crc)],
      4000
    );
    const profileCrcs = [...(this.connectedStatus.profileCrcs || [])];
    profileCrcs[slot] = crc;
    this.publishProfileStatus({ profileCrcs, activeProfile:ack.activeProfile });
    return { slot, crc, activeProfile:ack.activeProfile, profileCrcs };
  }

  async syncAll(profiles, activeProfileId) {
    for (const profile of [...profiles].sort((a, b) => a.slot - b.slot)) {
      await this.syncProfile(profile, false);
    }
    const active = profiles.find((profile) => profile.id === activeProfileId) || profiles[0];
    const activeProfile = await this.activateProfile(active.slot);
    return { activeProfile, profileCrcs:this.connectedStatus.profileCrcs };
  }

  async activateProfile(slot) {
    if ((this.connectedStatus?.protocolVersion || 0) < PROFILE_PROTOCOL_VERSION) {
      throw new Error("键盘固件版本过旧，不支持蓝牙预设切换");
    }
    const profileCount = this.connectedStatus?.profileCount || 5;
    if (!Number.isInteger(slot) || slot < 0 || slot >= profileCount) {
      throw new Error("预设槽位无效");
    }
    const ack = await this.requestProfileCommand(PROFILE_COMMAND.SET_ACTIVE, [slot]);
    this.publishProfileStatus({ activeProfile:ack.activeProfile });
    return ack.activeProfile;
  }

  async sync(profile) {
    return this.syncProfile(profile, true);
  }

  /** 新固件用该运行时包确认软件是否正在监听语音；旧固件会安全忽略。 */
  async setVoiceSession(enabled) {
    if (!this.sessionActive && enabled) return false;
    return this.bridge().command("write", {
      packets:[Array.from(buildVoiceSessionPacket(enabled))]
    });
  }

  /** 直接排入桥接层的单包写队列，不等待整张 OLED 位图发送完。 */
  async sendLiveMicControl(packet) {
    // 按住说话期间不抢占采音，但仍允许实时通道发送续租和停止命令。
    if (!this.sessionActive || (this.voiceExclusive && packet[3] === 1)) return false;
    return this.bridge().command("write", { packets:[Array.from(packet)] });
  }

  async writeRuntimePacket(packet) {
    if (!this.sessionActive) return false;
    return this.writeRuntimePackets([packet]);
  }

  /** 兼容参考 GATT 项目的紧凑 JSON state/tool/text 状态格式。 */
  async writeClaudeStatus(status) {
    if (!this.sessionActive || this.voiceExclusive) return false;
    const payload = new TextEncoder().encode(JSON.stringify({
      state:String(status?.state || "offline").slice(0, 12),
      tool:String(status?.tool || "").slice(0, 14),
      text:String(status?.text || "Waiting for Claude Code").slice(0, 42)
    }));
    this.runtimeWriteQueue = this.runtimeWriteQueue.catch(() => {}).then(async () => {
      if (this.voiceExclusive) return false;
      return this.bridge().command("write", { packets:[Array.from(payload)] });
    });
    return this.runtimeWriteQueue;
  }

  async writeRuntimePackets(packets) {
    if (!this.sessionActive || this.voiceExclusive) return false;
    this.runtimeWriteQueue = this.runtimeWriteQueue.catch(() => {}).then(async () => {
      for (const packet of packets) {
        if (this.voiceExclusive) return false;
        await this.bridge().command("write", { packets:[Array.from(packet)] });
      }
      return true;
    });
    return this.runtimeWriteQueue;
  }

  disconnect() {
    const bridge = this.bridge();
    const wasActive = this.sessionActive;
    this.disconnectPromise = (wasActive
      ? bridge.command("write", { packets:[Array.from(buildVoiceSessionPacket(false))] }).catch(() => {})
      : Promise.resolve()
    ).then(() => bridge.command("disconnect")).catch(() => {});
    if (this.voiceExclusive) {
      this.onVoice({ type:"error", message:"蓝牙 GATT 已断开，语音录音已取消" });
    }
    this.clearConnectionState();
    this.onStatus({ state: "disconnected" });
  }
}
