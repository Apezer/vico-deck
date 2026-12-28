import { useLayoutEffect, useRef } from "react";
import { ArrowLeft, ArrowRight, Bluetooth, Check, CheckCircle2, Usb, X } from "lucide-react";
import { placeCard, steps } from "./steps";
import "./onboarding.css";

function Intro({ tour }) {
  const done = tour.step.id === "finish";
  return <div className="guide-intro">
    <div className="guide-copy">
      <div className="guide-brand">
        <img src={`${import.meta.env.BASE_URL}vico-keyboard.png`} alt=""/>VicoDeck
      </div>
      <div>
        <small>{done ? "READY TO GO" : "QUICK START"}</small>
        <h1 id="guide-title">{done ? "准备就绪" : "欢迎使用 VicoDeck"}</h1>
        <p>{done
          ? "接下来，你可以在「语音识别」配置按住说话，或在「Claude Code」把工作状态显示到小屏幕上。"
          : "跟着高亮提示，试试按键、预设、屏幕和灯光，再了解后台运行和软件更新。切换页面时，请点击左侧高亮的菜单。"}</p>
        <p className="guide-note">{done ? "想再看一遍？打开「设置 → 帮助与引导」。" : "还没有连接设备？也可以离线体验。"}</p>
      </div>
      <div className="guide-actions">
        <button className="primary" onClick={tour.next}>{done ? "开始使用" : "开始体验"}<ArrowRight size={16}/></button>
        <button className="ghost" onClick={done ? tour.previous : tour.skip}>{done ? "上一步" : "跳过引导"}</button>
      </div>
    </div>
    <div className="guide-product">
      <img src={`${import.meta.env.BASE_URL}rgb-keyboard-layout.png`} alt="Vico Keyboard 小键盘"/>
      <span>VICO KEYBOARD</span>
    </div>
  </div>;
}

function Connection({ mode, connecting, connect, connectBle }) {
  if (mode) return <div className="guide-feedback"><CheckCircle2 size={16}/>已通过 {mode} 连接 Vico Keyboard</div>;
  return <div className="guide-options">
    <button onClick={connect} disabled={connecting}><Usb/><span><b>连接 USB</b>拨到 USB，插入支持数据传输的线缆。</span></button>
    <button onClick={connectBle} disabled={connecting}><Bluetooth/><span><b>连接蓝牙 GATT</b>拨到 BLE。已在 Windows 配对？这里还需要连接配置通道。</span></button>
    {connecting && <div role="status">正在连接，请在设备窗口中完成选择…</div>}
  </div>;
}

function StepCard({ tour, mode, syncState, connecting, connect, connectBle }) {
  const { step, index, example, navigation } = tour;
  const count = steps.length - 2;
  const offline = !mode && step.id === "connection";
  const synced = ["synced", "success"].includes(syncState);
  const tips = {
    keys:mode ? "按一下实体方向键，看看高亮位置。也可以直接点击高亮区域。" : "离线时也能编辑按键，连接后再同步。",
    sync:!mode ? "连接设备后才能同步，当前可继续浏览。" : synced ? "当前预设已同步，可以继续。" :
      syncState === "unknown" ? "无法核对键盘配置。手动同步会覆盖键盘上的当前预设。" : "只想了解操作？直接点下一步，不会写入键盘。"
  };
  return <>
    <div className="guide-step-head">
      <small>新手引导　{index} / {count}</small>
      <button className="ghost" onClick={tour.skip}>跳过引导 <X size={13}/></button>
    </div>
    <div className="guide-meter" aria-hidden="true">
      {steps.slice(1,-1).map((s,i) => <i key={s.id} className={i < index ? "lit" : ""}/>)}
    </div>
    {navigation ? <>
      <h2 id="guide-title">点击左侧「{navigation.label}」</h2>
      <p>{navigation.text}</p>
      <div className="guide-navigation">
        <span><ArrowLeft size={16}/>点击高亮菜单继续</span>
        {tour.canReturn && <button className="ghost" onClick={tour.previous}>返回</button>}
      </div>
    </> : <>
    <h2 id="guide-title">{step.title}</h2>
    <p>{step.text}</p>
    {step.id === "connection" && <Connection {...{mode, connecting, connect, connectBle}}/>}
    {step.id === "keys" && example.pressed && mode
      ? <div className="guide-feedback" role="status"><Check size={16}/>已收到 {example.key === 9 ? "旋钮按下" : "KEY " + example.key} 的反馈</div>
      : (tips[step.id] || step.hint) && <p className="guide-hint">{tips[step.id] || step.hint}</p>}
    {step.id === "keys" && <button className="ghost guide-example" onClick={tour.switchExample}>
      {example.key === 9 ? "查看 KEY 1" : "查看旋钮按下"} <ArrowRight size={13}/>
    </button>}
    <div className="guide-actions">
      <button className="ghost" onClick={tour.previous}><ArrowLeft size={14}/>上一步</button>
      <button className="primary" onClick={tour.next}>
        {offline ? "离线体验" : index === count ? "完成引导" : "下一步"}<ArrowRight size={15}/>
      </button>
    </div>
    </>}
  </>;
}

