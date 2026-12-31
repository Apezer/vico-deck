import { useEffect, useRef, useState } from "react";
import { lights, locate, MusicSender, needsLyrics, parseLrc, position, sungPosition } from "./music.js";
import { contents, frameAt, previewFrame, renderText } from "./display.js";
import { createMusicShortcut } from "./music-shortcut.js";
import { createBlankBitmap } from "../oled-bitmap.js";
import { drawGfxText } from "../gfx-font.js";

function switchNotice(enabled) {
  const bitmap = createBlankBitmap();
  drawGfxText(bitmap, "MUSIC SYNC", 34, 12);
  drawGfxText(bitmap, enabled ? "ON" : "OFF", enabled ? 52 : 46, 32, 2);
  return {bitmap, progress:0};
}

function initial() {
  return {track:{}, rows:[], origin:"", spectrum:null, graceUntil:0, suppressed:false,
    signature:null, pages:null, bitmap:null};
}

function receive(model, message) {
  const now = performance.now();
  if (message.track) {
    const t = message.track;
    const changed = t.key !== model.track.key;
    if (changed) Object.assign(model, initial());
    if (t.status === "Paused" && model.track.status === "Playing") model.graceUntil = now + 15000;
    if (t.status !== "Paused") model.graceUntil = 0;
    if (t.controlFailed) model.controlErrorUntil = now + 3000;
    model.track = {...t, cover:t.cover || model.track.cover, received:now};
  }
  if (message.lyrics && message.lyrics.key === model.track.key) {
    model.rows = parseLrc(message.lyrics.text);
    model.origin = message.lyrics.origin;
  }
  if (message.spectrum) {
    // 鼓点可能只有一帧，保留短暂的衰减尾迹，避免 USB 发送恰好错过峰值。
    const tail = (model.spectrum?.beat || 0) * Math.exp(-(now - (model.sampleAt || 0)) / 150);
    model.spectrum = { ...message.spectrum, beat:Math.max(message.spectrum.beat || 0, tail) };
    model.sampleAt = now;
  }
}

