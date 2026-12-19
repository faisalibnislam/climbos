import Foundation

/// Measures the site itself, without Claude: the home page on desktop and phone, and a few pages linked from its menu.
@MainActor
public struct TechnicalAudit {
    let url: URL
    let signIn: SignInState?
    let signedIn: Bool
    let maxPages: Int
    let linkSession: URLSession

    public init(url: URL, signedIn: Bool = false, signIn: SignInState? = nil, maxPages: Int = 5) {
        self.url = url; self.signedIn = signedIn; self.signIn = signIn; self.maxPages = maxPages
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 15
        c.httpAdditionalHeaders = ["User-Agent": BrowserSession.desktopAgent]
        linkSession = URLSession(configuration: c)
    }

    public struct Result: Sendable { public var audit: Audit; public var homeDesktop: Data; public var homePhone: Data }

    struct Link: Codable, Sendable { var href: String; var text: String; var nav: Bool }
    struct Page: Codable, Sendable {
        var url, title, lang, description, viewport, robots: String
        var h1, headings, images, noAlt, controls, unnamed, fields, unlabeled, textChecked, lowContrast, small, requests, insecure: Int
        var overflow, bytes, ttfb, dom, load, fcp: Double
        var skipped, ogTitle, canonical: Bool
        var noAltExamples, unnamedExamples, unlabeledExamples, contrastExamples, smallExamples: [String]
    }

    public func run(progress: (String) -> Void) async throws -> Result {
        let desktop = BrowserSession(device: .desktop, signedIn: signedIn), phone = BrowserSession(device: .phone, signedIn: signedIn)
        defer { desktop.close(); phone.close() }
        if let signIn { try await desktop.restore(signIn); try await phone.restore(signIn) }

        progress("Opening the home page")
        let homeSeconds = try await desktop.open(url)
        guard desktop.httpStatus < 400 else {
            throw BrowserError.cannotOpen(desktop.httpStatus == 403 || desktop.httpStatus == 429
                ? "The server refused the visit (error \(desktop.httpStatus)). It may block automated browsers."
                : "The server answered with error \(desktop.httpStatus).")
        }
        let homePicture = try await desktop.picture()
        guard let home = try await measure(desktop) else { throw BrowserError.cannotOpen("The page couldn’t be read.") }
        var links = (await desktop.json(PageScript.links)).flatMap { try? $0.decode([Link].self) } ?? []
        var pages = [AuditPage(url: home.url, title: home.title, text: await desktop.run(PageScript.text) as? String ?? "", loadSeconds: homeSeconds)]
        var measured = [home]

        _ = try await phone.open(url)
        let phonePicture = try await phone.picture()
        var phonePages = [Page]()
        if let p = try await measure(phone) { phonePages.append(p) }

        for next in Self.pagesToVisit(links, home: home.url, limit: maxPages - 1) {
            try Task.checkCancellation()
            progress("Checking \(next.path().isEmpty ? next.absoluteString : next.path())")
            guard let seconds = try? await desktop.open(next), desktop.httpStatus < 400, let page = try await measure(desktop) else { continue }
            measured.append(page)
            pages.append(AuditPage(url: page.url, title: page.title, text: await desktop.run(PageScript.text) as? String ?? "", loadSeconds: seconds))
            links += (await desktop.json(PageScript.links)).flatMap { try? $0.decode([Link].self) } ?? []
            if (try? await phone.open(next)) != nil, let p = try await measure(phone) { phonePages.append(p) }
        }
        progress("Testing links")
        let checked = await checkLinks(links.map(\.href))
        let checks = Self.checks(desktop: measured, phone: phonePages, broken: checked.broken, linksTested: checked.tested,
                                 linksUnclear: checked.unclear, errors: Array(Set(desktop.errors + phone.errors)).sorted())
        return Result(audit: Audit(pages: pages, checks: checks), homeDesktop: homePicture.jpeg, homePhone: phonePicture.jpeg)
    }

    private func measure(_ browser: BrowserSession) async throws -> Page? {
        try Task.checkCancellation()
        return (await browser.json(PageScript.audit)).flatMap { try? $0.decode(Page.self) }
    }

    /// Menu links first, same site only, each page once. Never a link that could sign out or change something.
    nonisolated static func pagesToVisit(_ links: [Link], home: String, limit: Int) -> [URL] {
        guard let homeURL = URL(string: home), limit > 0 else { return [] }
        func key(_ u: URL) -> String { (u.host() ?? "").replacing(/^www\./, with: "") + u.path().replacing(/\/$/, with: "") }
        var seen: Set = [key(homeURL)], out: [URL] = []
        for link in links.filter(\.nav) + links.filter({ !$0.nav }) where out.count < limit {
            guard let u = URL(string: link.href), key(u).hasPrefix((homeURL.host() ?? "").replacing(/^www\./, with: "")), u.query() == nil,
                  !link.href.contains(/(?i)log-?out|sign-?out|delete|remove|unsubscribe|\.(pdf|zip|dmg|jpe?g|png|mp4|exe|pkg)$/) else { continue }
            if seen.insert(key(u)).inserted { out.append(u) }
        }
        return out
    }

