import { buildLiveMicPacket } from "./runtime-protocol.js";

const METER_INTERVAL_MS = 125;
const SILENCE_DB = -96;
const VOICE_PAUSE_MS = 60000;
const STREAMING = 1, AUDIO = 2, STOPPED = 3, PAUSED = 4;

const reasons = [
  "", "键盘正忙，请退出设置或结束语音输入后重试。",
  "请先在 Windows 蓝牙设置中配对 Vico Keyboard，再重新连接 GATT。",
  "蓝牙连接的 MTU 不足 50，请重新连接或更换蓝牙适配器。",
  "无法启动麦克风或 Opus 编码器。", "蓝牙麦克风会话已过期，请重新开启。"
];

export const cableHint = {
  missing:"未找到 CABLE Input，请安装 VB-CABLE 并重启电脑，或检查播放设备是否启用。",
  output:"请在 Windows 录音设备中启用 CABLE Output。",
  duplicate:"发现多个同名 VB-CABLE 设备，请只保留一个启用。",
  unsupported:"仅支持 Windows 桌面版。", failed:"无法打开 VB-CABLE，请检查设备是否被独占。"
};

async function createDecoder() {
  const { OpusDecoder } = await import("opus-decoder");
  const decoder = new OpusDecoder({ sampleRate:16000, channels:1 });
  await decoder.ready;
  return decoder;
}

// 实时通道不经过 VoiceTransferReceiver，不写 WAV、不调用识别 API。
// 蓝牙重新连接时，只有用户明确开启了自动采音才会建立新会话。
export class BleLiveMic {
  constructor({ cable, send, onChange, decode = createDecoder, now = () => performance.now() }) {
    this.cable = cable;
    this.send = send;
    this.onChange = onChange;
    this.decode = decode;
    this.now = now;
    this.setGainDb(0);
    this.removeLost = cable?.onLost(id => {
      if (this.session?.id === id) this.stop("VB-CABLE 已中断，请检查虚拟声卡后重试。");
    });
  }

  /** 增益仅作用于无线麦克风的输出，不改变 USB 麦克风或按住说话的录音。 */
  setGainDb(db) {
    this.gainDb = Number.isFinite(db) ? Math.max(-12, Math.min(18, db)) : 0;
    this.gain = 10 ** (this.gainDb / 20);
    return this.gainDb;
  }

  /** 每次 GATT 连接最多自动启动一次。手动停止或驱动故障后不反复拉起。 */
  syncAutoStart(enabled, connected, ready) {
    if (!enabled || !connected) {
      this.autoAttempted = false;
      return;
    }
    if (this.autoAttempted || (!ready && !this.session)) return;
    this.autoAttempted = true;
    return this.start();
  }

  publish(phase, message = "") {
    const s = this.session;
    if (s) s.phase = phase;
    const { lost = 0, received = 0, peak = 0 } = s || {};
    // 只在刷新 UI 时换算 dBFS。显示最近一个采样窗口的峰值，不把补的静音算作收到的包。
    const peakDb = peak > 0 ? Math.max(SILENCE_DB, 20 * Math.log10(Math.min(1, peak))) : SILENCE_DB;
    if (s) s.peak = 0;
    this.onChange({ phase, message, id:s?.id, gainDb:this.gainDb,
      lost, received, lossPercent:lost ? 100 * lost / (lost + received) : 0,
      peakDb, level:Math.max(0, 1 + peakDb / 60), clipped:peak > 1,
      seconds:s?.started != null ? Math.floor((this.now() - s.started) / 1000) : 0 });
  }

  async start() {
    if (!this.cable || this.session) return;
    const id = 1000 + crypto.getRandomValues(new Uint16Array(1))[0] % 9000;
    const s = this.session = { id, lost:0, received:0, peak:0, deadline:this.now() + 8000 };
    this.publish("opening");
    s.timer = setInterval(() => this.tick(s), METER_INTERVAL_MS);
    try {
      const result = await this.cable.start(id);
      if (this.session !== s) return;
      if (result !== "ready") return this.stop(cableHint[result] || cableHint.failed);
      const decoder = await this.decode();
      if (this.session !== s) return decoder.free();
      s.decoder = decoder;
      this.publish("waiting");
      s.deadline = this.now() + 4000;
      s.heartbeat = this.now();
      await this.control(s, 1);
    } catch {
      if (this.session === s) this.stop("无法初始化实时音频，请检查 VB-CABLE 和 Opus 解码器。");
    }
  }

  async control(s, action) {
    s.writing = true;
    try {
      if (!await this.send(buildLiveMicPacket(action, s.id))) throw new Error();
    } catch {
      if (this.session === s) this.stop("蓝牙写入失败，请重新连接 GATT。");
    } finally {
      s.writing = false;
    }
  }

