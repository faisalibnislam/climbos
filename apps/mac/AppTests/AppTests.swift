import AppKit
import PDFKit
import Testing
import UniformTypeIdentifiers
@testable import ClimbOS
@testable import ClimbOSKit

/// These run inside the sandboxed app, so they also show that the sandbox allows what the app needs.
@MainActor @Suite(.serialized)
struct AppTests {
    @Test func theInvisibleBrowserWorksInTheSandbox() async throws {
        let b = BrowserSession(device: .desktop); defer { b.close() }
        let html = "<title>T</title><body style='margin:0'><button style='width:200px;height:100px' onclick=\"document.title='Clicked'\">A</button>"
        _ = try await b.open(URL(string: "data:text/html," + html.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!)!)
        await b.click(CGPoint(x: 50, y: 50))
        _ = await b.settle()
        #expect(await b.state().title == "Clicked")
        #expect(try await b.picture().jpeg.count > 500)
    }

    @Test func reportsExportInTheSandbox() async throws {
        let m = try Sample.model()
        let pdf = FileManager.default.temporaryDirectory.appending(path: "sample.pdf"), html = FileManager.default.temporaryDirectory.appending(path: "sample.html")
        await m.write(m.runs[0], as: .pdf, to: pdf)
        await m.write(m.runs[0], as: .html, to: html)
        #expect(m.problem == nil)
        #expect((PDFDocument(url: pdf)?.pageCount ?? 0) >= 4)
        #expect(try String(contentsOf: html, encoding: .utf8).contains("Since the last test"))
    }

    @Test func chatAppsGetClearAnswers() async throws {
        let m = try Sample.model(runs: 0)
        func call(_ tool: String, _ a: JSONValue = [:]) async -> (String, Bool) {
            let r = await m.chatCall(app: "ChatGPT", tool: tool, arguments: a, wait: .seconds(30))
            return (r["content"]?.array?.first?["text"]?.string ?? "", r["isError"]?.bool ?? true)
        }
        #expect(await call("ping") == ("ready", false))
        #expect(await call("next").0.contains("Call start_test"))
        #expect(await call("act", ["question": 1]).0.contains("Call start_test"))
        #expect(await call("start_test", ["url": "not a site"]).0.contains("isn’t a web address"))
        #expect(await call("start_test", ["url": "example.com", "mode": "task"]).0.contains("needs a task"))
        #expect(await call("start_test", ["url": "example.com", "visitor_set": "Nobody"]).0.contains("Fifty everyday people"))
        // Nothing listens on this port, so the test ends at once and says why.
        let dead = await call("start_test", ["url": "http://localhost:9", "visitors": 99])
        #expect(dead.1 && dead.0.contains("ended without a report"))
        #expect(m.runs.first?.visits.count == 10 && m.runs.first?.setup.chatApp == "ChatGPT" && m.runs.first?.spent == 0 && !m.isRunning)
        let out = try Sample.model(runs: 0, signedIn: false)
        let refused = await out.chatCall(app: "ChatGPT", tool: "start_test", arguments: ["url": "example.com"])
        #expect(refused["content"]?.array?.first?["text"]?.string?.contains("Sign in to climbOS first") == true)
        #expect(ChatApps.claudeConfiguration.contains("Contents/Helpers/climbos-mcp"))
        #expect(FileManager.default.isExecutableFile(atPath: ChatApps.helper.path(percentEncoded: false)))
    }

    @Test func theFormSaysWhatIsMissing() throws {
        let m = try Sample.model(runs: 0)
        #expect(m.draftProblem == "Enter a website.")
        m.draft.address = "nonsense"
        #expect(m.draftProblem == "That isn’t a web address.")
        m.draft.address = "www.example.com"
        #expect(m.draftProblem == nil)
        m.draft.mode = .task
        #expect(m.draftProblem == "Type the task.")
        m.draft.task = "Buy a pot"; m.draft.signIn = true
        #expect(m.draftProblem == "Sign in to the website first.")
        m.preferences.signIns = ["example.com": UUID().uuidString]
        #expect(m.draftProblem == nil)
    }