    private func checkLinks(_ all: [String]) async -> (tested: Int, broken: [String], unclear: Int) {
        var seen = Set<String>()
        let urls = all.compactMap { $0.split(separator: "#").first.map(String.init) }
            .filter { seen.insert($0).inserted && !$0.contains(/(?i)log-?out|sign-?out|delete|remove|unsubscribe/) }.prefix(60).compactMap(URL.init(string:))
        let session = linkSession
        return await withTaskGroup(of: (URL, Int).self) { group in
            var waiting = Array(urls)[...]
            var broken: [String] = [], unclear = 0
            @Sendable func status(_ url: URL) async -> Int {
                for method in ["HEAD", "GET"] {
                    var r = URLRequest(url: url); r.httpMethod = method
                    guard let (_, response) = try? await session.bytes(for: r), let http = response as? HTTPURLResponse else { continue }
                    if http.statusCode < 400 || method == "GET" { return http.statusCode }
                }
                return 0
            }
            for _ in 0..<6 { if let u = waiting.popFirst() { group.addTask { (u, await status(u)) } } }
            for await (url, code) in group {
                if code == 404 || code == 410 || code >= 500 { broken.append("\(code): \(url.absoluteString)") }
                // Many sites refuse automated requests, so these say nothing about the link itself.
                else if code == 0 || code >= 400 { unclear += 1 }
                if let u = waiting.popFirst(), !Task.isCancelled { group.addTask { (u, await status(u)) } }
            }
            return (urls.count, broken.sorted(), unclear)
        }
    }

