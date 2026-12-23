using System;
using System.Drawing;
using Concentus;

static class WindowLayoutCheck
{
    static void Require(bool condition, string detail)
    {
        if (!condition) throw new InvalidOperationException(detail);
    }

    static void Main()
    {
        var large = new Rectangle(0, 32, 3840, 2080);
        Require(WindowLayout.Initial(large, 192).Size == new Size(2880, 1872), "4K at 200%");
        var secondary = new Rectangle(-1920, -100, 1920, 1040);
        Require(WindowLayout.Initial(secondary, 144) == new Rectangle(-1824, -48, 1728, 936), "secondary");
        var manual = new Rectangle(-1500, 0, 1050, 700);
        Require(WindowLayout.Fit(manual, secondary, 120) == manual, "preserve user placement");
        foreach (var area in new[] { large, secondary, new Rectangle(56, 20, 800, 520),
            new Rectangle(0, 0, 420, 310), new Rectangle(-1024, 0, 1024, 720) })
        foreach (int dpi in new[] { 96, 120, 144, 192, 240, 288 })
        {
            var initial = WindowLayout.Initial(area, dpi);
            var restored = WindowLayout.Fit(new Rectangle(3990, -2200, 1600, 1100), area, dpi);
            Require(area.Contains(initial) && area.Contains(restored), "work area overflow");
            Require(WindowLayout.Fit(initial, area, dpi) == initial, "minimum size exceeds launch size");
            Require(WindowLayout.Fit(restored, area, dpi) == restored, "placement drift");
            int room = initial.Width - 16;
            int low = WindowLayout.Divider(0, room, dpi);
            int high = WindowLayout.Divider(room, room, dpi);
            Require(low > 0 && high < room && low <= high, "empty browser or workspace");
        }
        Require(WindowLayout.Divider(795, 1200, 96) == 795, "preserve manual split");
        Console.WriteLine("Window placement, DPI and split checks passed.");
    }
}
