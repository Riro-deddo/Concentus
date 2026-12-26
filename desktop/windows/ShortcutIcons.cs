using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Threading;

namespace Concentus
{
    // The updater that launches this copy can predate the new artwork. Migrate
    // the link here, after successful startup, without involving the old helper.
    static class ShortcutIcons
    {
        [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
        class ShellLink { }

        // IShellLinkW vtable through SetIconLocation. Never call Resolve:
        // it can search for a missing target, display UI, or follow a move.
        [ComImport, Guid("000214F9-0000-0000-C000-000000000046"),
            InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface ILink
        {
            [PreserveSig] int GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path,
                int count, IntPtr findData, uint flags);
            void GetIDList();
            void SetIDList();
            void GetDescription();
            void SetDescription();
            void GetWorkingDirectory();
            void SetWorkingDirectory();
            void GetArguments();
            void SetArguments();
            void GetHotkey();
            void SetHotkey();
            void GetShowCmd();
            void SetShowCmd();
            void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path,
                int count, out int index);
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        }

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        static extern void SHChangeNotify(uint change, uint flags, string item, IntPtr other);

        static void Notify(string item)
        {
            // SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT. Do not flush
            // the global icon cache or restart Explorer.
            SHChangeNotify(0x2000, 0x2005, item, IntPtr.Zero);
        }

        internal static string[] Folders()
        {
            return new[] { Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                Environment.GetFolderPath(Environment.SpecialFolder.Programs) };
        }

        internal static Thread Start(string root, Func<string[]> folders)
        {
            // A redirected desktop can be offline. Shell I/O must never hold
            // up the workbench, the update handshake or a user's exit.
            var worker = new Thread(() => {
                try
                {
                    string exe = Path.Combine(root, "Concentus.exe");
                    string icon = Path.Combine(root, "Concentus.ico");
                    if (!File.Exists(exe) || !File.Exists(icon)) return;
                    Notify(exe);
                    Notify(icon);
                    foreach (string folder in folders())
                    {
                        if (String.IsNullOrEmpty(folder)) continue;
                        try { Refresh(Path.Combine(folder, "Concentus.lnk"), exe, icon); }
                        catch (Exception) { /* Missing, unreadable or locked. Retry next launch. */ }
                    }
                }
                catch (Exception) { /* Shell integration is optional. */ }
            });
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.STA);
            worker.Start();
            return worker;
        }

        static void Refresh(string path, string exe, string icon)
        {
            var info = new FileInfo(path);
            const FileAttributes skip = FileAttributes.ReparsePoint | FileAttributes.ReadOnly;
            if (!info.Exists || (info.Attributes & skip) != 0 || info.Length > 1024 * 1024) return;
            DateTime stamp = info.LastWriteTimeUtc;
            long size = info.Length;
            var same = StringComparer.OrdinalIgnoreCase;
            var link = (ILink)new ShellLink();
            string temp = null;
            try
            {
                var file = (IPersistFile)link;
                file.Load(path, 0);
                var target = new StringBuilder(32768);
                if (link.GetPath(target, target.Capacity, IntPtr.Zero, 4) != 0 ||
                    !same.Equals(target.ToString(), exe)) return;
                var source = new StringBuilder(32768);
                int index;
                link.GetIconLocation(source, source.Capacity, out index);
                if (index != 0) return;
                if (!same.Equals(source.ToString(), icon))
                {
                    if (source.Length != 0 && !same.Equals(source.ToString(), exe)) return;
                    // Save the existing ShellLink, including its arguments, hotkey,
                    // working directory and metadata. Never create a missing link.
                    temp = Path.Combine(info.DirectoryName, ".concentus-" + Guid.NewGuid().ToString("N") + ".lnk");
                    link.SetIconLocation(icon, 0);
                    file.Save(temp, false);
                    info.Refresh();
                    if (!info.Exists || (info.Attributes & skip) != 0 ||
                        info.LastWriteTimeUtc != stamp || info.Length != size) return;
                    File.Replace(temp, path, null);
                    temp = null;
                }
                Notify(path);
            }
            finally
            {
                Marshal.ReleaseComObject(link);
                if (temp != null) File.Delete(temp);
            }
        }
    }
}
