import AppKit
import SwiftUI

/// Remembers the main window's size and place, and puts it back on a screen that is still there.
struct WindowFrame: NSViewRepresentable {
    let name: String
    static let usual = NSSize(width: 1180, height: 780)

    /// `saved` when at least 100 × 100 points of it are on a screen and its title-bar strip (the top 28 points, where it is grabbed) is too.
    /// Otherwise a window of the usual size, shrunk to fit a small screen, in the middle of the first screen.
    static func fitted(_ saved: NSRect, screens: [NSRect], usual: NSSize = WindowFrame.usual) -> NSRect {
        let strip = NSRect(x: saved.minX, y: saved.maxY - 28, width: saved.width, height: 28)
        for s in screens {
            let o = saved.intersection(s)
            if !o.isNull && o.width >= 100 && o.height >= 100 && strip.intersects(s) { return saved }
        }
        guard let main = screens.first else { return NSRect(origin: saved.origin, size: usual) }
        let size = NSSize(width: min(usual.width, main.width), height: min(usual.height, main.height))
        return NSRect(x: main.midX - size.width / 2, y: main.midY - size.height / 2, width: size.width, height: size.height)
    }

    func makeNSView(context: Context) -> NSView { Probe(name: name) }
    func updateNSView(_ view: NSView, context: Context) {}

    private final class Probe: NSView {
        let name: String
        init(name: String) { self.name = name; super.init(frame: .zero) }
        required init?(coder: NSCoder) { nil }
        override func viewDidMoveToWindow() {
            guard let window, window.frameAutosaveName != name else { return }
            // Saving first, then reading back what the system restored, so a window left on an unplugged display comes home.
            window.setFrameAutosaveName(name)
            let screens = NSScreen.screens.map(\.visibleFrame)
            let fitted = WindowFrame.fitted(window.frame, screens: screens)
            if fitted != window.frame { window.setFrame(fitted, display: false) }
        }
    }
}
