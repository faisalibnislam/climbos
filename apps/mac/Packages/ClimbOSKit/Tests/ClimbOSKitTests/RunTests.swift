import Foundation
import PDFKit
import Synchronization
import Testing
@testable import ClimbOSKit

@MainActor @Suite(.serialized)
struct RunTests {
    let store = RunStore(folder: FileManager.default.temporaryDirectory.appending(path: "climbos-tests-\(UUID().uuidString)"))

    func engine(_ site: TestServer, _ claude: TestServer, people: Int = 2, key: String = "good-key", mode: TestMode = .blind, limit: Double = 20, previous: Run? = nil) -> RunEngine {
        let setup = TestSetup(url: site.base, mode: mode, devices: .desktop, personas: Array(PersonaLibrary.builtIn.filter { $0.need == .none }.prefix(people)), spendLimit: limit, parallelVisitors: 2)
        return RunEngine(setup: setup, client: ClaudeClient(token: key, team: "team", base: claude.base, retryDelay: 0.01), store: store, previous: previous)
    }

    @Test func aWholeTestFromTheFirstPageToThePDF() async throws {
        let site = try await TestServer(Site.respond), claude = try await TestServer(FakeClaude().respond)
        let first = engine(site, claude, mode: .motivation)
        first.start(); await first.wait()
        let run = first.run
        #expect(run.status == .finished, "\(run.failure ?? "")")
        #expect(run.completed.count == 2)
        let v = try #require(run.visit("V01"))
        #expect(v.situation == "Your balcony looks bare.")
        #expect(v.steps.map(\.act.action) == [.click, .click, .type, .click, .leave])
        #expect(v.steps[0].nothingHappened && !v.steps[1].nothingHappened)
        #expect(v.steps[3].stoppedAt == "Send message")
        #expect(v.leaveReason == .satisfied)
        #expect(site.requests(to: "/submitted").isEmpty)
        #expect(run.spent > 0)

        // Invented visitors, steps and features are dropped, and the worst problem comes first.
        let a = try #require(run.analysis)
        #expect(a.understood == ["V01", "V02"])
        #expect(a.findings.map(\.title) == ["Dead <button>", "Small thing"])
        #expect(a.findings[0].visitors == ["V01", "V02"])
        #expect(a.findings[0].evidence == [Evidence(visitor: "V02", step: 1)])
        #expect(a.features.map(\.visitors) == [["V02"], []])

        // Each request only adds to the one before, and passes Claude's thinking back untouched.
        let bodies = claude.requests(to: "/v1/messages").compactMap { try? JSONDecoder().decode(JSONValue.self, from: $0.body) }.filter { $0["tools"]?.array?.isEmpty == false }
        let one = bodies.filter { $0["system"]?.array?[1] == bodies[0]["system"]?.array?[1] }.map { $0["messages"]!.array! }
        #expect(one.count == 6)
        for (a, b) in zip(one, one.dropFirst()) { #expect(Array(b.prefix(a.count)) == a) }
        #expect(one.last?[1]["content"]?.array?[0]["signature"]?.string == "sig0")

        // Saved and read back.
        let saved = try #require(store.load().first)
        #expect(saved.id == run.id && saved.visits == run.visits && saved.analysis == run.analysis)

        // A second run compares itself with the first.
        let second = engine(site, claude, mode: .motivation, previous: run)
        second.start(); await second.wait()
        let c = try #require(Comparison(second.run, previous: run))
        #expect(c.differences.isEmpty)
        #expect(c.gone == ["Dead <button>"] && c.still.isEmpty)

        let html = try ReportHTML(run: second.run, previous: run, store: store).html()
        #expect(html.contains("Dead &lt;button&gt;") && !html.contains("Dead <button>"))
        #expect(html.contains("these are &lt;b&gt;"))
        #expect(html.contains("data:image/jpeg;base64,"))
        #expect(!html.contains("<script"))
        let out = FileManager.default.temporaryDirectory.appending(path: "climbos-sample.pdf")
        try await ReportPDF.write(ReportHTML(run: second.run, previous: run, store: store, forPDF: true).html(), to: out)
        let pdf = try #require(PDFDocument(url: out))
        #expect(pdf.pageCount >= 2)
        #expect(pdf.string?.contains("Learn more does nothing") == true)
        #expect(pdf.string?.contains("How this was made") == true)
        try html.write(to: FileManager.default.temporaryDirectory.appending(path: "climbos-sample.html"), atomically: true, encoding: .utf8)
        print("SAMPLE", out.path(), pdf.pageCount, html.utf8.count)
    }

    @Test func signingOutStopsTheTest() async throws {
        let site = try await TestServer(Site.respond), claude = try await TestServer(FakeClaude().respond)
        let e = engine(site, claude, key: "bad")
        e.start(); await e.wait()
        #expect(e.run.status == .failed)
        #expect(e.run.failure?.contains("signed out") == true)
    }

    /// The service decides whether the credit covers a call. The test waits for a person, and nothing is lost.
    @Test func noCreditPausesAndGoesOn() async throws {
        final class State: Sendable { let open = Mutex(false); let runs = Mutex(Set<String>()) }
        let state = State(), fake = FakeClaude(charge: 750_000)
        let site = try await TestServer(Site.respond)
        let claude = try await TestServer { r in
            state.runs.withLock { _ = $0.insert(r.headers["x-climbos-run"] ?? "none") }
            return state.open.withLock { $0 } ? fake.respond(r) : .init(status: 402, type: "application/json", body: #"{"error":{"code":"credit","message":"The team is out of credit."}}"#)
        }
        let e = engine(site, claude)
        e.start()
        while e.pause == nil, e.stage != .done { try await Task.sleep(for: .milliseconds(20)) }
        #expect(e.pause == .credit && e.run.spent == 0)
        state.open.withLock { $0 = true }
        e.resume()
        await e.wait()
        #expect(e.run.status == .finished && e.run.completed.count == 2)
        #expect(state.runs.withLock { $0 } == [e.run.id.uuidString.lowercased()])
    }

    /// climbos.app keeps the visits one by one, and may send only the ones that changed.
    @Test func aTestSurvivesTheTripToTheCloud() async throws {
        let site = try await TestServer(Site.respond), claude = try await TestServer(FakeClaude().respond)
        let e = engine(site, claude)
        e.start(); await e.wait()
        var run = e.run; run.previousRun = UUID()
        let body = try run.cloudBody()
        #expect(body.contains("\"visits\":[]") && body.contains(run.id.uuidString.lowercased()) && !body.contains(run.id.uuidString))
        let summary = CloudRun(uuid: run.id.cloudID, host: run.host, status: "finished", limit: 20_000_000)
        let first = try Run(cloud: CloudTest(body: body, visits: [.init(visit: "V01", body: try Run.cloudVisit(run.visits[0]))]), summary: summary, old: nil)
        #expect(first.visits[1].status == .waiting)
        let second = try Run(cloud: CloudTest(body: body, visits: [.init(visit: "V02", body: try Run.cloudVisit(run.visits[1]))]), summary: summary, old: first)
        #expect(second.visits.map(\.steps.count) == run.visits.map(\.steps.count) && second.analysis == run.analysis && second.id == run.id && second.previousRun == run.previousRun)
    }

    @Test func spendingPausesAtTheLimitAndCanGoOnOrFinish() async throws {
        let site = try await TestServer(Site.respond)
        // About 40 cents a reply.
        let claude = try await TestServer(FakeClaude(usage: ["input_tokens": 100_000, "output_tokens": 100]).respond)
        let e = engine(site, claude, people: 3, limit: 1)
        e.start()
        while e.pause == nil, e.stage != .done { try await Task.sleep(for: .milliseconds(20)) }
        #expect(e.pause == .spendLimit)
        let count = claude.requests.count
        try await Task.sleep(for: .seconds(2))
        #expect(claude.requests.count <= count + 1)  // one call may already be under way
        e.resume(limit: 6)
        while e.pause == nil, e.stage != .done { try await Task.sleep(for: .milliseconds(20)) }
        #expect(e.pause == .spendLimit && e.run.completed.count == 2)
        e.finishNow()
        await e.wait()
        #expect(e.run.status == .finished)
        #expect(e.run.analysis != nil)
        #expect(e.run.visits[2].status == .stopped)
    }

    @Test func stoppingKeepsTheSavedRunAndResumingWritesTheReport() async throws {
        let site = try await TestServer(Site.respond), claude = try await TestServer(FakeClaude().respond)
        let e = engine(site, claude, people: 3)
        e.start()
        while e.run.completed.count < 1 { try await Task.sleep(for: .milliseconds(20)) }
        e.cancel(); await e.wait()
        #expect(e.run.status == .interrupted && e.run.analysis == nil && e.run.failure == nil)
        let again = RunEngine(resuming: try #require(store.load().first), client: ClaudeClient(token: "good-key", team: "team", base: claude.base), store: store, previous: nil)
        again.start(); await again.wait()
        #expect(again.run.status == .finished && again.run.analysis != nil)
    }

    @Test func aBusyClaudeIsTriedAgain() async throws {
        let count = Counter()
        let fake = FakeClaude()
        let claude = try await TestServer { r in count.next() < 3 ? .init(status: 529, type: "application/json", body: #"{"error":{"code":"server","message":"busy"}}"#) : fake.respond(r) }
        let people = try await RunEngine.tailoredVisitors(audience: "nurses", count: 2, client: ClaudeClient(token: "good-key", team: "team", base: claude.base, retryDelay: 0.01), model: "claude-opus-5-5")
        #expect(people.count == 2)
        #expect(people[0].age == 18 && people[0].techSkill == 100)
        #expect(Set(people.map(\.id)).count == 2)
    }
}

/// Problems are told in the service's words, and only a busy service is asked again.
@MainActor struct LimitTests {
    private func failure(_ status: Int, _ body: String) async throws -> (ClaudeError?, Int) {
        let count = Counter()
        let claude = try await TestServer { _ in _ = count.next(); return .init(status: status, type: "application/json", body: body) }
        var client = ClaudeClient(token: "good-key", team: "team", base: claude.base, retryDelay: 0.01); client.attempts = 3
        var caught: ClaudeError?
        do { _ = try await RunEngine.tailoredVisitors(audience: "nurses", count: 2, client: client, model: "claude-opus-5-5") } catch { caught = error as? ClaudeError }
        return (caught, count.n.withLock { $0 })
    }
    @Test func aBusyServiceIsTriedAgain() async throws {
        let (e, tries) = try await failure(429, #"{"error":{"code":"slow_down","message":"That’s a lot at once."}}"#)
        #expect(e == .busy("That’s a lot at once.") && tries == 3 && e?.stopsRun == true)
    }
    @Test func refusalsAreNotRetried() async throws {
        let (e, tries) = try await failure(503, #"{"error":{"code":"claude_down","message":"Claude is busy."}}"#)
        #expect(e == .stopped("Claude is busy.") && tries == 1)
        let (other, otherTries) = try await failure(503, #"{"error":{"code":"claude","message":"Claude couldn’t read the request."}}"#)
        #expect(other == .api("Claude couldn’t read the request.") && otherTries == 1 && other?.stopsRun == false)
    }
}

final class Counter: Sendable { let n = Mutex(0); func next() -> Int { n.withLock { $0 += 1; return $0 } } }

struct NumberTests {
    @Test func webAddresses() {
        #expect(TestSetup.url(from: " example.com ")?.absoluteString == "https://example.com")
        #expect(TestSetup.url(from: "localhost:3000")?.absoluteString == "http://localhost:3000")
        #expect(TestSetup.url(from: "http://a.co/x?y=1")?.absoluteString == "http://a.co/x?y=1")
        for bad in ["", "hello", "two words.com", "file:///etc/passwd", "javascript:alert(1)"] { #expect(TestSetup.url(from: bad) == nil, "\(bad)") }
    }

    @Test func personasAreBalancedAndUnique() {
        let all = PersonaLibrary.builtIn
        #expect(all.count == 50 && Set(all.map(\.id)).count == 50 && Set(all.map(\.name)).count == 50)
        for n in [10, 25, 50] { #expect(Set(all.prefix(n).map(\.ageBand)).count == 4) }
    }

    @Test func patienceRunsOutSoonerForImpatientPeople() {
        func steps(_ p: Persona, dead: Bool) -> Int {
            var x = Patience(p), n = 0
            while !x.isGone { x.spend(mood: .neutral, nothingHappened: dead, loadSeconds: 0); n += 1 }
            return n
        }
        let sorted = PersonaLibrary.builtIn.sorted { $0.patience < $1.patience }
        #expect(steps(sorted.first!, dead: false) < steps(sorted.last!, dead: false))
        for p in sorted { #expect(steps(p, dead: true) < steps(p, dead: false)); #expect((4...23).contains(steps(p, dead: false))) }
    }

    @Test func gradesFollowTheRecords() throws {
        var run = Run(setup: TestSetup(url: URL(string: "https://a.co")!, personas: Array(PersonaLibrary.builtIn.prefix(4))))
        #expect(Scorecard(run) == nil)
        for i in 0..<4 {
            run.visits[i].status = .finished
            run.visits[i].leaveReason = i == 0 ? .confused : .satisfied
            run.visits[i].interview = Interview(purpose: "", clarity: 5, ease: 5, trust: 3, wouldReturn: 3, intent: .no)
            run.visits[i].steps = [Step(index: 0, url: "https://a.co", pageTitle: "", act: Act(comment: "", action: .click), screenshot: "", point: nil, nothingHappened: i == 0, stoppedAt: nil, loadSeconds: nil)]
        }
        run.analysis = Analysis(headline: "", summary: "", understood: ["V01", "V02"], features: [.init(name: "a", primary: true, visitors: ["V01"])], findings: [], strengths: [], groupNotes: [], earlier: [])
        let card = try #require(Scorecard(run))
        func value(_ id: String) -> Double? { card.scores.first { $0.id == id }?.value }
        #expect(value("clarity") == 75)
        #expect(value("navigation") == 25 * 0.6 + 75 * 0.4)
        #expect(value("trust") == 50)
        #expect(value("ease") == 60 + 75 * 0.4)
        #expect(value("accessibility") == nil)
        #expect(Scorecard.letter(90) == "A" && Scorecard.letter(89.9) == "B" && Scorecard.letter(12) == "F")
        #expect(GroupRow.rows(.age, run: run).reduce(0) { $0 + $1.count } == 4)
    }

    @Test func prices() {
        #expect(abs(Usage(input: 1_000_000, output: 1_000_000).cost(.opus) - 24) < 0.001)
        #expect(ClaudeModel.haiku.estimatePerVisitor < ClaudeModel.sonnet.estimatePerVisitor)
        #expect(abs(ClaudeModel.opus.estimatePerVisitor * 10 - 2.5) < 1.5)
    }
}
