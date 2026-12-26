const assert = require("node:assert/strict");
const { parseUsbId, isVicoFirmwarePort, isVicoHidCandidate } = require("../electron/usb-device.cjs");

assert.equal(parseUsbId(0x303a), 0x303a);
assert.equal(parseUsbId("12346"), 0x303a);
assert.equal(parseUsbId("0x303A"), 0x303a);
assert.equal(parseUsbId("303A"), 0x303a);
assert.equal(parseUsbId("4097"), 0x1001);
assert.equal(parseUsbId("not-an-id"), 0);

assert.equal(isVicoFirmwarePort({ vendorId:"12346", productId:"4097" }), true);
assert.equal(isVicoFirmwarePort({ vendorId:"13123", productId:"33743" }), true);
assert.equal(isVicoFirmwarePort({ vendorId:"4660", productId:"1" }), false);

console.log("USB device ID tests passed: Electron decimal serial IDs are accepted");

// Electron 的选择框与浏览器 WebHID 返回的字段不同，两条路径都需验证。
const ids = { vendorId:0x3343, productId:0x83cf };
assert.ok(isVicoHidCandidate({ ...ids, name:"TinyUSB HID" }));
assert.ok(isVicoHidCandidate({ ...ids, productName:"Vico Keyboard" }));
assert.ok(!isVicoHidCandidate({ ...ids, name:"TinyUSB HID", vendorId:0x303a }));
assert.ok(!isVicoHidCandidate({ ...ids, name:"Vico Keyboard Microphone" }));

import("../src/device.js").then(({ isVicoUsbDevice }) => {
  const reports = [{ reportId:6 }];
  const vendor = { usagePage:0xff00, usage:1, inputReports:reports, outputReports:reports };
  const mic = { ...ids, productName:"TinyUSB HID", collections:[vendor] };
  assert.ok(isVicoUsbDevice(mic));
  assert.ok(isVicoUsbDevice({ ...ids, productName:"Vico Keyboard", collections:[{ usagePage:0xff00, usage:1 }] }));
  assert.ok(!isVicoUsbDevice({ ...mic, productId:1 }));
  assert.ok(!isVicoUsbDevice({ ...mic, productName:"Other HID" }));
  for (const invalid of [{ usagePage:1 }, { usage:2 }, { inputReports:[] }, { outputReports:[{ reportId:5 }] }]) {
    assert.ok(!isVicoUsbDevice({ ...mic, collections:[{ ...vendor, ...invalid }] }));
  }
  console.log("USB HID: keyboard, composite microphone and unrelated device filters passed");
}).catch(error => { console.error(error); process.exitCode = 1; });
