import test from "node:test";
import assert from "node:assert/strict";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {EventEmitter} from "node:events";
import {defaults, normalizeMusicSettings, parseLrc, locate, position, lights, MusicSender, musicPackets, needsLyrics, sungPosition} from "../src/music/music.js";
import {createMusicShortcut, hasMusicShortcut} from "../src/music/music-shortcut.js";
import {contents, frameAt, previewFrame} from "../src/music/display.js";
import {lyricLayout} from "../src/music/lyric-layout.js";
import {calculateCrc32, buildHidReport, parseHidReport} from "../src/twin-protocol.js";
import {getBitmapPixel} from "../src/oled-bitmap.js";
import {Lyrics} from "../electron/music/service.cjs";
import {match} from "../electron/music/qq-lyrics.cjs";

test("总开关默认关闭，兼容旧版两个开关并保留样式和明确关闭的选择", () => {
  assert.deepEqual(normalizeMusicSettings(), defaults);
  assert.equal(needsLyrics(true, defaults), false);
  for (const oled of [false, true]) for (const rgb of [false, true]) {
    assert.deepEqual(normalizeMusicSettings({oled, rgb, palette:"ice", layout:"minimal"}),
      {...defaults, enabled:oled || rgb, palette:"ice"});
  }
  assert.deepEqual(normalizeMusicSettings({enabled:false, oled:true, rgb:true}), defaults);
});

test("快捷键以设备实际生效的 Fn 映射为准", () => {
  const mappings = [{key:8,type:"layer",value:"FN"}];
  assert(hasMusicShortcut({state:"synced",local:{mappings}}));
  assert(hasMusicShortcut({state:"dirty",restoreMappings:mappings}));
  assert(!hasMusicShortcut({state:"dirty",localOnly:true,restoreMappings:mappings}));
  assert(!hasMusicShortcut({state:"synced",local:{mappings:[{key:8,type:"key",value:"A"}]}}));
  assert(!hasMusicShortcut(undefined));
});

test("单独长按 KEY8 两秒只切换一次，组合键、旋钮、忙碌和失联不误触", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  let now = 0, toggles = 0;
  t.mock.method(performance, "now", () => now);
  const shortcut = createMusicShortcut(() => toggles++);
  const tick = ms => { now += ms; t.mock.timers.tick(ms); };
  const input = (mask=128, steps=0, allowed=true) => shortcut.receive({mask,steps},allowed);
  const hold = n => { for(let i=0;i<n;i++) { input(); tick(400); } };
  for (const interrupt of [() => input(144), () => input(128,1), () => input(128,0,false)]) {
    hold(2);
    interrupt();
    hold(6);
    input(0);
  }
  hold(4);
  input(0);
  tick(600);
  input();
  tick(2100);
  input(0);
  assert.equal(toggles,0);
  hold(4);
  input();
  tick(399);
  assert.equal(toggles,0);
  tick(1);
  hold(6);
  assert.equal(toggles,1);
  input(0);
  hold(5);
  assert.equal(toggles,2);
});

test("LRC 多标签、逐字标记、偏移和拖动", () => {
  const rows = parseLrc("[offset:300]\n[00:08.30]测试二\n[00:03.3][00:12:300]<00:03.30>测试一\n[00:16.3]");
  assert.deepEqual(rows.map(r=>r.at), [3,8,12,16]);
  assert.equal(locate(rows,2).current, undefined);
  assert.equal(locate(rows,12).current.body, "测试一");
  assert.equal(locate(rows,16).current.body, "");
  assert.equal(locate(rows,8).next.at,12);
  assert.equal(contents({},rows,7.8,{...defaults,offset:250}).body,"测试二");
  assert.equal(contents({},[],2,defaults).layout,"player");
  const track = {status:"Playing", pos:2, received:300, duration:10, rate:2};
  assert.equal(position(track,800),3);
  assert.equal(position(track,9800),10);
  assert.equal(position({...track,status:"Paused"},9800),2);
});

test("不再按固定字数截断当前句，下一句始终对应正确", () => {
  const rows = [{at:0, body:"一".repeat(16)+"二"},{at:4,body:"三"}];
  assert.equal(contents({},rows,1,defaults).body,rows[0].body);
  assert.equal(contents({},rows,2,defaults).body,rows[0].body);
  assert.equal(contents({},rows,2,defaults).next,"三");
});

test("歌词换行依据字形宽度，优先保留标点和完整英文单词", () => {
  const measure = (ch,size) => ch.charCodeAt(0) > 127 ? size : size / 2;
  const lyricLines = (text, measure) => {
    const {chars, pages} = lyricLayout(text, "adaptive", measure);
    return pages.flat().map(({start,end}) => chars.slice(start,end).join(""));
  };
  assert.deepEqual(lyricLines("短句居中", measure), ["短句居中"]);
  assert.deepEqual(lyricLines("七个汉字一整行", measure), ["七个汉字一整行"]);
  assert.deepEqual(lyricLines("晚风吹过小巷，点亮城市的夜", measure), ["晚风吹过小巷，","点亮城市的夜"]);
  assert.deepEqual(lyricLines("Vico keyboard preview", measure), ["Vico keyboard","preview"]);
});

