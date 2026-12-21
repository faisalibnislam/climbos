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
    /// Copies kept of each settings file, newest first.
    static let backups = 3

    enum Format: String { case claudeDesktop, claudeCode, codex }
    /// One settings file of one chat app.
    struct Target: Equatable, Sendable {
        let app: String, label: String, file: URL, format: Format
        /// Claude Desktop's data folder this file belongs to, so the right Claude can be opened (and seen running).
        let dataFolder: URL?
        /// For Claude Code: the CLAUDE_CONFIG_DIR its CLI needs for this file, or nil for the usual ~/.claude.json.
        let configDir: URL?
        var id: String { file.path(percentEncoded: false) }
    }
    enum State: String { case connected, outdated, missing, unreadable }
    /// How a connect was done, and the copy made first.
    struct Connected: Sendable { let backup: URL?, how: String }

    /// Every place on this Mac where a chat app reads its MCP servers. Claude Desktop's own folder is listed even before it exists.
    static func targets(home: URL = FileManager.default.homeDirectoryForCurrentUser, environment: [String: String] = ProcessInfo.processInfo.environment) -> [Target] {
        let files = FileManager.default, support = home.appending(path: "Library/Application Support", directoryHint: .isDirectory)
        func exists(_ url: URL) -> Bool { files.fileExists(atPath: url.path(percentEncoded: false)) }
        let usual = support.appending(path: "Claude", directoryHint: .isDirectory)
        var out = [Target(app: "Claude Desktop", label: "Claude Desktop", file: usual.appending(path: "claude_desktop_config.json"), format: .claudeDesktop, dataFolder: usual, configDir: nil)]
        // Some people run several Claude accounts, each with its own folder of Claude Desktop data and its own Claude Code settings.
        let profiles = support.appending(path: "ClaudeProfiles", directoryHint: .isDirectory)
        let names = ((try? files.contentsOfDirectory(atPath: profiles.path(percentEncoded: false))) ?? []).filter { !$0.hasPrefix(".") }.sorted()
        var code: [Target] = []
        for name in names {
            let folder = profiles.appending(path: name, directoryHint: .isDirectory)
            let desktop = folder.appending(path: "claude_desktop_config.json")
            if exists(desktop) || exists(folder.appending(path: "config.json")) {
                out.append(Target(app: "Claude Desktop", label: "Claude Desktop, profile \(name)", file: desktop, format: .claudeDesktop, dataFolder: folder, configDir: nil))
            }
            let dir = folder.appending(path: "claude-config", directoryHint: .isDirectory), cli = dir.appending(path: ".claude.json")
            if exists(cli) { code.append(Target(app: "Claude Code", label: "Claude Code, profile \(name)", file: cli, format: .claudeCode, dataFolder: folder, configDir: dir)) }
        }
        out.append(Target(app: "Claude Code", label: "Claude Code", file: home.appending(path: ".claude.json"), format: .claudeCode, dataFolder: usual, configDir: nil))
        if let dir = environment["CLAUDE_CONFIG_DIR"], !dir.isEmpty {
            let folder = URL(filePath: dir, directoryHint: .isDirectory), file = folder.appending(path: ".claude.json")
            if !(out + code).contains(where: { $0.file.standardizedFileURL == file.standardizedFileURL }) { code.append(Target(app: "Claude Code", label: "Claude Code, \(dir)", file: file, format: .claudeCode, dataFolder: nil, configDir: folder)) }
        }
        out += code
        let codex = environment["CODEX_HOME"].flatMap { $0.isEmpty ? nil : URL(filePath: $0, directoryHint: .isDirectory) } ?? home.appending(path: ".codex", directoryHint: .isDirectory)
        out.append(Target(app: "ChatGPT", label: "ChatGPT and Codex", file: codex.appending(path: "config.toml"), format: .codex, dataFolder: nil, configDir: nil))
        return out
    }

    // MARK: Reading

    /// Whether the file already starts this helper as `climbos-local`.
    static func state(of target: Target, helper: String) -> State {
        let file = target.file.resolvingSymlinksInPath()
        guard let data = try? Data(contentsOf: file) else { return .missing }
        if target.format == .codex {
            guard let text = String(data: data, encoding: .utf8) else { return .unreadable }
            let e = TOML.entry(text, name)
            return !e.exists ? .missing : e.command == helper ? .connected : .outdated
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
    /// climbOS's own entry from before, under the old name, still there.
    private static func hasOldEntry(_ target: Target) -> Bool {
        guard target.format != .codex, let data = try? Data(contentsOf: target.file.resolvingSymlinksInPath()),
              let old = ((try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["mcpServers"] as? [String: Any])?[oldName] as? [String: Any] else { return false }
        return isOurs(old)
    }
    private static func isOurs(_ server: [String: Any]) -> Bool { (server["command"] as? String)?.hasSuffix("/Contents/Helpers/climbos-mcp") == true }

    // MARK: Writing

    /// Adds or updates `climbos-local`. Claude Code's own CLI does it when there is one, since a running Claude Code rewrites its
    /// file and would undo a change made behind its back; the file is written directly otherwise, or when the CLI didn't manage.
    @discardableResult
    static func connect(_ target: Target, helper: String, now: Date = .now, claude: URL? = nil) throws -> Connected {
        // A settings file kept elsewhere through a link stays there: the link isn't replaced by a copy.
        let file = target.file.resolvingSymlinksInPath()
        let old = try? Data(contentsOf: file)
        if state(of: target, helper: helper) == .connected, !hasOldEntry(target) { return Connected(backup: nil, how: "unchanged") }
        if target.format == .claudeCode, let claude {
            let backup = try old.map { try copy($0, of: file, now: now) }
            if runCLI(claude, target: target, helper: helper), state(of: target, helper: helper) == .connected { return Connected(backup: backup, how: "cli") }
            return Connected(backup: backup, how: try write(target, file: file, old: (try? Data(contentsOf: file)) ?? old, helper: helper) ? "file" : "unchanged")
        }
        guard let new = try updated(target, old: old, helper: helper), new != old else { return Connected(backup: nil, how: "unchanged") }
        let backup = try old.map { try copy($0, of: file, now: now) }
        try save(new, to: file)
        return Connected(backup: backup, how: "file")
    }
    /// Writes the file directly. False when nothing needed to change.
    private static func write(_ target: Target, file: URL, old: Data?, helper: String) throws -> Bool {
        guard let new = try updated(target, old: old, helper: helper), new != old else { return false }
        try save(new, to: file)
        return true
    }
    /// The file with `climbos-local` in it.
    private static func updated(_ target: Target, old: Data?, helper: String) throws -> Data? {
        switch target.format {
        case .codex:
            guard let text = old.map({ String(data: $0, encoding: .utf8) }) ?? "" else { throw Problem("\(target.label)’s settings file couldn’t be read. Add climbOS by hand with the settings below.") }
            return Data(TOML.upsert(text, name, ["command": helper, "args": [String]()]).utf8)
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
            return try JSONSerialization.data(withJSONObject: config, options: options)
        }
    }
    /// Replaces the file in one step. Claude Code's file can hold sign-in details: it keeps the permissions it had.
    private static func save(_ data: Data, to file: URL) throws {
        let files = FileManager.default, permissions = (try? files.attributesOfItem(atPath: file.path(percentEncoded: false)))?[.posixPermissions]
        try files.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: file, options: .atomic)
        if let permissions { try? files.setAttributes([.posixPermissions: permissions], ofItemAtPath: file.path(percentEncoded: false)) }
    }

    /// Copies the file before it changes, readable only by this person from the first byte, under a name no other copy has.
    /// Only the newest few copies of each file are kept.
    static func copy(_ data: Data, of file: URL, now: Date) throws -> URL {
        let stamp = DateFormatter()
        stamp.locale = Locale(identifier: "en_US_POSIX"); stamp.dateFormat = "yyyyMMdd-HHmmss"
        let folder = file.deletingLastPathComponent(), prefix = "\(file.lastPathComponent).climbos-backup-", base = prefix + stamp.string(from: now)
        // After the newest copies of this second: a name freed by pruning is never used again, so the order stays true.
        let taken = ((try? FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))) ?? []).filter { $0 == base || $0.hasPrefix(base + "-") }
        let first = taken.map { $0 == base ? 1 : Int($0.dropFirst(base.count + 1)) ?? 1 }.max().map { $0 + 1 } ?? 1
        for n in first..<(first + 99) {
            let url = folder.appending(path: n == 1 ? base : "\(base)-\(n)")
            let fd = Darwin.open(url.path(percentEncoded: false), O_WRONLY | O_CREAT | O_EXCL, 0o600)
            if fd < 0 { if errno == EEXIST { continue }; throw Problem("A copy of \(file.lastPathComponent) couldn’t be made (\(String(cString: strerror(errno)))), so nothing was changed.") }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            do { try handle.write(contentsOf: data); try handle.close() } catch { try? FileManager.default.removeItem(at: url); throw error }
            prune(folder, prefix)
            return url
        }
        throw Problem("Too many copies of \(file.lastPathComponent) were made this second. Try again.")
    }
    private static func prune(_ folder: URL, _ prefix: String) {
        let names = ((try? FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))) ?? []).filter { $0.hasPrefix(prefix) }
        // yyyyMMdd-HHmmss, then -2, -3… for copies made in the same second.
        func order(_ n: String) -> (String, Int) {
            let rest = n.dropFirst(prefix.count), stamp = String(rest.prefix(15))
            return (stamp, rest.count > 16 ? Int(rest.dropFirst(16)) ?? 0 : 1)
        }
        let old = names.sorted { order($0) < order($1) }.dropLast(backups)
        for n in old { try? FileManager.default.removeItem(at: folder.appending(path: n)) }
    }

    // MARK: Claude Code's CLI

    /// The `claude` command, where its installers put it: standalone, Homebrew, npm (through nvm too), or the copy inside Claude Desktop.
    static func claudeCLI(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL? {
        let files = FileManager.default
        func runnable(_ url: URL) -> Bool { files.isExecutableFile(atPath: url.path(percentEncoded: false)) }
        func list(_ url: URL) -> [String] { ((try? files.contentsOfDirectory(atPath: url.path(percentEncoded: false))) ?? []).sorted { $0.compare($1, options: .numeric) == .orderedDescending } }
        var found = [home.appending(path: ".local/bin/claude"), home.appending(path: ".claude/local/claude"), URL(filePath: "/opt/homebrew/bin/claude"), URL(filePath: "/usr/local/bin/claude")]
        let nvm = home.appending(path: ".nvm/versions/node", directoryHint: .isDirectory)
        found += list(nvm).map { nvm.appending(path: "\($0)/bin/claude") }
        let support = home.appending(path: "Library/Application Support", directoryHint: .isDirectory)
        for data in [support.appending(path: "Claude")] + list(support.appending(path: "ClaudeProfiles")).map({ support.appending(path: "ClaudeProfiles/\($0)") }) {
            let versions = data.appending(path: "claude-code", directoryHint: .isDirectory)
            for v in list(versions) { for build in list(versions.appending(path: v)) { found.append(versions.appending(path: "\(v)/\(build)/claude.app/Contents/MacOS/claude")) } }
        }
        return found.first(where: runnable)
    }

    /// `claude mcp add --scope user climbos-local -- <helper>`, for the right settings folder. False when it failed or took too long.
    static func runCLI(_ claude: URL, target: Target, helper: String, timeout: TimeInterval = 30) -> Bool {
        var environment = ProcessInfo.processInfo.environment
        environment["PATH"] = [claude.deletingLastPathComponent().path(percentEncoded: false), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].joined(separator: ":")
        if let dir = target.configDir {
            var path = dir.path(percentEncoded: false)
            while path.count > 1, path.hasSuffix("/") { path.removeLast() }
            environment["CLAUDE_CONFIG_DIR"] = path
        } else {
            environment["CLAUDE_CONFIG_DIR"] = nil
            environment["HOME"] = target.file.deletingLastPathComponent().path(percentEncoded: false)
        }
        func run(_ arguments: [String]) -> Bool {
            let p = Process()
            p.executableURL = claude; p.arguments = arguments; p.environment = environment
            p.standardInput = FileHandle.nullDevice; p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
            guard (try? p.run()) != nil else { return false }
            let end = Date.now + timeout
            while p.isRunning, Date.now < end { Thread.sleep(forTimeInterval: 0.05) }
            if p.isRunning { p.terminate(); return false }
            return p.terminationStatus == 0
        }
        // An older entry under either name goes first; `add` refuses a name that is taken. The climbos.app connector is never removed.
        if let data = try? Data(contentsOf: target.file.resolvingSymlinksInPath()), let servers = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["mcpServers"] as? [String: Any] {
            if servers[name] != nil { _ = run(["mcp", "remove", "--scope", "user", name]) }
            if let old = servers[oldName] as? [String: Any], isOurs(old) { _ = run(["mcp", "remove", "--scope", "user", oldName]) }
        }
        return run(["mcp", "add", "--scope", "user", name, "--", helper])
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
