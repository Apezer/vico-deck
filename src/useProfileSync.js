import { useEffect, useMemo, useState } from "react";
import { compareProfile, snapshot } from "./profile-sync.js";

const storageKey = "vico.profileSnapshots.v1";

function readSnapshots() {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(stored)) return stored.slice(0, 5);
  } catch { /* 本地缓存不可用时仍可通过设备校验值核对。 */ }
  return [];
}

export function useProfileSync(profiles, status, transport) {
  const [saved, setSaved] = useState(readSnapshots);
  const [feedback, setFeedback] = useState(null);
  const { state, profileCrcs, profilesLoading } = status;
  const states = useMemo(() => {
    const result = [];
    for (const profile of profiles || []) {
      result[profile.slot] = compareProfile(profile, { state, profileCrcs, profilesLoading }, saved[profile.slot]);
    }
    return result;
  }, [profiles, state, profileCrcs, profilesLoading, saved]);

  useEffect(() => {
    // 首次连接时，校验一致的本地映射也可作为可靠的逐键基准。
    const next = saved.slice();
    let changed = false;
    states.forEach(({ state, local }, slot) => {
      const remote = profileCrcs?.[slot];
      const confirmed = state === "synced" ? local :
        state === "dirty" && saved[slot]?.crc !== remote
          ? { remoteOnly:remote, beforeEdit:saved[slot]?.beforeEdit } : null;
      if (confirmed && JSON.stringify(saved[slot]) !== JSON.stringify(confirmed)) {
        next[slot] = confirmed;
        changed = true;
      }
    });
    if (changed) setSaved(next);
  }, [states, saved, profileCrcs]);
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(saved)); } catch { /* 仅使用内存快照。 */ }
  }, [saved]);
  useEffect(() => { setFeedback(null); }, [transport]);
  useEffect(() => {
    if (!feedback?.success) return;
    const timer = setTimeout(() => setFeedback(null), 2000);
    return () => clearTimeout(timer);
  }, [feedback]);

  // 即使从未连接过键盘，也能取消本次预设的全部本地编辑。
  function rememberMappings(profile) {
    const slot = profile.slot;
    const beforeEdit = states[slot]?.local;
    if (!beforeEdit) return;
    setSaved(previous => {
      if (previous[slot]?.beforeEdit) return previous;
      const next = previous.slice();
      next[slot] = { ...previous[slot], beforeEdit };
      return next;
    });
  }

  function finish(sent, success) {
    // 使用发起同步时的内容，避免将发送过程中产生的新修改误标为已同步。
    if (success) setSaved(previous => {
      const next = previous.slice();
      for (const profile of sent) next[profile.slot] = snapshot(profile);
      return next;
    });
    setFeedback({ success, sent, transport });
  }
  return { states, feedback, finish, rememberMappings };
}
