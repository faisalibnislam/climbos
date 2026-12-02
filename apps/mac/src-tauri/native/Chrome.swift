// The Mac chrome the web page can't draw itself (docs/native-rust-plan.md section 5), after Folevi for Mac's
// Chrome/TitleBar.swift, HotKey.swift, QuickAddPanel.swift and Sharing: build.rs compiles this into a static library
// and src/desktop/native.rs calls the @_cdecl functions below. Every function may be called from any thread; the
// AppKit work runs on the main thread.
//
// - The window buttons sit where the page keeps room for them (the page reports the spot), and go back there when
//   AppKit lays the title bar out again (resizing, leaving full screen, becoming key). In full screen the system
//   shows them on its own bar.
// - The page's drag areas (.ui-drag, measured by the page) move the window: a mouse-down there never reaches the web
//   view; a double-click does what System Settings says (zoom, minimise or nothing). WebKit has no
//   -webkit-app-region.
// - Quick Add's global shortcut (Carbon's RegisterEventHotKey: no Accessibility permission needed).
// - The quick-add panel floats over every Space and full-screen app without making climbOS the active app.
// - Share (NSSharingServicePicker) and dragging an export out as a file (a file promise: the file is written where
//   it's dropped, when it's dropped).
// - The menu bar icon's images (SF Symbols as template images).
import AppKit
import Carbon.HIToolbox
import UniformTypeIdentifiers

private func onMain(_ work: @escaping @MainActor () -> Void) {
    if Thread.isMainThread {
        MainActor.assumeIsolated { work() }
    } else {
        DispatchQueue.main.async { MainActor.assumeIsolated { work() } }
    }
}

private func window(_ ptr: UnsafeMutableRawPointer?) -> NSWindow? {
    guard let ptr else { return nil }
    return Unmanaged<NSWindow>.fromOpaque(ptr).takeUnretainedValue()
}

private func string(_ p: UnsafePointer<CChar>?) -> String? {
    guard let p else { return nil }
    let s = String(cString: p)
    return s.isEmpty ? nil : s
}

// MARK: - Window buttons

/// Where the page wants the buttons (CSS px from the window's top left).
private struct Spot { var x: Double; var y: Double; var height: Double }

@MainActor
private enum Buttons {
    static var spots: [ObjectIdentifier: Spot] = [:]
    static var watched = Set<ObjectIdentifier>()
    static var installed = Set<ObjectIdentifier>()
    static var laying = false

    static func install(_ window: NSWindow) {
        let id = ObjectIdentifier(window)
        guard !installed.contains(id) else { return }
        installed.insert(id)
        let nc = NotificationCenter.default
        for name in [NSWindow.didResizeNotification, NSWindow.didEndLiveResizeNotification, NSWindow.didExitFullScreenNotification,
                     NSWindow.didChangeBackingPropertiesNotification, NSWindow.didBecomeKeyNotification] {
            nc.addObserver(forName: name, object: window, queue: .main) { [weak window] _ in
                MainActor.assumeIsolated { if let window { Buttons.relayout(window) } }
            }
        }
    }

    /// The three buttons on the page's spot: the first 2 pt in, all centred on the spot's middle line (Folevi's
    /// TitleBar.layout). The title bar's container grows to hold them.
    static func relayout(_ window: NSWindow) {
        guard !window.styleMask.contains(.fullScreen), let spot = spots[ObjectIdentifier(window)],
              let close = window.standardWindowButton(.closeButton), let mini = window.standardWindowButton(.miniaturizeButton),
              let zoom = window.standardWindowButton(.zoomButton), let titlebar = close.superview, let container = titlebar.superview,
              !laying else { return }
        laying = true
        defer { laying = false }
        let size = close.frame.size
        let spacing = mini.frame.minX - close.frame.minX
        let middle = CGFloat(spot.y + spot.height / 2)
        let margin = max(0, middle - size.height / 2)
        let height = (size.height + 2 * margin).rounded()
        var frame = container.frame
        frame.origin.y = window.frame.height - height
        frame.size.height = height
        if container.frame != frame { container.frame = frame }
        let y = ((height - size.height) / 2).rounded()
        let gap = spacing > 0 ? spacing : 20
        for (i, button) in [close, mini, zoom].enumerated() {
            let origin = CGPoint(x: (CGFloat(spot.x) + 2 + CGFloat(i) * gap).rounded(), y: y)
            if button.frame.origin != origin { button.setFrameOrigin(origin) }
        }
        watch(window, views: [container, close])
    }

