const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_ENDPOINT = "https://update.zheng2005.xyz/api/online/heartbeat";

/**
 * 在主进程中维护匿名在线心跳。
 *
 * 匿名 ID 是本机随机生成的 UUID，不包含用户名、硬件标识、键盘地址或其他
 * 可识别信息。服务故障只会更新展示状态，不会影响设备连接和其他功能。
 */
class OnlinePresenceService {
  constructor({
    appVersion,
    storagePath,
    endpoint = DEFAULT_ENDPOINT,
    fetchImpl = globalThis.fetch,
    heartbeatMs = 60_000,
    requestTimeoutMs = 8_000,
    onState = () => {}
  }) {
    this.appVersion = String(appVersion || "unknown");
    this.storagePath = storagePath;
    this.endpoint = endpoint;
    this.fetchImpl = fetchImpl;
    this.heartbeatMs = heartbeatMs;
    this.requestTimeoutMs = requestTimeoutMs;
    this.onState = onState;
    this.enabled = false;
    this.timer = null;
    this.activeRequest = null;
    this.clientId = null;
    this.state = {
      status:"disabled",
      online:null,
      updatedAt:0,
      message:"匿名在线统计已关闭"
    };
  }

  snapshot() {
    return { ...this.state };
  }

  publish(patch) {
    this.state = { ...this.state, ...patch };
    this.onState(this.snapshot());
    return this.snapshot();
  }

  loadClientId() {
    if (this.clientId) return this.clientId;
    try {
      const saved = JSON.parse(fs.readFileSync(this.storagePath, "utf8"));
      if (/^[0-9a-f-]{36}$/i.test(saved.clientId || "")) {
        this.clientId = saved.clientId;
        return this.clientId;
      }
    } catch {
      // 首次运行或文件损坏时重新生成，不读取任何系统或硬件标识。
    }
    this.clientId = crypto.randomUUID();
    fs.mkdirSync(path.dirname(this.storagePath), { recursive:true });
    fs.writeFileSync(this.storagePath, JSON.stringify({ clientId:this.clientId }, null, 2), "utf8");
    return this.clientId;
  }

  configure(enabled) {
    const nextEnabled = Boolean(enabled);
    if (nextEnabled === this.enabled) return this.snapshot();
    this.enabled = nextEnabled;
    this.cancelScheduledHeartbeat();
    this.activeRequest?.abort();
    this.activeRequest = null;
    if (!nextEnabled) {
      return this.publish({ status:"disabled", online:null, updatedAt:0, message:"匿名在线统计已关闭" });
    }
    this.publish({ status:"connecting", message:"正在获取在线人数…" });
    this.scheduleHeartbeat(0);
    return this.snapshot();
  }

  cancelScheduledHeartbeat() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  scheduleHeartbeat(delayMs = this.heartbeatMs) {
    this.cancelScheduledHeartbeat();
    if (!this.enabled) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.heartbeat().catch(() => {});
    }, delayMs);
    this.timer.unref?.();
  }

  async heartbeat() {
    if (!this.enabled) return this.snapshot();
    this.activeRequest?.abort();
    const controller = new AbortController();
    this.activeRequest = controller;
    const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    timeout.unref?.();
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method:"POST",
        headers:{ "content-type":"application/json", "cache-control":"no-store" },
        body:JSON.stringify({ clientId:this.loadClientId(), appVersion:this.appVersion }),
        signal:controller.signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      if (!Number.isInteger(result.online) || result.online < 0) throw new Error("服务器返回了无效人数");
      return this.publish({
        status:"online",
        online:result.online,
        updatedAt:Date.now(),
        message:`当前 ${result.online} 人在线`
      });
    } catch (error) {
      if (!this.enabled) return this.snapshot();
      return this.publish({
        status:"offline",
        message:error?.name === "AbortError" ? "在线人数请求超时" : "在线人数暂不可用"
      });
    } finally {
      clearTimeout(timeout);
      if (this.activeRequest === controller) this.activeRequest = null;
      this.scheduleHeartbeat();
    }
  }

  refresh() {
    if (!this.enabled) return Promise.resolve(this.snapshot());
    this.cancelScheduledHeartbeat();
    this.publish({ status:"connecting", message:"正在刷新在线人数…" });
    return this.heartbeat();
  }

  stop() {
    this.enabled = false;
    this.cancelScheduledHeartbeat();
    this.activeRequest?.abort();
    this.activeRequest = null;
  }
}

module.exports = { DEFAULT_ENDPOINT, OnlinePresenceService };
