import { useEffect, useRef, useState } from "react";
import { Headphones, Mic, Play, RefreshCw, Square, Trash2 } from "lucide-react";

const idle = { phase:"idle" };

function signalReport(peak) {
  if (!peak) return "录到的是静音，请检查 Windows 的输入音量和静音设置。";
  const db = Math.round(20 * Math.log10(peak));
  const hint = peak >= 0.999 ? "电平过高，建议降低音量。" : db < -45 ? "声音较轻，请靠近麦克风。" : "检测到声音。";
  return `峰值 ${db} dBFS · ${hint}`;
}

// 仅在用户主动测试时读取应用实际可用的输入端；切换设备、离开页面即清空测试片段。
export default function MicTest({ source, onLevel, onTesting }) {
  const [test, setTest] = useState(idle);
  const [outputs, setOutputs] = useState([]);
  const [device, setDevice] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const token = useRef(0);
  const api = window.vico?.micTest;
  const recording = test.phase === "recording";
  const busy = recording || test.phase === "playing";
  const ready = test.phase === "ready";

  const discard = () => {
    token.current++;
    setTest(idle);
    onLevel(null);
    if (api) void api.stop().catch(() => {});
  };
  useEffect(() => {
    onTesting(busy);
    return () => onTesting(false);
  }, [busy, onTesting]);
  useEffect(() => {
    if (!source || !api) return;
    return () => {
      token.current++;
      onLevel(null);
      void api.stop().catch(() => {});
    };
  }, [source, api, onLevel]);

  useEffect(() => {
    if (!busy) return;
    const start = performance.now();
    const timer = setInterval(() => setElapsed(Math.min(5, (performance.now() - start) / 1000)), 100);
    const unsubscribe = recording && api.onLevel(onLevel);
    return () => {
      if (unsubscribe) unsubscribe();
      onLevel(null);
      clearInterval(timer);
    };
  }, [api, busy, recording, onLevel]);

  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(discard, 115000);
    return () => clearTimeout(timer);
  }, [ready]);

  const refresh = async () => {
    const run = token.current;
    setDevice("");
    setOutputs([]);
    try {
      const result = await api.outputs();
      if (token.current !== run) return;
      if (!result.ok) throw new Error(result.error);
      setOutputs(result.outputs);
      setTest(current => ({ ...current, error:result.outputs.length ? "" : "没有可用的回放设备，请连接耳机并刷新。" }));
    } catch (error) {
      if (token.current === run) setTest(current => ({ ...current, error:error.message }));
    }
  };

  const runTest = async play => {
    const run = ++token.current;
    setElapsed(0);
    setTest({phase:play ? "playing" : "recording"});
    try {
      const result = await (play ? api.play(device) : api.record(source));
      if (token.current !== run) return;
      if (!result.ok) throw new Error(result.error);
      if (play) setTest({phase:"done"});
      else {
        setTest({phase:"ready", peak:result.peak});
        void refresh();
      }
    } catch (error) {
      if (token.current === run) setTest({phase:"error", error:error.message || "麦克风测试失败。"});
    }
  };

  const note = !source ? "请先开启蓝牙无线麦克风或 USB 原生麦克风。" :
    recording ? "录音中，请对着小键盘说话…" :
    ready ? signalReport(test.peak) :
    test.phase === "playing" ? "正在回放，结束后自动清除。" :
    test.phase === "done" ? "回放结束，测试录音已清除。" :
    source === "ble" ? "本地录制 CABLE Output。请勿将系统声音输出到 CABLE Input，以免混入其他声音。"
      : "从 Vico Keyboard Microphone 录制，仅在本机内存中临时保留。";

  return <section className="mic-panel mic-test">
    <div className="mic-line">
      <div>
        <h2><Headphones size={17}/>麦克风测试</h2>
        <p role="status">{note}</p>
      </div>
      {busy || ready
        ? <button className="secondary" onClick={discard}>{ready ? <><Trash2 size={14}/>清除</> : <><Square size={14}/>停止并清除</>}</button>
        : <button className="secondary" disabled={!source || !api} onClick={() => runTest(false)}><Mic size={14}/>录制 5 秒</button>}
    </div>
    {busy && <progress value={elapsed} max={5} aria-label={recording ? "录音进度" : "回放进度"}/>}
    {test.error && <p className="mic-warning" role="alert">{test.error}</p>}
    {ready && <>
      <div className="mic-playback">
        <select aria-label="回放设备" value={device} onChange={event => setDevice(event.target.value)}>
          <option value="">选择回放耳机或扬声器</option>
          {outputs.map(output => <option key={output.id} value={output.id}>{output.name}</option>)}
        </select>
        <button className="secondary" aria-label="刷新回放设备" title="刷新回放设备" onClick={refresh}><RefreshCw size={14}/></button>
        <button className="primary" disabled={!device} onClick={() => runTest(true)}><Play size={14}/>回放</button>
      </div>
      <p>建议佩戴耳机，避免回放声传入通话。片段仅可回放一次，离开本页即清除。</p>
    </>}
  </section>;
}
