using System;
using System.IO;
using System.Runtime.InteropServices;

// 仅在 VicoDeck 的蓝牙麦克风测试中启动。输入是 16 kHz、16 位单声道 PCM。
// 无默认设备回退；VB-CABLE 不存在、被禁用或重名时拒绝播放。
internal static class CableSink
{
    private static void Pump(IMMDevice device) {
        var client = AudioEndpoints.Open(device);
        int capacity;
        client.GetBufferSize(out capacity);
        const int samples = 320;
        if (capacity < 3 * samples) throw new InvalidOperationException();
        var sink = AudioEndpoints.Get<IAudioRenderClient>(client);
        var frame = new byte[samples * 2];
        Stream input = Console.OpenStandardInput();
        Console.WriteLine("ready");
        bool started = false;
        for (;;) {
            int offset = 0;
            while (offset < frame.Length) {
                int count = input.Read(frame, offset, frame.Length - offset);
                if (count == 0) return;
                offset += count;
            }
            int padding;
            client.GetCurrentPadding(out padding);
            // 复用 WASAPI 的缓冲区消化 BLE 抖动。首次和耗尽后积攒 60ms；
            // 突发到达时最多保留 120ms，避免把队列积压变成永久延迟。
            if (started && padding == 0) {
                client.Stop();
                client.Reset();
                started = false;
            }
            if (padding + samples > Math.Min(capacity, 6 * samples)) continue;
            IntPtr dest;
            sink.GetBuffer(samples, out dest);
            Marshal.Copy(frame, 0, dest, frame.Length);
            sink.ReleaseBuffer(samples, 0);
            if (!started && padding + samples >= 3 * samples) {
                client.Start();
                started = true;
            }
        }
    }

    public static int Main(string[] args) {
        try {
            var render = AudioEndpoints.Find(0);
            if (render == null) { Console.WriteLine("missing"); return 1; }
            if (AudioEndpoints.Find(1) == null) { Console.WriteLine("output"); return 1; }
            if (args.Length == 1 && args[0] == "--probe") Console.WriteLine("ready");
            else Pump(render);
            return 0;
        } catch (Exception ex) {
            Console.WriteLine(ex.Message == "duplicate" ? "duplicate" : "failed");
            return 2;
        }
    }
}
