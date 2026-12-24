// CI-only host compiled against the production updater. Never included in a package.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using Concentus;

[assembly: AssemblyVersion("0.0.1.0")]

static class UpdateCheck
{
    static string Case { get { return Environment.GetEnvironmentVariable("CONCENTUS_TEST_CASE"); } }
    static string Status { get { return Environment.GetEnvironmentVariable("CONCENTUS_TEST_STATUS"); } }

    static int Main(string[] args)
    {
        try
        {
            if (args.Length == 1 && args[0] == "--finish-update")
            {
                bool probed = false;
                int result = ClientUpdate.Worker(root => {
                    bool accepted = Probe(root);
                    probed = true;
                    return accepted;
                }, root => { });
                if (Case != "rejected")
                    File.WriteAllText(Status, !probed ? "probe failed" : result == 0 ? "upgrade" : "rollback");
                return result;
            }
            string json = File.ReadAllText(Status + ".json");
            bool ok = ClientUpdate.Begin(json).GetAwaiter().GetResult();
            if (!ok) File.WriteAllText(Status, "rejected");
            return ok == (Case != "rejected") ? 0 : 2;
        }
        catch (Exception e) { File.WriteAllText(Status, e.ToString()); return 3; }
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
        foreach (string key in new[] { "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA" })
            start.EnvironmentVariables[key] = home;
        start.EnvironmentVariables["PATH"] = Path.Combine(home, "bin") + ";" + Environment.SystemDirectory;
        using (var ready = new EventWaitHandle(false, EventResetMode.ManualReset, @"Local\Concentus.Update." + id))
        using (var window = Process.Start(start))
        {
            if (!window.WaitForExit(50000))
            {
                window.Kill();
                window.WaitForExit();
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
        string profile = Path.Combine(Path.GetDirectoryName(Status), "offline");
        Directory.CreateDirectory(profile);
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
                if (!service.WaitForExit(8000)) service.Kill();
            }
        }
    }
}
