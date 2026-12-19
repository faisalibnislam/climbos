import Foundation

public struct ClaudeModel: Sendable, Identifiable, Hashable {
    public let id: String
    public let title: String
    /// Dollars per million tokens, before climbOS's share.
    public let input: Double, output: Double, cacheRead: Double
    /// For whoever chooses: what it is good at here, and how quick it is.
    public var note = "", speed = ""

    public static let fable = ClaudeModel(id: "claude-fable-5-2", title: "Claude Fable 5.2", input: 8, output: 40, cacheRead: 0.2, note: "The strongest reasoning. Worth trying for reports on complicated products.", speed: "Moderate")
    public static let opus = ClaudeModel(id: "claude-opus-5-5", title: "Claude Opus 5.5", input: 4, output: 20, cacheRead: 0.2, note: "Notices the most for its price. A safe choice for visitors and reports.", speed: "Moderate")
    public static let sonnet = ClaudeModel(id: "claude-sonnet-5-5", title: "Claude Sonnet 5.5", input: 2, output: 10, cacheRead: 0.1, note: "Half the price of Opus and quicker. Good for preparing tests, and for visitors on simple sites.", speed: "Fast")
    public static let haiku = ClaudeModel(id: "claude-haiku-5-5", title: "Claude Haiku 5.5", input: 0.1, output: 0.5, cacheRead: 0.01, note: "By far the cheapest. Good for writing visitors. As a visitor it misses more. Costs five times as much when one request passes 100,000 tokens.", speed: "Fastest")
    public static let all = [fable, opus, sonnet, haiku]
    /// An unknown model (such as a fallback) is priced as Opus, so the spend meter errs high.
    public static func named(_ id: String) -> ClaudeModel { all.first { $0.id == id } ?? chatApp(id).map(chat) ?? opus }

    /// A planning figure per visitor, from about 12 steps each. Real visits vary a lot.
    public var estimatePerVisitor: Double {
        // New tokens per step (picture and text), history re-read from the cache, and the reply.
        let steps = 12.0, fresh = 2_000.0, reply = 450.0
        let history = fresh * steps * (steps - 1) / 2
        return (steps * fresh * input * 1.25 + history * cacheRead + steps * reply * output) / 1_000_000
    }
}

/// The four jobs Claude does. Each can have its own model.
public enum ModelJob: String, CaseIterable, Sendable, Identifiable {
    case people, prepare, visitors, report
    public var id: Self { self }
    public var title: String {
        switch self { case .people: "Create visitors"; case .prepare: "Prepare the test"; case .visitors: "Play the visitors"; case .report: "Write the report" }
    }
    public var note: String {
        switch self {
        case .people: "Writes a new set of people from a description of the audience."
        case .prepare: "Reads the website and gives every visitor a reason to come."
        case .visitors: "Looks at each page and decides every step. Most of the cost."
        case .report: "Reads all the visits, finds the problems and suggests fixes."
        }
    }
}
/// Which model does which job.
public struct ModelUse: Codable, Sendable, Equatable {
    public var people: String, prepare: String, visitors: String, report: String
    public init(people: String = ClaudeModel.haiku.id, prepare: String = ClaudeModel.sonnet.id, visitors: String = ClaudeModel.opus.id, report: String = ClaudeModel.opus.id) {
        self.people = people; self.prepare = prepare; self.visitors = visitors; self.report = report
    }
    public subscript(job: ModelJob) -> String {
        get { switch job { case .people: people; case .prepare: prepare; case .visitors: visitors; case .report: report } }
        set { switch job { case .people: people = newValue; case .prepare: prepare = newValue; case .visitors: visitors = newValue; case .report: report = newValue } }
    }
    /// Rough costs in dollars, before climbOS's share. Creating visitors happens outside a test and is for a set of ten.
    public func estimate(_ job: ModelJob, visitors n: Int) -> Double {
        let m = ClaudeModel.named(self[job]), n = Double(n)
        func cost(_ input: Double, _ output: Double) -> Double { (input * m.input + output * m.output) / 1_000_000 }
        return switch job {
        case .people: cost(2_000, 5_000)
        case .prepare: cost(12_000, 3_000)
        case .visitors: n * m.estimatePerVisitor
        case .report: cost(n * 2_500 + 8_000, 11_000)
        }
    }
    /// A whole test.
    public func estimate(visitors n: Int) -> Double { estimate(.prepare, visitors: n) + estimate(.visitors, visitors: n) + estimate(.report, visitors: n) }
}

