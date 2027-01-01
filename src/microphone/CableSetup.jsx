import { useEffect, useRef, useState } from "react";
import { Download, ExternalLink, LoaderCircle, RefreshCw, X } from "lucide-react";

export function CableLink() {
  return <button className="mic-link" onClick={() => window.vico?.openExternal("https://vb-audio.com/Cable/")}>
    VB-Audio 官网 <ExternalLink size={12}/>
  </button>;
}

// 下载和安装分开：核验通过后仅打开目录，管理员安装由用户自行确认。
export default function CableSetup({ onDismiss, recheck }) {
  const dialog = useRef(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const cable = window.vico?.cable;
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => {
      el.close();
      cable?.cancelSetup?.();
    };
  }, [cable]);

  const prepare = async () => {
    setBusy(true);
    setResult(null);
    try {
      setResult(await cable.setup());
    } catch {
      setResult({ message:"无法准备安装包，请前往 VB-Audio 官网手动下载。" });
    } finally {
      setBusy(false);
    }
  };

  return <dialog className="mic-confirm" aria-labelledby="cable-setup-title" ref={dialog}
    onCancel={onDismiss} onClick={e => { if (e.target === e.currentTarget) onDismiss(); }}>
    <section className="device-picker">
      <div className="device-picker-head">
        <div className="device-picker-icon"><Download/></div>
        <div><span>VB-CABLE</span><h2 id="cable-setup-title">安装虚拟音频组件</h2></div>
        <button className="ghost square" aria-label="关闭安装引导" onClick={onDismiss}><X size={18}/></button>
      </div>
      <div className="mic-steps">
        <p>仅蓝牙无线麦克风需要此组件。已安装？请先确认 Windows 已启用 CABLE Input 和 CABLE Output，无需重复安装。</p>
        <ol>
          <li>下载官方原包，VicoDeck 校验文件和签名后打开文件夹。</li>
          <li>右键 <b>VBCABLE_Setup_x64.exe</b>，以管理员身份运行，选择 <b>Install Driver</b>。</li>
          <li>重启电脑，再次打开「麦克风」。如果电脑没有声音，请检查默认扬声器是否被更改。</li>
        </ol>
        <p>VB-CABLE 是 VB-Audio 提供的捐赠软件，欢迎前往 <CableLink/> 支持开发者。</p>
        <div role="status">{result?.ok ? "已校验并打开目录，请按第 2 步完成安装。" : result?.message}</div>
      </div>
      <div className="device-picker-foot">
        <button className="secondary" onClick={onDismiss}>{busy ? "取消下载" : "关闭"}</button>
        {result?.ok
          ? <button className="primary" onClick={() => { onDismiss(); recheck(); }}><RefreshCw size={14}/>重新检测</button>
          : <button className="primary" disabled={busy} onClick={prepare}>{busy
            ? <><LoaderCircle size={14} className="spin"/>正在下载和校验…</>
            : <><Download size={14}/>准备安装包</>}</button>}
      </div>
    </section>
  </dialog>;
}
