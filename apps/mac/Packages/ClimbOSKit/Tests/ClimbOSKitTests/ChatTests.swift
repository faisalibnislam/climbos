import Foundation
import Testing
@testable import ClimbOSKit

@MainActor struct ChatTests {
    private let act: [String: JSONValue] = ["comment": "Fine", "mood": "neutral", "action": "leave", "leave_reason": "satisfied"]

    private func question(_ brain: ChatBrain) async throws -> ChatBrain.Question {
        while brain.question == nil { try await Task.sleep(for: .milliseconds(5)) }
        return brain.question!
    }
    private func ask(_ brain: ChatBrain, schema: JSONValue? = nil, messages: [JSONValue] = [["role": "user", "content": "Look"]]) -> Task<ClaudeReply, Error> {
        Task { try await brain.send(model: .chat("ChatGPT"), system: [["type": "text", "text": "RULES"]], messages: messages, tools: [], schema: schema, effort: "low", maxTokens: 1) }
    }

    @Test func wrongAnswersAreExplainedAndCanBeTriedAgain() async throws {
        let brain = ChatBrain(), sent = ask(brain), q = try await question(brain)
        #expect(q.text.contains("RULES") && q.text.contains("A NEW VISITOR ARRIVES"))
        func reject(_ change: [String: JSONValue], _ words: String) {
            let e = #expect(throws: ChatBrain.Wrong.self) { try brain.answer(tool: "act", arguments: .object(act.merging(change) { $1 })) }
            #expect(e?.text.contains(words) == true)
        }
        reject(["question": 7], "isn’t the open question")
        reject(["question": 1, "mood": "ecstatic"], "act.mood must be one of")
        reject(["question": 1, "x": "left"], "whole number")
        try brain.answer(tool: "act", arguments: .object(act.merging(["question": 1]) { $1 }))
        #expect(brain.question == nil)
        let reply = try await sent.value
        #expect(reply.toolUses.first?.name == "act" && reply.toolUses.first?.input["question"] == nil && reply.usage.cost(.named(reply.model)) == 0)
        #expect(throws: ChatBrain.Wrong.self) { try brain.answer(tool: "act", arguments: .object(act.merging(["question": 1]) { $1 })) }
    }

    @Test func laterQuestionsCarryOnlyWhatIsNew() async throws {
        let brain = ChatBrain()
        let sent = ask(brain, messages: [["role": "user", "content": "OLD"], ["role": "assistant", "content": "x"],
                                         ["role": "user", "content": [["type": "tool_result", "content": [["type": "text", "text": "NEW"], ["type": "image", "source": ["data": "AAAA"]]]]]]])
        let q = try await question(brain)
        #expect(q.text.contains("NEW") && !q.text.contains("OLD") && !q.text.contains("RULES") && q.images.count == 1)
        sent.cancel()
        await #expect(throws: CancellationError.self) { try await sent.value }
        #expect(brain.question == nil)
    }

    @Test func researcherAnswersFollowTheirSchema() async throws {
        let brain = ChatBrain(), sent = ask(brain, schema: Schema.object(["name": Schema.string("Name")])); _ = try await question(brain)
        #expect(throws: ChatBrain.Wrong.self) { try brain.answer(tool: "answer", arguments: ["question": 1, "answer": [:]]) }
        try brain.answer(tool: "answer", arguments: ["question": 1, "answer": "{\"name\":\"Pots\"}"])
        #expect(try await sent.value.text == #"{"name":"Pots"}"#)
    }

    @Test func aQuietChatEndsTheTest() async throws {
        let brain = ChatBrain(idleLimit: .milliseconds(50))
        await #expect(throws: ClaudeError.chatStopped) { try await ask(brain).value }
        #expect(ClaudeError.chatStopped.stopsRun && ClaudeModel.named("chat/ChatGPT").title == "ChatGPT")
    }