public struct Usage: Sendable, Equatable {
    public var input = 0, output = 0, cacheRead = 0, cacheWrite = 0
    public init(input: Int = 0, output: Int = 0, cacheRead: Int = 0, cacheWrite: Int = 0) {
        self.input = input; self.output = output; self.cacheRead = cacheRead; self.cacheWrite = cacheWrite
    }
    public func cost(_ model: ClaudeModel) -> Double {
        // Claude Haiku 5.5 costs five times as much when the prompt passes 100,000 tokens.
        let times = model == .haiku && input + cacheRead + cacheWrite > 100_000 ? 5.0 : 1
        return times * (Double(input) * model.input + Double(output) * model.output + Double(cacheRead) * model.cacheRead
            + Double(cacheWrite) * model.input * 1.25) / 1_000_000
    }
}

public struct ClaudeReply: Sendable {
    public var content: [JSONValue]
    public var stopReason: String
    public var usage: Usage
    public var model: String
    /// What climbOS took from the credit for this call, and for the whole test so far, in dollars.
    public var charged: Double?
    public var total: Double?
    public var text: String { content.filter { $0["type"]?.string == "text" }.compactMap { $0["text"]?.string }.joined() }
    public var toolUses: [(id: String, name: String, input: JSONValue)] {
        content.compactMap {
            guard $0["type"]?.string == "tool_use", let id = $0["id"]?.string, let name = $0["name"]?.string else { return nil }
            return (id, name, $0["input"] ?? .object([:]))
        }
    }
}

public enum ClaudeError: LocalizedError, Equatable {
    case signedOut, offline, declined, cutOff, unreadable
    /// The team has no credit left, or the test reached its limit. The test waits for a person.
    case needsCredit, needsLimit
    /// climbOS or Claude is busy, in the service's words.
    case busy(String)
    /// A problem that every other visitor would have too.
    case stopped(String)
    case api(String)
    /// The chat app that played the visitors went quiet.
    case chatStopped

    public var errorDescription: String? {
        switch self {
        case .signedOut: "You’re signed out. Sign in to climbOS again."
        case .needsCredit: "The team is out of credit."
        case .needsLimit: "This test reached its spending limit."
        case .offline: "climbOS couldn’t be reached. Check your internet connection."
        case .chatStopped: "The chat app stopped answering, so the test ended."
        case .declined: "Claude declined this request."
        case .cutOff: "Claude’s answer was cut off."
        case .unreadable: "Claude’s answer couldn’t be read."
        case .busy(let message), .stopped(let message), .api(let message): message
        }
    }
    /// Errors that will hit every other visitor too, so the run should stop instead of failing them one by one.
    public var stopsRun: Bool {
        switch self {
        case .signedOut, .offline, .busy, .stopped, .chatStopped, .needsCredit: true
        default: false
        }
    }
}

/// Claude, by way of climbOS: the gateway checks who is asking, takes the credit and passes the answer on as it is written.
public struct ClaudeClient: Sendable {
    public var token: String
    public var team: String
    /// The test that pays. Writing visitors has none.
    public var run: UUID?
    /// The report may go past the test's limit: the owner chose to finish, and the visits are already paid for.
    public var pastLimit = false
    public var base: URL
    public var session: URLSession
    public var retryDelay: Double
    /// How often a request is sent before giving up on a busy service.
    public var attempts = 6

    public init(token: String, team: String, run: UUID? = nil, base: URL, session: URLSession? = nil, retryDelay: Double = 2) {
        self.token = token; self.team = team; self.run = run; self.base = base; self.retryDelay = retryDelay
        if let session { self.session = session } else {
            let c = URLSessionConfiguration.ephemeral
            c.timeoutIntervalForRequest = 300
            c.timeoutIntervalForResource = 1800
            self.session = URLSession(configuration: c)
        }
    }

    /// Sends one request, streaming the reply so long answers don't time out. Tries again when the service is busy.
    public func send(model: ClaudeModel, system: [JSONValue], messages: [JSONValue], tools: [JSONValue] = [], schema: JSONValue? = nil,
                     effort: String, maxTokens: Int) async throws -> ClaudeReply {
        let body: JSONValue = [
            "model": .string(model.id), "system": .array(system), "messages": .array(messages), "tools": .array(tools), "schema": schema ?? .null,
            "effort": .string(effort), "maxTokens": .int(maxTokens), "pastLimit": .bool(pastLimit),
        ]
        var r = URLRequest(url: base.appending(path: "v1/messages"))
        r.httpMethod = "POST"
        r.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        r.setValue(team, forHTTPHeaderField: "x-climbos-team")
        if let run { r.setValue(run.uuidString.lowercased(), forHTTPHeaderField: "x-climbos-run") }
        r.setValue("application/json", forHTTPHeaderField: "content-type")
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]  // a stable order keeps the prompt cache warm
        r.httpBody = try encoder.encode(body)

