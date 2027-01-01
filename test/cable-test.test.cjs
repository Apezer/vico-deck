const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { install } = require("../electron/cable-test.cjs");

// 使用假子进程模拟 WASAPI 助手，测试中不触发任何录音或回放。
function make(t) {
  const handlers = {};
  const app = new EventEmitter();
  const state = { app, children:[], levels:[], sent:[] };
  const sender = {
    mainFrame:{}, isDestroyed:() => false,
    send:(type, value) => state.levels.push([type, value])
  };
  const origin = { sender, senderFrame:sender.mainFrame };
  const runtime = install({
    app, ipcMain:{ handle:(key, fn) => { handlers[key] = fn; } },
    window:() => ({ webContents:sender }),
    tools:{
      execFile(binary, args, options, done) {
        assert.deepEqual(args, ["--outputs"]);
        done(null, "headset\t耳机 (USB Audio)\r\n");
      },
      spawn(binary, args) {
        const child = Object.assign(new EventEmitter(), {
          args, stdin:new PassThrough(), stdout:new PassThrough(),
          kill(){ this.killed = true; }
        });
        child.stdin.on("data", data => state.sent.push(data.toString()));
        state.children.push(child);
        return child;
      }
    }
  });
  state.invoke = (action, value, event = origin) => handlers["cable-test:" + action](event, value);
  t.after(runtime.stop);
  return state;
}

test("只接受主窗口、明确的 USB / BLE 来源，不接受默认麦克风", async t => {
  const s = make(t);
  assert.equal((await s.invoke("record", "default")).code, "invalid");
  assert.equal((await s.invoke("record", "ble", {sender:{}})).code, "invalid");
  assert.equal(s.children.length, 0);
  const result = s.invoke("record", "usb");
  const [child] = s.children;
  assert.deepEqual(child.args, ["--record", "usb"]);
  assert.equal((await s.invoke("record", "ble")).code, "busy");
  child.stdout.write("error missing\n");
  assert.match((await result).error, /USB/);
  assert.ok(child.killed);
});

test("仅输出音量统计，等待明确选择扬声器后才能单次播放", async t => {
  const s = make(t);
  const result = s.invoke("record", "ble");
  const [child] = s.children;
  assert.deepEqual(child.args, ["--record", "ble"]);
  child.stdout.write("level 0.25\r\nrecor");
  child.stdout.write("ded 0.6 0.12\r\n");
  assert.deepEqual(await result, { ok:true, peak:0.6, rms:0.12 });
  assert.deepEqual(s.levels, [["cable-test:level", 0.25]]);
  assert.deepEqual((await s.invoke("outputs")).outputs, [{ id:"headset", name:"耳机 (USB Audio)" }]);
  assert.equal((await s.invoke("play", "CABLE Input")).code, "output");
  assert.deepEqual(s.sent, []);
  const playback = s.invoke("play", "headset");
  assert.deepEqual(s.sent, ["headset\n"]);
  child.stdout.write("played\n");
  assert.deepEqual(await playback, {ok:true});
  assert.ok(child.killed);
  assert.equal((await s.invoke("play", "headset")).code, "expired");
});

test("取消、旧子进程晚到的事件、撤销权限、退出时均安全清理", async t => {
  const s = make(t);
  const first = s.invoke("record", "ble");
  await s.invoke("stop");
  assert.equal((await first).code, "cancelled");
  const second = s.invoke("record", "usb");
  s.children[0].emit("close");
  s.children[0].stdout.write("level 0.4\n");
  assert.deepEqual(s.levels, []);
  s.children[1].stdout.write("error permission\n");
  assert.match((await second).error, /隐私/);
  const third = s.invoke("record", "ble");
  s.app.emit("before-quit");
  assert.equal((await third).code, "cancelled");
  assert.ok(s.children.every(child => child.killed));
});

test("超时中止；录音两分钟未播放自动销毁", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const s = make(t);
  const first = s.invoke("record", "ble");
  t.mock.timers.tick(11001);
  assert.equal((await first).code, "timeout");
  const second = s.invoke("record", "ble");
  s.children[1].stdout.write("recorded 0 0\n");
  assert.equal((await second).peak, 0);
  t.mock.timers.tick(120001);
  assert.equal((await s.invoke("play", "headset")).code, "expired");
  assert.ok(s.children.every(child => child.killed));
});
