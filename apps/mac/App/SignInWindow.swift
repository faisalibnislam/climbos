import SwiftUI
import WebKit

/// A browser window where the person signs in to a website once. What the website then remembers goes to the keychain, for tests on this Mac.
@MainActor @Observable
final class SignInWindow: NSObject, NSWindowDelegate, WKUIDelegate {
    let host: String
    private(set) var address = ""
    private(set) var isSecure = false
    private(set) var canGoBack = false
    private(set) var isSaving = false
    @ObservationIgnored let view: WKWebView
    @ObservationIgnored private let window: NSWindow
    @ObservationIgnored private var done: CheckedContinuation<String?, Never>?
    @ObservationIgnored private var watchers: [NSKeyValueObservation] = []

    init(url: URL, host: String) {
        self.host = host
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.applicationNameForUserAgent = "Version/26.0 Safari/605.1.15"
        view = WKWebView(frame: .zero, configuration: c)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 760), styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: true)
        super.init()
        view.uiDelegate = self
        watchers = [
            view.observe(\.url, options: [.initial, .new]) { [weak self] v, _ in
                MainActor.assumeIsolated { self?.address = v.url?.host() ?? ""; self?.isSecure = v.url?.scheme == "https" || ["localhost", "127.0.0.1"].contains(v.url?.host()) }
            },
            view.observe(\.canGoBack, options: [.new]) { [weak self] v, _ in MainActor.assumeIsolated { self?.canGoBack = v.canGoBack } },
        ]
        window.title = "Sign in to \(host)"
        window.isReleasedWhenClosed = false
        window.contentMinSize = NSSize(width: 640, height: 480)
        window.delegate = self
        window.contentView = NSHostingView(rootView: SignInView(browser: self))
        view.load(URLRequest(url: url))
    }

    /// What the website remembers, or nil when the person closes the window.
    func run() async -> String? {
        window.center()
        window.makeKeyAndOrderFront(nil)
        return await withCheckedContinuation { done = $0 }
    }
    func save() {
        isSaving = true
        Task {
            let state = await Self.state(of: view)
            done?.resume(returning: state); done = nil
            window.close()
        }
    }
    func close() { window.close() }
    func windowWillClose(_ notification: Notification) { done?.resume(returning: nil); done = nil }

    /// Cookies and the page's own storage, the way the test browser reads them.
    static func state(of view: WKWebView) async -> String? {
        let cookies: [JSONValue] = await view.configuration.websiteDataStore.httpCookieStore.allCookies().map { c in
            // Without a policy, a cookie goes along everywhere in WebKit.
            let site: String = switch c.sameSitePolicy { case .sameSiteStrict: "Strict"; case .sameSiteLax: "Lax"; default: "None" }
            return ["name": .string(c.name), "value": .string(c.value), "domain": .string(c.domain), "path": .string(c.path), "expires": .int(c.expiresDate.map { Int($0.timeIntervalSince1970) } ?? -1),
                    "httpOnly": .bool(c.isHTTPOnly), "secure": .bool(c.isSecure), "sameSite": .string(site)]
        }
        var origins: [JSONValue] = []
        if let found = try? await view.evaluateJavaScript("JSON.stringify({ origin: location.origin, localStorage: Object.entries(localStorage).map(([name, value]) => ({ name, value })) })") as? String,
           let origin = try? JSONDecoder().decode(JSONValue.self, from: Data(found.utf8)), origin["origin"]?.string?.hasPrefix("http") == true { origins = [origin] }
        guard let data = try? JSONEncoder().encode(["cookies": .array(cookies), "origins": .array(origins)] as JSONValue) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    /// Sign-in pages that open a new window continue in this one.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        webView.load(action.request)
        return nil
    }
}

private struct SignInView: View {
    let browser: SignInWindow

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Button("Back") { browser.view.goBack() }.buttonStyle(.climb(false)).disabled(!browser.canGoBack)
                Image(systemName: browser.isSecure ? "lock.fill" : "exclamationmark.triangle.fill").font(.system(size: 11)).foregroundStyle(browser.isSecure ? Theme.quiet : Theme.warn)
                    .help(browser.isSecure ? "Secure connection" : "This page isn’t using a secure connection")
                Text(browser.address).lineLimit(1).truncationMode(.middle).foregroundStyle(browser.isSecure ? Theme.quiet : Theme.warn)
                Spacer(minLength: 8)
                Text("Sign in, then press Done.").foregroundStyle(Theme.quiet)
                Button("Done") { browser.save() }.buttonStyle(.climb(true)).disabled(browser.isSaving)
            }
            .font(.climb(13)).padding(12).background(Color(nsColor: Theme.shell))
            Divider()
            Web(view: browser.view)
        }
    }
}

/// A web view that already exists, in SwiftUI.
struct Web: NSViewRepresentable {
    let view: WKWebView
    func makeNSView(context: Context) -> WKWebView { view }
    func updateNSView(_ v: WKWebView, context: Context) {}
}
