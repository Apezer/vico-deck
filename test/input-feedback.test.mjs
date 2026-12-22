import assert from "node:assert/strict";
import { VicoDevice, VicoBleDevice } from "../src/device.js";
import { buildHidReport, VICO_HID_REPORT_ID } from "../src/twin-protocol.js";
import { buildBleProfilePacket } from "../src/profile-protocol.js";
import { buildVoicePacket, VOICE_PACKET } from "../src/voice-protocol.js";
import { createInputFeedback } from "../src/input-feedback.js";

const events = [];
const input = event => events.push(event);
const usb = new VicoDevice(() => {}, undefined, undefined, input, input);
const ble = new VicoBleDevice(() => {}, undefined, undefined, input, input);
const report = (command, payload) => usb.handleInputReport({
  device:usb.device, reportId:VICO_HID_REPORT_ID, data:buildHidReport(command, payload)
});
report(0x95, [129, 1, 254]);
ble.handleIncomingBytes(buildBleProfilePacket(0x95, [129, 1, 254]));
report(0x95, [0, 2, 0]);
ble.handleIncomingBytes(buildBleProfilePacket(0x95, [0]));
assert.deepEqual(events, [{ mask:385, steps:-2 }, { mask:385, steps:-2 }]);
report(0x94, buildVoicePacket(VOICE_PACKET.RECORDING_STARTED, 1, [128, 62, 15, 0, 9]));
assert.equal(events.at(-1).triggerKey, 9);

let time = 0, view;
const feedback = createInputFeedback(value => { view = value; }, () => time);
feedback.receive(events[0]);
time = 15;
feedback.receive({mask:1});
assert.deepEqual(view, {mask:385, angle:-30});
time = 81;
feedback.receive({mask:1, steps:1});
assert.deepEqual(view, {mask:1, angle:-15});
time = 500;
feedback.receive({mask:1});
feedback.receive({mask:0});
assert.equal(view.mask, 0);
feedback.dispose();
// 模拟释放通知丢失：超时后清除长按，不影响旋钮已转过的角度。
const watchdog = createInputFeedback(value => { view = value; });
watchdog.receive({ mask:256, steps:1, timeout:90 });
await new Promise(resolve => setTimeout(resolve, 150));
assert.deepEqual(view, { mask:0, angle:15 });
watchdog.dispose();
console.log("USB、蓝牙输入快照、语音触发键和独立回弹测试通过");
