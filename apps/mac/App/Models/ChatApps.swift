import Foundation
import ClimbOSKit

enum ChatApps {
    static var helper: URL { Bundle.main.bundleURL.appending(path: "Contents/Helpers/climbos-mcp") }
    static var claudeConfiguration: String {
        let e = JSONEncoder(); e.outputFormatting = [.prettyPrinted, .withoutEscapingSlashes]
        let text = (try? e.encode(["mcpServers": ["climbos": ["command": helper.path(percentEncoded: false)]]])) ?? Data()
        return String(decoding: text, as: UTF8.self)
    }
}

/// Tests that ChatGPT or Claude Desktop starts and plays. The engine, its safety rules and the report are the same as for the API.
extension AppModel {
    func listenForChatApps() {
        guard let path = LocalSocket.path else { return }
        do {
            try LocalSocket.listen(path) { [weak self] request in
                let m = (try? JSONDecoder().decode(JSONValue.self, from: request)) ?? .null
                let reply = await self?.chatCall(app: m["app"]?.string ?? "Chat app", tool: m["tool"]?.string ?? "", arguments: m["arguments"] ?? [:])
                return (try? JSONEncoder().encode(reply ?? .null)) ?? Data()
            }
        } catch { problem = "Chat apps can’t connect: \(error.localizedDescription)" }
    }

    /// `wait` stays under a chat app's own time limit for one tool call, which can be 60 seconds.
    func chatCall(app: String, tool: String, arguments: JSONValue, wait: Duration = .seconds(40)) async -> JSONValue {
        do {
            switch tool {
            case "ping": return MCPServer.result("ready")
            case _ where sync == nil: throw Problem("Sign in to climbOS first. Open climbOS on this Mac and sign in, then try again.")
            case "start_test": try startChatTest(app: app, arguments)
            case "next": guard chatRun != nil else { throw Problem("No test is running. Call start_test.") }
            case "stop_test":
                guard let engine, engine.run.id == chatRun else { throw Problem("No test started by a chat app is running.") }
                engine.cancel()
                await engine.wait()
                return MCPServer.result("The test was stopped. Finished visits are kept in climbOS.")
            default:
                guard let chat else { throw Problem("No test is running. Call start_test.") }
                try chat.answer(tool: tool, arguments: arguments)
            }
            return await nextForChat(wait)
        } catch { return MCPServer.result(error.localizedDescription, isError: true) }
    }

    private func startChatTest(app: String, _ a: JSONValue) throws {
        guard !isRunning, !isStarting else {
            throw Problem(engine?.run.id == chatRun && chatRun != nil ? "A test is already running. Call next to go on with it." : "climbOS is busy with another test. Wait for it to finish.")
        }
        guard let url = TestSetup.url(from: a["url"]?.string ?? "") else { throw Problem("That isn’t a web address.") }
        let mode = TestMode(rawValue: a["mode"]?.string ?? "") ?? .blind
        let task = (a["task"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if mode == .task, task.isEmpty { throw Problem("The task mode needs a task.") }
        var set = VisitorSet.builtIn
        if let name = a["visitor_set"]?.string, !name.isEmpty {
            guard let match = sets.first(where: { $0.name.localizedCaseInsensitiveCompare(name) == .orderedSame }) else {
                throw Problem("There is no visitor set with that name. The sets are: \(sets.map(\.name).joined(separator: "; ")).")
            }
            set = match
        } else if let edited = sets.first(where: { $0.id == VisitorSet.builtInID }) { set = edited }
        let model = ClaudeModel.chat(app).id
        let setup = TestSetup(url: url, mode: mode, task: mode == .task ? task : "", devices: DeviceChoice(rawValue: a["devices"]?.string ?? "") ?? .mixed,
                              personas: Array(set.people.prefix(min(10, max(1, a["visitors"]?.int ?? 3)))), visitorModel: model, reportModel: model, parallelVisitors: 1)
        let brain = ChatBrain()
        let engine = RunEngine(setup: setup, client: brain, store: store, previous: latestReport(for: url))
        chat = brain
        chatRun = engine.run.id
        begin(engine, source: "chat")
    }

    private func nextForChat(_ wait: Duration) async -> JSONValue {
        let deadline = ContinuousClock.now + wait
        while .now < deadline {
            guard let id = chatRun, let engine, engine.run.id == id, engine.stage != .done else { return chatSummary() }
            if let q = chat?.question, engine.pause == nil {
                let visitor = engine.stage == .visiting ? engine.run.visits.first { [.browsing, .interview].contains($0.status) } : nil
                let place = visitor.map { v in "Visitor \((engine.run.visits.firstIndex { $0.id == v.id } ?? 0) + 1) of \(engine.run.visits.count).\n\n" } ?? ""
                return MCPServer.result(place + q.text, images: q.images)
            }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return MCPServer.result(engine?.pause != nil ? "The person paused the test in climbOS. Call next to keep waiting." : "climbOS is still working. Call next.")
    }

    private func chatSummary() -> JSONValue {
        guard let run = chatRun.flatMap({ run($0) }) else { return MCPServer.result("The test is no longer in climbOS.", isError: true) }
        chat = nil
        guard let a = run.analysis else {
            return MCPServer.result("The test ended without a report. " + (run.failure ?? "It was stopped in climbOS."), isError: true)
        }
        var out = ["THE TEST IS FINISHED. Tell the person the result in a few plain sentences. The full report, with every step, is open in climbOS.",
                   "Website: \(run.setup.url.absoluteString)", "From \(run.completed.count) simulated visitor\(run.completed.count == 1 ? "" : "s")", a.headline, a.summary]
        if let card = Scorecard(run) {
            out.append("Grade: \(card.letter) (\(Int(card.overall.rounded())) of 100). " + card.scores.map { "\($0.title) \($0.letter)" }.joined(separator: ", "))
        }
        out += a.findings.prefix(8).map { "- \($0.title) (\($0.severity.rawValue)). \($0.recommendation)" }
        out.append("Simulated visitors point to problems. They don’t predict sales, and a few visitors can’t show how common a problem is.")
        return MCPServer.result(out.joined(separator: "\n"))
    }
}
