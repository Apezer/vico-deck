const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appSource = fs.readFileSync(
  path.join(__dirname, "..", "src", "App.jsx"),
  "utf8"
);

const oledPageStart = appSource.indexOf("function OledPage({");
const rgbPageStart = appSource.indexOf("function RgbPage(", oledPageStart);
assert.notEqual(oledPageStart, -1, "应当存在 OledPage 组件");
assert.notEqual(rgbPageStart, -1, "应当能够确定 OledPage 组件的结束位置");

const oledPageSource = appSource.slice(oledPageStart, rgbPageStart);
assert.match(oledPageSource, /\busbStatus\b/, "OledPage 应当接收 USB 状态");
assert.match(
  oledPageSource,
  /const usbConnected = usbStatus\?\.state === ["']connected["'];/,
  "OledPage 应当根据 USB 状态计算连接结果"
);

const oledPageUsageStart = appSource.indexOf("<OledPage", rgbPageStart);
const oledPageUsageEnd = appSource.indexOf("/>", oledPageUsageStart);
assert.notEqual(oledPageUsageStart, -1, "应当存在 OledPage 调用");
assert.notEqual(oledPageUsageEnd, -1, "应当能够确定 OledPage 调用的结束位置");

const oledPageUsage = appSource.slice(oledPageUsageStart, oledPageUsageEnd);
assert.match(
  oledPageUsage,
  /usbStatus=\{status\}/,
  "应用入口应当把 USB 状态传给 OledPage"
);

console.log("OLED 页面 USB 状态接线检查通过");