    /// AppKit lays the title bar out again on its own: when the container or a button moves, they go back.
    static func watch(_ window: NSWindow, views: [NSView]) {
        for v in views where !watched.contains(ObjectIdentifier(v)) {
            watched.insert(ObjectIdentifier(v))
            v.postsFrameChangedNotifications = true
            NotificationCenter.default.addObserver(forName: NSView.frameDidChangeNotification, object: v, queue: .main) { [weak window] _ in
                MainActor.assumeIsolated {
                    guard let window else { return }
                    DispatchQueue.main.async { Buttons.relayout(window) }
                }
            }
        }
    }
}

@_cdecl("climbos_chrome_place_buttons")
public func climbos_chrome_place_buttons(_ ptr: UnsafeMutableRawPointer?, _ x: Double, _ y: Double, _ height: Double) {
    guard let w = window(ptr), x.isFinite, y.isFinite, height.isFinite else { return }
    onMain {
        Buttons.install(w)
        Buttons.spots[ObjectIdentifier(w)] = Spot(x: x, y: y, height: height)
        Buttons.relayout(w)
    }
}

// MARK: - Drag areas

@MainActor
private enum Drag {
    static var regions: [ObjectIdentifier: (drag: [CGRect], noDrag: [CGRect])] = [:]
    static var monitor: Any?

    static func installMonitor() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { event in
            MainActor.assumeIsolated { Drag.mouseDown(event) ? nil : event }
        }
    }

    /// A mouse-down in a drag area moves the window (or zooms or minimises it on a double-click).
    static func mouseDown(_ event: NSEvent) -> Bool {
        guard let window = event.window, !window.styleMask.contains(.fullScreen), let r = regions[ObjectIdentifier(window)], !r.drag.isEmpty,
              let content = window.contentView else { return false }
        let local = content.convert(event.locationInWindow, from: nil)
        let point = CGPoint(x: local.x, y: content.isFlipped ? local.y : content.bounds.height - local.y)
        guard r.drag.contains(where: { $0.contains(point) }), !r.noDrag.contains(where: { $0.contains(point) }) else { return false }
        if event.clickCount == 2 {
            doubleClick(window)
        } else {
            window.performDrag(with: event)
        }
        return true
    }

    /// System Settings › Desktop & Dock › "Double-click a window's title bar to": zoom (the default), minimise or nothing.
    static func doubleClick(_ window: NSWindow) {
        let global = UserDefaults.standard.persistentDomain(forName: UserDefaults.globalDomain) ?? [:]
        let value = global["AppleActionOnDoubleClick"] as? String
        let legacy = global["AppleMiniaturizeOnDoubleClick"] as? Bool
        switch value {
        case "Minimize": window.performMiniaturize(nil)
        case "None": break
        case "Maximize", "Fill": window.performZoom(nil)
        default: if legacy == true { window.performMiniaturize(nil) } else { window.performZoom(nil) }
        }
    }
}

private func rects(_ p: UnsafePointer<Double>?, _ count: Int) -> [CGRect] {
    guard let p, count > 0 else { return [] }
    return (0..<count).compactMap { i in
        let a = (0..<4).map { p[i * 4 + $0] }
        guard a.allSatisfy(\.isFinite), a[2] >= 0, a[3] >= 0 else { return nil }
        return CGRect(x: a[0], y: a[1], width: a[2], height: a[3])
    }
}

/// The page's areas, [x, y, width, height] four numbers each, in CSS px (the page has no zoom).
@_cdecl("climbos_chrome_set_regions")
public func climbos_chrome_set_regions(_ ptr: UnsafeMutableRawPointer?, _ drag: UnsafePointer<Double>?, _ dragCount: Int, _ noDrag: UnsafePointer<Double>?, _ noDragCount: Int) {
    guard let w = window(ptr) else { return }
    let d = rects(drag, min(dragCount, 200))
    let n = rects(noDrag, min(noDragCount, 2000))
    onMain {
        Drag.installMonitor()
        Drag.regions[ObjectIdentifier(w)] = (d, n)
    }
}

@_cdecl("climbos_chrome_forget")
public func climbos_chrome_forget(_ ptr: UnsafeMutableRawPointer?) {
    guard let w = window(ptr) else { return }
    let id = ObjectIdentifier(w)
    onMain {
        Drag.regions.removeValue(forKey: id)
        Buttons.spots.removeValue(forKey: id)
    }
}

