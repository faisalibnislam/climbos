import SwiftUI

/// The few climbOS colors and styles that the native parts need. Everything else is drawn by the web app.
enum Theme {
    static let shell = pair(0xF2F2F0, 0x0F110E)
    static let surface = Color(nsColor: pair(0xFFFFFF, 0x171A15))
    static let text = Color(nsColor: pair(0x161815, 0xECF0E8))
    static let quiet = Color(nsColor: pair(0x161815, 0xECF0E8, 0.64))
    static let line = Color(nsColor: pair(0x161815, 0xECF0E8, 0.11))
    static let warn = Color(nsColor: pair(0xA3470B, 0xF5A66A))
    static let lime = Color(nsColor: pair(0xC3EF88, 0xC3EF88)), limeHover = Color(nsColor: pair(0xB3E273, 0xB3E273)), limeInk = Color(nsColor: pair(0x1E2719, 0x1E2719))

    private static func pair(_ light: UInt32, _ dark: UInt32, _ alpha: CGFloat = 1) -> NSColor {
        func ns(_ hex: UInt32) -> NSColor { NSColor(srgbRed: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: alpha) }
        let l = ns(light), d = ns(dark)
        return NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? d : l }
    }
}

extension Font {
    static func climb(_ size: CGFloat, _ weight: String = "Regular") -> Font { .custom("Inter-\(weight)", fixedSize: size) }
}

struct ClimbButtonStyle: ButtonStyle {
    let isPrimary: Bool
    func makeBody(configuration: Configuration) -> some View { Label(configuration: configuration, isPrimary: isPrimary) }

    private struct Label: View {
        let configuration: ButtonStyleConfiguration, isPrimary: Bool
        @Environment(\.isEnabled) private var isEnabled
        @State private var isHovered = false
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
            configuration.label.font(.climb(13, "Medium")).lineLimit(1).foregroundStyle(isPrimary ? Theme.limeInk : Theme.text)
                .padding(.horizontal, 12).frame(height: 32)
                .background(isPrimary ? (isHovered ? Theme.limeHover : Theme.lime) : Theme.surface, in: shape)
                .overlay { if !isPrimary { shape.strokeBorder(Theme.line) } }
                .opacity(!isEnabled ? 0.5 : configuration.isPressed ? 0.8 : 1)
                .contentShape(shape).onHover { isHovered = $0 }
        }
    }
}
extension ButtonStyle where Self == ClimbButtonStyle { static func climb(_ primary: Bool) -> ClimbButtonStyle { ClimbButtonStyle(isPrimary: primary) } }
