import assert from "node:assert/strict";
import { AutoConnectionManager } from "../src/auto-connection.js";

const scheduled = [];
const states = [];
const calls = [];
const remembered = [];
let connected = false;
let usbResult = { state:"disconnected" };
let bleResult = { state:"disconnected" };

const manager = new AutoConnectionManager({
  restoreUsb:async () => {
    calls.push("usb");
    if (usbResult.state === "connected") connected = true;
    return usbResult;
  },
  restoreBle:async () => {
    calls.push("ble");
    if (bleResult.state === "connected") connected = true;
    return bleResult;
  },
  isConnected:() => connected,
  onState:(state) => states.push(state),
  onConnected:(transport) => remembered.push(transport),
  setTimer:(callback, delay) => {
    const timer = { callback, delay, cancelled:false };
    scheduled.push(timer);
    return timer;
  },
  clearTimer:(timer) => { timer.cancelled = true; },
  now:() => 1000
});

const latestTimer = () => [...scheduled].reverse().find((timer) => !timer.cancelled);
const runLatestTimer = async () => {
  const timer = latestTimer();
  assert.ok(timer, "应该存在等待执行的自动连接任务");
  timer.cancelled = true;
  await timer.callback();
};

manager.configure({ enabled:true, intervalSeconds:10, lastTransport:"ble" });
assert.equal(latestTimer().delay, 0, "开启自动连接后应该立即尝试一次");

bleResult = { state:"connected", name:"Vico Keyboard" };
await runLatestTimer();
assert.deepEqual(calls, ["usb", "ble"], "即使上次使用蓝牙，每轮也应该先尝试 USB，再尝试蓝牙");
assert.equal(states.at(-1).state, "connected");
assert.deepEqual(remembered, ["ble"], "连接成功后应该记住实际通道");

connected = false;
usbResult = { state:"disconnected" };
bleResult = { state:"disconnected" };
calls.length = 0;
manager.notifyDisconnected();
await runLatestTimer();
assert.deepEqual(calls, ["usb", "ble"], "后续每一轮仍应固定先尝试 USB，再尝试蓝牙");
assert.equal(latestTimer().delay, 10000, "失败后应该按用户设置的间隔重试");

manager.configure({ enabled:true, intervalSeconds:60, lastTransport:"usb" });
assert.equal(latestTimer().delay, 60000, "修改间隔后应该替换现有等待任务");

manager.configure({ enabled:true, intervalSeconds:1800, lastTransport:"usb" });
assert.equal(latestTimer().delay, 1800000, "自动连接间隔最大应该支持 30 分钟");

manager.pauseForManualDisconnect();
assert.equal(states.at(-1).state, "paused");
assert.equal(latestTimer(), undefined, "用户主动断开后不应继续自动重连");

assert.equal(manager.retryNow(), true);
assert.equal(latestTimer().delay, 0, "点击立即尝试应该解除暂停并马上重试");

manager.configure({ enabled:false, intervalSeconds:60, lastTransport:"usb" });
assert.equal(states.at(-1).state, "disabled");
assert.equal(latestTimer(), undefined, "关闭自动连接后应该清理定时器");

manager.stop();

// 模拟蓝牙物理断开后，Windows 还没有枚举好 USB HID；旧的蓝牙扫描一直不返回。
function switchingKeyboard() {
  const timers = [];
  const transports = [];
  const attempts = [];
  let usbReady = false;
  let scan;
  const auto = new AutoConnectionManager({
    restoreUsb:async () => {
      attempts.push("usb");
      return { state:usbReady ? "connected" : "disconnected" };
    },
    restoreBle:signal => new Promise(resolve => {
      attempts.push("ble");
      scan = { signal, resolve };
    }),
    hasUsb:async () => usbReady,
    isConnected:() => transports.length > 0,
    onConnected:transport => transports.push(transport),
    setTimer:(callback, delay) => {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
    clearTimer:timer => { timer.cancelled = true; }
  });
  const pending = () => timers.filter(timer => !timer.cancelled);
  const fire = delay => {
    const timer = pending().find(timer => timer.delay === delay);
    assert.ok(timer, `应有 ${delay}ms 的任务`);
    timer.cancelled = true;
    return timer.callback();
  };
  auto.configure({ enabled:true, intervalSeconds:30, lastTransport:"ble" });
  auto.notifyConnected("ble");
  auto.notifyDisconnected("ble");
  return { auto, attempts, transports, pending, fire, ready:() => { usbReady = true; }, get scan() { return scan; } };
}

const nextTick = () => new Promise(resolve => setImmediate(resolve));
for (const eventReceived of [true, false]) {
  const keyboard = switchingKeyboard();
  const attempt = keyboard.fire(0);
  await nextTick();
  assert.deepEqual(keyboard.attempts, ["usb", "ble"]);
  assert.deepEqual(keyboard.pending().map(item => item.delay), [200, 500, 1000]);
  await keyboard.fire(200);
  assert.equal(keyboard.scan.signal.aborted, false, "尚未发现 USB 时不应打断蓝牙扫描");
  keyboard.ready();
  if (eventReceived) keyboard.auto.notifyTransportAvailable();
  else await keyboard.fire(500);
  assert.equal(keyboard.scan.signal.aborted, true, "发现 USB 后立刻终止自动蓝牙扫描");
  await nextTick();
  await keyboard.fire(0);
  assert.deepEqual(keyboard.attempts, ["usb", "ble", "usb"], "不等蓝牙扫描返回就应能连接 USB");
  assert.equal(keyboard.pending().length, 0, "连接后不应再轮询");
  keyboard.scan.resolve({ state:"connected" });
  await attempt;
  assert.deepEqual(keyboard.transports, ["usb"], "旧扫描的结果不得覆盖 USB");
  keyboard.auto.stop();
}

for (const cancel of ["pauseForManualDisconnect", "beginManualConnect", "stop"]) {
  const keyboard = switchingKeyboard();
  const attempt = keyboard.fire(0);
  await nextTick();
  keyboard.ready();
  const probe = keyboard.fire(200);
  keyboard.auto[cancel]();
  await Promise.all([attempt, probe]);
  assert.equal(keyboard.scan.signal.aborted, true);
  assert.equal(keyboard.auto.notifyTransportAvailable(), false, cancel);
  assert.equal(keyboard.pending().length, 0, "已取消的探测不能重新触发自动连接");
}

console.log("Auto connection passed: priority, interval, manual pause, USB hotplug and delayed enumeration");

