import { calculateCrc32 } from "../twin-protocol.js";

export const defaults = {
  enabled:false, online:false, layout:"adaptive", spectrumLyrics:true, highlight:true, offset:0,
  effect:"bands", palette:"aurora", brightness:50, gain:100
};

// 旧版独立控制两路输出。只在首次读取旧配置时合并，不让旧字段覆盖用户主动关闭的总开关。
export function normalizeMusicSettings(saved) {
  const {oled, rgb, enabled, ...options} = saved || {};
  return {
    ...defaults, ...options,
    enabled:typeof enabled === "boolean" ? enabled : oled === true || rgb === true,
    layout:options.layout === "minimal" ? "adaptive" : options.layout || defaults.layout
  };
}

export function parseLrc(text) {
  const offset = Number(text.match(/\[offset:([+-]?\d+)\]/i)?.[1] || 0) / 1000;
  const result = [];
  for (const line of text.split(/\r\n?|\n/)) {
    const tags = [...line.matchAll(/\[(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,3}))?\]/g)];
    if (!tags.length) continue;
    // 增强 LRC 的 <分:秒.毫秒> 表示后续文字开始演唱的时刻。
    // 索引与点阵排版统一按 Unicode 码点计数；行首空格不能挤偏逐字坐标。
    const raw = line.slice(tags.at(-1).index + tags.at(-1)[0].length);
    const markers = [];
    let plain = "", cursor = 0, n = 0;
    for (const m of raw.matchAll(/<(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,3}))?>/g)) {
      const part = raw.slice(cursor, m.index);
      plain += part;
      n += Array.from(part).length;
      markers.push({n, at:Number(m[1])*60 + Number(m[2]) + Number("0." + (m[3] || 0)) - offset});
      cursor = m.index + m[0].length;
    }
    plain += raw.slice(cursor);
    const trim = plain.length - plain.trimStart().length;
    const body = Array.from(plain.trim()).slice(0,512).join("");
    const length = Array.from(body).length;
    let first;
    for (const [, minute, second, fraction] of tags) {
      const at = Number(minute) * 60 + Number(second) + Number("0." + (fraction || 0)) - offset;
      first ??= at;
      const words = [];
      for (const marker of markers) {
        const time = marker.at + (at - first);
        const index = Math.max(0, Math.min(length, marker.n - trim));
        if (time < at || time < words.at(-1)?.at) continue;
        if (words.at(-1)?.n === index) words.pop();
        words.push({at:time, n:index});
      }
      result.push({at, body, words});
    }
  }
  // 双语 LRC 同一时刻通常先给出原文。保留空行作为间奏的结束标记。
  return result.sort((a,b) => a.at - b.at || Number(!a.body) - Number(!b.body))
    .filter((row, i, all) => !i || all[i-1].at !== row.at);
}

// 返回已唱过的字数（含字内进度）。用绝对播放时间插值，拖动、暂停无需重置动画。
export function sungPosition(row, next, time, duration) {
  if (!row?.body || time < row.at) return 0;
  const length = Array.from(row.body).length;
  let from = {at:row.at, n:0};
  const end = next?.at ?? (duration > row.at ? duration : row.at + 5);
  let to = {at:end, n:length};
  for (const marker of row.words || []) {
    if (marker.at > end) break;
    if (marker.at > time) { to = marker; break; }
    from = marker;
  }
  // 普通 LRC 略提前结束，让完整反白的句子短暂停留。真实字标不提前。
  const hold = !row.words?.length ? Math.min(.25, (end - row.at) * .08) : 0;
  const span = to.at - hold - from.at;
  const ratio = span > 0 ? Math.min(1, (time - from.at) / span) : 1;
  return from.n + (to.n - from.n) * ratio;
}

// 托盘运行时，频谱上方的歌词也要跟着 QQ 音乐换歌，不能因页面隐藏而取消查询。
export function needsLyrics(visible, config) {
  return config.enabled && (visible || (config.layout !== "player" &&
    (config.layout !== "spectrum" || config.spectrumLyrics !== false)));
}

export function locate(rows, time) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].at <= time) lo = mid + 1;
    else hi = mid;
  }
  return { current:rows[lo-1], next:rows[lo] };
}

