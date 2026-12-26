import { OpusDecoder } from "opus-decoder";

/** 只接收已通过传输校验的完整录音。每段使用独立的解码状态。 */
export async function decodeVoiceOpus(bytes, skip, samples) {
  const decoder = new OpusDecoder({ sampleRate:16000, channels:1 });
  await decoder.ready;
  try {
    const pcm = new Uint8Array(samples * 2);
    const output = new DataView(pcm.buffer);
    for (let offset = 0, base = -skip; offset < bytes.length; offset += 40, base += 320) {
      const frame = decoder.decodeFrame(bytes.subarray(offset, offset + 40));
      if (frame.errors.length || frame.samplesDecoded !== 320 || frame.sampleRate !== 16000) {
        throw new Error("无效的 Opus 帧");
      }
      // 去除编码器前置延迟和末尾补零，保留原始采样长度。
      for (let i = Math.max(0, -base); i < 320 && base + i < samples; ++i) {
        const value = Math.round(frame.channelData[0][i] * 32768);
        output.setInt16((base + i) * 2, Math.max(-32768, Math.min(32767, value)), true);
      }
    }
    return pcm;
  } finally {
    decoder.free();
  }
}