// 页面不在前台时保持同一条订阅，避免导航、最小化或换歌使同步时钟反复重置。
export default function useMusic(props, settings) {
  const {visible, status, deviceRef, busy, oledPage, musicKeyRef, shortcutEnabled, update, codingAlert} = props;
  const usb = status.state === "connected" && status.musicUsb;
  const [notice, setNotice] = useState(null);
  const showingNotice = usb && notice === settings.enabled && !busy && !codingAlert;
  // 关闭后即使正停留在音乐页，也要释放音乐会话、频谱采集和 USB 临时图层。
  const active = settings.enabled && (visible || usb) && !showingNotice;
  const [view, setView] = useState({track:{}, time:0, rgb:[]});
  const model = useRef(initial());
  const sender = useRef(new MusicSender());
  const live = useRef();
  live.current = {visible, usb, busy, settings, codingAlert, shortcutEnabled, update};
  const api = window.vico?.music;

  // 独立于播放订阅：关掉总开关后也能用键盘重新打开，不依赖当前所在页面。
  useEffect(() => {
    if (!usb || !api) return;
    const shortcut = createMusicShortcut(() => {
      const current = live.current;
      if (!current.usb || current.busy || !current.shortcutEnabled) return;
      const enabled = !current.settings.enabled;
      current.update({...current.settings, enabled});
      if (!current.codingAlert) setNotice(enabled);
    });
    musicKeyRef.current = input => shortcut.receive(input, live.current.shortcutEnabled && !live.current.busy);
    return () => {
      musicKeyRef.current = null;
      shortcut.cancel();
    };
  }, [usb, api, musicKeyRef]);

  // 复用临时图层提示开关状态，不保存到键盘。提示期间不与普通歌词帧争用 USB。
  useEffect(() => {
    if (notice === null) return;
    if (!showingNotice) {
      setNotice(null);
      return;
    }
    const device = deviceRef.current;
    const output = sender.current;
    output.update(device, switchNotice(notice), performance.now());
    const timer = setTimeout(() => setNotice(null), 1000);
    return () => {
      clearTimeout(timer);
      output.release(device, live.current.busy);
    };
  }, [notice, showingNotice, deviceRef]);

  useEffect(() => {
    if (!active || !api) {
      model.current = initial();
      setView({track:{}, time:0, rgb:[]});
      return;
    }
    const state = model.current = initial();
    const output = sender.current;
    let lastWatch, lastDraw = 0;
    const unsubscribe = api.subscribe(message => receive(state, message));
    function tick() {
      const now = performance.now();
      const {visible, usb, busy, settings:c, codingAlert} = live.current;
      const t = state.track;
      const playing = t.status === "Playing";
      const hold = t.status === "Paused" && state.graceUntil > now;
      const spectrum = c.layout === "spectrum";
      const analyze = playing;
      const online = !!(c.online && needsLyrics(visible, c));
      const watch = Number(online) + 2 * Number(analyze);
      if (watch !== lastWatch) {
        api.watch({active:true, online, spectrum:analyze});
        if (!analyze) state.spectrum = null;
        lastWatch = watch;
      }
      if (!visible && (!usb || !t.key || (!playing && !hold))) {
        if (!busy) output.update(deviceRef.current, null, now);
        return;
      }
      const time = position(t, now);
      const progress = t.duration > 0 ? Math.round(128 * time / t.duration) : 0;
      const audio = analyze && now - state.sampleAt < 500 ? state.spectrum : null;
      const {rgb, bands} = lights(audio, c);
      const at = time + c.offset / 1000;
      const activeLine = locate(state.rows, at);
      const {current, next} = activeLine;
      const sung = sungPosition(current, next, at, t.duration);
      const data = contents(t, state.rows, time, c, activeLine);
      const signature = JSON.stringify(data);
      const redraw = state.signature !== signature || (!state.pages && now - state.lastRender > 2000);
      if (redraw) {
        state.signature = signature;
        state.lastRender = now;
        state.pages = renderText(data);
      }
      // 变更整幅点阵需要 19 个 USB 报告。反白限速，灯效和频谱仍以原有频率更新。
      if (redraw || now - state.lastSweep >= 80) {
        state.bitmap = frameAt(state.pages, sung, c.highlight);
        state.lastSweep = now;
      }
      const oled = !state.suppressed && !codingAlert && state.bitmap;
      const requested = Boolean(c.enabled && usb && t.key && (playing || hold));
      if (busy || !usb) output.reset();
      else output.update(deviceRef.current, requested ? {
        bitmap:oled || null, progress, spectrum, bands, rgb
      } : null, now);
      if (!visible || now - lastDraw < (analyze ? 39 : 100)) return;
      lastDraw = now;
      setView({
        currentLine:current?.body, nextLine:next?.body, lineCount:state.rows.length,
        sung:c.highlight ? sung : 0, timed:!!current?.words?.length,
        track:t, time, rgb, progress, origin:state.origin, suppressed:state.suppressed,
        audioError:analyze && state.spectrum?.error, controlFailed:state.controlErrorUntil > now,
        sending:requested && !busy && !!output.sent, error:output.error,
        bitmap:state.bitmap && previewFrame(state.bitmap, progress, spectrum ? bands : null)
      });
    }
    tick();
    const timer = setInterval(tick, 40);
    return () => {
      clearInterval(timer);
      unsubscribe();
      api.watch({active:false});
      output.release(deviceRef.current, live.current.busy);
    };
  }, [active, api, deviceRef]);

  // 用户通过 Fn 或 OLED 页面主动切换内容时，本首歌曲不再抢占屏幕。
  useEffect(() => {
    if (model.current.track.key && live.current.settings.enabled) model.current.suppressed = true;
  }, [oledPage]);
  return { ...view, resume:() => { model.current.suppressed = false; } };
}
