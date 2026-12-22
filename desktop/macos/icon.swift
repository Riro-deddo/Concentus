// Place the shared transparent export of public/mark.svg on a macOS icon tile.
import Foundation
import CoreGraphics
import ImageIO

let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let markURL = URL(fileURLWithPath: CommandLine.arguments[2])
guard let source = CGImageSourceCreateWithURL(markURL as CFURL, nil),
      let mark = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    fatalError("Failed to read \(markURL.path)")
}
let rgb = CGColorSpace(name: CGColorSpace.sRGB)!

func render(pixels: Int, to url: URL) {
    let context = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
                            bytesPerRow: pixels * 4, space: rgb,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let scale = CGFloat(pixels) / 1024
    context.scaleBy(x: scale, y: scale)
    let rect = CGRect(x: 100, y: 100, width: 824, height: 824)
    let tile = CGPath(roundedRect: rect, cornerWidth: 184, cornerHeight: 184, transform: nil)
    context.saveGState()
    context.setShadow(offset: CGSize(width: 0, height: -16 * scale), blur: 25 * scale,
                      color: CGColor(red: 0.05, green: 0.12, blue: 0.25, alpha: 0.24))
    context.setFillColor(CGColor(gray: 1, alpha: 1))
    context.addPath(tile)
    context.fillPath()
    context.restoreGState()
    context.addPath(tile)
    context.clip()
    let gradient = CGGradient(colorSpace: rgb, colorComponents: [1, 1, 1, 1, 0.90, 0.94, 1, 1],
                              locations: nil, count: 2)!
    context.drawLinearGradient(gradient, start: CGPoint(x: 512, y: rect.maxY),
                               end: CGPoint(x: 512, y: rect.minY), options: [])

    context.interpolationQuality = .high
    context.draw(mark, in: rect.insetBy(dx: 102, dy: 102))

    let output = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(output, context.makeImage()!, nil)
    guard CGImageDestinationFinalize(output) else { fatalError("Failed to write \(url.path)") }
}

for size in [16, 32, 128, 256, 512] {
    let name = "icon_\(size)x\(size)"
    render(pixels: size, to: directory.appendingPathComponent(name + ".png"))
    render(pixels: size * 2, to: directory.appendingPathComponent(name + "@2x.png"))
}
