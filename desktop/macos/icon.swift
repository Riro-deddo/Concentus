// Place the shared transparent exports on a macOS icon tile.
import Foundation
import CoreGraphics
import ImageIO

let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
func readImage(_ url: URL) -> CGImage {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        fatalError("Failed to read \(url.path)")
    }
    return image
}
let markURL = URL(fileURLWithPath: CommandLine.arguments[2])
let mark = readImage(markURL)
let small = readImage(markURL.deletingLastPathComponent().appendingPathComponent("mark-small.png"))
let rgb = CGColorSpace(name: CGColorSpace.sRGB)!

func render(pixels: Int) -> CGImage {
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
    // The artwork occupies just 620/1024 of the tile, or 19.4 px on a 32 px tile.
    context.draw(pixels <= 32 ? small : mark, in: rect.insetBy(dx: 102, dy: 102))
    return context.makeImage()!
}

func write(pixels: Int, to url: URL) {
    let output = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(output, render(pixels: pixels), nil)
    guard CGImageDestinationFinalize(output) else { fatalError("Failed to write \(url.path)") }
}

// Compare decoded pixels, not PNG metadata or compression across runner architectures.
func samples(_ image: CGImage) -> Data {
    let side = min(64, image.width)
    let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8,
                            bytesPerRow: side * 4, space: rgb,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: CGFloat(side), height: CGFloat(side)))
    return context.makeImage()!.dataProvider!.data! as Data
}

if CommandLine.arguments.contains("--verify") {
    // Test both ends of the icon set. Intermediate dimensions may appear under @2x aliases.
    for (pixels, file) in [(16, "icon_16x16.png"), (1024, "icon_512x512@2x.png")] {
        let actual = readImage(directory.appendingPathComponent(file))
        precondition(actual.width == pixels && actual.height == pixels, "Unexpected icon size: \(file)")
        let expected = samples(render(pixels: pixels))
        var error = 0
        for (a, b) in zip(samples(actual), expected) { error += abs(Int(a) - Int(b)) }
        precondition(error <= 3 * expected.count, "Packaged artwork differs from source: \(file)")
    }
    print("Verified small and Retina icons decoded from the installed app.")
} else {
    for size in [16, 32, 128, 256, 512] {
        let name = "icon_\(size)x\(size)"
        write(pixels: size, to: directory.appendingPathComponent(name + ".png"))
        write(pixels: size * 2, to: directory.appendingPathComponent(name + "@2x.png"))
    }
}
