const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const qq = require("./qq-lyrics.cjs");

const MAX_LRC = 512 * 1024;
const isLrc = text => typeof text === "string" && text.length <= MAX_LRC &&
  /\[\d{1,3}:[0-5]?\d(?:[.:]\d{1,3})?\][^\S\r\n]*[^\s\[]/.test(text);

// 与 Light Studio 保持相同的命名规则。只读当前歌曲的候选文件，不遍历音乐库。
function localCandidates(dir, music, track) {
  const clean = value => String(value || "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim().slice(0, 90);
  const title = clean(track.title), artist = clean(track.artist);
  if (!title) return [];
  const names = artist ? [artist + " - " + title, title + " - " + artist, title] : [title];
  const dirs = music ? [dir, path.join(music, "Lyrics"), music] : [dir];
  return dirs.flatMap(root => names.map(name => path.join(root, name + ".lrc")));
}

async function readLocal(file) {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > MAX_LRC * 4) return "";
    const bytes = await fs.readFile(file);
    let text = new TextDecoder(bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : "utf-8").decode(bytes);
    if (text.includes("\ufffd")) text = new TextDecoder("gb18030").decode(bytes);
    return isLrc(text) ? text : "";
  } catch { return ""; }
}

// 助手通过标准输出逐行发送 JSON；关闭页面和拔线后不额外保留采集进程。
function worker(file, receive, fail) {
  let child, retry, watchdog;
  function launch() {
    const proc = child = spawn(file, [], { windowsHide:true, stdio:["pipe", "pipe", "ignore"] });
    proc.stdin.on("error", () => {});
    const monitor = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => proc.kill(), 9000);
    };
    monitor();
    createInterface({ input:proc.stdout }).on("line", line => {
      if (proc !== child) return;
      monitor();
      try { receive(JSON.parse(line)); } catch { fail(); }
    });
    function ended() {
      if (proc !== child) return;
      clearTimeout(watchdog);
      child = null;
      fail();
      retry = setTimeout(launch, 5000);
    }
    proc.once("close", ended);
    proc.once("error", ended);
  }
  launch();
  return {
    write:cmd => child?.stdin.write(cmd + "\n"),
    stop() {
      clearTimeout(retry);
      clearTimeout(watchdog);
      const proc = child;
      child = null;
      if (proc) {
        proc.stdin.end();
        const timer = setTimeout(() => proc.kill(), 1500);
        proc.once("close", () => clearTimeout(timer));
      }
    }
  };
}

