const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { mock } = require("node:test");
const { UPDATE_URL, UpdateService } = require("../electron/update-service.cjs");

class FakeUpdater extends EventEmitter {
  setFeedURL(value) { this.feed = value; }
  async checkForUpdates() {
    this.emit("checking-for-update");
    this.emit("update-available", { version:"0.3.0" });
  }
  async downloadUpdate() {
    this.emit("download-progress", { percent:42, transferred:42, total:100 });
    this.emit("update-downloaded", { version:"0.3.0" });
  }
  quitAndInstall(silent, forceRunAfter) {
    this.installArgs = { silent, forceRunAfter };
  }
}

async function run() {
  const updater = new FakeUpdater();
  const events = [];
  const window = {
    isDestroyed:() => false,
    webContents:{ send:(_channel, value) => events.push(value) }
  };
  const service = new UpdateService({
    app:{ getVersion:() => "0.2.0", isPackaged:true },
    autoUpdater:updater,
    getWindow:() => window
  });

  service.start();
  assert.deepEqual(updater.feed, { provider:"generic", url:UPDATE_URL });
  assert.equal(updater.autoDownload, false);

  assert.equal((await service.check()).status, "available");
  assert.equal(service.snapshot().version, "0.3.0");
  assert.equal(service.snapshot().hasUpdate, true);
  assert.equal(service.snapshot().releaseNotes, "");
  assert.equal((await service.download()).status, "downloaded");
  assert.equal(service.snapshot().percent, 100);
  assert.ok(events.some((event) => event.status === "downloading" && event.percent === 42));

  assert.equal(service.install(), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(updater.installArgs, { silent:false, forceRunAfter:true });
  service.stop();

  const development = new UpdateService({
    app:{ getVersion:() => "0.2.0", isPackaged:false },
    autoUpdater:new FakeUpdater(),
    getWindow:() => null
  });
  development.start();
  assert.equal(development.timer, null);
  assert.equal((await development.check()).status, "development");
  await testSilentChecks();
}

async function testSilentChecks() {
  mock.timers.enable({ apis:["setTimeout"] });
  const updater = new FakeUpdater();
  const events = [];
  const service = new UpdateService({
    app:{ isPackaged:true, getVersion:() => "0.2.27" },
    autoUpdater:updater,
    getWindow:() => ({ isDestroyed:() => false, webContents:{ send:(_, value) => events.push(value) } })
  });
  let checks = 0;
  const interval = 6 * 60 * 60 * 1000;
  updater.checkForUpdates = async () => {
    checks++;
    if (checks === 1) {
      updater.emit("update-available", { version:"0.2.28", releaseNotes:"测试更新说明" });
    } else if (checks === 2) {
      const error = new Error("ENOTFOUND");
      updater.emit("error", error);
      throw error;
    } else {
      updater.emit("update-not-available", { version:"0.2.27" });
    }
  };
  try {
    service.start();
    service.start();
    mock.timers.tick(9999);
    assert.equal(checks, 0);
    mock.timers.tick(1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 1);
    assert.equal(service.snapshot().releaseNotes, "测试更新说明");
    assert.equal(service.snapshot().status, "available");
    mock.timers.tick(interval);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 2);
    assert.equal(service.snapshot().status, "available");
    assert.equal(service.snapshot().hasUpdate, true);
    assert.ok(!events.some(x => x.status === "error"));
    mock.timers.tick(interval);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(service.snapshot().hasUpdate, false);
    assert.equal(service.snapshot().releaseNotes, "");
    updater.emit("update-available", {version:"0.2.29"});
    await service.download();
    mock.timers.tick(interval);
    assert.equal(checks, 3);
    assert.equal(service.snapshot().status, "downloaded");
    assert.equal(updater.installArgs, undefined);
    service.stop();
    mock.timers.tick(interval);
    assert.equal(service.timer, null);
  } finally {
    mock.timers.reset();
  }
}

run().then(() => console.log("Update service passed: check, download and install states"));