/// Full keyboard access (System Settings › Keyboard › Keyboard navigation).
@_cdecl("climbos_chrome_keyboard_access")
public func climbos_chrome_keyboard_access() -> Bool {
    if Thread.isMainThread { return MainActor.assumeIsolated { NSApp.isFullKeyboardAccessEnabled } }
    return DispatchQueue.main.sync { MainActor.assumeIsolated { NSApp.isFullKeyboardAccessEnabled } }
}

// MARK: - Quick Add's global shortcut

nonisolated(unsafe) private var hotKeyRef: EventHotKeyRef?
nonisolated(unsafe) private var hotKeyHandler: EventHandlerRef?
nonisolated(unsafe) private var hotKeyCallback: (@convention(c) () -> Void)?

/// Registers the shortcut (replacing the one before): 0 done, 1 another app has it, 2 not a shortcut. keyCode and
/// modifiers are Carbon's (kVK_*, cmdKey/optionKey/controlKey/shiftKey); keyCode 0xFFFF clears it.
@_cdecl("climbos_chrome_hotkey")
public func climbos_chrome_hotkey(_ keyCode: UInt32, _ modifiers: UInt32, _ callback: (@convention(c) () -> Void)?) -> Int32 {
    let work = { () -> Int32 in
        if let ref = hotKeyRef { UnregisterEventHotKey(ref) }
        hotKeyRef = nil
        hotKeyCallback = callback
        guard keyCode != 0xFFFF else { return 0 }
        guard modifiers != 0 else { return 2 }
        if hotKeyHandler == nil {
            var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            InstallEventHandler(GetApplicationEventTarget(), { _, _, _ -> OSStatus in
                DispatchQueue.main.async { hotKeyCallback?() }
                return noErr
            }, 1, &spec, nil, &hotKeyHandler)
        }
        var ref: EventHotKeyRef?
        let id = EventHotKeyID(signature: OSType(0x434C_4D42) /* "CLMB" */, id: 1)
        let status = RegisterEventHotKey(keyCode, modifiers, id, GetApplicationEventTarget(), 0, &ref)
        guard status == noErr, let ref else { return 1 }
        hotKeyRef = ref
        return 0
    }
    if Thread.isMainThread { return work() }
    return DispatchQueue.main.sync(execute: work)
}

// MARK: - The quick-add panel

nonisolated(unsafe) private var previousApp: NSRunningApplication?

/// Makes `ptr` a floating panel: over every Space and full-screen app, out of the Window menu and ⌘`, and (where
/// AppKit allows it) taking the keyboard without making climbOS the active app, like Folevi's Quick Add.
@_cdecl("climbos_chrome_make_panel")
public func climbos_chrome_make_panel(_ ptr: UnsafeMutableRawPointer?) {
    guard let w = window(ptr) else { return }
    onMain {
        w.level = .floating
        w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
        w.hidesOnDeactivate = false
        w.isExcludedFromWindowsMenu = true
        w.isMovableByWindowBackground = false
        w.hasShadow = true
        w.backgroundColor = .clear
        w.isOpaque = false
        // The nonactivating panel's own switch (NSPanel sets it for .nonactivatingPanel); only when this AppKit has it.
        let sel = NSSelectorFromString("_setPreventsActivation:")
        if w.responds(to: sel), let imp = w.method(for: sel) {
            typealias SetBool = @convention(c) (AnyObject, Selector, Bool) -> Void
            unsafeBitCast(imp, to: SetBool.self)(w, sel, true)
        }
        // The web view draws nothing behind the page (its html and body are clear in the panel, app/mac.css).
        func clear(_ v: NSView) {
            if let cls = NSClassFromString("WKWebView"), v.isKind(of: cls) { v.setValue(false, forKey: "drawsBackground") }
            v.subviews.forEach(clear)
        }
        if let content = w.contentView { clear(content) }
        // Rounded like the app's panels (12 px), drawn by the page; the window itself is clear.
        w.contentView?.wantsLayer = true
        w.contentView?.layer?.cornerRadius = 12
        w.contentView?.layer?.masksToBounds = true
    }
}

