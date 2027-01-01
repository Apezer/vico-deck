// 使用系统 .NET Framework 编译独立的 Windows 助手，不需要用户安装 SDK。
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
if (process.platform !== "win32") process.exit(0);
const root = process.env.SystemRoot;
const runtime = path.join(root, "Microsoft.NET/Framework64/v4.0.30319");
const out = path.join(__dirname, "bin");
fs.mkdirSync(out, { recursive:true });
function compile(name, refs = [], shared = []) {
  const target = path.join(out, name + ".exe");
  const sources = [name, ...shared].map(file => path.join(__dirname, file + ".cs"));
  if (fs.existsSync(target) && fs.statSync(target).mtimeMs >
      Math.max(...sources.map(file => fs.statSync(file).mtimeMs), fs.statSync(__filename).mtimeMs)) return;
  execFileSync(path.join(runtime, "csc.exe"), [
    "/nologo", "/optimize+", "/platform:x64", "/codepage:65001", "/out:" + target,
    ...refs.map(file => "/r:" + file), ...sources
  ], { stdio:"inherit", windowsHide:true });
}
compile("AudioSpectrum");
for (const name of ["CableSink", "CableTest"]) compile(name, [], ["AudioEndpoints"]);
compile("QQSession", [
  "System.Drawing.dll", "System.Web.Extensions.dll",
  path.join(runtime, "System.Runtime.WindowsRuntime.dll"),
  path.join(root, "Microsoft.NET/assembly/GAC_MSIL/System.Runtime/v4.0_4.0.0.0__b03f5f7f11d50a3a/System.Runtime.dll"),
  ...["Foundation", "Media", "Storage"].map(name => path.join(root, "System32/WinMetadata/Windows." + name + ".winmd"))
]);
