import { createBlankBitmap, setBitmapPixel } from "../oled-bitmap.js";
import { locate } from "./music.js";
import { lyricLayout } from "./lyric-layout.js";

export function contents(track, rows, time, config, active = locate(rows, time + config.offset / 1000)) {
  const title = track.title || "QQ 音乐";
  const artist = track.artist || (track.key ? "" : "等待播放");
  const {current, next} = active;
  const spectrum = config.layout === "spectrum";
  if (spectrum && (!current?.body || config.spectrumLyrics === false)) return {layout:"spectrum", title};
  if (!current?.body || config.layout === "player") return {layout:"player", title, artist};
  return {layout:config.layout, title, body:current.body, next:next?.body};
}

// 换句时只栅格化一次，随后逐帧在缓存的 1 位图上反白，不重复调用 Canvas。
export function renderText(data) {
  try {
    return rasterize(data);
  } catch {
    // 显卡上下文丢失时保留播放器和 RGB，不让 Canvas 异常中止整个定时器。
    return null;
  }
}

function rasterize({layout, title, artist, body, next}) {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext("2d", {willReadFrequently:true});
  if (!ctx) return null;
  ctx.fillStyle = "white";
  ctx.textBaseline = "middle";
  const type = size => { ctx.font = size + 'px SimSun, "Microsoft YaHei", sans-serif'; };
  const measure = (ch, size) => {
    type(size);
    return ctx.measureText(ch).width;
  };
  // 歌名、歌手和下一句仅作辅助信息；当前歌词始终完整排版，不加省略号。
  function label(text, center, size = 12) {
    if (!text) return;
    type(size);
    const chars = Array.from(text).slice(0, 64);
    const width = () => Math.round(ctx.measureText(chars.join("")).width);
    if (width() > 120) {
      chars.push("…");
      while (chars.length > 1 && width() > 120) chars.splice(-2, 1);
    }
    ctx.fillText(chars.join(""), Math.round((128 - width()) / 2), center);
  }
  function capture(lines) {
    const pixels = ctx.getImageData(0, 0, 128, 64).data;
    const bitmap = createBlankBitmap();
    for (let i = 0; i < 8192; i++) {
      if (pixels[i * 4 + 3] >= 108) setBitmapPixel(bitmap, i % 128, Math.floor(i / 128), true);
    }
    return {bitmap, lines};
  }

  if (!body) {
    if (layout === "spectrum") label(title, 12);
    else {
      const info = lyricLayout(title, "lyrics", measure);
      const lines = info.pages[0] || [];
      lines.forEach(({start,end},i) => label(info.chars.slice(start,end).join(""),
        21 + (2*i - lines.length + 1) * (info.size / 2 + 1), info.size));
      label(artist, 52);
    }
    return [capture([])];
  }
  const {chars, size, pages} = lyricLayout(body, layout, measure);
  const spectrum = layout === "spectrum";
  const immersive = layout === "lyrics";
  return pages.map((lines, page) => {
    ctx.clearRect(0, 0, 128, 64);
    const gap = spectrum ? 0 : immersive ? 3 : 6;
    const height = size * lines.length + gap * (lines.length - 1);
    const center = spectrum ? 12 : !immersive ? 31 : lines.length === 1 ? 30 : 22;
    if (immersive && lines.length === 1) label(title, 8);
    if (immersive && page === pages.length - 1) label(next, 54);
    type(size);
    lines.forEach((line, i) => {
      const top = Math.floor(center - height / 2) + i * (size + gap);
      const pad = spectrum ? 0 : 1;
      line.top = top - pad;
      line.bottom = top + size + pad;
      for (let j = line.start; j < line.end; j++) {
        ctx.fillText(chars[j], line.x + line.stops[j - line.start], top + size / 2);
      }
    });
    return capture(lines);
  });
}

// 将字内进度换算成像素位置。逐行异或既能变白底，也能让已唱过的笔画变黑。
// 始终从原始位图计算，回拖进度条后不会有残留；同一像素位置复用上一帧。
export function frameAt(pages, sung, highlight = true) {
  if (!pages?.length) return null;
  const page = pages.findLast(p => p.lines[0]?.start <= sung) || pages[0];
  if (!highlight || !page.lines.length || sung <= page.lines[0].start) return page.bitmap;
  const widths = page.lines.map(({start, end, stops}) => {
    if (sung <= start) return 0;
    if (sung >= end) return stops.at(-1);
    const i = Math.floor(sung) - start;
    return stops[i] + Math.floor((stops[i+1] - stops[i]) * (sung - start - i));
  });
  const key = widths.join(",");
  if (page.key === key) return page.frame;
  const result = page.bitmap.slice();
  page.lines.forEach((line, i) => {
    if (!widths[i]) return;
    const right = line.x + widths[i] + (widths[i] === line.stops.at(-1) ? 1 : 0);
    for (let y = line.top; y < line.bottom; y++) {
      for (let x = line.x - 1; x < right; x++) {
        result[y * 16 + (x >> 3)] ^= 0x80 >> (x & 7);
      }
    }
  });
  page.key = key;
  page.frame = result;
  return result;
}

// 与固件的 renderKeyStatus 保持相同的点阵坐标。
export function previewFrame(bitmap, progress, bands) {
  const result = bitmap.slice();
  bands?.forEach((band, i) => {
    const height = 1 + Math.floor(band * 32 / 255);
    for (let x = i * 16 + 2; x < i * 16 + 14; x++)
      for (let y = 58 - height; y < 58; y++) setBitmapPixel(result, x, y, true);
  });
  for (let x = 0; x < progress; x++) {
    setBitmapPixel(result, x, 62, true);
    setBitmapPixel(result, x, 63, true);
  }
  return result;
}
