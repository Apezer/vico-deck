import { compileProfile, crc32 } from "./profile-protocol.js";

// 快照仅保存实际下发的按键字节，不包含名称、OLED 或其他本地偏好。
export function snapshot(profile) {
  const keys = compileProfile(profile).map(item => Array.from(item.bytes));
  return { keys, crc:crc32(keys.flat()) };
}

export function compareProfile(profile, status, previous) {
  let local;
  try {
    local = snapshot(profile);
  } catch {
    return { state:"invalid", changed:[], pending:false };
  }
  const result = { local, changed:[], pending:false };
  const online = status.state === "connected";
  const remote = status.profileCrcs?.[profile.slot];
  if (online && status.profilesLoading) return { ...result, state:"checking" };
  if (online && !Number.isInteger(remote)) return { ...result, state:"unknown" };
  if (online && remote === local.crc) return { ...result, state:"synced" };

  // 换设备或键盘被其他电脑修改后，不能用旧快照猜测具体哪个键不同。
  const keys = previous?.keys;
  const trusted = Array.isArray(keys) && keys.length === local.keys.length &&
    keys.every(key => Array.isArray(key) && key.length === 5) &&
    crc32(keys.flat()) === previous.crc && (!online || previous.crc === remote);
  if (trusted) {
    local.keys.forEach((bytes, index) => {
      if (bytes.some((byte, i) => byte !== keys[index][i])) result.changed.push(index + 1);
    });
  }
  // 仅知道上次的整套校验值时，离线也能提示差异，但不标记具体按键。
  const lastCrc = trusted ? previous.crc : previous?.remoteOnly;
  const pending = online || (Number.isInteger(lastCrc) && lastCrc !== local.crc);
  return { ...result, state:online ? "dirty" : "offline", pending };
}

export const syncLabels = {
  offline:"等待连接", checking:"正在检查…", unknown:"未能核对", invalid:"配置有误",
  synced:"已同步", dirty:"同步到键盘", saving:"同步中…", success:"同步成功", error:"重新同步"
};