    @Test func theProtocol() async throws {
        let server = MCPServer(version: "1.0.0") { app, tool, _ in MCPServer.result("\(app) \(tool)", images: [Data([1])]) }
        func send(_ s: String) async throws -> JSONValue? { try await server.handle(Data(s.utf8)).map { try JSONDecoder().decode(JSONValue.self, from: $0) } }
        let hello = try await send(#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"codex-mcp-client"}}}"#)
        #expect(hello?["result"]?["protocolVersion"] == "2025-06-18" && hello?["id"] == 0)
        #expect(try await send(#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#) == nil)
        let tools = try await send(#"{"jsonrpc":"2.0","id":"a","method":"tools/list"}"#)?["result"]?["tools"]?.array
        #expect(tools?.compactMap { $0["name"]?.string } == ["start_test", "next", "act", "interview", "answer", "stop_test"])
        let call = try await send(#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"next"}}"#)?["result"]
        #expect(call?["content"]?.array?.first?["text"] == "ChatGPT next" && call?["content"]?.array?.last?["mimeType"] == "image/jpeg")
        #expect(try await send(#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"rm"}}"#)?["error"]?["code"] == -32602)
        #expect(try await send(#"{"jsonrpc":"2.0","id":4,"method":"prompts/list"}"#)?["error"]?["code"] == -32601)
        #expect(MCPServer.appName("claude-ai") == "Claude" && MCPServer.appName("Zed") == "Zed")
    }

    @Test func theSocketCarriesLargeMessages() async throws {
        let path = "/tmp/climbos-test-\(getpid()).sock"
        defer { unlink(path) }
        try LocalSocket.listen(path) { Data($0.dropLast().reversed()) }
        let big = Data((0..<900_000).map { UInt8(65 + $0 % 20) })
        async let a = LocalSocket.ask(path, big), b = LocalSocket.ask(path, Data("abc".utf8))
        #expect(try await a.dropLast() == Data(big.reversed()))
        #expect(try await b.dropLast() == Data("cba".utf8))
    }

    /// A whole test played by a stand-in chat that sees only what the tools return.
    @Test func aChatPlaysAWholeTest() async throws {
        let site = try await TestServer { Site.respond($0) }
        let store = RunStore(folder: FileManager.default.temporaryDirectory.appending(path: "chat-\(UUID().uuidString)"))
        let brain = ChatBrain()
        let me = ClaudeModel.chat("ChatGPT").id
        let e = RunEngine(setup: TestSetup(url: site.base, devices: .desktop, personas: Array(PersonaLibrary.builtIn.prefix(1)), visitorModel: me, reportModel: me, parallelVisitors: 1), client: brain, store: store)
        e.start()
        var pictures = 0, moves = 0
        while e.stage != .done {
            guard let q = brain.question else { try await Task.sleep(for: .milliseconds(10)); continue }
            pictures += q.images.count
            let n = JSONValue.int(q.number)
            if q.text.contains("You describe websites") {
                try brain.answer(tool: "answer", arguments: ["question": n, "answer": ["name": "Pots", "purpose": "Sells pots", "audience": "Gardeners", "features": [["name": "Shop", "primary": true]]]])
            } else if q.schema != nil {
                try brain.answer(tool: "answer", arguments: ["question": n, "answer": ["headline": "Clear page", "summary": "Fine.", "understood": ["V01"], "features": [["feature": "Shop", "visitors": ["V01"]]],
                                                                                          "findings": [], "strengths": [], "group_notes": [], "earlier": [], "check_with_people": []]])
            } else if q.text.contains("The visit is over") {
                try brain.answer(tool: "interview", arguments: ["question": n, "worst": "None", "best": "Short", "purpose": "Pots", "could_do": ["Shop"], "clarity": 4, "ease": 4, "trust": 3, "trust_reason": "None", "would_return": 3,
                                                                "intent": "maybe_later", "task_outcome": "not_applicable", "confusing_words": [], "one_change": "None"])
            } else {
                moves += 1
                try brain.answer(tool: "act", arguments: ["question": n, "comment": "Pots", "mood": "neutral", "action": moves == 1 ? "scroll_down" : "leave", "leave_reason": moves == 1 ? "not_leaving" : "satisfied"])
            }
        }
        #expect(e.run.status == .finished && e.run.completed.count == 1 && e.run.spent == 0, "\(e.run.failure ?? "") \(e.run.visits[0].status)")
        #expect(pictures >= 4 && moves == 2 && e.run.analysis?.headline == "Clear page")
        #expect(try ReportHTML(run: e.run, previous: nil, store: store, forPDF: false).html().contains("played by ChatGPT"))
    }
}
