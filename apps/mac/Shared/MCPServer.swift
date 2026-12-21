import Foundation

/// The Model Context Protocol side: says which tools exist and passes each call on to climbOS.
actor MCPServer {
    typealias Call = @Sendable (_ app: String, _ tool: String, _ arguments: JSONValue) async -> JSONValue
    private static let versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
    private let version: String
    /// What chat apps may call and how. From packages/engine/shared/engine.json, like the rest of the product.
    private let instructions: JSONValue, tools: [JSONValue]
    private let call: Call
    private var app = "Chat app"

    init(version: String, guide: JSONValue, call: @escaping Call) {
        self.version = version; self.call = call
        instructions = guide["instructions"] ?? ""; tools = guide["tools"]?.array ?? []
    }

    /// The name people know, from what the app calls itself.
    static func appName(_ client: String) -> String {
        let c = client.lowercased()
        if ["codex", "chatgpt", "openai"].contains(where: c.contains) { return "ChatGPT" }
        if c.contains("claude-code") || c.contains("claude code") { return "Claude Code" }
        if c.contains("claude") { return "Claude Desktop" }
        return client.isEmpty ? "Chat app" : String(client.prefix(40))
    }

    static func result(_ text: String, images: [Data] = [], isError: Bool = false) -> JSONValue {
        var content: [JSONValue] = [["type": "text", "text": .string(text)]]
        content += images.map { ["type": "image", "data": .string($0.base64EncodedString()), "mimeType": "image/jpeg"] }
        return ["content": .array(content), "isError": .bool(isError)]
    }

    /// Answers one message, or returns nil for a notification.
    func handle(_ line: Data) async -> Data? {
        func reply(_ id: JSONValue, _ key: String, _ value: JSONValue) -> Data? {
            let e = JSONEncoder(); e.outputFormatting = .withoutEscapingSlashes
            return try? e.encode(JSONValue.object(["jsonrpc": "2.0", "id": id, key: value]))
        }
        guard let m = try? JSONDecoder().decode(JSONValue.self, from: line) else { return reply(.null, "error", ["code": -32700, "message": "Not valid JSON"]) }
        guard let id = m["id"], let method = m["method"]?.string else { return nil }
        let params = m["params"]
        switch method {
        case "initialize":
            app = Self.appName(params?["clientInfo"]?["name"]?.string ?? "")
            let asked = params?["protocolVersion"]?.string ?? ""
            return reply(id, "result", ["protocolVersion": .string(Self.versions.contains(asked) ? asked : Self.versions[0]), "capabilities": ["tools": [:]],
                                        "serverInfo": ["name": "climbos-local", "title": "climbOS on this Mac", "version": .string(version)], "instructions": instructions])
        case "ping": return reply(id, "result", [:])
        case "tools/list": return reply(id, "result", ["tools": .array(tools)])
        case "tools/call":
            let name = params?["name"]?.string ?? ""
            guard tools.contains(where: { $0["name"]?.string == name }) else { return reply(id, "error", ["code": -32602, "message": "Unknown tool"]) }
            return reply(id, "result", await call(app, name, params?["arguments"] ?? [:]))
        default: return reply(id, "error", ["code": -32601, "message": "Method not found"])
        }
    }
}