/// Shows the panel on the screen with the pointer, 28 % from the top, and gives it the keyboard.
@_cdecl("climbos_chrome_show_panel")
public func climbos_chrome_show_panel(_ ptr: UnsafeMutableRawPointer?, _ width: Double, _ height: Double) {
    guard let w = window(ptr) else { return }
    onMain {
        let front = NSWorkspace.shared.frontmostApplication
        previousApp = front?.processIdentifier == ProcessInfo.processInfo.processIdentifier ? nil : front
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main
        if let area = screen?.visibleFrame {
            let x = area.midX - width / 2
            let y = area.maxY - area.height * 0.28 - height
            w.setFrame(NSRect(x: x, y: y, width: width, height: height), display: false)
        }
        w.orderFrontRegardless()
        w.makeKey()
        // The shadow follows the page's rounded card, not the clear window's square edge.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { w.invalidateShadow() }
        // Without the panel switch the app has to come forward for the panel to take the keyboard.
        if !w.isKeyWindow { NSApp.activate() }
    }
}

/// Grows or shrinks the panel from its top edge.
@_cdecl("climbos_chrome_size_panel")
public func climbos_chrome_size_panel(_ ptr: UnsafeMutableRawPointer?, _ height: Double) {
    guard let w = window(ptr), height.isFinite else { return }
    onMain {
        var f = w.frame
        let top = f.maxY
        f.size.height = height
        f.origin.y = top - height
        w.setFrame(f, display: true, animate: false)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { w.invalidateShadow() }
    }
}

/// Hides the panel; the app that was in front before it gets the keyboard back.
@_cdecl("climbos_chrome_hide_panel")
public func climbos_chrome_hide_panel(_ ptr: UnsafeMutableRawPointer?) {
    guard let w = window(ptr) else { return }
    onMain {
        w.orderOut(nil)
        if let app = previousApp, !app.isTerminated { app.activate() }
        previousApp = nil
    }
}

// MARK: - Share

@MainActor
private final class ShareDelegate: NSObject, NSSharingServicePickerDelegate {
    static let shared = ShareDelegate()
}

/// The Share menu for some text, a web address and/or a file, under a rect of the page (CSS px from the top left).
@_cdecl("climbos_chrome_share")
public func climbos_chrome_share(_ ptr: UnsafeMutableRawPointer?, _ x: Double, _ y: Double, _ w: Double, _ h: Double,
                                 _ text: UnsafePointer<CChar>?, _ url: UnsafePointer<CChar>?, _ file: UnsafePointer<CChar>?) -> Bool {
    guard let win = window(ptr) else { return false }
    var items: [Any] = []
    if let f = string(file) { items.append(URL(fileURLWithPath: f)) }
    if let u = string(url), let link = URL(string: u), ["http", "https", "mailto"].contains(link.scheme ?? "") { items.append(link) }
    if let t = string(text) { items.append(t) }
    guard !items.isEmpty else { return false }
    onMain {
        guard let content = win.contentView else { return }
        let rect = NSRect(x: x, y: content.isFlipped ? y : content.bounds.height - y - h, width: max(1, w), height: max(1, h))
        let picker = NSSharingServicePicker(items: items)
        picker.delegate = ShareDelegate.shared
        picker.show(relativeTo: rect, of: content, preferredEdge: .minY)
    }
    return true
}

// MARK: - Dragging a file out

/// Writes a promised file: (token, destination path) → true when written. Set by the app.
nonisolated(unsafe) private var writePromised: (@convention(c) (UnsafePointer<CChar>, UnsafePointer<CChar>) -> Bool)?

private final class PromiseSource: NSObject, NSFilePromiseProviderDelegate, NSDraggingSource, @unchecked Sendable {
    static let shared = PromiseSource()
    let queue: OperationQueue = {
        let q = OperationQueue()
        q.qualityOfService = .userInitiated
        q.name = "climbOS file promises"
        return q
    }()

    func filePromiseProvider(_ provider: NSFilePromiseProvider, fileNameForType fileType: String) -> String {
        (provider.userInfo as? [String: String])?["name"] ?? "climbOS export"
    }

    func filePromiseProvider(_ provider: NSFilePromiseProvider, writePromiseTo url: URL, completionHandler: @escaping (Error?) -> Void) {
        let info = provider.userInfo as? [String: String] ?? [:]
        guard let token = info["token"], let write = writePromised else {
            completionHandler(NSError(domain: "climbOS", code: 1, userInfo: [NSLocalizedDescriptionKey: "climbOS couldn't write that file."]))
            return
        }
        let ok = token.withCString { t in url.path.withCString { p in write(t, p) } }
        completionHandler(ok ? nil : NSError(domain: "climbOS", code: 2, userInfo: [NSLocalizedDescriptionKey: "climbOS couldn't write that file."]))
    }

