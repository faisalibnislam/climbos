import AppKit
import Foundation

/// Adds climbOS's local MCP server to chat apps' own settings on this Mac.
///
/// It is added as `climbos-local`, never as `climbos`: chat apps often already have the climbOS connector on climbos.app under
/// that name, and that one has none of the tools that play a test on this Mac. A file is copied before it changes, and only
/// climbOS's own entry changes in it.
enum ChatApps {
    static let name = "climbos-local"
    /// What older versions of climbOS wrote. Taken out only when it points at a climbOS helper, never when it is the climbos.app connector.
    static let oldName = "climbos"

    enum Format: String { case claudeDesktop, claudeCode, codex }
    /// One settings file of one chat app.
    struct Target: Equatable {
        let app: String, label: String, file: URL, format: Format
        var id: String { file.path(percentEncoded: false) }
    }
    enum State: String { case connected, outdated, missing, unreadable }

    /// Every place on this Mac where a chat app reads its MCP servers. Claude Desktop's own folder is listed even before it exists.
    static func targets(home: URL = FileManager.default.homeDirectoryForCurrentUser, environment: [String: String] = ProcessInfo.processInfo.environment) -> [Target] {
        let files = FileManager.default, support = home.appending(path: "Library/Application Support", directoryHint: .isDirectory)
        func exists(_ url: URL) -> Bool { files.fileExists(atPath: url.path(percentEncoded: false)) }
        var out = [Target(app: "Claude Desktop", label: "Claude Desktop", file: support.appending(path: "Claude/claude_desktop_config.json"), format: .claudeDesktop)]
        // Some people run several Claude accounts, each with its own folder of Claude Desktop data and its own Claude Code settings.
        let profiles = support.appending(path: "ClaudeProfiles", directoryHint: .isDirectory)
        let names = ((try? files.contentsOfDirectory(atPath: profiles.path(percentEncoded: false))) ?? []).filter { !$0.hasPrefix(".") }.sorted()
        var code: [Target] = []
        for name in names {
            let folder = profiles.appending(path: name, directoryHint: .isDirectory)
            let desktop = folder.appending(path: "claude_desktop_config.json")
            if exists(desktop) || exists(folder.appending(path: "config.json")) {
                out.append(Target(app: "Claude Desktop", label: "Claude Desktop, profile \(name)", file: desktop, format: .claudeDesktop))
            }
            let cli = folder.appending(path: "claude-config/.claude.json")
            if exists(cli) { code.append(Target(app: "Claude Code", label: "Claude Code, profile \(name)", file: cli, format: .claudeCode)) }
        }
        out.append(Target(app: "Claude Code", label: "Claude Code", file: home.appending(path: ".claude.json"), format: .claudeCode))
        if let dir = environment["CLAUDE_CONFIG_DIR"], !dir.isEmpty {
            let file = URL(filePath: dir, directoryHint: .isDirectory).appending(path: ".claude.json")
            if !(out + code).contains(where: { $0.file.standardizedFileURL == file.standardizedFileURL }) { code.append(Target(app: "Claude Code", label: "Claude Code, \(dir)", file: file, format: .claudeCode)) }
        }
        out += code
        let codex = environment["CODEX_HOME"].flatMap { $0.isEmpty ? nil : URL(filePath: $0, directoryHint: .isDirectory) } ?? home.appending(path: ".codex", directoryHint: .isDirectory)
        out.append(Target(app: "ChatGPT", label: "ChatGPT and Codex", file: codex.appending(path: "config.toml"), format: .codex))
        return out
    }

    // MARK: Reading

