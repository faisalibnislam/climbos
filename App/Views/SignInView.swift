import SwiftUI
import WebGradeKit
import WebKit

/// A browser window where the owner signs in to the website once. WebGrade copies that session to each visitor.
struct SignInView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var browser: SignInBrowser?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Button("Back", systemImage: "chevron.left") { browser?.view.goBack() }.labelStyle(.iconOnly).disabled(browser?.canGoBack != true).help("Back")
                Label(browser?.address ?? "", systemImage: browser?.isSecure == true ? "lock" : "exclamationmark.triangle")
                    .lineLimit(1).truncationMode(.middle).foregroundStyle(.secondary)
                    .help(browser?.isSecure == true ? "Secure connection" : "This page isn’t using a secure connection")
                Spacer(minLength: 8)
                Text("Sign in, then press Done.").foregroundStyle(.secondary)
                Button("Done") { finish() }.buttonStyle(.borderedProminent).disabled(browser == nil)
            }
            .padding(12)
            Divider()
            if let browser { SignInPage(browser: browser) } else { ContentUnavailableView("No website chosen", systemImage: "globe") }
        }
        .frame(minWidth: 640, minHeight: 480)
        .onChange(of: model.signInURL, initial: true) { open() }
        .onDisappear { browser = nil; model.signInURL = nil }
    }

    private func open() {
        guard let url = model.signInURL, let host = AppModel.host(url) else { return }
        let id = model.preferences.signIns[host].flatMap(UUID.init(uuidString:)) ?? UUID()
        browser = SignInBrowser(url: url, host: host, id: id)
    }
    private func finish() {
        if let browser { model.preferences.signIns[browser.host] = browser.id.uuidString }
        dismiss()
    }
}

@MainActor @Observable
final class SignInBrowser: NSObject, WKUIDelegate {
    let host: String
    let id: UUID
    @ObservationIgnored let view: WKWebView
    private(set) var address = ""
    private(set) var isSecure = false
    private(set) var canGoBack = false
    @ObservationIgnored private var watchers: [NSKeyValueObservation] = []

    init(url: URL, host: String, id: UUID) {
        self.host = host; self.id = id
        let c = WKWebViewConfiguration()
        c.websiteDataStore = WKWebsiteDataStore(forIdentifier: id)
        view = WKWebView(frame: .zero, configuration: c)
        view.customUserAgent = BrowserSession.desktopAgent
        super.init()
        view.uiDelegate = self
        watchers = [
            view.observe(\.url, options: [.initial, .new]) { [weak self] v, _ in
                MainActor.assumeIsolated { self?.address = v.url?.host() ?? ""; self?.isSecure = v.url?.scheme == "https" || ["localhost", "127.0.0.1"].contains(v.url?.host()) }
            },
            view.observe(\.canGoBack, options: [.new]) { [weak self] v, _ in MainActor.assumeIsolated { self?.canGoBack = v.canGoBack } },
        ]
        view.load(URLRequest(url: url))
    }

    /// Sign-in pages that open a new window continue in this one.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        webView.load(action.request)
        return nil
    }
}

private struct SignInPage: NSViewRepresentable {
    let browser: SignInBrowser
    func makeNSView(context: Context) -> NSView { let v = NSView(); attach(v); return v }
    func updateNSView(_ v: NSView, context: Context) { if browser.view.superview !== v { attach(v) } }
    private func attach(_ v: NSView) {
        v.subviews.forEach { $0.removeFromSuperview() }
        browser.view.frame = v.bounds
        browser.view.autoresizingMask = [.width, .height]
        v.addSubview(browser.view)
    }
}
