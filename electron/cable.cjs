const { spawn } = require("node:child_process");
const path = require("node:path");

// 子进程只接受固定格式的 PCM，不接收路径、设备名称或任意命令。
function install({ app, ipcMain, window }) {
  const binary = app.isPackaged
    ? path.join(process.resourcesPath, "music", "CableSink.exe")
    : path.join(__dirname, "../native/music/bin/CableSink.exe");
  let current;
  function stop() {
    const session = current;
    current = null;
    session?.child.kill();
  }

  function launch(sender, id) {
    if (process.platform !== "win32") return Promise.resolve("unsupported");
    const probe = !id;
    if (!probe) stop();
    return new Promise(resolve => {
      const child = spawn(binary, probe ? ["--probe"] : [], {
        windowsHide:true, stdio:["pipe", "pipe", "ignore"]
      });
      if (!probe) current = { child, id, ready:false, blocked:false };
      const timeout = setTimeout(() => { child.kill(); failed(); }, 4000);
      function failed() {
        clearTimeout(timeout);
        resolve("failed");
        if (current?.child !== child) return;
        const notify = current.ready;
        stop();
        if (notify && !sender.isDestroyed()) sender.send("cable:lost", id);
      }
      child.once("error", failed);
      child.stdin.on("error", failed);
      child.once("close", failed);
      child.stdin.on("drain", () => {
        if (current?.child === child) current.blocked = false;
      });
      let output = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", text => {
        output += text;
        if (!output.includes("\n")) return;
        clearTimeout(timeout);
        const result = output.trim();
        if (!probe && current?.child === child && result === "ready") current.ready = true;
        resolve(result);
        if (probe || result !== "ready") child.kill();
      });
    });
  }

  const allowed = event => event.sender === window()?.webContents;
  ipcMain.handle("cable:probe", event => allowed(event) ? launch(event.sender, 0) : "failed");
  ipcMain.handle("cable:start", (event, id) => {
    if (!allowed(event) || !Number.isInteger(id) || id < 1000 || id > 9999) return "failed";
    return launch(event.sender, id);
  });
  ipcMain.on("cable:pcm", (event, id, bytes) => {
    if (!allowed(event) || !current?.ready || current.id !== id || current.blocked ||
        !(bytes instanceof Uint8Array) || bytes.byteLength !== 640) return;
    current.blocked = !current.child.stdin.write(bytes);
  });
  ipcMain.on("cable:stop", (event, id) => {
    if (allowed(event) && current?.id === id) stop();
  });
  app.on("before-quit", stop);
  return { stop };
}
module.exports = { install };
