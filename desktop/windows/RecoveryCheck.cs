// Offline CI host. Run the actual WinForms workspace from the released client
// in a separate process on each pass, with its own disposable WebView2 data.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class RecoveryCheck
{
    static readonly BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;

    static object Field(object item, string name) { return item.GetType().GetField(name, flags).GetValue(item); }

    // Inspect the real one-tab toolbar and its menu without popping it up in CI.
    static void CheckNavigation(Form form, Control pane)
    {
        var split = (SplitContainer)Field(form, "split");
        var original = split.SplitterDistance;
        var language = (bool)Field(pane, "english");
        var theme = pane.GetType().GetMethod("SetTheme", flags);
        var hints = (ToolTip)Field(pane, "hints");
        var quote = (Control)Field(pane, "quote");
        var back = (Control)Field(pane, "back");
        var forward = (Control)Field(pane, "forward");
        try
        {
            foreach (bool en in new[] { true, false })
            {
                theme.Invoke(pane, new object[] { false, en });
                if ((string)Field(quote, "Glyph") != (en ? "Quote" : "引用") ||
                    quote.AccessibleName != (en ? "Quote selection" : "引用选中文字") ||
                    hints.GetToolTip(quote) != quote.AccessibleName ||
                    back.AccessibleName != (en ? "Back" : "后退") ||
                    forward.AccessibleName != (en ? "Forward" : "前进") ||
                    ((Control)Field(Field(pane, "current"), "Close")).AccessibleName != (en ? "Close tab" : "关闭标签页"))
                    throw new InvalidDataException("Browser controls did not follow the workspace language.");
                foreach (int width in new[] { 200, 220, 240, 243, 320 })
                {
                    split.SplitterDistance = split.Width - split.SplitterWidth - width;
                    pane.GetType().GetMethod("Arrange", flags).Invoke(pane, null);
                    if (pane.Width != width || back.Visible != (width >= 244) || forward.Visible != back.Visible)
                        throw new InvalidDataException("Unexpected one-tab layout at " + width);
                    if (back.Visible) continue;
                    if (!((Control)Field(pane, "more")).Visible)
                        throw new InvalidDataException("Missing navigation menu at " + width);
                    using (var menu = (ContextMenuStrip)pane.GetType().GetMethod("TabMenu", flags).Invoke(pane, null))
                    foreach (var command in new[] { back, forward })
                    {
                        bool found = false;
                        foreach (ToolStripItem item in menu.Items)
                            if (item.Text == command.AccessibleName && item.Enabled == command.Enabled) found = true;
                        if (!found) throw new InvalidDataException("Missing menu command: " + command.AccessibleName);
                    }
                }
            }
        }
        finally
        {
            split.SplitterDistance = original;
            theme.Invoke(pane, new object[] { false, language });
        }
    }

    // Check the actual controls after layout, not only the divider arithmetic.
    static void CheckCompactBrowser(Form form, Control pane)
    {
        var dpi = form.GetType().GetField("windowDpi", flags);
        var original = dpi.GetValue(form);
        var previous = form.ClientSize;
        try
        {
            // This harness also exercises old binaries during upgrade checks.
            if (form.GetType().Assembly.GetName().Version.CompareTo(new Version(0, 33, 16, 0)) >= 0)
            {
                dpi.SetValue(form, 96);
                CheckNavigation(form, pane);
            }
            foreach (int scale in new[] { 288, 144, 96 })
            foreach (int width in new[] { 700, 350, 550, 1300 })
            {
                dpi.SetValue(form, scale);
                form.ClientSize = new Size(width, 560);
                pane.GetType().GetMethod("Arrange", flags).Invoke(pane, null);
                foreach (string name in new[] { "tabs", "bar" })
                {
                    var row = (Control)Field(pane, name);
                    foreach (Control button in row.Controls)
                    {
                        if (!button.Visible) continue;
                        if (!row.ClientRectangle.Contains(button.Bounds))
                            throw new InvalidDataException("Clipped browser control at " + width + "/" + scale + ": " + name);
                        foreach (Control other in row.Controls)
                            if (other != button && other.Visible && other.Bounds.IntersectsWith(button.Bounds))
                                throw new InvalidDataException("Browser overlap at " + width + "/" + scale + ": " + name);
                    }
                }
                if (!((Control)Field(pane, "address")).Visible || !((Control)Field(pane, "hide")).Visible ||
                    (!((Control)Field(pane, "quote")).Visible && !((Control)Field(pane, "more")).Visible))
                    throw new InvalidDataException("Compact browser controls inaccessible.");
            }
        }
        finally
        {
            dpi.SetValue(form, original);
            form.ClientSize = previous;
        }
    }

    static async Task CheckHome(Control pane, CoreWebView2 workspace, CoreWebView2 page, string address, string dir)
    {
        var watch = Stopwatch.StartNew();
        while (Field(pane, "shownHome") == null)
        {
            if ((bool)Field(pane, "homeFailed") || watch.Elapsed.TotalSeconds > 15)
                throw new TimeoutException("New tab home did not open.");
            await Task.Delay(50);
        }
        var view = (WebView2)Field(pane, "home");
        var home = view.CoreWebView2;
        if (!view.Visible || ((Control)Field(pane, "bar")).Visible || home.Source != "about:blank" ||
            home.Settings.AreHostObjectsAllowed || !home.Profile.IsInPrivateModeEnabled ||
            home.Profile.ProfileName == workspace.Profile.ProfileName || home.Profile.ProfileName == page.Profile.ProfileName)
            throw new InvalidDataException("New tab home is not isolated.");
        if (await home.ExecuteScriptAsync(
            "['#query','#lookup','[data-action=chat]','[data-action=workspace]','[data-action=open]']" +
            ".every(id=>!!document.querySelector(id))") != "true")
            throw new InvalidDataException("Missing new tab controls.");

        // Exercise the actual bridge without switching tasks in the recovery fixture.
        await workspace.ExecuteScriptAsync(
            "window.addEventListener('concentus:home',e=>{e.stopImmediatePropagation();" +
            "window.__homeAction=e.detail.action},{once:true,capture:true})");
        await home.ExecuteScriptAsync("document.querySelector('[data-action=chat]').click()");
        while (await workspace.ExecuteScriptAsync("window.__homeAction==='chat'") != "true")
        {
            if (watch.Elapsed.TotalSeconds > 18) throw new TimeoutException("Home action not delivered.");
            await Task.Delay(50);
        }
        await workspace.ExecuteScriptAsync("delete window.__homeAction");
        // Older clients can still be the starting point of an upgrade check.
        if (pane.GetType().GetNestedType("HomeList", flags) != null)
        {
            string fixture = File.ReadAllText(Path.Combine(dir, "recovery-check.js"));
            if (await workspace.ExecuteScriptAsync("(()=>{" + fixture + "\nreturn installLauncherFixture()})()") != "true")
                throw new InvalidDataException("Workspace lookup fixture could not start.");
            await home.ExecuteScriptAsync("(()=>{" + fixture +
                "\ncheckLauncher().then(ok=>window.launcherOK=ok,()=>window.launcherOK=false)})()");
            var timer = Stopwatch.StartNew();
            string ok;
            while ((ok = await home.ExecuteScriptAsync("window.launcherOK")) == "null")
            {
                if (timer.Elapsed.TotalSeconds > 12) throw new TimeoutException("File lookup stalled.");
                await Task.Delay(50);
            }
            if (ok != "true" || await workspace.ExecuteScriptAsync("(()=>{" + fixture +
                "\nreturn finishLauncherFixture()})()") != "true")
                throw new InvalidDataException("File lookup did not preserve selection and revision.");
            watch.Restart();
        }
        // Pass a tiny, generated PNG through the same FileList and blob URL
        // path as an actual pick. Never open an OS picker on the runner.
        await home.ExecuteScriptAsync(@"(() => {
            const picker = document.querySelector('#picker')
            picker.addEventListener('click', e => e.preventDefault(), { once: true })
            document.querySelector('[data-action=open]').click()
            const canvas = document.createElement('canvas')
            canvas.width = 3; canvas.height = 2
            canvas.toBlob(blob => {
                const data = new DataTransfer()
                data.items.add(new File([blob], 'preview.png', { type: 'image/png' }))
                picker.files = data.files
                picker.dispatchEvent(new Event('change'))
            })
        })()");
        while (await home.ExecuteScriptAsync("document.querySelector('#preview img')?.naturalWidth===3") != "true")
        {
            if (watch.Elapsed.TotalSeconds > 20) throw new TimeoutException("Local image preview did not load.");
            await Task.Delay(50);
        }
        pane.GetType().GetMethod("Shortcut", flags).Invoke(pane, new object[] { Keys.Control | Keys.L });
        while (await home.ExecuteScriptAsync("document.activeElement.id==='query'") != "true")
        {
            if (watch.Elapsed.TotalSeconds > 22) throw new TimeoutException("New tab search not focused.");
            await Task.Delay(50);
        }
        string shot = Environment.GetEnvironmentVariable("CONCENTUS_HOME_SCREENSHOT");
        if (shot == "1") shot = Path.Combine(dir, "browser-home.png");
        if (!String.IsNullOrEmpty(shot) && Path.IsPathRooted(shot) &&
            shot.EndsWith(".png", StringComparison.OrdinalIgnoreCase) && !File.Exists(shot))
        {
            await Task.Delay(250);
            using (var stream = File.Open(shot, FileMode.CreateNew))
                await home.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
        }
        await home.ExecuteScriptAsync("(()=>{const q=document.querySelector('#query');q.value=" +
            new JavaScriptSerializer().Serialize(address) + ";q.dispatchEvent(new Event('input',{bubbles:true}));" +
            "document.querySelector('#lookup').requestSubmit()})()");
    }

    // Serve an offline preview from memory. The native start surface, navigation
    // policy, selection, toolbar and workspace must all participate in this test.
    static async Task CheckBrowser(Form form, CoreWebView2 workspace, string dir)
    {
        var toggle = form.GetType().GetMethod("ToggleBrowser", flags);
        toggle.Invoke(form, null);
        var pane = (Control)Field(form, "browser");
        var ready = pane.GetType().GetProperty("Ready", flags);
        var watch = Stopwatch.StartNew();
        while (!(bool)ready.GetValue(pane, null))
        {
            if (watch.Elapsed.TotalSeconds > 15) throw new TimeoutException("Side browser did not load.");
            await Task.Delay(50);
        }
        var browser = ((WebView2)Field(Field(pane, "current"), "View")).CoreWebView2;
        if (browser.Settings.IsWebMessageEnabled || browser.Settings.AreHostObjectsAllowed ||
            browser.Profile.ProfileName == workspace.Profile.ProfileName)
            throw new InvalidDataException("Side browser is not isolated.");
        int port = new Uri(workspace.Source).Port;
        string host = port == 5173 ? "localhost:5174" : "localhost:5173";
        var resolve = pane.GetType().GetMethod("Resolve", flags);
        var blocked = new System.Collections.Generic.List<string> {
            "127.0.0.1:" + port, "https://localhost:" + port, "localhost:bad", "127.0.0.1:65536" };
        if (pane.GetType().GetField("home", flags) != null)
            blocked.AddRange(new[] { @"C:\Users\me\file.txt", @"\\share\file", "/Users/me", "~/project", "./file", "../test" });
        foreach (var denied in blocked)
            if (resolve.Invoke(pane, new object[] { denied, null }) != null)
                throw new InvalidDataException("Invalid preview was accepted.");

        const string text = "每周六，从书里挑一条路，沿着故事去散步。";
        const string html = "<!doctype html><meta charset=utf-8><title>周末读书会</title>" +
            "<style>body{background:#f6f8ff;color:#182436;margin:12%;font:18px/1.8 sans-serif}small{color:#245ad7}</style>" +
            "<small>周末读书会 · 活动预告</small><h1>带一本书去散步</h1><p>" + text + "</p>";
        browser.AddWebResourceRequestedFilter("http://" + host + "/*", CoreWebView2WebResourceContext.All,
            CoreWebView2WebResourceRequestSourceKinds.All);
        bool leaked = false;
        browser.WebResourceRequested += (s, e) => {
            leaked |= e.Request.Headers.Contains("X-Concentus-Desktop");
            e.Response = browser.Environment.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes(html)),
                200, "OK", "Content-Type: text/html; charset=utf-8");
        };
        string target = host + "/events?day=saturday";
        if (pane.GetType().GetField("home", flags) == null) // Previous client in a cross-version test.
        {
            ((TextBox)Field(pane, "address")).Text = target;
            pane.GetType().GetMethod("Submit", flags).Invoke(pane, null);
        }
        else await CheckHome(pane, workspace, browser, target, dir);
        watch.Restart();
        var quote = (Button)Field(pane, "quote");
        while (!quote.Enabled || browser.DocumentTitle != "周末读书会")
        {
            if (watch.Elapsed.TotalSeconds > 23) throw new TimeoutException("Local preview did not open.");
            await Task.Delay(50);
        }
        if (leaked) throw new InvalidDataException("Unexpected credential.");
        if (!((Control)Field(pane, "bar")).Visible || ((TextBox)Field(pane, "address")).Text != "http://" + target)
            throw new InvalidDataException("Address bar was not restored after navigation.");
        var read = (string)pane.GetType().GetField("SelectionScript", BindingFlags.Static | BindingFlags.NonPublic)
            .GetRawConstantValue();
        if (await browser.ExecuteScriptAsync("const test = document.createElement('div'); document.body.append(test);" +
            "test.contentEditable='true'; test.textContent='private'; getSelection().selectAllChildren(test); " + read) != "\"\"" ||
            await browser.ExecuteScriptAsync("test.removeAttribute('contenteditable'); test.textContent='x'.repeat(4001);" +
            "getSelection().selectAllChildren(test); " + read) != "null")
            throw new InvalidDataException("Editable or oversized selection was accepted.");
        await browser.ExecuteScriptAsync("test.remove(); getSelection().selectAllChildren(document.querySelector('p'))");
        quote.PerformClick();
        while (await workspace.ExecuteScriptAsync("!!document.querySelector('dialog[open] .browser-quote')") != "true")
        {
            if (watch.Elapsed.TotalSeconds > 28) throw new TimeoutException("Quote preview did not open.");
            await Task.Delay(50);
        }
        if (await workspace.ExecuteScriptAsync("getComputedStyle(document.querySelector('dialog[open]')).getPropertyValue('--paper').trim() !== ''") != "true")
            throw new InvalidDataException("Quote preview theme missing.");
        if (form.GetType().Assembly.GetName().Version.CompareTo(new Version(0, 33, 7, 0)) >= 0)
        {
            string fixture = File.ReadAllText(Path.Combine(dir, "recovery-check.js"));
            await workspace.ExecuteScriptAsync("(()=>{" + fixture + "\ncheckPrivateQuote(" +
                new JavaScriptSerializer().Serialize(text) +
                ").then(ok=>window.privateQuoteOK=ok,()=>window.privateQuoteOK=false)})()");
            var timer = Stopwatch.StartNew();
            string ok;
            while ((ok = await workspace.ExecuteScriptAsync("window.privateQuoteOK")) == "null")
            {
                if (timer.Elapsed.TotalSeconds > 12) throw new TimeoutException("Quote check stalled.");
                await Task.Delay(50);
            }
            if (ok != "true") throw new InvalidDataException("Private source or quote draft mismatch.");
        }
        else
        {
            // A pre-0.33.7 client can still be the starting point of an upgrade check.
            if (await workspace.ExecuteScriptAsync("document.querySelector('.quote-host').textContent === 'localhost' && " +
                "document.querySelector('.quote-text').value === '" + text + "' && !document.querySelector('.composer textarea').value") != "true")
                throw new InvalidDataException("Unexpected quote or automatic insertion.");
            await workspace.ExecuteScriptAsync("document.querySelector('.quote-cancel').click()");
        }
        ((Button)Field(pane, "hide")).PerformClick();
        if (pane.Visible) throw new InvalidDataException("Side browser did not hide.");
        toggle.Invoke(form, null);
        if (!pane.Visible || browser.DocumentTitle != "周末读书会") throw new InvalidDataException("Lost browser tab.");
        CheckCompactBrowser(form, pane);
        toggle.Invoke(form, null);
    }

    [STAThread]
    static int Main(string[] args)
    {
        var dir = args[0];
        var again = args[1] != "first";
        var finish = args[1] == "third";
        var prior = again ? File.ReadAllText(Path.Combine(dir, finish ? "second.json" : "first.json")) : "";
        var report = Path.Combine(dir, args[1] + ".log");
        var path = AppDomain.CurrentDomain.BaseDirectory;
        var script = File.ReadAllText(Path.Combine(dir, "recovery-check.js"));
        Environment.SetEnvironmentVariable("CONCENTUS_OFFLINE", "1");
        Environment.SetEnvironmentVariable("CONCENTUS_RECOVERY_PASS", args[1]);
        Environment.SetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--disable-background-timer-throttling --disable-backgrounding-occluded-windows");
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var client = Assembly.LoadFrom(Path.Combine(path, "Concentus.exe"));
        var type = client.GetType("Concentus.Workspace", true);
        var data = Directory.CreateDirectory(Path.Combine(dir, "data"));
        var passed = false;
        using (var form = (Form)Activator.CreateInstance(type, flags, null, new object[] { data.FullName }, null))
        {
            var folders = type.GetField("shortcutFolders", flags);
            if (folders != null) // Cross-version recovery can begin on an older release.
                folders.SetValue(form, new Func<string[]>(() => Directory.GetDirectories(Path.Combine(dir, "links"))));
            form.ShowInTaskbar = false;
            form.Opacity = 0;
            form.StartPosition = FormStartPosition.Manual;
            form.Location = new Point(-2800, 0);
            form.Size = new Size(1300, 860);
            form.Shown += async delegate
            {
                try
                {
                    var view = (WebView2)type.GetField("view", flags).GetValue(form);
                    var watch = Stopwatch.StartNew();
                    for (;;)
                    {
                        if (watch.Elapsed.TotalSeconds > 40) throw new TimeoutException("WebView2 did not load.");
                        if (view.CoreWebView2 != null &&
                            await view.CoreWebView2.ExecuteScriptAsync("!!document.querySelector('.service .on')") == "true")
                            break;
                        await Task.Delay(150);
                    }
                    var core = view.CoreWebView2;
                    if (!again) await CheckBrowser(form, core, dir);
                    var json = new JavaScriptSerializer();
                    for (int step = again ? 1 : 0; step <= 1; step++)
                    {
                        var invoke = script + "\nwindow.recoveryResult = null; checkRecovery(" + json.Serialize(again) + "," +
                            json.Serialize(dir) + "," + json.Serialize(step == 0) + "," +
                            json.Serialize(prior) + "," + json.Serialize(finish) + ").then(value => window.recoveryResult = value)";
                        // ExecuteScriptAsync serializes only the immediate return value.
                        await core.ExecuteScriptAsync("(()=>{" + invoke + "})()");
                        string result;
                        for (;;)
                        {
                            result = await core.ExecuteScriptAsync("window.recoveryResult || null");
                            if (result != "null") break;
                            if (watch.Elapsed.TotalSeconds > 90) throw new TimeoutException("Recovery test stalled.");
                            await Task.Delay(50);
                        }
                        string value = json.Deserialize<string>(result);
                        const string prefix = "interrupt:";
                        if (step == 0 ? value != "login" : finish ? value != "resumed" : !value.StartsWith(prefix, StringComparison.Ordinal))
                            throw new InvalidDataException(value.StartsWith("failed:") ? value : "Unexpected recovery result.");
                        if (step == 0)
                            File.WriteAllText(Path.Combine(dir, "CLI fixture", "signed-in"), "fixture");
                        else if (!finish)
                            File.WriteAllText(Path.Combine(dir, args[1] + ".json"), value.Substring(prefix.Length));
                    }
                    if (finish)
                    {
                        var flush = type.GetMethod("FlushHistory", flags);
                        if (await core.ExecuteScriptAsync("typeof window.concentusFlushHistory === 'function'") != "true" ||
                            !await (Task<bool>)flush.Invoke(form, null))
                            throw new InvalidDataException("Could not confirm the final history commit.");
                        // On the disposable page, verify that a failed commit cannot authorize a silent quit.
                        await core.ExecuteScriptAsync("window.concentusFlushHistory = async () => false");
                        if (await (Task<bool>)flush.Invoke(form, null))
                            throw new InvalidDataException("A failed commit was treated as saved.");
                    }
                    File.WriteAllText(report, finish
                        ? "WebView2 resumed a saved task and verified project memory isolation and deletion. All carried steps and quit checks passed."
                        : again ? "WebView2 repaired the stale mirror, reused verified results and interrupted again without injection."
                        : "WebView2 verified isolated preview, quote selection and tab retention.\r\n" +
                          "WebView2 verified client sign-in and refresh using a local fixture.\r\n" +
                          "WebView2 saved notes and interrupted a running demo after replaying its stale initial mirror.");
                    passed = true;
                }
                catch (Exception ex) { File.WriteAllText(report, ex.ToString()); }
                finally
                {
                    // Skip the interactive quit dialog but run normal WebView/service cleanup.
                    type.GetField("closing", flags).SetValue(form, true);
                    form.Close();
                }
            };
            Application.Run(form);
        }
        return passed ? 0 : 1;
    }
}
