// 预留左右各 4 像素，用于反白边缘和屏幕边距。所有索引均指向原句的 Unicode 码点。
const WIDTH = 120;
const punctuation = /[，。！？、：；…,.!?）】”’]/u;
const word = /[\p{Script=Latin}0-9']/u;

// 优先减少行数；在相同行数中，取各行长度较均衡、尽可能保留短语的断点。
// 每个起点只向后尝试一行能容纳的字数，避免对整首歌词反复量宽。
function wrap(chars, widths) {
  const best = Array(chars.length + 1);
  best[chars.length] = {cost:0};
  for (let start = chars.length - 1; start >= 0; start--) {
    let width = 0;
    for (let end = start + 1; end <= chars.length; end++) {
      width += widths[end - 1];
      if (width > WIDTH) break;
      const left = chars[end - 1], right = chars[end];
      let cost = best[end].cost + 100000 + (WIDTH - width) ** 2;
      if (right) {
        if (punctuation.test(right) || /[（【“‘]/u.test(left)) cost += 20000;
        if (word.test(left) && word.test(right)) cost += 16000;
        if (punctuation.test(left) || /\s/u.test(left + right)) cost -= 1200;
      }
      if (!best[start] || cost < best[start].cost) best[start] = {cost, end};
    }
  }
  const lines = [];
  for (let i = 0; i < chars.length; i = best[i].end) {
    let start = i, end = best[i].end;
    while (start < end && /\s/u.test(chars[start])) start++;
    while (start < end && /\s/u.test(chars[end - 1])) end--;
    if (start === end) continue;
    // 能放下时多留一个像素的字距；满行十个汉字时保留字库自带的留白。
    const width = widths.slice(start, end).reduce((a,b) => a+b, 0);
    const gap = width + end - start - 1 <= WIDTH ? 1 : 0;
    const stops = [0];
    for (let j = start; j < end; j++) stops.push(stops.at(-1) + widths[j] + (j < end-1 ? gap : 0));
    lines.push({start, end, stops, x:Math.round((128 - stops.at(-1)) / 2)});
  }
  return lines;
}

export function lyricLayout(text, layout, measure) {
  const chars = Array.from(text);
  const fit = size => wrap(chars, chars.map(c => Math.max(1, Math.min(WIDTH, Math.round(measure(c, size))))));
  let size = layout === "spectrum" ? 12 : layout === "lyrics" ? 14 : 16;
  let lines = fit(size);
  if (size === 16 && lines.length > 2) {
    size = 14;
    lines = fit(size);
  }
  if (size === 14 && lines.length > (layout === "lyrics" ? 2 : 3)) {
    size = 12;
    lines = fit(size);
  }
  const count = layout === "spectrum" || size === 16 ? 2 : 3;
  const pages = [];
  // 超长句按整行分页，四行拆为 2 + 2，避免末页只剩一行。
  for (let i = 0; i < lines.length;) {
    const n = count === 3 && lines.length - i === 4 ? 2 : count;
    pages.push(lines.slice(i, i + n));
    i += n;
  }
  return {chars, size, pages};
}