test("自适应字体、三行长句与跨页：不截字，不侵占频谱", () => {
  const plan = (n, layout="adaptive") => lyricLayout("字".repeat(n), layout, (_,size) => size);
  assert.equal(plan(14).size,16);
  assert.equal(plan(15).size,14);
  assert.equal(plan(24).size,14);
  assert.equal(plan(25).size,12);
  assert.deepEqual(plan(30).pages.map(p=>p.length),[3]);
  assert.deepEqual(plan(31).pages.map(p=>p.length),[2,2]);
  for (const layout of ["spectrum","adaptive","lyrics"]) {
    const {pages} = plan(73, layout);
    assert(pages.every(p=>p.length <= (layout==="spectrum" ? 2 : 3)));
    assert(pages.flat().every(line=>line.x>=4 && line.stops.at(-1)<=120));
    assert.equal(pages.flat().reduce((n,l)=>n+l.end-l.start,0),73);
  }
});

test("跟随字标插值，支持重复标签、偏移、回拖和普通 LRC", () => {
  const rows = parseLrc("[offset:500]\n[00:01.50][00:11.50]  <00:01.50>甲<00:02.50>乙丙<00:06.50>\n[00:21.50]终");
  assert.deepEqual(rows[0].words,[{at:1,n:0},{at:2,n:1},{at:6,n:3}]);
  assert.equal(sungPosition(rows[0],rows[1],4),2);
  assert.equal(sungPosition(rows[1],rows[2],15),2.5);
  assert.equal(sungPosition(rows[1],rows[2],17),3);
  assert.equal(sungPosition(rows[1],rows[2],11.5),.5);
  assert.equal(sungPosition(rows[2],null,21,25),0);
  assert.equal(sungPosition(rows[2],null,22.875,25),.5);
  assert.equal(sungPosition(rows[2],null,25,25),1);
});

test("白底黑字从左向右推进、暂停复用位图，关闭与回拖不会残留反色", () => {
  const page = start => ({bitmap:new Uint8Array(1024),
    lines:[{x:8,top:0,bottom:12,start,end:start+2,stops:[0,12,18]}]});
  const pages = [page(0),page(2)];
  pages[0].bitmap[1] = 0x80;
  const half = frameAt(pages,.5);
  assert(!getBitmapPixel(half,8,0));
  assert(getBitmapPixel(half,13,0));
  assert(!getBitmapPixel(half,14,0));
  assert(!getBitmapPixel(half,9,12));
  assert.equal(frameAt(pages,.5),half);
  assert.equal(frameAt(pages,2),pages[1].bitmap);
  assert.equal(frameAt(pages,3,false),pages[1].bitmap);
  assert.equal(frameAt(pages,0),pages[0].bitmap);
  assert(getBitmapPixel(pages[0].bitmap,8,0));
});

test("歌曲匹配考虑歌手、曲名、时长，排除同名翻唱", () => {
  const track={title:"测试",artist:"Vico",duration:120};
  const song={songname:"测试",singer:[{name:"Vico"}],interval:119,songmid:"AB"};
  assert.equal(match(track,[{...song,interval:160}]),null);
  assert.equal(match(track,[{...song,singer:[{name:"Other"}]}]),null);
  assert.equal(match(track,[song]),"AB");
});

test("频谱叠加歌词，前奏退回歌名，切到后台不取消匹配", () => {
  const config={...defaults,layout:"spectrum",enabled:true};
  const track={title:"测试曲",duration:20};
  const rows=parseLrc("[0:2]\r[00:02]第一行\r[00:04]第二行");
  assert.equal(needsLyrics(false,config),true);
  assert.equal(needsLyrics(false,{...config,spectrumLyrics:false}),false);
  assert.equal(needsLyrics(true,{...config,layout:"player"}),true);
  assert.deepEqual(contents(track,rows,1,config),{layout:"spectrum",title:track.title});
  assert.equal(contents(track,rows,3,config).body,"第一行");
  assert.equal(contents(track,rows,4,config).body,"第二行");
  assert.equal(contents(track,rows,4,{...config,spectrumLyrics:false}).body,undefined);
});

test("无需手动导入即可按文件名找到本地 LRC，不发起联网请求",async t=>{
  const fs=await import("node:fs/promises");
  const root=await fs.mkdtemp(join(tmpdir(),"vico-music-"));
  const folder=join(root,"Lyrics");
  const file=join(folder,"Vico - 测试.lrc");
  await fs.mkdir(folder);
  t.after(async()=>{await fs.unlink(file);await fs.rmdir(folder);await fs.rmdir(root);});
  await fs.writeFile(file,"\ufeff[00:01.00]本地测试","utf16le");
  const events=[];
  const resolver=new Lyrics(join(root,"bindings"),e=>events.push(e),{resolve:()=>assert.fail()},root);
  await resolver.resolve({key:"A",artist:"Vico",title:"测试"},true);
  assert.equal(events.at(-1).origin,"local");
  assert.equal(parseLrc(events.at(-1).text)[0].body,"本地测试");
});

