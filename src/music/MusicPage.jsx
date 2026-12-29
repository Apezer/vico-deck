import {useState, useRef} from "react";
import { Music2, AudioLines, Pause, Play, SkipBack, SkipForward, RefreshCw, FileMusic, Usb } from "lucide-react";
import { OledFrameCanvas } from "../LiveOledCanvas";
import useMusic from "./useMusic";
import { defaults } from "./music.js";
import "./music.css";

const origins = {
  loading:"正在匹配歌词…", local:"本地 LRC", qq:"QQ 音乐歌词", offline:"可导入 LRC 或开启联网匹配",
  retry:"正在重新匹配歌词…", missing:"未找到同步歌词，可导入 LRC", network:"歌词服务暂不可用，请重试或导入 LRC"
};

function clock(seconds) {
  const n = Math.floor(seconds || 0);
  return [Math.floor(n / 60), n % 60].map(t => String(t).padStart(2, "0")).join(":");
}

function Switch({value, label, onChange}) {
  return <button type="button" role="switch" aria-label={label} aria-checked={!!value}
    className={value ? "toggle on" : "toggle"} onClick={() => onChange(!value)}><span/></button>;
}

function Slider({label, value, min, max, step, unit, change}) {
  return <label className="music-slider">{label}
    <input type="range" value={value} min={min} max={max} step={step} onChange={e => change(Number(e.target.value))}/>
    <output>{value}{unit}</output>
  </label>;
}

function Player({track, view}) {
  const play = track.status === "Playing";
  const chars = Array.from(view.currentLine || "");
  const index = Math.floor(view.sung || 0);
  const control = action => () => window.vico?.music?.control(action);
  return <div className="music-player">
    <div className="music-cover">{track.cover
      ? <img alt="专辑封面" src={"data:image/jpeg;base64," + track.cover}/>
      : <Music2 size={32}/>}</div>
    <div className="music-track">
      <small><i/>{play ? "正在播放" : track.key ? "已暂停" : "QQ 音乐"}</small>
      <strong title={track.title}>{track.title || (track.error ? "正在重新连接媒体服务" : "等待 QQ 音乐播放")}</strong>
      <span>{view.controlFailed ? "当前播放器不支持此操作" : track.artist || "请打开 Windows 版 QQ 音乐并播放歌曲"}</span>
    </div>
    <div className="music-controls">
      <button disabled={!track.key} aria-label="上一首" onClick={control("previous")}><SkipBack size={18}/></button>
      <button disabled={!track.key} aria-label={play ? "暂停" : "播放"} onClick={control("toggle")}>
        {play ? <Pause size={19} fill="currentColor"/> : <Play size={19} fill="currentColor"/>}
      </button>
      <button disabled={!track.key} aria-label="下一首" onClick={control("next")}><SkipForward size={18}/></button>
    </div>
    <div className="music-timeline">{clock(view.time)}<div><i style={{width:(view.progress || 0) / 1.28 + "%"}}/></div>{clock(track.duration)}</div>
    {track.key && <div className="music-lines">
      <strong key={view.currentLine}>{!chars.length ? (view.lineCount ? "♪ · · ·" : origins[view.origin]) :
        <><mark>{chars.slice(0, index).join("")}</mark>
          {chars[index] && <i data-char={chars[index]} style={{"--sung":(view.sung - index) * 100 + "%"}}>{chars[index]}</i>}
          {chars.slice(index + 1).join("")}</>}</strong>
      {view.nextLine && <span>{view.nextLine}</span>}
    </div>}
  </div>;
}