    func operationQueue(for provider: NSFilePromiseProvider) -> OperationQueue {
        queue
    }

    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        context == .outsideApplication ? .copy : []
    }
}

@_cdecl("climbos_chrome_set_promise_writer")
public func climbos_chrome_set_promise_writer(_ f: (@convention(c) (UnsafePointer<CChar>, UnsafePointer<CChar>) -> Bool)?) {
    writePromised = f
}

/// Starts dragging a file named `name` out of the window, from the pointer, while the mouse button is still down.
/// The file is written only where it's dropped (the app's writer gets `token`). False when no drag can start now.
@_cdecl("climbos_chrome_drag_file")
public func climbos_chrome_drag_file(_ ptr: UnsafeMutableRawPointer?, _ token: UnsafePointer<CChar>?, _ name: UnsafePointer<CChar>?) -> Bool {
    guard let win = window(ptr), let token = string(token), let name = string(name) else { return false }
    onMain {
        guard let content = win.contentView, let event = NSApp.currentEvent,
              [.leftMouseDragged, .leftMouseDown].contains(event.type) else { return }
        let ext = (name as NSString).pathExtension
        let type = UTType(filenameExtension: ext) ?? .data
        let provider = NSFilePromiseProvider(fileType: type.identifier, delegate: PromiseSource.shared)
        provider.userInfo = ["token": token, "name": name]
        let item = NSDraggingItem(pasteboardWriter: provider)
        let icon = NSWorkspace.shared.icon(for: type)
        icon.size = NSSize(width: 48, height: 48)
        let at = content.convert(event.locationInWindow, from: nil)
        item.setDraggingFrame(NSRect(x: at.x - 24, y: at.y - 24, width: 48, height: 48), contents: icon)
        content.beginDraggingSession(with: [item], event: event, source: PromiseSource.shared)
    }
    return true
}

// MARK: - Menu bar icon images

/// The menu bar icon for a sync state, as a template image's RGBA pixels (`size` points at 2x): climbOS's mountain,
/// with a small badge for syncing, paused, needs-you and offline. Returns the pixel width (0 on failure); `out`
/// holds width × width × 4 bytes at most `cap`.
@_cdecl("climbos_chrome_tray_icon")
public func climbos_chrome_tray_icon(_ state: UnsafePointer<CChar>?, _ size: Double, _ out: UnsafeMutablePointer<UInt8>?, _ cap: Int) -> Int {
    guard let out else { return 0 }
    let px = Int((size * 2).rounded())
    guard px > 0, px * px * 4 <= cap else { return 0 }
    let badge: String? = switch string(state) ?? "synced" {
    case "syncing": "arrow.triangle.2.circlepath"
    case "paused": "pause.fill"
    case "failed": "exclamationmark"
    case "offline", "waiting": "icloud.slash"
    default: nil
    }
    let draw = { () -> Bool in
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                         isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: px * 4, bitsPerPixel: 32),
              let ctx = NSGraphicsContext(bitmapImageRep: rep) else { return false }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = ctx
        let full = CGFloat(px)
        let base = NSImage.SymbolConfiguration(pointSize: full * (badge == nil ? 0.62 : 0.52), weight: .semibold)
        if let mountain = NSImage(systemSymbolName: "mountain.2.fill", accessibilityDescription: "climbOS")?.withSymbolConfiguration(base) {
            let s = mountain.size
            let x = badge == nil ? (full - s.width) / 2 : 0
            mountain.draw(in: NSRect(x: x, y: (full - s.height) / 2 + (badge == nil ? 0 : full * 0.08), width: s.width, height: s.height))
        }
        if let badge, let mark = NSImage(systemSymbolName: badge, accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: full * 0.36, weight: .bold)) {
            let s = mark.size
            mark.draw(in: NSRect(x: full - s.width, y: 0, width: s.width, height: s.height))
        }
        NSGraphicsContext.restoreGraphicsState()
        guard let data = rep.bitmapData else { return false }
        // Template images use only the alpha channel: everything drawn becomes black.
        for i in 0..<(px * px) {
            out[i * 4] = 0
            out[i * 4 + 1] = 0
            out[i * 4 + 2] = 0
            out[i * 4 + 3] = data[i * 4 + 3]
        }
        return true
    }
    let ok = Thread.isMainThread ? draw() : DispatchQueue.main.sync(execute: draw)
    return ok ? px : 0
}
