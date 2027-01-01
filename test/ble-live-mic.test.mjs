import { test } from "node:test";
import assert from "node:assert/strict";
import { BleLiveMic } from "../src/ble-live-mic.js";
import { buildLiveMicPacket } from "../src/runtime-protocol.js";

function fixture(t, result = "ready", decode) {
  const out = { pcm:[], writes:[], opened:[], closed:[], time:0 };
  const live = out.live = new BleLiveMic({
    cable:{
      start:async id => { out.opened.push(id); return result; },
      stop:id => out.closed.push(id),
      onLost:cb => { out.lost = cb; },
      pcm:(id, frame) => {
        out.pcm.push([id, frame.length]);
        out.lastSamples = new Int16Array(frame.buffer, frame.byteOffset, frame.length / 2);
      }
    },
    decode,
    send:async bytes => { out.writes.push(bytes[3]); return true; },
    onChange:state => { out.state = state; },
    now:() => out.time
  });
  out.receive = (kind, data = 0, id = out.state.id) => {
    const packet = new Uint8Array(kind === 2 ? 47 : 6);
    packet.set([0xa7, 1, kind, id & 255, id >> 8, data & 255]);
    // 20 ms 单声道 SILK 宽带测试帧，走产品使用的 WASM 解码器。
    if (kind === 2) packet.set([data >> 8, 0x48], 6);
    live.receive(packet);
  };
  t.after(() => live.dispose());
  return out;
}

test("控制包与固件的 32 字节小端格式、异或校验一致", () => {
  const bytes = buildLiveMicPacket(1, 0x1234);
  assert.equal(bytes.length, 32);
  assert.deepEqual([...bytes.slice(0, 6)], [0x56, 1, 10, 1, 0x34, 0x12]);
  assert.equal(bytes.reduce((a, b) => a ^ b), 0);
});

test("驱动未就绪不会启动采音", async t => {
  const f = fixture(t, "missing");
  await f.live.start();
  assert.match(f.state.message, /CABLE Input/);
  assert.deepEqual(f.writes, []);
});

test("自动采音等待 GATT 登记完成，手动停止后只在下次连接或重新启用时开启", async t => {
  const f = fixture(t);
  await f.live.syncAutoStart(false, true, true);
  await f.live.syncAutoStart(true, false, true);
  await f.live.syncAutoStart(true, true, false);
  assert.deepEqual(f.writes, []);
  await f.live.syncAutoStart(true, true, true);
  f.receive(1, 1);
  f.receive(2);
  assert.equal(f.state.phase, "live");
  f.live.stop();
  await f.live.syncAutoStart(true, true, false);
  await f.live.syncAutoStart(true, true, true);
  assert.deepEqual(f.writes, [1, 0]);
  f.live.disconnected();
  await f.live.syncAutoStart(true, true, true);
  await f.live.syncAutoStart(true, true, true);
  assert.deepEqual(f.writes, [1, 0, 1]);
  f.live.stop();
  await f.live.syncAutoStart(false, true, true);
  await f.live.syncAutoStart(true, true, true);
  assert.deepEqual(f.writes, [1, 0, 1, 0, 1]);
});

test("虚拟声卡不可用时不会循环尝试自动采音", async t => {
  const f = fixture(t, "missing");
  await f.live.syncAutoStart(true, true, true);
  await f.live.syncAutoStart(true, true, false);
  await f.live.syncAutoStart(true, true, true);
  assert.equal(f.opened.length, 1);
  assert.equal(f.state.phase, "idle");
  assert.deepEqual(f.writes, []);
});

test("旧固件的待确认通知会关闭会话并提示更新固件", async t => {
  const f = fixture(t);
  await f.live.start();
  const id = f.state.id;
  f.receive(1, 0);
  assert.equal(f.state.phase, "idle");
  assert.match(f.state.message, /固件/);
  assert.match(f.state.message, /更新|升级|烧录/);
  assert.deepEqual(f.closed, [id]);
  assert.deepEqual(f.writes, [1, 0]);
  f.receive(2, 0, id);
  assert.deepEqual(f.pcm, []);
});

