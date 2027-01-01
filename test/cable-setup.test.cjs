const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { install } = require("../electron/cable-setup.cjs");

const windows = process.platform === "win32" && process.arch === "x64";

function mock(fetch, openPath = () => { throw new Error("不应打开目录"); }) {
  const app = new EventEmitter();
  const ipcMain = new EventEmitter();
  const sender = new EventEmitter();
  sender.mainFrame = {};
  const event = { sender, senderFrame:sender.mainFrame };
  const actions = {};
  ipcMain.handle = (key, fn) => { actions[key] = fn; };
  install({ app, ipcMain, window:() => ({ webContents:sender }), net:{fetch}, shell:{openPath} });
  return {
    start:(extra = {}) => actions["cable:setup"]({ ...event, ...extra }),
    cancel:() => ipcMain.emit("cable:setup-cancel", event),
    app, sender
  };
}

test("不允许其他窗口或子页面请求下载", async () => {
  let downloads = 0;
  const ipc = mock(() => { downloads++; });
  assert.equal((await ipc.start({ sender:{} })).ok, false);
  assert.equal((await ipc.start({ senderFrame:{} })).ok, false);
  assert.equal(downloads, 0);
});

test("重复点击不会并发下载，取消、重载或退出后释放任务", { skip: !windows }, async () => {
  let downloads = 0;
  const ipc = mock((_url, { signal }) => new Promise((_, reject) => {
    downloads++;
    signal.addEventListener("abort", () => reject(new Error("cancelled")));
  }));
  const first = ipc.start();
  assert.equal((await ipc.start()).code, "busy");
  assert.equal(downloads, 1);
  ipc.cancel();
  assert.equal((await first).code, "cancelled");
  const second = ipc.start();
  ipc.sender.emit("did-start-loading");
  assert.equal((await second).code, "cancelled");
  const third = ipc.start();
  ipc.app.emit("before-quit");
  assert.equal((await third).code, "cancelled");
  assert.equal(ipc.sender.listenerCount("destroyed"), 0);
});

test("仅请求官方固定地址，拒绝错误响应、超限文件或错误摘要", { skip: !windows }, async () => {
  let response, address, settings;
  const ipc = mock((url, options) => {
    address = url;
    settings = options;
    return response;
  });
  response = new Response("", { status:404 });
  assert.equal((await ipc.start()).code, "download");
  assert.equal(address, "https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip");
  assert.equal(settings.redirect, "error");
  for (const length of [1024, 1324680, 1324681]) {
    response = new Response(new Uint8Array(length));
    assert.equal((await ipc.start()).code, "integrity");
  }
});

// 可选离线集成测试：用已下载的原包和独立临时目录验证 Windows 签名，不打开资源管理器。
test("官方 Pack46 经签名验证后才交付目录", { skip: !windows || !process.env.VICO_TEST_VBCABLE_ZIP }, async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "VicoDeck-Test-"));
  t.after(() => fs.rm(tmp, { recursive:true, force:true, maxRetries:3 }));
  const data = await fs.readFile(process.env.VICO_TEST_VBCABLE_ZIP);
  let opened;
  const ipc = mock(() => new Response(data), folder => { opened = folder; return ""; });
  ipc.app.getPath = () => tmp;
  const result = await ipc.start();
  assert.equal(result.ok, true, result.message);
  assert.equal(path.dirname(opened), tmp);
  assert.equal(result.folder, opened);
  assert.equal(result.installer, "VBCABLE_Setup_x64.exe");
  assert.equal((await fs.readdir(opened)).length, 31);
});
