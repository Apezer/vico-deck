import { useEffect, useState, useSyncExternalStore } from "react";
import { Bluetooth, Check, Download, LoaderCircle, Mic, RefreshCw, RotateCcw, SlidersHorizontal, Square, Usb } from "lucide-react";
import { cableHint } from "../ble-live-mic.js";
import CableSetup, { CableLink } from "./CableSetup";
import NativeMicSwitch from "./NativeMicSwitch";
import MicTest from "./MicTest";
import { formatDuration } from "./mic-state.js";
import "./microphone.css";

function Meter({ db, label, clipped }) {
  const fraction = Math.max(0, Math.min(1, 1 + db / 60));
  return <div className="mic-meter">
    <div className="mic-line">
      <span>{label}</span>
      <b className={clipped ? "mic-warning" : ""}>
        {clipped && "削波 · "}{db <= -96 ? "−∞" : db.toFixed(1)} dBFS
      </b>
    </div>
    <div className="mic-scale" role="meter" aria-label={label} aria-valuemin={-60} aria-valuemax={0}
      aria-valuenow={Math.round(Math.max(-60, db))}>
      <i style={{clipPath:`inset(0 ${(1 - fraction) * 100}% 0 0)`}}/>
    </div>
    <div className="mic-ticks" aria-hidden="true">{[-60,-50,-40,-30,-20,-10,0].map(tick => <span key={tick}>{tick}</span>)}</div>
  </div>;
}

function Gain({ value, onChange, disabled }) {
  return <div className="mic-gain">
    <div className="mic-line">
      <h2><SlidersHorizontal size={16}/><label htmlFor="mic-gain">蓝牙麦克风增益</label></h2>
      <output htmlFor="mic-gain">{value > 0 ? "+" : ""}{value} dB</output>
      <button className="mic-link" onClick={() => onChange(0)} disabled={!value || disabled}><RotateCcw size={12}/>重置</button>
    </div>
    <input className="range" id="mic-gain" type="range" min="-12" max="18" step="1" value={value} disabled={disabled}
      aria-valuetext={value + " dB"} onChange={event => onChange(Number(event.target.value))}/>
    <div className="mic-ticks"><span>−12 dB</span><span>+18 dB</span></div>
  </div>;
}

function useCable(active) {
  const [driver, setDriver] = useState("checking");
  const [probe, setProbe] = useState(0);
  useEffect(() => {
    if (active) return;
    let valid = true;
    async function check() {
      try {
        const result = await window.vico?.cable?.probe();
        if (valid) setDriver(result || "unsupported");
      } catch {
        if (valid) setDriver("failed");
      }
    }
    // 合并同一批 Windows 设备枚举事件，避免为每个端点启动一次检测进程。
    let timer = setTimeout(check, 0);
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(check, 650);
    };
    navigator.mediaDevices?.addEventListener?.("devicechange", refresh);
    return () => {
      valid = false;
      clearTimeout(timer);
      navigator.mediaDevices?.removeEventListener?.("devicechange", refresh);
    };
  }, [active, probe]);
  return [driver, () => { setDriver("checking"); setProbe(n => n + 1); }];
}

