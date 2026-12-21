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

    @Test func onlyTheAppsOwnPagesOpenInTheWindow() {
        let base = URL(string: "https://climbos.app")!
        func at(_ s: String) -> Site.Place { Site.place(URL(string: s)!, base: base) }
        #expect(at("https://climbos.app/app/tests/1") == .here && at("https://climbos.app/sign-in?next=/app") == .here)
        #expect(at("https://climbos.app/") == .signIn)
        #expect(at("https://climbos.app/auth/google?next=/app") == .google && at("https://climbos.app/auth/google/finish?ticket=x") == .here)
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
        let backup = try #require(try ChatApps.connect(desktop, helper: helper))
        #expect(try Data(contentsOf: backup) == Data(#"{"mcpServers":{"other":{"command":"/bin/echo"}},"theme":"dark"}"#.utf8))
        let read = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any], servers = read?["mcpServers"] as? [String: Any]
        #expect(read?["theme"] as? String == "dark" && servers?["other"] != nil && servers?["climbos"] == nil)
        #expect((servers?["climbos-local"] as? [String: Any])?["command"] as? String == helper)
        #expect(ChatApps.state(of: desktop, helper: helper) == .connected && ChatApps.state(of: desktop, helper: "/elsewhere") == .outdated)
        #expect(try ChatApps.connect(desktop, helper: helper) == nil)  // nothing to change, so no copy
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

    @Test func theSessionCookieStaysOutOfReachOfScripts() throws {
        let cookie = try #require(Session.cookie("secret", .now + 1000))
        #expect(cookie.isHTTPOnly && cookie.isSecure && cookie.name == "__Host-climbos" && cookie.path == "/")
    }

    @Test func theHelperAnswersAndAFailedStartIsSaid() async throws {
        let player = Player()
        let nothing = await player.chat("next", [:])
        #expect(nothing["isError"]?.bool == true)
        let broken = Player(folder: URL(filePath: "/nowhere"))
        await #expect(throws: (any Error).self) { try await broken.play(server: URL(string: "https://example.com")!, gateway: URL(string: "https://example.com")!, test: [:], signIn: nil) }
    }
}
