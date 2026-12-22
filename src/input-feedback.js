/** 将物理快照转换为显示状态。短按至少显示 80ms，每个键独立计时。 */
export function createInputFeedback(render, now = () => performance.now()) {
  let held = 0, visible = 0, angle = 0, expires = 0, timer;
  const until = Array(9).fill(0);

  function refresh(rotated = false) {
    clearTimeout(timer);
    const time = now();
    // 长按时固件每 400ms 刷新一次；释放包丢失时自动解除高亮。
    if (time >= expires) held = 0;
    let next = held ? expires : Infinity;
    let mask = held;
    until.forEach((end, index) => {
      if (end <= time || (held & (1 << index))) return;
      mask |= 1 << index;
      next = Math.min(next, end);
    });
    if (Number.isFinite(next)) timer = setTimeout(refresh, Math.ceil(next - time));
    if (visible !== mask || rotated) {
      visible = mask;
      render({ mask, angle });
    }
  }

  return {
    receive({ mask, steps = 0, timeout = 1500 }) {
      const time = now();
      for (let i = 0; i < 9; i++) {
        if ((mask & ~held) & (1 << i)) until[i] = time + 80;
      }
      held = mask;
      expires = time + timeout;
      angle += steps * 15;
      refresh(steps !== 0);
    },
    dispose() { clearTimeout(timer); }
  };
}
