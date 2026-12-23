using System;
using System.Drawing;

namespace Concentus
{
    // WinForms reports physical pixels for per-monitor aware windows.
    static class WindowLayout
    {
        internal static int Pixels(int value, int dpi)
        {
            return (value * Math.Max(96, dpi) + 48) / 96;
        }

        internal static Size Minimum(Rectangle work, int dpi)
        {
            return new Size(Math.Min(Pixels(520, dpi), work.Width * 9 / 10),
                Math.Min(Pixels(400, dpi), work.Height * 9 / 10));
        }

        internal static Rectangle Initial(Rectangle work, int dpi)
        {
            int width = Math.Min(Pixels(1440, dpi), work.Width * 9 / 10);
            int height = Math.Min(Pixels(960, dpi), work.Height * 9 / 10);
            return new Rectangle(work.Left + (work.Width - width) / 2,
                work.Top + (work.Height - height) / 2, width, height);
        }

        internal static Rectangle Fit(Rectangle frame, Rectangle work, int dpi)
        {
            Size minimum = Minimum(work, dpi);
            int width = Math.Min(work.Width, Math.Max(minimum.Width, frame.Width));
            int height = Math.Min(work.Height, Math.Max(minimum.Height, frame.Height));
            return new Rectangle(Math.Max(work.Left, Math.Min(frame.Left, work.Right - width)),
                Math.Max(work.Top, Math.Min(frame.Top, work.Bottom - height)), width, height);
        }

        internal static int Divider(int position, int room, int dpi)
        {
            int left = Math.Min(Pixels(260, dpi), room / 2);
            int right = Math.Min(Pixels(200, dpi), room / 2);
            return Math.Max(left, Math.Min(position, room - right));
        }
    }
}
