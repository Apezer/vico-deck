import assert from "node:assert/strict";
import { VicoDevice } from "../src/device.js";
import { buildHidReport, parseHidReport } from "../src/twin-protocol.js";
import { findVicoMicrophone } from "../src/native-voice.js";

const label = "麦克风 (Vico Keyboard Microphone) (3343:83cf)";
const input = deviceId => ({ kind:"audioinput", deviceId, label });
const aliases = [input("default"), input("communications"), { ...input("other"), label:"Internal Mic" }];
let devices = aliases;
const media = { enumerateDevices:async () => devices, getUserMedia() {} };
Object.defineProperty(navigator, "mediaDevices", { value:media, configurable:true });
assert.equal(await findVicoMicrophone(), null);
devices = [...aliases, input("a"), input("b")];
assert.equal(await findVicoMicrophone(), null);
devices = [...aliases, input("a")];
assert.equal(await findVicoMicrophone(), "a");

let flags, started = 0, cancelled = 0, complete, signal, delayStart;
const events = [], sent = [];
const recorder = {
  async start(id, done, fail, limit, options) {
    assert.equal(id, "a");
    assert.equal(options.sampleRate, 16000);
    assert.equal(limit, 600);
    signal = options.signal;
    started++;
    complete = done;
    if (delayStart) await delayStart;
  },
  stop() { complete(new Uint8Array([1]), { sampleRate:16000, durationSeconds:1 }); },
  cancel() { cancelled++; }
};
const usb = new VicoDevice(() => {}, undefined, undefined, event => events.push(event), undefined, recorder);
const report = (cmd, payload) => usb.handleInputReport({ device, reportId:6, data:buildHidReport(cmd, payload) });
const device = {
  vendorId:0x3343, productId:0x83cf, productName:"Vico Keyboard", collections:[{usagePage:0xff00, usage:1}],
  addEventListener() {}, removeEventListener() {},
  async open() { this.opened = true; }, async close() { this.opened = false; },
  async sendReport(id, data) {
    const { command, payload } = parseHidReport(data);
    sent.push([command, ...payload]);
    if (command === 1) {
      const hello = new Uint8Array(flags == null ? 50 : 51);
      hello.set([86,73,67,79,5], 7);
      if (flags != null) hello[50] = flags;
      report(0x81, hello);
    }
    if (command === 0x41) report(0x90, [command, 0, 255, 0]);
  }
};
assert.equal((await usb.open(device)).nativeMic, null);
assert.deepEqual(sent.at(-1), [2,1]);
await assert.rejects(usb.setNativeMicrophone(true));
await usb.disconnect();
flags = 0x80;
assert.equal((await usb.open(device)).nativeMic, false);
assert.deepEqual(sent.at(-1), [2,1]);
await usb.setNativeMicrophone(true);
assert.deepEqual(sent.at(-1), [0x41,1,1]);
await usb.disconnect();

flags = 0x81;
devices = aliases;
assert.equal((await usb.open(device)).nativeVoiceReady, false);
assert.deepEqual(sent.at(-1), [2,1]);
devices = [...aliases, input("a")];
await usb.refreshMicrophone();
assert.deepEqual(sent.at(-1), [2,1,1]);
report(0x96,[9,1]);
report(0x96,[9,1]);
await Promise.resolve();
assert.equal(started, 1);
assert.equal(usb.voiceExclusive, false);
assert.equal(events.at(-1).triggerKey, 9);
await assert.rejects(usb.setNativeMicrophone(false));
report(0x96,[0,1]);
report(0x96,[0,1]);
assert.deepEqual(events.map(e => e.type), ["recording","complete"]);
let resolve;
delayStart = new Promise(r => { resolve = r; });
report(0x96,[3,2]);
report(0x96,[0,2]);
assert.ok(signal.aborted);
resolve();
await delayStart;
await Promise.resolve();
assert.equal(events.at(-1).type, "error");
delayStart = null;
report(0x96,[3,3]);
await Promise.resolve();
assert.equal(events.at(-1).triggerKey, 3);
usb.handleDisconnect({ device });
assert.equal(cancelled, 2);
assert.equal(events.at(-1).type, "error");
assert.ok(signal.aborted);
assert.equal(events.filter(e => e.type === "complete").length, 1);
await usb.open(device);
report(0x96,[9,1]);
await new Promise(done => setTimeout(done, 2600));
assert.match(events.at(-1).message, /控制信号中断/);
report(0x96,[9,1]);
assert.equal(usb.nativeVoice.session, null);
await usb.disconnect();
console.log("USB 原生语音握手、设备选择、回退、录音与断连测试通过");