// 每首歌只保留一次有效查询，切歌和导入操作使旧请求立即失效。
class Lyrics {
  constructor(dir, publish, provider = qq, music = null) {
    this.dir = dir;
    this.music = music;
    this.publish = publish;
    this.provider = provider;
    this.cache = new Map();
  }
  cancel() {
    clearTimeout(this.timer);
    this.request?.abort();
    this.request = null;
  }
  file(key) {
    return path.join(this.dir, createHash("sha256").update(key).digest("hex") + ".lrc");
  }
  async bind(key, text) {
    if (!key || !isLrc(text)) throw Error("请选择带时间标签的 LRC 文件");
    await fs.mkdir(this.dir, {recursive:true});
    await fs.writeFile(this.file(key), text, "utf8");
  }
  async resolve(track, online, refresh = false, settle = false) {
    this.cancel();
    const { key } = track;
    if (!key) return;
    const ctrl = this.request = new AbortController();
    const done = (origin, text = "") => {
      if (ctrl.signal.aborted) return;
      this.origin = origin;
      this.publish({ key, origin, text });
    };
    done("loading");
    for (const file of [this.file(key), ...localCandidates(this.dir, this.music, track)]) {
      if (ctrl.signal.aborted) return;
      const text = await readLocal(file);
      if (text) return done("local", text);
    }
    if (ctrl.signal.aborted) return;
    if (!online) return done("offline");
    const id = JSON.stringify([key, Math.round(track.duration || 0)]);
    const hit = this.cache.get(id);
    if (!refresh && hit?.expires > Date.now()) return done("qq", hit.text);
    // 切歌时偶尔会继承上一首的时长。匹配不到或网络临时失败时有限重试。
    const retries = [1800, 5000];
    const search = async attempt => {
      if (ctrl.signal.aborted) return;
      let reason = "missing";
      try {
        const text = await this.provider.resolve(track, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (isLrc(text)) {
          if (this.cache.size >= 40) this.cache.delete(this.cache.keys().next().value);
          this.cache.set(id, {text, expires:Date.now() + 3600000});
          return done("qq", text);
        }
      } catch { reason = "network"; }
      if (ctrl.signal.aborted) return;
      if (attempt >= retries.length) return done(reason);
      done("retry");
      this.timer = setTimeout(search, retries[attempt], attempt + 1);
    };
    this.timer = setTimeout(search, refresh ? 0 : settle ? 1700 : 250, 0);
  }
}

function install({ app, ipcMain, window }) {
  const bin = app.isPackaged ? path.join(process.resourcesPath, "music")
    : path.join(__dirname, "../../native/music/bin");
  let session, audio, owner, lyrics, track = {}, online = false;
  const send = data => {
    if (owner && !owner.isDestroyed()) owner.send("music:update", data);
  };
  function onSession(info) {
    const key = info.title ? JSON.stringify([info.title, info.artist, info.album]) : "";
    const changed = key !== track.key;
    const corrected = info.duration > 0 && Math.abs(info.duration - (track.duration || 0)) > 1;
    const inherited = track.key && Math.round(info.duration) === Math.round(track.duration) && info.pos > 2;
    const restarted = track.pos > 2 && info.pos < 2;
    const retryOnStart = restarted && ["retry", "network", "missing"].includes(lyrics.origin);
    track = { ...info, key };
    send({ track });
    if (changed || (online && lyrics.origin !== "local" && (corrected || retryOnStart))) {
      void lyrics.resolve(track, online, false, changed && (inherited || !info.duration));
    }
  }
  function stop() {
    session?.stop();
    audio?.stop();
    lyrics?.cancel();
    owner?.removeListener("destroyed", stop);
    owner?.removeListener("render-process-gone", stop);
    session = audio = owner = null;
    track = {};
  }
  app.on("before-quit", stop);
  ipcMain.on("music:watch", ({sender}, options) => {
    if (sender !== window()?.webContents) return;
    if (!options?.active) return stop();
    if (owner !== sender) {
      stop();
      owner = sender;
      owner.once("destroyed", stop);
      owner.once("render-process-gone", stop);
      lyrics = new Lyrics(path.join(app.getPath("userData"), "Lyrics"), result => send({ lyrics:result }),
        qq, app.getPath("music"));
      session = worker(path.join(bin, "QQSession.exe"), onSession, () => onSession({error:true}));
    }
    if (online !== Boolean(options.online)) {
      online = Boolean(options.online);
      void lyrics.resolve(track, online);
    }
    if (options.spectrum && !audio) {
      audio = worker(path.join(bin, "AudioSpectrum.exe"), spectrum => send({spectrum}),
        () => send({spectrum:{error:true}}));
    } else if (!options.spectrum && audio) {
      audio.stop();
      audio = null;
    }
  });
  ipcMain.on("music:control", ({sender}, action) => {
    if (owner !== sender || !track.key) return;
    if (action === "refresh") void lyrics.resolve(track, online, true);
    if (["toggle", "next", "previous"].includes(action)) session.write(action);
  });
  ipcMain.handle("music:import", async ({sender}, key, text) => {
    if (owner !== sender || !key || key !== track.key) throw Error("歌曲已切换，请重新选择");
    await lyrics.bind(key, text);
    if (track.key === key) await lyrics.resolve(track, online);
  });
}

module.exports = { install, Lyrics };
