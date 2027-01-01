using System;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// 测试直接从 Windows 录音端点读取。原始音频不离开子进程，进程只报告音量和结果。
internal static class CableTest
{
    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioCaptureClient {
        [PreserveSig] int GetBuffer(out IntPtr data, out int frames, out uint flags, IntPtr time, IntPtr qpc);
        void ReleaseBuffer(int frames);
        void GetNextPacketSize(out int frames);
    }

    // 从实际的 CABLE Output 或 Vico USB 麦克风获取恰好 5 秒的 PCM。
    private static void Capture(IMMDevice device, short[] clip) {
        var client = AudioEndpoints.Open(device);
        var capture = AudioEndpoints.Get<IAudioCaptureClient>(client);
        var clock = Stopwatch.StartNew();
        int offset = 0, peak = 0, level = 0, nextLevel = 1600;
        double sum = 0;
        client.Start();
        try {
            while (offset < clip.Length) {
                if (clock.ElapsedMilliseconds > 8000) throw new TimeoutException();
                int frames;
                capture.GetNextPacketSize(out frames);
                if (frames == 0) { Thread.Sleep(5); continue; }
                IntPtr data;
                uint flags;
                int hr = capture.GetBuffer(out data, out frames, out flags, IntPtr.Zero, IntPtr.Zero);
                if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                if (frames == 0) continue;
                int count = Math.Min(frames, clip.Length - offset);
                try {
                    // AUDCLNT_BUFFERFLAGS_SILENT 时驱动可不给指针，对应的 clip 初值即静音。
                    if ((flags & 2) == 0) Marshal.Copy(data, clip, offset, count);
                } finally { capture.ReleaseBuffer(frames); }
                for (int i = 0; i < count; ++i) {
                    int sample = Math.Abs((int)clip[offset++]);
                    level = Math.Max(level, sample);
                    peak = Math.Max(peak, sample);
                    sum += sample * sample;
                }
                if (offset >= nextLevel) {
                    Console.WriteLine("level {0}", level / 32768.0);
                    level = 0;
                    nextLevel += 1600;
                }
            }
        } finally {
            client.Stop();
            Marshal.ReleaseComObject(capture);
            Marshal.ReleaseComObject(client);
        }
        Console.WriteLine("recorded {0} {1}", peak / 32768.0, Math.Sqrt(sum / clip.Length) / 32768.0);
    }

    private static void Play(IMMDevice device, short[] clip) {
        var client = AudioEndpoints.Open(device);
        var sink = AudioEndpoints.Get<IAudioRenderClient>(client);
        int capacity;
        client.GetBufferSize(out capacity);
        var clock = Stopwatch.StartNew();
        int offset = 0;
        try {
            while (true) {
                if (clock.ElapsedMilliseconds > 8000) throw new TimeoutException();
                int padding;
                client.GetCurrentPadding(out padding);
                if (offset == clip.Length && padding == 0) break;
                int count = Math.Min(capacity - padding, clip.Length - offset);
                if (count <= 0) { Thread.Sleep(5); continue; }
                IntPtr dest;
                sink.GetBuffer(count, out dest);
                Marshal.Copy(clip, offset, dest, count);
                sink.ReleaseBuffer(count, 0);
                if (offset == 0) client.Start();
                offset += count;
            }
        } finally { client.Stop(); }
    }

    public static int Main(string[] args) {
        Thread.CurrentThread.CurrentCulture = CultureInfo.InvariantCulture;
        Console.OutputEncoding = new UTF8Encoding(false);
        try {
            if (args.Length == 1 && args[0] == "--outputs") {
                foreach (var endpoint in AudioEndpoints.Speakers())
                    Console.WriteLine("{0}\t{1}", endpoint.Id, endpoint.Name.Replace('\n',' ').Replace('\r',' ').Replace('\t',' '));
                return 0;
            }
            if (args.Length != 2 || args[0] != "--record" || (args[1] != "usb" && args[1] != "ble")) return 1;
            var input = AudioEndpoints.Find(1, args[1] == "usb");
            if (input == null) { Console.WriteLine("error missing"); return 1; }
            var clip = new short[5 * 16000];
            Capture(input, clip);

            // 只有用户另行点击回放后才会收到设备 ID。回放时重新枚举，严禁默认设备回退。
            string id = Console.ReadLine();
            if (id == null) return 0;
            foreach (var endpoint in AudioEndpoints.Speakers()) {
                if (id != endpoint.Id) continue;
                Play(endpoint.Device, clip);
                Console.WriteLine("played");
                return 0;
            }
            Console.WriteLine("error output");
        } catch (Exception ex) {
            Console.WriteLine("error " + (ex.Message == "duplicate" ? "duplicate" :
                ex is TimeoutException ? "timeout" : ex.HResult == unchecked((int)0x80070005) ? "permission" : "failed"));
        }
        return 1;
    }
}
