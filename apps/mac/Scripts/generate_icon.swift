#!/usr/bin/env swift
// Draws climbOS's app icon in code and writes every size to the asset catalog.
// Run from this folder: swift Scripts/generate_icon.swift
import AppKit
import SwiftUI

let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "App/Resources/Assets.xcassets/AppIcon.appiconset"
let srgb = CGColorSpace(name: CGColorSpace.sRGB)!

func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(colorSpace: srgb, components: [CGFloat(hex >> 16 & 0xFF) / 255, CGFloat(hex >> 8 & 0xFF) / 255, CGFloat(hex & 0xFF) / 255, alpha])!
}

/// The climbing steps of the climbOS mark (apps/web/public/brand/climbos-mark.svg), on a 1024-unit square.
let shapes: [(String, UInt32)] = [
    ("M-157 565.46C-157 549.882 -144.372 537.254 -128.793 537.254H213.139C228.717 537.254 241.346 524.625 241.346 509.047V296.833C241.346 281.255 253.974 268.627 269.552 268.627H481.766C497.344 268.627 509.973 255.998 509.973 240.42V28.2065C509.973 12.6284 522.601 0 538.179 0H1026.35C1029.72 0 1033.03 0.603022 1036.13 1.74931C1043.42 4.44159 1046.17 12.6611 1045.95 20.4234L1039.32 248.203C1039.09 255.966 1042.78 263.248 1045.48 270.532C1046.62 273.633 1047.23 276.94 1047.23 280.31V1046.3C1047.23 1060.63 1036.54 1072.47 1022.7 1074.27C1020.27 1074.59 1017.82 1074.83 1015.45 1075.46L302.344 1265.29C292.875 1267.81 283.076 1269.4 273.361 1268.12C252.935 1265.43 233.608 1257.2 217.511 1244.29C211.094 1239.15 204.8 1233.81 197.863 1229.4L-146.129 1010.38C-147.864 1009.28 -149.516 1008.02 -150.802 1006.42C-154.795 1001.44 -157 995.22 -157 988.776V565.46Z", 0xC3EF88),
    ("M476.842 823.567H256.126C240.548 823.567 227.92 836.195 227.92 851.773V1016.08C227.92 1047.23 253.177 1072.49 284.333 1072.49H1018.41C1033.99 1072.49 1046.61 1059.86 1046.61 1044.28V297.515C1046.61 281.937 1033.99 269.309 1018.41 269.309H810.384C794.806 269.309 782.178 281.937 782.178 297.515V518.231C782.178 533.809 769.549 546.438 753.971 546.438H533.255C517.677 546.438 505.049 559.066 505.049 574.644V795.36C505.049 810.938 492.42 823.567 476.842 823.567Z", 0x94C256),
    ("M365.947 343.725C358.053 336.27 363.329 323 374.186 323H470.919C483.173 323 494.964 327.687 503.874 336.101L665.553 488.775C673.447 496.23 668.172 509.5 657.314 509.5H560.582C548.327 509.5 536.537 504.813 527.627 496.399L365.947 343.725Z", 0x94C256),
    ("M658.947 50.7248C651.053 43.2704 656.329 30 667.186 30H763.919C776.173 30 787.964 34.6872 796.874 43.1009L958.553 195.775C966.447 203.23 961.172 216.5 950.314 216.5H853.582C841.327 216.5 829.537 211.813 820.627 203.399L658.947 50.7248Z", 0x94C256),
    ("M77.9474 611.725C70.0534 604.27 75.3289 591 86.1863 591H182.919C195.173 591 206.964 595.687 215.874 604.101L377.553 756.775C385.447 764.23 380.172 777.5 369.314 777.5H272.582C260.327 777.5 248.537 772.813 239.627 764.399L77.9474 611.725Z", 0x94C256),
]

/// Reads the absolute M, L, H, V, C and Z commands the mark uses.
func path(_ d: String) -> CGPath {
    let p = CGMutablePath(), s = Scanner(string: d)
    s.charactersToBeSkipped = CharacterSet(charactersIn: " ,\n")
    func n() -> CGFloat { CGFloat(s.scanDouble()!) }
    func point() -> CGPoint { let x = n(); return CGPoint(x: x, y: n()) }
    while let c = s.scanCharacter() {
        switch c {
        case "M": p.move(to: point())
        case "L": p.addLine(to: point())
        case "H": p.addLine(to: CGPoint(x: n(), y: p.currentPoint.y))
        case "V": p.addLine(to: CGPoint(x: p.currentPoint.x, y: n()))
        case "C": let a = point(), b = point(); p.addCurve(to: point(), control1: a, control2: b)
        case "Z": p.closeSubpath()
        default: fatalError("Unexpected path command \(c)")
        }
    }
    return p
}

func icon(_ size: Int) -> Data {
    let c = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: srgb, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let k = CGFloat(size) / 1024
    c.interpolationQuality = .high
    c.translateBy(x: 0, y: CGFloat(size)); c.scaleBy(x: k, y: -k)
    // The macOS icon grid: an 824-unit plate with room for its shadow.
    let frame = CGRect(x: 100, y: 100, width: 824, height: 824)
    let plate = RoundedRectangle(cornerRadius: 185, style: .continuous).path(in: frame).cgPath
    c.saveGState()
    c.setShadow(offset: CGSize(width: 0, height: -10 * k), blur: 24 * k, color: color(0x000000, 0.28))
    c.addPath(plate); c.setFillColor(color(0x698F35)); c.fillPath()
    c.restoreGState()
    c.addPath(plate); c.clip()
    c.translateBy(x: frame.minX, y: frame.minY); c.scaleBy(x: frame.width / 1024, y: frame.height / 1024)
    for (d, fill) in shapes { c.addPath(path(d)); c.setFillColor(color(fill)); c.fillPath() }
    return NSBitmapImageRep(cgImage: c.makeImage()!).representation(using: .png, properties: [:])!
}

for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let name = "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"
        try icon(points * scale).write(to: URL(fileURLWithPath: out).appending(path: name))
    }
}
