// 使用键盘已确认的映射，避免把用户改成普通键的 KEY8 当成 Fn。
export function hasMusicShortcut(profileState) {
  const mappings = profileState?.state === "synced" ? profileState.local?.mappings :
    profileState?.state === "dirty" && !profileState.localOnly ? profileState.restoreMappings : null;
  const key = mappings?.find(item => item.key === 8);
  return key?.type === "layer" && key.value === "FN";
}

// USB 按住时约每 400 ms 补发一次快照。松开包丢失或设备断开不能触发长按。
// 同一轮按压只触发一次，组合键或旋钮操作后必须全部松开才能重新计时。
export function createMusicShortcut(toggle) {
  let timer, lastSeen, held = false;
  function cancel() {
    clearTimeout(timer);
    timer = null;
  }
  function receive({mask, steps}, allowed) {
    const wasHeld = held;
    held = mask !== 0;
    if (!allowed || mask !== 0x80 || steps) return cancel();
    const now = performance.now();
    if (wasHeld) {
      if (now - lastSeen > 850) cancel();
      lastSeen = now;
      return;
    }
    lastSeen = now;
    timer = setTimeout(() => {
      if (performance.now() - lastSeen < 650) toggle();
    }, 2000);
  }
  return {receive, cancel};
}
