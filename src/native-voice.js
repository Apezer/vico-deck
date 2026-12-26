// 排除 Windows 的两个默认设备别名。存在多个同名实体时不能确定是哪一把键盘。
export async function findVicoMicrophone(media = navigator.mediaDevices) {
  if (!media?.getUserMedia || !media.enumerateDevices) return null;
  const inputs = (await media.enumerateDevices()).filter(({ kind, deviceId, label }) =>
    kind === "audioinput" && deviceId && !["default", "communications"].includes(deviceId) &&
    /\bVico Keyboard Microphone\b/i.test(label));
  return inputs.length === 1 ? inputs[0].deviceId : null;
}

// HID 只传输触发键及本次按压的序号。重复的心跳既不能重新录音，也不能重复提交。
export class NativeVoice {
  constructor(recorder, emit) {
    this.recorder = recorder;
    this.emit = emit;
    this.session = null;
    this.sequence = null;
  }

  receive([trigger, sequence], deviceId) {
    if (!deviceId || trigger > 9 || sequence == null) return;
    if (!trigger) {
      if (sequence !== this.sequence) return;
      clearTimeout(this.timer);
      if (this.session?.ready) this.recorder.stop();
      else this.cancel("按住时间太短，请等麦克风就绪后再松开");
      return;
    }
    if (sequence !== this.sequence) {
      this.cancel("上一段录音已中断");
      this.sequence = sequence;
      void this.begin(deviceId, trigger);
    }
    if (!this.session) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.cancel("键盘控制信号中断，已停止录音"), 2500);
  }

  async begin(deviceId, triggerKey) {
    const session = { abort:new AbortController(), ready:false };
    this.session = session;
    const sessionId = "usb-" + Date.now();
    const maxSeconds = 600;
    const fail = error => {
      if (this.session !== session) return;
      this.cancel(error.name === "NotAllowedError"
        ? "请在 Windows 隐私设置中允许 VicoDeck 访问麦克风"
        : error.message || "无法打开 Vico 麦克风");
    };
    try {
      await this.recorder.start(deviceId, (wavBytes, meta) => {
        if (this.session !== session) return;
        this.session = null;
        clearTimeout(this.timer);
        this.emit({ type:"complete", native:true, source:"keyboard", sessionId, wavBytes,
          duration:meta.durationSeconds, sampleRate:meta.sampleRate });
      }, fail, maxSeconds, { signal:session.abort.signal, sampleRate:16000 });
      if (this.session !== session) return;
      session.ready = true;
      this.emit({ type:"recording", native:true, sessionId, triggerKey, maxSeconds });
    } catch (error) {
      fail(error);
    }
  }

  cancel(message) {
    clearTimeout(this.timer);
    if (!this.session) return;
    this.session.abort.abort();
    this.session = null;
    this.recorder.cancel();
    this.emit({ type:"error", native:true, message });
  }
}
