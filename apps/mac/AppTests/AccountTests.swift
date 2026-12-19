import Foundation
import Testing
@testable import ClimbOS
@testable import ClimbOSKit

@MainActor @Suite(.serialized)
struct AccountTests {
    @Test func signingInOpensTheTeamAndSigningOutClosesIt() async throws {
        let cloud = FakeCloud(), m = try Sample.model(runs: 0, signedIn: false, cloud: cloud)
        #expect(m.sync == nil && m.draftProblem == "Sign in to climbOS first.")
        try await m.account.sendCode(to: "ann@example.com")
        await #expect(throws: Account.Wrong.self) { try await m.account.checkEmail("ann@example.com", code: "000000") }
        #expect(try await m.account.checkEmail("ann@example.com", code: "123456") == .second)
        #expect(m.sync == nil)
        try await m.account.checkSecond("654321")
        #expect(m.sync != nil && m.account.team?.name == "Tidy Studio" && m.draftProblem == "Enter a website.")
        await m.account.signOut()
        #expect(m.sync == nil && !m.account.isSignedIn && m.account.client.token == nil && m.runs.isEmpty)
    }

    /// Changing everyone's models needs a fresh code, and the change goes on once it is right.
    @Test func changingTheModelsAsksForACode() async throws {
        let cloud = FakeCloud(), m = try Sample.model(runs: 0, cloud: cloud), admin = Admin(account: m.account)
        await admin.load()
        var use = try #require(admin.use)
        use[.visitors] = ClaudeModel.sonnet.id
        await admin.choose(use)
        #expect(admin.waiting != nil && cloud.state.withLock { $0.use } == ModelUse())
        await admin.prove("000000")
        #expect(admin.waiting != nil && admin.problem != nil)
        await admin.prove("654321")
        #expect(admin.waiting == nil && admin.problem == nil && admin.use == use && cloud.state.withLock { $0.use } == use)
    }

    @Test func theSignInOnlyTravelsEncrypted() {
        #expect(Account.isSafe(URL(string: "https://gateway.climbos.app")!))
        #expect(!Account.isSafe(URL(string: "http://gateway.climbos.app")!) && !Account.isSafe(URL(string: "http://127.0.0.1.evil.com")!))
    }

    @Test func anEndedSessionSignsThisMacOut() async throws {
        let cloud = FakeCloud(), m = try Sample.model(runs: 1, cloud: cloud)
        cloud.state.withLock { $0.signedOut = true }
        await m.sync?.once()
        #expect(!m.account.isSignedIn && m.sync == nil && m.account.notice?.contains("signed out") == true)
    }

    /// A report made here reaches the cloud whole, and comes back whole on another Mac.
    @Test func reportsTravelBetweenMacs() async throws {
        let cloud = FakeCloud(), one = try Sample.model(runs: 1, cloud: cloud), run = one.runs[0]
        one.sync?.own(run.id, source: "mac")
        #expect(one.sync?.waiting == 1)
        await one.sync?.once()
        #expect(one.sync?.waiting == 0 && one.sync?.state == .upToDate)
        let kept = try #require(cloud.state.withLock { $0.runs[run.id.cloudID] })
        #expect(kept.summary.status == "finished" && kept.visits.count == 10 && kept.images.count == 40)
        // The finished status goes last, so nobody sees a report without its screenshots.
        #expect(cloud.state.withLock { $0.calls.last { $0.fn == "runs.save" || $0.fn == "runs.addImage" }?.fn } == "runs.save")

        let two = try Sample.model(runs: 0, cloud: cloud)
        await two.sync?.once()
        let copy = try #require(two.runs.first)
        #expect(copy.id == run.id && copy.analysis == run.analysis && copy.visits.map(\.steps.count) == run.visits.map(\.steps.count))
        #expect(await two.sync?.picture("V01-00.jpg", run: run.id) == true)
        let asked = cloud.calls("runs.get").count
        await two.sync?.once()
        #expect(cloud.calls("runs.get").count == asked)  // nothing changed, so nothing is fetched again

        // Deleted on one Mac, gone from the other.
        await two.delete(copy)
        await one.sync?.once()
        #expect(one.runs.isEmpty && two.runs.isEmpty)
    }