export default function MusicPage(props) {
  const {visible, settings, update, status, connect, busy} = props;
  const config = {...defaults, ...settings};
  if (config.layout === "minimal") config.layout = "adaptive";
  const set = patch => update({...config, ...patch});
  const view = useMusic(props, config);
  const file = useRef(null);
  const binding = useRef(null);
  const [error, setError] = useState("");
  if (!visible) return null;
  const api = window.vico?.music;
  const t = view.track;
  const connected = status.state === "connected";
  const message = !api ? "请在 Windows 桌面版中使用" : !connected ? "仅预览 · 连接 USB"
    : !status.musicUsb ? "仅预览 · 请升级支持音乐律动的固件" : busy ? "设备忙 · 已暂停发送"
    : view.error ? "USB 发送失败，正在重试" : view.sending ? "USB 联动中" : "USB 已就绪";

  async function importFile(e) {
    const input = e.target.files[0];
    e.target.value = "";
    if (!input) return;
    try {
      if (input.size > 512 * 1024) throw Error("LRC 文件不能超过 512 KB");
      const bytes = await input.arrayBuffer();
      const head = new Uint8Array(bytes);
      let text = new TextDecoder(head[0] === 255 && head[1] === 254 ? "utf-16le" : "utf-8").decode(bytes);
      if (text.includes("�")) text = new TextDecoder("gb18030").decode(bytes);
      await api.importLrc(binding.current, text);
      setError("");
    } catch (err) {
      setError(err.message.split("Error: ").at(-1));
    }
  }

  return <section className="content-section music-page">
    <div className="page-heading">
      <div className="icon-box"><AudioLines size={24}/></div>
      <div><span>Music sync</span><h1>音乐律动</h1><p>播放时自动联动，暂停 15 秒后恢复原来的画面和灯效。</p></div>
      <button className="music-device" disabled={connected} onClick={connect}><Usb size={15}/>{message}</button>
    </div>
    <Player track={t} view={view}/>
    <div className="music-grid">
      <section>
        <header><h2>OLED 音乐显示</h2><Switch label="OLED 音乐显示" value={config.oled} onChange={oled => set({oled})}/></header>
        <div className="music-stage"><div className="music-screen">{view.bitmap
          ? <OledFrameCanvas bitmap={view.bitmap} label="128 × 64 音乐画面预览"/> : "暂时无法预览画面"}</div></div>
        <div className="music-note">{props.codingAlert && config.oled ? "正在为 Claude Code 提醒让出屏幕"
          : view.suppressed ? <button onClick={view.resume}>已切换 OLED 页面 · 恢复本首歌词</button>
          : !t.key ? "128 × 64 · 实时预览" : <>{origins[view.origin]}
            {config.highlight && view.currentLine && (view.timed ? " · 逐字时间轴" : " · 按句估算进度")}</>}</div>
        <label>显示样式<select value={config.layout} onChange={e => set({layout:e.target.value})}>
          <option value="adaptive">自适应歌词</option><option value="lyrics">沉浸歌词</option>
          <option value="player">歌曲信息</option><option value="spectrum">动态频谱</option>
        </select></label>
        {config.layout === "spectrum" && <div className="music-online">频谱上方显示歌词
          <Switch label="频谱上方显示歌词" value={config.spectrumLyrics} onChange={spectrumLyrics => set({spectrumLyrics})}/>
        </div>}
        <div className="music-online">逐字反白<Switch label="逐字反白" value={config.highlight} onChange={highlight => set({highlight})}/></div>
        <Slider label="歌词提前" value={config.offset} min={-3000} max={3000} step={50} unit=" ms" change={offset => set({offset})}/>
        <div className="music-online">联网匹配歌词<Switch label="联网匹配歌词" value={config.online} onChange={online => set({online})}/></div>
        <p>优先匹配本地 LRC。开启联网后，切歌时自动按歌名和歌手向 QQ 音乐查询歌词。</p>
        <div className="music-actions">
          <input hidden type="file" accept=".lrc" ref={file} onChange={importFile}/>
          <button className="secondary" disabled={!t.key} onClick={() => { binding.current = t.key; file.current.click(); }}>
            <FileMusic size={14}/>导入 LRC</button>
          <button className="secondary" disabled={!t.key || !config.online || view.origin === "local"}
            onClick={() => api.control("refresh")}><RefreshCw size={14}/>重新匹配</button>
        </div>
        {error && <p role="alert">{error}</p>}
      </section>
      <section>
        <header><h2>RGB 音乐律动</h2><Switch label="RGB 音乐律动" value={config.rgb} onChange={rgb => set({rgb})}/></header>
        <div className="music-stage">
          <div className="rgb-product-preview">
            <img alt="键盘律动预览" src={import.meta.env.BASE_URL + "rgb-keyboard-layout.png"}/>
            <span className="rgb-led-layer" aria-hidden="true">
              {Array.from({length:8}, (_,i) => <i key={i} className={"rgb-led rgb-led-key-" + (i+1)}
                style={{color:config.rgb && view.rgb.length ? "rgb(" + view.rgb.slice(3*i,3*i+3).join(",") + ")" : "#34383d"}}/>)}
            </span>
          </div>
        </div>
        <div className="music-note">{view.audioError ? "音频设备暂不可用，正在重试" : !config.rgb ? "开启后，灯光随音乐变化" :
          t.status === "Playing" ? "系统音频 · 八频段分析" : "正在等待播放"}</div>
        <label>律动模式<select value={config.effect} onChange={e => set({effect:e.target.value})}>
          <option value="bands">八频律动</option><option value="beat">节拍闪烁</option><option value="pulse">音乐呼吸</option>
        </select></label>
        <label>配色方案<select value={config.palette} onChange={e => set({palette:e.target.value})}>
          <option value="aurora">极光</option><option value="amber">日落</option><option value="lime">青柠</option>
        </select></label>
        <Slider label="灵敏度" min={30} max={180} step={5} unit="%" value={config.gain} change={gain => set({gain})}/>
        <Slider label="灯光亮度" min={5} max={100} step={5} unit="%" value={config.brightness} change={brightness => set({brightness})}/>
        <p>律动和动态频谱在本机分析默认输出设备的混音，其他应用的声音也会参与。无需麦克风，不保存音频。</p>
      </section>
    </div>
  </section>;
}
