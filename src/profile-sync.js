import { compileProfile, crc32 } from "./profile-protocol.js";

// 设备只返回校验值。保留按键原文，取消修改时才能还原动作和自定义快捷键的名称。
export function snapshot(profile) {
  const keys = compileProfile(profile).map(item => Array.from(item.bytes));
  return { keys, crc:crc32(keys.flat()), mappings:profile.mappings.map(item => ({ ...item })) };
}

// 老版本缓存只有字节，没有可恢复的动作；损坏的缓存也不能写回配置。
function verifiedSnapshot(saved) {
  if (!Array.isArray(saved?.mappings)) return null;
  try {
    if (saved.mappings.some(item => typeof item.label !== "string" || typeof item.value !== "string")) return null;
    const checked = snapshot(saved);
    return checked.crc === saved.crc ? checked : null;
  } catch {
    return null;
  }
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
  if (online && remote === local.crc) return { ...result, state:"synced" };

  // 换设备或键盘被其他电脑修改后，不能用旧快照猜测具体哪个键不同。
  const keys = previous?.keys;
  const trusted = Array.isArray(keys) && keys.length === local.keys.length &&
    keys.every(key => Array.isArray(key) && key.length === 5) &&
    crc32(keys.flat()) === previous.crc && (!online || previous.crc === remote);
  // 无法确认设备上的具体内容时，只能退回本机首次编辑前的状态。
  const confirmed = trusted && verifiedSnapshot(previous);
  const baseline = confirmed || verifiedSnapshot(previous?.beforeEdit);
  const comparisonKeys = baseline?.keys || (trusted ? keys : null);
  if (comparisonKeys) {
    local.keys.forEach((bytes, index) => {
      if (bytes.some((byte, i) => byte !== comparisonKeys[index][i])) result.changed.push(index + 1);
    });
  }
  if (baseline && result.changed.length) {
    result.restoreMappings = baseline.mappings;
    result.localOnly = !confirmed;
  }
  if (online && !Number.isInteger(remote)) {
    return { ...result, state:"unknown", pending:Boolean(result.restoreMappings) };
  }
  // 仅知道上次的整套校验值时，离线也能提示差异，但不标记具体按键。
  const lastCrc = trusted ? previous.crc : previous?.remoteOnly;
  const pending = online || Boolean(result.restoreMappings) || (Number.isInteger(lastCrc) && lastCrc !== local.crc);
  return { ...result, state:online ? "dirty" : "offline", pending };
}

export const syncLabels = {
  offline:"等待连接", checking:"正在检查…", unknown:"未能核对", invalid:"配置有误",
  synced:"已同步", dirty:"同步到键盘", saving:"同步中…", success:"同步成功", error:"重新同步"
};