    @Test func offlineWorkWaits() async throws {
        let cloud = FakeCloud(), m = try Sample.model(runs: 1, cloud: cloud)
        cloud.state.withLock { $0.offline = true }
        m.sync?.own(m.runs[0].id, source: "chat")
        m.removePerson(m.sets[0].people[0].id, from: VisitorSet.builtInID)
        await m.sync?.once()
        #expect(m.sync?.state == .offline && m.sync?.waiting == 2 && m.runs.count == 1)
        cloud.state.withLock { $0.offline = false }
        await m.sync?.once()
        #expect(m.sync?.waiting == 0 && cloud.calls("tests.record").first?["source"]?.string == "chat")
        #expect(cloud.calls("people.save").last?["people"]?.array?.count == 49)
    }

    @Test func testsElsewhereAreShownAndControlled() async throws {
        let cloud = FakeCloud(), m = try Sample.model(runs: 0, cloud: cloud)
        let run = Run(setup: TestSetup(url: URL(string: "https://tidypots.example")!, personas: Array(PersonaLibrary.builtIn.prefix(3))))
        let body = try run.cloudBody()
        cloud.state.withLock { $0.runs[run.id.cloudID] = .init(summary: CloudRun(uuid: run.id.cloudID, host: run.host, status: "paused", pause: "limit", stage: "Visitors are browsing", limit: 5_000_000, updatedAt: 900), body: body) }
        await m.sync?.once()
        let test = try #require(m.liveTest(run.id))
        #expect(test is RemoteTest && test.pause == .spendLimit && test.spendLimit == 5 && test.place == nil)
        await test.goOn(limit: 15)
        let sent = try #require(cloud.calls("runs.control").last)
        #expect(sent["command"]?.string == "resume" && sent["limit"]?.double == 15_000_000)
        #expect(m.problem == nil)
        // A teammate's Mac plays its own tests.
        cloud.state.withLock { $0.runs[run.id.cloudID]?.summary.place = "mac"; $0.runs[run.id.cloudID]?.summary.updatedAt = 2_000 }
        await m.sync?.once()
        #expect(m.liveTest(run.id)?.place != nil)
    }

    @Test func setsFromTheTeamArrive() async throws {
        let cloud = FakeCloud(), m = try Sample.model(runs: 0, cloud: cloud)
        let people = String(decoding: try JSONEncoder().encode(Array(PersonaLibrary.builtIn.prefix(4))), as: UTF8.self)
        cloud.state.withLock { $0.sets["a"] = CloudSet(id: "a", name: "Café owners", people: people, deleted: false) }
        await m.sync?.once()
        #expect(m.sets.map(\.name) == ["Fifty everyday people", "Café owners"] && m.sets[1].people.count == 4)
        m.draft.setID = "a"
        cloud.state.withLock { $0.sets["a"]?.deleted = true }
        await m.sync?.once()
        #expect(m.sets.count == 1 && m.draft.setID == VisitorSet.builtInID)
        #expect(cloud.calls("people.save").isEmpty)  // what arrives isn't sent back
    }

    @Test func noCreditMeansNoTest() throws {
        let m = try Sample.model(runs: 0, team: FakeCloud.team(balance: 0))
        m.draft.address = "example.com"
        #expect(m.isOutOfCredit && m.draftProblem == "Add credit first.")
        var own = FakeCloud.team(balance: 0); own.customKey = .init(allowed: true, tail: "abcd")
        let k = try Sample.model(runs: 0, team: own)
        k.draft.address = "example.com"
        #expect(!k.isOutOfCredit && k.draftProblem == nil && k.account.share == 1)
    }

    /// Reports from before accounts existed move to the first team, and are then sent.
    @Test func olderReportsMoveIn() throws {
        let m = try Sample.model(runs: 2, old: true)
        #expect(m.runs.count == 2 && m.sync?.waiting == 2)
        #expect(m.store.folder.path().contains("/Accounts/"))
    }
}
