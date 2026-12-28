import { useEffect, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, Download, RefreshCw, X } from "lucide-react";

// 设置页、侧栏和弹窗共用同一份进度，切换页面不会重新检查或中断下载。
export function useSoftwareUpdate(installBlocked) {
  const [state, setState] = useState({ status:"idle", percent:0, message:"点击按钮检查新版本" });
  const [running, setRunning] = useState(false);
  useEffect(() => {
    const updates = window.vico?.updates;
    if (!updates) return;
    let ignoreInitial = false;
    const unsubscribe = updates.onStateChanged(next => {
      ignoreInitial = true;
      setState(next);
    });
    updates.getState().then(initial => {
      if (!ignoreInitial) setState(initial);
    }).catch(() => {});
    return () => { ignoreInitial = true; unsubscribe(); };
  }, []);

  const { status, version, percent } = state;
  const blocked = status === "downloaded" && installBlocked;
  const busy = status === "checking" || status === "downloading";
  const label = status === "checking" ? "检查中…"
    : status === "available" ? `下载 ${version || "新版本"}`
    : status === "downloading" ? `下载中 ${Math.round(percent || 0)}%`
    : status === "downloaded" ? "重启并安装"
    : status === "error" ? "重新检查" : "检查更新";

  const act = async () => {
    if (busy || blocked || running) return;
    setRunning(true);
    try {
      const updates = window.vico?.updates;
      if (!updates) throw new Error("请在 VicoDeck 安装版中检查更新");
      if (status === "downloaded") await updates.install();
      else if (status === "available") setState(await updates.download());
      else setState(await updates.check());
    } catch (error) {
      setState(current => ({ ...current, status:"error", message:error.message || "更新操作失败" }));
    } finally {
      setRunning(false);
    }
  };
  return { state, busy, blocked, disabled:busy || blocked || running, label, act };
}

export function UpdateAction({ update, primary = false }) {
  const Icon = update.state.status === "available" ? Download : RefreshCw;
  return <button type="button" className={primary ? "primary" : "secondary"}
    disabled={update.disabled} onClick={update.act}>
    <Icon className={update.busy ? "spin" : ""} size={15}/>{update.label}
  </button>;
}

export function UpdateStatus({ update }) {
  const { state, blocked } = update;
  return <>
    <small role="status" className={`update-status ${state.status}`}>
      {blocked ? "请等当前设备操作结束后再重启安装" : state.message}
    </small>
    {state.status === "downloading" && <div className="update-progress">
      <i style={{ width:`${state.percent || 0}%` }}/>
    </div>}
  </>;
}

export default function SoftwareUpdateDialog({ update, currentVersion, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);

  const { state } = update;
  const downloaded = state.status === "downloaded";
  const downloading = state.status === "downloading";
  const title = downloaded ? "更新已就绪" : downloading ? "正在下载更新"
    : state.status === "error" ? "更新遇到问题" : state.status === "checking" ? "正在检查更新"
    : state.status === "available" ? "发现新版本" : "已是最新版本";
  return <dialog ref={dialog} className="software-update" aria-labelledby="software-update-title"
    onCancel={onClose} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="device-picker">
      <header className="device-picker-head">
        <div className="device-picker-icon">{downloaded ? <CheckCircle2/> : <Download/>}</div>
        <div><span>VICODECK UPDATE</span><h2 id="software-update-title">{title}</h2></div>
        <button className="ghost square" aria-label="关闭更新窗口" onClick={onClose}><X size={18}/></button>
      </header>
      <div className="software-update-body">
        <div className="software-versions">VicoDeck {state.currentVersion || currentVersion}
          {state.hasUpdate && state.version && <><ArrowRight size={15}/><b>{state.version}</b></>}
        </div>
        {state.releaseNotes && <section><h3>本次更新</h3><p>{state.releaseNotes}</p></section>}
        {state.status === "available" && <p>点击下载后可以继续使用 VicoDeck。下载完成后可立即重启安装，也可以等到退出软件时安装。</p>}
        {downloading && <p>关闭此窗口不会中断下载。点击左侧 NEW 可随时查看进度。</p>}
        {downloaded && <p>请先保存手头的工作。如果暂不重启，更新将在退出 VicoDeck 时安装。</p>}
        {state.status !== "available" && <UpdateStatus update={update}/>}
      </div>
      <footer className="device-picker-foot">
        <button className="secondary" onClick={onClose}>{downloading ? "后台下载" : "稍后再说"}</button>
        {state.status !== "up-to-date" && <UpdateAction update={update} primary/>}
      </footer>
    </div>
  </dialog>;
}
