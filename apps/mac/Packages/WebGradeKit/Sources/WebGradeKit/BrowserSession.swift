import AppKit
import CoreImage
import WebKit

/// A window that is never shown. It tells WebKit it is visible and active, so pages animate and take focus the way
/// they would for a person, while nothing appears on screen and the owner keeps the keyboard and mouse.
private final class OffscreenWindow: NSWindow {
    override var isVisible: Bool { true }
    override var isKeyWindow: Bool { true }
    override var canBecomeKey: Bool { true }
    override var occlusionState: NSWindow.OcclusionState { .visible }
}

public struct PageState: Sendable, Equatable {
    public var url = "", title = ""
    public var y = 0, height = 0, view = 0, textLength = 0
    public var position: String {
        guard height > view + 20 else { return "The whole page fits on your screen." }
        let percent = min(100, Int(Double(y + view) / Double(height) * 100))
        return percent >= 98 ? "You are at the bottom of the page." : "You have seen down to about \(percent)% of this page."
    }
}

public struct PagePicture: Sendable {
    public var jpeg: Data
    /// A tiny grey copy, to tell whether a click changed anything.
    var fingerprint: [UInt8]
    func differs(from other: PagePicture) -> Bool {
        guard fingerprint.count == other.fingerprint.count else { return true }
        let changed = zip(fingerprint, other.fingerprint).count { abs(Int($0) - Int($1)) > 10 }
        return changed > 4
    }
}

struct Probe: Sendable { var tag = "", label = "", interactive = false, editable = false, options: [String] = [] }

public enum BrowserError: LocalizedError, Equatable {
    case cannotOpen(String)
    public var errorDescription: String? { if case .cannotOpen(let why) = self { "The website didn’t open. \(why)" } else { nil } }
}

/// Saved cookies and storage from the owner's own sign-in, copied into each visitor's separate browser.
public struct SignInState: Sendable {
    var data: Data
    public init(data: Data) { self.data = data }
    /// Copies the cookies and storage of a website the owner signed in to, so every visitor starts from the same session.
    @MainActor public init(copying store: WKWebsiteDataStore) async throws {
        data = try await store.fetchData(of: [WKWebsiteDataTypeCookies, WKWebsiteDataTypeLocalStorage, WKWebsiteDataTypeSessionStorage, WKWebsiteDataTypeIndexedDBDatabases])
    }
}

/// One visitor's private browser: its own cookies, storage and history, gone when the visit ends.
@MainActor
public final class BrowserSession: NSObject {
    public let device: Device
    let webView: WKWebView
    private let window: NSWindow
    private let zoom: CGFloat
    private let need: AccessNeed
    private let world = WKContentWorld.world(name: "WebGrade")
    private var typedValues: [String] = []
    private(set) var stopped: [String] = []
    private(set) var errors: [String] = []
    private var dialog: String?
    private var loadError: Error?
    private(set) var crashed = false
    /// The server's answer for the page on screen.
    private(set) var httpStatus = 200

    public static let desktopAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"
    static let phoneAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"

