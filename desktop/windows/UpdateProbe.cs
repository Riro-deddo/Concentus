// CI host, never packaged. Run the upgraded assembly's actual Workspace with
// a disposable profile. Break the health request independently of the UI.
using System;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;

static class UpdateProbe
{
    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length != 1 || args[0] != "--verify-update") return 1;
        string status = Environment.GetEnvironmentVariable("CONCENTUS_TEST_STATUS");
        bool failApi = Environment.GetEnvironmentVariable("CONCENTUS_TEST_CASE") == "rollback";
        bool requested = false, rendered = false, online = false;
        var client = Assembly.LoadFrom(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Concentus.exe"));
        // Resolve the same known folder as the installer before changing
        // USERPROFILE. Redirecting it earlier can misclassify an installed
        // app as portable, so the service (correctly) ignores the receipt.
        var getTarget = client.GetType("Concentus.ClientUpdate", true)
            .GetMethod("Target", BindingFlags.Static | BindingFlags.NonPublic);
        string target = (string)getTarget.Invoke(null, new object[] { AppDomain.CurrentDomain.BaseDirectory });
        File.WriteAllText(status + ".view", "target=" + target);
        if (target != Environment.GetEnvironmentVariable("CONCENTUS_TEST_TARGET")) return 3;
        // A local fixture in Documents can have a ShellLink relative to that
        // known folder. Cache its mapping before redirecting USERPROFILE so
        // Windows resolves the same test link. Do not access the folder.
        Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments, Environment.SpecialFolderOption.DoNotVerify);
        foreach (string key in new[] { "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA" })
            Environment.SetEnvironmentVariable(key, Path.GetDirectoryName(status));
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var type = client.GetType("Concentus.Workspace", true);
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
        var profile = Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(status), "offline"));
        using (var form = (Form)Activator.CreateInstance(type, flags, null, new object[] { profile.FullName }, null))
        {
            type.GetField("shortcutFolders", flags).SetValue(form,
                new Func<string[]>(() => Directory.GetDirectories(status + ".links")));
            form.ShowInTaskbar = false;
            form.Opacity = 0;
            var view = (WebView2)type.GetField("view", flags).GetValue(form);
            view.CoreWebView2InitializationCompleted += (sender, e) => {
                if (!e.IsSuccess) return;
                var core = view.CoreWebView2;
                core.WebResourceRequested += (s, request) => {
                    string path = new Uri(request.Request.Uri).AbsolutePath;
                    // Simulate unavailable CLI discovery. This must not prevent an
                    // otherwise healthy installation from confirming startup.
                    if (path == "/api/clients") {
                        request.Response = core.Environment.CreateWebResourceResponse(
                            new MemoryStream(Encoding.UTF8.GetBytes("{}")), 503, "Optional scan unavailable", "Content-Type: application/json");
                        return;
                    }
                    if (path != "/api/health") return;
                    requested = true;
                    if (failApi) request.Response = core.Environment.CreateWebResourceResponse(
                        new MemoryStream(Encoding.UTF8.GetBytes("{}")), 503, "Offline", "Content-Type: application/json");
                };
            };
            form.Shown += async delegate {
                while (!form.IsDisposed)
                {
                    try
                    {
                        if (view.CoreWebView2 != null)
                        {
                            string result = await view.CoreWebView2.ExecuteScriptAsync(
                                "window.__concentusHealth===true && document.querySelector('[data-workbench-mounted=true]') ? 2 : document.querySelector('.shell') ? 1 : 0");
                            rendered |= result == "1" || result == "2";
                            online |= result == "2";
                            // A failed startup must be closed by production code itself.
                            if (Environment.GetEnvironmentVariable("CONCENTUS_UPDATE_PROBE") == null)
                            {
                                var icons = (System.Threading.Thread)type.GetField("shortcutRefresh", flags).GetValue(form);
                                if (icons == null || !icons.Join(8000)) throw new InvalidDataException("Icon check did not complete.");
                                type.GetField("closing", flags).SetValue(form, true);
                                form.Close();
                                return;
                            }
                        }
                    }
                    catch (Exception) { if (!form.IsDisposed) throw; }
                    await Task.Delay(100);
                }
            };
            Application.Run(form);
        }
        File.AppendAllText(status + ".view", " requested=" + requested + " rendered=" + rendered + " online=" + online);
        return requested && rendered && online != failApi ? 0 : 2;
    }
}
