import Foundation
import CoreGraphics

@main
struct WindowLayoutCheck {
    static func main() {
        let external = CGRect(x: -1920, y: -100, width: 1920, height: 1040)
        let manual = CGRect(x: -1500, y: 30, width: 1020, height: 780)
        precondition(WindowLayout.fit(manual, in: external) == manual)
        for area in [external, CGRect(x: 48, y: 12, width: 800, height: 570),
                     CGRect(x: 0, y: 30, width: 420, height: 310)] {
            let stale = CGRect(x: 4200, y: -900, width: 1380, height: 960)
            let frame = WindowLayout.fit(stale, in: area)
            precondition(area.contains(frame))
            precondition(WindowLayout.fit(frame, in: area) == frame)
            let minimum = WindowLayout.minimum(in: area)
            precondition(minimum.width <= area.width && minimum.height <= area.height)
            let panes = WindowLayout.panes(in: minimum.width - 1)
            precondition(panes.left + panes.right <= minimum.width - 1)
        }
        print("Window restoration, display changes and split checks passed.")
    }
}