  tick(s) {
    if (s !== this.session) return;
    const now = this.now();
    if (s.phase === "opening") {
      if (now >= s.deadline) this.stop("无线麦克风初始化超时，请检查虚拟声卡后重试。");
      return;
    }
    if (now >= s.deadline) {
      return this.stop(s.phase === "waiting" ? "键盘未响应，请确认已烧录支持蓝牙麦克风的固件。"
        : s.phase === "paused" ? "语音输入后未能恢复蓝牙麦克风，请重新开启。" : "超过 3 秒未收到音频，已停止。");
    }
    if (now - s.heartbeat >= 1000 && !s.writing) {
      s.heartbeat = now;
      this.control(s, 2);
    }
    if (s.phase === "live") this.publish("live");
  }

  stop(message = "", notify = true) {
    const s = this.session;
    if (!s) return;
    this.session = null;
    clearInterval(s.timer);
    this.cable.stop(s.id);
    if (!s.resetting) s.decoder?.free();
    if (notify && s.decoder) this.control(s, 0);
    this.publish("idle", message);
  }

  disconnected() {
    this.autoAttempted = false;
    this.stop("蓝牙 GATT 已断开，麦克风已停止。", false);
  }

  dispose() {
    this.stop();
    this.removeLost?.();
  }

  /** 按住说话独占采音。保留 VB-CABLE 和心跳，但不把识别音频送入通话。 */
  async pauseForVoice() {
    const s = this.session;
    if (!s?.streaming || s.phase === "paused") return;
    s.streaming = false;
    s.deadline = this.now() + VOICE_PAUSE_MS;
    s.peak = 0;
    this.publish("paused");
    // 固件恢复时重新初始化 Opus，解码器也清空旧状态。reset 会先释放旧实例，
    // 若用户此时停止，必须等初始化完成后再释放新实例。
    if (!s.decoder.reset || s.resetting) return;
    s.resetting = true;
    try {
      await s.decoder.reset();
      if (this.session !== s) s.decoder.free();
    } catch {
      if (this.session === s) this.stop("重置蓝牙音频解码器失败，请重新开启。");
    } finally {
      s.resetting = false;
    }
  }

  receive(packet) {
    const s = this.session;
    if (!s?.decoder || packet[0] !== 0xa7 || packet[1] !== 1 ||
        (packet[3] | packet[4] << 8) !== s.id) return;
    if (packet[2] === STOPPED && packet.length === 6) {
      return this.stop(reasons[packet[5]] ?? "键盘已停止传输。", false);
    }
    // 休眠恢复时，积压的通知可能比定时器先到，不允许旧音频延长过期会话。
    if (this.now() >= s.deadline) return this.tick(s);
    if (packet[2] === PAUSED && packet.length === 6) return void this.pauseForVoice();
    if (packet[2] === STREAMING && packet.length === 6) {
      // 旧固件 1/0 仅表示等待旋钮确认，不能当作已经开始采音。
      if (packet[5] !== 1) return this.stop("当前固件需要旋钮确认，请升级键盘固件后再开启麦克风。");
      s.streaming = true;
      s.deadline = this.now() + 3000;
      return;
    }

    if (packet[2] !== AUDIO || packet.length !== 47 || !s.streaming || s.resetting) return;
    const seq = packet[5] | packet[6] << 8;
    const gap = (seq - (s.next ?? 0)) & 0xffff;
    if (gap >= 0x8000) return; // 重复或晚到帧；16 位序号允许自然回绕
    s.lost += gap;
    s.next = (seq + 1) & 0xffff;
    try {
      const frame = s.decoder.decodeFrame(packet.subarray(7));
      if (frame.errors.length || frame.samplesDecoded !== 320 || frame.sampleRate !== 16000) throw new Error();
      const pcm = new Int16Array(320);
      let peak = 0;
      // 调整滑块时用一帧（20 ms）平滑过渡，避免增益突变产生咔嗒声。
      const previous = s.lastGain ?? this.gain;
      const step = (this.gain - previous) / pcm.length;
      for (let i = 0; i < pcm.length; ++i) {
        const sample = frame.channelData[0][i] * (previous + step * (i + 1));
        if (!Number.isFinite(sample)) throw new Error();
        peak = Math.max(peak, Math.abs(sample));
        // 写入 Int16 前饱和限幅，防止超过满量程后整数反向回绕。
        pcm[i] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      }
      s.lastGain = this.gain;
      // 小缺口补静音，长时间中断不追赶旧音频。
      for (let i = 0; i < Math.min(2, gap); i++) this.cable.pcm(s.id, new Uint8Array(640));
      this.cable.pcm(s.id, new Uint8Array(pcm.buffer));
      ++s.received;
      s.peak = Math.max(s.peak, peak);
      s.deadline = this.now() + 3000;
      if (s.phase !== "live") {
        s.started ??= this.now();
        this.publish("live");
      }
    } catch {
      this.stop("实时音频解码或输出失败，请检查键盘固件和虚拟声卡。");
    }
  }
}
