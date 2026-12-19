import AppKit
import WebKit

/// A team's own name and look on its reports, instead of climbOS's.
public struct Brand: Codable, Sendable, Equatable {
    public var company: String
    public var color: String
    public var website: String
    public var footer: String
    /// The logo as a data: address, so the report stays one file.
    public var logo: String?
    public init(company: String, color: String, website: String = "", footer: String = "", logo: String? = nil) {
        self.company = company; self.color = color; self.website = website; self.footer = footer; self.logo = logo
    }
}

/// The report as one HTML file with everything inside it: no scripts, no links to outside files.
public struct ReportHTML: Sendable {
    let run: Run
    let previous: Run?
    let store: RunStore
    /// The PDF keeps each visit's steps as text. Pictures appear only beside findings, so it stays short enough to read.
    let forPDF: Bool
    let brand: Brand?
    /// Who the report says did the work. A branded report names neither climbOS nor Claude.
    private var maker: String { brand?.company ?? "climbOS" }
    private var ai: String { brand == nil ? "Claude" : "an AI model" }

    public init(run: Run, previous: Run? = nil, store: RunStore, forPDF: Bool = false, brand: Brand? = nil) {
        self.run = run; self.previous = previous; self.store = store; self.forPDF = forPDF; self.brand = brand
    }

    static func escape(_ s: String) -> String {
        s.replacing("&", with: "&amp;").replacing("<", with: "&lt;").replacing(">", with: "&gt;").replacing("\"", with: "&quot;").replacing("'", with: "&#39;")
    }
    private func e(_ s: String) -> String { Self.escape(s) }
    private func one(_ v: Double) -> String { v.formatted(.number.precision(.fractionLength(1)).locale(Locale(identifier: "en_US"))) }
    private func whole(_ v: Double) -> String { String(Int(v.rounded())) }