    public init(device: Device, need: AccessNeed = .none, signedIn: Bool = false) {
        self.device = device
        self.need = need
        zoom = need == .lowVision ? 1.5 : 1
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.inactiveSchedulingPolicy = .none
        config.preferences.tabFocusesLinks = true
        config.preferences.isElementFullscreenEnabled = false
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.mediaTypesRequiringUserActionForPlayback = .audio
        config.allowsAirPlayForMediaPlayback = false
        config.userContentController.addUserScript(WKUserScript(
            source: PageScript.guardScript(signedIn: signedIn, phone: device == .phone), injectionTime: .atDocumentStart,
            forMainFrameOnly: false, in: .page))
        let frame = CGRect(origin: .zero, size: device.viewport)
        webView = WKWebView(frame: frame, configuration: config)
        webView.customUserAgent = device == .phone ? Self.phoneAgent : Self.desktopAgent
        webView.pageZoom = zoom
        window = OffscreenWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = webView
        super.init()
        config.userContentController.add(WeakHandler(self), contentWorld: .page, name: "wg")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        window.makeFirstResponder(webView)
        NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: window)
    }

    public func close() {
        webView.stopLoading()
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        window.contentView = nil
        window.close()
    }

    public func restore(_ state: SignInState) async throws {
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            webView.configuration.websiteDataStore.restoreData(state.data) { error in
                if let error { c.resume(throwing: error) } else { c.resume() }
            }
        }
    }

    // MARK: Looking

    /// Opens the site and returns how long it took, in seconds.
    @discardableResult
    public func open(_ url: URL) async throws -> Double {
        loadError = nil
        let start = ContinuousClock.now
        webView.load(URLRequest(url: url, timeoutInterval: 45))
        let seconds = await settle(longest: 45, since: start)
        if let loadError { throw BrowserError.cannotOpen(loadError.localizedDescription) }
        return seconds
    }

    /// Waits for loading to end and the page to be still, and returns the loading time.
    @discardableResult
    func settle(longest: Double = 12, since start: ContinuousClock.Instant = .now) async -> Double {
        try? await Task.sleep(for: .milliseconds(350))
        while webView.isLoading, start.duration(to: .now) < .seconds(longest), !Task.isCancelled, loadError == nil {
            try? await Task.sleep(for: .milliseconds(100))
        }
        let loaded = start.duration(to: .now) / .seconds(1)
        // Pages built in the browser keep adding text after loading; wait until the amount stops changing.
        var last = -1
        for _ in 0..<8 where !Task.isCancelled {
            let now = await state().textLength
            if now == last, now > 0 { break }
            last = now
            try? await Task.sleep(for: .milliseconds(300))
        }
        return loaded
    }

    private func call(_ script: String, _ arguments: [String: Any] = [:]) async -> [String: Any]? {
        (try? await webView.callAsyncJavaScript(script, arguments: arguments, in: nil, contentWorld: world)) as? [String: Any]
    }

    func run(_ script: String, _ arguments: [String: Any] = [:]) async -> Any? {
        try? await webView.callAsyncJavaScript(script, arguments: arguments, in: nil, contentWorld: world)
    }

    /// The result as JSON, so it can leave the main actor.
    func json(_ script: String) async -> JSONValue? {
        guard let value = await run(script), JSONSerialization.isValidJSONObject(value),
              let data = try? JSONSerialization.data(withJSONObject: value) else { return nil }
        return try? JSONDecoder().decode(JSONValue.self, from: data)
    }

    public func state() async -> PageState {
        guard let d = await call(PageScript.state) else { return PageState(url: webView.url?.absoluteString ?? "", title: webView.title ?? "") }
        func int(_ k: String) -> Int { (d[k] as? NSNumber)?.intValue ?? 0 }
        return PageState(url: d["url"] as? String ?? "", title: d["title"] as? String ?? "", y: int("y"), height: int("height"),
                         view: int("view"), textLength: int("text"))
    }

    public func picture(quality: Double = 0.7) async throws -> PagePicture {
        let config = WKSnapshotConfiguration()
        config.afterScreenUpdates = true
        let image = try await webView.takeSnapshot(configuration: config)
        let size = CGSize(width: device.viewport.width * device.imageScale, height: device.viewport.height * device.imageScale)
        guard let source = image.cgImage(forProposedRect: nil, context: nil, hints: nil),
              let picture = Self.encode(source, size: size, colorBlind: need == .colorBlind, quality: quality) else {
            throw BrowserError.cannotOpen("The page couldn’t be drawn.")
        }
        return picture
    }

    nonisolated static func encode(_ source: CGImage, size: CGSize, colorBlind: Bool, quality: Double) -> PagePicture? {
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        func draw(_ image: CGImage, _ w: Int, _ h: Int, gray: Bool) -> CGContext? {
            let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: gray ? w : 0,
                              space: gray ? CGColorSpaceCreateDeviceGray() : space,
                              bitmapInfo: gray ? CGImageAlphaInfo.none.rawValue : CGImageAlphaInfo.noneSkipLast.rawValue)
            c?.interpolationQuality = .high
            c?.setFillColor(gray ? CGColor(gray: 1, alpha: 1) : CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
            c?.fill(CGRect(x: 0, y: 0, width: w, height: h))
            c?.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            return c
        }
        guard var image = draw(source, Int(size.width), Int(size.height), gray: false)?.makeImage(),
              let small = draw(image, 64, 64, gray: true), let pixels = small.data else { return nil }
        let fingerprint = Array(UnsafeRawBufferPointer(start: pixels, count: 64 * 64))
        if colorBlind, let filtered = deuteranopia(image) { image = filtered }
        let rep = NSBitmapImageRep(cgImage: image)
        guard let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: quality]) else { return nil }
        return PagePicture(jpeg: jpeg, fingerprint: fingerprint)
    }

    /// Red-green colour blindness (deuteranopia), after Machado, Oliveira and Fernandes (2009), in linear light.
    nonisolated static func deuteranopia(_ image: CGImage) -> CGImage? {
        let input = CIImage(cgImage: image)
        let filtered = input.applyingFilter("CIColorMatrix", parameters: [
            "inputRVector": CIVector(x: 0.367322, y: 0.860646, z: -0.227968, w: 0),
            "inputGVector": CIVector(x: 0.280085, y: 0.672501, z: 0.047413, w: 0),
            "inputBVector": CIVector(x: -0.011820, y: 0.042940, z: 0.968881, w: 0),
        ])
        let context = CIContext(options: [.workingColorSpace: CGColorSpace(name: CGColorSpace.extendedLinearSRGB)!])
        return context.createCGImage(filtered, from: input.extent, format: .RGBA8, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!)
    }

    // MARK: Acting

    func probe(_ p: CGPoint) async -> Probe {
        guard let d = await call(PageScript.probe, ["x": p.x / zoom, "y": p.y / zoom]) else { return Probe() }
        return Probe(tag: d["tag"] as? String ?? "", label: d["label"] as? String ?? "", interactive: (d["interactive"] as? Bool) ?? false,
                     editable: (d["editable"] as? Bool) ?? false, options: d["options"] as? [String] ?? [])
    }

    private func mouse(_ type: NSEvent.EventType, _ p: CGPoint) {
        guard let e = NSEvent.mouseEvent(with: type, location: CGPoint(x: p.x, y: device.viewport.height - p.y), modifierFlags: [],
                                         timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                                         eventNumber: 0, clickCount: type == .mouseMoved ? 0 : 1, pressure: type == .leftMouseDown ? 1 : 0) else { return }
        switch type {
        case .mouseMoved:
            webView.mouseMoved(with: e)
            // WebKit listens for movement through the owner of its tracking area, and that is what opens hover menus.
            for owner in Set(webView.trackingAreas.compactMap { $0.owner as? NSResponder }) where owner !== webView { owner.mouseMoved(with: e) }
            for owner in webView.trackingAreas.compactMap({ $0.owner as? NSObject }) where !(owner is NSResponder) {
                if owner.responds(to: #selector(NSResponder.mouseMoved(with:))) { owner.perform(#selector(NSResponder.mouseMoved(with:)), with: e) }
            }
        case .leftMouseDown: webView.mouseDown(with: e)
        case .leftMouseUp: webView.mouseUp(with: e)
        default: break
        }
    }

    func hover(_ p: CGPoint) async {
        mouse(.mouseMoved, p)
        try? await Task.sleep(for: .milliseconds(120))
    }

    func click(_ p: CGPoint) async {
        await hover(p)
        mouse(.leftMouseDown, p)
        try? await Task.sleep(for: .milliseconds(60))
        mouse(.leftMouseUp, p)
    }

    enum Key { case tab, enter, escape
        var characters: String { switch self { case .tab: "\t"; case .enter: "\r"; case .escape: "\u{1b}" } }
        var code: UInt16 { switch self { case .tab: 48; case .enter: 36; case .escape: 53 } }
    }

    func press(_ key: Key) async {
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            guard let e = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                           windowNumber: window.windowNumber, context: nil, characters: key.characters,
                                           charactersIgnoringModifiers: key.characters, isARepeat: false, keyCode: key.code) else { continue }
            if type == .keyDown { webView.keyDown(with: e) } else { webView.keyUp(with: e) }
        }
        try? await Task.sleep(for: .milliseconds(80))
    }

    /// Types into the focused field, replacing what is there. False when nothing is ready for typing.
    func type(_ text: String) async -> Bool {
        if await run(PageScript.setPickerValue, ["text": text]) as? Bool == true { return true }
        guard await run(PageScript.clearField) as? Bool == true else { return false }
        let searching = await run(PageScript.isSearch + "; return isSearch(document.activeElement);") as? Bool ?? false
        webView.insertText(String(text.prefix(400)))
        try? await Task.sleep(for: .milliseconds(150))
        if !searching, text.count >= 3 {
            typedValues.append(text)
        }
        return true
    }

    func choose(_ text: String, at p: CGPoint) async -> Bool {
        await run(PageScript.choose, ["x": p.x / zoom, "y": p.y / zoom, "text": text]) as? Bool ?? false
    }

    func scroll(pages: Double) async {
        // The wheel event goes to whatever is under the middle of the screen, such as an open panel.
        let middle = CGPoint(x: device.viewport.width / 2 / zoom, y: device.viewport.height / 2 / zoom)
        _ = await run("""
            let e = document.elementFromPoint(x, y);
            while (e && e !== document.body && e !== document.documentElement) {
                const s = getComputedStyle(e);
                if (/(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 20) { e.scrollBy({top: e.clientHeight * pages}); return true; }
                e = e.parentElement;
            }
            window.scrollBy({top: innerHeight * pages, behavior: 'instant'}); return true;
            """, ["x": middle.x, "y": middle.y, "pages": pages])
        try? await Task.sleep(for: .milliseconds(500))
    }

    func back() -> Bool {
        guard webView.canGoBack else { return false }
        webView.goBack()
        return true
    }

    /// Returns and clears what happened since the last call.
    func takeEvents() -> (stopped: String?, dialog: String?) {
        defer { stopped = []; dialog = nil }
        return (stopped.first, dialog)
    }
    func takeLoadError() -> String? { defer { loadError = nil }; return loadError?.localizedDescription }

    fileprivate func received(_ kind: String, _ label: String) {
        switch kind {
        case "stopped": stopped.append(label.isEmpty ? "Submit" : label)
        case "error" where errors.count < 50: errors.append(label)
        default: break
        }
    }
}

