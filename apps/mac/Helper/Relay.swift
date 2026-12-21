import AppKit
import Foundation

/// Speaks MCP with a chat app over standard input and output, and hands each call to climbOS, opening it when a test starts.
@main
struct Relay {
    /// The climbOS this helper came with.
    private static let app: URL = {
        var app = (Bundle.main.executableURL ?? URL(filePath: CommandLine.arguments[0])).resolvingSymlinksInPath()
        for _ in 0..<3 { app.deleteLastPathComponent() }
        return app
    }()

    /// This helper's version, which climbOS shows next to the chat app that started it.
    private static let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0.0"

    static func main() {
        guard let data = try? Data(contentsOf: app.appending(path: "Contents/Resources/player/mcp.json")), let guide = try? JSONDecoder().decode(JSONValue.self, from: data) else {
            FileHandle.standardError.write(Data("climbOS isn’t installed correctly. Download it again.\n".utf8)); exit(1)
        }
        let server = MCPServer(version: version, guide: guide, call: call)
        let output = DispatchQueue(label: "output")
        Thread.detachNewThread {
            while let line = readLine(strippingNewline: true) {
                guard !line.isEmpty else { continue }
                Task {
                    guard let reply = await server.handle(Data(line.utf8)) else { return }
                    output.async { try? FileHandle.standardOutput.write(contentsOf: reply + [10]) }
                }
            }
            exit(0)  // the chat app closed
        }
        dispatchMain()
    }

    @Sendable private static func call(_ app: String, _ tool: String, _ arguments: JSONValue) async -> JSONValue {
        let path = LocalSocket.path
        do {
            let request = try JSONEncoder().encode(["app": .string(app), "tool": .string(tool), "version": .string(version), "arguments": arguments] as JSONValue)
            if ["start_test", "next_job", "submit_job", "check_connection"].contains(tool) { try await openClimbOS(path) }
            return try JSONDecoder().decode(JSONValue.self, from: await LocalSocket.ask(path, request))
        } catch {
            return MCPServer.result("climbOS didn’t answer (\(error.localizedDescription)). Open climbOS on this Mac and sign in, then try again.", isError: true)
        }
    }

    /// Opens the climbOS this helper came with, behind the chat app, and waits until it listens.
    private static func openClimbOS(_ path: String) async throws {
        let ping = try JSONEncoder().encode(["tool": "ping"] as JSONValue)
        if (try? await LocalSocket.ask(path, ping)) != nil { return }
        let how = NSWorkspace.OpenConfiguration()
        how.activates = false
        how.addsToRecentItems = false
        _ = try await NSWorkspace.shared.openApplication(at: app, configuration: how)
        for _ in 0..<60 {
            if (try? await LocalSocket.ask(path, ping)) != nil { return }
            try await Task.sleep(for: .milliseconds(250))
        }
    }
}
