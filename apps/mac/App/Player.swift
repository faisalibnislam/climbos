import Foundation

/// Runs the helper that plays tests on this Mac: the same runner as in the cloud, with its own browser. It only runs while a test does.
@MainActor final class Player {
    struct Test { let uuid: String, host: String, isChat: Bool }
    private(set) var test: Test?
    var ended: (Test, String) -> Void = { _, _ in }

    private var helper: Helper?
    private var starting: CheckedContinuation<Void, any Error>?
    private var asked: [Int: CheckedContinuation<JSONValue, Never>] = [:]
    private var count = 0
    private var awake: (any NSObjectProtocol)?
    private var goodbye: Task<Void, Never>?
    private let folder: URL

    /// A name this Mac makes up for itself, so climbOS can tell it from the person's other Macs: for a day, only the Mac that had a test goes on with it unasked.
    nonisolated static func mac(in kept: UserDefaults = .standard) -> String {
        if let name = kept.string(forKey: "macName") { return name }
        let name = UUID().uuidString
        kept.set(name, forKey: "macName")
        return name
    }
    /// The test that plays here, or that is about to.
    var playing: String? { test?.uuid ?? (starting == nil ? nil : "starting") }

    init(folder: URL = Bundle.main.resourceURL!.appending(path: "player")) { self.folder = folder }

    /// What the helper needs to send its errors to Sentry: nothing unless this build has a Sentry address (ClimbOSErrorsDSN, set in Config).
    nonisolated static func errorsEnvironment(dsn: String?, version: String) -> [String: String] {
        guard let dsn = dsn?.trimmingCharacters(in: .whitespacesAndNewlines), !dsn.isEmpty else { return [:] }
        return ["SENTRY_DSN": dsn, "CLIMBOS_ENV": "production", "CLIMBOS_RELEASE": version]
    }

    /// Returns once the test has started. After that, the website shows how it goes.
    func play(server: URL, gateway: URL, test play: JSONValue, signIn: String?) async throws {
        guard starting == nil else { throw Problem("This Mac is busy with another test. Wait for it to finish.") }
        var message: [String: JSONValue] = ["do": "play", "server": .string(Self.origin(server)), "gateway": .string(Self.origin(gateway)), "test": play]
        if let signIn { message["signIn"] = .string(signIn) }
        let body = play["body"]?.string.flatMap { try? JSONDecoder().decode(JSONValue.self, from: Data($0.utf8)) }
        isChat = body?["setup"]?["visitorModel"]?.string?.hasPrefix("chat/") == true
        try await withCheckedThrowingContinuation { c in
            starting = c
            do { try tell(.object(message)) } catch { starting = nil; c.resume(throwing: error) }
        }
    }
    private var isChat = false
    private static func origin(_ url: URL) -> String { "\(url.scheme!)://\(url.host()!)" + (url.port.map { ":\($0)" } ?? "") }

    /// `from` is the chat app. `fresh` says that it called as a new chat does first, so it holds nothing of the test yet.
    func chat(_ tool: String, _ arguments: JSONValue, from app: String = "", fresh: Bool = false) async -> JSONValue {
        guard let helper, helper.isRunning else { return MCPServer.result("No test is running. Call start_test.", isError: true) }
        count += 1
        let id = count
        return await withCheckedContinuation { c in
            asked[id] = c
            helper.send(["do": "chat", "id": .int(id), "tool": .string(tool), "arguments": arguments, "from": .string(app), "fresh": .bool(fresh)])
        }
    }

    /// What the test a chat app plays waits for, from the helper. Nil when no helper runs.
    func status() async -> JSONValue? {
        guard let helper, helper.isRunning else { return nil }
        count += 1
        let id = count
        return await withCheckedContinuation { c in
            asked[id] = c
            helper.send(["do": "status", "id": .int(id)])
        }
    }

    /// What the page asks of a copy of a website that is saved on this Mac: begin one, look how it goes, send it or drop it. The helper holds the copy, so it runs until that is over.
    func copy(_ ask: JSONValue) async -> JSONValue {
        let what = ask["do"]?.string
        guard what == "begin" || helper?.isRunning == true else { return ["problem": "That copy isn’t on this Mac any more. Save the website again."] }
        count += 1
        let id = count
        let answer = await withCheckedContinuation { c in
            asked[id] = c
            do { try tell(["do": "copy", "id": .int(id), "ask": ask]) } catch { asked.removeValue(forKey: id)?.resume(returning: ["problem": .string(error.localizedDescription)]) }
        }
        if what == "begin", answer["copy"]?.string != nil { copying = true }
        if what == "drop" || answer["file"]?.string != nil { copying = false; if test == nil, starting == nil { helper?.finish() } }
        return answer
    }
    /// Whether a website is being saved, or its copy waits to be looked over. This Mac stays awake for it, as for a test.
    private var copying = false {
        didSet {
            if let still { ProcessInfo.processInfo.endActivity(still) }
            still = copying ? ProcessInfo.processInfo.beginActivity(options: [.idleSystemSleepDisabled, .automaticTerminationDisabled], reason: "Saving a copy of a website") : nil
        }
    }
    private var still: (any NSObjectProtocol)?

