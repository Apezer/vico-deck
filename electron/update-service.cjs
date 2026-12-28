const UPDATE_URL = "https://update.zheng2005.xyz/";
const FIRST_CHECK_DELAY = 10_000;
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;

// 更新清单可能只有安装包信息。仅向界面提供纯文本，不加载远端 HTML。
function releaseNotes(info) {
  const notes = info?.releaseNotes;
  const text = Array.isArray(notes) ? notes.map(item => item?.note).filter(Boolean).join("\n") : notes;
  return typeof text === "string" ? text.trim().slice(0, 5000) : "";
}

/**
 * 将 electron-updater 的事件封装成可序列化状态，供渲染进程安全展示。
 * 下载和安装只能通过这里暴露的方法触发，渲染进程无法控制更新地址。
 */
class UpdateService {
  constructor({ app, autoUpdater, getWindow }) {
    this.app = app;
    this.autoUpdater = autoUpdater;
    this.getWindow = getWindow;
    this.started = false;
    this.timer = null;
    this.silentState = null;
    this.state = {
      status:"idle",
      currentVersion:app.getVersion(),
      version:null,
      hasUpdate:false,
      releaseNotes:"",
      percent:0,
      message:"点击按钮检查新版本"
    };
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.autoUpdater.autoDownload = false;
    this.autoUpdater.autoInstallOnAppQuit = true;
    this.autoUpdater.setFeedURL({ provider:"generic", url:UPDATE_URL });

    this.autoUpdater.on("update-available", (info) => {
      this.setState("available", {
        version:String(info?.version || ""),
        hasUpdate:true,
        releaseNotes:releaseNotes(info),
        percent:0,
        message:`发现新版本 ${info?.version || ""}`.trim()
      });
    });
    this.autoUpdater.on("update-not-available", (info) => {
      this.setState("up-to-date", {
        version:String(info?.version || this.app.getVersion()),
        hasUpdate:false,
        releaseNotes:"",
        percent:0,
        message:"当前已经是最新版本"
      });
    });
    this.autoUpdater.on("download-progress", (progress = {}) => {
      const percent = Math.max(0, Math.min(100, Number(progress.percent) || 0));
      this.setState("downloading", {
        percent,
        transferred:Number(progress.transferred) || 0,
        total:Number(progress.total) || 0,
        bytesPerSecond:Number(progress.bytesPerSecond) || 0,
        message:`正在下载更新 ${Math.round(percent)}%`
      });
    });
    this.autoUpdater.on("update-downloaded", (info) => {
      this.setState("downloaded", {
        hasUpdate:true,
        version:String(info?.version || this.state.version || ""),
        percent:100,
        message:"更新已下载，重启软件即可安装"
      });
    });
    this.autoUpdater.on("error", (error) => {
      if (this.silentState) return;
      this.setState("error", {
        percent:0,
        message:this.errorMessage(error)
      });
    });
    if (this.app.isPackaged) this.scheduleCheck(FIRST_CHECK_DELAY);
  }

  // 主进程定时检查，即使主窗口隐藏到托盘也能收到更新。绝不主动打开窗口。
  scheduleCheck(delay) {
    this.timer = setTimeout(() => {
      this.scheduleCheck(CHECK_INTERVAL);
      void this.check({ silent:true });
    }, delay);
    this.timer.unref();
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
  }

  snapshot() {
    return { ...this.state };
  }

  async check({ silent = false } = {}) {
    if (!this.app.isPackaged) {
      return this.setState("development", {
        message:"开发模式不执行自动更新，请在安装版中测试"
      });
    }
    if (["checking", "downloading", "downloaded"].includes(this.state.status)) {
      return this.snapshot();
    }
    // 静默检查失败时保留上次可用的版本和徽标，不把网络错误推给用户。
    this.silentState = silent ? this.snapshot() : null;
    try {
      this.setState("checking", { percent:0, message:"正在检查更新…" });
      await this.autoUpdater.checkForUpdates();
      return this.snapshot();
    } catch (error) {
      if (this.silentState) return this.setState(this.silentState.status, this.silentState);
      this.setState("error", { percent:0, message:this.errorMessage(error) });
      return this.snapshot();
    } finally {
      this.silentState = null;
    }
  }

  async download() {
    if (!this.app.isPackaged) return this.check();
    if (this.state.status !== "available") {
      throw new Error("当前没有等待下载的新版本");
    }
    try {
      this.setState("downloading", { percent:0, message:"正在准备下载更新…" });
      await this.autoUpdater.downloadUpdate();
      return this.snapshot();
    } catch (error) {
      this.setState("error", { percent:0, message:this.errorMessage(error) });
      return this.snapshot();
    }
  }

  install() {
    if (this.state.status !== "downloaded") {
      throw new Error("更新尚未下载完成");
    }
    setImmediate(() => this.autoUpdater.quitAndInstall(false, true));
    return true;
  }

  setState(status, patch = {}) {
    this.state = {
      ...this.state,
      ...patch,
      status,
      currentVersion:this.app.getVersion()
    };
    const window = this.getWindow?.();
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed?.()) {
      window.webContents.send("updater:state-changed", this.snapshot());
    }
    return this.snapshot();
  }

  errorMessage(error) {
    const message = String(error?.message || "检查更新失败");
    if (/404|latest\.yml/i.test(message)) {
      return "更新服务器尚未发布版本文件";
    }
    if (/net::|network|ENOTFOUND|ECONN/i.test(message)) {
      return "无法连接更新服务器，请检查网络后重试";
    }
    return message.slice(0, 240);
  }
}

module.exports = { UPDATE_URL, UpdateService };
