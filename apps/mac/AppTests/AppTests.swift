import AuthenticationServices
import Foundation
import Testing
import WebKit
@testable import ClimbOS

@MainActor struct AppTests {
    private func temporary() throws -> URL {
        let url = URL.temporaryDirectory.appending(path: "climbos-\(UUID().uuidString.prefix(8))", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    @Test func theInfoTheWebAsksForSaysThisBuildPlaysEveryKindPanelsScreenReadersAndConfirmFindings() {
        let info = Shell.info
        #expect(info["pages"] as? Bool == true)
        #expect(info["emails"] as? Bool == true)
        #expect(info["ads"] as? Bool == true)
        #expect(info["social"] as? Bool == true)
        #expect(info["docs"] as? Bool == true)
        #expect(info["more"] as? Bool == true)
        #expect(info["screenReader"] as? Bool == true)
        #expect(info["confirm"] as? Bool == true)
        #expect(info["panels"] as? Bool == true)
        #expect(info["version"] as? String == AboutView.version)
        #expect(info["chatHelper"] as? String == Shell.chatHelper)
        #expect(info["goMenu"] as? Bool == true)
        #expect(info["connect"] as? Bool == true)
        #expect(info["hear"] as? Bool == true && info["print"] as? Bool == true)
        #expect(info["reads"] as? Bool == true && info["battle"] as? Bool == true && info["everyday"] as? Bool == true && info["copies"] as? Bool == true && info["fileBlanks"] as? Bool == true && info["carriesOn"] as? Bool == true)
        #expect(info["mac"] as? String == Player.mac())
    }

    @Test func aSavedFrameOnAMissingDisplayComesBackToTheMainScreen() {
        let screens = [NSRect(x: 0, y: 0, width: 1512, height: 982)]
        let usual = NSSize(width: 1180, height: 780)
        let gone = WindowFrame.fitted(NSRect(x: 4000, y: 100, width: 900, height: 600), screens: screens, usual: usual)
        #expect(gone == NSRect(x: 166, y: 101, width: 1180, height: 780))
        let here = NSRect(x: 100, y: 80, width: 1000, height: 700)
        #expect(WindowFrame.fitted(here, screens: screens, usual: usual) == here)
        let sliver = NSRect(x: 1462, y: 932, width: 900, height: 600)  // only 50 × 50 points show
        #expect(WindowFrame.fitted(sliver, screens: screens, usual: usual) == gone)
        // Mostly on screen, but the title bar hangs above it: it can't be grabbed, so it comes home.
        let hanging = NSRect(x: 100, y: 500, width: 1000, height: 600)
        #expect(WindowFrame.fitted(hanging, screens: screens, usual: usual) == gone)
        // A small screen gets a window that fits it.
        let small = [NSRect(x: 0, y: 0, width: 1000, height: 700)]
        #expect(WindowFrame.fitted(NSRect(x: 5000, y: 0, width: 900, height: 600), screens: small, usual: usual) == small[0])
    }

    @Test func onlyTheAppsOwnPagesOpenInTheWindow() {
        let base = URL(string: "https://climbos.app")!
        func at(_ s: String) -> Site.Place { Site.place(URL(string: s)!, base: base) }
        #expect(at("https://climbos.app/app/tests/1") == .here && at("https://climbos.app/sign-in?next=/app") == .here)
        #expect(at("https://climbos.app/") == .signIn)
        #expect(at("https://climbos.app/auth/google?next=/app") == .google && at("https://climbos.app/auth/google/finish?ticket=x") == .here)
        // Connecting an account ends here: the first hands over the code, the second shows progress. The rest of /link belongs to the system window.
        #expect(at("https://climbos.app/link/finish?state=m.a&code=b") == .here && at("https://climbos.app/link/wait?with=app&id=x") == .here)
        #expect(at("https://climbos.app/link/google/back?code=b") == .browser && at("https://climbos.app/link/fake") == .browser && at("https://climbos.app/link/finish/more") == .browser)
        #expect(at("https://climbos.app.evil.com/link/finish") == .browser)
        #expect(at("https://climbos.app/privacy") == .browser && at("https://polar.sh/checkout") == .browser)
        #expect(at("https://climbos.app.evil.com/app") == .browser && at("http://climbos.app/app") == .browser)
        #expect(at("file:///etc/passwd") == .nowhere && at("javascript:alert(1)") == .nowhere)
        #expect(Site.isSafe(URL(string: "http://localhost:3107")!) && !Site.isSafe(URL(string: "http://climbos.app")!))
    }

    @Test @MainActor func googleSendsTheTicketOnOrShowsTheProblem() {
        let verifier = GoogleSignIn.random()
        #expect(verifier.count == 43 && !verifier.contains("=") && !verifier.contains("+"))
        let ok = GoogleSignIn.page(for: URL(string: "climbos://google?ticket=abc")!, verifier: verifier, next: "/app")
        #expect(ok.path() == "/auth/google/finish" && ok.query()?.contains("ticket=abc") == true && ok.query()?.contains("verifier=\(verifier)") == true)
        let refused = GoogleSignIn.page(for: URL(string: "climbos://google?google=invite&next=/app/visitors")!, verifier: verifier, next: "/app")
        #expect(refused.path() == "/sign-in" && refused.query() == "google=invite&next=/app/visitors")
    }

    /// macOS calls back from its own queue when the sign-in window closes; 1.6.1 stopped there.
    @Test func googleCallbackFromAnotherThreadDoesNotCrash() async {
        let got = await withCheckedContinuation { (done: CheckedContinuation<URL?, Never>) in
            let back = GoogleSignIn.finished(verifier: "v", next: "/app") { page in done.resume(returning: page) }
            DispatchQueue.global().async { back(URL(string: "climbos://google?ticket=abc")!, nil) }
        }
        #expect(got?.path() == "/auth/google/finish")
        let failed = await withCheckedContinuation { (done: CheckedContinuation<URL?, Never>) in
            let back = GoogleSignIn.finished(verifier: "v", next: "/app") { page in done.resume(returning: page) }
            DispatchQueue.global().async { back(nil, NSError(domain: "x", code: 9)) }
        }
        #expect(failed?.query()?.contains("google=failed") == true)
    }

    @Test func connectingOpensOnlyGoogleFacebookAndTheSitesOwnPretendPage() {
        let base = URL(string: "https://climbos.app")!
        func ok(_ s: String) -> Bool { ConnectWindow.allowed(URL(string: s)!, base: base) }
        #expect(ok("https://accounts.google.com/o/oauth2/v2/auth?state=m.a") && ok("https://www.facebook.com/v25.0/dialog/oauth?state=m.a"))
        #expect(ok("https://climbos.app/link/fake?state=m.a&for=gmail"))
        for no in ["https://accounts.google.com.evil.test/", "https://accounts.google.com@evil.test/", "http://accounts.google.com/", "https://accounts.google.com:8443/", "https://google.com/", "https://facebook.com.evil.test/",
                   "file:///etc/passwd", "climbos://connect?state=a&code=b", "javascript:alert(1)",
                   "https://climbos.app/", "https://climbos.app/link/finish?state=a&code=b", "http://climbos.app/link/fake", "https://evil.test/link/fake"] { #expect(!ok(no), "\(no)") }
    }

    @Test func connectingEndsOnTheSitesFinishPageOrSaysWhyItDidNot() throws {
        let page = try #require(ConnectWindow.page(for: URL(string: "climbos://connect?state=m.a%26b&code=4%2F0A%2Bb%3D%3D")!, state: "m.a&b"), "a page")
        #expect(Site.isSame(page, Site.address) && page.path() == "/link/finish" && Site.place(page) == .here)
        // A plus is written as %2B: the website would read a bare one as a space, and the code would be wrong.
        #expect(page.query() == "state=m.a%26b&code=4/0A%2Bb%3D%3D")
        // Only one of climbOS's own words goes on to Settings, which has the sentence for it. Anything else gives the general one.
        func said(_ query: String) throws -> String? {
            let page = try #require(ConnectWindow.page(for: URL(string: "climbos://connect\(query)")!, state: "m.a"), "a page")
            #expect(Site.isSame(page, Site.address) && page.path() == "/app/settings/accounts" && Site.place(page) == .here)
            return page.query()
        }
        for code in ["cancelled", "provider", "no_permission", "failed"] { #expect(try said("?state=m.a&problem=\(code)") == "problem=\(code)") }
        #expect(try said("?state=m.a&code=b&problem=cancelled") == "problem=cancelled")
        // Not the attempt this app started.
        for other in ["?state=m.b&code=b", "?state=m.b&problem=cancelled", "?code=b", "?state=M.A&code=b", "?state=m.b&state=m.a&code=b"] { #expect(try said(other) == "problem=failed", "\(other)") }
        for odd in ["", "?state=m.a", "?code=b", "?state=&code=b", "?state=m.a&code=", "?state=m.a&problem=", "?state=m.a&problem=Call%20us%20now", "?state=m.a&problem=%3Cb%3E", "?state=m.a&problem=cancelled%26connected%3Dgmail", "?state=m.a&error=access_denied&error_description=Theirs"] {
            #expect(try said(odd) == "problem=failed", "\(odd)")
        }
        for no in ["climbos://google?state=m.a&code=b", "climbos://google?problem=provider", "https://connect?state=m.a&code=b"] { #expect(ConnectWindow.page(for: URL(string: no)!, state: "m.a") == nil, "\(no)") }
    }

    /// As with Google's sign-in, macOS calls back from its own queue.
    @Test func aClosedConnectWindowOpensNothingAndACallbackFromAnotherThreadDoesNotCrash() async {
        func after(_ url: String?, _ code: ASWebAuthenticationSessionError.Code = .canceledLogin) async -> URL? {
            await withCheckedContinuation { (done: CheckedContinuation<URL?, Never>) in
                let back = ConnectWindow.finished(state: "m.a") { page in done.resume(returning: page) }
                DispatchQueue.global().async { back(url.map { URL(string: $0)! }, url == nil ? ASWebAuthenticationSessionError(code) : nil) }
            }
        }
        #expect(await after("climbos://connect?state=m.a&code=b")?.path() == "/link/finish")
        #expect(await after(nil) == nil)
        #expect(await after("climbos://connect?state=m.a&problem=provider")?.query() == "problem=provider")
        #expect(await after(nil, .presentationContextInvalid)?.query() == "problem=failed")  // the window never opened: nobody closed it
    }

    /// Without the system's window: the tests open none.
    @Test func connectAnswersWhenItsWindowClosesAndASecondOneSaysItIsOpen() async throws {
        func start(_ state: String) -> URL { URL(string: "https://accounts.google.com/o/oauth2/v2/auth?state=\(state)")! }
        let consent = start("m.a%26b")
        var opened: [URL] = [], shown = 0, close: ConnectWindow.Finished?
        let connect = ConnectWindow(begin: { url, finished in opened.append(url); close = finished; return true }, forward: { shown += 1 })
        func problem(_ url: URL) async -> String? { do { _ = try await connect.ask(url, in: nil); return nil } catch { return error.localizedDescription } }

        for no in ["https://evil.test/?state=m.a", "https://accounts.google.com/", "https://accounts.google.com/?state="] { #expect(await problem(URL(string: no)!) == "climbOS can’t connect an account at that address.", "\(no)") }
        #expect(opened.isEmpty && shown == 0)

        for (state, back, path) in [("m.1", "climbos://connect?state=m.1&code=c", "/link/finish"), ("m.2", "climbos://connect?state=m.b&code=c", "/app/settings/accounts"), ("m.3", nil, nil)] as [(String, String?, String?)] {
            close = nil; shown = 0
            let answer = Task { try await connect.ask(start(state), in: nil) }
            while close == nil { await Task.yield() }
            #expect(await problem(start(state)) == "The window to connect an account is already open." && shown == 1)
            close?(back.flatMap { URL(string: $0) }, back == nil ? ASWebAuthenticationSessionError(.canceledLogin) : nil)
            close?(nil, ASWebAuthenticationSessionError(.canceledLogin))  // a second call from the system changes nothing
            #expect(try await answer.value?.path() == path)
            // A click just as the window closed arrives late: the old address isn't opened again.
            #expect(await problem(start(state)) == "That window has closed. Connect again.")
        }
        #expect(opened.count == 3)
        // One that doesn't open says so, its late call changes nothing, and Connect works again.
        var tries = 0, late: ConnectWindow.Finished?
        let stuck = ConnectWindow(begin: { _, finished in tries += 1; if tries == 1 { late = finished } else { close = finished }; return tries > 1 }, forward: {})
        await #expect(throws: Problem.self) { try await stuck.ask(consent, in: nil) }
        close = nil
        let again = Task { try await stuck.ask(consent, in: nil) }
        while close == nil { await Task.yield() }
        late?(nil, ASWebAuthenticationSessionError(.presentationContextInvalid))
        for _ in 0..<20 { await Task.yield() }
        close?(URL(string: "climbos://connect?state=m.a%26b&code=c"), nil)
        #expect(try await again.value?.path() == "/link/finish")
    }

    @Test func thePageIsToldTheAddressWithoutTheSite() {
        let page = URL(string: "https://climbos.app/link/finish?state=m.a%26b&code=4/0A%2Bb")!
        #expect(ConnectWindow.answer(page) == "/link/finish?state=m.a%26b&code=4/0A%2Bb")
    }

    @Test func oldDataGoesAndEverythingElseStays() throws {
        let home = try temporary(), files = FileManager.default
        defer { try? files.removeItem(at: home) }
        func make(_ path: String) throws {
            let url = home.appending(path: path)
            try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("x".utf8).write(to: url)
        }
        for p in OldData.paths { try make(p.hasSuffix("climbOS") ? p + "/deep/file" : p) }
        try make("Library/Application Support/climbOS/mcp.sock")
        try make("Library/Application Support/Other/file")
        let defaults = UserDefaults(suiteName: "climbos-test-\(UUID().uuidString)")!
        OldData.removeOnce(defaults: defaults, home: home)
        for p in OldData.paths where !p.contains("/Preferences/") { #expect(!files.fileExists(atPath: home.appending(path: p).path(percentEncoded: false)), "\(p)") }
        #expect(files.fileExists(atPath: home.appending(path: "Library/Application Support/climbOS/mcp.sock").path(percentEncoded: false)))
        #expect(files.fileExists(atPath: home.appending(path: "Library/Application Support/Other/file").path(percentEncoded: false)))
        try make("Library/WebKit/app.climbos.climbOS/new")  // this app's own files, after the first launch
        OldData.removeOnce(defaults: defaults, home: home)
        #expect(files.fileExists(atPath: home.appending(path: "Library/WebKit/app.climbos.climbOS/new").path(percentEncoded: false)))
    }

    @Test func mcpServerSpeaksTheProtocol() async throws {
        let guide = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: Bundle.main.resourceURL!.appending(path: "player/mcp.json")))
        let server = MCPServer(version: "1.0.0", guide: guide) { app, tool, _ in MCPServer.result("\(app) \(tool)", images: [Data([1])]) }
        func ask(_ m: JSONValue) async throws -> JSONValue? { try await server.handle(JSONEncoder().encode(m)).map { try JSONDecoder().decode(JSONValue.self, from: $0) } }
        let hello = try await ask(["jsonrpc": "2.0", "id": 1, "method": "initialize", "params": ["protocolVersion": "2025-06-18", "clientInfo": ["name": "codex-mcp-client"]]])
        #expect(hello?["result"]?["protocolVersion"]?.string == "2025-06-18" && hello?["result"]?["instructions"]?.string?.isEmpty == false)
        #expect(try await ask(["jsonrpc": "2.0", "method": "notifications/initialized"]) == nil)
        let tools = try await ask(["jsonrpc": "2.0", "id": 2, "method": "tools/list"])?["result"]?["tools"]?.array
        #expect(tools?.compactMap { $0["name"]?.string } == ["start_test", "next", "act", "interview", "answer", "stop_test", "check_connection", "next_job", "submit_job"])
        let called = try await ask(["jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": ["name": "next"]])
        #expect(called?["result"]?["content"]?.array?.first?["text"]?.string == "ChatGPT next")
        #expect(try await ask(["jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": ["name": "format_disk"]])?["error"] != nil)
    }

    @Test func connectingClaudeDesktopKeepsItsOtherSettings() throws {
        let home = try temporary(), file = home.appending(path: "Library/Application Support/Claude/claude_desktop_config.json")
        let helper = "/Applications/climbOS.app/Contents/Helpers/climbos-mcp", desktop = try #require(ChatApps.targets(home: home, environment: [:]).first)
        #expect(desktop.file == file && ChatApps.state(of: desktop, helper: helper) == .missing)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(#"{"mcpServers":{"other":{"command":"/bin/echo"}},"theme":"dark"}"#.utf8).write(to: file)
        let backup = try #require(try ChatApps.connect(desktop, helper: helper).backup)
        #expect((try FileManager.default.attributesOfItem(atPath: backup.path(percentEncoded: false))[.posixPermissions] as? Int) == 0o600)
        #expect(try Data(contentsOf: backup) == Data(#"{"mcpServers":{"other":{"command":"/bin/echo"}},"theme":"dark"}"#.utf8))
        let read = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any], servers = read?["mcpServers"] as? [String: Any]
        #expect(read?["theme"] as? String == "dark" && servers?["other"] != nil && servers?["climbos"] == nil)
        #expect((servers?["climbos-local"] as? [String: Any])?["command"] as? String == helper)
        #expect(ChatApps.state(of: desktop, helper: helper) == .connected && ChatApps.state(of: desktop, helper: "/elsewhere") == .outdated)
        #expect(try ChatApps.connect(desktop, helper: helper).how == "unchanged")  // nothing to change, so no copy
        try Data("not json".utf8).write(to: file)
        #expect(ChatApps.state(of: desktop, helper: helper) == .unreadable)
        #expect(throws: Problem.self) { try ChatApps.connect(desktop, helper: "/x") }
        try Data(#"{"mcpServers":["odd"]}"#.utf8).write(to: file)
        #expect(throws: Problem.self) { try ChatApps.connect(desktop, helper: "/x") }
        // A settings file that is a link to one kept elsewhere: the real file changes, and the link stays.
        let real = home.appending(path: "dotfiles.json")
        try Data(#"{"theme":"light"}"#.utf8).write(to: real)
        try FileManager.default.removeItem(at: file)
        try FileManager.default.createSymbolicLink(at: file, withDestinationURL: real)
        try ChatApps.connect(desktop, helper: "/x")
        #expect((try FileManager.default.attributesOfItem(atPath: file.path(percentEncoded: false))[.type] as? FileAttributeType) == .typeSymbolicLink)
        #expect(((try JSONSerialization.jsonObject(with: Data(contentsOf: real)) as? [String: Any])?["mcpServers"] as? [String: Any])?["climbos-local"] != nil)
        #expect(MCPServer.appName("claude-ai") == "Claude Desktop" && MCPServer.appName("claude-code") == "Claude Code" && MCPServer.appName("openai-mcp") == "ChatGPT")
    }

    /// Profiles of Claude Desktop and Claude Code are listed, the climbos.app connector stays, and climbOS's own old entry is renamed.
    @Test func everyChatAppOnThisMacIsListedAndConnected() throws {
        let home = try temporary(), files = FileManager.default, helper = "/Applications/climbOS.app/Contents/Helpers/climbos-mcp"
        func write(_ path: String, _ text: String) throws {
            let url = home.appending(path: path)
            try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(text.utf8).write(to: url)
        }
        try write("Library/Application Support/ClaudeProfiles/work/claude_desktop_config.json", #"{"mcpServers":{"climbos":{"command":"/Applications/climbOS.app/Contents/Helpers/climbos-mcp"}}}"#)
        try write("Library/Application Support/ClaudeProfiles/work/claude-config/.claude.json", #"{"mcpServers":{"climbos":{"type":"http","url":"https://climbos.app/api/mcp"}},"userID":"u"}"#)
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: home.appending(path: "Library/Application Support/ClaudeProfiles/work/claude-config/.claude.json").path(percentEncoded: false))
        try write(".codex/config.toml", "model = \"gpt\"\n\n[mcp_servers.other]\ncommand = \"/bin/echo\"\n\n[mcp_servers.climbos-local]\ncommand = \"/old/climbos-mcp\"\n\n[mcp_servers.climbos-local.env]\nA = \"1\"\n\n[profiles.fast]\nmodel = \"o\"\n")
        let all = ChatApps.targets(home: home, environment: [:])
        #expect(all.map(\.label) == ["Claude Desktop", "Claude Desktop, profile work", "Claude Code", "Claude Code, profile work", "ChatGPT and Codex"])
        let profile = all[1], code = all[3], codex = all[4]
        #expect(ChatApps.note(of: profile)?.contains("old name") == true && ChatApps.note(of: code)?.contains("climbos.app connector") == true)
        try ChatApps.connect(profile, helper: helper)
        let desktop = try JSONSerialization.jsonObject(with: Data(contentsOf: profile.file)) as? [String: Any]
        #expect((desktop?["mcpServers"] as? [String: Any])?.keys.sorted() == ["climbos-local"])
        try ChatApps.connect(code, helper: helper)
        let cli = try JSONSerialization.jsonObject(with: Data(contentsOf: code.file)) as? [String: Any], servers = cli?["mcpServers"] as? [String: Any]
        #expect(cli?["userID"] as? String == "u" && (servers?["climbos"] as? [String: Any])?["url"] as? String == "https://climbos.app/api/mcp")
        #expect((servers?["climbos-local"] as? [String: Any])?["type"] as? String == "stdio" && (servers?["climbos-local"] as? [String: Any])?["command"] as? String == helper)
        #expect((try files.attributesOfItem(atPath: code.file.path(percentEncoded: false))[.posixPermissions] as? Int) == 0o600)
        #expect(ChatApps.state(of: codex, helper: helper) == .outdated)
        try ChatApps.connect(codex, helper: helper)
        let toml = try String(contentsOf: codex.file, encoding: .utf8)
        #expect(toml == "model = \"gpt\"\n\n[mcp_servers.other]\ncommand = \"/bin/echo\"\n\n[profiles.fast]\nmodel = \"o\"\n\n[mcp_servers.climbos-local]\nargs = []\ncommand = \"\(helper)\"\n")
        #expect(ChatApps.state(of: codex, helper: helper) == .connected)
        let copies = try files.contentsOfDirectory(atPath: home.appending(path: ".codex").path(percentEncoded: false)).filter { $0.hasPrefix("config.toml.climbos-backup-") }
        #expect(copies.count == 1)
    }

    /// Copies are private from the first byte, never clash in the same second, and only the newest three stay.
    @Test func copiesArePrivateDistinctAndFew() throws {
        let home = try temporary(), file = home.appending(path: "config.json"), now = Date(timeIntervalSince1970: 1_800_000_000)
        try Data("{}".utf8).write(to: file)
        let made = try (0..<5).map { i in try ChatApps.copy(Data("\(i)".utf8), of: file, now: now) }
        #expect(Set(made.map(\.lastPathComponent)).count == 5)
        let left = try FileManager.default.contentsOfDirectory(atPath: home.path(percentEncoded: false)).filter { $0.contains("climbos-backup-") }.sorted()
        #expect(left.count == 3 && left.allSatisfy { !$0.hasSuffix("backup-" + made[0].lastPathComponent.suffix(15)) })
        #expect(Set(left) == Set(made.suffix(3).map(\.lastPathComponent)))
        for name in left { #expect((try FileManager.default.attributesOfItem(atPath: home.appending(path: name).path(percentEncoded: false))[.posixPermissions] as? Int) == 0o600) }
    }

    /// The server may already be written as an inline table or dotted keys, values can span lines, and comments belong to what follows.
    @Test func tomlFindsAndReplacesEveryWayOfWritingTheServer() {
        let helper = "/Applications/climbOS.app/Contents/Helpers/climbos-mcp"
        let inline = "[mcp_servers]\nother = { command = \"/bin/echo\" }\nclimbos-local = { command = \"/old\", args = [] }\n"
        #expect(TOML.entry(inline, "climbos-local").command == "/old")
        #expect(TOML.upsert(inline, "climbos-local", ["command": helper]) == "[mcp_servers]\nother = { command = \"/bin/echo\" }\n\n[mcp_servers.climbos-local]\ncommand = \"\(helper)\"\n")
        let dotted = "[mcp_servers]\nclimbos-local.command = \"/old\"\nclimbos-local.args = [\n  \"a\",\n]\nkeep.command = \"/k\"\n"
        #expect(TOML.entry(dotted, "climbos-local").command == "/old")
        #expect(TOML.upsert(dotted, "climbos-local", ["command": helper]) == "[mcp_servers]\nkeep.command = \"/k\"\n\n[mcp_servers.climbos-local]\ncommand = \"\(helper)\"\n")
        let root = "mcp_servers.climbos-local.command = '/old'\nmodel = \"x\"\n"
        #expect(TOML.entry(root, "climbos-local").command == "/old" && TOML.upsert(root, "climbos-local", ["command": helper]).hasPrefix("model = \"x\"\n\n[mcp_servers.climbos-local]"))
        // A [ in a multi-line string or array isn't a header.
        let tricky = "notes = \"\"\"\n[mcp_servers.climbos-local]\ncommand = \"/fake\"\n\"\"\"\nlist = [\n  \"[mcp_servers.climbos-local]\",\n]\n"
        #expect(!TOML.entry(tricky, "climbos-local").exists)
        #expect(TOML.upsert(tricky, "climbos-local", ["command": helper]).hasPrefix(tricky.trimmingCharacters(in: .newlines) + "\n\n[mcp_servers.climbos-local]"))
        // Comments just before the next table stay; comments among the server's own keys go with it.
        let comments = "[mcp_servers.climbos-local]\n# ours\ncommand = \"/old\"\n\n# About the next one\n[mcp_servers.next]\ncommand = \"/n\"\n"
        #expect(TOML.upsert(comments, "climbos-local", ["command": helper]) == "\n# About the next one\n[mcp_servers.next]\ncommand = \"/n\"\n\n[mcp_servers.climbos-local]\ncommand = \"\(helper)\"\n")
        #expect(TOML.entry("[mcp_servers.\"climbos-local\"]\ncommand = \"\(helper)\"\n", "climbos-local").command == helper)
    }

    /// Claude Code's own CLI does the connecting when there is one, for the right settings folder; the file is written directly if it fails.
    @Test func claudeCodeIsConnectedThroughItsCLIWhenThereIsOne() throws {
        let home = try temporary(), helper = "/Applications/climbOS.app/Contents/Helpers/climbos-mcp", files = FileManager.default
        let dir = home.appending(path: "Library/Application Support/ClaudeProfiles/work/claude-config")
        try files.createDirectory(at: dir, withIntermediateDirectories: true)
        // The real file lives elsewhere, through a link.
        let real = home.appending(path: "dotfiles/claude.json")
        try files.createDirectory(at: real.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(#"{"mcpServers":{"climbos":{"type":"http","url":"https://climbos.app/api/mcp"}},"userID":"u"}"#.utf8).write(to: real)
        try files.createSymbolicLink(at: dir.appending(path: ".claude.json"), withDestinationURL: real)
        let log = home.appending(path: "cli.log"), cli = home.appending(path: "claude")
        try Data("""
            #!/bin/sh
            echo "$CLAUDE_CONFIG_DIR|$*" >> '\(log.path(percentEncoded: false))'
            [ "$2" = "add" ] || exit 0
            [ -f '\(home.path(percentEncoded: false))/fail' ] && exit 1
            printf '{"mcpServers":{"climbos":{"type":"http","url":"https://climbos.app/api/mcp"},"climbos-local":{"type":"stdio","command":"%s","args":[]}}}' "$7" > "$CLAUDE_CONFIG_DIR/.claude.json"
            """.utf8).write(to: cli)
        try files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: cli.path(percentEncoded: false))
        let code = try #require(ChatApps.targets(home: home, environment: [:]).first { $0.label == "Claude Code, profile work" })
        #expect(code.configDir?.standardizedFileURL == dir.standardizedFileURL)
        let done = try ChatApps.connect(code, helper: helper, claude: cli)
        #expect(done.how == "cli" && done.backup != nil && ChatApps.state(of: code, helper: helper) == .connected)
        #expect(try String(contentsOf: log, encoding: .utf8).contains("\(dir.path(percentEncoded: false))|mcp add --scope user climbos-local -- \(helper)"))
        // The CLI fails: the file is written instead, and the climbos.app connector still stays.
        try files.removeItem(at: dir.appending(path: ".claude.json"))
        try Data(#"{"mcpServers":{"climbos":{"type":"http","url":"https://climbos.app/api/mcp"}}}"#.utf8).write(to: dir.appending(path: ".claude.json"))
        try Data().write(to: home.appending(path: "fail"))
        let fallback = try ChatApps.connect(code, helper: helper, claude: cli)
        let servers = (try JSONSerialization.jsonObject(with: Data(contentsOf: dir.appending(path: ".claude.json"))) as? [String: Any])?["mcpServers"] as? [String: Any]
        #expect(fallback.how == "file" && servers?["climbos"] != nil && ChatApps.state(of: code, helper: helper) == .connected)
    }

    /// "Open Claude" opens the launcher of the profile that has climbOS, and climbOS can tell which Claude is running.
    @Test func theRightClaudeOpens() throws {
        let home = try temporary(), files = FileManager.default, support = home.appending(path: "Library/Application Support")
        for (name, id, folder) in [("Claude — UpMerch", "AAAA-1", "claude-upmerch"), ("Claude — Personal", "BBBB-2", "claude-personal")] {
            let app = home.appending(path: "Applications/RepliClaude/\(name).app/Contents")
            try files.createDirectory(at: app, withIntermediateDirectories: true)
            try (["CFBundleDisplayName": name, "RCEnvironmentID": id] as NSDictionary).write(to: app.appending(path: "Info.plist"))
            let env = support.appending(path: "RepliClaude/Environments/\(id)")
            try files.createDirectory(at: env, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: ["storage": ["adoptedClaudeDataPath": support.appending(path: "ClaudeProfiles/\(folder)").path(percentEncoded: false)]]).write(to: env.appending(path: "manifest.json"))
        }
        let all = ChatOpeners.list("Claude Desktop", home: home, claude: URL(filePath: "/Applications/Claude.app"))
        #expect(all.map(\.name) == ["Claude", "Claude — Personal", "Claude — UpMerch"])
        #expect(ChatOpeners.best(all, connected: [support.appending(path: "ClaudeProfiles/claude-upmerch", directoryHint: .isDirectory)]).map(\.name) == ["Claude — UpMerch"])
        #expect(ChatOpeners.best(all, connected: []).count == 3)  // none connected: the person picks
        let running = ChatOpeners.runningClaude(home: home, commands: [
            "/Applications/Claude.app/Contents/MacOS/Claude --user-data-dir=\(support.path(percentEncoded: false))/ClaudeProfiles/claude-upmerch --foo",
            "/Applications/Claude.app/Contents/Frameworks/Claude Helper (Renderer).app/Contents/MacOS/Claude Helper (Renderer) --type=renderer --user-data-dir=/x",
            "/Applications/Claude.app/Contents/MacOS/Claude",
        ])
        #expect(running == [support.appending(path: "ClaudeProfiles/claude-upmerch", directoryHint: .isDirectory).standardizedFileURL.path(percentEncoded: false),
                            support.appending(path: "Claude", directoryHint: .isDirectory).standardizedFileURL.path(percentEncoded: false)])
    }

    @Test func theHelperSendsErrorsOnlyWhenThisBuildHasASentryAddress() {
        #expect(Player.errorsEnvironment(dsn: nil, version: "1.7.1").isEmpty)
        #expect(Player.errorsEnvironment(dsn: " ", version: "1.7.1").isEmpty)
        #expect(Player.errorsEnvironment(dsn: "https://key@o1.ingest.us.sentry.io/2", version: "1.7.1")
            == ["SENTRY_DSN": "https://key@o1.ingest.us.sentry.io/2", "CLIMBOS_ENV": "production", "CLIMBOS_RELEASE": "1.7.1"])
        // Only a Release build may carry a Sentry address (Shared.xcconfig), so a development build's helper sends nothing.
        #if DEBUG
        let own = Bundle.main.infoDictionary?["ClimbOSErrorsDSN"] as? String
        #expect(own == "")
        #expect(Player.errorsEnvironment(dsn: own, version: AboutView.version).isEmpty)
        #endif
    }

    @Test func theHelperCheckFindsWhatItOffers() throws {
        let helper = Bundle.main.bundleURL.appending(path: "Contents/Helpers/climbos-mcp").path(percentEncoded: false)
        let (_, tools) = try ChatCheck.run(helper).get()
        #expect(tools.contains("next_job") && tools.contains("check_connection"))
        #expect((try? ChatCheck.run("/nowhere/climbos-mcp").get()) == nil)
    }

    @Test func socketCarriesLargeMessages() async throws {
        let path = URL.temporaryDirectory.appending(path: "\(UUID().uuidString.prefix(6)).sock").path(percentEncoded: false)
        defer { unlink(path) }
        try LocalSocket.listen(path) { Data($0.dropLast().reversed()) }
        let big = Data(repeating: 65, count: 3_000_000)
        async let a = LocalSocket.ask(path, big), b = LocalSocket.ask(path, Data("abc".utf8))
        #expect(try await a.count == big.count + 1)
        #expect(try await String(decoding: b, as: UTF8.self) == "cba\n")
    }

    @Test func aSavedSignInHasTheShapeTheTestBrowserReads() async throws {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: c)
        await c.websiteDataStore.httpCookieStore.setCookie(HTTPCookie(properties: [.name: "sid", .value: "1", .domain: "example.com", .path: "/", .secure: "TRUE"])!)
        let state = try JSONDecoder().decode(JSONValue.self, from: Data(#require(await SignInWindow.state(of: view)).utf8)), cookie = try #require(state["cookies"]?.array?.first)
        #expect(cookie["name"]?.string == "sid" && cookie["expires"]?.int == -1 && cookie["secure"]?.bool == true && cookie["sameSite"]?.string == "None")
    }

    /// Quitting closes the page and everything it holds, so a second page with the same choices stands for the next launch.
    @Test func lightOrDarkAndOtherSmallChoicesAreBackAfterQuitting() async throws {
        let suite = "climbos-test-\(UUID().uuidString)", defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        func launch() async throws -> (view: WKWebView, choices: Choices) {
            let c = WKWebViewConfiguration(), choices = Choices(defaults: defaults)
            c.websiteDataStore = .nonPersistent()
            choices.follow(c)
            let view = WKWebView(frame: .zero, configuration: c)
            await choices.restore(to: c.websiteDataStore.httpCookieStore)
            view.loadHTMLString("<p>climbOS", baseURL: Site.address)
            let ready = "complete" + Site.address.absoluteString.trimmingSuffix("/")
            for _ in 0..<100 {
                let now = try await view.evaluateJavaScript("document.readyState + location.origin") as? String
                if now == ready { break }
                try await Task.sleep(for: .milliseconds(50))
            }
            return (view, choices)
        }
        func kept(_ until: @escaping () -> Bool) async throws { for _ in 0..<60 where !until() { try await Task.sleep(for: .milliseconds(50)) }; #expect(until()) }
        let first = try await launch()
        _ = try await first.view.evaluateJavaScript("document.cookie = 'theme=dark; path=/; max-age=31536000; samesite=lax'; localStorage.setItem('climbos.sidebarWidth', '300'); localStorage.setItem('climbos.gone', '1'); localStorage.removeItem('climbos.gone'); localStorage.setItem('other', 'private'); 0")
        try await kept { first.choices.theme == "dark" && first.choices.items["climbos.sidebarWidth"] == "300" }
        #expect(first.choices.items == ["climbos.sidebarWidth": "300"])

        let second = try await launch()
        #expect(await second.view.configuration.websiteDataStore.httpCookieStore.allCookies().contains { $0.name == "theme" && $0.value == "dark" && $0.path == "/" })
        #expect(try await second.view.evaluateJavaScript("localStorage.getItem('climbos.sidebarWidth') + '/' + localStorage.getItem('other') + '/' + /theme=dark/.test(document.cookie)") as? String == "300/null/true")
        // One that is taken away stays away on the next page, too.
        _ = try await second.view.evaluateJavaScript("localStorage.removeItem('climbos.sidebarWidth'); 0")
        try await kept { second.choices.items.isEmpty }
        second.view.loadHTMLString("<p>Again", baseURL: Site.address)
        for _ in 0..<60 {
            let now = try await second.view.evaluateJavaScript("document.body?.innerText ?? ''") as? String
            if now == "Again" { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(try await second.view.evaluateJavaScript("String(localStorage.getItem('climbos.sidebarWidth'))") as? String == "null")
    }

    @Test func onlySmallChoicesOfClimbOSAreKept() throws {
        let suite = "climbos-test-\(UUID().uuidString)", defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let choices = Choices(defaults: defaults)
        for (name, value) in [("token", "secret"), ("climbos.long", String(repeating: "x", count: 5000)), ("__Host-climbos", "secret")] { choices.keep(name, value) }
        #expect(choices.items.isEmpty)
        for n in 0..<200 { choices.keep("climbos.\(n)", "1") }
        #expect(choices.items.count == Choices.most)
        choices.keepTheme("<script>"); #expect(choices.theme == nil)
        choices.keepTheme("light"); #expect(Choices(defaults: defaults).theme == "light")
        // A choice can't end the script that puts it back.
        choices.keep("climbos.0", "</script>'\"\u{2028}"); #expect(!choices.script.contains("</script>"))
    }

    @Test func theSessionCookieStaysOutOfReachOfScripts() throws {
        let cookie = try #require(Session.cookie("secret", .now + 1000))
        #expect(cookie.isHTTPOnly && cookie.isSecure && cookie.name == "__Host-climbos" && cookie.path == "/")
    }

    @Test func aMacKeepsTheNameItMadeUpForItselfAndTwoMacsDiffer() throws {
        let one = try #require(UserDefaults(suiteName: "climbos-test-\(UUID().uuidString)")), two = try #require(UserDefaults(suiteName: "climbos-test-\(UUID().uuidString)"))
        let name = Player.mac(in: one)
        #expect(UUID(uuidString: name) != nil)
        #expect(Player.mac(in: one) == name && Player.mac(in: two) != name)
    }

    @Test @MainActor func aCopyThatNoHelperHoldsIsGone() async { #expect(await Player().copy(["do": "look", "copy": "x"])["problem"]?.string?.contains("Save the website again") == true) }
    @Test @MainActor func aPlayerWithoutItsHelperSavesNoWebsite() async { #expect(await Player(folder: URL(filePath: "/nowhere")).copy(["do": "begin", "url": "https://example.com"])["problem"]?.string != nil) }
    @Test @MainActor func aPlayerThatPlaysNothingSaysSo() { #expect(Player().playing == nil) }

    @Test func theHelperAnswersAndAFailedStartIsSaid() async throws {
        let player = Player()
        let nothing = await player.chat("next", [:])
        #expect(nothing["isError"]?.bool == true)
        let broken = Player(folder: URL(filePath: "/nowhere"))
        await #expect(throws: (any Error).self) { try await broken.play(server: URL(string: "https://example.com")!, gateway: URL(string: "https://example.com")!, test: [:], signIn: nil) }
    }
}

private extension String {
    func trimmingSuffix(_ s: String) -> String { hasSuffix(s) ? String(dropLast(s.count)) : self }
}
