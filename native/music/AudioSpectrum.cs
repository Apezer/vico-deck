using System;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// 复用 Light Studio 的 WASAPI 回环分析器，只输出八段能量和节拍，不传输或保存音频。
internal static class AudioSpectrum
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumerator {}

    // Vtable slots before the methods we need must be retained in native order.
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        void EnumAudioEndpoints();
        void GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        void Activate(ref Guid iid, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object service);
        void OpenPropertyStore();
        void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioClient
    {
        void Initialize(int shareMode, uint flags, long duration, long period, IntPtr format, IntPtr session);
        void GetBufferSize();
        void GetStreamLatency();
        void GetCurrentPadding();
        void IsFormatSupported();
        void GetMixFormat(out IntPtr format);
        void GetDevicePeriod();
        void Start();
        void Stop();
        void Reset();
        void SetEventHandle();
        void GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out int frames, out uint flags, IntPtr deviceTime, IntPtr qpcTime);
        void ReleaseBuffer(int frames);
        void GetNextPacketSize(out int frames);
    }

    private static readonly ManualResetEvent Quit = new ManualResetEvent(false);

    private static bool Changed(IMMDeviceEnumerator devices, string originalId)
    {
        IMMDevice device;
        devices.GetDefaultAudioEndpoint(0, 0, out device);
        try
        {
            string id;
            device.GetId(out id);
            return id != originalId;
        }
        finally { Marshal.ReleaseComObject(device); }
    }

    private static void Capture()
    {
        var devices = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        IMMDevice device = null;
        IAudioClient client = null;
        IAudioCaptureClient capture = null;
        bool started = false;
        try
        {
            devices.GetDefaultAudioEndpoint(0, 0, out device); // eRender, eConsole
            string id;
            device.GetId(out id);
            Guid iid = typeof(IAudioClient).GUID;
            object service;
            device.Activate(ref iid, 23, IntPtr.Zero, out service);
            client = (IAudioClient)service;
            IntPtr format;
            client.GetMixFormat(out format);
            Analyzer analyzer;
            try
            {
                analyzer = new Analyzer(format);
                // Shared loopback, 200ms buffer leaves room for occasional scheduling delays.
                client.Initialize(0, 0x20000, 2000000, 0, format, IntPtr.Zero);
            }
            finally { Marshal.FreeCoTaskMem(format); }
            iid = typeof(IAudioCaptureClient).GUID;
            client.GetService(ref iid, out service);
            capture = (IAudioCaptureClient)service;
            client.Start();
            started = true;
            var clock = Stopwatch.StartNew();
            long deadline = 40, checkAt = 1500;
            int silentTicks = 0;
            while (!Quit.WaitOne((int)Math.Max(0L, deadline - clock.ElapsedMilliseconds)))
            {
                long now = clock.ElapsedMilliseconds;
                deadline = Math.Max(deadline + 40, now + 1);
                if (now >= checkAt)
                {
                    if (Changed(devices, id)) return;
                    checkAt = now + 1500;
                }
                int count;
                bool signal = false;
                capture.GetNextPacketSize(out count);
                while (count > 0)
                {
                    IntPtr data;
                    uint flags;
                    int hr = capture.GetBuffer(out data, out count, out flags, IntPtr.Zero, IntPtr.Zero);
                    if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                    if (count == 0) break;
                    try
                    {
                        signal |= analyzer.Append((flags & 2) != 0 ? IntPtr.Zero : data, count);
                    }
                    finally { capture.ReleaseBuffer(count); }
                    capture.GetNextPacketSize(out count);
                }
                // An idle Windows mixer may produce no packets at all.
                if (signal && analyzer.Analyze(now))
                {
                    Console.WriteLine(analyzer.Frame());
                    silentTicks = 0;
                }
                else
                {
                    if (silentTicks == 0) analyzer.Clear();
                    if (silentTicks < 25 || silentTicks % 5 == 0)
                        Console.WriteLine("{\"bands\":[0,0,0,0,0,0,0,0],\"level\":0,\"beat\":0,\"high\":0}");
                    silentTicks++;
                }
            }
        }
        finally
        {
            if (started) try { client.Stop(); } catch (COMException) {}
            if (capture != null) Marshal.ReleaseComObject(capture);
            if (client != null) Marshal.ReleaseComObject(client);
            if (device != null) Marshal.ReleaseComObject(device);
            Marshal.ReleaseComObject(devices);
        }
    }

    private static void Main()
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        Thread.CurrentThread.CurrentCulture = CultureInfo.InvariantCulture;
        new Thread(delegate() {
            try { Console.ReadLine(); } catch (System.IO.IOException) {}
            Quit.Set();
        }) { IsBackground = true }.Start();
        while (!Quit.WaitOne(0))
        {
            try { Capture(); }
            catch (System.IO.IOException) { break; }
            catch (Exception e)
            {
                Console.WriteLine("{\"error\":\"WASAPI 0x" + e.HResult.ToString("X8") + "\"}");
                Quit.WaitOne(2000);
            }
        }
    }

    internal sealed class Analyzer
    {
        private readonly int n, channels, bytes;
        private readonly bool floating;
        private readonly double[] ring, window, real, imag, cosine, sine;
        private readonly int[] reverse, bandIndex;
        private readonly double[] powers = new double[8], bands = new double[8];
        private readonly StringBuilder json = new StringBuilder(150);
        private float[] floats = new float[0];
        private byte[] pcm = new byte[0];
        private int write;
        private double level, beat, high, bassMean, highMean, lastBass, lastHigh, peak;
        private long lastBeatTime = -1000, lastHighTime = -1000;

        internal Analyzer(IntPtr format)
        {
            int tag = (ushort)Marshal.ReadInt16(format);
            channels = Marshal.ReadInt16(format, 2);
            int rate = Marshal.ReadInt32(format, 4);
            int stride = Marshal.ReadInt16(format, 12);
            int bits = Marshal.ReadInt16(format, 14);
            if (tag == 0xfffe && Marshal.ReadInt16(format, 16) >= 22)
                tag = Marshal.ReadInt32(format, 24); // KSDATAFORMAT_SUBTYPE_PCM or IEEE_FLOAT
            floating = tag == 3 && bits == 32;
            bytes = bits / 8;
            if (channels < 1 || stride != channels * bytes || rate < 8000 || rate > 384000 ||
                (!floating && !(tag == 1 && (bits == 16 || bits == 24 || bits == 32))))
                throw new NotSupportedException("Unsupported endpoint mix format");

            // Roughly 43ms of history, 2048 samples at 44.1/48 kHz.
            n = 512;
            while (n < rate / 32 && n < 16384) n *= 2;
            ring = new double[n]; window = new double[n];
            real = new double[n]; imag = new double[n]; reverse = new int[n];
            cosine = new double[n / 2]; sine = new double[n / 2]; bandIndex = new int[n / 2];
            int[] boundaries = { 85, 180, 420, 1000, 2400, 5000, 9500 };
            for (int i = 0; i < n; i++)
            {
                reverse[i] = (reverse[i / 2] >> 1) | ((i & 1) * (n / 2));
                double a = 2 * Math.PI * i / n;
                window[i] = 0.5 - 0.5 * Math.Cos(a);
                if (i >= n / 2) continue;
                cosine[i] = Math.Cos(a);
                sine[i] = -Math.Sin(a);
                int b = 0;
                while (b < 7 && (double)i * rate / n >= boundaries[b]) b++;
                bandIndex[i] = b;
            }
        }

        internal bool Append(IntPtr data, int frames)
        {
            bool audible = false;
            int samples = frames * channels;
            if (data != IntPtr.Zero)
            {
                if (floating)
                {
                    if (floats.Length < samples) floats = new float[samples];
                    Marshal.Copy(data, floats, 0, samples);
                }
                else
                {
                    if (pcm.Length < samples * bytes) pcm = new byte[samples * bytes];
                    Marshal.Copy(data, pcm, 0, samples * bytes);
                }
            }
            for (int i = 0; i < samples; i += channels)
            {
                double sum = 0;
                if (data != IntPtr.Zero)
                {
                    for (int c = 0; c < channels; c++)
                    {
                        if (floating) sum += floats[i + c];
                        else
                        {
                            int k = (i + c + 1) * bytes;
                            int v = (pcm[k - 1] << 24) | (pcm[k - 2] << 16);
                            if (bytes > 2) v |= pcm[k - 3] << 8;
                            if (bytes > 3) v |= pcm[k - 4];
                            sum += v / 2147483648.0;
                        }
                    }
                }
                double sample = sum / channels;
                if (Double.IsNaN(sample) || Double.IsInfinity(sample)) sample = 0;
                audible |= Math.Abs(sample) > 0.0001;
                ring[write] = sample;
                write = (write + 1) & (n - 1);
            }
            return audible;
        }

        internal void Clear()
        {
            Array.Clear(ring, 0, n);
            Array.Clear(bands, 0, 8);
            level = beat = high = bassMean = highMean = lastBass = lastHigh = peak = 0;
        }

        internal bool Analyze(long now)
        {
            double energy = 0;
            for (int i = 0; i < n; i++)
            {
                double sample = ring[(write + i) & (n - 1)];
                energy += sample * sample;
                real[reverse[i]] = sample * window[i];
                imag[i] = 0;
            }
            double rms = Math.Sqrt(energy / n);
            if (rms < 0.0001) return false;
            // In-place radix-2 FFT. Reuse scratch space and precomputed twiddle factors.
            for (int width = 2; width <= n; width *= 2)
            {
                int half = width / 2, step = n / width;
                for (int offset = 0; offset < n; offset += width)
                {
                    for (int i = offset, k = 0; i < offset + half; i++, k += step)
                    {
                        int j = i + half;
                        double r = cosine[k] * real[j] - sine[k] * imag[j];
                        double t = sine[k] * real[j] + cosine[k] * imag[j];
                        real[j] = real[i] - r; imag[j] = imag[i] - t;
                        real[i] += r; imag[i] += t;
                    }
                }
            }
            Array.Clear(powers, 0, 8);
            for (int k = 1; k < n / 2; k++)
                powers[bandIndex[k]] += real[k] * real[k] + imag[k] * imag[k];
            peak = Math.Max(rms, peak * 0.989);
            double reference = Math.Max(0.018, peak * 1.15);
            level = Smooth(level, Math.Sqrt(rms / reference));
            for (int b = 0; b < 8; b++)
            {
                double amplitude = Math.Sqrt(powers[b] / 0.1875) / n;
                powers[b] = amplitude / reference * (1.0 + b * 0.17);
                bands[b] = Smooth(bands[b], Math.Sqrt(powers[b]));
            }
            double bass = 0.65 * powers[0] + 0.35 * powers[1];
            double treble = 0.25 * powers[5] + 0.45 * powers[6] + 0.30 * powers[7];
            beat = Trigger(now, bass, ref lastBass, ref bassMean, ref lastBeatTime, 200, 0.075);
            high = Trigger(now, treble, ref lastHigh, ref highMean, ref lastHighTime, 450, 0.034);
            return true;
        }

        private static double Smooth(double value, double target)
        {
            return value + (Math.Min(1, target) - value) * (target > value ? 0.74 : 0.27);
        }

        private static double Trigger(long now, double current, ref double previous, ref double mean,
                                      ref long lastTime, int cooldown, double floor)
        {
            double threshold = mean * 1.22 + floor;
            bool hit = now - lastTime >= cooldown && current > threshold && current > previous * 1.12;
            previous = current;
            mean += (current - mean) * 0.11;
            if (!hit) return 0;
            lastTime = now;
            return Math.Min(1, 0.4 + (current - threshold) * 2);
        }

        internal string Frame()
        {
            json.Length = 0;
            json.Append("{\"bands\":[");
            for (int b = 0; b < 8; b++)
            {
                if (b > 0) json.Append(',');
                json.Append(bands[b].ToString("0.000"));
            }
            return json.Append("],\"level\":").Append(level.ToString("0.000"))
                       .Append(",\"beat\":").Append(beat.ToString("0.000"))
                       .Append(",\"high\":").Append(high.ToString("0.000")).Append('}').ToString();
        }
    }
}
