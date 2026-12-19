import Foundation

/// Whoever answers for the visitors and the analyst: Claude through climbOS, or a chat app such as ChatGPT.
public protocol Brain: Sendable {
    func send(model: ClaudeModel, system: [JSONValue], messages: [JSONValue], tools: [JSONValue], schema: JSONValue?,
              effort: String, maxTokens: Int) async throws -> ClaudeReply
    /// The same brain, with its calls counted for this test.
    func paid(by run: UUID, pastLimit: Bool) -> any Brain
}
extension Brain { public func paid(by run: UUID, pastLimit: Bool) -> any Brain { self } }
extension ClaudeClient: Brain {
    public func paid(by run: UUID, pastLimit: Bool) -> any Brain { var c = self; c.run = run; c.pastLimit = pastLimit; return c }
}

extension ClaudeModel {
    private static let chatPrefix = "chat/"
    /// A chat app plays the visitors on its own plan, so climbOS counts no cost.
    public static func chat(_ app: String) -> ClaudeModel {
        ClaudeModel(id: chatPrefix + app, title: app, input: 0, output: 0, cacheRead: 0)
    }
    static func chatApp(_ id: String) -> String? { id.hasPrefix(chatPrefix) ? String(id.dropFirst(chatPrefix.count)) : nil }
}
extension TestSetup {
    /// The chat app that plays the visitors, or nil when the Claude API does.
    public var chatApp: String? { ClaudeModel.chatApp(visitorModel) }
}

/// Holds each question until a chat app answers it over MCP. The run's rules stay in the engine: this only swaps who replies.
@MainActor
public final class ChatBrain: Brain {
    public struct Question: Sendable, Equatable {
        public let number: Int
        public let text: String
        public let images: [Data]
        /// Set when the reply is a JSON object rather than a visitor's action.
        let schema: JSONValue?
    }
    public struct Wrong: LocalizedError { let text: String; public var errorDescription: String? { text } }

    public private(set) var question: Question?
    private var reply: ClaudeReply?
    private var isAsking = false
    private var count = 0
    private let idleLimit: Duration

    public init(idleLimit: Duration = .seconds(900)) { self.idleLimit = idleLimit }

    public func send(model: ClaudeModel, system: [JSONValue], messages: [JSONValue], tools: [JSONValue], schema: JSONValue?,
                     effort: String, maxTokens: Int) async throws -> ClaudeReply {
        while isAsking { try await Task.sleep(for: .milliseconds(30)) }
        isAsking = true
        defer { isAsking = false; question = nil; reply = nil }
        count += 1
        question = Self.question(count, system: system, messages: messages, schema: schema)
        let deadline = ContinuousClock.now + idleLimit
        while true {
            if var reply { reply.model = model.id; return reply }
            guard .now < deadline else { throw ClaudeError.chatStopped }
            try await Task.sleep(for: .milliseconds(30))
        }
    }

    /// The chat app already has the earlier messages, so only the newest one is passed on. A new conversation starts with its rules.
    private static func question(_ n: Int, system: [JSONValue], messages: [JSONValue], schema: JSONValue?) -> Question {
        var text: [String] = [], images: [Data] = []
        func read(_ v: JSONValue?) {
            if let s = v?.string { text.append(s) }
            for block in v?.array ?? [] {
                switch block["type"]?.string {
                case "text": if let s = block["text"]?.string { text.append(s) }
                case "image": if let d = block["source"]?["data"]?.string.flatMap({ Data(base64Encoded: $0) }) { images.append(d) }
                case "tool_result": read(block["content"])
                default: break
                }
            }
        }
        if messages.count == 1 {
            text.append(schema == nil ? "A NEW VISITOR ARRIVES. Become this person and set aside everything earlier visitors saw, said or thought."
                                      : "THE VISITORS ARE NOT NEEDED FOR THIS ONE. Answer as the researcher.")
            read(.array(system))
        }
        read(messages.last?["content"])
        if let schema {
            let e = JSONEncoder(); e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            text.append("Call the answer tool with question \(n), and answer set to a JSON object that follows this schema:\n" + String(decoding: (try? e.encode(schema)) ?? Data(), as: UTF8.self))
        } else {
            text.append("This is question \(n).")
        }
        return Question(number: n, text: text.joined(separator: "\n\n"), images: images, schema: schema)
    }

    /// Takes an answer, or explains what is wrong with it so the chat app can try again.
    public func answer(tool: String, arguments: JSONValue) throws {
        guard let q = question else { throw Wrong(text: "No question is open. Call next.") }
        guard arguments["question"]?.int == q.number else { throw Wrong(text: "That isn’t the open question. Call next to see question \(q.number).") }
        let content: JSONValue, stop: String
        if let schema = q.schema {
            guard tool == "answer" else { throw Wrong(text: "Question \(q.number) needs the answer tool.") }
            var value = arguments["answer"] ?? .null
            if let s = value.string, let parsed = try? JSONDecoder().decode(JSONValue.self, from: Data(s.utf8)) { value = parsed }
            if let p = Schema.problem(value, schema, "answer") { throw Wrong(text: p) }
            content = ["type": "text", "text": .string(String(decoding: try JSONEncoder().encode(value), as: UTF8.self))]
            stop = "end_turn"
        } else {
            guard let definition = [VisitorPrompt.act, VisitorPrompt.interview].first(where: { $0["name"]?.string == tool }),
                  case .object(var input) = arguments else { throw Wrong(text: "Question \(q.number) needs the act tool, or interview when the visit is over.") }
            input["question"] = nil
            if tool == "act" { input.merge(Self.actDefaults) { given, _ in given } }
            if let p = Schema.problem(.object(input), definition["input_schema"]!, tool) { throw Wrong(text: p) }
            content = ["type": "tool_use", "id": .string("chat_\(q.number)"), "name": .string(tool), "input": .object(input)]
            stop = "tool_use"
        }
        question = nil
        reply = ClaudeReply(content: [content], stopReason: stop, usage: Usage(), model: "")
    }
    static let actDefaults: [String: JSONValue] = ["issue": "", "target": "", "x": 0, "y": 0, "text": "", "count": 1, "leave_reason": .string(LeaveReason.notLeaving.rawValue)]
}

extension Schema {
    /// Checks a value against the small part of JSON Schema that climbOS uses. Returns what is wrong, or nil.
    static func problem(_ v: JSONValue, _ schema: JSONValue, _ path: String) -> String? {
        if let allowed = schema["enum"]?.array, !allowed.contains(v) {
            return "\(path) must be one of: " + allowed.map { $0.string ?? $0.int.map(String.init) ?? "" }.joined(separator: ", ") + "."
        }
        switch schema["type"]?.string {
        case "object":
            guard case .object(let o) = v else { return "\(path) must be an object." }
            for key in schema["required"]?.array?.compactMap(\.string) ?? [] where o[key] == nil { return "\(path).\(key) is missing." }
            guard case .object(let properties)? = schema["properties"] else { break }
            for (key, s) in properties { if let value = o[key], let p = problem(value, s, "\(path).\(key)") { return p } }
        case "array":
            guard let a = v.array else { return "\(path) must be a list." }
            if let items = schema["items"] { for (i, x) in a.enumerated() { if let p = problem(x, items, "\(path)[\(i)]") { return p } } }
        case "string": if v.string == nil { return "\(path) must be text." }
        case "integer": if v.int == nil { return "\(path) must be a whole number." }
        case "boolean": if v.bool == nil { return "\(path) must be true or false." }
        default: break
        }
        return nil
    }
}
