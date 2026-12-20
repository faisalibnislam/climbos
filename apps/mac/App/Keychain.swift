import Foundation
import Security
import WebKit

/// Small secrets in this Mac's login keychain.
enum Keychain {
    private static func query(_ service: String, _ account: String?) -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        if let account { q[kSecAttrAccount as String] = account }
        return q
    }
    static func read(_ service: String, _ account: String) -> String? {
        var q = query(service, account), out: AnyObject?
        q[kSecReturnData as String] = true
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
    @discardableResult static func write(_ service: String, _ account: String, _ text: String) -> Bool {
        let data = Data(text.utf8)
        if SecItemUpdate(query(service, account) as CFDictionary, [kSecValueData: data] as CFDictionary) == errSecSuccess { return true }
        var q = query(service, account)
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }
    static func remove(_ service: String, _ account: String) { SecItemDelete(query(service, account) as CFDictionary) }
    static func accounts(_ service: String) -> [String] {
        var q = query(service, nil), out: AnyObject?
        q[kSecMatchLimit as String] = kSecMatchLimitAll
        q[kSecReturnAttributes as String] = true
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let items = out as? [[String: Any]] else { return [] }
        return items.compactMap { $0[kSecAttrAccount as String] as? String }.sorted()
    }
    /// A development build that uses a server on this Mac keeps its secrets apart from the real ones.
    static func service(_ name: String) -> String { "app.climbos.climbOS.\(name)" + (Site.isLive ? "" : ".local") }
}

/// The sign-in to climbOS. The website sets it as a cookie, which scripts in the page can't read. The app keeps that cookie in the keychain.
@MainActor final class Session: NSObject, WKHTTPCookieStoreObserver {
    private struct Saved: Codable, Equatable { var value: String, expires: Date? }
    private static let name = Site.address.scheme == "https" ? "__Host-climbos" : "climbos"
    private let service = Keychain.service("web-session")
    private var saved: Saved?
    private weak var store: WKHTTPCookieStore?

    func restore(to store: WKHTTPCookieStore) async {
        if let text = Keychain.read(service, "session"), let s = try? JSONDecoder().decode(Saved.self, from: Data(text.utf8)), s.expires ?? .distantFuture > .now, let cookie = Self.cookie(s.value, s.expires) {
            saved = s
            await store.setCookie(cookie)
        }
        self.store = store
        store.add(self)
    }
    static func cookie(_ value: String, _ expires: Date?) -> HTTPCookie? {
        var p: [HTTPCookiePropertyKey: Any] = [.name: name, .value: value, .domain: Site.address.host() ?? "", .path: "/", .sameSitePolicy: HTTPCookieStringPolicy.sameSiteLax, HTTPCookiePropertyKey("HttpOnly"): "TRUE"]
        if Site.address.scheme == "https" { p[.secure] = "TRUE" }
        if let expires { p[.expires] = expires }
        return HTTPCookie(properties: p)
    }
    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        Task {
            let cookie = await cookieStore.allCookies().first { $0.name == Self.name && $0.domain == Site.address.host() && !$0.value.isEmpty }
            let now = cookie.map { Saved(value: $0.value, expires: $0.expiresDate) }
            guard now?.value != saved?.value else { return }
            saved = now
            if let now, let text = try? JSONEncoder().encode(now) { Keychain.write(service, "session", String(decoding: text, as: UTF8.self)) } else { Keychain.remove(service, "session") }
        }
    }
}

/// Sign-ins to websites that are tested from this Mac, by website. They go to the helper for a test and nowhere else.
enum SignIns {
    private static var service: String { Keychain.service("website-sign-ins") }
    static var hosts: [String] { Keychain.accounts(service) }
    static func read(_ host: String) -> String? { Keychain.read(service, host) }
    static func write(_ host: String, _ state: String) -> Bool { Keychain.write(service, host, state) }
    static func remove(_ host: String) { Keychain.remove(service, host) }
}