export default function MicrophonePage({ usbStatus, bleStatus, feed, gainDb, onGain, onLiveMic,
  autoStart, onAutoStart, connecting, changingMic, locked, onChangeNativeMic }) {
  const state = useSyncExternalStore(feed.subscribe, feed.snapshot);
  const active = state.phase !== "idle";
  const live = state.phase === "live";
  const usb = usbStatus.state === "connected";
  const ble = !usb && bleStatus.state === "connected";
  const canSetMic = usb && typeof usbStatus.nativeMic === "boolean";
  const [driver, recheck] = useCable(active);
  const [setup, setSetup] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testPeak, setTestPeak] = useState(null);
  // 后台自动开启后再进入此页，无须再次探测正在使用的声卡。
  const ready = active ? state.phase !== "opening" : driver === "ready";
  const testSource = live ? "ble" : usb && usbStatus.nativeMic && !changingMic && !locked ? "usb" : null;
  const micHint = changingMic ? "小键盘正在重启，请保持 USB 连接。"
    : !usb ? "连接 USB 后可开启，其他应用能直接使用，无需虚拟声卡。"
    : !canSetMic ? "当前固件不支持切换，请先升级键盘固件。"
    : !usbStatus.nativeMic ? "打开 USB 原生麦克风后，可选择 Vico Keyboard Microphone 作为输入设备。"
    : usbStatus.nativeVoiceReady ? "在其他应用中选择 Vico Keyboard Microphone。"
    : "尚未识别到唯一的 Vico 输入设备，请检查 Windows 声音设置。";

  const checking = active ? !ready : driver === "checking";
  const title = {
    opening:"正在打开虚拟声卡", waiting:"正在开启麦克风", paused:"语音输入中", live:"正在采音"
  }[state.phase] || (changingMic ? "重启中" : usb ? !canSetMic ? "USB 麦克风不可用" : usbStatus.nativeMic ? "USB 原生麦克风已开启" : "USB 原生麦克风已关闭"
    : ble ? "蓝牙无线麦克风" : "连接你的键盘");
  const hint = {
    opening:"正在准备音频通道…", waiting:"正在等待小键盘发送音频…",
    paused:"通话已暂时静音，录音传输完成后自动恢复。",
    live:"最小化后仍会采音。按住语音键可转文字，期间通话静音。"
  }[state.phase] || (usb || changingMic ? micHint : state.message ||
    (!ble ? "点击连接设备，选择蓝牙小键盘后直接开启麦克风。" :
      bleStatus.voiceReady === false ? "蓝牙语音通道未就绪，请重新连接小键盘。" :
      checking ? "正在检测虚拟音频组件…" : !ready ? "请先完成右侧的 VB-CABLE 设置。" :
      "点击开启即可采音。旋钮默认仍是按住说话，松开识别。"));

  return <section className="page-pad mic-page">
    <div className="page-heading">
      <div className="icon-box"><Mic/></div>
      <div><span>MICROPHONE</span><h1>麦克风</h1><p>在会议、游戏和录音软件中使用小键盘麦克风，音频由 VicoDeck 本地处理。</p></div>
    </div>

    <div className="mic-grid">
      <section className="mic-panel mic-signal">
        <div className="mic-line">
          <div className={"mic-badge" + (live ? " live" : "")}><i/>{live ? "LIVE" : usb ? "USB" : ble ? "BLUETOOTH" : "OFFLINE"}</div>
          {live && <time>{formatDuration(state.seconds)}</time>}
        </div>
        <div className="mic-line mic-state">
          <h2>{title}</h2>
        </div>
        <p role="status">{hint}</p>
        <Meter label={testPeak !== null ? "测试录音电平" : usb ? "USB 测试电平" : "蓝牙输出电平"}
          db={testPeak !== null ? 20 * Math.log10(Math.max(0.00001, testPeak)) : state.peakDb ?? -96}
          clipped={testPeak !== null ? testPeak >= 0.999 : state.clipped}/>
        <div className="mic-line mic-controls">
          {active ? <button className="secondary mic-end" onClick={() => onLiveMic(false)}>
            <Square size={13}/>{live || state.phase === "paused" ? "停止采音" : "取消开启"}</button>
            : usb || changingMic ? <span>录制测试时显示电平，不自动监听。</span>
            : !ble ? <button className="primary" disabled={connecting || locked} onClick={() => onLiveMic(true)}>
                <Bluetooth size={15}/>{connecting ? "正在连接…" : "连接设备"}</button>
            : <button className="primary" disabled={!ready || locked || !bleStatus.voiceReady}
                onClick={() => onLiveMic(true)}><Mic size={15}/>开启麦克风</button>}
          {live && <span title={`收到 ${state.received} 帧，丢失 ${state.lost} 帧`}>16 kHz · 丢帧 {state.lossPercent.toFixed(2)}%</span>}
        </div>
        <Gain value={gainDb} onChange={onGain} disabled={usb || changingMic}/>
      </section>

      <div className="mic-modes">
        <section className="mic-panel">
          <div className="mic-line">
            <h2><Bluetooth size={17}/>蓝牙无线麦克风</h2>
            <small>{ble ? "已连接" : "未连接"}</small>
          </div>
          <p>在通话软件中将麦克风设为 <b>CABLE Output</b>，保持 VicoDeck 在后台运行。</p>
          <div className="mic-line mic-auto">
            <div>
              <b>自动开启蓝牙麦克风</b>
              <p id="ble-mic-auto-hint">每次蓝牙 GATT 连接后自动采音。手动停止仅对本次连接生效。</p>
            </div>
            <button type="button" role="switch" aria-label="自动开启蓝牙麦克风"
              aria-checked={autoStart} aria-describedby="ble-mic-auto-hint"
              className={`toggle ${autoStart ? "on" : ""}`} onClick={() => onAutoStart(!autoStart)}>
              <span/>
            </button>
          </div>
          <div className="mic-line mic-driver">
            <span>{checking ? <LoaderCircle className="spin" size={14}/> : ready && <Check size={14}/>}
              VB-CABLE · {ready ? "已就绪" : checking ? "检测中" : "未就绪"}</span>
            <button className="mic-link" onClick={recheck} disabled={active || checking}><RefreshCw size={12}/>重新检测</button>
          </div>
          {!ready && !checking && !usb && !changingMic && <>
            <p className="mic-warning">{cableHint[driver] || cableHint.failed}</p>
            <div className="mic-line mic-links">
              {driver === "missing" && <button className="secondary" onClick={() => setSetup(true)}><Download size={13}/>安装引导</button>}
              <CableLink/>
            </div>
          </>}
        </section>
        <section className="mic-panel">
          <div className="mic-line">
            <h2><Usb size={17}/>USB 原生麦克风</h2>
            <NativeMicSwitch enabled={Boolean(usb && usbStatus.nativeMic)} onChange={onChangeNativeMic}
              disabled={!canSetMic || changingMic || locked || testing || active}/>
          </div>
          <p>{usb ? "由 Windows 直接管理，蓝牙增益不影响 USB。切换此开关会重启小键盘。" : micHint}</p>
        </section>
      </div>
      <MicTest key={testSource || "none"} source={testSource} onLevel={setTestPeak} onTesting={setTesting}/>
    </div>
    {setup && <CableSetup onDismiss={() => setSetup(false)} recheck={recheck}/>}
  </section>;
}
