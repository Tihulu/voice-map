import AppKit
import Foundation

let out = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let sizes = [16, 32, 128, 256, 512]
for size in sizes {
    for scale in [1, 2] {
        let pixels = size * scale
        guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
              let graphics = NSGraphicsContext(bitmapImageRep: bitmap) else { exit(1) }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = graphics
        let cx = graphics.cgContext
        cx.scaleBy(x: CGFloat(pixels) / 512, y: CGFloat(pixels) / 512)
        NSColor(calibratedRed:0.098,green:0.169,blue:0.188,alpha:1).setFill()
        NSBezierPath(roundedRect:NSRect(x:14,y:14,width:484,height:484),xRadius:112,yRadius:112).fill()
        cx.setStrokeColor(NSColor(calibratedRed:0.525,green:0.894,blue:0.792,alpha:1).cgColor)
        cx.setLineWidth(24)
        cx.setLineCap(.round)
        for (i,h) in [46,160,284,168,83,41].enumerated() {
            let x = 108 + 58*i
            cx.move(to:CGPoint(x:x,y:256-h/2));cx.addLine(to:CGPoint(x:x,y:256+h/2));cx.strokePath()
        }
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 1 ? "" : "@2x"
        try bitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("icon_\(size)x\(size)\(suffix).png"))
    }
}