export function position(track, now) {
  const delta = track.status === "Playing" ? Math.max(0, now - track.received) * (track.rate || 1) / 1000 : 0;
  return Math.min(track.duration || Infinity, Math.max(0, (track.pos || 0) + delta));
}

const palettes = {
  aurora:[[62,241,186],[60,138,255],[181,92,255]],
  amber:[[255,65,42],[255,150,29],[255,234,88]],
  lime:[[211,255,56],[161,248,64],[54,221,120]]
};
// KEY4 是两倍高的右侧按键，负责低音；其余按键沿实体布局分配中、高频。
const order = [1,2,3,0,6,5,4,7];
const unit = v => Math.min(1, Math.max(0, v || 0));

export function lights(input, config) {
  const gain = config.gain / 100;
  const bands = Array.from({length:8}, (_,i) => Math.round(255 * unit(input?.bands?.[i] * gain)));
  const colors = palettes[config.palette] || palettes.aurora;
  const rgb = order.flatMap(i => {
    const level = config.effect === "beat" ? unit(input?.beat * gain)
      : config.effect === "pulse" ? unit(input?.level * gain) : bands[i] / 255;
    const f = i / 7 * 2, j = Math.min(1, Math.floor(f));
    return colors[j].map((c, k) =>
      Math.round((c + (colors[j + 1][k] - c) * (f - j)) * level * config.brightness / 100));
  });
  return {rgb, bands};
}

// 和固件 music_runtime.h 保持一致：60 字节 USB 报告负载，绝不经 BLE 转发。
export function musicPackets({bitmap, progress, rgb, bands, spectrum}, sendImage) {
  const packets = [];
  const id = bitmap ? calculateCrc32(bitmap) : 0;
  if (bitmap && sendImage) {
    if (bitmap.length !== 1024) throw Error("音乐画面尺寸错误");
    for (let offset = 0; offset < bitmap.length; offset += 54) {
      const block = bitmap.subarray(offset, offset + 54);
      const payload = new Uint8Array(6 + block.length);
      const header = new DataView(payload.buffer);
      header.setUint32(0, id, true);
      header.setUint16(4, offset, true);
      payload.set(block, 6);
      packets.push([0x42, payload]);
    }
  }
  const tick = new Uint8Array(38);
  tick[0] = (bitmap ? 1 : 0) | (rgb ? 2 : 0) | (bitmap && spectrum ? 4 : 0);
  tick[1] = bitmap ? progress : 0;
  new DataView(tick.buffer).setUint32(2, id, true);
  if (rgb) tick.set(rgb, 6);
  if (bitmap && spectrum) tick.set(bands, 30);
  packets.push([0x43, tick]);
  return packets;
}

// 无等待队列：主机变慢时丢弃过时频谱，下一次直接取最新值。偶发掉包由定期重发位图恢复。
export class MusicSender {
  reset() {
    this.busy = this.sent = this.device = null;
    this.error = false;
  }
  // 先让正在上传的旧帧失效，再发一条标志全零的心跳，立即交还屏幕和灯光。
  release(device, busy) {
    const ownsOutput = this.device === device?.device && (this.sent || this.busy);
    this.reset();
    if (ownsOutput && !busy && device?.connectedStatus?.musicUsb)
      return device.writeMusic(musicPackets({}, false), () => true).catch(() => {});
  }
  update(device, frame, now) {
    if (!device?.connectedStatus?.musicUsb) { this.reset(); return; }
    if (this.device !== device.device) this.reset();
    this.device = device.device;
    if (this.busy || (!frame && !this.sent)) return;
    const image = frame?.bitmap;
    const upload = image && (this.sent?.bitmap !== image || now - this.imageAt >= 5000);
    if (!upload && frame && this.sent && frame.progress === this.sent.progress &&
        !frame.rgb && !this.sent.rgb && !frame.spectrum && !this.sent.spectrum && image === this.sent.bitmap &&
        now - this.sentAt < 700) return;
    const token = this.busy = {};
    const current = () => this.busy === token;
    return device.writeMusic(musicPackets(frame || {}, upload), current).then(ok => {
      if (!current() || !ok) return;
      this.sent = frame;
      this.sentAt = now;
      if (upload) this.imageAt = now;
      this.error = false;
    }).catch(() => {
      if (current()) this.error = true;
    }).finally(() => {
      if (current()) this.busy = null;
    });
  }
}