    nonisolated static func checks(desktop: [Page], phone: [Page], broken: [String], linksTested: Int, linksUnclear: Int, errors: [String]) -> [AuditCheck] {
        var out: [AuditCheck] = []
        let home = desktop[0], n = desktop.count
        func sum(_ key: KeyPath<Page, Int>) -> Int { desktop.reduce(0) { $0 + $1[keyPath: key] } }
        func examples(_ key: KeyPath<Page, [String]>) -> [String] { var s = Set<String>(); return Array(desktop.flatMap { $0[keyPath: key] }.filter { s.insert($0).inserted }.prefix(6)) }
        func seconds(_ d: Double) -> String { d.formatted(.number.precision(.fractionLength(1))) + " s" }
        func share(_ id: String, _ area: CheckArea, _ title: String, bad: Int, of total: Int, noun: String, examples: [String], weight: Double) {
            let result: CheckResult = total == 0 ? .notChecked : bad == 0 ? .pass : Double(bad) / Double(total) <= 0.05 ? .warning : .fail
            out.append(AuditCheck(id: id, area: area, title: title, result: result,
                                  detail: total == 0 ? "Nothing to check." : "\(bad) of \(total) \(noun).", examples: bad == 0 ? [] : examples, weight: weight))
        }
        func pages(_ id: String, _ area: CheckArea, _ title: String, weight: Double = 1, bad: (Page) -> Bool, detail: (Int) -> String) {
            let b = desktop.filter(bad)
            out.append(AuditCheck(id: id, area: area, title: title, result: b.isEmpty ? .pass : b.count == n ? .fail : .warning,
                                  detail: detail(b.count), examples: b.isEmpty ? [] : b.prefix(6).map(\.url), weight: weight))
        }
        // Speed: measured on this Mac's connection.
        let fcp = home.fcp
        out.append(AuditCheck(id: "fcp", area: .speed, title: "First content appears", result: fcp == 0 ? .notChecked : fcp <= 1.8 ? .pass : fcp <= 3 ? .warning : .fail,
                              detail: fcp == 0 ? "The browser didn’t report it." : "\(seconds(fcp)) on the home page. Good is 1.8 s or less.", weight: 3))
        let slow = desktop.map(\.load).max() ?? 0
        out.append(AuditCheck(id: "load", area: .speed, title: "Pages finish loading", result: slow == 0 ? .notChecked : slow <= 3 ? .pass : slow <= 6 ? .warning : .fail,
                              detail: slow == 0 ? "The browser didn’t report it." : "Slowest page: \(seconds(slow)).", weight: 2))
        out.append(AuditCheck(id: "ttfb", area: .speed, title: "Server response", result: home.ttfb == 0 ? .notChecked : home.ttfb <= 0.8 ? .pass : home.ttfb <= 1.8 ? .warning : .fail,
                              detail: home.ttfb == 0 ? "The browser didn’t report it." : "\(seconds(home.ttfb)) on the home page. Good is 0.8 s or less.", weight: 1))
        let mb = home.bytes / 1_000_000
        out.append(AuditCheck(id: "weight", area: .speed, title: "Page weight", result: mb <= 2.5 ? .pass : mb <= 5 ? .warning : .fail,
                              detail: "At least \(mb.formatted(.number.precision(.fractionLength(1)))) MB in \(home.requests) requests on the home page. Some servers hide file sizes.", weight: 1))
        // Accessibility
        share("contrast", .accessibility, "Text contrast", bad: sum(\.lowContrast), of: sum(\.textChecked), noun: "text elements are too faint against a plain background", examples: examples(\.contrastExamples), weight: 3)
        share("alt", .accessibility, "Image descriptions", bad: sum(\.noAlt), of: sum(\.images), noun: "images have no alt attribute", examples: examples(\.noAltExamples), weight: 2)
        share("names", .accessibility, "Named buttons and links", bad: sum(\.unnamed), of: sum(\.controls), noun: "buttons and links have no name for screen readers", examples: examples(\.unnamedExamples), weight: 3)
        share("labels", .accessibility, "Form labels", bad: sum(\.unlabeled), of: sum(\.fields), noun: "form fields have no label", examples: examples(\.unlabeledExamples), weight: 2)
        pages("lang", .accessibility, "Page language", bad: { $0.lang.isEmpty }) { $0 == 0 ? "Every page names its language." : "\($0) of \(n) pages don’t name their language." }
        pages("order", .accessibility, "Heading order", bad: { $0.skipped }) { $0 == 0 ? "Headings follow a clear order." : "\($0) of \(n) pages skip a heading level." }
        // Links
        out.append(AuditCheck(id: "broken", area: .links, title: "Broken links", result: linksTested == linksUnclear ? .notChecked : broken.isEmpty ? .pass : broken.count <= 1 ? .warning : .fail,
                              detail: "\(broken.count) broken of \(linksTested) tested." + (linksUnclear > 0 ? " \(linksUnclear) couldn’t be checked because the server refused or didn’t answer." : ""),
                              examples: Array(broken.prefix(10)), weight: 3))
        out.append(AuditCheck(id: "errors", area: .links, title: "Script errors", result: errors.isEmpty ? .pass : errors.count <= 2 ? .warning : .fail,
                              detail: errors.isEmpty ? "No errors while loading." : "\(errors.count) different errors while loading in Safari’s engine.", examples: Array(errors.prefix(6)), weight: 1))
        // Phone
        if let p = phone.first {
            out.append(AuditCheck(id: "viewport", area: .mobile, title: "Set up for phones", result: p.viewport.contains("width") ? .pass : .fail,
                                  detail: p.viewport.contains("width") ? "The page adapts to the screen width." : "No viewport setting, so phones show a tiny desktop page.", weight: 3))
            let wide = phone.filter { $0.overflow > 4 }
            out.append(AuditCheck(id: "overflow", area: .mobile, title: "Fits the screen", result: wide.isEmpty ? .pass : wide.count == phone.count ? .fail : .warning,
                                  detail: wide.isEmpty ? "No page scrolls sideways." : "\(wide.count) of \(phone.count) pages are wider than a phone screen.", examples: wide.prefix(6).map(\.url), weight: 2))
            let small = phone.reduce(0) { $0 + $1.small }, controls = phone.reduce(0) { $0 + $1.controls }
            share("targets", .mobile, "Tap target size", bad: small, of: controls, noun: "buttons and links are smaller than 24 points", examples: Array(phone.flatMap(\.smallExamples).prefix(6)), weight: 2)
        }
        // Search
        pages("title", .search, "Page titles", weight: 2, bad: { $0.title.isEmpty }) { $0 == 0 ? "Every page has a title." : "\($0) of \(n) pages have no title." }
        pages("description", .search, "Descriptions", bad: { $0.description.isEmpty }) { $0 == 0 ? "Every page has a description." : "\($0) of \(n) pages have no meta description." }
        pages("h1", .search, "Main heading", bad: { $0.h1 == 0 }) { $0 == 0 ? "Every page has a main heading." : "\($0) of \(n) pages have no visible main heading (h1)." }
        pages("noindex", .search, "Open to search engines", weight: 2, bad: { $0.robots.lowercased().contains("noindex") }) { $0 == 0 ? "No page asks to be left out of search." : "\($0) of \(n) pages ask search engines to leave them out." }
        pages("share", .search, "Sharing preview", weight: 0.5, bad: { !$0.ogTitle }) { $0 == 0 ? "Links show a preview when shared." : "\($0) of \(n) pages have no sharing title." }
        // Security
        pages("https", .security, "Secure connection", weight: 3, bad: { !$0.url.hasPrefix("https:") }) { $0 == 0 ? "Every page uses HTTPS." : "\($0) of \(n) pages load without HTTPS." }
        let insecure = sum(\.insecure)
        out.append(AuditCheck(id: "mixed", area: .security, title: "Secure files", result: home.url.hasPrefix("https:") ? (insecure == 0 ? .pass : .fail) : .notChecked,
                              detail: insecure == 0 ? "No files load over an insecure connection." : "\(insecure) files load over an insecure connection.", weight: 1))
        return out
    }
}