// 只锁定目标沿途的兄弟节点。高亮的是原控件，鼠标和键盘操作都沿用真实逻辑。
function isolateTarget(target) {
  const blocked = [];
  for (let node = target; node && !node.matches(".app-shell"); node = node.parentElement) {
    for (const sibling of node.parentElement.children) {
      if (sibling !== node && !sibling.inert && !sibling.matches(".guide-layer,.toast")) {
        sibling.inert = true;
        blocked.push(sibling);
      }
    }
  }
  return () => blocked.forEach(node => { node.inert = false; });
}

export default function Onboarding(props) {
  const { tour } = props;
  const { step, example } = tour;
  const intro = step.id === "welcome" || step.id === "finish";
  const targetId = tour.navigation ? "nav-" + step.page : step.id === "keys" ? "key-" + example.key : step.id;
  const card = useRef(null);
  const ring = useRef(null);

  useLayoutEffect(() => {
    const box = card.current;
    const target = document.querySelector(`[data-guide="${targetId}"]`);
    const restore = isolateTarget(target || box.parentElement);
    // 菜单获得真实焦点，按 Enter 或空格和鼠标点击走同一个导航入口。
    (tour.navigation && target ? target : box).focus({ preventScroll:true });
    if (!target) return restore;

    const area = target.closest(".scroll-area");
    const measure = () => {
      const rect = target.getBoundingClientRect();
      const pos = placeCard(rect, { width:box.offsetWidth, height:box.offsetHeight }, innerWidth, innerHeight);
      Object.assign(box.style, { left:pos.left + "px", top:pos.top + "px" });
      Object.assign(ring.current.style, {
        left:rect.left - 5 + "px", top:rect.top - 5 + "px",
        width:rect.width + 10 + "px", height:rect.height + 10 + "px"
      });
    };
    // 只滚动应用的内容区，避免把固定标题栏或引导卡片滚出屏幕。
    const reveal = () => {
      if (area) {
        const bounds = area.getBoundingClientRect();
        const rect = target.getBoundingClientRect();
        const wide = rect.left < box.offsetWidth + 40 && innerWidth - rect.right < box.offsetWidth + 40;
        // 窄窗口中 OLED / RGB 变为单列，目标居中时上下都可能放不下说明卡片。
        const outside = rect.top < bounds.top + 12 || rect.bottom > bounds.bottom - 12;
        const crowded = rect.top < 52 + box.offsetHeight + 20 &&
            rect.bottom + box.offsetHeight + 40 > innerHeight;
        if (wide && (outside || crowded)) {
          // 靠近页面底部时无法继续向下滚动，改为把目标放在视口下方。
          const nearTop = area.scrollTop + rect.top - bounds.top - 14;
          const nearBottom = area.scrollTop + rect.bottom - bounds.bottom + 24;
          area.scrollTop = nearTop <= area.scrollHeight - area.clientHeight ? nearTop : nearBottom;
        } else if (outside) {
          area.scrollTop += (rect.top + rect.bottom - bounds.top - bounds.bottom) / 2;
        }
      }
      measure();
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(target);
    observer.observe(box);
    if (area?.firstElementChild) observer.observe(area.firstElementChild);
    window.addEventListener("resize", reveal);
    area?.addEventListener("scroll", reveal);
    return () => {
      restore();
      observer.disconnect();
      window.removeEventListener("resize", reveal);
      area?.removeEventListener("scroll", reveal);
    };
  }, [targetId, tour.navigation]);

  return <div className={`guide-layer ${intro ? "guide-cover" : ""}`}>
    {!intro && <div className="guide-ring" ref={ring}/>}
    <section ref={card} tabIndex={-1} role="dialog" aria-labelledby="guide-title"
      className={intro ? "guide-welcome" : "guide-card"}>
      {intro ? <Intro tour={tour}/> : <StepCard {...props}/>}
    </section>
  </div>;
}