test("换歌后临时匹配失败会重试，命中后复用缓存",async t=>{
  const events=new EventEmitter();
  const result=[];
  let attempts=0;
  const resolver=new Lyrics(join(tmpdir(),"vico-missing-fixture"),e=>{
    result.push(e.origin);
    if (e.origin==="qq") events.emit("matched");
  },{resolve:async()=>++attempts===1 ? "" : "[00:00]测试"});
  t.after(()=>resolver.cancel());
  const ready=once(events,"matched",{signal:AbortSignal.timeout(4500)});
  await resolver.resolve({key:"test"},true,true);
  await ready;
  await resolver.resolve({key:"test"},true);
  assert.deepEqual(result,["loading","retry","qq","loading","qq"]);
  assert.equal(attempts,2);
});

test("切歌立即取消旧查询，关闭联网不触发 provider", async () => {
  const events=new EventEmitter();
  const calls=[];
  const provider={resolve(track, signal) {
    const call={signal};
    calls.push(call);
    events.emit("call");
    return new Promise(done=>{call.done=done;});
  }};
  const list=[];
  const resolver=new Lyrics(join(tmpdir(),"vico-missing-fixture"),result=>list.push(result),provider);
  const call=once(events,"call");
  await resolver.resolve({key:"A"},true,true);
  await call;
  await resolver.resolve({key:"B"},false);
  calls[0].done("[00:00.0]测试");
  await Promise.resolve();
  assert.equal(calls.length,1);
  assert(calls[0].signal.aborted);
  assert.equal(list.at(-1).origin,"offline");
  assert.equal(list.at(-1).key,"B");
  await assert.rejects(resolver.bind("B","无时间戳"));
});

test("19 分片、CRC、进度条、灯光与频谱布局一致", () => {
  const bitmap = Uint8Array.from({length:1024},(_,i)=>i%251);
  const audio=lights({bands:[1,0,0,0,0,0,0,0]},defaults);
  assert(audio.rgb.slice(9,12).some(v=>v)); // KEY4
  assert(!audio.rgb.slice(0,9).some(v=>v));
  const packets=musicPackets({...audio,bitmap,progress:76,spectrum:true},true);
  assert.equal(packets.length,20);
  const rx=new Uint8Array(1024);
  for (const [cmd,data] of packets.slice(0,-1)) {
    assert.equal(cmd,0x42);
    const {payload}=parseHidReport(buildHidReport(cmd,data));
    const header=new DataView(payload.buffer);
    assert.equal(header.getUint32(0,true), calculateCrc32(bitmap));
    rx.set(payload.slice(6), header.getUint16(4,true));
  }
  assert.deepEqual(rx,bitmap);
  const [cmd,tick]=packets.at(-1);
  assert.equal(cmd,0x43);
  assert.equal(tick.length,38);
  assert.equal(tick[0],7);
  assert.equal(tick[1],76);
  assert.deepEqual([...tick.slice(6,30)],audio.rgb);
  assert.deepEqual([...tick.slice(30)],audio.bands);
  const preview=previewFrame(new Uint8Array(1024),76,audio.bands);
  assert(getBitmapPixel(preview,75,63));
  assert(!getBitmapPixel(preview,76,63));
  assert(getBitmapPixel(preview,2,25));
  assert(!getBitmapPixel(preview,2,24));
});

test("关闭总开关中止在途帧，只发送一次 OLED 和 RGB 共同退出的指令",async()=>{
  const writes=[];
  const usb={device:{},connectedStatus:{musicUsb:true},async writeMusic(p,current){
    writes.push({p,current});
    return true;
  }};
  const sender=new MusicSender();
  const frame={bitmap:new Uint8Array(1024),rgb:new Uint8Array(24)};
  const pending=sender.update(usb,frame,0);
  assert.equal(writes[0].p.at(-1)[1][0],3);
  await sender.release(usb,false);
  await pending;
  await sender.release(usb,false);
  assert.equal(writes[0].current(),false);
  assert.equal(writes.length,2);
  assert.deepEqual(writes[1].p,[[0x43,new Uint8Array(38)]]);
});

test("旧固件不发送、慢写不排队、静态帧限频、恢复与重连",async()=>{
  const packets=[];
  const usb={device:{},connectedStatus:{},async writeMusic(p){packets.push(p);return true;}};
  const sender=new MusicSender();
  const frame={bitmap:new Uint8Array(1024),progress:5};
  await sender.update(usb,frame,0);
  assert.equal(packets.length,0);
  usb.connectedStatus.musicUsb=true;
  const first=sender.update(usb,frame,1);
  sender.update(usb,frame,2);
  await first;
  await sender.update(usb,frame,500);
  await sender.update(usb,frame,801);
  await sender.update(usb,frame,5100);
  await sender.update(usb,null,5200);
  await sender.update(usb,null,5300);
  assert.deepEqual(packets.map(p=>p.length),[20,1,20,1]);
  assert.equal(packets.at(-1)[0][1][0],0);
  usb.device={};
  await sender.update(usb,frame,5400);
  assert.equal(packets.at(-1).length,20);
});
