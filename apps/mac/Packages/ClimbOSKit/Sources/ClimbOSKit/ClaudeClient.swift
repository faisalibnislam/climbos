import Foundation

public struct ClaudeModel: Sendable, Identifiable, Hashable {
    public let id: String
    public let title: String
    /// Dollars per million tokens.
    let input: Double, output: Double, cacheRead: Double
    /// Whether the API can hand a declined request to another model by itself.
    let supportsFallback: Bool

    public static let opus = ClaudeModel(id: "claude-opus-5-5", title: "Claude Opus 5.5", input: 4, output: 20, cacheRead: 0.2, supportsFallback: true)
    public static let sonnet = ClaudeModel(id: "claude-sonnet-5-5", title: "Claude Sonnet 5.5", input: 2, output: 10, cacheRead: 0.1, supportsFallback: true)
    public static let haiku = ClaudeModel(id: "claude-haiku-5-5", title: "Claude Haiku 5.5", input: 0.1, output: 0.5, cacheRead: 0.01, supportsFallback: false)
    public static let all = [opus, sonnet, haiku]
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

extension TestSetup {
    /// A rough cost in dollars: the visits, plus reading the site and writing the report.
    public static func estimate(visitors: Int, visitorModel: String, reportModel: String) -> Double {
        let report = ClaudeModel.named(reportModel)
        let reading = Double(visitors) * 2_500 + 20_000, writing = 14_000.0
        return Double(visitors) * ClaudeModel.named(visitorModel).estimatePerVisitor + (reading * report.input + writing * report.output) / 1_000_000
    }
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
    public var text: String { content.filter { $0["type"]?.string == "text" }.compactMap { $0["text"]?.string }.joined() }
    public var toolUses: [(id: String, name: String, input: JSONValue)] {
        content.compactMap {
            guard $0["type"]?.string == "tool_use", let id = $0["id"]?.string, let name = $0["name"]?.string else { return nil }
            return (id, name, $0["input"] ?? .object([:]))
        }
    }
}

public enum ClaudeError: LocalizedError, Equatable {
    case badKey, noCredit, tooBusy, offline, declined, cutOff, unreadable, api(Int, String)
    /// A request or token limit on the account, in Anthropic's words.
    case limited(String)
    /// The account's monthly spending cap. Trying again can't help.
    case spendCap(String)
    /// The chat app that played the visitors went quiet.
    case chatStopped

    public var errorDescription: String? {
        switch self {
        case .badKey: "Anthropic didn’t accept the API key. Check it in Settings."
        case .noCredit: "Your Anthropic account is out of credit. Add credit in the Claude Console, then try again."
        case .tooBusy: "Anthropic’s servers are busy. Try again in a few minutes."
        case .limited(let message): "Anthropic is limiting your account. It says: “\(message)”"
        case .spendCap(let message): "Your Anthropic account has reached its monthly spending cap. It says: “\(message)”"
        case .offline: "climbOS couldn’t reach Claude. Check your internet connection."
        case .chatStopped: "The chat app stopped answering, so the test ended."
        case .declined: "Claude declined this request."
        case .cutOff: "Claude’s answer was cut off."
        case .unreadable: "Claude’s answer couldn’t be read."
        case .api(let code, let message): "Claude returned an error (\(code)): \(message)"
        }
    }
    /// Problems that are sorted out on the account's limits page.
    public var isAccountLimit: Bool {
        switch self { case .limited, .spendCap: true; default: false }
    }
    /// Errors that will hit every other visitor too, so the run should stop instead of failing them one by one.
    public var stopsRun: Bool {
        switch self {
        case .badKey, .noCredit, .offline, .limited, .spendCap, .chatStopped: true
        case .api(let code, _): code == 403 || code == 404
        default: false
        }
    }
}

/// The Messages API over HTTPS. Anthropic has no official Swift SDK.
public struct ClaudeClient: Sendable {
    public var key: String
    public var base: URL
    public var session: URLSession
    public var retryDelay: Double
    /// How often a request is sent before giving up on a busy or limited API.
    public var attempts = 6

    public init(key: String, base: URL = URL(string: "https://api.anthropic.com")!, session: URLSession? = nil, retryDelay: Double = 2) {
        self.key = key; self.base = base; self.retryDelay = retryDelay
        if let session { self.session = session } else {
            let c = URLSessionConfiguration.ephemeral
            c.timeoutIntervalForRequest = 300
            c.timeoutIntervalForResource = 1800
            self.session = URLSession(configuration: c)
        }
    }

    private func request(_ path: String) -> URLRequest {
        var r = URLRequest(url: base.appending(path: path))
        r.setValue(key, forHTTPHeaderField: "x-api-key")
        r.setValue("2026-10-21", forHTTPHeaderField: "anthropic-version")
        r.setValue("application/json", forHTTPHeaderField: "content-type")
        return r
    }

