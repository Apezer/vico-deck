export const AUTO_CONNECT_INTERVALS = [5, 10, 30, 60, 300, 600, 900, 1800];

function normalizeInterval(seconds) {
  const value = Number(seconds);
  return AUTO_CONNECT_INTERVALS.includes(value) ? value : 30;
}

/**
 * 管理 Vico Keyboard 的非交互式自动连接。
 *
 * 自动连接器按 USB、蓝牙顺序工作。蓝牙扫描由 Electron 主进程静默筛选
 * 名称精确匹配的 Vico Keyboard，不向用户弹出设备选择窗口。用户主动断开
 * 后暂停本次应用会话，直到用户手动连接、点击“立即尝试”或重新开启自动连接。
 */
export class AutoConnectionManager {
  constructor({
    restoreUsb,
    restoreBle,
    hasUsb,
    disconnectUsb = () => {},
    disconnectBle = () => {},
    isConnected,
    isBusy = () => false,
    onState = () => {},
    onConnected = () => {},
    // 使用包装函数保持浏览器原生计时器的正确调用上下文。
    setTimer = (callback, delay) => setTimeout(callback, delay),
    clearTimer = (timer) => clearTimeout(timer),
    now = () => Date.now()
  }) {
    this.restoreUsb = restoreUsb;
    this.restoreBle = restoreBle;
    this.hasUsb = hasUsb;
    this.usbProbes = new Set();
    this.bleScan = null;
    this.manualConnecting = false;
    this.disconnectUsb = disconnectUsb;
    this.disconnectBle = disconnectBle;
    this.isConnected = isConnected;
    this.isBusy = isBusy;
    this.onState = onState;
    this.onConnected = onConnected;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.now = now;
    this.enabled = false;
    this.intervalSeconds = 30;
    this.lastTransport = null;
    this.manualPaused = false;
    this.running = false;
    // USB 握手必须串行；蓝牙自动扫描则可以被新出现的 USB 打断。
    this.immediateRetryPending = false;
    this.timer = null;
    this.destroyed = false;
  }

  configure({ enabled, intervalSeconds, lastTransport }) {
    const wasEnabled = this.enabled;
    const previousInterval = this.intervalSeconds;
    this.enabled = Boolean(enabled);
    this.intervalSeconds = normalizeInterval(intervalSeconds);
    this.lastTransport = lastTransport === "ble" ? "ble" : lastTransport === "usb" ? "usb" : null;

    if (!this.enabled) {
      this.cancelDiscovery();
      this.immediateRetryPending = false;
      this.clearScheduledAttempt();
      this.publish({ state:"disabled", nextAttemptAt:null });
      return;
    }

    if (!wasEnabled) this.manualPaused = false;
    if (this.manualPaused) {
      this.publish({ state:"paused", nextAttemptAt:null });
      return;
    }
    if (this.isConnected()) {
      this.clearScheduledAttempt();
      return;
    }
    if (wasEnabled && previousInterval !== this.intervalSeconds && this.timer !== null) {
      this.schedule(this.intervalSeconds * 1000, true);
      return;
    }
    this.schedule(0);
  }

  setBusy(busy) {
    if (!busy && this.enabled && !this.manualPaused && !this.isConnected()) this.schedule(0, true);
  }

  notifyConnected(transport) {
    // 自动连接关闭或用户主动断开后，不允许迟到的连接事件覆盖当前状态。
    if (!this.enabled || this.manualPaused) return;
    this.clearUsbProbes();
    this.immediateRetryPending = false;
    this.clearScheduledAttempt();
    this.publish({ state:"connected", transport, nextAttemptAt:null });
  }

  notifyDisconnected(previousTransport) {
    if (!this.enabled || this.manualPaused || this.manualConnecting || this.destroyed) return;
    if (previousTransport === "ble" && this.hasUsb) this.probeUsbAfterBleLoss();
    // 读取预设等初始化工作尚未完成时，也可能已经拨动了开关。
    if (this.running) {
      if (previousTransport) this.notifyTransportAvailable();
      return;
    }
    this.schedule(0, true);
  }

  /** USB 枚举或其他物理通道刚变为可用时，打断原来的定时等待。 */
  notifyTransportAvailable() {
    if (!this.enabled || this.manualPaused || this.manualConnecting || this.destroyed ||
        this.isConnected() || this.isBusy()) return false;
    if (this.running) {
      this.immediateRetryPending = true;
      this.bleScan?.abort();
      return true;
    }
    this.schedule(0, true);
    return true;
  }

  // WebHID 的 connect 有时晚到或缺失。只在蓝牙真实断开后的首秒补查，
  // 不在等待休眠键盘时持续轮询，也不在探测过程中打开设备。
  probeUsbAfterBleLoss() {
    this.clearUsbProbes();
    for (const delay of [200, 500, 1000]) {
      const timer = this.setTimer(async () => {
        try {
          if (await this.hasUsb() && this.usbProbes.has(timer)) this.notifyTransportAvailable();
        } catch {
          // 系统仍在枚举，余下的补查和正常重试继续执行。
        } finally {
          this.usbProbes.delete(timer);
        }
      }, delay);
      this.usbProbes.add(timer);
    }
  }