        var attempt = 0
        while true {
            do { return try await stream(r) } catch {
                try Task.checkCancellation()
                let failure: ClaudeError
                switch error {
                case let busy as Busy: failure = .busy(busy.message)
                case is URLError: failure = .offline
                default: throw error
                }
                attempt += 1
                guard attempt < attempts else { throw failure }
                try await Task.sleep(for: .seconds(min(retryDelay * pow(2, Double(attempt - 1)), 90) * Double.random(in: 1...1.2)))
            }
        }
    }

    private struct Busy: Error { var message = "climbOS had a problem. Try again in a minute." }

    /// The gateway's error codes. It has already tried Claude several times itself.
    private static func problem(_ error: JSONValue?) -> any Error {
        let message = error?["message"]?.string ?? "climbOS had a problem. Try again in a minute."
        return switch error?["code"]?.string {
        case "signed_out", "second_step": ClaudeError.signedOut
        case "credit": ClaudeError.needsCredit
        case "limit": ClaudeError.needsLimit
        case "key", "service", "claude_down", "suspended", "forbidden", "not_found": ClaudeError.stopped(message)
        case "claude", "invalid", "too_large": ClaudeError.api(message)
        default: Busy(message: message)
        }
    }

    private func stream(_ request: URLRequest) async throws -> ClaudeReply {
        let (bytes, response) = try await session.bytes(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            var data = Data()
            for try await b in bytes { data.append(b); if data.count > 100_000 { break } }
            throw Self.problem((try? JSONDecoder().decode(JSONValue.self, from: data))?["error"])
        }
        var reader = StreamReader(), charge: JSONValue?
        for try await line in bytes.lines where line.hasPrefix("data:") {
            let event = try JSONDecoder().decode(JSONValue.self, from: Data(line.dropFirst(5).utf8))
            switch event["type"]?.string {
            case "climbos_error": throw Self.problem(event)
            case "climbos_charge": charge = event
            default: try reader.read(event)
            }
        }
        guard reader.finished else { throw Busy() }  // the connection dropped part-way
        var reply = reader.reply
        reply.charged = charge?["charged"]?.double.map { $0 / 1_000_000 }
        reply.total = charge?["total"]?.double.map { $0 / 1_000_000 }
        return reply
    }
}

/// Puts the streamed pieces of a reply back together, block by block.
struct StreamReader {
    private var blocks: [Int: [String: JSONValue]] = [:]
    private var json: [Int: String] = [:]
    private var usage = Usage()
    private var stop = ""
    private var model = ""
    private(set) var finished = false

    var reply: ClaudeReply {
        ClaudeReply(content: blocks.keys.sorted().map { .object(blocks[$0]!) }, stopReason: stop, usage: usage, model: model)
    }

    private mutating func add(_ u: JSONValue?) {
        guard let u else { return }
        usage.input = u["input_tokens"]?.int ?? usage.input
        usage.output = u["output_tokens"]?.int ?? usage.output
        usage.cacheRead = u["cache_read_input_tokens"]?.int ?? usage.cacheRead
        usage.cacheWrite = u["cache_creation_input_tokens"]?.int ?? usage.cacheWrite
    }

    mutating func read(_ event: JSONValue) throws {
        let index = event["index"]?.int ?? 0
        switch event["type"]?.string {
        case "message_start":
            model = event["message"]?["model"]?.string ?? ""
            add(event["message"]?["usage"])
        case "content_block_start":
            if case .object(let o)? = event["content_block"] { blocks[index] = o }
        case "content_block_delta":
            let delta = event["delta"]
            func append(_ key: String) {
                blocks[index, default: [:]][key] = .string((blocks[index]?[key]?.string ?? "") + (delta?[key]?.string ?? ""))
            }
            switch delta?["type"]?.string {
            case "text_delta": append("text")
            case "thinking_delta": append("thinking")
            case "signature_delta": append("signature")
            case "input_json_delta": json[index, default: ""] += delta?["partial_json"]?.string ?? ""
            default: break
            }
        case "content_block_stop":
            if let text = json[index], !text.isEmpty {
                // Cut-off tool input isn't valid JSON; the caller sees the max_tokens stop reason instead.
                blocks[index]?["input"] = (try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))) ?? .object([:])
            }
        case "message_delta":
            stop = event["delta"]?["stop_reason"]?.string ?? stop
            add(event["usage"])
        case "message_stop": finished = true
        default: break
        }
    }
}
