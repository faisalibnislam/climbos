#!/usr/bin/env swift
// Draws WebGrade's app icon in code and writes every size to the asset catalog.
// Run from the repo folder: swift Scripts/generate_icon.swift
import AppKit
import SwiftUI

let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "App/Resources/Assets.xcassets/AppIcon.appiconset"
try FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
let srgb = CGColorSpace(name: CGColorSpace.sRGB)!

func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(colorSpace: srgb, components: [CGFloat(hex >> 16 & 0xFF) / 255, CGFloat(hex >> 8 & 0xFF) / 255, CGFloat(hex & 0xFF) / 255, alpha])!
}

/// A browser page with three visitors' pointers on it, marked like a school paper. 1024-unit canvas, origin at the top left.
func icon(_ size: Int) -> Data {
    let c = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: srgb, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let k = CGFloat(size) / 1024
    c.interpolationQuality = .high
    c.translateBy(x: 0, y: CGFloat(size)); c.scaleBy(x: k, y: -k)
    let small = size <= 64, tiny = size <= 32

    func rounded(_ r: CGRect, _ radius: CGFloat) -> CGPath { RoundedRectangle(cornerRadius: radius, style: .continuous).path(in: r).cgPath }
    func fill(_ p: CGPath, _ top: CGColor, _ bottom: CGColor? = nil) {
        c.saveGState(); c.addPath(p); c.clip()
        let b = p.boundingBoxOfPath
        let g = CGGradient(colorsSpace: srgb, colors: [top, bottom ?? top] as CFArray, locations: [0, 1])!
        c.drawLinearGradient(g, start: CGPoint(x: 0, y: b.minY), end: CGPoint(x: 0, y: b.maxY), options: [])
        c.restoreGState()
    }
    func shadow(_ alpha: CGFloat, _ y: CGFloat, _ blur: CGFloat, _ draw: () -> Void) {
        c.saveGState()
        c.setShadow(offset: CGSize(width: 0, height: -y * k), blur: blur * k, color: color(0x000000, alpha))
        c.beginTransparencyLayer(auxiliaryInfo: nil); draw(); c.endTransparencyLayer()
        c.restoreGState()
    }

    // Plate, on the macOS icon grid.
    let plate = rounded(CGRect(x: 100, y: 100, width: 824, height: 824), 185)
    shadow(0.3, 10, 24) { fill(plate, color(0x2F8F83), color(0x14524F)) }

    // The page.
    c.saveGState(); c.addPath(plate); c.clip()
    let page = CGRect(x: 212, y: 236, width: 600, height: 760)
    shadow(0.32, 12, 30) { fill(rounded(page, 52), color(0xFFFFFF), color(0xF1F4F3)) }
    c.saveGState(); c.addPath(rounded(page, 52)); c.clip()
    c.setFillColor(color(0xDCE5E3)); c.fill(CGRect(x: page.minX, y: page.minY, width: page.width, height: tiny ? 110 : 92))
    c.restoreGState()
    if !tiny {
        for (i, x) in [CGFloat(262), 306, 350].enumerated() where !small || i < 3 {
            c.setFillColor(color(0x9DB1AD)); c.fillEllipse(in: CGRect(x: x - 14, y: page.minY + 32, width: 28, height: 28))
        }
    }

    // The grade: a large A+ drawn from strokes, so it needs no font.
    let ink = color(0xE2472F)
    c.setStrokeColor(ink); c.setLineCap(.round); c.setLineJoin(.round)
    c.setLineWidth(tiny ? 92 : small ? 78 : 66)
    let a = CGMutablePath()
    a.move(to: CGPoint(x: 296, y: 812)); a.addLine(to: CGPoint(x: 440, y: 424)); a.addLine(to: CGPoint(x: 584, y: 812))
    a.move(to: CGPoint(x: 352, y: 686)); a.addLine(to: CGPoint(x: 528, y: 686))
    c.addPath(a); c.strokePath()
    if !tiny {
        c.setLineWidth(small ? 58 : 46)
        c.move(to: CGPoint(x: 690, y: 400)); c.addLine(to: CGPoint(x: 690, y: 528))
        c.move(to: CGPoint(x: 626, y: 464)); c.addLine(to: CGPoint(x: 754, y: 464))
        c.strokePath()
    }
    c.restoreGState()

    // A visitor's pointer, over the page's edge.
    let s: CGFloat = tiny ? 1.55 : small ? 1.3 : 1.12, at = tiny ? CGPoint(x: 590, y: 560) : CGPoint(x: 644, y: 606)
    let pts = [(0, 0), (0, 232), (54, 182), (92, 268), (138, 248), (101, 164), (174, 160)].map { CGPoint(x: at.x + CGFloat($0.0) * s, y: at.y + CGFloat($0.1) * s) }
    let pointer = CGMutablePath(); pointer.addLines(between: pts); pointer.closeSubpath()
    shadow(0.42, 10, 18) {
        c.setLineJoin(.round); c.setLineWidth(tiny ? 60 : 40); c.setStrokeColor(color(0xFFFFFF)); c.addPath(pointer); c.strokePath()
        c.addPath(pointer); c.setFillColor(color(0x16302E)); c.fillPath()
    }
    let data = NSMutableData()
    let d = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(d, c.makeImage()!, nil); CGImageDestinationFinalize(d)
    return data as Data
}

var images: [String] = []
for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let name = "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"
        try icon(points * scale).write(to: URL(fileURLWithPath: out).appendingPathComponent(name))
        images.append(#"    {"filename": "\#(name)", "idiom": "mac", "scale": "\#(scale)x", "size": "\#(points)x\#(points)"}"#)
    }
}
let info = #""info": {"author": "xcode", "version": 1}"#
try "{\n  \"images\": [\n\(images.joined(separator: ",\n"))\n  ],\n  \(info)\n}\n".write(toFile: out + "/Contents.json", atomically: true, encoding: .utf8)
let catalog = URL(fileURLWithPath: out).deletingLastPathComponent()
try "{\(info)}\n".write(to: catalog.appendingPathComponent("Contents.json"), atomically: true, encoding: .utf8)
