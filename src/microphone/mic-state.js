// 仅麦克风页订阅连续的电平数据；侧栏只在会话阶段变化时刷新。
export function createMicFeed() {
  let state = { phase:"idle" };
  const listeners = new Set();
  return {
    snapshot:() => state,
    phase:() => state.phase,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish(next) {
      state = next;
      listeners.forEach(listener => listener());
    }
  };
}

export function formatDuration(seconds = 0) {
  const two = n => String(n).padStart(2, "0");
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(two).join(":");
}