    /// Asks for the model list, which costs nothing, to see whether the key works.
    public func checkKey() async throws {
        var r = request("v1/models")
        r.timeoutInterval = 30
        do {
            let (data, response) = try await session.data(for: r)
            try Self.check(response, data)
        } catch let e as URLError { throw e.code == .cancelled ? CancellationError() : ClaudeError.offline }
    }

    static func check(_ response: URLResponse, _ data: Data) throws {
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard code != 200 else { return }
        let error = (try? JSONDecoder().decode(JSONValue.self, from: data))?["error"]
        let message = error?["message"]?.string ?? "No details."
        switch code {
        case 401: throw ClaudeError.badKey
        case 400, 402, 403:
            let m = message.lowercased()
            if m.contains("credit balance") || code == 402 { throw ClaudeError.noCredit }
            if m.contains("api usage limits") { throw ClaudeError.spendCap(message) }  // a limit the owner set in the Console
            throw ClaudeError.api(code, message)
        case 429:
            if error?["details"]?["error_code"]?.string == "enforced_spend_limit_reached" { throw ClaudeError.spendCap(message) }
            throw ClaudeError.limited(message)
        case 500..<600: throw ClaudeError.tooBusy
        default: throw ClaudeError.api(code, message)
        }
    }

    /// Sends one request, streaming the reply so long answers don't time out. Retries when Claude is busy.
    public func send(model: ClaudeModel, system: [JSONValue], messages: [JSONValue], tools: [JSONValue] = [], schema: JSONValue? = nil,
                     effort: String, maxTokens: Int) async throws -> ClaudeReply {
        var output: [String: JSONValue] = ["effort": .string(effort)]
        if let schema { output["format"] = ["type": "json_schema", "schema": schema] }
        var body: [String: JSONValue] = [
            "model": .string(model.id), "max_tokens": .int(maxTokens), "stream": true, "system": .array(system),
            "messages": .array(messages), "output_config": .object(output), "cache_control": ["type": "ephemeral"],
        ]
        if !tools.isEmpty {
            body["tools"] = .array(tools)
            body["tool_choice"] = ["type": "auto", "disable_parallel_tool_use": true]
        }
        var r = request("v1/messages")
        r.httpMethod = "POST"
        if model.supportsFallback {
            body["fallbacks"] = "default"
            r.setValue("server-side-fallback-2026-07-01", forHTTPHeaderField: "anthropic-beta")
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]  // a stable order keeps the prompt cache warm
        r.httpBody = try encoder.encode(JSONValue.object(body))

        var attempt = 0
        while true {
            do { return try await stream(r) } catch {
                try Task.checkCancellation()
                let failure: ClaudeError
                var wait = retryDelay * pow(2, Double(attempt))
                switch error {
                case let busy as Busy:
                    failure = busy.failure
                    wait = max(wait, busy.retryAfter ?? 0)
                case is URLError: failure = .offline
                default: throw error
                }
                attempt += 1
                guard attempt < attempts else { throw failure }
                try await Task.sleep(for: .seconds(min(wait, 90) * Double.random(in: 1...1.2)))
            }
        }
    }

    private struct Busy: Error { var failure = ClaudeError.tooBusy; var retryAfter: Double? }

    private func stream(_ request: URLRequest) async throws -> ClaudeReply {
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            var data = Data()
            for try await b in bytes { data.append(b); if data.count > 100_000 { break } }
            let http = response as? HTTPURLResponse
            do { try Self.check(response, data) } catch let e as ClaudeError {
                switch e {
                case .tooBusy, .limited:
                    if http?.value(forHTTPHeaderField: "x-should-retry") == "false" { throw e }
                    throw Busy(failure: e, retryAfter: http?.value(forHTTPHeaderField: "retry-after").flatMap(Double.init))
                default: throw e
                }
            }
            throw ClaudeError.unreadable
        }
        var reader = StreamReader()
        for try await line in bytes.lines where line.hasPrefix("data:") {
            let event = try JSONDecoder().decode(JSONValue.self, from: Data(line.dropFirst(5).utf8))
            if event["type"]?.string == "error" {
                let kind = event["error"]?["type"]?.string ?? ""
                if kind == "rate_limit_error" { throw Busy(failure: .limited(event["error"]?["message"]?.string ?? "No details.")) }
                if ["overloaded_error", "api_error"].contains(kind) { throw Busy() }
                throw ClaudeError.api(200, event["error"]?["message"]?.string ?? kind)
            }
            try reader.read(event)
        }
        guard reader.finished else { throw Busy() }  // the connection dropped part-way
        return reader.reply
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