  clearUsbProbes() {
    for (const timer of this.usbProbes) this.clearTimer(timer);
    this.usbProbes.clear();
  }

  cancelDiscovery() {
    this.clearUsbProbes();
    this.bleScan?.abort();
  }

  pauseForManualDisconnect() {
    this.cancelDiscovery();
    this.manualConnecting = false;
    this.manualPaused = true;
    this.immediateRetryPending = false;
    this.clearScheduledAttempt();
    this.publish({ state:this.enabled ? "paused" : "disabled", nextAttemptAt:null });
  }

  beginManualConnect() {
    this.manualConnecting = true;
    this.cancelDiscovery();
    this.manualPaused = false;
    this.immediateRetryPending = false;
    this.clearScheduledAttempt();
    this.publish({ state:this.enabled ? "connecting" : "disabled", manual:true, nextAttemptAt:null });
  }

  finishManualConnect(connected, transport = null) {
    this.manualConnecting = false;
    if (connected) {
      this.onConnected(transport);
      if (this.enabled) this.notifyConnected(transport);
      else this.publish({ state:"disabled", nextAttemptAt:null });
    } else if (this.enabled) {
      this.schedule(this.intervalSeconds * 1000);
    } else {
      this.publish({ state:"disabled", nextAttemptAt:null });
    }
  }

  retryNow() {
    if (!this.enabled) return false;
    this.manualPaused = false;
    if (this.running) {
      this.immediateRetryPending = true;
      return true;
    }
    this.schedule(0, true);
    return true;
  }

  stop() {
    this.cancelDiscovery();
    this.destroyed = true;
    this.immediateRetryPending = false;
    this.clearScheduledAttempt();
  }

  clearScheduledAttempt() {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  schedule(delay, replace = false) {
    if (this.destroyed || !this.enabled || this.manualPaused || this.manualConnecting || this.running || this.isConnected()) return;
    if (this.timer !== null && !replace) return;
    this.clearScheduledAttempt();
    const milliseconds = Math.max(0, Number(delay) || 0);
    this.publish({
      state:milliseconds === 0 ? "waiting" : "retrying",
      nextAttemptAt:this.now() + milliseconds
    });
    this.timer = this.setTimer(() => {
      this.timer = null;
      return this.attempt();
    }, milliseconds);
  }

  async attempt() {
    if (this.destroyed || !this.enabled || this.manualPaused || this.manualConnecting || this.running || this.isConnected()) return false;
    if (this.isBusy()) {
      this.schedule(this.intervalSeconds * 1000);
      return false;
    }

    this.running = true;
    this.publish({ state:"connecting", manual:false, nextAttemptAt:null });
    // 每轮固定 USB 优先；USB 模式不可用时再扫描蓝牙 GATT。
    const transports = ["usb", "ble"];
    try {
      for (const transport of transports) {
        if (this.destroyed || !this.enabled || this.manualPaused || this.manualConnecting || this.isConnected()) return false;
        try {
          let status;
          if (transport === "usb") {
            status = await this.restoreUsb();
          } else {
            // 枚举事件若到达于 USB 查询过程中，直接重新查 USB，避免开启无用扫描。
            if (this.immediateRetryPending) return false;
            const controller = this.bleScan = new AbortController();
            const cancelled = new Promise(resolve =>
              controller.signal.addEventListener("abort", () => resolve(null), { once:true }));
            status = await Promise.race([this.restoreBle(controller.signal), cancelled]);
            if (controller.signal.aborted) return false;
          }
          if (this.destroyed || !this.enabled || this.manualPaused) {
            if (status?.state === "connected") {
              await Promise.resolve(transport === "usb" ? this.disconnectUsb() : this.disconnectBle()).catch(() => {});
            }
            if (!this.destroyed) {
              this.publish({
                state:this.enabled ? "paused" : "disabled",
                nextAttemptAt:null
              });
            }
            return false;
          }
          if (status?.state === "connected" || this.isConnected()) {
            this.lastTransport = transport;
            this.onConnected(transport);
            this.notifyConnected(transport);
            return true;
          }
        } catch {
          // 自动连接失败不打扰用户，下一轮按设置的间隔继续尝试。
        }
      }
      return false;
    } finally {
      this.bleScan = null;
      this.running = false;
      const retryImmediately = this.immediateRetryPending;
      this.immediateRetryPending = false;
      if (!this.destroyed && this.enabled && !this.manualPaused && !this.isConnected()) {
        this.schedule(retryImmediately ? 0 : this.intervalSeconds * 1000, retryImmediately);
      }
    }
  }

  publish(patch) {
    this.onState({
      state:"idle",
      intervalSeconds:this.intervalSeconds,
      nextAttemptAt:null,
      ...patch
    });
  }
}

