import AppKit
import WebGradeKit

/// Speaks MCP with a chat app over standard input and output, and hands each call to WebGrade, opening it when a test starts.
@main
struct Relay {
    static func main() {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0.0"
        let server = MCPServer(version: version, call: call)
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
        guard let path = LocalSocket.path else { return MCPServer.result("WebGrade isn’t installed correctly: its shared folder is missing.", isError: true) }
        do {
            let request = try JSONEncoder().encode(["app": .string(app), "tool": .string(tool), "arguments": arguments] as JSONValue)
            if tool == "start_test" { try await openWebGrade(path) }
            return try JSONDecoder().decode(JSONValue.self, from: await LocalSocket.ask(path, request))
        } catch {
            return MCPServer.result("WebGrade didn’t answer (\(error.localizedDescription)). Open WebGrade, then start the test again.", isError: true)
        }
    }

    /// Opens the WebGrade this helper came with, behind the chat app, and waits until it listens.
    private static func openWebGrade(_ path: String) async throws {
        let ping = try JSONEncoder().encode(["tool": "ping"] as JSONValue)
        if (try? await LocalSocket.ask(path, ping)) != nil { return }
        var app = URL(filePath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        if let exact = Bundle.main.executableURL { app = exact.resolvingSymlinksInPath() }
        for _ in 0..<3 { app.deleteLastPathComponent() }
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
