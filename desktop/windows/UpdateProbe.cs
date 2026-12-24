// CI host, never packaged. Run the upgraded assembly's actual Workspace with
// a disposable profile. Break only the clients request, not the HTML or JS.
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
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var client = Assembly.LoadFrom(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Concentus.exe"));
        var type = client.GetType("Concentus.Workspace", true);
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
        var profile = Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(status), "offline"));
        using (var form = (Form)Activator.CreateInstance(type, flags, null, new object[] { profile.FullName }, null))
        {
            form.ShowInTaskbar = false;
            form.Opacity = 0;
            var view = (WebView2)type.GetField("view", flags).GetValue(form);
            view.CoreWebView2InitializationCompleted += (sender, e) => {
                if (!e.IsSuccess) return;
                var core = view.CoreWebView2;
                core.WebResourceRequested += (s, request) => {
                    if (new Uri(request.Request.Uri).AbsolutePath != "/api/clients") return;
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
                                "document.querySelector('.shell .service .on') ? 2 : document.querySelector('.shell') ? 1 : 0");
                            rendered |= result == "1" || result == "2";
                            online |= result == "2";
                            // A failed startup must be closed by production code itself.
                            if (Environment.GetEnvironmentVariable("CONCENTUS_UPDATE_PROBE") == null)
                            {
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
        File.WriteAllText(status + ".view", "requested=" + requested + " rendered=" + rendered + " online=" + online);
        return requested && rendered && online != failApi ? 0 : 2;
    }
}
