import { useEffect, useRef, useState } from "react";
import { lights, locate, MusicSender, needsLyrics, parseLrc, position, sungPosition } from "./music.js";
import { contents, frameAt, previewFrame, renderText } from "./display.js";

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
  const {visible, status, deviceRef, busy, oledPage} = props;
  const usb = status.state === "connected" && status.musicUsb;
  const active = Boolean(visible || (usb && (settings.oled || settings.rgb)));
  const [view, setView] = useState({track:{}, time:0, rgb:[]});
  const model = useRef(initial());
  const sender = useRef(new MusicSender());
  const live = useRef();
  live.current = {visible, usb, busy, settings, codingAlert:props.codingAlert};
  const api = window.vico?.music;

  useEffect(() => {
    if (!active || !api) {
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
      const analyze = !!(playing && (c.rgb || (spectrum && (visible || c.oled))));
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
      const oled = c.oled && !state.suppressed && !codingAlert && state.bitmap;
      const requested = Boolean(usb && t.key && (playing || hold) && (oled || c.rgb));
      if (busy || !usb) output.reset();
      else output.update(deviceRef.current, requested ? {
        bitmap:oled || null, progress, spectrum, bands, rgb:c.rgb ? rgb : null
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
      output.reset();
      // 即使最后一个开关关闭后不再轮询，也主动释放图层。异常退出另有固件超时。
      if (deviceRef.current?.connectedStatus?.musicUsb && !live.current.busy)
        deviceRef.current.writeMusic([[0x43, new Uint8Array(38)]], () => true).catch(() => {});
    };
  }, [active, api, deviceRef]);

  // 用户通过 Fn 或 OLED 页面主动切换内容时，本首歌曲不再抢占屏幕。
  useEffect(() => {
    if (model.current.track.key && live.current.settings.oled) model.current.suppressed = true;
  }, [oledPage]);
  useEffect(() => { model.current.suppressed = false; }, [settings.oled]);
  return { ...view, resume:() => { model.current.suppressed = false; } };
}
