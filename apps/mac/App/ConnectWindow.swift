import AppKit
import AuthenticationServices

/// Google and Facebook refuse to ask for permission inside an app's own web view, so connecting an account happens in a system window.
/// What it sends back is a code that is worthless alone: the cloud takes it only from the signed-in person who started, and for Google with the verifier it kept.
@MainActor final class ConnectWindow: NSObject, ASWebAuthenticationPresentationContextProviding {
    typealias Finished = @Sendable (URL?, (any Error)?) -> Void
    private var running: ASWebAuthenticationSession?
    private weak var window: NSWindow?
    /// The page's question, answered once: when the window closes.
    private var asked: (attempt: UUID, answer: CheckedContinuation<URL?, any Error>)?
    /// The starts whose window has closed. A click that arrives just after it closed must not open the old address again.
    private var closed: Set<String> = []
    private let begin: (@MainActor (URL, @escaping Finished) -> Bool)?, forward: @MainActor () -> Void

    /// The tests pass their own `begin` and `forward`, so that they open no window.
    init(begin: (@MainActor (URL, @escaping Finished) -> Bool)? = nil, forward: @escaping @MainActor () -> Void = ConnectWindow.showBrowser) {
        self.begin = begin; self.forward = forward
    }

    /// Opens the page where the person says yes and answers when that window closes: with the page to go to next, or nil when the person closed it.
    func ask(_ url: URL, in window: NSWindow?) async throws -> URL? {
        guard Self.allowed(url), let state = Self.value("state", in: url) else { throw Problem("climbOS can’t connect an account at that address.") }
        if asked != nil { forward(); throw Problem("The window to connect an account is already open.") }
        guard !closed.contains(state) else { throw Problem("That window has closed. Connect again.") }
        self.window = window
        let attempt = UUID()
        return try await withCheckedThrowingContinuation { answer in
            asked = (attempt, answer)
            let done = Self.finished(state: state) { [weak self] page in
                guard let self, asked?.attempt == attempt else { return }
                closed.insert(state)
                end(attempt, .success(page))
            }
            if !(begin ?? open)(url, done) { end(attempt, .failure(Problem("The window to connect the account couldn’t be opened. Try again."))) }
        }
    }
    /// The system may call back twice, or late for a window that never opened. Only the first answer to the question that waits counts.
    private func end(_ attempt: UUID, _ result: Result<URL?, any Error>) {
        guard let asked, asked.attempt == attempt else { return }
        self.asked = nil; running = nil
        asked.answer.resume(with: result)
    }
    private func open(_ url: URL, _ done: @escaping Finished) -> Bool {
        let session = ASWebAuthenticationSession(url: url, callback: .customScheme("climbos"), completionHandler: done)
        session.presentationContextProvider = self
        running = session
        return session.start()
    }
    /// The system window belongs to the default browser and can't be asked forward itself, so the browser is.
    static func showBrowser() {
        guard let app = NSWorkspace.shared.urlForApplication(toOpen: URL(string: "https://climbos.app")!),
              let browser = NSWorkspace.shared.runningApplications.first(where: { $0.bundleURL?.standardizedFileURL == app.standardizedFileURL }) else { return }
        NSApp.yieldActivation(to: browser)
        browser.activate()
    }

    /// Google's and Facebook's own pages, and the site's pretend one, which only a development server has.
    nonisolated static func allowed(_ url: URL, base: URL = Site.address) -> Bool {
        if Site.isSame(url, base) { return url.path() == "/link/fake" }
        return url.scheme == "https" && url.port == nil && ["accounts.google.com", "www.facebook.com"].contains(url.host())
    }

    /// What runs when the window closes. The system calls it on a queue of its own, so it hops to the main thread itself.
    /// No page means the person closed the window.
    nonisolated static func finished(state: String, then: @escaping @MainActor @Sendable (URL?) -> Void) -> Finished {
        { back, error in
            let next: URL? = if let back { page(for: back, state: state) }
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

    /// What a page is told: the address without the site, which it has itself.
    nonisolated static func answer(_ page: URL) -> String { page.path(percentEncoded: true) + (page.query(percentEncoded: true).map { "?" + $0 } ?? "") }
    nonisolated private static func value(_ name: String, in url: URL) -> String? {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == name }?.value.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// The website's page that finishes connecting, or Settings with the reason there is nothing to finish. `state` is the one this app sent: an answer to another start isn't used.
    nonisolated static func page(for back: URL, state sent: String) -> URL? {
        guard back.scheme == "climbos", back.host() == "connect" else { return nil }
        guard let state = value("state", in: back), state == sent else { return settings("failed") }
        guard value("problem", in: back) == nil, let code = value("code", in: back) else { return settings(value("problem", in: back)) }
        var c = URLComponents(url: Site.address.appending(path: "link/finish"), resolvingAgainstBaseURL: false)!
        c.queryItems = [URLQueryItem(name: "state", value: state), URLQueryItem(name: "code", value: code)]
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")  // the website reads a bare plus as a space
        return c.url
    }
}
