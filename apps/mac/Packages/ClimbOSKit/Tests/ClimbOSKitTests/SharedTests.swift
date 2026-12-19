import Foundation
import Testing
@testable import ClimbOSKit

/// climbOS's engine exists twice: here, and in TypeScript in packages/engine for the web. This file writes the prompts, the page
/// scripts, the fifty visitors and a set of worked examples to packages/engine/shared. The TypeScript tests must give the same answers.
/// After changing the engine: UPDATE_SHARED=1 swift test --filter SharedTests
@MainActor struct SharedTests {
    static let folder = URL(filePath: #filePath).appending(path: "../../../../../../../packages/engine/shared").standardized

    /// Answers with canned JSON and keeps what it was asked.
    final class Recorder: Brain, @unchecked Sendable {
        var asked: [JSONValue] = []
        let reply: String
        init(_ reply: String) { self.reply = reply }
        func send(model: ClaudeModel, system: [JSONValue], messages: [JSONValue], tools: [JSONValue], schema: JSONValue?, effort: String, maxTokens: Int) async throws -> ClaudeReply {
            asked.append(["system": .array(system), "messages": .array(messages), "schema": schema ?? .null, "effort": .string(effort), "maxTokens": .int(maxTokens)])
            return ClaudeReply(content: [["type": "text", "text": .string(reply)]], stopReason: "end_turn", usage: Usage(), model: model.id)
        }
    }
    struct Open: SpendGate { func pass() async throws {}; func add(_ reply: ClaudeReply) async {} }

    static func json<T: Encodable>(_ v: T) throws -> JSONValue {
        let e = JSONEncoder(); e.dateEncodingStrategy = .iso8601
        return try JSONDecoder().decode(JSONValue.self, from: e.encode(v))
    }
    static func text(_ v: JSONValue) throws -> String {
        let e = JSONEncoder(); e.outputFormatting = [.sortedKeys, .prettyPrinted, .withoutEscapingSlashes]
        return String(decoding: try e.encode(v), as: UTF8.self) + "\n"
    }
    private func check(_ name: String, _ value: JSONValue) throws {
        let file = Self.folder.appending(path: name), new = try Self.text(value)
        if ProcessInfo.processInfo.environment["UPDATE_SHARED"] != nil {
            try FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
            try new.write(to: file, atomically: true, encoding: .utf8)
        }
        #expect((try? String(contentsOf: file, encoding: .utf8)) == new, "\(name) is out of date. Run UPDATE_SHARED=1 swift test --filter SharedTests, then fix packages/engine until its tests pass.")
    }

    @Test func sharedText() throws {
        func titles<E: CaseIterable & RawRepresentable>(_ t: E.Type, _ title: (E) -> String) -> JSONValue where E.RawValue == String {
            .array(E.allCases.map { ["id": .string($0.rawValue), "title": .string(title($0))] })
        }
        try check("engine.json", [
            "personas": try Self.json(PersonaLibrary.builtIn),
            "study": .string(VisitorPrompt.study), "act": VisitorPrompt.act, "interview": VisitorPrompt.interview,
            "actDefaults": .object(ChatBrain.actDefaults),
            "scripts": [
                "guard": .string(PageScript.guardScript(signedIn: false, phone: false)), "isSearch": .string(PageScript.isSearch), "probe": .string(PageScript.probe),
                "choose": .string(PageScript.choose), "setPickerValue": .string(PageScript.setPickerValue), "clearField": .string(PageScript.clearField),
                "state": .string(PageScript.state), "text": .string(PageScript.text), "links": .string(PageScript.links), "audit": .string(PageScript.audit),
            ],
            "agents": ["desktop": .string(BrowserSession.desktopAgent), "phone": .string(BrowserSession.phoneAgent)],
            "css": .string(ReportHTML.css),
            "models": .array(ClaudeModel.all.map { ["id": .string($0.id), "title": .string($0.title), "input": .double($0.input), "output": .double($0.output), "cacheRead": .double($0.cacheRead), "note": .string($0.note), "speed": .string($0.speed)] }),
            "jobs": .array(ModelJob.allCases.map { ["id": .string($0.rawValue), "title": .string($0.title), "note": .string($0.note)] }),
            "mcp": ["instructions": .string(MCPServer.instructions), "tools": .array(MCPServer.tools)],
            "titles": [
                "device": titles(Device.self, \.title), "english": titles(EnglishLevel.self, \.title), "income": titles(IncomeLevel.self, \.title),
                "need": titles(AccessNeed.self, \.title), "simulation": titles(AccessNeed.self, \.simulation), "mode": titles(TestMode.self, \.title),
                "modeHelp": titles(TestMode.self, \.explanation), "devices": titles(DeviceChoice.self, \.title), "mood": titles(Mood.self) { $0.rawValue.capitalized },
                "action": titles(ActionKind.self, \.rawValue), "leave": titles(LeaveReason.self, \.title), "intent": titles(Intent.self, \.title),
                "task": titles(TaskOutcome.self, \.rawValue), "check": titles(CheckArea.self, \.title), "severity": titles(Severity.self, \.title),
                "finding": titles(FindingArea.self, \.title), "effort": titles(FixEffort.self, \.rawValue), "group": titles(GroupKind.self, \.title),
            ],
        ])
    }

    // MARK: Worked examples

    /// Six visits with a bit of everything, worked out from their position so nothing is random.
    static func sample(_ shift: Int) -> Run {
        var setup = TestSetup(url: URL(string: "https://www.tidypots.example/")!, mode: shift == 0 ? .motivation : .task, task: shift == 0 ? "" : "Find a pot <for> herbs", devices: .mixed, personas: Array(PersonaLibrary.builtIn.prefix(6)))
        setup.spendLimit = 12.5
        var run = Run(id: UUID(uuidString: "0D9F2C4E-1111-4222-8333-00000000000\(shift)")!, date: Date(timeIntervalSince1970: 1_797_000_000 - Double(shift) * 864_000), setup: setup)
        let reasons: [LeaveReason] = [.satisfied, .confused, .tooExpensive, .ranOutOfPatience, .satisfied, .broken], intents: [Intent] = [.actNow, .no, .maybeLater, .unlikely]
        for i in 0..<6 {
            run.visits[i].situation = i == 4 ? "" : "You need pots & soil for “balcony” number \(i)."
            run.visits[i].patienceLeft = 80 - i * 9
            run.visits[i].leaveReason = reasons[(i + shift) % 6]
            let moves: [ActionKind] = [.click, .scrollDown, .type, .choose, .tab, .hover, .back, .enter, .wait, .scrollUp, .escape]
            run.visits[i].steps = (0..<(2 + i * 2)).map { n in
                let last = n == 1 + i * 2
                let action: ActionKind = last ? .leave : n == 0 ? .click : moves[(n + i) % moves.count]
                return Step(index: n, url: "https://www.tidypots.example" + (n % 3 == 0 ? "/" : n % 3 == 1 ? "/pots?id=\(i)" : "/pots?id=\(i)#top"), pageTitle: "Pots",
                            act: Act(comment: "It's <step> \(n) & “fine”", mood: Mood.allCases[(n + i) % Mood.allCases.count], issue: n == 1 ? "Small text" : "", action: action, target: n % 2 == 0 ? "Pots" : "",
                                     x: 10 * n, y: 7 * n, text: action == .type || action == .choose ? "basil" : "", count: 1 + n % 3, leaveReason: last ? reasons[(i + shift) % 6] : .notLeaving),
                            screenshot: String(format: "V%02d-%02d.jpg", i + 1, n), point: action == .click ? CGPoint(x: 10 * n + 4, y: 7 * n + 2) : nil, nothingHappened: action == .click && i % 2 == 1,
                            stoppedAt: n == 2 && i % 2 == 0 ? "Buy <now>" : nil, loadSeconds: n == 1 ? 1.25 + Double(i) : nil)
            }
            run.visits[i].interview = Interview(purpose: "A shop for \"pots\" \(i)", couldDo: ["Buy pots", "Read tips"], clarity: 1 + (i + shift) % 5, ease: 1 + (i * 2 + shift) % 5, trust: 1 + (i * 3) % 5, wouldReturn: 1 + i % 5,
                                                intent: intents[i % 4], taskOutcome: shift == 0 ? .notApplicable : .partly, best: "Pictures", worst: "Prices", trustReason: "No address", confusingWords: i == 1 ? ["Terracotta", "SKU"] : [], oneChange: "Show prices")
            run.visits[i].status = i == 5 ? .failed("Claude declined this request.") : .finished
        }
        run.site = SiteProfile(name: "Tidy Pots", purpose: "Sells pots for balconies.", audience: "People with balconies.", features: [.init(name: "See prices", primary: true), .init(name: "Care guide", primary: false)])
        run.status = .finished; run.spent = 1.2345
        return run
    }

    static func page(_ url: String, _ n: Int) -> TechnicalAudit.Page {
        .init(url: url, title: n == 2 ? "" : "Pots", lang: n == 1 ? "" : "en", description: n == 0 ? "Pots" : "", viewport: "width=device-width", robots: n == 2 ? "NoIndex" : "",
              h1: n == 1 ? 0 : 1, headings: 4, images: 10 * n, noAlt: n, controls: 20, unnamed: n == 2 ? 1 : 0, fields: n, unlabeled: n, textChecked: 100, lowContrast: n, small: 3 * n, requests: 30, insecure: n == 2 ? 2 : 0,
              overflow: n == 1 ? 12 : 0, bytes: 3_140_000, ttfb: 0.25, dom: 1, load: 2 + Double(n), fcp: 1.94, skipped: n == 1, ogTitle: n == 0, canonical: true,
              noAltExamples: ["a.png", "b\(n).png"], unnamedExamples: ["<a>"], unlabeledExamples: ["<input>"], contrastExamples: ["2.1:1 “x”"], smallExamples: ["Menu"])
    }

    @Test func workedExamples() async throws {
        let devices = Device.allCases, people = PersonaLibrary.builtIn
        var out: [String: JSONValue] = [:]
        out["person"] = .array(people.flatMap { p in devices.map { ["id": .string(p.id), "device": .string($0.rawValue), "text": .string(VisitorPrompt.person(p, device: $0))] } })
        out["patience"] = .array(people.prefix(12).map { p in
            var x = Patience(p), left: [JSONValue] = []
            for (n, m) in (Mood.allCases + Mood.allCases).enumerated() { x.spend(mood: m, nothingHappened: n % 3 == 1, loadSeconds: Double(n)); left.append(["left": .double(x.left), "words": .string(x.words)]) }
            return ["id": .string(p.id), "left": .array(left)]
        })
        out["position"] = .array([(0, 800, 800), (0, 4000, 800), (1600, 4000, 800), (3190, 4000, 800)].map { y, h, v in
            ["y": .int(y), "height": .int(h), "view": .int(v), "text": .string(PageState(y: y, height: h, view: v).position)]
        })
        out["url"] = .array([" example.com ", "localhost:3000", "http://a.co/x?y=1", "", "hello", "two words.com", "file:///etc/passwd", "javascript:alert(1)", "HTTPS://Example.com/A", "127.0.0.1:80/x", "sub.example.co.uk/path#top"].map {
            ["in": .string($0), "out": TestSetup.url(from: $0).map { .string($0.absoluteString) } ?? .null]
        })
        out["estimate"] = .array(ClaudeModel.all.map { m in ["model": .string(m.id), "ten": .double(ModelUse(visitors: m.id).estimate(visitors: 10)), "people": .double(ModelUse(people: m.id).estimate(.people, visitors: 10))] })
        out["cost"] = .array(ClaudeModel.all.flatMap { m in [Usage(input: 1000, output: 200, cacheRead: 50_000, cacheWrite: 2000), Usage(input: 100_001, output: 10)].map { u in
            ["model": .string(m.id), "input": .int(u.input), "output": .int(u.output), "cacheRead": .int(u.cacheRead), "cacheWrite": .int(u.cacheWrite), "dollars": .double((u.cost(m) * 1e9).rounded() / 1e9)] } })

        // The technical checks
        let home = "https://www.tidypots.example/"
        let desktop = [Self.page(home, 0), Self.page(home + "pots", 1), Self.page("http://tidypots.example/about", 2)], phone = [Self.page(home, 0), Self.page(home + "pots", 1)]
        let checks = TechnicalAudit.checks(desktop: desktop, phone: phone, broken: ["404: \(home)missing"], linksTested: 12, linksUnclear: 2, errors: ["Oops"])
        out["checks"] = ["desktop": try Self.json(desktop), "phone": try Self.json(phone), "broken": [.string("404: \(home)missing")], "tested": 12, "unclear": 2, "errors": ["Oops"], "out": try Self.json(checks)]
        let links: [TechnicalAudit.Link] = [.init(href: home + "pots", text: "", nav: false), .init(href: home + "about/", text: "", nav: true), .init(href: home + "log-out", text: "", nav: true), .init(href: "https://tidypots.example/about", text: "", nav: true),
                     .init(href: "https://other.example/", text: "", nav: true), .init(href: home + "x?y=1", text: "", nav: true), .init(href: home + "guide.pdf", text: "", nav: true), .init(href: home + "care#a", text: "", nav: true), .init(href: home, text: "", nav: true)]
        out["pages"] = ["links": try Self.json(links), "home": .string(home), "out": .array(TechnicalAudit.pagesToVisit(links, home: home, limit: 3).map { .string($0.absoluteString) })]

        // What Claude is asked as a researcher, and what is kept of its answers
        var run = Self.sample(0), old = Self.sample(1)
        let audit = Audit(pages: [AuditPage(url: home, title: "Pots", text: "Pots for balconies", loadSeconds: 1.5), AuditPage(url: home + "pots", title: "All pots", text: "Clay", loadSeconds: 2)], checks: checks)
        run.audit = audit; old.audit = Audit(pages: audit.pages, checks: Array(checks.prefix(9)))
        func analyst(_ r: Recorder) -> Analyst { Analyst(client: r, model: .opus, gate: Open()) }

        let profile = Recorder(#"{"name":"Tidy Pots","purpose":"Sells pots.","audience":"People.","features":[{"name":"See prices","primary":true}]}"#)
        _ = try await analyst(profile).profile(audit, desktop: Data("a".utf8), phone: Data("b".utf8))
        let situations = Recorder(#"{"items":[]}"#)
        _ = try await analyst(situations).situations(run.visits, site: run.site!)
        let tailored = Recorder(#"{"people":[]}"#)
        _ = try await analyst(tailored).people(audience: "Nurses in Spain", count: 7)
        let reply: JSONValue = [
            "headline": "Prices are hard to find", "summary": "People liked the pictures.", "understood": ["V01", "V03", "V06", "V99", "V01"],
            "features": [["feature": "see prices", "visitors": ["V02", "V01"]], ["feature": "SEE PRICES", "visitors": ["V04"]], ["feature": "Invented", "visitors": ["V01"]]],
            "findings": [
                ["title": "Small thing", "area": "content", "severity": "low", "detail": "d <i>", "recommendation": "r", "effort": "small", "visitors": ["V01"], "evidence": []],
                ["title": "Dead <button>", "area": "navigation", "severity": "critical", "detail": "It does nothing.", "recommendation": "Link it.", "effort": "medium", "visitors": ["V01", "V77"],
                 "evidence": [["visitor": "V02", "step": 1], ["visitor": "V01", "step": 400], ["visitor": "V03", "step": 0], ["visitor": "V04", "step": 2], ["visitor": "V05", "step": 3]]],
                ["title": "Also critical", "area": "trust", "severity": "critical", "detail": "d", "recommendation": "r", "effort": "large", "visitors": ["V05"], "evidence": []],
                ["title": "Made up", "area": "trust", "severity": "high", "detail": "d", "recommendation": "r", "effort": "large", "visitors": ["V88"], "evidence": []],
            ],
            "strengths": .array((0..<6).map { ["title": .string("Good \($0)"), "detail": "It is.", "visitors": ["V01", "V55"]] }), "group_notes": ["Phone visitors left sooner."],
            "earlier": [["number": 1, "still_present": false], ["number": 2, "still_present": true], ["number": 9, "still_present": true]], "check_with_people": ["Would they pay?"],
        ]
        let canned = try Self.text(reply)
        old.analysis = try await analyst(Recorder(canned)).analyse(old, site: old.site!, audit: old.audit!, previous: nil)
        let writing = Recorder(canned)
        run.analysis = try await analyst(writing).analyse(run, site: run.site!, audit: audit, previous: old.analysis)
        run.previousRun = old.id
        out["asked"] = ["profile": profile.asked[0], "situations": situations.asked[0], "people": tailored.asked[0], "analyse": writing.asked[0]]
        out["reply"] = reply
        out["run"] = try Self.json(run); out["previous"] = try Self.json(old)
        out["opening"] = .array([run, old].map { .string(VisitorPrompt.opening($0.setup, situation: $0.visits[0].situation)) } + [.string(VisitorPrompt.opening(TestSetup(url: run.setup.url, personas: []), situation: ""))])

        // Counting
        let card = try #require(Scorecard(run)), stats = RunStats(run), c = try #require(Comparison(run, previous: old))
        out["score"] = ["overall": .double(card.overall), "letter": .string(card.letter), "scores": .array(card.scores.map { ["id": .string($0.id), "title": .string($0.title), "value": .double($0.value), "weight": .double($0.weight), "basis": .string($0.basis), "letter": .string($0.letter)] })]
        out["technical"] = .double(audit.score()!)
        out["stats"] = ["visitors": .int(stats.visitors), "clicks": .int(stats.clicks), "deadClicks": .int(stats.deadClicks), "reachedFinal": .int(stats.reachedFinal), "friction": .int(stats.friction), "oneScreen": .int(stats.oneScreen),
                        "averageSteps": .double(stats.averageSteps), "averagePages": .double(stats.averagePages), "intents": .array(stats.intents.map { ["intent": .string($0.intent.rawValue), "count": .int($0.count)] })]
        out["groups"] = .object(Dictionary(uniqueKeysWithValues: GroupKind.allCases.filter { $0 != .country && $0 != .job }.map { k in
            (k.rawValue, .array(GroupRow.rows(k, run: run).map { ["name": .string($0.name), "count": .int($0.count), "understood": .int($0.understood), "friction": .int($0.friction), "clarity": .double($0.clarity), "ease": .double($0.ease), "trust": .double($0.trust), "wouldReturn": .double($0.wouldReturn)] }))
        }))
        out["comparison"] = ["changes": .array(c.changes.map { ["title": .string($0.title), "before": .double($0.before), "after": .double($0.after)] }), "gone": try Self.json(c.gone), "still": try Self.json(c.still), "differences": try Self.json(c.differences)]
        out["described"] = .array(run.visits.flatMap(\.steps).map { .string(ReportHTML.describe($0.act)) })

        // The report. Dates depend on the reader's clock and language, so they are taken out.
        let store = RunStore(folder: FileManager.default.temporaryDirectory.appending(path: "climbos-none")), brand = Brand(company: "Acme & Co", color: "#112233", website: "acme.example", footer: "", logo: nil)
        func html(_ r: ReportHTML) -> JSONValue {
            .string(r.html().replacing(run.date.formatted(date: .long, time: .shortened), with: "{date}").replacing(old.date.formatted(date: .long, time: .omitted), with: "{before}"))
        }
        out["brand"] = try Self.json(brand)
        out["html"] = html(ReportHTML(run: run, previous: old, store: store))
        out["pdf"] = html(ReportHTML(run: run, previous: old, store: store, forPDF: true, brand: brand))
        for word in ["climbOS", "Claude", "Space Cherries"] { #expect(!out["pdf"]!.string!.replacing("Claude declined this request.", with: "").contains(word), "\(word) in a branded report") }
        try check("examples.json", .object(out))
    }
}