private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var session: BrowserSession?
    init(_ session: BrowserSession) { self.session = session }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let d = message.body as? [String: Any], let kind = d["kind"] as? String else { return }
        session?.received(kind, d["label"] as? String ?? "")
    }
}

extension BrowserSession: WKNavigationDelegate, WKUIDelegate {
    public func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url, let scheme = url.scheme?.lowercased() else { return .cancel }
        // Mail, phone and app links would open other apps on this Mac.
        guard ["http", "https", "about", "blob", "data"].contains(scheme), !action.shouldPerformDownload else { return .cancel }
        let address = url.absoluteString.removingPercentEncoding ?? url.absoluteString
        if typedValues.contains(where: { address.contains($0) }) { received("stopped", "Submit"); return .cancel }
        return .allow
    }

    public func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        if response.isForMainFrame { httpStatus = (response.response as? HTTPURLResponse)?.statusCode ?? 200 }
        return response.canShowMIMEType ? .allow : .cancel
    }

    public func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard !typedValues.isEmpty, let data = try? JSONEncoder().encode(typedValues), let list = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.__wg && window.__wg.remember(\(list))")
    }

    public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { note(error) }
    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { note(error) }
    private func note(_ error: Error) {
        let e = error as NSError
        // Cancelled and "frame load interrupted" follow from WebGrade's own blocking or a newer page load.
        if e.code == NSURLErrorCancelled || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
        loadError = error
    }
    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { crashed = true }

    /// Links that open a new tab load in the same view.
    public func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                        windowFeatures: WKWindowFeatures) -> WKWebView? {
        if action.targetFrame == nil, let url = action.request.url, ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
            webView.load(action.request)
        }
        return nil
    }

    public func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
        dialog = message
    }
    public func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
        dialog = message
        return false
    }
    public func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo) async -> String? {
        dialog = prompt
        return nil
    }
    public func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo) async -> [URL]? { nil }
    public func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin, initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision { .deny }
}
