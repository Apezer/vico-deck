using System;
using System.IO;
using System.Linq;
using System.Threading;
using System.Collections.Concurrent;
using System.Web.Script.Serialization;
using Windows.Media.Control;

// 只选择 QQ 音乐会话。封面仅在切歌时缩放传输，时间轴低频校准。
class QQSession {
    static readonly BlockingCollection<string> Commands = new BlockingCollection<string>();
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    // 系统 WinMetadata 分散在多个 winmd，框架扩展却引用 SDK 的合并版 Windows.winmd。
    // 在运行时绑定这两个适配器，使构建机不需要另装 Windows SDK。
    static readonly System.Reflection.MethodInfo AsTask = typeof(System.WindowsRuntimeSystemExtensions)
        .GetMethods().Single(m => m.Name == "AsTask" && m.IsGenericMethod &&
            m.GetParameters().Length == 1 && m.GetParameters()[0].ParameterType.Name == "IAsyncOperation`1");
    static T Wait<T>(Windows.Foundation.IAsyncOperation<T> op) {
        var task = (System.Threading.Tasks.Task<T>)AsTask.MakeGenericMethod(typeof(T)).Invoke(null, new object[]{op});
        return task.GetAwaiter().GetResult();
    }

    static string Cover(GlobalSystemMediaTransportControlsSessionMediaProperties song) {
        if (song.Thumbnail == null) return null;
        try {
            using (var input = Wait(song.Thumbnail.OpenReadAsync()))
            using (var stream = (Stream)typeof(WindowsRuntimeStreamExtensions).GetMethods()
                .Single(m => m.Name == "AsStreamForRead" && m.GetParameters().Length == 1)
                .Invoke(null, new object[]{input}))
            using (var image = System.Drawing.Image.FromStream(stream))
            using (var thumb = new System.Drawing.Bitmap(image, 192, 192))
            using (var buf = new MemoryStream()) {
                thumb.Save(buf, System.Drawing.Imaging.ImageFormat.Jpeg);
                return Convert.ToBase64String(buf.ToArray());
            }
        } catch { return null; }
    }

    static void Main() {
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        new Thread(delegate() {
            try {
                string cmd;
                while ((cmd = Console.ReadLine()) != null) Commands.Add(cmd);
            } catch (IOException) {}
            finally { Commands.CompleteAdding(); }
        }) { IsBackground = true }.Start();

        var manager = Wait(GlobalSystemMediaTransportControlsSessionManager.RequestAsync());
        string last = null, cmdName = null;
        do {
            try {
                var s = manager.GetSessions().FirstOrDefault(x =>
                    x.SourceAppUserModelId.IndexOf("QQMusic", StringComparison.OrdinalIgnoreCase) >= 0);
                if (s == null) { last = null; Console.WriteLine("{}"); continue; }
                bool ok = true;
                if (cmdName == "toggle") ok = Wait(s.TryTogglePlayPauseAsync());
                if (cmdName == "next") ok = Wait(s.TrySkipNextAsync());
                if (cmdName == "previous") ok = Wait(s.TrySkipPreviousAsync());
                var p = Wait(s.TryGetMediaPropertiesAsync());
                string id = p.Title + "\n" + p.Artist + "\n" + p.AlbumTitle;
                string cover = id != last ? Cover(p) : null;
                last = id;
                var info = s.GetPlaybackInfo();
                var tl = s.GetTimelineProperties();
                double pos = tl.Position.TotalSeconds, rate = info.PlaybackRate ?? 1;
                string status = info.PlaybackStatus.ToString();
                double age = (DateTimeOffset.Now - tl.LastUpdatedTime).TotalSeconds;
                if (status == "Playing" && age > 0 && age < 86400) pos += age * rate;
                Console.WriteLine(Json.Serialize(new {
                    title = p.Title, artist = p.Artist, album = p.AlbumTitle, cover, status,
                    pos, rate, duration = tl.EndTime.TotalSeconds, controlFailed = !ok
                }));
            } catch (Exception) { last = null; Console.WriteLine("{\"error\":true}"); }
        } while (Commands.TryTake(out cmdName, 450) || !Commands.IsCompleted);
    }
}
