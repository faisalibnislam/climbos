import Foundation

/// The climbOS website, which is also this app's whole interface.
enum Site {
    static let address: URL = {
        #if DEBUG
        if let s = ProcessInfo.processInfo.environment["CLIMBOS_SERVER"] ?? UserDefaults.standard.string(forKey: "server"), let url = URL(string: s), isSafe(url) { return url }
        #endif
        return URL(string: "https://climbos.app")!
    }()
    static var isLive: Bool { address.host() == "climbos.app" }

    /// The sign-in goes only over an encrypted connection, or to this Mac.
    static func isSafe(_ url: URL) -> Bool { url.scheme == "https" ? url.host() != nil : url.scheme == "http" && ["localhost", "127.0.0.1"].contains(url.host()) }
    static func isSame(_ a: URL, _ b: URL) -> Bool { a.scheme == b.scheme && a.host() == b.host() && a.port == b.port }

    enum Place { case here, signIn, google, browser, nowhere }
    /// Where a page opens: the app's own pages in the window, everything else in the person's browser.
    static func place(_ url: URL, base: URL = address) -> Place {
        guard isSame(url, base) else { return ["http", "https", "mailto"].contains(url.scheme) ? .browser : .nowhere }
        let first = url.path().split(separator: "/").first.map(String.init)
        switch first {
        case nil: return .signIn  // signing out leads to the front page, which isn't part of the app
        case "app", "sign-in", "api": return .here
        case "link": return ["/link/finish", "/link/wait"].contains(url.path()) ? .here : .browser  // the end of connecting an account; ConnectWindow has the rest
        case "auth": return url.path() == "/auth/google" ? .google : .here
        default: return .browser
        }
    }
}
