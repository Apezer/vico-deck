import assert from "node:assert/strict";
import { VOICE_PACKET, VoiceTransferReceiver, buildVoicePacket, encodePcm16Wav, voiceCrc32 } from "../src/voice-protocol.js";

const uint32 = value => [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255];
const pcm = Uint8Array.from({ length:128 }, (_, index) => index);
const crc = voiceCrc32(pcm);
const events = [];
const receiver = new VoiceTransferReceiver(event => events.push(event));

receiver.accept(buildVoicePacket(VOICE_PACKET.RECORDING_STARTED, 7, [0x80, 0x3e, 20, 0]));
for (let offset = 0; offset < 69; offset += 23) {
  receiver.accept(buildVoicePacket(VOICE_PACKET.AUDIO_CHUNK, 7, [...uint32(offset), ...pcm.slice(offset, offset + 23)]));
}
receiver.accept(buildVoicePacket(VOICE_PACKET.RECORDING_STOPPED, 7, [...uint32(pcm.length), ...uint32(crc), 0x80, 0x3e]));
for (let offset = 69; offset < pcm.length; offset += 23) {
  receiver.accept(buildVoicePacket(VOICE_PACKET.AUDIO_CHUNK, 7, [...uint32(offset), ...pcm.slice(offset, offset + 23)]));
}
receiver.accept(buildVoicePacket(VOICE_PACKET.TRANSFER_END, 7, [...uint32(pcm.length), ...uint32(crc)]));

assert.equal(events[0].type, "recording");
assert.equal(events.filter(event => event.justStopped).length, 1);
assert.equal(events.at(-1).type, "complete");
assert.equal(events.at(-1).sampleRate, 16000);
assert.deepEqual(events.at(-1).wavBytes.slice(44), pcm);
assert.equal(new TextDecoder().decode(events.at(-1).wavBytes.slice(0, 4)), "RIFF");
assert.equal(encodePcm16Wav(pcm, 16000).length, 172);

const errors = [];
const broken = new VoiceTransferReceiver(event => errors.push(event));
broken.accept(buildVoicePacket(VOICE_PACKET.RECORDING_STARTED, 3, [0x80, 0x3e, 20, 0]));
broken.accept(buildVoicePacket(VOICE_PACKET.AUDIO_CHUNK, 3, [...uint32(2), 1, 2]));
assert.equal(errors.at(-1).type, "error");

const memoryErrors = [];
const memoryFailure = new VoiceTransferReceiver(event => memoryErrors.push(event));
memoryFailure.accept(buildVoicePacket(VOICE_PACKET.ERROR, 4, [4]));
assert.match(memoryErrors.at(-1).message, /PSRAM/);

console.log("Voice protocol passed: recording, chunks, CRC32 and WAV encoding");

// 用与固件相同的定点 libopus 1.5.2 参数编码 320 个零样本，按最小 MTU 拆包。
const frame = [0x4b, 0x41, 0x1e, 0x0b, 0xe4, 0x55, 0xbf, 0x14, 0x98, 0x7c, ...Array(30).fill(0)];
const wire = [...frame, ...frame];
function receiveOpus(checksum = voiceCrc32(wire), samples = 480) {
  const send = (type, body) => receiver.accept(buildVoicePacket(type, 8, body));
  send(1, [0x80, 0x3e, 15, 1, 9, 104, 0]);
  assert.equal(events.at(-1).codec, "opus");
  const meta = [...uint32(wire.length), ...uint32(checksum)];
  for (let i = 0; i < wire.length; i += 11) {
    if (i === 44) {
      send(2, [...meta, 0x80, 0x3e, ...uint32(samples)]);
      if (events.at(-1).type === "error") return;
      assert.equal(events.at(-1).remaining, 36);
    }
    send(3, [...uint32(i), ...wire.slice(i, i + 11)]);
  }
  send(4, meta);
}
receiveOpus(0);
assert.match(events.at(-1).message, /校验/);
receiveOpus(undefined, 700);
assert.match(events.at(-1).message, /元数据/);
receiveOpus();
receiver.reset();
receiveOpus();
for (let n = 0; n < 200 && events.at(-1).type === "transfer"; n++) {
  await new Promise(resolve => setTimeout(resolve, 10));
}
const decoded = events.filter(event => event.type === "complete" && event.sessionId === 8);
assert.equal(decoded.length, 1, events.at(-1).message);
assert.equal(decoded[0].duration, 0.03);
assert.equal(decoded[0].wavBytes.length, 44 + 480 * 2);
console.log("Opus: split frames, CRC, cancellation, delay and padding passed");