    /// Gives the test back to the website, so it can go on later.
    func stop() async {
        guard let helper else { return }
        helper.finish()
        for _ in 0..<100 where helper.isRunning { try? await Task.sleep(for: .milliseconds(100)) }
        helper.kill()
    }

    private func tell(_ message: JSONValue) throws {
        goodbye?.cancel()
        if helper?.isRunning != true {
            helper = try Helper(folder: folder, heard: { [weak self] line in Task { @MainActor in self?.heard(line) } }, gone: { [weak self] h in Task { @MainActor in self?.gone(h) } })
        }
        helper!.send(message)
    }
    private func heard(_ line: Data) {
        guard let m = try? JSONDecoder().decode(JSONValue.self, from: line), let event = m["event"]?.string else { return }
        switch event {
        case "started":
            test = Test(uuid: m["uuid"]?.string ?? "", host: m["host"]?.string ?? "", isChat: isChat)
            awake = ProcessInfo.processInfo.beginActivity(options: [.idleSystemSleepDisabled, .automaticTerminationDisabled], reason: "Testing \(test!.host)")
            starting?.resume(); starting = nil
        case "refused": starting?.resume(throwing: Problem(m["message"]?.string ?? "The test couldn’t start.")); starting = nil
        case "answer": if let id = m["id"]?.int { asked.removeValue(forKey: id)?.resume(returning: m["result"] ?? .null) }
        case "ended":
            let was = test
            over()
            if let was { ended(was, m["status"]?.string ?? "") }
            // A chat app still has to fetch the result.
            let helper = helper, wait = was?.isChat == true ? 600 : 0
            goodbye = Task { try? await Task.sleep(for: .seconds(wait)); if !Task.isCancelled, !copying { helper?.finish() } }
        default: break
        }
    }
    private func over() { test = nil; if let awake { ProcessInfo.processInfo.endActivity(awake) }; awake = nil }
    /// The helper quit. If it crashed during a test, the website notices that nobody plays it and offers to go on.
    private func gone(_ h: Helper) {
        guard h === helper else { return }
        helper = nil
        copying = false
        over()
        starting?.resume(throwing: Problem("The test couldn’t start on this Mac. Open climbOS again, and if that doesn’t help, download it again.")); starting = nil
        for c in asked.values { c.resume(returning: MCPServer.result("The test was interrupted in climbOS. Open climbOS to go on with it.", isError: true)) }
        asked = [:]
    }
}

/// The helper's process. It takes and gives one line of JSON at a time, and quits when its input closes.
private final class Helper: @unchecked Sendable {
    private let process = Process(), input = Pipe(), output = Pipe(), queue = DispatchQueue(label: "app.climbos.helper")
    var isRunning: Bool { process.isRunning }

    init(folder: URL, heard: @escaping @Sendable (Data) -> Void, gone: @escaping @Sendable (Helper) -> Void) throws {
        process.executableURL = folder.appending(path: "node")
        process.arguments = [folder.appending(path: "helper.mjs").path(percentEncoded: false)]
        process.currentDirectoryURL = folder
        process.environment = ["CLIMBOS_HELPER": "1", "PLAYWRIGHT_BROWSERS_PATH": folder.appending(path: "browsers").path(percentEncoded: false), "NODE_USE_SYSTEM_CA": "1",
                               "HOME": NSHomeDirectory(), "TMPDIR": NSTemporaryDirectory(), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
            .merging(Player.errorsEnvironment(dsn: Bundle.main.infoDictionary?["ClimbOSErrorsDSN"] as? String,
                                              version: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")) { old, _ in old }
        process.standardInput = input
        process.standardOutput = output
        process.qualityOfService = .userInitiated
        try process.run()
        let reader = output.fileHandleForReading
        Thread.detachNewThread { [self] in
            var waiting = Data()
            while true {
                let part = reader.availableData
                if part.isEmpty { break }
                waiting.append(part)
                while let end = waiting.firstIndex(of: 10) { heard(Data(waiting[..<end])); waiting = Data(waiting[(end + 1)...]) }
            }
            process.waitUntilExit()
            gone(self)
        }
    }
    func send(_ message: JSONValue) {
        guard let data = try? JSONEncoder().encode(message) else { return }
        queue.async { [self] in try? input.fileHandleForWriting.write(contentsOf: data + [10]) }
    }
    func finish() { queue.async { [self] in try? input.fileHandleForWriting.close() } }
    func kill() { if process.isRunning { process.terminate() } }
}
