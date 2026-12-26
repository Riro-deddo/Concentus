using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("Concentus")]
[assembly: System.Reflection.AssemblyProduct("Concentus")]
[assembly: System.Reflection.AssemblyCompany("Riro-deddo")]
[assembly: System.Reflection.AssemblyDescription("Developed by Riro-deddo and RS0077")]
[assembly: System.Reflection.AssemblyCopyright("Copyright (c) Riro-deddo")]

namespace Concentus
{
    static class Desktop
    {
        internal static string T(string zh, string en)
        {
            return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh" ? zh : en;
        }

        [STAThread]
        static void Main(string[] args)
        {
            if (args.Length == 1 && args[0] == "--finish-update")
            {
                Environment.ExitCode = ClientUpdate.Worker(ClientUpdate.Launch, Rollback);
                if (Environment.ExitCode == 2)
                    MessageBox.Show(T("无法确认更新进程已停止，已保留安装目录内的回滚备份。请等待进程退出后再检查安装。",
                        "The update process may still be running. The rollback backup was kept in the installation folder. Wait for the process to exit before checking the installation."),
                        "Concentus", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            OpenDesktop();
        }

        static void Rollback(string root)
        {
            try { if (ClientUpdate.Launch(root)) return; }
            catch (Exception) { }
            MessageBox.Show(T("已还原之前的版本，但未能确认启动。请手动打开和声。",
                "The previous version was restored, but startup was not confirmed. Please open Concentus manually."),
                "Concentus", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }

        // Keep WebView2 dependencies out of the updater process.
        static void OpenDesktop()
        {
            bool first;
            using (var instance = new Mutex(true, @"Local\Concentus.Desktop", out first))
            using (var activate = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\Concentus.Activate"))
            {
                if (!first) { activate.Set(); return; }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Concentus", "Data");
                try
                {
                    Directory.CreateDirectory(data);
                    using (var window = new Workspace(data))
                    using (var timer = new System.Windows.Forms.Timer { Interval = 500 })
                    {
                        timer.Tick += delegate {
                            if (!activate.WaitOne(0)) return;
                            if (window.WindowState == FormWindowState.Minimized)
                                window.WindowState = FormWindowState.Normal;
                            window.Activate();
                        };
                        timer.Start();
                        Application.Run(window);
                    }
                }
                catch (Exception)
                {
                    if (ClientUpdate.IsProbe) return;
                    MessageBox.Show(T("无法启动和声。请确认应用文件完整且用户目录可写。",
                        "Concentus could not start. Check that the app is complete and your user folder is writable."),
                        "Concentus", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                finally { instance.ReleaseMutex(); }
            }
        }
    }

    sealed class Workspace : Form
    {
        // The workspace header links here. This reserved address is never requested.
        const string BrowserToggle = "https://side-browser.concentus.invalid/";
        readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
        readonly SplitContainer split = new SplitContainer { Dock = DockStyle.Fill, Panel2Collapsed = true,
            SplitterWidth = 5, TabStop = false };
        readonly Label loading = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
            Text = Desktop.T("正在启动和声…", "Starting Concentus…"), Font = SystemFonts.MessageBoxFont };
        readonly string root = AppDomain.CurrentDomain.BaseDirectory;
        readonly string data;
        BrowserPane browser;
        CoreWebView2Environment environment;
        Process service;
        bool closing, checking, loaded, updating;
        string origin;
        int windowDpi = 96;
        string display;
        bool pendingFit, fitOnRestore;

        [DllImport("user32.dll")]
        static extern uint GetDpiForWindow(IntPtr window);

        internal static int DpiFor(Control control)
        {
            var workspace = control.FindForm() as Workspace;
            return workspace == null ? Math.Max(96, control.DeviceDpi) : workspace.windowDpi;
        }

        internal Workspace(string dataDirectory)
        {
            data = dataDirectory;
            Text = Desktop.T("Concentus · 和声", "Concentus");
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.White;
            split.Panel1.Controls.Add(view);
            split.SizeChanged += delegate { FitPanels(false); };
            split.SplitterMoving += (sender, e) => {
                e.SplitX = WindowLayout.Divider(e.SplitX, split.Width - split.SplitterWidth, windowDpi);
            };
            view.LostFocus += delegate { if (!split.Panel2Collapsed) SyncTheme(); };
            Controls.Add(split);
            Controls.Add(loading);
            loading.BringToFront();
        }

        protected override void OnLoad(EventArgs e)
        {
            // An embedding host may have explicitly supplied its own bounds.
            if (StartPosition == FormStartPosition.CenterScreen)
            {
                // Move to the selected display before querying this HWND's actual DPI.
                StartPosition = FormStartPosition.Manual;
                Bounds = WindowLayout.Initial(Screen.FromPoint(Cursor.Position).WorkingArea, DeviceDpi);
                FitDisplay(true, null);
            }
            base.OnLoad(e);
        }

        void FitDisplay(bool first, Rectangle? suggested)
        {
            var screen = suggested.HasValue ? Screen.FromRectangle(suggested.Value) : Screen.FromHandle(Handle);
            Rectangle work = screen.WorkingArea;
            if (work.Width <= 0 || work.Height <= 0) return;
            display = screen.DeviceName;
            try { windowDpi = Math.Max(96, (int)GetDpiForWindow(Handle)); }
            catch (EntryPointNotFoundException) { windowDpi = Math.Max(96, DeviceDpi); }
            MinimumSize = WindowLayout.Minimum(work, windowDpi);
            fitOnRestore = WindowState != FormWindowState.Normal;
            if (!fitOnRestore)
            {
                var frame = first ? WindowLayout.Initial(work, windowDpi)
                    : WindowLayout.Fit(suggested ?? Bounds, work, windowDpi);
                if (frame != Bounds) Bounds = frame;
            }
            split.SplitterWidth = WindowLayout.Pixels(5, windowDpi);
            FitPanels(false);
            if (browser != null) browser.Arrange();
        }

        protected override void WndProc(ref Message m)
        {
            const int DpiChangedMessage = 0x02E0, DisplayChanged = 0x007E, SettingChanged = 0x001A,
                SetWorkArea = 0x002F, EndMove = 0x0232, SizeChangedMessage = 0x0005;
            base.WndProc(ref m);
            if (display == null || closing || !IsHandleCreated) return;
            if (m.Msg == DpiChangedMessage && m.LParam != IntPtr.Zero)
            {
                // Respect the OS-proposed scaled frame, including a user's manual size.
                var p = m.LParam;
                FitDisplay(false, Rectangle.FromLTRB(Marshal.ReadInt32(p), Marshal.ReadInt32(p, 4),
                    Marshal.ReadInt32(p, 8), Marshal.ReadInt32(p, 12)));
            }
            else if (!pendingFit && (m.Msg == DisplayChanged ||
                (m.Msg == SettingChanged && m.WParam.ToInt64() == SetWorkArea) ||
                (m.Msg == EndMove && Screen.FromHandle(Handle).DeviceName != display) ||
                (m.Msg == SizeChangedMessage && fitOnRestore && WindowState == FormWindowState.Normal)))
            {
                // Re-read the monitor topology after Windows finishes repositioning windows.
                pendingFit = true;
                BeginInvoke((MethodInvoker)delegate {
                    pendingFit = false;
                    if (!closing && IsHandleCreated) FitDisplay(false, null);
                });
            }
        }

        void FitPanels(bool first)
        {
            if (split.Panel2Collapsed) return;
            int room = split.Width - split.SplitterWidth;
            if (room < 60) return;
            int desired = first ? split.Width * 55 / 100 : split.SplitterDistance;
            int distance = WindowLayout.Divider(desired, room, windowDpi);
            if (distance != split.SplitterDistance) split.SplitterDistance = distance;
        }

        protected override async void OnShown(EventArgs e)
        {
            base.OnShown(e);
            try
            {
                // Only the parent and child have access to the startup pipe.
                var start = new ProcessStartInfo(Path.Combine(root, @"runtime\node.exe"), "server/desktop.mjs") {
                    WorkingDirectory = Path.Combine(root, "app"),
                    UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                    StandardOutputEncoding = System.Text.Encoding.UTF8
                };
                start.EnvironmentVariables.Remove("NODE_OPTIONS");
                start.EnvironmentVariables.Remove("NODE_PATH");
                start.EnvironmentVariables["CONCENTUS_DESKTOP_DATA"] = data;
                start.EnvironmentVariables["CONCENTUS_UPDATE_TARGET"] = ClientUpdate.Target(root);
                start.EnvironmentVariables.Remove("CONCENTUS_UPDATE_PROBE");
                service = Process.Start(start);
                service.BeginErrorReadLine();
                var handshake = service.StandardOutput.ReadLineAsync();
                if (await Task.WhenAny(handshake, Task.Delay(20000)) != handshake) throw new TimeoutException();
                if (closing) return;
                var result = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(await handshake);
                if (result.ContainsKey("error") && (string)result["error"] == "PORT_IN_USE")
                {
                    Fail(Desktop.T("客户端使用的本机端口已被占用。请关闭占用端口的应用，稍后再试。",
                        "The desktop port is in use. Close the conflicting app and try again."));
                    return;
                }
                int port = (int)result["port"];
                string key = (string)result["secret"];
                if (port < 1 || port > 65535 || !Regex.IsMatch(key, "^[0-9a-f]{64}$")) throw new InvalidDataException();
                origin = "http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture);
                service.SynchronizingObject = this;
                service.Exited += delegate {
                    if (!closing) Fail(Desktop.T("本地服务已停止，请重新打开和声。",
                        "The local service stopped. Reopen Concentus."));
                };
                service.EnableRaisingEvents = true;
                environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(data, "WebView2"));
                if (closing) return;
                await view.EnsureCoreWebView2Async(environment);
                if (closing) return;
                Configure(view.CoreWebView2, key);
                view.CoreWebView2.Navigate(origin + "/");
                ListenForUpdates();
            }
            catch (WebView2RuntimeNotFoundException)
            {
                if (closing) return;
                if (ClientUpdate.IsProbe) { Close(); return; }
                if (MessageBox.Show(this, Desktop.T(
                    "和声需要 Microsoft Edge WebView2 运行时。现在打开微软官网下载页？安装后请重新打开和声。",
                    "Concentus requires the Microsoft Edge WebView2 Runtime. Open Microsoft’s download page, then reopen Concentus after installation?"),
                    Text, MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                    OpenExternal("https://developer.microsoft.com/microsoft-edge/webview2/#download");
                Close();
            }
            catch (Exception)
            {
                Fail(Desktop.T("无法启动本地工作台。请确认已完整解压或安装，并已安装最新版 WebView2。",
                    "Could not start the workspace. Check the installation or extract all files and update WebView2."));
            }
        }

        async void ListenForUpdates()
        {
            while (!closing)
            {
                string line;
                try { line = await service.StandardOutput.ReadLineAsync(); }
                catch (Exception) { return; }
                if (closing || line == null) return;
                if (!line.StartsWith("UPDATE ", StringComparison.Ordinal)) continue;
                if (!split.Panel2Collapsed)
                {
                    try { service.StandardInput.WriteLine("UPDATE_PAUSED"); } catch (Exception) { return; }
                    continue;
                }
                updating = true;
                try
                {
                    if (loaded && !checking) service.StandardInput.WriteLine("UPDATE_STAGE verify");
                    if (loaded && !checking && await ClientUpdate.Begin(line.Substring(7)))
                    {
                        // After handoff the worker is waiting for this process to
                        // exit. A failed diagnostic write cannot cancel the handoff.
                        try { service.StandardInput.WriteLine("UPDATE_STAGE restart"); } catch (Exception) { }
                        closing = true;
                        Close();
                        return;
                    }
                }
                catch (Exception) { }
                updating = false;
                try { service.StandardInput.WriteLine("UPDATE_FAILED"); }
                catch (Exception) { return; }
                if (!closing) MessageBox.Show(this, Desktop.T("无法准备更新。原版本未更改，请检查目录权限或重新下载。",
                    "Could not prepare the update. The current version is unchanged. Check folder permissions or download again."), Text);
            }
        }

        bool healthReady;
        Func<string[]> shortcutFolders = ShortcutIcons.Folders;
        Thread shortcutRefresh;

        void RefreshShortcuts()
        {
            if (shortcutRefresh != null) return;
            try { shortcutRefresh = ShortcutIcons.Start(root, shortcutFolders); }
            catch (Exception) { /* Icon refresh cannot invalidate a successful launch. */ }
        }

        async void CheckStartup(CoreWebView2 core)
        {
            if (!ClientUpdate.IsProbe) { RefreshShortcuts(); return; }
            try
            {
                // Verify the authenticated service and React shell independently
                // of optional CLI discovery, which can take longer than startup.
                await core.ExecuteScriptAsync(
                    "window.__concentusHealth=false;void fetch('/api/health',{cache:'no-store',headers:{'X-Local-Client':'1'}})" +
                    ".then(r=>r.ok?r.json():null).then(v=>window.__concentusHealth=v?.desktop===true&&v.status==='ok').catch(()=>{})");
                for (int i = 0; i < 60 && !closing; i++)
                {
                    if (healthReady &&
                        await core.ExecuteScriptAsync("window.__concentusHealth===true && !!document.querySelector('[data-workbench-mounted=true]')") == "true" &&
                        !closing && !service.HasExited && core.Source == origin + "/")
                    {
                        ClientUpdate.Confirm();
                        try { service.StandardInput.WriteLine("UPDATE_CONFIRMED"); } catch (Exception) { }
                        RefreshShortcuts();
                        return;
                    }
                    await Task.Delay(250);
                }
            }
            catch (Exception) { }
            if (!closing) { closing = true; Close(); }
        }

        void Configure(CoreWebView2 core, string key)
        {
            var settings = core.Settings;
            settings.AreHostObjectsAllowed = false;
            settings.IsWebMessageEnabled = false;
            settings.IsPasswordAutosaveEnabled = false;
            settings.IsGeneralAutofillEnabled = false;
            settings.AreDevToolsEnabled = false;
            settings.IsStatusBarEnabled = false;
            core.DocumentTitleChanged += delegate { if (!split.Panel2Collapsed) SyncTheme(); };
            core.AddWebResourceRequestedFilter(origin + "/api/*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (sender, e) => {
                if (!closing && !service.HasExited && e.Request.Uri.StartsWith(origin + "/api/", StringComparison.Ordinal))
                    e.Request.Headers.SetHeader("X-Concentus-Desktop", key);
            };
            if (ClientUpdate.IsProbe)
            {
                core.WebResourceResponseReceived += (sender, e) => {
                    if (!closing && e.Request.Uri == origin + "/api/health" && e.Request.Method == "GET")
                        healthReady = e.Response.StatusCode == 200 &&
                            e.Request.Headers.Contains("X-Concentus-Desktop") &&
                            e.Request.Headers.GetHeader("X-Concentus-Desktop") == key;
                };
            }
            core.NavigationStarting += (sender, e) => {
                // The embedded view is reserved for this exact workspace.
                if (e.Uri == origin + "/" && !closing && !service.HasExited) return;
                e.Cancel = true;
                if (e.IsUserInitiated && !e.IsRedirected) OpenExternal(e.Uri);
            };
            core.FrameNavigationStarting += (sender, e) => e.Cancel = true;
            core.NewWindowRequested += (sender, e) => {
                e.Handled = true;
                if (e.IsUserInitiated) OpenLink(e.Uri);
            };
            core.PermissionRequested += (sender, e) => {
                // Keep the system prompt for a deliberate Paste click in the local workspace.
                bool paste = e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead &&
                    e.IsUserInitiated && e.Uri == origin + "/" && !closing && !service.HasExited;
                e.State = paste ? CoreWebView2PermissionState.Default : CoreWebView2PermissionState.Deny;
            };
            core.DownloadStarting += (sender, e) => {
                if (!e.DownloadOperation.Uri.StartsWith("blob:" + origin + "/", StringComparison.Ordinal))
                    e.Cancel = true;
            };
            core.NavigationCompleted += (sender, e) => {
                if (closing) return;
                if (!e.IsSuccess)
                {
                    if (!loaded) Fail(Desktop.T("无法打开本地工作台，请重新启动。", "Reopen Concentus to retry loading the workspace."));
                    return;
                }
                loaded = true;
                loading.Hide();
                view.Focus();
                CheckStartup(core);
            };
        }

        void OpenLink(string address)
        {
            if (updating || closing) return;
            const string open = BrowserToggle + "?open=";
            if (address == BrowserToggle) ToggleBrowser();
            else if (address.StartsWith(open, StringComparison.Ordinal))
            {
                // Web model steps ask for the browser even when it is hidden.
                string target = Uri.UnescapeDataString(address.Substring(open.Length));
                if (!BrowserPane.Allowed(target)) return;
                ShowBrowser();
                browser.Open(target);
            }
            else if (!split.Panel2Collapsed && BrowserPane.Allowed(address)) browser.Open(address);
            else OpenExternal(address);
        }

        async void BrowserVisibility(bool visible)
        {
            // Only share the visibility bit with the local workspace.
            try {
                await view.CoreWebView2.ExecuteScriptAsync(
                    "document.documentElement.dataset.concentusBrowser='" + (visible ? "open" : "closed") +
                    "';window.dispatchEvent(new Event('concentus:browser'))");
            } catch (Exception) { }
        }

        void HideBrowser()
        {
            split.Panel2Collapsed = true;
            BrowserVisibility(false);
            view.Focus();
        }

        void ToggleBrowser()
        {
            if (!split.Panel2Collapsed) { HideBrowser(); return; }
            ShowBrowser();
            if (browser.Empty) browser.Open(null);
        }

        void ShowBrowser()
        {
            if (!split.Panel2Collapsed) return;
            bool first = browser == null;
            if (first)
            {
                browser = new BrowserPane(environment, new Uri(origin).Port, SendQuote, HomeAction) { Dock = DockStyle.Fill };
                browser.HideRequested += delegate { HideBrowser(); };
                browser.StyleRequested += delegate { SyncTheme(); };
                split.Panel2.Controls.Add(browser);
            }
            split.Panel2Collapsed = false;
            BrowserVisibility(true);
            FitPanels(first);
            SyncTheme();
        }

        // Only the dedicated local start surface calls this bridge. Leave
        // authorization and file selection to the authenticated workspace.
        async Task<BrowserPane.HomeList> HomeAction(string action, string value, string revision)
        {
            var empty = new BrowserPane.HomeList { revision = "", paths = new string[0] };
            var core = view.CoreWebView2;
            if (closing || updating || !loaded || service.HasExited || split.Panel2Collapsed ||
                core == null || core.Source != origin + "/") return empty;
            var json = new JavaScriptSerializer();
            string guard = "location.href === " + json.Serialize(origin + "/") + " && ";
            if (action == "files")
            {
                string result = await core.ExecuteScriptAsync(guard + "window.concentusHomeFiles?.(" + json.Serialize(revision) + ")");
                if (closing || split.Panel2Collapsed || result.Length > 800000 || !result.StartsWith("{", StringComparison.Ordinal))
                    return empty;
                var files = json.Deserialize<BrowserPane.HomeList>(result);
                if (files == null || String.IsNullOrEmpty(files.revision) || files.revision.Length > 80 ||
                    files.paths == null || files.paths.Length > 500 ||
                    Array.Exists(files.paths, file => String.IsNullOrEmpty(file) || file.Length > 240))
                    return empty;
                return files;
            }
            var detail = json.Serialize(new { action, value, revision }).Replace("\u2028", "\\u2028").Replace("\u2029", "\\u2029");
            view.Focus();
            await core.ExecuteScriptAsync(guard + "window.dispatchEvent(new CustomEvent('concentus:home',{detail:" + detail + "}))");
            return empty;
        }

        async Task<bool> SendQuote(string host, string text)
        {
            var core = view.CoreWebView2;
            if (closing || !loaded || service.HasExited || split.Panel2Collapsed ||
                core == null || core.Source != origin + "/") return false;
            // Serialize the selection as data, never as JavaScript. The local UI
            // asks for confirmation before adding anything to the user's draft.
            var json = new JavaScriptSerializer();
            var detail = json.Serialize(new { host, text }).Replace("\u2028", "\\u2028").Replace("\u2029", "\\u2029");
            string result = await core.ExecuteScriptAsync("location.href === " + json.Serialize(origin + "/") +
                " && window.dispatchEvent(new CustomEvent('concentus:quote',{detail:" + detail + "}))");
            if (closing || result != "true") return false;
            view.Focus();
            return true;
        }

        async void SyncTheme()
        {
            try
            {
                string style = await view.CoreWebView2.ExecuteScriptAsync(
                    "(document.querySelector('.shell.dark') ? 1 : 0) + (document.documentElement.lang.startsWith('en') ? 2 : 0)");
                if (closing || browser == null || browser.IsDisposed) return;
                bool dark = style == "1" || style == "3";
                browser.SetTheme(dark, style == "2" || style == "3");
                split.BackColor = (dark ? Theme.Dark : Theme.Light).Line;
            }
            catch (Exception) { }
        }

        void OpenExternal(string address)
        {
            Uri uri;
            if (!Uri.TryCreate(address, UriKind.Absolute, out uri) || uri.UserInfo.Length != 0 ||
                (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp) || uri.IsLoopback) return;
            try { Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true }); }
            catch (Exception)
            {
                MessageBox.Show(this, Desktop.T("无法打开默认浏览器。", "Could not open your default browser."), Text);
            }
        }

        void Fail(string message)
        {
            if (closing || IsDisposed) return;
            closing = true;
            if (!ClientUpdate.IsProbe) MessageBox.Show(this, message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }

        // ExecuteScriptAsync serializes a Promise immediately. Read the result
        // of this specific request instead, bounded even if the renderer hangs.
        async Task<bool> FlushHistory()
        {
            try
            {
                var core = view.CoreWebView2;
                var id = Guid.NewGuid().ToString("N");
                var deadline = Task.Delay(4000);
                var script = "(() => {" +
                    "if(typeof window.concentusFlushHistory !== 'function')return 1;" +
                    "const request = window.__concentusClose = {id:'" + id + "', saved:0};" +
                    "Promise.resolve().then(()=>window.concentusFlushHistory(true))" +
                    ".then(ok=>request.saved=ok===true?1:-1,()=>request.saved=-1);return 0;})()";
                while (!closing && !IsDisposed && !deadline.IsCompleted)
                {
                    var read = core.ExecuteScriptAsync(script);
                    if (await Task.WhenAny(read, deadline) != read) return false;
                    var state = await read;
                    if (state != "0") return state == "1";
                    await Task.Delay(40);
                    script = "window.__concentusClose?.id === '" + id + "' ? window.__concentusClose.saved : -1";
                }
            }
            catch (Exception) { }
            return false;
        }

        protected override async void OnFormClosing(FormClosingEventArgs e)
        {
            base.OnFormClosing(e);
            if (e.Cancel || closing) return;
            if (updating && e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; return; }
            if (loaded && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                if (checking) return;
                checking = true;
                bool busy = true;
                bool review = false;
                bool unsaved = false;
                try
                {
                    var status = view.CoreWebView2.ExecuteScriptAsync("document.querySelector('[data-review-pending]') ? 2 : document.querySelector('[data-task-active]') ? 1 : document.querySelector('[data-result-unsaved]') ? 3 : 0");
                    if (await Task.WhenAny(status, Task.Delay(1000)) == status)
                    {
                        string state = await status;
                        review = state == "2";
                        unsaved = state == "3";
                        busy = state != "0" && !unsaved;
                    }
                }
                catch (Exception) { }
                if (closing || IsDisposed) return;
                if (busy && MessageBox.Show(this, review ? Desktop.T("有待审的修改。退出将丢弃未暂存的方案并停止任务。选择“否”返回工作区，可先暂存或处理修改。仍要退出吗？",
                    "Quitting discards unsaved reviews and stops tasks. Choose No to return to the workspace and save or resolve the review. Quit anyway?") :
                    Desktop.T("关闭窗口会停止正在执行的任务。仍要退出吗？",
                    "Closing the window will stop any running task. Quit anyway?"), Text,
                    MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
                {
                    checking = false;
                    if (review) try { await view.CoreWebView2.ExecuteScriptAsync("window.dispatchEvent(new Event('concentus:review-open'))"); } catch (Exception) { }
                    return;
                }
                if (unsaved || (busy && !await FlushHistory()))
                {
                    if (closing || IsDisposed) return;
                    if (MessageBox.Show(this, Desktop.T("无法确认最新进度已保存。选择“否”保留窗口，可先导出结果。仍要退出吗？",
                        "Could not confirm that the latest progress was saved. Choose No to keep the window open and export results. Quit anyway?"),
                        Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
                    {
                        checking = false;
                        return;
                    }
                }
                if (closing || IsDisposed) return;
                closing = true;
                BeginInvoke(new Action(Close));
                return;
            }
            closing = true;
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            closing = true;
            if (browser != null) browser.Dispose();
            view.Dispose();
            if (service != null)
            {
                try
                {
                    service.EnableRaisingEvents = false;
                    service.StandardInput.Close();
                    if (!service.WaitForExit(4000)) service.Kill();
                }
                catch (InvalidOperationException) { }
                catch (IOException) { }
                finally { service.Dispose(); }
            }
            base.OnFormClosed(e);
        }
    }
}