    static func shrink(_ data: Data, width: Int, quality: Double = 0.55) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil), image.width > 0 else { return nil }
        let w = min(width, image.width), h = max(1, image.height * w / image.width)
        guard let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        c.interpolationQuality = .high
        c.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        return c.makeImage().flatMap { NSBitmapImageRep(cgImage: $0).representation(using: .jpeg, properties: [.compressionFactor: quality]) }
    }

    private func picture(_ step: Step, of visit: Visit, width: Int) -> String {
        guard let d = try? Data(contentsOf: store.image(step.screenshot, run: run.id)), let small = Self.shrink(d, width: width) else { return "" }
        var dot = ""
        if let p = step.point {
            let v = visit.device.viewport
            dot = "<i class=dot style=\"left:\(one(p.x / v.width * 100))%;top:\(one(p.y / v.height * 100))%\"></i>"
        }
        let alt = "What \(visit.persona.name) saw at step \(step.index + 1)"
        return "<span class=\"shot \(visit.device.rawValue)\"><img alt=\"\(e(alt))\" src=\"data:image/jpeg;base64,\(small.base64EncodedString())\">\(dot)</span>"
    }

    public func html() -> String {
        let analysis = run.analysis, card = Scorecard(run), stats = RunStats(run)
        var b = ""
        func section(_ title: String, _ body: String) { if !body.isEmpty { b += "<section><h2>\(e(title))</h2>\(body)</section>" } }
        func names(_ ids: [String]) -> String {
            let n = ids.compactMap { run.visit($0)?.persona.name }
            return n.count <= 4 ? n.joined(separator: ", ") : n.prefix(3).joined(separator: ", ") + " and \(n.count - 3) more"
        }

        if let brand { b += "<div class=brand>\(brand.logo.map { "<img alt=\"\(e(brand.company))\" src=\"\(e($0))\">" } ?? "<b>\(e(brand.company))</b>")</div>" }
        b += "<header><div><h1>\(e(run.site?.name ?? run.host))</h1><p class=muted>\(e(run.setup.url.absoluteString))<br>\(run.date.formatted(date: .long, time: .shortened)) · \(run.completed.count) simulated visitor\(run.completed.count == 1 ? "" : "s") · \(e(run.setup.mode.title))</p></div>"
        if let card { b += "<div class=\"grade g\(card.letter)\"><b>\(card.letter)</b><span>\(whole(card.overall)) of 100</span></div>" }
        b += "</header>"
        if run.setup.mode == .task { b += "<p><b>Task:</b> \(e(run.setup.task))</p>" }
        if let analysis { b += "<p class=lead>\(e(analysis.headline))</p><p>\(e(analysis.summary))</p>" }
        b += "<p class=note>The visitors are simulations played by \(ai). They are good at finding problems and poor at predicting how many real people will sign up or buy. Check important decisions with real people.</p>"

        if let card {
            section("Grades", "<table class=scores>" + card.scores.map {
                "<tr><th>\(e($0.title))</th><td class=letter>\($0.letter)</td><td class=bar><i style=\"width:\(whole($0.value))%\"></i></td><td class=num>\(whole($0.value))</td><td class=muted>\(e($0.basis))</td></tr>"
            }.joined() + "</table>")
        }
        if let analysis, stats.visitors > 0 {
            let n = stats.visitors
            func fact(_ v: String, _ label: String) -> String { "<div><b>\(v)</b><span>\(e(label))</span></div>" }
            section("What happened", "<div class=facts>" + [
                fact("\(analysis.understood.count) of \(n)", "understood what the site is for"),
                fact("\(stats.friction) of \(n)", "left because something was hard"),
                fact("\(stats.reachedFinal) of \(n)", "pressed a final button, such as Sign up"),
                fact("\(stats.deadClicks) of \(stats.clicks)", "clicks seemed to do nothing"),
                fact(one(stats.averagePages), "pages seen on average"),
                fact(one(stats.averageSteps), "actions taken on average"),
            ].joined() + "</div><h3>Why they left</h3><p>" + stats.leaveReasons.map { "\(e($0.reason.title)): \($0.count)" }.joined(separator: " · ") + "</p>")
        }

        if let analysis {
            section("Findings", analysis.findings.isEmpty ? "<p>No problems stood out.</p>" : analysis.findings.map { f in
                var h = "<article><h3><span class=\"sev \(f.severity.rawValue)\">\(f.severity.title)</span> \(e(f.title))</h3>"
                h += "<p class=muted>\(e(f.area.title)) · \(f.visitors.count) of \(run.completed.count) visitor\(run.completed.count == 1 ? "" : "s"): \(e(names(f.visitors))) · \(f.effort.rawValue.capitalized) fix</p>"
                h += "<p>\(e(f.detail))</p><p><b>Fix:</b> \(e(f.recommendation))</p>"
                for (i, ev) in f.evidence.enumerated() {
                    guard let v = run.visit(ev.visitor), v.steps.indices.contains(ev.step) else { continue }
                    let s = v.steps[ev.step]
                    h += "<figure>\(i == 0 ? picture(s, of: v, width: v.device == .phone ? 260 : 640) : "")<figcaption>“\(e(s.act.comment))” <span class=muted>\(e(v.persona.name)), \(v.persona.age), step \(s.index + 1)</span></figcaption></figure>"
                }
                return h + "</article>"
            }.joined())
            section("What works", analysis.strengths.isEmpty ? "" : "<ul>" + analysis.strengths.map { "<li><b>\(e($0.title)).</b> \(e($0.detail))</li>" }.joined() + "</ul>")
            section("What visitors found", analysis.features.isEmpty ? "" : "<table><tr><th>On the site</th><th>Found by</th></tr>" + analysis.features.map {
                "<tr><td>\(e($0.name))\($0.primary ? " <span class=muted>(main)</span>" : "")</td><td>\($0.visitors.count) of \(run.completed.count)</td></tr>"
            }.joined() + "</table>")
        }

        if let previous, let c = Comparison(run, previous: previous) {
            var h = "<p>Compared with \(c.previousDate.formatted(date: .long, time: .omitted)).</p>"
            if !c.differences.isEmpty { h += "<p class=note>Not like for like: this test had \(e(c.differences.formatted(.list(type: .and)))).</p>" }
            h += "<table><tr><th>Score</th><th>Before</th><th>Now</th><th>Change</th></tr>" + c.changes.map {
                "<tr><td>\(e($0.title))</td><td>\(whole($0.before))</td><td>\(whole($0.after))</td><td>\($0.delta.rounded() > 0 ? "+" : "")\(whole($0.delta))</td></tr>"
            }.joined() + "</table>"
            if !c.gone.isEmpty { h += "<p><b>Not seen this time:</b> \(e(c.gone.joined(separator: "; ")))</p>" }
            if !c.still.isEmpty { h += "<p><b>Still there:</b> \(e(c.still.joined(separator: "; ")))</p>" }
            section("Since the last test", h)
        }

        if analysis != nil {
            var h = ""
            if let notes = analysis?.groupNotes, !notes.isEmpty { h += "<ul>" + notes.map { "<li>\(e($0))</li>" }.joined() + "</ul>" }
            for kind in GroupKind.allCases where kind != .job {
                let rows = GroupRow.rows(kind, run: run)
                guard rows.count > 1 else { continue }
                h += "<h3>\(e(kind.title))</h3>"
                if kind.needsCaution { h += "<p class=muted>Read with care. Differences here can come from the AI’s assumptions about people.</p>" }
                h += "<table><tr><th></th><th>Visitors</th><th>Understood</th><th>Left over a problem</th><th>Clarity</th><th>Ease</th><th>Trust</th></tr>"
                h += rows.map { "<tr\($0.isSmall ? " class=small" : "")><td>\(e($0.name))</td><td>\($0.count)</td><td>\($0.understood)</td><td>\($0.friction)</td><td>\(one($0.clarity))</td><td>\(one($0.ease))</td><td>\(one($0.trust))</td></tr>" }.joined() + "</table>"
            }
            section("By age and other groups", h.isEmpty ? "" : "<p class=muted>Ratings are out of 5. Groups of one or two visitors are gray: they describe those individuals, not a group.</p>" + h)
        }

        section("Visitors", run.completed.map { v in
            let p = v.persona
            var h = "<article class=visit><h3>\(e(p.name)) <span class=muted>\(e(p.summary)) · \(v.device.title)\(p.need == .none ? "" : " · " + e(p.need.title))</span></h3>"
            if !v.situation.isEmpty { h += "<p class=muted>\(e(v.situation))</p>" }
            if let i = v.interview {
                h += "<p>“\(e(i.purpose))”</p><p class=muted>Clarity \(i.clarity) · Ease \(i.ease) · Trust \(i.trust) · Would return \(i.wouldReturn) · \(i.intent.title) · Left: \(e(v.leaveReason.title))</p>"
                h += "<p><b>Best:</b> \(e(i.best)) <b>Worst:</b> \(e(i.worst)) <b>Would change:</b> \(e(i.oneChange))</p>"
            }
            let steps = v.steps.map { s in
                "<li>\(forPDF ? "" : picture(s, of: v, width: v.device == .phone ? 200 : 420))<div><b>\(e(Self.describe(s.act)))</b> “\(e(s.act.comment))”\(s.nothingHappened ? " <span class=muted>Nothing happened.</span>" : "")\(s.stoppedAt.map { " <span class=muted>\(e(maker)) stopped “\(e($0))” before it was sent.</span>" } ?? "")</div></li>"
            }.joined()
            h += forPDF ? "<ol class=steps>\(steps)</ol>" : "<details><summary>\(v.steps.count) steps</summary><ol class=steps>\(steps)</ol></details>"
            return h + "</article>"
        }.joined())

        if let audit = run.audit {
            var h = "<p>Measured by \(e(maker)) on \(audit.pages.count) pages, separately from the visitors."
            if let s = audit.score() { h += " Technical score: <b>\(whole(s)) of 100</b>." }
            h += "</p>"
            for area in CheckArea.allCases {
                let c = audit.checks.filter { $0.area == area }
                guard !c.isEmpty else { continue }
                h += "<h3>\(e(area.title))</h3><table>" + c.map {
                    let word = switch $0.result { case .pass: "Pass"; case .warning: "Could be better"; case .fail: "Problem"; case .notChecked: "Not checked" }
                    return "<tr><td class=\"res \($0.result.rawValue)\">\(word)</td><td><b>\(e($0.title))</b><br>\(e($0.detail))\($0.examples.isEmpty ? "" : "<ul class=examples>" + $0.examples.map { "<li>\(e($0))</li>" }.joined() + "</ul>")</td></tr>"
                }.joined() + "</table>"
            }
            section("Technical checks", h)
        }
        if let q = analysis?.checkWithPeople, !q.isEmpty { section("Ask real people", "<ul>" + q.map { "<li>\(e($0))</li>" }.joined() + "</ul>") }

        var method = "<p>\(run.completed.count) of \(run.visits.count) visitors finished. \(brand == nil ? "Visitors were played by \(e(ClaudeModel.named(run.setup.visitorModel).title)); the analysis was written by \(e(ClaudeModel.named(run.setup.reportModel).title))." : "AI models played the visitors and wrote the analysis.") Pages ran in Safari’s engine. \(e(maker)) stopped every final button, so nothing was bought, sent or signed up for."
        if run.setup.signedIn { method += " Visitors used the site signed in." }
        method += " \(e(maker)) counted the numbers and worked out the grades. \(brand == nil ? e(run.setup.chatApp ?? "Claude") : "AI") judged what visitors understood and wrote the findings.</p>"
        section("How this was made", method)
        if let brand {
            let line = [brand.footer.isEmpty ? brand.company : brand.footer, brand.website].filter { !$0.isEmpty }.map(e).joined(separator: " · ")
            b += "<footer>\(line)</footer>"
        } else {
            b += "<footer>Made with climbOS · © \(Calendar.current.component(.year, from: run.date)) Space Cherries LLC. All rights reserved.</footer>"
        }

        return """
            <!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">\
            <title>\(e(maker + " report: " + (run.site?.name ?? run.host)))</title><style>\(Self.css)\(brandCSS)</style></head><body><main>\(b)</main></body></html>
            """
    }

    public static func describe(_ a: Act) -> String {
        let t = a.target.isEmpty ? "" : " “\(a.target)”"
        return switch a.action {
        case .click: "Clicked\(t)"
        case .hover: "Pointed at\(t)"
        case .type: "Typed “\(a.text)”" + (a.target.isEmpty ? "" : " in\(t)")
        case .choose: "Chose “\(a.text)”"
        case .scrollDown: "Scrolled down"
        case .scrollUp: "Scrolled up"
        case .back: "Went back"
        case .tab: a.count > 1 ? "Pressed Tab \(a.count) times" : "Pressed Tab"
        case .enter: "Pressed Return"
        case .escape: "Pressed Escape"
        case .wait: "Waited"
        case .leave: "Left the site"
        }
    }

    /// The team's color on links and bars. Anything but a plain hex color is ignored.
    private var brandCSS: String {
        guard let color = brand?.color, color.wholeMatch(of: /#[0-9a-fA-F]{6}/) != nil else { return "" }
        return ":root{--accent:\(color);--bar:\(color)}"
    }
    static let css = """
        :root{color-scheme:light dark;--text:#161815;--muted:#62635f;--line:#dededc;--fill:#f7f7f5;--bg:#fff;--accent:#4d6043;--bar:#94c256;--red:#a12f4b;--orange:#a3470b;--green:#4d6043}
        @media screen and (prefers-color-scheme:dark){:root{--text:#ecf0e8;--muted:#a0a59c;--line:#343831;--fill:#1c2019;--bg:#171a15;--accent:#b3e273;--bar:#a2d462;--red:#f19aac;--orange:#f5a66a;--green:#b3e273}}
        *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
        main{max-width:860px;margin:0 auto;padding:40px 24px}h1{font-size:26px;line-height:1.2;margin:0 0 4px}h2{font-size:19px;margin:0 0 10px}h3{font-size:14px;margin:18px 0 6px}
        p{margin:0 0 10px;max-width:72ch}section{margin-top:36px;padding-top:20px;border-top:1px solid var(--line)}header{display:flex;justify-content:space-between;gap:24px;align-items:flex-start;margin-bottom:20px}
        .muted,footer{color:var(--muted);font-weight:400}.lead{font-size:17px;font-weight:600}.note{background:var(--fill);border-radius:8px;padding:10px 14px;max-width:none}
        .grade{display:flex;flex-direction:column;align-items:center;white-space:nowrap}.grade b{font-size:52px;line-height:1}.grade span{color:var(--muted);font-size:12px}
        .gA b,.gB b{color:var(--green)}.gC b,.gD b{color:var(--orange)}.gF b{color:var(--red)}
        table{border-collapse:collapse;width:100%;margin:4px 0 12px}th,td{text-align:left;padding:6px 10px 6px 0;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}th{font-weight:600}
        .scores th{white-space:nowrap}.scores .bar{width:26%;vertical-align:middle}.bar{background:linear-gradient(var(--fill),var(--fill)) center/100% 8px no-repeat}.bar i{display:block;height:8px;border-radius:4px;background:var(--bar)}.letter{font-weight:700}.num{white-space:nowrap;padding-left:10px;font-variant-numeric:tabular-nums}
        .small td{color:var(--muted)}.facts{display:grid;grid-template-columns:repeat(3,1fr);gap:16px 24px}.facts b{display:block;font-size:22px}.facts span{color:var(--muted)}
        article{margin:0 0 24px}article h3{font-size:15px}.sev{font-size:11px;border:1px solid;border-radius:5px;padding:1px 6px;margin-right:4px;vertical-align:1px}
        .critical,.high,.res.fail{color:var(--red)}.medium,.res.warning{color:var(--orange)}.low,.res.notChecked{color:var(--muted)}.res.pass{color:var(--green)}.res{white-space:nowrap;width:120px}
        figure{margin:10px 0}figcaption{margin-top:6px}.shot{position:relative;display:inline-block;line-height:0;border:1px solid var(--line);border-radius:6px;overflow:hidden}.shot img{max-width:100%;max-height:560px}
        .dot{position:absolute;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;border:3px solid #e0302a;box-shadow:0 0 0 2px #fff}
        .steps{padding-left:22px}.steps li{margin:0 0 12px}.steps li div{margin-top:4px}summary{cursor:pointer;color:var(--accent)}.examples{margin:4px 0 0;padding-left:18px;color:var(--muted);font-size:12px}
        footer{margin-top:40px;font-size:12px}.brand{margin-bottom:28px;font-size:16px}.brand img{max-height:44px;max-width:220px;display:block}
        @media(max-width:600px){.facts{grid-template-columns:1fr 1fr}.scores td:last-child{display:none}header{flex-direction:column}}
        @media print{body{font-size:11px;-webkit-print-color-adjust:exact}main{max-width:none;padding:0}h1{font-size:22px}h2{font-size:15px}h3,article h3{font-size:12px}h2,h3{break-after:avoid}figure,tr,li{break-inside:avoid}.shot img{max-height:260px}.lead{font-size:13px}}
        """
}

