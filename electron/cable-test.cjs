const childProcess = require("node:child_process");
const path = require("node:path");
const { createInterface } = require("node:readline");

// 子进程持有本次的 5 秒音频。主进程和页面只收到状态、音量、物理输出列表。
// 取消、回放结束或待机超时即释放子进程，回放不打开默认设备。
function install({ app, ipcMain, window, tools = childProcess }) {
  const binary = app.isPackaged
    ? path.join(process.resourcesPath, "music", "CableTest.exe")
    : path.join(__dirname, "../native/music/bin/CableTest.exe");
  const failure = (code, source) => ({
    ok:false, code, error:{
      missing:source === "usb" ? "未找到 Vico USB 麦克风，请确认已开启原生麦克风并重启键盘。"
                              : "未找到 CABLE Output，请检查 VB-CABLE 是否已安装并启用。",
      duplicate:"找到多个同名录音设备，请只保留一个启用。",
      permission:"请在 Windows 隐私设置中允许桌面应用访问麦克风。",
      output:"请重新选择可用的扬声器或耳机，不能通过虚拟声卡回放。",
      timeout:"音频设备响应超时，请检查设备后重试。",
      failed:"音频测试失败，请检查设备是否可用或被独占。",
      expired:"录音已释放，请重新录制。",
      cancelled:"测试已取消。",
      busy:"正在测试麦克风，请先结束本次测试。",
      invalid:"无法执行该测试请求。"
    }[code] || "音频测试失败。"
  });
  let session = null;
  let speakers = new Set();

  function stop(result = failure("cancelled")) {
    const s = session;
    if (!s) return;
    session = null;
    clearTimeout(s.timer);
    s.child.kill();
    s.resolve?.(result);
  }

  function outputs() {
    return new Promise(resolve => {
      tools.execFile(binary, ["--outputs"], { windowsHide:true, timeout:4000, encoding:"utf8" }, (err, text) => {
        if (err) return resolve(failure("failed"));
        const outputs = text.split(/\r?\n/).filter(Boolean).map(line => {
          const [id, name] = line.split("\t");
          return { id, name };
        }).filter(item => item.id && item.name);
        speakers = new Set(outputs.map(o => o.id));
        resolve({ ok:true, outputs });
      });
    });
  }

  function waitFor(s, phase) {
    clearTimeout(s.timer);
    s.phase = phase;
    return new Promise(resolve => {
      s.resolve = resolve;
      s.timer = setTimeout(() => {
        if (session === s) stop(failure("timeout"));
      }, 11000);
    });
  }

  function record(event, source) {
    if (source !== "ble" && source !== "usb") return failure("invalid");
    if (session && session.phase !== "ready") return failure("busy");
    stop();
    const child = tools.spawn(binary, ["--record", source], {
      windowsHide:true, stdio:["pipe", "pipe", "ignore"]
    });
    const s = session = { child };
    const result = waitFor(s, "recording");
    const failed = () => { if (session === s) stop(failure("failed")); };
    child.once("error", failed);
    child.once("close", failed);
    child.stdin.on("error", failed);
    const lines = createInterface({ input:child.stdout, crlfDelay:Infinity });
    lines.on("error", failed);
    lines.on("line", line => {
      if (session !== s) return;
      if (event.sender.isDestroyed()) return stop();
      const [tag, value, avg] = line.split(" ");
      if (tag === "error") return stop(failure(value, source));
      if (s.phase === "playing" && tag === "played") return stop({ ok:true });
      const peak = Number(value), rms = Number(avg);
      if (s.phase !== "recording" || !(peak >= 0 && peak <= 1)) return failed();
      if (tag === "level") return event.sender.send("cable-test:level", peak);
      if (tag !== "recorded" || !(rms >= 0 && rms <= 1)) return failed();
      clearTimeout(s.timer);
      s.phase = "ready";
      s.resolve({ ok:true, peak, rms });
      s.resolve = null;
      s.timer = setTimeout(() => {
        if (session === s) stop();
      }, 120000);
    });
    return result;
  }

  function play(id) {
    if (session?.phase !== "ready") return failure(session ? "busy" : "expired");
    if (!speakers.has(id)) return failure("output");
    const result = waitFor(session, "playing");
    session.child.stdin.end(id + "\n");
    return result;
  }

  function handle(command, run) {
    ipcMain.handle("cable-test:" + command, async (event, value) => {
      if (!event.sender || event.sender !== window()?.webContents ||
          event.senderFrame !== event.sender.mainFrame) return failure("invalid");
      try { return await run(event, value); } catch { return failure("failed"); }
    });
  }
  handle("outputs", outputs);
  handle("record", record);
  handle("play", (_event, id) => play(id));
  handle("stop", () => { stop(); return { ok:true }; });
  app.on("before-quit", () => stop());
  return { stop:() => stop() };
}

module.exports = { install };