    /// Whether the file already starts this helper as `climbos-local`.
    static func state(of target: Target, helper: String) -> State {
        let file = target.file.resolvingSymlinksInPath()
        guard let data = try? Data(contentsOf: file) else { return .missing }
        if target.format == .codex {
            guard let text = String(data: data, encoding: .utf8) else { return .unreadable }
            guard let table = TOML.table(text, name) else { return .missing }
            return TOML.string(table, "command") == helper ? .connected : .outdated
        }
        guard let config = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return .unreadable }
        guard let server = (config["mcpServers"] as? [String: Any])?[name] as? [String: Any] else { return .missing }
        return server["command"] as? String == helper ? .connected : .outdated
    }

    /// Something in the file a person should know: the climbos.app connector under the old name, which chat apps confuse with this one.
    static func note(of target: Target) -> String? {
        guard target.format != .codex, let data = try? Data(contentsOf: target.file.resolvingSymlinksInPath()),
              let config = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let old = (config["mcpServers"] as? [String: Any])?[oldName] as? [String: Any] else { return nil }
        if isOurs(old) { return "Has climbOS under its old name. Connecting renames it to \(name)." }
        if old["url"] != nil { return "Also has the climbos.app connector as “\(oldName)”. It stays, but only \(name) plays tests on this Mac." }
        return nil
    }
    private static func isOurs(_ server: [String: Any]) -> Bool { (server["command"] as? String)?.hasSuffix("/Contents/Helpers/climbos-mcp") == true }

    // MARK: Writing

    /// Adds or updates `climbos-local`. Returns the copy made of the file before it changed, if there was a file.
    @discardableResult
    static func connect(_ target: Target, helper: String, now: Date = .now) throws -> URL? {
        // A settings file kept elsewhere through a link stays there: the link isn't replaced by a copy.
        let file = target.file.resolvingSymlinksInPath(), files = FileManager.default
        let old = try? Data(contentsOf: file)
        let new: Data
        switch target.format {
        case .codex:
            guard let text = old.map({ String(data: $0, encoding: .utf8) }) ?? "" else { throw Problem("\(target.label)’s settings file couldn’t be read. Add climbOS by hand with the settings below.") }
            new = Data(TOML.upsert(text, name, ["command": helper, "args": [String]()]).utf8)
        case .claudeDesktop, .claudeCode:
            var config: [String: Any] = [:]
            if let old {
                guard let read = try? JSONSerialization.jsonObject(with: old) as? [String: Any] else { throw Problem("\(target.label)’s settings file couldn’t be read. Add climbOS by hand with the settings below.") }
                config = read
            }
            guard config["mcpServers"] == nil || config["mcpServers"] is [String: Any] else { throw Problem("\(target.label)’s settings file couldn’t be read. Add climbOS by hand with the settings below.") }
            var servers = config["mcpServers"] as? [String: Any] ?? [:]
            if let was = servers[oldName] as? [String: Any], isOurs(was) { servers[oldName] = nil }  // climbOS's own entry from before, renamed
            servers[name] = target.format == .claudeCode ? ["type": "stdio", "command": helper, "args": [String](), "env": [String: String]()] : ["command": helper, "args": [String]()]
            config["mcpServers"] = servers
            var options: JSONSerialization.WritingOptions = [.prettyPrinted, .withoutEscapingSlashes]
            if target.format == .claudeDesktop { options.insert(.sortedKeys) }
            new = try JSONSerialization.data(withJSONObject: config, options: options)
        }
        if new == old { return nil }
        try files.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        var backup: URL?
        let permissions = (try? files.attributesOfItem(atPath: file.path(percentEncoded: false)))?[.posixPermissions]
        if let old {
            let stamp = DateFormatter(), copyName: String
            stamp.locale = Locale(identifier: "en_US_POSIX"); stamp.dateFormat = "yyyyMMdd-HHmmss"
            copyName = "\(file.lastPathComponent).climbos-backup-\(stamp.string(from: now))"
            let copy = file.deletingLastPathComponent().appending(path: copyName)
            try old.write(to: copy, options: .withoutOverwriting)
            if let permissions { try? files.setAttributes([.posixPermissions: permissions], ofItemAtPath: copy.path(percentEncoded: false)) }
            backup = copy
        }
        try new.write(to: file, options: .atomic)
        // Claude Code's file can hold sign-in details: it keeps the permissions it had.
        if let permissions { try? files.setAttributes([.posixPermissions: permissions], ofItemAtPath: file.path(percentEncoded: false)) }
        return backup
    }

    /// What connecting writes, for people who'd rather add it by hand.
    static func snippet(_ format: Format, helper: String) -> String {
        switch format {
        case .codex: return TOML.upsert("", name, ["command": helper, "args": [String]()])
        case .claudeDesktop, .claudeCode:
            let entry: [String: Any] = format == .claudeCode ? ["type": "stdio", "command": helper, "args": [String]()] : ["command": helper, "args": [String]()]
            let data = (try? JSONSerialization.data(withJSONObject: ["mcpServers": [name: entry]], options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])) ?? Data()
            return String(decoding: data, as: UTF8.self)
        }
    }

    // MARK: Opening

    /// Opens the chat app, when it is installed. Claude Code runs inside Claude Desktop (or in Terminal), so it opens Claude Desktop.
    static func open(_ app: String) async -> Bool {
        let ids = app == "ChatGPT" ? ["com.openai.chat", "com.openai.codex"] : ["com.anthropic.claudefordesktop"]
        for id in ids {
            guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else { continue }
            if (try? await NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration())) != nil { return true }
        }
        return false
    }
}

