using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32;

// Both the desktop host and its copied update helper are built directly with
// csc. Opt into modern System.IO path handling in both executables.
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

namespace Concentus
{
    // The desktop service authenticates the signed release. Only its private stdout
    // pipe can initiate a handoff. No webpage or command-line switch takes a URL.
    static class ClientUpdate
    {
        const string Client = "Concentus.exe";
        const string Inventory = @"app\client-files.txt";
        const string Arp = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Concentus";
        const string Probe = "CONCENTUS_UPDATE_PROBE";
        static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
        static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        static readonly string Installed = Path.Combine(Local, "Programs", "Concentus");
        static readonly string Work = Path.Combine(Local, "Concentus", "Updater");
        static readonly string[] TopFiles = { Client, "Concentus.ico", "WebView2Loader.dll",
            "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll",
            "LICENSE", "THIRD_PARTY_NOTICES.md" };

        internal static string Target(string root)
        {
            return Names.Equals(Path.GetFullPath(root).TrimEnd('\\'), Installed)
                ? "windows-installer" : "windows-portable";
        }

        static void Require(bool ok) { if (!ok) throw new InvalidDataException(); }

        // Private staging and backup paths can exceed MAX_PATH even when the
        // installed executable fits. Use extended paths for filesystem I/O
        // without depending on the machine-wide LongPathsEnabled setting.
        // Prefix only trusted absolute paths, never names from the archive.
        static string FilePath(string path)
        {
            string full = Path.GetFullPath(path);
            if (full.StartsWith(@"\\?\", StringComparison.Ordinal)) return full;
            return full.StartsWith(@"\\", StringComparison.Ordinal)
                ? @"\\?\UNC\" + full.Substring(2) : @"\\?\" + full;
        }

        static string Digest(Stream file)
        {
            using (var hash = SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
        }

        static string CheckPath(string name)
        {
            Require(Regex.IsMatch(name, @"\A[a-zA-Z0-9_.\\-]+\z") &&
                name.Split('\\').All(p => p.Length > 0 && !p.EndsWith(".", StringComparison.Ordinal)) &&
                (TopFiles.Contains(name, Names) || Regex.IsMatch(name, @"\A(?:app|ThirdParty|runtime)\\")));
            return name;
        }

        static void NoLinks(string path)
        {
            for (string p = path; !String.IsNullOrEmpty(p); p = Path.GetDirectoryName(p))
            {
                try { Require((File.GetAttributes(p) & FileAttributes.ReparsePoint) == 0); }
                catch (FileNotFoundException) { }
                catch (DirectoryNotFoundException) { }
            }
        }

        static HashSet<string> Managed(string root, bool installed)
        {
            var files = new HashSet<string>(Names);
            string manifest = Path.Combine(root, Inventory);
            NoLinks(manifest);
            foreach (string name in File.ReadLines(manifest))
            {
                Require(files.Count < 10000 && files.Add(CheckPath(name)));
                NoLinks(Path.Combine(root, name));
            }
            Require(files.Contains(Inventory) && files.Contains(Client) && files.Contains(@"runtime\node.exe"));
            if (installed)
            {
                NoLinks(Path.Combine(root, "Uninstall.exe"));
                files.Add("Uninstall.exe");
            }
            return files;
        }

        static void Extract(Stream zip, string folder, Version expected)
        {
            var files = new HashSet<string>(Names);
            long size = 0;
            using (var archive = new ZipArchive(zip, ZipArchiveMode.Read, true))
            {
                foreach (var item in archive.Entries)
                {
                    Require(item.FullName.StartsWith("Concentus/", StringComparison.Ordinal));
                    if (item.FullName.EndsWith("/", StringComparison.Ordinal)) continue;
                    string name = CheckPath(item.FullName.Substring("Concentus/".Length).Replace('/', '\\'));
                    size = checked(size + item.Length);
                    Require(size <= 512L * 1024 * 1024 && files.Count < 10000 && files.Add(name));
                    string path = Path.Combine(folder, name);
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    using (var input = item.Open())
                    using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        input.CopyTo(output);
                }
            }
            Require(Managed(folder, false).SetEquals(files));
            Require(VersionMatches(Path.Combine(folder, Client), expected));
        }

        static bool VersionMatches(string path, Version expected)
        {
            return FileVersionInfo.GetVersionInfo(path).FileVersion == expected.ToString(3) + ".0";
        }

        static void Place(string source, string destination, string name)
        {
            string path = Path.Combine(destination, name);
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.Move(Path.Combine(source, name), path);
        }

        // A timeout is not proof that the installer released the files. Do not
        // force-kill NSIS: a child may still be finishing registration or writes.
        internal sealed class WriterActive : Exception { }

        internal static void WaitForInstaller(Process setup, int deadline, int grace)
        {
            bool stopped = false;
            try
            {
                bool onTime = setup.WaitForExit(deadline);
                stopped = onTime || setup.WaitForExit(grace);
                if (!onTime) throw new TimeoutException();
                Require(setup.ExitCode == 0);
            }
            catch
            {
                if (!stopped) throw new WriterActive();
                throw;
            }
        }

        static void Apply(string location, string folder, string installer, Version version, Func<string, bool> launch,
            out bool restored)
        {
            restored = false;
            string root = FilePath(location);
            bool installed = installer != null;
            var old = Managed(root, installed);
            string backup = Path.Combine(root, ".concentus-rollback-" + Guid.NewGuid().ToString("N"));
            var moved = new List<string>();
            var fresh = new List<string>();
            using (var registration = installed ? Registry.CurrentUser.OpenSubKey(Arp, true) : null)
            {
                if (installed) Require(registration != null && Names.Equals((string)registration.GetValue("InstallLocation"), location));
                object priorSize = installed ? registration.GetValue("EstimatedSize") : null;
                object priorVersion = installed ? registration.GetValue("DisplayVersion") : null;
                bool keepBackup = false;
                try
                {
                    // Move owned files only, on the same volume. In particular, moving
                    // Uninstall.exe means NSIS won't remove the user's current shortcuts.
                    foreach (string name in old)
                    {
                        if (!File.Exists(Path.Combine(root, name))) continue;
                        Place(root, backup, name);
                        moved.Add(name);
                    }
                    if (installed)
                    {
                        var start = new ProcessStartInfo(installer, "/S") { UseShellExecute = false,
                            WorkingDirectory = Path.GetDirectoryName(installer) };
                        using (var setup = Process.Start(start)) WaitForInstaller(setup, 120000, 10000);
                        fresh.AddRange(Managed(root, true));
                        Require((string)registration.GetValue("DisplayVersion") == version.ToString(3));
                    }
                    else
                    {
                        foreach (string name in Managed(folder, false))
                        {
                            NoLinks(Path.Combine(root, name));
                            Place(folder, root, name);
                            fresh.Add(name);
                        }
                    }
                    Require(VersionMatches(Path.Combine(root, Client), version));
                    Require(launch(location));
                }
                catch (WriterActive)
                {
                    // Leave both trees untouched until the writer is known to
                    // have exited. In particular never launch a partial client.
                    keepBackup = true;
                    throw;
                }
                catch
                {
                    keepBackup = true;
                    foreach (string name in fresh) File.Delete(Path.Combine(root, name));
                    foreach (string name in moved)
                    {
                        File.Delete(Path.Combine(root, name));
                        Place(backup, root, name);
                    }
                    if (installed)
                    {
                        if (priorVersion != null) registration.SetValue("DisplayVersion", priorVersion);
                        if (priorSize != null) registration.SetValue("EstimatedSize", priorSize);
                    }
                    keepBackup = false;
                    restored = true;
                    throw;
                }
                finally
                {
                    if (!keepBackup) Cleanup(backup);
                }
            }
        }

        static void Cleanup(string folder)
        {
            // All folders passed here are private, randomly named staging areas.
            try { if (Directory.Exists(folder)) Directory.Delete(folder, true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        static string Helper
        {
            get
            {
                // The CLR probes <exe>.config before Main runs. Keep that
                // path below MAX_PATH even on a deeply nested profile.
                string path = Path.Combine(Work, "Concentus.Update.exe");
                return path.Length + ".config".Length < 260 ? path : Path.Combine(Work, "Update.exe");
            }
        }

        // A freshly copied helper can outlive the UI without keeping its installation
        // directory open. A disconnected parent never grants permission to install.
        internal static async Task<bool> Begin(string message)
        {
            NoLinks(Helper);
            Directory.CreateDirectory(Work);
            File.Copy(Assembly.GetExecutingAssembly().Location, Helper, true);
            var info = new ProcessStartInfo(Helper, "--finish-update") {
                WorkingDirectory = Work, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true
            };
            using (var worker = Process.Start(info))
            {
                worker.StandardInput.WriteLine(Process.GetCurrentProcess().Id);
                worker.StandardInput.WriteLine(Convert.ToBase64String(Encoding.UTF8.GetBytes(message)));
                Task<string> prepared = worker.StandardOutput.ReadLineAsync();
                if (await Task.WhenAny(prepared, Task.Delay(60000)) != prepared || await prepared != "READY") return false;
                worker.StandardInput.WriteLine("INSTALL");
                return true;
            }
        }

        static string Parse(string message, bool installed, out Version expected, out string digest)
        {
            var fields = new JavaScriptSerializer().Deserialize<Dictionary<string, string>>(message);
            string path = fields["path"];
            string version = fields["version"];
            digest = fields["sha256"];
            Require(Regex.IsMatch(version, @"\A\d+\.\d+\.\d+\z") && Regex.IsMatch(digest, @"\A[a-f0-9]{64}\z"));
            expected = new Version(version + ".0");
            Require(expected > Assembly.GetExecutingAssembly().GetName().Version);
            string baseName = Path.GetFileNameWithoutExtension(path);
            Guid id;
            Require(Guid.TryParseExact(baseName, "D", out id) &&
                Names.Equals(path, Path.Combine(Local, "Concentus", "Data", "updates",
                    id.ToString("D") + (installed ? ".exe" : ".zip"))));
            NoLinks(FilePath(path));
            return path;
        }

        internal static int Worker(Func<string, bool> launch, Action<string> rollback)
        {
            string folder = Path.Combine(FilePath(Work), Guid.NewGuid().ToString("N"));
            string root = null;
            bool restored = false;
            try
            {
                Require(Names.Equals(Assembly.GetExecutingAssembly().Location, Helper));
                using (var owner = Process.GetProcessById(Int32.Parse(Console.ReadLine())))
                {
                    string client = owner.MainModule.FileName;
                    root = Path.GetDirectoryName(client);
                    Require(Names.Equals(Path.GetFileName(client), Client));
                    using (var source = File.OpenRead(client))
                    using (var copy = File.OpenRead(Helper)) Require(Digest(source) == Digest(copy));
                    bool installed = Target(root) == "windows-installer";
                    string message = Encoding.UTF8.GetString(Convert.FromBase64String(Console.ReadLine()));
                    Version version;
                    string digest;
                    string path = Parse(message, installed, out version, out digest);
                    // Keep write and delete sharing denied from hashing through use.
                    string packageFile = FilePath(path);
                    using (var package = File.Open(packageFile, FileMode.Open, FileAccess.Read, FileShare.Read))
                    {
                        Require(Digest(package) == digest);
                        package.Position = 0;
                        if (installed) Require(VersionMatches(packageFile, version));
                        else Extract(package, folder, version);
                        Managed(FilePath(root), installed);
                        Console.WriteLine("READY");
                        Require(Console.ReadLine() == "INSTALL");
                        Require(owner.WaitForExit(20000));
                        Apply(root, folder, installed ? path : null, version, launch, out restored);
                    }
                    try { File.Delete(packageFile); } catch (Exception) { }
                }
                return 0;
            }
            catch (WriterActive) { return 2; }
            catch (Exception)
            {
                if (restored) rollback(root);
                return 1;
            }
            finally { Cleanup(folder); }
        }

        internal static bool IsProbe { get { return Environment.GetEnvironmentVariable(Probe) != null; } }

        internal static void Confirm()
        {
            string id = Environment.GetEnvironmentVariable(Probe);
            if (id == null) return;
            Require(Regex.IsMatch(id, @"\A[a-f0-9]{32}\z"));
            using (var ready = EventWaitHandle.OpenExisting(@"Local\Concentus.Update." + id)) ready.Set();
            Environment.SetEnvironmentVariable(Probe, null);
        }

        internal static bool Launch(string root)
        {
            string id = Guid.NewGuid().ToString("N");
            var start = new ProcessStartInfo(Path.Combine(root, Client)) {
                WorkingDirectory = root, UseShellExecute = false
            };
            start.EnvironmentVariables[Probe] = id;
            using (var ready = new EventWaitHandle(false, EventResetMode.ManualReset, @"Local\Concentus.Update." + id))
            using (var child = Process.Start(start))
            {
                try
                {
                    for (int i = 0; i < 180; i++)
                    {
                        if (child.HasExited) return false;
                        if (ready.WaitOne(250)) return true;
                    }
                    if (!child.HasExited)
                    {
                        child.CloseMainWindow();
                        if (!child.WaitForExit(6000))
                        {
                            child.Kill();
                            if (!child.WaitForExit(6000)) throw new WriterActive();
                        }
                    }
                    return false;
                }
                catch
                {
                    // An unconfirmed process may still have the new files open.
                    throw new WriterActive();
                }
            }
        }
    }
}
