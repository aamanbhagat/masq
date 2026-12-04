// Draws Masq's app icon and writes app/Resources/Masq.icns.
// Run from the repository root: swiftc -O scripts/make-icon.swift -o /tmp/make-icon && /tmp/make-icon
import AppKit
import SwiftUI

/// The icon at one size, in pixels. Drawn on a 1024 grid and scaled.
func draw(_ pixels: Int) -> NSBitmapImageRep {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                               colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    let ctx = NSGraphicsContext(bitmapImageRep: rep)!.cgContext
    ctx.scaleBy(x: CGFloat(pixels) / 1024, y: CGFloat(pixels) / 1024)
    let space = CGColorSpace(name: CGColorSpace.sRGB)!
    func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGColor { CGColor(colorSpace: space, components: [r, g, b, a])! }

    // The plate: Apple's icon shape, 824 points across on the 1024 grid, with its soft shadow.
    let plate = Path(roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerRadius: 185, style: .continuous).cgPath
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 22, color: color(0, 0, 0, 0.32))
    ctx.addPath(plate)
    ctx.setFillColor(color(0.13, 0.15, 0.42))
    ctx.fillPath()
    ctx.restoreGState()

    ctx.saveGState()
    ctx.addPath(plate)
    ctx.clip()
    let fill = CGGradient(colorsSpace: space, colors: [color(0.40, 0.46, 0.98), color(0.22, 0.24, 0.72), color(0.11, 0.12, 0.38)] as CFArray, locations: [0, 0.5, 1])!
    ctx.drawLinearGradient(fill, start: CGPoint(x: 512, y: 924), end: CGPoint(x: 512, y: 100), options: [])
    let glow = CGGradient(colorsSpace: space, colors: [color(1, 1, 1, 0.20), color(1, 1, 1, 0)] as CFArray, locations: [0, 1])!
    ctx.drawRadialGradient(glow, startCenter: CGPoint(x: 330, y: 900), startRadius: 0, endCenter: CGPoint(x: 330, y: 900), endRadius: 620, options: [])
    ctx.restoreGState()

    // The mask: one outline, mirrored, with two eyes cut out of it.
    let cx: CGFloat = 512, cy: CGFloat = 512
    func half(_ side: CGFloat) -> CGMutablePath {
        let p = CGMutablePath()
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: cx + side * x, y: cy + y) }
        p.move(to: pt(0, 58))
        p.addCurve(to: pt(176, 128), control1: pt(50, 60), control2: pt(104, 128))
        p.addCurve(to: pt(312, 92), control1: pt(236, 128), control2: pt(288, 124))
        p.addCurve(to: pt(236, -84), control1: pt(330, 40), control2: pt(300, -42))
        p.addCurve(to: pt(92, -128), control1: pt(196, -110), control2: pt(136, -132))
        p.addCurve(to: pt(0, -34), control1: pt(50, -124), control2: pt(30, -62))
        p.closeSubpath()
        return p
    }
    func eye(_ side: CGFloat) -> CGMutablePath {
        let p = CGMutablePath()
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: cx + side * x, y: cy + y) }
        p.move(to: pt(58, -4))
        p.addCurve(to: pt(228, 34), control1: pt(104, 62), control2: pt(186, 74))
        p.addCurve(to: pt(58, -4), control1: pt(196, -44), control2: pt(104, -58))
        p.closeSubpath()
        return p
    }
    let mask = CGMutablePath()
    mask.addPath(half(1)); mask.addPath(half(-1))
    let eyes = CGMutablePath()
    eyes.addPath(eye(1)); eyes.addPath(eye(-1))

    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -12), blur: 28, color: color(0.03, 0.04, 0.20, 0.45))
    ctx.beginTransparencyLayer(auxiliaryInfo: nil)
    ctx.addPath(mask)
    ctx.clip()
    let white = CGGradient(colorsSpace: space, colors: [color(1, 1, 1), color(0.88, 0.90, 1.0)] as CFArray, locations: [0, 1])!
    ctx.drawLinearGradient(white, start: CGPoint(x: 512, y: 650), end: CGPoint(x: 512, y: 380), options: [])
    ctx.resetClip()
    ctx.setBlendMode(.destinationOut)
    ctx.addPath(eyes)
    ctx.setFillColor(color(0, 0, 0))
    ctx.fillPath()
    ctx.endTransparencyLayer()
    ctx.restoreGState()
    return rep
}

let out = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "app/Resources/Masq.icns")
let set = FileManager.default.temporaryDirectory.appendingPathComponent("Masq-\(UUID().uuidString).iconset")
try FileManager.default.createDirectory(at: set, withIntermediateDirectories: true)
for (name, pixels) in [("16x16", 16), ("16x16@2x", 32), ("32x32", 32), ("32x32@2x", 64), ("128x128", 128), ("128x128@2x", 256), ("256x256", 256), ("256x256@2x", 512), ("512x512", 512), ("512x512@2x", 1024)] {
    try draw(pixels).representation(using: .png, properties: [:])!.write(to: set.appendingPathComponent("icon_\(name).png"))
}
let tool = Process()
tool.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
tool.arguments = ["-c", "icns", set.path, "-o", out.path]
try tool.run()
tool.waitUntilExit()
try draw(1024).representation(using: .png, properties: [:])!.write(to: out.deletingPathExtension().appendingPathExtension("png"))
try? FileManager.default.removeItem(at: set)
print(tool.terminationStatus == 0 ? "wrote \(out.path)" : "iconutil failed")