/// Just enough TOML for one `[mcp_servers.<name>]` table in Codex's config.toml. Everything else in the file stays as it was, comments included.
enum TOML {
    private static func header(_ line: Substring) -> String? {
        let t = line.trimmingCharacters(in: .whitespaces)
        guard t.hasPrefix("["), let end = t.firstIndex(of: "]") else { return nil }
        return String(t[t.index(after: t.startIndex)..<end]).trimmingCharacters(in: CharacterSet(charactersIn: "[] "))
    }
    private static func isTable(_ header: String, _ name: String) -> Bool {
        let keys = ["mcp_servers.\(name)", "mcp_servers.\"\(name)\""]
        return keys.contains { header == $0 || header.hasPrefix($0 + ".") }
    }
    /// The lines of `[mcp_servers.<name>]` and its sub-tables, or nil when there is none.
    static func table(_ text: String, _ name: String) -> [Substring]? {
        var inside = false, found = false, out: [Substring] = []
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            if let h = header(line) { inside = isTable(h, name); found = found || inside }
            if inside { out.append(line) }
        }
        return found ? out : nil
    }
    /// A plain string value of `key` in the table's own lines.
    static func string(_ lines: [Substring], _ key: String) -> String? {
        for line in lines {
            let parts = line.split(separator: "=", maxSplits: 1)
            guard parts.count == 2, parts[0].trimmingCharacters(in: .whitespaces) == key else { continue }
            let value = parts[1].trimmingCharacters(in: .whitespaces)
            guard value.hasPrefix("\""), let data = value.data(using: .utf8) else { return nil }
            return (try? JSONDecoder().decode(String.self, from: data)) ?? (value.count >= 2 ? String(value.dropFirst().dropLast()) : nil)
        }
        return nil
    }
    private static func quoted(_ s: String) -> String {
        let data = (try? JSONEncoder().encode(s)) ?? Data("\"\"".utf8)
        return String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\\/", with: "/")
    }
    /// Replaces the table, or adds it at the end.
    static func upsert(_ text: String, _ name: String, _ values: [String: Any]) -> String {
        var kept: [Substring] = [], inside = false
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            if let h = header(line) { inside = isTable(h, name) }
            if !inside { kept.append(line) }
        }
        while kept.last?.trimmingCharacters(in: .whitespaces).isEmpty == true { kept.removeLast() }
        var table = ["[mcp_servers.\(name)]"]
        for key in values.keys.sorted() {
            if let s = values[key] as? String { table.append("\(key) = \(quoted(s))") }
            else if let a = values[key] as? [String] { table.append("\(key) = [\(a.map(quoted).joined(separator: ", "))]") }
        }
        return (kept.isEmpty ? "" : kept.joined(separator: "\n") + "\n\n") + table.joined(separator: "\n") + "\n"
    }
}

/// Starts the helper the way a chat app does and asks it what it offers. It touches no test: `tools/list` never reaches climbOS.
enum ChatCheck {
    struct Failed: LocalizedError { let errorDescription: String? }
    static func run(_ helper: String, timeout: TimeInterval = 10) -> Result<(String, [String]), Failed> {
        let process = Process(), input = Pipe(), output = Pipe()
        process.executableURL = URL(filePath: helper)
        process.standardInput = input; process.standardOutput = output; process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { return .failure(Failed(errorDescription: "The chat app helper couldn’t start (\(error.localizedDescription)). Download climbOS again.")) }
        defer { if process.isRunning { process.terminate() } }
        let hello = #"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"climbos-check","version":"1"}}}"#
        let list = #"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#
        try? input.fileHandleForWriting.write(contentsOf: Data((hello + "\n" + #"{"jsonrpc":"2.0","method":"notifications/initialized"}"# + "\n" + list + "\n").utf8))
        let reader = output.fileHandleForReading, done = DispatchSemaphore(value: 0), box = Box()
        DispatchQueue.global().async {
            var data = Data()
            while box.lines < 2 { let part = reader.availableData; if part.isEmpty { break }; data.append(part); box.lines = data.split(separator: 10).count }
            box.data = data; done.signal()
        }
        guard done.wait(timeout: .now() + timeout) == .success else { return .failure(Failed(errorDescription: "The chat app helper didn’t answer within \(Int(timeout)) seconds.")) }
        var version = "", tools: [String] = []
        for line in box.data.split(separator: 10) {
            guard let m = try? JSONDecoder().decode(JSONValue.self, from: Data(line)) else { continue }
            if m["id"]?.int == 1 { version = m["result"]?["serverInfo"]?["version"]?.string ?? "" }
            if m["id"]?.int == 2 { tools = m["result"]?["tools"]?.array?.compactMap { $0["name"]?.string } ?? [] }
        }
        guard !tools.isEmpty else { return .failure(Failed(errorDescription: "The chat app helper started but listed no tools. Download climbOS again.")) }
        return .success((version, tools))
    }
    private final class Box: @unchecked Sendable { var lines = 0; var data = Data() }
}
