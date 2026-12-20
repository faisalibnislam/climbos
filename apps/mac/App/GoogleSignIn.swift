import AppKit
import AuthenticationServices
import CryptoKit

/// Google refuses to sign in inside an app's own web view, so the sign-in happens in a system window.
/// The website sends back a ticket that opens the session only with the verifier this object keeps, for two minutes.
@MainActor final class GoogleSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var running: ASWebAuthenticationSession?
    private weak var window: NSWindow?

    /// Starts the sign-in, then hands back the page the window should open: the ticket's page, or the sign-in page with the problem.
    func start(next: String, in window: NSWindow?, open: @escaping @MainActor @Sendable (URL) -> Void) {
        guard running == nil else { return }
        self.window = window
        let verifier = Self.random(), challenge = Self.encode(Data(SHA256.hash(data: Data(verifier.utf8))))
        var start = URLComponents(url: Site.address.appending(path: "auth/google"), resolvingAgainstBaseURL: false)!
        start.queryItems = [URLQueryItem(name: "next", value: next), URLQueryItem(name: "mac", value: challenge)]
        let session = ASWebAuthenticationSession(url: start.url!, callback: .customScheme("climbos"), completionHandler: Self.finished(verifier: verifier, next: next) { [weak self] page in
            self?.running = nil
            if let page { open(page) }
        })
        session.presentationContextProvider = self
        running = session
        if !session.start() { running = nil; open(Self.signIn(["google": "failed", "next": next])) }
    }

    /// What runs when the window closes. The system calls it on a queue of its own, so it may not assume the main thread;
    /// it hops there itself. No page means the person closed the window.
    nonisolated static func finished(verifier: String, next: String, then: @escaping @MainActor @Sendable (URL?) -> Void) -> @Sendable (URL?, (any Error)?) -> Void {
        { back, error in
            let page: URL? = if let back { page(for: back, verifier: verifier, next: next) }
                else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { nil }
                else { signIn(["google": "failed", "next": next]) }
            Task { @MainActor in then(page) }
        }
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated { window ?? NSApp.keyWindow ?? ASPresentationAnchor() }
    }

    /// Where the window goes with what the website sent back.
    nonisolated static func page(for back: URL, verifier: String, next: String) -> URL {
        let items = URLComponents(url: back, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        if let ticket = value("ticket") {
            var c = URLComponents(url: Site.address.appending(path: "auth/google/finish"), resolvingAgainstBaseURL: false)!
            c.queryItems = [URLQueryItem(name: "ticket", value: ticket), URLQueryItem(name: "verifier", value: verifier)]
            return c.url!
        }
        return signIn(["google": value("google") ?? "failed", "next": value("next") ?? next])
    }
    nonisolated private static func signIn(_ query: [String: String]) -> URL {
        var c = URLComponents(url: Site.address.appending(path: "sign-in"), resolvingAgainstBaseURL: false)!
        c.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        return c.url!
    }
    nonisolated static func random() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return encode(Data(bytes))
    }
    nonisolated static func encode(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}
