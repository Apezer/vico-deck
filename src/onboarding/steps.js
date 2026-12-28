// 持久化步骤名称而不是序号，调整文案或顺序时不会让用户跳到错误的页面。
export const steps = [
  { id:"welcome" },
  { id:"connection", page:"keys", title:"连接你的小键盘",
    text:"先看键盘上的模式拨片，再选择相同的连接方式。以后可以从顶部查看连接状态和电量。" },
  { id:"keys", page:"keys", title:"试试按键和旋钮",
    text:"点击高亮按键，选择动作或录制快捷键。选好后自动保存到本地，旋钮按下也能单独设置。" },
  { id:"sync", page:"keys", title:"把修改带到键盘上",
    text:"点击这里将当前预设写入键盘。带圆点的按键还没同步，不想保留这些修改时，点按键布局上方的「取消修改」。" },
  { id:"profiles", page:"keys", title:"为不同场景切换预设",
    text:"从这里选择五套预设，连接时键盘也会切换。到「配置文件」可以重命名，或一次同步全部预设。",
    hint:"在键盘上按 Fn + KEY1 / 2 / 3 切到 P1～P3，Fn + KEY7 / 6 切到 P4 / P5。" },
  { id:"oled", page:"oled", title:"选择小屏幕上的内容",
    text:"试试时钟、电脑性能或 Coding 状态。连接时，选择显示内容会立即同步到键盘。",
    hint:"像素画要点「保存到键盘」才能在重启后保留。保存 GIF 动画需要 USB 连接。" },
  { id:"rgb", page:"rgb", title:"让灯光跟着按键变化",
    text:"在这里选择「按键渐隐」，按下对应按键时灯光亮起，再缓慢熄灭。也可以选择常亮或关闭灯光。",
    hint:"灯效、颜色和亮度会自动保存。连接时修改会直接生效，不用点顶部的同步按钮。" },
  { id:"startup", page:"settings", title:"启动与后台",
    text:"同时开启「开机时启动」和「启动时隐藏主窗口」，登录 Windows 后就能在后台运行。",
    hint:"开启最小化到托盘后，点 × 仍保留连接。要彻底退出，右键托盘图标选择「退出」。" },
  { id:"auto-connect", page:"settings", title:"让小键盘自动重连",
    text:"开启自动连接后，软件会先尝试 USB，再尝试蓝牙。键盘还在休眠时，软件会按你选择的间隔重试。",
    hint:"键盘刚唤醒？点击「立即尝试」就不用等下一轮。手动断开后，自动重连会暂停。" },
  { id:"updates", page:"settings", title:"更新 VicoDeck",
    text:"发现新版本时，点击左侧「设置」旁的 NEW 查看详情。也可以在这里手动检查、下载和重启安装。",
    hint:"这里只更新电脑上的软件。要更新小键盘，请使用左侧的「固件升级」。" },
  { id:"finish" }
];

// 导航是当前步骤的前置动作，不单独计数。恢复进度、返回上一步也遵循同一规则。
const navigation = {
  keys: { label:"按键配置", text:"从这里开始连接小键盘，了解按键布局和预设。" },
  oled: { label:"OLED 显示", text:"接下来，看看如何为小键盘的屏幕选择显示内容。" },
  rgb: { label:"RGB 灯光", text:"接下来，看看如何选择灯效、调整亮度和颜色。" },
  settings: { label:"设置", text:"在这里管理开机启动、后台运行、自动连接和软件更新。" }
};

export function navigationFor(step, page) {
  if (!step?.page || step.page === page) return null;
  return navigation[step.page];
}

export function activeStep(progress) {
  if (progress?.version !== 1 || progress.state !== "active") return null;
  return steps.find(step => step.id === progress.step) || steps[0];
}

// 优先把卡片放在目标旁边；顶部工具栏的引导则放在下方。
export function placeCard(rect, card, width, height) {
  const gap = 20;
  const clamp = (v, min, max) => Math.max(min, Math.min(v, max));
  const right = rect.right + gap;
  const left = rect.left - card.width - gap;
  const below = rect.bottom + gap;
  const above = rect.top - card.height - gap;
  let x = (rect.left + rect.right - card.width) / 2;
  let y = (rect.top + rect.bottom - card.height) / 2;
  if (rect.top < 64 && below + card.height <= height - gap) y = below;
  else if (left >= gap) x = left;
  else if (right + card.width <= width - gap) x = right;
  else {
    // 当两侧余量都不足时，优先使用空间更大的一侧，避免卡片压住整组开关。
    const roomBelow = height - rect.bottom;
    const roomAbove = rect.top - 52;
    y = below + card.height <= height - gap || roomBelow > roomAbove ? below : above;
  }
  return {
    left:clamp(x, gap, width - card.width - gap),
    top:clamp(y, 52, height - card.height - gap)
  };
}
