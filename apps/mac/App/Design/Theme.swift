import AppKit
import SwiftUI

/// climbOS colors, from packages/design-tokens/src/tokens.json. Lime is the only call-to-action color and always
/// carries dark text; sage and leaf mark links, focus and good results.
enum Theme {
    static let shell = pair(0xF2F2F0, 0x0F110E)
    static let surface = pair(0xFFFFFF, 0x171A15)
    static let surface2 = pair(0xFAFAF8, 0x1C2019)
    /// Text, strong to quiet.
    static let fg = pair(0x161815, 0xECF0E8, 0.92, 0.94)
    static let fg2 = pair(0x161815, 0xECF0E8, 0.64, 0.62)
    static let fg3 = pair(0x161815, 0xECF0E8, 0.54, 0.46)
    /// Hairlines, quiet to strong.
    static let line = pair(0x161815, 0xECF0E8, 0.07, 0.07)
    static let line2 = pair(0x161815, 0xECF0E8, 0.10, 0.11)
    static let line3 = pair(0x161815, 0xECF0E8, 0.16, 0.18)
    static let hover = pair(0x161815, 0xECF0E8, 0.04, 0.05)
    static let press = pair(0x161815, 0xECF0E8, 0.07, 0.09)
    static let lime = pair(0xC3EF88, 0xC3EF88)
    static let limeHover = pair(0xB3E273, 0xB3E273)
    static let limeInk = pair(0x1E2719, 0x1E2719)
    static let limeSoft = pair(0xEEF9DD, 0x26331A)
    static let leaf = pair(0x94C256, 0xA2D462)
    static let sage = pair(0x4D6043, 0xB3E273)
    static let amber = pair(0xA3470B, 0xF5A66A)
    static let amberSoft = pair(0xFDE6D3, 0x3D2412)
    static let red = pair(0xA12F4B, 0xF19AAC)
    static let redSoft = pair(0xFBE1E6, 0x3C1A22)

    static func grade(_ letter: String) -> Color {
        switch letter { case "A", "B": sage; case "C", "D": amber; default: red }
    }
    static func gradeFill(_ letter: String) -> Color {
        switch letter { case "A", "B": limeSoft; case "C", "D": amberSoft; default: redSoft }
    }

    private static func pair(_ light: UInt32, _ dark: UInt32, _ lightAlpha: CGFloat = 1, _ darkAlpha: CGFloat = 1) -> Color {
        func ns(_ hex: UInt32, _ alpha: CGFloat) -> NSColor {
            NSColor(srgbRed: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
        }
        let l = ns(light, lightAlpha), d = ns(dark, darkAlpha)
        return Color(nsColor: NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? d : l })
    }
}

enum Radius {
    static let panel: CGFloat = 12, card: CGFloat = 10, control: CGFloat = 8, chip: CGFloat = 6, tiny: CGFloat = 4
}

/// The window's fixed sizes.
enum Metrics {
    static let sidebarWidth: CGFloat = 228
    /// Sidebar content starts below the window's traffic lights.
    static let trafficLightsInset: CGFloat = 46
    /// Space between the window's edge and the panel.
    static let panelMargin: CGFloat = 8
    static let panelMinWidth: CGFloat = 760
    static let gutter: CGFloat = 24
    static let section: CGFloat = 24
    static let formWidth: CGFloat = 720
    static let control: CGFloat = 32
    static let row: CGFloat = 32
}

/// The climbOS type scale, in Inter.
extension Font {
    static let figure = inter(28, .semibold)
    static let pageTitle = inter(22, .semibold)
    static let titleText = inter(16, .semibold)
    static let sectionTitle = inter(14, .semibold)
    static let bodyText = inter(14)
    static let ui = inter(13)
    static let uiMedium = inter(13, .medium)
    static let uiStrong = inter(13, .semibold)
    static let meta = inter(12)
    static let metaMedium = inter(12, .medium)
    static let captionText = inter(11, .medium)

    static func inter(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        let name = weight == .semibold ? "Inter-SemiBold" : weight == .medium ? "Inter-Medium" : "Inter-Regular"
        return .custom(name, fixedSize: size)
    }
}

/// climbOS motion: quick, on one ease-out curve.
extension Animation {
    static let press = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.12)
    static let move = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.2)
}

/// A Font Awesome icon in a square, colored by the foreground style. Decorative unless it gets a label.
struct Icon: View {
    let name: IconName
    var size: CGFloat = 16

    init(_ name: IconName, size: CGFloat = 16) { self.name = name; self.size = size }

    var body: some View {
        Image("Icons/\(name.rawValue)")
            .resizable()
            .scaledToFit()
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

extension View {
    /// A bordered card on the panel.
    func card(_ radius: CGFloat = Radius.card, fill: Color = Theme.surface, line: Color = Theme.line) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return background(fill, in: shape).overlay { shape.strokeBorder(line) }
    }
}
