using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

// 共享 WASAPI 接口。未调用的方法仍需按 Windows COM 虚表顺序占位。
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
internal class MMDeviceEnumerator {}

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDeviceEnumerator {
    void EnumAudioEndpoints(int flow, uint state, out IMMDeviceCollection devices);
}

[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDeviceCollection {
    void GetCount(out int count);
    void Item(int index, out IMMDevice device);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDevice {
    void Activate(ref Guid iid, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    void OpenPropertyStore(uint access, out IPropertyStore store);
    void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}

[ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IPropertyStore {
    void GetCount();
    void GetAt();
    void GetValue(ref PropertyKey key, out Variant value);
}

[StructLayout(LayoutKind.Sequential)]
internal struct PropertyKey { public Guid guid; public int id; }

[StructLayout(LayoutKind.Explicit, Size=24)]
internal struct Variant {
    [FieldOffset(0)] public ushort type;
    [FieldOffset(8)] public IntPtr text;
}
[StructLayout(LayoutKind.Sequential, Pack=2)]
internal struct WaveFormat {
    public ushort tag, channels;
    public int rate, bytesPerSecond;
    public ushort alignment, bits, extra;
}

[ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioClient {
    void Initialize(int mode, uint flags, long duration, long period, ref WaveFormat format, IntPtr session);
    void GetBufferSize(out int frames);
    void GetStreamLatency();
    void GetCurrentPadding(out int frames);
    void IsFormatSupported();
    void GetMixFormat();
    void GetDevicePeriod();
    void Start();
    void Stop();
    void Reset();
    void SetEventHandle();
    void GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
}

[ComImport, Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioRenderClient {
    void GetBuffer(int frames, out IntPtr data);
    void ReleaseBuffer(int frames, uint flags);
}

internal static class AudioEndpoints
{
    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref Variant value);
    [DllImport("cfgmgr32.dll", CharSet=CharSet.Unicode)]
    private static extern int CM_Locate_DevNodeW(out uint node, string id, uint flags);
    [DllImport("cfgmgr32.dll")]
    private static extern int CM_Get_Parent(out uint parent, uint node, uint flags);
    [DllImport("cfgmgr32.dll", CharSet=CharSet.Unicode)]
    private static extern int CM_Get_Device_IDW(uint node, StringBuilder buffer, int length, uint flags);

    internal sealed class Endpoint {
        public string Id, Name;
        public IMMDevice Device;

        // 根据实际 PnP 父设备筛选，改名后的虚拟声卡也不能进入回放列表。
        public string Bus() {
            uint node, parent;
            var hardware = new StringBuilder(512);
            if (CM_Locate_DevNodeW(out node, @"SWD\MMDEVAPI\" + Id, 0) != 0 ||
                CM_Get_Parent(out parent, node, 0) != 0 ||
                CM_Get_Device_IDW(parent, hardware, hardware.Capacity, 0) != 0) return "";
            return hardware.ToString().Split('\\')[0].ToUpperInvariant();
        }
    }

    private static IEnumerable<Endpoint> Active(int flow) {
        var devices = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        IMMDeviceCollection list;
        devices.EnumAudioEndpoints(flow, 1, out list);
        int count;
        list.GetCount(out count);
        var key = new PropertyKey { guid = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"), id = 14 };
        for (int i = 0; i < count; i++) {
            IMMDevice device;
            list.Item(i, out device);
            IPropertyStore store;
            device.OpenPropertyStore(0, out store);
            Variant value;
            store.GetValue(ref key, out value);
            string name;
            try {
                if (value.type != 31) continue;
                name = Marshal.PtrToStringUni(value.text);
            } finally { PropVariantClear(ref value); }
            if (String.IsNullOrEmpty(name)) continue;
            string id;
            device.GetId(out id);
            yield return new Endpoint { Device=device, Id=id, Name=name };
        }
    }

    // 只接收原名的 VB-CABLE 或 USB Vico；同名多设备时拒绝猜测，不回退到系统默认。
    internal static IMMDevice Find(int flow, bool usb = false) {
        string pattern = usb ? @"^(?:[^()]+ \((?:\d+- )?Vico Keyboard Microphone\)|Vico Keyboard Microphone)$"
            : (flow == 0 ? "^CABLE Input" : "^CABLE Output") + @" \((?:\d+- )?VB-Audio Virtual Cable\)$";
        IMMDevice match = null;
        foreach (var endpoint in Active(flow)) {
            if (!Regex.IsMatch(endpoint.Name, pattern, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)) continue;
            if (usb && endpoint.Bus() != "USB") continue;
            if (match != null) throw new InvalidOperationException("duplicate");
            match = endpoint.Device;
        }
        return match;
    }

    internal static IEnumerable<Endpoint> Speakers() {
        foreach (var endpoint in Active(0)) {
            if (Regex.IsMatch(endpoint.Name, "VB-Audio|CABLE |VoiceMeeter|Virtual|虚拟", RegexOptions.IgnoreCase)) continue;
            switch (endpoint.Bus()) {
                case "HDAUDIO": case "INTELAUDIO": case "USB": case "PCI": case "ACPI":
                case "BTHENUM": case "BTHHFENUM": case "BTHLEDEVICE": case "BTHA2DP":
                    yield return endpoint;
                    break;
            }
        }
    }

    // 让 Windows 将 16 kHz、单声道 PCM 与设备自有混音格式相互转换，不修改系统设置。
    internal static IAudioClient Open(IMMDevice device) {
        object service;
        Guid iid = typeof(IAudioClient).GUID;
        device.Activate(ref iid, 23, IntPtr.Zero, out service);
        var client = (IAudioClient)service;
        var format = new WaveFormat { tag=1, channels=1, rate=16000, bytesPerSecond=32000, alignment=2, bits=16 };
        client.Initialize(0, 0x88000000u, 1600000, 0, ref format, IntPtr.Zero);
        return client;
    }

    internal static T Get<T>(IAudioClient client) {
        Guid iid = typeof(T).GUID;
        object service;
        client.GetService(ref iid, out service);
        return (T)service;
    }
}
