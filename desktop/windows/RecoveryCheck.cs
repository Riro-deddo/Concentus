// Offline CI host. Run the actual WinForms workspace from the released client
// in a separate process on each pass, with its own disposable WebView2 data.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;

static class RecoveryCheck
{
    [STAThread]
    static int Main(string[] args)
    {
        var dir = args[0];
        var again = args[1] == "second";
        var report = Path.Combine(dir, args[1] + ".log");
        var path = AppDomain.CurrentDomain.BaseDirectory;
        var script = File.ReadAllText(Path.Combine(dir, "recovery-check.js"));
        Environment.SetEnvironmentVariable("CONCENTUS_OFFLINE", "1");
        Environment.SetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--disable-background-timer-throttling --disable-backgrounding-occluded-windows");
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var client = Assembly.LoadFrom(Path.Combine(path, "Concentus.exe"));
        var type = client.GetType("Concentus.Workspace", true);
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        var data = Directory.CreateDirectory(Path.Combine(dir, "data"));
        var passed = false;
        using (var form = (Form)Activator.CreateInstance(type, flags, null, new object[] { data.FullName }, null))
        {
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
                    if (!again)
                    {
                        // Opening and hiding the side browser must not disturb the workspace.
                        var toggle = type.GetMethod("ToggleBrowser", flags);
                        toggle.Invoke(form, null);
                        var pane = type.GetField("browser", flags).GetValue(form);
                        var ready = pane.GetType().GetProperty("Ready", flags);
                        while (!(bool)ready.GetValue(pane, null))
                        {
                            if (watch.Elapsed.TotalSeconds > 60) throw new TimeoutException("Side browser did not load.");
                            await Task.Delay(50);
                        }
                        toggle.Invoke(form, null);
                    }
                    var json = new JavaScriptSerializer();
                    var invoke = script + "\ncheckRecovery(" + json.Serialize(again) + "," +
                        json.Serialize(dir) + ").then(value => window.recoveryResult = value)";
                    // WebView2 serializes the immediate return value of ExecuteScriptAsync,
                    // so collect the asynchronous test result on a subsequent call.
                    await core.ExecuteScriptAsync("(()=>{" + invoke + "})()");
                    string result;
                    for (;;)
                    {
                        result = await core.ExecuteScriptAsync("window.recoveryResult || null");
                        if (result != "null") break;
                        if (watch.Elapsed.TotalSeconds > 90) throw new TimeoutException("Recovery test stalled.");
                        await Task.Delay(50);
                    }
                    if (result != json.Serialize(again ? "resumed" : "interrupt"))
                        throw new InvalidDataException(result);
                    File.WriteAllText(report, again
                        ? "WebView2 resumed a saved task and verified project memory isolation and deletion."
                        : "WebView2 saved notes and interrupted a running demo at a real checkpoint.");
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
