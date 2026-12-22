// CI-only host compiled against the production updater. Never included in a package.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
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
                    // Exercise the upgraded package's actual runtime and service. No
                    // WebView or logged-in model account is required on the CI host.
                    Probe(root);
                    probed = true;
                    return Case == "upgrade";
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

    static void Probe(string root)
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
