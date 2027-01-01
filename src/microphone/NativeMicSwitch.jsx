import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Mic, RefreshCw, X } from "lucide-react";

export default function NativeMicSwitch({ enabled, disabled, onChange }) {
  const dialog = useRef(null);
  const cancelButton = useRef(null);
  const action = enabled ? "关闭" : "开启";

  // 弹窗期间如果设备断开、状态改变或开始录音，原先的确认不再有效。
  useEffect(() => {
    dialog.current.close();
  }, [disabled, enabled]);

  const open = () => {
    dialog.current.showModal();
    cancelButton.current.focus();
  };
  const close = () => dialog.current.close();
  const confirm = () => {
    if (disabled || !dialog.current.open) return;
    close();
    onChange(!enabled);
  };

  return <>
    <button type="button" role="switch" aria-label="Windows 原生麦克风" aria-checked={enabled}
      aria-haspopup="dialog" className={`toggle ${enabled ? "on" : ""}`} disabled={disabled} onClick={open}>
      <span/>
    </button>
    {createPortal(<dialog ref={dialog} className="mic-confirm" aria-labelledby="mic-confirm-title"
      aria-describedby="mic-confirm-detail mic-confirm-warning"
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <section className="device-picker">
        <div className="device-picker-head">
          <div className="device-picker-icon"><Mic/></div>
          <div><span>USB MICROPHONE</span><h2 id="mic-confirm-title">{action} Windows 原生麦克风？</h2></div>
          <button type="button" className="ghost square" aria-label="关闭弹窗" onClick={close}><X size={19}/></button>
        </div>
        <p className="device-picker-help" id="mic-confirm-detail">{enabled
          ? "Windows 将移除小键盘麦克风。按住说话仍可使用，音频改由 USB HID 传输。"
          : "Windows 应用将可以直接使用小键盘麦克风，无需按住语音键。"}
        </p>
        <div className="device-picker-port-tip" id="mic-confirm-warning">
          <AlertTriangle aria-hidden="true"/>
          <div>
            <b>需要重启小键盘</b>
            <span>切换会改变 USB 设备描述符。小键盘重启后，Windows 会重新识别设备。</span>
            <span>请先结束录音或通话，保持 USB 连接。VicoDeck 会尝试自动重连。</span>
          </div>
        </div>
        <div className="device-picker-foot">
          <button type="button" ref={cancelButton} className="secondary" onClick={close}>取消</button>
          <button type="button" className="primary" onClick={confirm} disabled={disabled}>
            <RefreshCw size={14}/>{action}并重启
          </button>
        </div>
      </section>
    </dialog>, document.body)}
  </>;
}
