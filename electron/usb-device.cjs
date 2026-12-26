const ESPRESSIF_USB_VENDOR_ID = 0x303a;
const keyboard = require("../shared/usb-keyboard.json");
const VICO_USB_VENDOR_ID = Number(keyboard.vendorId);

/**
 * Electron 的 HID 设备通常返回数字 VID/PID，而 Windows SerialPort 返回十进制
 * 字符串。这里同时接受数字、十进制字符串、0x 前缀和包含 A-F 的十六进制字符串。
 */
function parseUsbId(value) {
  if (typeof value === "string") {
    const normalized = value.trim();
    if (/^0x[0-9a-f]+$/i.test(normalized)) return Number.parseInt(normalized.slice(2), 16) || 0;
    if (/^[0-9]+$/.test(normalized)) return Number.parseInt(normalized, 10) || 0;
    if (/^[0-9a-f]+$/i.test(normalized)) return Number.parseInt(normalized, 16) || 0;
    return 0;
  }
  return Number(value || 0);
}

// Windows 复合设备可能返回 HID 接口名。这里只筛选候选项，最终由固件握手确认。
function isVicoHidCandidate(device) {
  // Electron 33 的 select-hid-device 提供 name，WebHID 则使用 productName。
  const name = (device?.productName || device?.name || "").trim().toLowerCase();
  return parseUsbId(device?.vendorId) === VICO_USB_VENDOR_ID
    && parseUsbId(device?.productId) === Number(keyboard.productId)
    && (name === keyboard.name.toLowerCase() || name === keyboard.interfaceName.toLowerCase());
}

function isVicoFirmwarePort(device) {
  const vendorId = parseUsbId(device?.vendorId);
  return vendorId === ESPRESSIF_USB_VENDOR_ID || vendorId === VICO_USB_VENDOR_ID;
}

module.exports = {
  ESPRESSIF_USB_VENDOR_ID,
  VICO_USB_VENDOR_ID,
  parseUsbId,
  isVicoHidCandidate,
  isVicoFirmwarePort
};
