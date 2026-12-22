import AppKit
import AuthenticationServices

/// Google and Facebook refuse to ask for permission inside an app's own web view, so connecting an account happens in a system window.
/// What it sends back is a code that is worthless alone: the cloud takes it only from the signed-in person who started, and for Google with the verifier it kept.
@MainActor final class ConnectWindow: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var running: ASWebAuthenticationSession?
    private weak var window: NSWindow?

    /// Opens the page where the person says yes, then hands back the page the window should open. Any other address is ignored.
    func start(url: URL, in window: NSWindow?, open: @escaping @MainActor @Sendable (URL) -> Void) throws {
        guard running == nil, Self.allowed(url) else { return }
        self.window = window
        let session = ASWebAuthenticationSession(url: url, callback: .customScheme("climbos"), completionHandler: Self.finished { [weak self] page in
            self?.running = nil
            if let page { open(page) }
        })
        session.presentationContextProvider = self
        running = session
        if !session.start() { running = nil; throw Problem("The window to connect the account couldn’t be opened. Try again.") }
    }

    /// Google's and Facebook's own pages, and the site's pretend one, which only a development server has.
    nonisolated static func allowed(_ url: URL, base: URL = Site.address) -> Bool {
        if Site.isSame(url, base) { return url.path() == "/link/fake" }
        return url.scheme == "https" && url.port == nil && ["accounts.google.com", "www.facebook.com"].contains(url.host())
    }

    /// What runs when the window closes. The system calls it on a queue of its own, so it hops to the main thread itself.
    /// No page means the person closed the window.
    nonisolated static func finished(then: @escaping @MainActor @Sendable (URL?) -> Void) -> @Sendable (URL?, (any Error)?) -> Void {
        { back, error in
            let next: URL? = if let back { page(for: back) }
                else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { nil }
                else { settings("failed") }
            Task { @MainActor in then(next) }
        }
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated { window ?? NSApp.keyWindow ?? ASPresentationAnchor() }
    }

    /// Why connecting didn't work, in the website's own words: PROBLEMS in apps/web/src/lib/connect.ts has the sentence for each.
    nonisolated private static let problems: Set = ["cancelled", "provider", "no_permission", "failed"]
    /// Settings, with the sentence for one of those. Nothing else from the callback is passed on; another word gives the general sentence.
    nonisolated private static func settings(_ problem: String?) -> URL {
        let known = problem.flatMap { problems.contains($0) ? $0 : nil } ?? "failed"
        return Site.address.appending(path: "app/settings/accounts").appending(queryItems: [URLQueryItem(name: "problem", value: known)])
    }

    /// The website's page that finishes connecting, opened where the session is, or Settings with the reason there is nothing to finish.
    nonisolated static func page(for back: URL) -> URL? {
        guard back.scheme == "climbos", back.host() == "connect" else { return nil }
        let items = URLComponents(url: back, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value.flatMap { $0.isEmpty ? nil : $0 } }
        guard value("problem") == nil, let state = value("state"), let code = value("code") else { return settings(value("problem")) }
        var c = URLComponents(url: Site.address.appending(path: "link/finish"), resolvingAgainstBaseURL: false)!
        c.queryItems = [URLQueryItem(name: "state", value: state), URLQueryItem(name: "code", value: code)]
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")  // the website reads a bare plus as a space
        return c.url
    }
}
