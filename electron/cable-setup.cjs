const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");

// 只允许 VB-Audio 官网的原版 Pack46。更新时需一并复核地址、字节数、摘要和签名。
const URL = "https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip";
const SIZE = 1324680;
const SHA256 = "bc44e8974191a5a2427d6c979e2dab08dbb09925f3f435dfa2f0ba3e45b6eb90";
const INSTALLER = "VBCABLE_Setup_x64.exe";
const messages = {
  unsupported:"自动准备驱动仅支持 64 位 Windows，请前往 VB-Audio 官网。",
  busy:"正在准备 VB-CABLE，请稍候。",
  cancelled:"已取消准备安装包。",
  timeout:"准备安装包超时，请检查网络或前往 VB-Audio 官网。",
  download:"无法从 VB-Audio 下载驱动，请检查网络或前往官网。",
  integrity:"官方安装包与已验证版本不符，请更新 VicoDeck 或前往官网。",
  extract:"无法解压 VB-CABLE，请检查临时目录权限。",
  signature:"Windows 未能验证安装程序或驱动目录的签名，已停止。",
  open:"无法打开安装目录，请重试或前往官网。",
  failed:"无法准备安装包，请前往 VB-Audio 官网。"
};
const failure = code => ({ ok:false, code, message:messages[code] });

async function download(net, signal) {
  const response = await net.fetch(URL, { signal, redirect:"error", credentials:"omit", cache:"no-store" });
  if (response.status !== 200 || !response.body) throw new Error("download");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    size += chunk.byteLength;
    if (size > SIZE) throw new Error("integrity");
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks);
  if (size !== SIZE || crypto.createHash("sha256").update(data).digest("hex") !== SHA256) {
    throw new Error("integrity");
  }
  return data;
}

// 通过标准输入传递已核验的 ZIP，不让磁盘上的同名文件替换它。
// Pack46 只含目录顶层文件；拒绝子目录、路径分隔符、数据流和重复条目。
const verifyScript = String.raw`
$ErrorActionPreference = "Stop"
$env:PSModulePath = "$PSHOME\Modules"
try {
  Add-Type -AssemblyName System.IO.Compression
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $folder = $env:VICO_CABLE_TEMP
  $bytes = New-Object IO.MemoryStream
  [Console]::OpenStandardInput().CopyTo($bytes)
  $bytes.Position = 0
  $zip = [IO.Compression.ZipArchive]::new($bytes)
  foreach ($item in $zip.Entries) {
    if ($item.FullName -notmatch '^[a-z0-9_-]+\.(cat|exe|ico|inf|sys|txt)$') { exit 1 }
    [IO.Compression.ZipFileExtensions]::ExtractToFile($item, (Join-Path $folder $item.FullName))
  }
  $zip.Dispose()
} catch { exit 1 }
foreach ($file in @("${INSTALLER}", "vbaudio_cable64_win10.cat")) {
  try {
    $signature = Get-AuthenticodeSignature -LiteralPath (Join-Path $folder $file)
    if ($signature.Status -ne "Valid") { exit 2 }
  } catch { exit 2 }
}
exit 0
`;

function unpack(data, folder, signal) {
  return new Promise((resolve, reject) => {
    const powershell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
    const child = execFile(powershell, ["-NoProfile", "-NonInteractive", "-Command", verifyScript], {
      windowsHide:true, signal, env:{ ...process.env, VICO_CABLE_TEMP:folder }
    }, error => {
      if (error) reject(new Error(error.code === 2 ? "signature" : "extract"));
      else resolve();
    });
    child.stdin.on("error", () => reject(new Error("extract")));
    child.stdin.end(data);
  });
}

function install({ app, ipcMain, window, net = require("electron").net, shell = require("electron").shell }) {
  let current;
  const allowed = event => event.sender === window()?.webContents &&
    event.senderFrame === event.sender.mainFrame;
  const stop = () => current?.abort("cancelled");
  app.on("before-quit", stop);
  ipcMain.on("cable:setup-cancel", event => { if (allowed(event)) stop(); });
  ipcMain.handle("cable:setup", async event => {
    if (!allowed(event)) return failure("failed");
    if (process.platform !== "win32" || process.arch !== "x64") return failure("unsupported");
    if (current) return failure("busy");

    const task = current = new AbortController();
    const signal = task.signal;
    const timer = setTimeout(() => task.abort("timeout"), 60000);
    const sender = event.sender;
    sender.once("destroyed", stop);
    sender.once("did-start-loading", stop);
    let folder;
    let stage = "download";
    try {
      const data = await download(net, signal);
      signal.throwIfAborted();
      stage = "extract";
      folder = await fs.mkdtemp(path.join(app.getPath("temp"), "VicoDeck-VBCABLE-"));
      signal.throwIfAborted();
      await unpack(data, folder, signal);
      signal.throwIfAborted();
      // 只打开验证通过的目录；由用户决定是否以管理员身份安装。
      stage = "open";
      if (await shell.openPath(folder)) throw new Error("open");
      return { ok:true, folder, installer:INSTALLER };
    } catch (error) {
      const code = signal.reason || (["integrity", "signature"].includes(error.message) ? error.message : stage);
      // 仅清理本次 mkdtemp 创建、尚未交付的目录。
      if (folder) await fs.rm(folder, { recursive:true, force:true, maxRetries:3 }).catch(() => {});
      return failure(code);
    } finally {
      clearTimeout(timer);
      sender.removeListener("destroyed", stop);
      sender.removeListener("did-start-loading", stop);
      current = null;
    }
  });
  return { stop };
}

module.exports = { install };
