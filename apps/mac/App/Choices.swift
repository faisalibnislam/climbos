import Foundation
import WebKit

/// Light or dark, the sidebar's width and other small choices of the page. The window keeps nothing on disk by itself, so they are
/// kept here and put back at the next start. Never the sign-in, which only the keychain holds, and never anything the page doesn't call climbOS's own.
@MainActor final class Choices: NSObject, WKHTTPCookieStoreObserver, WKScriptMessageHandler {
    private struct Saved: Codable, Equatable { var theme: String?; var items: [String: String] = [:] }
    /// The most choices kept, and the most characters of one.
    static let most = 50, longest = 2000
    private static let themes: Set = ["light", "dark", "system"]
    private let defaults: UserDefaults
    private let key = "choices" + (Site.isLive ? "" : ".local")
    private var saved = Saved()
    private weak var store: WKHTTPCookieStore?
    var theme: String? { saved.theme }
    var items: [String: String] { saved.items }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        super.init()
        if let data = defaults.data(forKey: key), let s = try? JSONDecoder().decode(Saved.self, from: data) { saved = s }
    }
    private func write(_ change: (inout Saved) -> Void) {
        let before = saved
        change(&saved)
        if saved != before, let data = try? JSONEncoder().encode(saved) { defaults.set(data, forKey: key) }
    }
    func keepTheme(_ value: String) { if Self.themes.contains(value) { write { $0.theme = value } } }
    /// `nil` takes a choice away.
    func keep(_ name: String, _ value: String?) {
        guard name.hasPrefix("climbos.") || name.hasPrefix("climbos-chat:"), name.count <= 100 else { return }
        guard let value else { return write { $0.items[name] = nil } }
        guard value.count <= Self.longest, saved.items[name] != nil || saved.items.count < Self.most else { return }
        write { $0.items[name] = value }
    }

    /// Before the page is made: puts the choices back at the first page, and hears of every later change.
    func follow(_ c: WKWebViewConfiguration) {
        c.userContentController.add(self, contentWorld: .page, name: "choices")
        c.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page))
    }
    var script: String {
        let kept = (try? JSONEncoder().encode(items)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        return """
            (() => {
              if (location.origin !== \(Self.quoted(Self.origin))) return;
              const own = (k) => typeof k === 'string' && (k.startsWith('climbos.') || k.startsWith('climbos-chat:'));
              if (!sessionStorage.getItem('climbos-back')) {
                sessionStorage.setItem('climbos-back', '1');
                for (const [k, v] of Object.entries(\(kept))) localStorage.setItem(k, v);
              }
              const { setItem, removeItem } = Storage.prototype, tell = (name, value) => { if (own(name)) webkit.messageHandlers.choices.postMessage({ name, value }); };
              Storage.prototype.setItem = function (k, v) { setItem.call(this, k, v); if (this === localStorage) tell(String(k), String(v)); };
              Storage.prototype.removeItem = function (k) { removeItem.call(this, k); if (this === localStorage) tell(String(k), null); };
            })();
            """
    }
    private static let origin = Site.address.absoluteString.hasSuffix("/") ? String(Site.address.absoluteString.dropLast()) : Site.address.absoluteString
    private static func quoted(_ s: String) -> String { (try? JSONEncoder().encode(s)).map { String(decoding: $0, as: UTF8.self) } ?? "''" }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any], let name = body["name"] as? String else { return }
        keep(name, body["value"] as? String)
    }

    // The theme is a cookie, so the server draws the right colors at once.
    func restore(to store: WKHTTPCookieStore) async {
        if let theme, let cookie = HTTPCookie(properties: [.name: "theme", .value: theme, .domain: Site.address.host() ?? "", .path: "/", .expires: Date.now + 365 * 86_400, .sameSitePolicy: HTTPCookieStringPolicy.sameSiteLax]) { await store.setCookie(cookie) }
        self.store = store
        store.add(self)
    }
    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        Task { if let c = await cookieStore.allCookies().first(where: { $0.name == "theme" && $0.domain == Site.address.host() }) { keepTheme(c.value) } }
    }
}
