import AppKit
import Foundation

/// The apps that open a chat app on this Mac, and which Claude is open now.
///
/// Claude Desktop can run once per data folder. Some people start each folder from its own small launcher app (RepliClaude
/// makes them, for example "Claude — UpMerch.app"), so "Open Claude" must open the launcher of the profile that has climbOS.
enum ChatOpeners {
    struct Opener: Equatable, Sendable {
        /// The app's path, which is also how the page asks for it.
        let id: String, name: String
        /// The Claude Desktop data folder it opens, when known.
        let dataFolder: URL?
    }

    /// Every app that opens this chat app. For Claude: Claude itself, then each launcher found in ~/Applications and /Applications.
    static func list(_ app: String, home: URL = FileManager.default.homeDirectoryForCurrentUser, claude: URL? = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.anthropic.claudefordesktop")) -> [Opener] {
        if app == "ChatGPT" {
            return [("com.openai.chat", "ChatGPT"), ("com.openai.codex", "Codex")].compactMap { id, name in
                NSWorkspace.shared.urlForApplication(withBundleIdentifier: id).map { Opener(id: $0.path(percentEncoded: false), name: name, dataFolder: nil) }
            }
        }
        let support = home.appending(path: "Library/Application Support", directoryHint: .isDirectory)
        var out: [Opener] = claude.map { [Opener(id: $0.path(percentEncoded: false), name: "Claude", dataFolder: support.appending(path: "Claude", directoryHint: .isDirectory))] } ?? []
        out += launchers(in: [home.appending(path: "Applications", directoryHint: .isDirectory), URL(filePath: "/Applications", directoryHint: .isDirectory)], support: support)
        return out
    }

    /// RepliClaude launchers: an app whose Info.plist names an environment, whose manifest names the Claude data folder.
    static func launchers(in folders: [URL], support: URL) -> [Opener] {
        let files = FileManager.default
        var apps: [URL] = []
        for folder in folders {
            for name in (try? files.contentsOfDirectory(atPath: folder.path(percentEncoded: false))) ?? [] {
                let url = folder.appending(path: name, directoryHint: .isDirectory)
                if name.hasSuffix(".app") { apps.append(url); continue }
                // One level of folders, such as ~/Applications/RepliClaude or ~/Applications/Claude Profiles.
                for inner in (try? files.contentsOfDirectory(atPath: url.path(percentEncoded: false))) ?? [] where inner.hasSuffix(".app") { apps.append(url.appending(path: inner, directoryHint: .isDirectory)) }
            }
        }
        return apps.compactMap { app in
            guard let info = NSDictionary(contentsOf: app.appending(path: "Contents/Info.plist")), let environment = info["RCEnvironmentID"] as? String else { return nil }
            let manifest = support.appending(path: "RepliClaude/Environments/\(environment.uppercased())/manifest.json")
            let storage = ((try? JSONSerialization.jsonObject(with: Data(contentsOf: manifest))) as? [String: Any])?["storage"] as? [String: Any]
            let folder = (storage?["adoptedClaudeDataPath"] as? String ?? storage?["rootPath"] as? String).map { URL(filePath: $0, directoryHint: .isDirectory) }
            let name = info["CFBundleDisplayName"] as? String ?? app.deletingPathExtension().lastPathComponent
            return Opener(id: app.path(percentEncoded: false), name: name, dataFolder: folder)
        }.sorted { $0.name < $1.name }
    }

    /// The openers of the Claude data folders that have climbOS connected, best first. All of them when none matches.
    static func best(_ all: [Opener], connected folders: [URL]) -> [Opener] {
        let wanted = Set(folders.map { $0.standardizedFileURL.path(percentEncoded: false) })
        let matching = all.filter { $0.dataFolder.map { wanted.contains($0.standardizedFileURL.path(percentEncoded: false)) } == true }
        return matching.isEmpty ? all : matching
    }

    /// Opens one of this chat app's openers. Returns its name, or nil when it isn't one of them or didn't open.
    static func open(_ app: String, id: String) async -> String? {
        guard let opener = list(app).first(where: { $0.id == id }) else { return nil }
        let ok = (try? await NSWorkspace.shared.openApplication(at: URL(filePath: opener.id, directoryHint: .isDirectory), configuration: NSWorkspace.OpenConfiguration())) != nil
        return ok ? opener.name : nil
    }

    /// The data folders of the Claude Desktop copies running now. Claude started without `--user-data-dir` uses the usual folder.
    static func runningClaude(home: URL = FileManager.default.homeDirectoryForCurrentUser, commands: [String]? = nil) -> Set<String> {
        let lines = commands ?? processes()
        let usual = home.appending(path: "Library/Application Support/Claude", directoryHint: .isDirectory).standardizedFileURL.path(percentEncoded: false)
        var out = Set<String>()
        for line in lines where line.contains("/Claude.app/Contents/MacOS/Claude") && !line.contains("--type=") {
            if let r = line.range(of: "--user-data-dir=") {
                let rest = line[r.upperBound...], end = rest.range(of: " --")?.lowerBound ?? rest.endIndex
                out.insert(URL(filePath: String(rest[..<end]), directoryHint: .isDirectory).standardizedFileURL.path(percentEncoded: false))
            } else { out.insert(usual) }
        }
        return out
    }
    private static func processes() -> [String] {
        let p = Process(), out = Pipe()
        p.executableURL = URL(filePath: "/bin/ps"); p.arguments = ["-axww", "-o", "command="]; p.standardOutput = out; p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return [] }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return String(decoding: data, as: UTF8.self).split(separator: "\n").map(String.init)
    }
}
