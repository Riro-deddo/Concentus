// CI-only host compiled against the production updater. Never included in a package.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using Concentus;

// The test driver supplies the source version at compile time, as in build.ps1.
static class UpdateCheck
{
    static string Case { get { return Environment.GetEnvironmentVariable("CONCENTUS_TEST_CASE"); } }
    static string Status { get { return Environment.GetEnvironmentVariable("CONCENTUS_TEST_STATUS"); } }

    static int Main(string[] args)
    {
        try
        {
            if (args.Length == 1 && args[0] == "--wait-child") { Thread.Sleep(1500); return 0; }
            if (args.Length == 1 && args[0] == "--test-wait")
            {
                TestInstallerWait();
                return 0;
            }
            if (args.Length == 0 && Case == "rollback" && ClientUpdate.IsProbe)
            {
                // The restored fixture is this small host. Check its actual
                // bundled service before acknowledging the restart event.
                ProbeLongPath(AppDomain.CurrentDomain.BaseDirectory);
                ClientUpdate.Confirm();
                Thread.Sleep(300);
                return 0;
            }
            if (args.Length == 1 && args[0] == "--finish-update")
            {
                bool probed = false, recovered = false;
                int result = ClientUpdate.Worker(root => {
                    bool accepted = Probe(root);
                    probed = true;
                    return accepted;
                }, root => { if (Case == "rollback") recovered = ClientUpdate.Launch(root); });
                if (Case != "rejected")
                    File.WriteAllText(Status, !probed ? "probe failed" : result == 0 ? "upgrade" :
                        recovered ? "rollback" : "recovery failed");
                return result;
            }
            string json = File.ReadAllText(Status + ".json");
            bool ok = ClientUpdate.Begin(json).GetAwaiter().GetResult();
            if (!ok) File.WriteAllText(Status, "rejected");
            return ok == (Case != "rejected") ? 0 : 2;
        }
        catch (Exception e) { if (Status != null) File.WriteAllText(Status, e.ToString()); return 3; }
    }

    static void TestInstallerWait()
    {
        var start = new ProcessStartInfo(Assembly.GetExecutingAssembly().Location, "--wait-child") {
            UseShellExecute = false, CreateNoWindow = true
        };
        using (var writer = Process.Start(start))
        {
            bool blocked = false, stopped = false;
            try { ClientUpdate.WaitForInstaller(writer, 30, 30); }
            catch (ClientUpdate.WriterActive) { blocked = true; }
            if (!blocked || writer.HasExited) throw new InvalidDataException("Live writer not protected.");
            try { ClientUpdate.WaitForInstaller(writer, 30, 10000); }
            catch (TimeoutException) { stopped = true; }
            if (!stopped || !writer.HasExited) throw new InvalidDataException("Stopped writer not recoverable.");
        }
    }

    static bool Probe(string root)
    {
        if (Environment.GetEnvironmentVariable("CONCENTUS_TEST_LONG") == "1")
        {
            ProbeLongPath(root);
            return Case == "upgrade";
        }
        // The production form must signal the same private event as in ClientUpdate.Launch.
        // Wait for its process to exit as well, so a failed probe can restore every file.
        string id = Guid.NewGuid().ToString("N");
        var start = new ProcessStartInfo(Path.Combine(root, "UpdateProbe.exe"), "--verify-update") {
            UseShellExecute = false, WorkingDirectory = root, WindowStyle = ProcessWindowStyle.Hidden
        };
        start.EnvironmentVariables["CONCENTUS_UPDATE_PROBE"] = id;
        start.EnvironmentVariables["CONCENTUS_OFFLINE"] = "1";
        start.EnvironmentVariables["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] =
            "--disable-background-timer-throttling --disable-backgrounding-occluded-windows";
        string home = Path.GetDirectoryName(Status);
        // The real assembly must resolve the install location before the
        // probe isolates its child service and WebView profile.
        start.EnvironmentVariables["CONCENTUS_TEST_TARGET"] = ClientUpdate.Target(root);
        start.EnvironmentVariables["PATH"] = Path.Combine(home, "bin") + ";" + Environment.SystemDirectory;
        using (var ready = new EventWaitHandle(false, EventResetMode.ManualReset, @"Local\Concentus.Update." + id))
        using (var window = Process.Start(start))
        {
            if (!window.WaitForExit(50000))
            {
                window.Kill();
                if (!window.WaitForExit(6000)) throw new ClientUpdate.WriterActive();
                throw new TimeoutException();
            }
            if (window.ExitCode != 0) throw new InvalidDataException("Unverified WebView startup.");
            return ready.WaitOne(0);
        }
    }

    // Keep the MAX_PATH fixture focused on staging, deep assets and file restoration.
    static void ProbeLongPath(string root)
    {
        var start = new ProcessStartInfo(Path.Combine(root, @"runtime\node.exe"), "server/desktop.mjs") {
            UseShellExecute = false, WorkingDirectory = Path.Combine(root, "app"), CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true
        };
        string profile = Path.Combine(Path.GetDirectoryName(Status), ClientUpdate.IsProbe ? "restored" : "offline");
        Directory.CreateDirectory(profile);
        foreach (string key in new[] { "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA" })
            start.EnvironmentVariables[key] = profile;
        start.EnvironmentVariables["PATH"] = Environment.SystemDirectory;
        start.EnvironmentVariables["CONCENTUS_OFFLINE"] = "1";
        start.EnvironmentVariables["CONCENTUS_DESKTOP_DATA"] = profile;
        start.EnvironmentVariables["CONCENTUS_UPDATE_TARGET"] = ClientUpdate.Target(root);
        using (var service = Process.Start(start))
        {
            Task<string> handshake = service.StandardOutput.ReadLineAsync();
            try
            {
                if (!handshake.Wait(30000) || handshake.Result == null || !handshake.Result.Contains("\"port\""))
                    throw new InvalidDataException("Updated service failed its startup handshake.");
            }
            finally
            {
                service.StandardInput.Close();
                if (!service.WaitForExit(8000))
                {
                    service.Kill();
                    if (!service.WaitForExit(6000)) throw new ClientUpdate.WriterActive();
                }
            }
        }
    }
}
