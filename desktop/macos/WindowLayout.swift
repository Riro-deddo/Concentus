import Foundation
import CoreGraphics

// AppKit frames and visibleFrame already use points, including on Retina displays.
enum WindowLayout {
    static func minimum(in area: CGRect) -> CGSize {
        CGSize(width: min(540, area.width), height: min(420, area.height))
    }

    static func fit(_ frame: CGRect, in area: CGRect) -> CGRect {
        let limit = minimum(in: area)
        let width = min(area.width, max(limit.width, frame.width))
        let height = min(area.height, max(limit.height, frame.height))
        return CGRect(x: max(area.minX, min(frame.minX, area.maxX - width)),
                      y: max(area.minY, min(frame.minY, area.maxY - height)),
                      width: width, height: height)
    }

    static func panes(in room: CGFloat) -> (left: CGFloat, right: CGFloat) {
        let half = max(0, floor(room / 2))
        return (min(260, half), min(240, half))
    }
}