    @Test func testingAgainKeepsTheSamePeople() throws {
        let m = try Sample.model(runs: 1)
        m.testAgain(m.runs[0])
        #expect(m.draft.setID == VisitorSet.builtInID && m.draft.count == 10 && m.destination == .newTest)
        // After the set changes, the report's own visitors are kept as a set.
        var p = m.sets[0].people[0]; p.age = 70
        m.savePerson(p, in: VisitorSet.builtInID)
        m.testAgain(m.runs[0])
        #expect(m.currentSet.people == m.runs[0].setup.personas)
    }

    @Test func visitorsAndReportsAreRemembered() throws {
        let m = try Sample.model(runs: 1)
        m.removePerson(m.sets[0].people[0].id, from: VisitorSet.builtInID)
        #expect(m.sets[0].people.count == 49)
        m.restoreBuiltIn()
        #expect(m.sets[0].people.count == 50)
        #expect(m.latestReport(for: URL(string: "https://tidypots.example/x")!)?.id == m.runs[0].id)
    }

    @Test func theVersionIsShownWithoutABuildNumber() {
        #expect(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String == "1.6.0")
        #expect(Bundle.main.infoDictionary?["NSHumanReadableCopyright"] as? String == "© 2026 Space Cherries LLC. All rights reserved.")
    }

    /// The old app's folders, login item and settings go; the new app's container and everyone else's files stay.
    @Test func theOldAppsDataIsRemoved() throws {
        let files = FileManager.default, home = files.temporaryDirectory.appending(path: "home-\(UUID().uuidString)")
        defer { try? files.removeItem(at: home) }
        func make(_ path: String) throws {
            let f = home.appending(path: path)
            try files.createDirectory(at: f.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("x".utf8).write(to: f)
        }
        let keep = ["Library/Containers/app.climbos.climbOS/Data/Library/Application Support/climbOS/visitors.json", "Library/Application Support/Other/file", "Library/LaunchAgents/other.plist", "Library/Preferences/app.climbos.climbOS.plist.other"]
        for p in OldData.paths { try make(p.hasSuffix("climbOS") ? p + "/deep/file" : p) }
        for p in keep { try make(p) }
        #expect(OldData.remove(from: home) == [])
        for p in OldData.paths { #expect(!files.fileExists(atPath: home.appending(path: p).path(percentEncoded: false)), "\(p)") }
        for p in keep { #expect(files.fileExists(atPath: home.appending(path: p).path(percentEncoded: false)), "\(p)") }
        #expect(OldData.remove(from: home) == [])
    }

    /// The sandbox must allow every path the cleanup deletes.
    @Test func theSandboxAllowsTheCleanup() throws {
        var code: SecCode?, info: CFDictionary?, still: SecStaticCode?
        #expect(SecCodeCopySelf([], &code) == errSecSuccess)
        #expect(SecCodeCopyStaticCode(try #require(code), [], &still) == errSecSuccess)
        #expect(SecCodeCopySigningInformation(try #require(still), SecCSFlags(rawValue: kSecCSRequirementInformation), &info) == errSecSuccess)
        let entitlements = (info as? [String: Any])?[kSecCodeInfoEntitlementsDict as String] as? [String: Any]
        let allowed = entitlements?["com.apple.security.temporary-exception.files.home-relative-path.read-write"] as? [String]
        #expect(Set(allowed?.map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "/")) } ?? []) == Set(OldData.paths))
    }

    @Test func everyIconAndFontShips() {
        for i in IconName.allCases { #expect(NSImage(named: "Icons/\(i.rawValue)") != nil, "\(i.rawValue)") }
        for f in ["Inter-Regular", "Inter-Medium", "Inter-SemiBold"] { #expect(NSFont(name: f, size: 13)?.fontName == f) }
    }
}
