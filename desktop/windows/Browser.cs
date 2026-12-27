using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Concentus
{
    // Colors follow the workspace's light and dark palettes in style.css.
    sealed class Theme
    {
        internal Color Side, Paper, Ink, Muted, Line, Field, Hover, Blue;

        internal static readonly Theme Light = new Theme { Side = Rgb(0xedf3fa), Paper = Color.White,
            Ink = Rgb(0x1b222d), Muted = Rgb(0x5f6d81), Line = Rgb(0xdce4ef), Field = Rgb(0xf6f9fd),
            Hover = Rgb(0xdfe8f5), Blue = Rgb(0x1249e8) };
        internal static readonly Theme Dark = new Theme { Side = Rgb(0x161e2c), Paper = Rgb(0x181f2f),
            Ink = Rgb(0xeef4ff), Muted = Rgb(0xa5b3ca), Line = Rgb(0x2b374b), Field = Rgb(0x1c2536),
            Hover = Rgb(0x29364d), Blue = Rgb(0x94b7ff) };

        static Color Rgb(int value) { return Color.FromArgb(255, Color.FromArgb(value)); }

        internal static GraphicsPath Round(RectangleF box, float radius)
        {
            float size = Math.Min(radius * 2, Math.Min(box.Width, box.Height));
            var path = new GraphicsPath();
            path.AddArc(box.X, box.Y, size, size, 180, 90);
            path.AddArc(box.Right - size, box.Y, size, size, 270, 90);
            path.AddArc(box.Right - size, box.Bottom - size, size, size, 0, 90);
            path.AddArc(box.X, box.Bottom - size, size, size, 90, 90);
            path.CloseFigure();
            return path;
        }
    }

    sealed class Surface : Panel
    {
        internal Surface() { DoubleBuffered = true; ResizeRedraw = true; }
    }

    // A real Button keeps keyboard and screen reader support under the custom look.
    sealed class FlatButton : Button
    {
        internal Theme Theme = Theme.Light;
        internal string Glyph;
        internal Image Picture;
        internal bool Tab, Active;
        bool over;

        internal FlatButton()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }

        internal Color Fill
        {
            get
            {
                if (Tab && Active) return Theme.Paper;
                return over && Enabled ? Theme.Hover : Parent == null ? Theme.Side : Base;
            }
        }

        Color Base
        {
            get { var owner = Parent as FlatButton; return owner == null ? Parent.BackColor : owner.Fill; }
        }

        void Track()
        {
            // Moving onto a tab's close button still counts as being over the tab.
            bool now = ClientRectangle.Contains(PointToClient(MousePosition));
            if (now == over) return;
            over = now;
            Invalidate(true);
        }

        protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); Track(); }
        // PerformClick ignores hidden controls. The overflow menu invokes the
        // same action even when the toolbar button has no space to appear.
        internal void InvokeFromMenu() { if (Enabled) OnClick(EventArgs.Empty); }
        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            Track();
            var owner = Parent as FlatButton;
            if (owner != null) owner.Track();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            float scale = Workspace.DpiFor(this) / 96f;
            g.Clear(Parent == null ? Theme.Side : Base);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var box = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
            using (var path = Theme.Round(box, 7 * scale))
            {
                using (var brush = new SolidBrush(Fill)) g.FillPath(brush, path);
                bool focus = Focused && ShowFocusCues;
                if (focus || (Tab && Active))
                    using (var pen = new Pen(focus ? Theme.Blue : Theme.Line)) g.DrawPath(pen, path);
            }
            const TextFormatFlags center = TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter |
                TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix;
            if (!Tab)
            {
                TextRenderer.DrawText(g, Glyph, Font, ClientRectangle, Enabled ? Theme.Ink : Theme.Line, center);
                return;
            }
            int icon = (int)(16 * scale), pad = (int)(10 * scale);
            bool narrow = Width < icon + pad * 4;
            var mark = new Rectangle(narrow ? (Width - icon) / 2 : pad, (Height - icon) / 2, icon, icon);
            if (Picture != null)
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.DrawImage(Picture, mark);
            }
            else using (var font = new Font(BrowserPane.IconFont, 10)) TextRenderer.DrawText(g, "\uE774", font, mark, Theme.Muted, center);
            if (narrow) return;
            int left = mark.Right + (int)(7 * scale);
            int right = Controls.Count > 0 && Controls[0].Visible ? Controls[0].Left : Width - pad;
            TextRenderer.DrawText(g, Text, Font, new Rectangle(left, 0, Math.Max(0, right - left), Height),
                Active ? Theme.Ink : Theme.Muted, TextFormatFlags.Left | TextFormatFlags.VerticalCenter |
                TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding | TextFormatFlags.SingleLine);
        }
    }

    // A plain browser beside the workspace. It has its own profile and never
    // receives the desktop credential, host objects or workspace messages.
    sealed class BrowserPane : UserControl
    {
        // Installed with both Windows 10 and Windows 11.
        internal const string IconFont = "Segoe MDL2 Assets";

        sealed class Page
        {
            internal readonly WebView2 View = new WebView2 { Dock = DockStyle.Fill };
            internal readonly string Key = Guid.NewGuid().ToString("N");
            internal FlatButton Tab, Close;
            internal bool Closed, Loading, Fresh;
            internal string PreviewOrigin;
            internal ulong Navigation;
        }

        readonly Surface tabs = new Surface { Dock = DockStyle.Top };
        readonly Surface bar = new Surface { Dock = DockStyle.Top };
        readonly Panel content = new Panel { Dock = DockStyle.Fill };
        readonly Surface blank = new Surface { Dock = DockStyle.Fill };
        readonly TextBox address = new TextBox { BorderStyle = BorderStyle.None };
        readonly ToolTip hints = new ToolTip();
        readonly Font icons = new Font(IconFont, 11), small = new Font(IconFont, 7);
        readonly FlatButton back, forward, reload, add, more, hide, quote;
        readonly List<Page> pages = new List<Page>();
        readonly CoreWebView2Environment environment;
        readonly int workspacePort;
        readonly Func<string, string, Task<bool>> sendQuote;
        internal sealed class HomeList
        {
            public string revision { get; set; }
            public string[] paths { get; set; }
            public bool truncated { get; set; }
        }
        readonly Func<string, string, string, Task<HomeList>> homeAction;
        WebView2 home;
        bool homeReady, homeFailed, english;
        Page shownHome;
        int fileRequest;
        Theme theme = Theme.Light;
        Page current;

        internal event EventHandler HideRequested;
        internal event EventHandler StyleRequested;

        internal BrowserPane(CoreWebView2Environment shared, int port, Func<string, string, Task<bool>> onQuote,
            Func<string, string, string, Task<HomeList>> onHome)
        {
            environment = shared;
            workspacePort = port;
            sendQuote = onQuote;
            homeAction = onHome;
            Font = SystemFonts.MessageBoxFont;
            back = Icon("\uE72B", delegate { Run(core => core.GoBack()); });
            forward = Icon("\uE72A", delegate { Run(core => core.GoForward()); });
            reload = Icon("\uE72C", delegate {
                Run(core => { if (current.Loading) core.Stop(); else core.Reload(); });
            });
            add = Icon("\uE710", delegate { Open(null); });
            more = Icon("\uE70D", ShowTabs);
            hide = Icon("\uE974", RequestHide);
            quote = Icon("", QuoteSelection);
            quote.Font = Font;
            address.KeyDown += (sender, e) => {
                if (e.KeyCode != Keys.Enter && e.KeyCode != Keys.Escape) return;
                e.SuppressKeyPress = true;
                if (e.KeyCode == Keys.Enter) Submit();
                else if (current != null) current.View.Focus();
            };
            address.GotFocus += delegate { bar.Invalidate(); BeginInvoke(new Action(address.SelectAll)); };
            address.LostFocus += delegate { bar.Invalidate(); Refresh(current); };
            bar.Click += delegate { address.Focus(); };
            bar.Paint += PaintBar;
            blank.Paint += PaintBlank;
            tabs.Controls.AddRange(new Control[] { add, more, hide });
            bar.Controls.AddRange(new Control[] { back, forward, reload, address, quote });
            content.Controls.Add(blank);
            // The last docked control is laid out first, so tabs sit above the address.
            Controls.Add(content);
            Controls.Add(bar);
            Controls.Add(tabs);
            SizeChanged += delegate { Arrange(); };
            VisibleChanged += delegate {
                shownHome = null;
                if (Visible) { Arrange(); Refresh(current); }
            };
            tabs.MouseEnter += RequestStyle;
            bar.MouseEnter += RequestStyle;
            english = Desktop.T("zh", "en") == "en";
            Localize();
            SetTheme(false, english);
            Refresh(null);
        }

        internal bool Ready { get { return current != null && current.View.CoreWebView2 != null; } }
        internal bool Empty { get { return pages.Count == 0; } }

        FlatButton Icon(string glyph, EventHandler click)
        {
            var button = new FlatButton { Glyph = glyph, Font = icons, Theme = theme };
            button.Click += click;
            return button;
        }

        string T(string zh, string en) { return english ? en : zh; }

        void Describe(Control button, string label)
        {
            if (button.AccessibleName == label) return;
            button.AccessibleName = label;
            hints.SetToolTip(button, label);
        }

        void Localize()
        {
            Describe(back, T("后退", "Back"));
            Describe(forward, T("前进", "Forward"));
            Describe(add, T("新标签页", "New tab") + " (Ctrl+T)");
            Describe(hide, T("收起浏览器，保留标签页", "Hide browser and keep tabs"));
            Describe(quote, T("引用选中文字", "Quote selection"));
            quote.Glyph = T("引用", "Quote");
            address.AccessibleName = T("搜索或输入网址", "Search or enter address");
            hints.SetToolTip(address, address.AccessibleName + " (Ctrl+L)");
            foreach (var page in pages)
            {
                Describe(page.Close, T("关闭标签页", "Close tab"));
                Refresh(page);
            }
            if (pages.Count == 0) Refresh(null);
            Arrange();
        }

        int Scaled(int value) { return WindowLayout.Pixels(value, Workspace.DpiFor(this)); }

        // Follow the workspace's own light or dark setting, including on websites.
        void RequestStyle(object sender, EventArgs e)
        {
            if (Visible && StyleRequested != null) StyleRequested(this, EventArgs.Empty);
        }

        internal void SetTheme(bool dark, bool en)
        {
            bool languageChanged = english != en;
            bool changed = languageChanged || dark != (theme == Theme.Dark);
            english = en;
            theme = dark ? Theme.Dark : Theme.Light;
            BackColor = content.BackColor = blank.BackColor = bar.BackColor = theme.Paper;
            tabs.BackColor = theme.Side;
            address.BackColor = theme.Field;
            address.ForeColor = theme.Ink;
            foreach (var button in new[] { back, forward, reload, add, more, hide, quote }) button.Theme = theme;
            foreach (var page in pages) Dress(page);
            if (languageChanged) Localize();
            if (home != null) home.DefaultBackgroundColor = theme.Paper;
            if (changed && shownHome != null) SetupHome(false);
            Invalidate(true);
        }

        void Dress(Page page)
        {
            page.Tab.Theme = page.Close.Theme = theme;
            page.View.DefaultBackgroundColor = theme.Paper;
            if (page.View.CoreWebView2 != null)
                page.View.CoreWebView2.Profile.PreferredColorScheme = theme == Theme.Dark
                    ? CoreWebView2PreferredColorScheme.Dark : CoreWebView2PreferredColorScheme.Light;
        }

        internal void Arrange()
        {
            tabs.Height = Scaled(42);
            bar.Height = Scaled(48);
            int gap = Scaled(4), pad = Scaled(8), side = Scaled(30), top = (tabs.Height - side) / 2;
            int label = Math.Max(Scaled(48), TextRenderer.MeasureText(quote.Glyph, Font).Width + gap);
            // Reserve space for the address, including its rounded border. Move
            // actions that no longer fit to the tab menu instead of covering it.
            int free = bar.Width - 2 * pad - Scaled(20) - Scaled(32) - Scaled(18);
            bool showQuote = free >= label;
            bool showReload = free >= label + side + Scaled(2);
            bool showHistory = bar.Width >= Scaled(244) && free >= label + 3 * (side + Scaled(2));
            bool compact = tabs.Width < 2 * pad + 3 * (side + gap) + Scaled(24) + gap || !showReload;
            bool showAdd = tabs.Width >= 2 * pad + 3 * side + 2 * gap;
            int room = tabs.Width - pad * 2 - (side + gap) * 2;
            // A single tab can fit even when its navigation buttons do not.
            bool overflow = compact || !showHistory || room < pages.Count * (Scaled(80) + gap);
            if (overflow) room -= side + gap;
            int visible = compact ? 0 : overflow ? Math.Max(1, room / (Scaled(80) + gap)) : pages.Count;
            int first = Math.Max(0, pages.IndexOf(current) - visible + 1);
            int width = visible == 0 ? 0 :
                Math.Max(Scaled(24), Math.Min(Scaled(190), room / visible - gap));
            int x = pad;
            for (int i = 0; i < pages.Count; i++)
            {
                var page = pages[i];
                page.Tab.Visible = i >= first && i < first + visible;
                if (!page.Tab.Visible) continue;
                page.Tab.SetBounds(x, top, width, side);
                int close = Scaled(20);
                page.Close.Visible = width >= Scaled(84) || (page == current && width >= Scaled(60));
                page.Close.SetBounds(width - close - Scaled(6), (side - close) / 2, close, close);
                x += width + gap;
            }
            int edge = Math.Min(pad, tabs.Width / 12);
            int icon = Math.Max(1, Math.Min(side, (tabs.Width - edge * 2 - gap) / 2));
            add.Visible = showAdd;
            add.SetBounds(x, top, side, side);
            hide.SetBounds(tabs.Width - icon - edge, top, icon, side);
            more.Visible = overflow;
            Describe(more, showHistory ? T("所有标签页", "All tabs") : T("标签页与导航", "Tabs and navigation"));
            more.SetBounds(hide.Left - icon - gap, top, icon, side);
            top = (bar.Height - side) / 2;
            x = pad;
            back.Visible = forward.Visible = showHistory;
            reload.Visible = showReload;
            foreach (var button in new[] { back, forward, reload })
            {
                if (!button.Visible) continue;
                button.SetBounds(x, top, side, side);
                x += side + Scaled(2);
            }
            quote.Visible = showQuote;
            quote.SetBounds(bar.Width - pad - label, top, label, side);
            int right = showQuote ? quote.Left - Scaled(18) : bar.Width - Math.Min(Scaled(20), bar.Width / 3);
            x = showQuote ? x + Scaled(20) : bar.Width - right;
            address.SetBounds(x, (bar.Height - address.PreferredHeight) / 2,
                Math.Max(1, right - x), address.PreferredHeight);
            bar.Invalidate();
        }

        ContextMenuStrip TabMenu()
        {
            var menu = new ContextMenuStrip { ShowImageMargin = false, ShowCheckMargin = true };
            foreach (var button in new[] { add, back, forward, reload, quote })
            {
                if (button.Visible || (!bar.Visible && button != add)) continue;
                var item = menu.Items.Add(button.AccessibleName);
                item.Enabled = button.Enabled;
                item.Click += delegate { button.InvokeFromMenu(); };
            }
            if (current != null && !current.Close.Visible)
                menu.Items.Add(T("关闭当前标签页", "Close current tab"), null,
                    delegate { if (current != null) Defer(current); });
            if (menu.Items.Count > 0) menu.Items.Add(new ToolStripSeparator());
            foreach (var page in pages)
            {
                var title = page.Tab.Text;
                var item = new ToolStripMenuItem((title.Length > 52 ? title.Substring(0, 52) + "…" : title).Replace("&", "&&"));
                item.Checked = current == page;
                item.Click += delegate { if (!page.Closed) Select(page); };
                menu.Items.Add(item);
            }
            return menu;
        }

        void ShowTabs(object sender, EventArgs e)
        {
            var menu = TabMenu();
            menu.Closed += delegate { menu.Dispose(); };
            menu.Show(more, new Point(0, more.Height));
        }

        void RequestHide(object sender, EventArgs e)
        {
            if (HideRequested != null) HideRequested(this, EventArgs.Empty);
        }

        // WebView2 blocks the browser process while handling accelerators.
        // Defer work and keep shortcuts scoped to controls inside this pane.
        bool Shortcut(Keys keys)
        {
            Action action;
            switch (keys)
            {
                case Keys.Control | Keys.L: action = FocusAddress; break;
                case Keys.Control | Keys.T: action = () => Open(null); break;
                case Keys.Control | Keys.W: action = () => { if (current != null) Remove(current); }; break;
                case Keys.Control | Keys.R: action = () => Run(core => core.Reload()); break;
                case Keys.Control | Keys.Tab:
                case Keys.Control | Keys.Shift | Keys.Tab:
                    action = () => {
                        int jump = (keys & Keys.Shift) != 0 ? -1 : 1;
                        if (pages.Count != 0) Select(pages[(pages.IndexOf(current) + jump + pages.Count) % pages.Count]);
                    };
                    break;
                default: return false;
            }
            BeginInvoke(new Action(() => { if (!IsDisposed && Visible) action(); }));
            return true;
        }

        protected override bool ProcessCmdKey(ref Message message, Keys keys)
        {
            return Shortcut(keys) || base.ProcessCmdKey(ref message, keys);
        }

        void PaintBar(object sender, PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            int height = Scaled(32);
            var box = new RectangleF(address.Left - Scaled(14), (bar.Height - height) / 2f, address.Width + Scaled(28), height);
            using (var path = Theme.Round(box, height / 2f))
            {
                using (var brush = new SolidBrush(theme.Field)) g.FillPath(brush, path);
                using (var pen = new Pen(address.Focused ? theme.Blue : theme.Line, address.Focused ? 1.6f : 1)) g.DrawPath(pen, path);
            }
            using (var pen = new Pen(theme.Line)) g.DrawLine(pen, 0, bar.Height - 1, bar.Width, bar.Height - 1);
        }

        void PaintBlank(object sender, PaintEventArgs e)
        {
            if (current != null && current.Fresh && !homeFailed) return;
            int middle = blank.Height * 2 / 5;
            string text = current != null && current.Loading ? T("正在打开…", "Opening…")
                : T("在上方搜索或输入网址", "Search or enter an address above");
            using (var large = new Font(IconFont, 30))
                TextRenderer.DrawText(e.Graphics, "\uE774", large, new Rectangle(0, middle - Scaled(64), blank.Width, Scaled(56)),
                    theme.Line, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            TextRenderer.DrawText(e.Graphics, text, Font, new Rectangle(0, middle, blank.Width, Scaled(28)),
                theme.Muted, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
        }

        // The start surface is an isolated, in-memory document. It never hosts
        // a website, and a website never receives its messages or file names.
        async void LoadHome()
        {
            try
            {
                string html = File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,
                    "app", "dist", "browser-home.html"));
                home = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = theme.Paper,
                    AllowExternalDrop = false };
                blank.Controls.Add(home);
                var options = environment.CreateCoreWebView2ControllerOptions();
                options.ProfileName = "BrowserHome";
                options.IsInPrivateModeEnabled = true;
                await home.EnsureCoreWebView2Async(environment, options);
                if (IsDisposed || home.IsDisposed) return;
                var core = home.CoreWebView2;
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.IsWebMessageEnabled = true;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsPasswordAutosaveEnabled = false;
                core.Settings.IsGeneralAutofillEnabled = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                // NavigateToString reports the UTF-8 data URL while starting,
                // then about:blank as the committed document and message origin.
                string initial = "data:text/html;charset=utf-8;base64," +
                    Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(html));
                core.NavigationStarting += (s, e) => {
                    e.Cancel = initial == null || (e.Uri != initial && e.Uri != "about:blank");
                    initial = null;
                };
                core.FrameNavigationStarting += (s, e) => e.Cancel = true;
                core.NewWindowRequested += (s, e) => e.Handled = true;
                core.DownloadStarting += (s, e) => e.Cancel = true;
                core.PermissionRequested += (s, e) => e.State = CoreWebView2PermissionState.Deny;
                core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                    CoreWebView2WebResourceRequestSourceKinds.All);
                core.WebResourceRequested += (s, e) => {
                    string uri = e.Request.Uri;
                    if (uri == "about:blank" || uri.StartsWith("data:", StringComparison.Ordinal)) return;
                    if (e.ResourceContext == CoreWebView2WebResourceContext.Image &&
                        uri.StartsWith("blob:null/", StringComparison.Ordinal)) return;
                    e.Response = environment.CreateWebResourceResponse(Stream.Null, 403, "Forbidden", "");
                };
                home.KeyDown += (s, e) => { if (Shortcut(e.KeyData)) e.Handled = true; };
                home.MouseEnter += RequestStyle;
                core.WebMessageReceived += HomeMessage;
                core.NavigateToString(html);
                await Task.Delay(8000);
                if (!homeReady) HomeUnavailable();
            }
            catch (Exception) { HomeUnavailable(); }
        }

        void HomeUnavailable()
        {
            if (IsDisposed || homeFailed) return;
            homeFailed = true;
            homeReady = false;
            if (home != null) { home.Dispose(); home = null; }
            Refresh(current);
            if (Visible && current != null && current.Fresh) FocusAddress();
        }

        static string Json(object data)
        {
            return new JavaScriptSerializer().Serialize(data).Replace("\u2028", "\\u2028").Replace("\u2029", "\\u2029");
        }

        async void HomeScript(string script)
        {
            if (!homeReady || IsDisposed) return;
            try { await home.CoreWebView2.ExecuteScriptAsync(script); }
            catch (Exception) { HomeUnavailable(); }
        }

        void SetupHome(bool focus)
        {
            shownHome = current;
            if (focus) home.Focus();
            HomeScript("window.homeSetup(" + Json(new {
                dark = theme == Theme.Dark, en = english, key = current.Key, focus
            }) + ")");
        }

        void FocusAddress()
        {
            if (shownHome != null)
            {
                home.Focus();
                HomeScript("window.homeFocus()");
            }
            else { address.Focus(); address.SelectAll(); }
        }

        void ReleaseHome(Page page)
        {
            if (!page.Fresh) return;
            page.Fresh = false;
            if (shownHome == page) shownHome = null;
            HomeScript("window.homeDrop(" + Json(page.Key) + ")");
        }

        async void HomeMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                if (IsDisposed || home == null || e.Source != "about:blank" || home.CoreWebView2.Source != e.Source) return;
                var raw = e.TryGetWebMessageAsString();
                if (String.IsNullOrEmpty(raw) || raw.Length > 16384) return;
                var data = new JavaScriptSerializer { RecursionLimit = 4 }.Deserialize<Dictionary<string, string>>(raw);
                string action, value, key;
                if (data == null || !data.TryGetValue("action", out action)) return;
                if (action == "ready" && !homeReady)
                {
                    homeReady = true;
                    Refresh(current);
                    return;
                }
                var page = current;
                if (page == null || page != shownHome || !home.Visible || !page.Fresh || page.Loading ||
                    !data.TryGetValue("key", out key) || key != page.Key) return;
                data.TryGetValue("value", out value);
                if (value != null && (value.Length > 8192 || value.IndexOf('\0') >= 0)) return;
                if (action == "navigate")
                {
                    if (!String.IsNullOrWhiteSpace(value)) Navigate(value);
                    return;
                }
                string revision;
                if (!data.TryGetValue("revision", out revision) || revision == null) revision = "";
                if (revision.Length > 80) return;
                if (action == "file" || action == "matches")
                {
                    if (revision.Length == 0 || String.IsNullOrEmpty(value) ||
                        value.Length > (action == "file" ? 240 : 4096)) return;
                }
                else if (action != "files" && action != "chat" && action != "workspace" && action != "search") return;
                var request = action == "files" ? ++fileRequest : fileRequest;
                var files = await homeAction(action, value ?? "", revision);
                if (action == "files" && request == fileRequest && page == shownHome && !IsDisposed &&
                    home.Visible && files.revision != revision)
                    HomeScript("window.homeFiles(" + Json(files) + "," + Json(page.Key) + ")");
            }
            catch (Exception) { /* Ignore malformed messages and stale in-flight replies. */ }
        }

        void Run(Action<CoreWebView2> action)
        {
            if (current != null && current.View.CoreWebView2 != null) action(current.View.CoreWebView2);
        }

        // Only explicit input in the address bar or local home may start a loopback preview.
        // Links, redirects and pop-ups must never opt a tab in on their own.
        static bool Local(Uri uri)
        {
            string host = uri.Host.TrimEnd('.').ToLowerInvariant();
            return uri.IsLoopback || host == "localhost" || host.EndsWith(".localhost", StringComparison.Ordinal) ||
                host == "[::]" || host.StartsWith("[::ffff:", StringComparison.Ordinal) ||
                (uri.HostNameType == UriHostNameType.IPv4 && (host.StartsWith("127.") || host.StartsWith("0.")));
        }

        internal static bool Allowed(string address)
        {
            if (address == "about:blank") return true;
            if (address.StartsWith("blob:https://", StringComparison.Ordinal)) address = address.Substring(5);
            Uri uri;
            return Uri.TryCreate(address, UriKind.Absolute, out uri) &&
                (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp) &&
                uri.UserInfo.Length == 0 && !Local(uri);
        }

        static bool SamePreview(string address, string origin)
        {
            Uri uri;
            return origin != null && Uri.TryCreate(address, UriKind.Absolute, out uri) &&
                uri.UserInfo.Length == 0 && uri.GetLeftPart(UriPartial.Authority) == origin;
        }

        string Resolve(string text, out string preview)
        {
            preview = null;
            text = text.Trim();
            if (text.Length == 0) return null;
            Uri uri;
            const RegexOptions flags = RegexOptions.CultureInvariant | RegexOptions.IgnoreCase;
            var match = Regex.Match(text, @"^(?:https?://)?(localhost|127\.0\.0\.1):[0-9]{1,5}(?:[/?#]|$)", flags);
            if (match.Success)
            {
                string target = text.StartsWith("http", StringComparison.OrdinalIgnoreCase) ? text : "http://" + text;
                if (!Uri.TryCreate(target, UriKind.Absolute, out uri) || uri.Port < 1 || uri.Port == workspacePort ||
                    uri.UserInfo.Length != 0 || !uri.Host.Equals(match.Groups[1].Value, StringComparison.OrdinalIgnoreCase))
                    return null;
                preview = uri.GetLeftPart(UriPartial.Authority);
                return uri.AbsoluteUri;
            }
            if (Regex.IsMatch(text, @"^(?:localhost\b|127\.|\[?::1|0\.0\.0\.0|javascript:|data:|file:|(?:[a-z]:|~|\.{1,2})?[\\/])", flags))
                return null;
            if (text.IndexOf("://", StringComparison.Ordinal) > 0)
                return Allowed(text) && Uri.TryCreate(text, UriKind.Absolute, out uri) ? uri.AbsoluteUri : null;
            if (text.IndexOf(' ') < 0 && text.IndexOf('.') > 0 &&
                Uri.TryCreate("https://" + text, UriKind.Absolute, out uri))
                return Allowed(uri.AbsoluteUri) ? uri.AbsoluteUri : null;
            return "https://www.google.com/search?q=" + Uri.EscapeDataString(text);
        }

        void Notice(Control control, string message)
        {
            if (Visible && !IsDisposed) hints.Show(message, control, control.Width / 2, control.Height + Scaled(6), 3500);
        }

        void Submit() { Navigate(address.Text); }

        async void Navigate(string text)
        {
            if (!Ready) return;
            string preview;
            var target = Resolve(text, out preview);
            if (target == null)
            {
                const string zh = "无法打开此地址。预览请使用其他端口，如 localhost:5173。";
                const string en = "Cannot open this address. Use a different preview port, e.g. localhost:5173.";
                if (shownHome != null)
                    HomeScript("window.homeError(" + Json(english ? en : zh) + "," + Json(current.Key) + ")");
                else Notice(address, T(zh, en));
                return;
            }
            // Never grant a remote document or its blank popup access to a
            // local origin, even during the transition into a preview.
            var page = current;
            if (preview != null && (!page.Fresh || page.Loading || !IsBlank(page)))
                page = await Create();
            if (page == null || page.Closed) return;
            page.PreviewOrigin = preview;
            ReleaseHome(page);
            page.View.CoreWebView2.Navigate(target);
            if (page == current) page.View.Focus();
        }

        // Read only the user's active selection, never a page body or a field value.
        // Nothing is installed into the page and web messages remain disabled.
        const string SelectionScript = @"(() => {
            const selection = window.getSelection();
            if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return '';
            const fields = 'input,textarea,select,[contenteditable],[role=textbox],iframe';
            const range = selection.getRangeAt(0);
            if (document.activeElement?.closest(fields) ||
                Array.from(document.querySelectorAll(fields)).some(node => range.intersectsNode(node))) return '';
            const text = selection.toString().trim();
            return text.length > 4000 ? null : text;
        })()";

        async void QuoteSelection(object sender, EventArgs e)
        {
            var page = current;
            if (!Ready || page.Loading) return;
            var core = page.View.CoreWebView2;
            var source = core.Source;
            var navigation = page.Navigation;
            Uri uri;
            if (!Uri.TryCreate(source, UriKind.Absolute, out uri) ||
                (uri.Scheme != "http" && uri.Scheme != "https")) return;
            try
            {
                var result = await core.ExecuteScriptAsync(SelectionScript);
                if (page.Closed || current != page || !Visible || page.Navigation != navigation || source != core.Source)
                    return;
                if (result != "null" && !result.StartsWith("\"", StringComparison.Ordinal))
                    throw new FormatException();
                var text = new JavaScriptSerializer().Deserialize<string>(result);
                if (text == null || text.Length > 4000)
                {
                    Notice(quote, T("请将选区缩短至 4000 字符以内。", "Select up to 4,000 characters."));
                    return;
                }
                if (String.IsNullOrWhiteSpace(text))
                {
                    Notice(quote, T("请先选中网页正文。", "Select text on the page first."));
                    return;
                }
                if (await sendQuote(uri.Host, text)) return;
            }
            catch (Exception) { }
            Notice(quote, T("无法引用，请重试。", "Could not quote this selection. Try again."));
        }

        static bool IsBlank(Page page)
        {
            var core = page.View.CoreWebView2;
            return core == null || core.Source.Length == 0 || core.Source == "about:blank";
        }

        internal async void Open(string target)
        {
            if (target != null && !Allowed(target)) return;
            // Fill an unused tab first. Otherwise keep pages that may still be answering.
            var page = target != null && Ready && current.Fresh && IsBlank(current) && !current.Loading
                ? current : await Create(target == null);
            if (page == null) return;
            if (target != null) page.View.CoreWebView2.Navigate(target);
            else if (page == current && homeFailed) FocusAddress();
        }

        async Task<Page> Create(bool fresh = false)
        {
            var page = new Page { Fresh = fresh };
            page.Tab = new FlatButton { Tab = true, Font = Font };
            page.Close = new FlatButton { Glyph = "\uE711", Font = small };
            page.Tab.Controls.Add(page.Close);
            page.Tab.Click += delegate { Select(page); };
            page.Tab.MouseUp += (sender, e) => { if (e.Button == MouseButtons.Middle) Defer(page); };
            page.Close.Click += delegate { Defer(page); };
            Describe(page.Close, T("关闭标签页", "Close tab"));
            pages.Add(page);
            tabs.Controls.Add(page.Tab);
            content.Controls.Add(page.View);
            Dress(page);
            Select(page);
            try
            {
                var options = environment.CreateCoreWebView2ControllerOptions();
                options.ProfileName = "SideBrowser";
                await page.View.EnsureCoreWebView2Async(environment, options);
            }
            catch (Exception)
            {
                if (!page.Closed && !IsDisposed) Remove(page);
                return null;
            }
            if (page.Closed || IsDisposed) return null;
            Configure(page);
            Refresh(page);
            return page;
        }

        void Configure(Page page)
        {
            var core = page.View.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            Dress(page);
            page.View.KeyDown += (sender, e) => { if (page == current && Shortcut(e.KeyData)) e.Handled = true; };
            page.View.MouseEnter += RequestStyle;
            core.NavigationStarting += (sender, e) => {
                if (!SamePreview(e.Uri, page.PreviewOrigin))
                {
                    if (!Allowed(e.Uri)) { e.Cancel = true; return; }
                    page.PreviewOrigin = null;
                }
                ReleaseHome(page);
                page.Navigation = e.NavigationId;
                page.Loading = true;
                Refresh(page);
            };
            core.FrameNavigationStarting += (sender, e) => {
                Uri uri;
                if (Uri.TryCreate(e.Uri, UriKind.Absolute, out uri) && Local(uri) && !SamePreview(e.Uri, page.PreviewOrigin))
                    e.Cancel = true;
            };
            core.NavigationCompleted += (sender, e) => {
                if (page.Navigation == e.NavigationId) { page.Loading = false; Refresh(page); }
            };
            core.SourceChanged += delegate { Refresh(page); };
            core.HistoryChanged += delegate { Refresh(page); };
            core.DocumentTitleChanged += delegate { Refresh(page); };
            core.FaviconChanged += delegate { LoadIcon(page); };
            core.WindowCloseRequested += delegate { Defer(page); };
            core.PermissionRequested += (sender, e) => {
                if (e.PermissionKind != CoreWebView2PermissionKind.ClipboardRead)
                    e.State = CoreWebView2PermissionState.Deny;
            };
            core.NewWindowRequested += async (sender, e) => {
                // Attach the requested window so sign-in pop-ups keep their opener.
                e.Handled = true;
                if (!e.IsUserInitiated || (e.Uri.Length > 0 && !Allowed(e.Uri))) return;
                var deferral = e.GetDeferral();
                try
                {
                    var next = await Create();
                    if (next != null) e.NewWindow = next.View.CoreWebView2;
                }
                finally { deferral.Complete(); }
            };
        }

        async void LoadIcon(Page page)
        {
            Image picture = null;
            try
            {
                using (var stream = await page.View.CoreWebView2.GetFaviconAsync(CoreWebView2FaviconImageFormat.Png))
                using (var image = Image.FromStream(stream)) picture = new Bitmap(image);
            }
            catch (Exception) { }
            if (page.Closed || IsDisposed)
            {
                if (picture != null) picture.Dispose();
                return;
            }
            var old = page.Tab.Picture;
            page.Tab.Picture = picture;
            page.Tab.Invalidate();
            if (old != null) old.Dispose();
        }

        void Select(Page page)
        {
            current = page;
            foreach (var item in pages)
            {
                item.Tab.Active = item == page;
                item.View.Visible = item == page;
            }
            Arrange();
            tabs.Invalidate(true);
            Refresh(page);
        }

        // Never dispose a control from inside its own event.
        void Defer(Page page) { BeginInvoke(new Action(() => Remove(page))); }

        void Remove(Page page)
        {
            if (page.Closed) return;
            ReleaseHome(page);
            page.Closed = true;
            int index = pages.IndexOf(page);
            pages.Remove(page);
            tabs.Controls.Remove(page.Tab);
            content.Controls.Remove(page.View);
            page.View.Dispose();
            if (page.Tab.Picture != null) page.Tab.Picture.Dispose();
            page.Tab.Dispose();
            if (current != page) { Arrange(); return; }
            current = null;
            if (pages.Count > 0) Select(pages[Math.Min(index, pages.Count - 1)]);
            else
            {
                Arrange();
                Refresh(null);
                RequestHide(this, EventArgs.Empty);
            }
        }

        void Refresh(Page page)
        {
            if (page != null && page.Closed) return;
            var core = page == null ? null : page.View.CoreWebView2;
            bool unused = page == null || IsBlank(page);
            if (page != null)
            {
                string title = unused || core.DocumentTitle.Length == 0 ? T("新标签页", "New tab") : core.DocumentTitle;
                page.Tab.Text = page.Tab.AccessibleName = title;
                hints.SetToolTip(page.Tab, title);
                page.Tab.Invalidate();
            }
            if (page != current) return;
            back.Enabled = core != null && core.CanGoBack;
            forward.Enabled = core != null && core.CanGoForward;
            bool loading = page != null && page.Loading;
            reload.Enabled = !unused || loading;
            reload.Glyph = loading ? "\uE711" : "\uE72C";
            Describe(reload, loading ? T("停止加载", "Stop loading") : T("刷新", "Reload") + " (Ctrl+R)");
            reload.Invalidate();
            quote.Enabled = !unused && !loading && (core.Source.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                core.Source.StartsWith("https://", StringComparison.OrdinalIgnoreCase));
            if (!address.Focused || core == null) address.Text = unused ? "" : core.Source;
            blank.Visible = unused;
            if (unused) { blank.BringToFront(); blank.Invalidate(); }
            bool start = page != null && page.Fresh && unused && !loading && !homeFailed;
            bar.Visible = !start;
            if (home != null) home.Visible = start;
            if (!start) shownHome = null;
            else if (Ready && Visible)
            {
                if (home == null) LoadHome();
                else if (homeReady && shownHome != page) SetupHome(true);
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                foreach (var page in pages) { page.Closed = true; page.View.Dispose(); }
                hints.Dispose();
            }
            base.Dispose(disposing);
            if (disposing) { icons.Dispose(); small.Dispose(); }
        }
    }
}