test("会话隔离、实时解码、去重、补静音和链路中断", async t => {
  const f = fixture(t);
  await f.live.start();
  const id = f.state.id;
  assert.deepEqual(f.opened, [id]);
  assert.deepEqual(f.writes, [1]);
  assert.equal(f.state.phase, "waiting");
  f.receive(1, 0, id + 1);
  f.receive(1, 1, id + 1);
  f.receive(2);
  assert.equal(f.state.phase, "waiting");
  assert.equal(f.pcm.length, 0);
  f.receive(1, 1);
  assert.equal(f.state.phase, "waiting");
  f.receive(2, 0);
  assert.equal(f.state.phase, "live");
  for (const seq of [1, 1, 3, 2]) f.receive(2, seq);
  assert.deepEqual(f.pcm, Array(4).fill([id, 640]));
  f.time = 1000;
  f.live.tick(f.live.session);
  assert.equal(f.state.lost, 1);
  assert.equal(f.state.received, 3);
  assert.equal(f.state.lossPercent, 25);
  assert.deepEqual(f.writes, [1, 2]);
  f.time = 3000;
  f.live.tick(f.live.session);
  f.receive(2, 4, id);
  assert.equal(f.pcm.length, 4);
  assert.deepEqual(f.closed, [id]);
  assert.deepEqual(f.writes, [1, 2, 0]);
});

test("连续传输超过 15 秒，序号回绕，键盘通知停止", async t => {
  const f = fixture(t);
  await f.live.start();
  f.receive(1, 1);
  f.live.session.next = 65530;
  for (let n = 0; n < 900; n++) {
    f.time = n * 20;
    f.receive(2, (65530 + n) & 65535);
    if (n % 10 === 0) f.live.tick(f.live.session);
  }
  f.time = 18000;
  f.live.tick(f.live.session);
  assert.equal(f.pcm.length, 900);
  assert.equal(f.state.lost, 0);
  assert.equal(f.state.received, 900);
  assert.equal(f.state.seconds, 18);
  assert.equal(f.state.phase, "live");
  f.receive(3);
  assert.equal(f.state.phase, "idle");
  assert.equal(f.closed.length, 1);
});

function samplesDecoder(samples, reset = async () => {}) {
  return async () => ({
    decodeFrame:() => ({ errors:[], samplesDecoded:320, sampleRate:16000, channelData:[samples] }),
    reset,
    free() {}
  });
}

test("语音输入暂停期间仅保留心跳，恢复后沿用会话、声卡和音频序号", async t => {
  let resets = 0;
  const f = fixture(t, "ready", samplesDecoder(new Float32Array(320), async () => { ++resets; }));
  await f.live.start();
  const id = f.state.id;
  f.receive(1, 1);
  f.receive(2, 0);
  f.receive(4, 0);
  assert.equal(f.state.phase, "paused");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(resets, 1);
  for (const time of [1000, 5000]) {
    f.time = time;
    f.live.tick(f.live.session);
    await Promise.resolve();
  }
  f.receive(1, 1, id + 1);
  f.receive(2, 1);
  assert.equal(f.state.phase, "paused");
  assert.equal(f.pcm.length, 1);
  assert.deepEqual(f.writes, [1, 2, 2]);
  assert.deepEqual(f.closed, []);

  f.receive(1, 1);
  assert.notEqual(f.state.phase, "live");
  f.receive(2, 0); // 暂停前最后一帧的重复包
  assert.equal(f.pcm.length, 1);
  f.receive(2, 1);
  assert.equal(f.state.phase, "live");
  assert.equal(f.state.received, 2);
  assert.equal(f.state.lost, 0);
  assert.deepEqual(f.opened, [id]);
  assert.deepEqual(f.pcm, [[id, 640], [id, 640]]);
});

test("暂停时停止，异步重置完成和晚到的恢复通知不会重启会话", async t => {
  let finish, freed = 0;
  const resetting = new Promise(resolve => { finish = resolve; });
  const decoder = await samplesDecoder(new Float32Array(320), () => resetting)();
  decoder.free = () => { ++freed; };
  const f = fixture(t, "ready", async () => decoder);
  await f.live.start();
  const id = f.state.id;
  f.receive(1, 1);
  f.receive(2, 0);
  f.receive(4, 0);
  f.live.stop();
  assert.equal(f.state.phase, "idle");
  assert.equal(freed, 0);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  f.receive(1, 1, id);
  f.receive(2, 1, id);
  assert.equal(freed, 1);
  assert.equal(f.state.phase, "idle");
  assert.deepEqual(f.closed, [id]);
  assert.deepEqual(f.writes, [1, 0]);
  assert.equal(f.pcm.length, 1);
});