/// Turns a report into a paged PDF, without showing a window or a print panel.
@MainActor
public final class ReportPDF: NSObject, WKNavigationDelegate {
    private let webView: WKWebView
    private let window: NSWindow
    private var loaded: CheckedContinuation<Void, Error>?
    private var printed: CheckedContinuation<Bool, Never>?

    public struct Failed: LocalizedError { public var errorDescription: String? { "The PDF couldn’t be made." } }

    private override init() {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.defaultWebpagePreferences.allowsContentJavaScript = false
        let frame = NSRect(x: 0, y: 0, width: 800, height: 1000)
        webView = WKWebView(frame: frame, configuration: c)
        window = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        super.init()
        webView.appearance = NSAppearance(named: .aqua)
        window.contentView = webView
        webView.navigationDelegate = self
    }

    public static func write(_ html: String, to url: URL) async throws {
        let maker = ReportPDF()
        try await withCheckedThrowingContinuation { maker.loaded = $0; maker.webView.loadHTMLString(html, baseURL: nil) }
        let temporary = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".pdf")
        defer { try? FileManager.default.removeItem(at: temporary) }
        let info = NSPrintInfo(dictionary: [.jobDisposition: NSPrintInfo.JobDisposition.save, .jobSavingURL: temporary])
        info.topMargin = 48; info.bottomMargin = 48; info.leftMargin = 48; info.rightMargin = 48
        info.horizontalPagination = .fit
        info.isVerticallyCentered = false
        let op = maker.webView.printOperation(with: info)
        op.showsPrintPanel = false
        op.showsProgressPanel = false
        op.view?.frame = NSRect(origin: .zero, size: info.paperSize)
        let ok = await withCheckedContinuation { c in
            maker.printed = c
            op.runModal(for: maker.window, delegate: maker, didRun: #selector(didPrint(_:success:context:)), contextInfo: nil)
        }
        guard ok, let data = try? Data(contentsOf: temporary), !data.isEmpty else { throw Failed() }
        try data.write(to: url, options: .atomic)
    }

    /// AppKit calls this from its own printing thread.
    @objc nonisolated private func didPrint(_ op: NSPrintOperation, success: Bool, context: UnsafeMutableRawPointer?) {
        Task { @MainActor in printed?.resume(returning: success); printed = nil }
    }
    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded?.resume(); loaded = nil }
    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { loaded?.resume(throwing: error); loaded = nil }
}