test("暂停满 60 秒即过期，先于定时器到达的恢复通知也不能续期", async t => {
  const f = fixture(t, "ready", samplesDecoder(new Float32Array(320)));
  await f.live.start();
  const id = f.state.id;
  f.receive(1, 1);
  f.receive(2, 0);
  f.time = 500;
  f.receive(4, 0);
  await new Promise(resolve => setImmediate(resolve));
  f.time = 60499;
  f.live.tick(f.live.session);
  assert.equal(f.state.phase, "paused");
  f.time = 60500;
  f.receive(1, 1, id);
  f.receive(2, 1, id);
  assert.equal(f.state.phase, "idle");
  assert.deepEqual(f.closed, [id]);
  assert.deepEqual(f.writes, [1, 2, 0]);
  assert.equal(f.pcm.length, 1);
});

test("实时增益使用分贝换算，限幅后不反转，电平显示应用增益后的峰值", async t => {
  const samples = new Float32Array(320).fill(0.25);
  samples[319] = -0.25;
  const f = fixture(t, "ready", samplesDecoder(samples));
  await f.live.start();
  f.receive(1, 1);
  f.receive(2);
  assert.equal(f.state.gainDb, 0);
  assert.equal(f.lastSamples[0], 8192);
  assert.equal(f.lastSamples[319], -8192);
  assert.ok(Math.abs(f.state.peakDb + 12.0412) < 0.001);
  assert.ok(Math.abs(f.state.level - 0.7993) < 0.001);
  assert.equal(f.state.clipped, false);

  assert.equal(f.live.setGainDb(30), 18);
  f.receive(2, 1);
  assert.ok(f.lastSamples[0] > 8192 && f.lastSamples[0] < 9000);
  assert.equal(f.lastSamples[318], 32767);
  assert.equal(f.lastSamples[319], -32768);
  f.live.tick(f.live.session);
  assert.equal(f.state.peakDb, 0);
  assert.equal(f.state.level, 1);
  assert.equal(f.state.clipped, true);

  assert.equal(f.live.setGainDb(-99), -12);
  f.receive(2, 2);
  f.live.tick(f.live.session);
  f.receive(2, 3);
  f.live.tick(f.live.session);
  assert.equal(f.lastSamples[0], 2058);
  assert.ok(Math.abs(f.state.peakDb + 24.0412) < 0.001);
  assert.equal(f.state.clipped, false);
  assert.equal(f.live.setGainDb(NaN), 0);

  samples.fill(0);
  f.receive(2, 4);
  f.live.tick(f.live.session);
  assert.equal(f.state.peakDb, -96);
  assert.equal(f.state.level, 0);
  f.live.stop();
  assert.equal(f.state.received, 0);
  assert.equal(f.state.lossPercent, 0);
});

test("初始化超时不会发送开启或心跳命令，延迟完成的解码器会释放", async t => {
  let finish, freed = false;
  const decoder = new Promise(resolve => { finish = resolve; });
  const f = fixture(t, "ready", () => decoder);
  const starting = f.live.start();
  await Promise.resolve();
  f.time = 1100;
  f.live.tick(f.live.session);
  f.time = 8000;
  f.live.tick(f.live.session);
  finish({ free:() => { freed = true; } });
  await starting;
  assert.ok(freed);
  assert.equal(f.state.phase, "idle");
  assert.match(f.state.message, /初始化超时/);
  assert.deepEqual(f.writes, []);
});

test("蓝牙音频长时间中断，晚到的通知不能恢复过期会话", async t => {
  const f = fixture(t, "ready", samplesDecoder(new Float32Array(320)));
  await f.live.start();
  f.receive(1, 1);
  f.receive(2);
  f.time = 3100;
  f.receive(2, 1);
  assert.equal(f.state.phase, "idle");
  assert.deepEqual(f.writes, [1, 0]);
  assert.equal(f.pcm.length, 1);
});

test("旧固件、配对失败、取消、断连、虚拟声卡丢失均释放会话", async t => {
  const f = fixture(t);
  await f.live.start();
  f.time = 4100;
  f.live.tick(f.live.session);
  assert.match(f.state.message, /固件/);
  await f.live.start();
  f.receive(3, 2);
  assert.match(f.state.message, /配对/);
  await f.live.start();
  f.live.stop();
  await f.live.start();
  f.live.disconnected();
  await f.live.start();
  f.lost(f.state.id);
  assert.equal(f.closed.length, 5);
  assert.equal(f.state.phase, "idle");
  assert.match(f.state.message, /VB-CABLE/);
});
