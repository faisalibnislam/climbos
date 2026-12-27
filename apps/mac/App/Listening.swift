import Foundation

/// Hears a film or a recording on this Mac, so the paid service writes less. The page sends the small sound it has made, in pieces, and gets the words with their times and how the music goes, or nothing where the Mac can't tell.
/// The listening itself is a program of its own (Ear). The sound is a file in a private folder for as long as that takes, and is deleted whatever happens.
@MainActor final class Listening {
    /// Called at least once a second while it listens.
    var tell: (_ id: String, _ p: Double, _ what: String) -> Void = { _, _, _ in }

    private final class Job {
        let id: String, kind: String, seconds: Double, folder: URL
        var clips: [Ear.Clip] = [], file: FileHandle?, size = 0, touched = Date.now, process: Process?, stopped = false
        init(id: String, kind: String, seconds: Double, folder: URL) { self.id = id; self.kind = kind; self.seconds = seconds; self.folder = folder }
    }
    private var job: Job?
    private var watch: Task<Void, Never>?
    private let ear: URL, mayFetch: Bool, silence: Double, within: URL
    private static let name = "climbos-hear-"
    /// An hour as the page makes it is under 30 MB.
    private static let most = 100_000_000, mostClips = 6, longest = 3601.0

    /// The tests pass a listener of their own, and never let the system download a language.
    init(ear: URL = Bundle.main.bundleURL.appending(path: "Contents/Helpers/climbos-ear"), mayFetch: Bool = true, silence: Double = 30, within: URL = .temporaryDirectory) {
        self.ear = ear; self.mayFetch = mayFetch; self.silence = silence; self.within = within
        // What a crash left behind. Nobody listens yet.
        for f in (try? FileManager.default.contentsOfDirectory(at: within, includingPropertiesForKeys: nil)) ?? [] where f.lastPathComponent.hasPrefix(Self.name) { try? FileManager.default.removeItem(at: f) }
    }

    /// `do` is begin, piece, end or stop. Files are prepared one after another, so there is one job at a time, and a new one ends the one before.
    func answer(_ a: JSONValue) async throws -> Any {
        let id = a["id"]?.string ?? ""
        guard !id.isEmpty else { throw Problem("That can’t be listened to.") }
        switch a["do"]?.string {
        case "begin": try begin(id, kind: a["kind"]?.string ?? "", seconds: a["seconds"]?.double ?? 0); return NSNull()
        case "piece": try add(id, clip: a["clip"]?.int ?? -1, from: a["from"]?.double ?? 0, data: a["data"]?.string ?? ""); return NSNull()
        case "end": return try await listen(id)
        case "stop": if job?.id == id { stop() }; return NSNull()
        default: throw Problem("That can’t be listened to.")
        }
    }

    /// Ends whatever goes on, for example because the page was left.
    func stop() {
        watch?.cancel(); watch = nil
        guard let old = job else { return }
        job = nil; old.stopped = true
        old.process?.terminate()
        try? old.file?.close()
        try? FileManager.default.removeItem(at: old.folder)
    }

    private func begin(_ id: String, kind: String, seconds: Double) throws {
        stop()
        guard ["video", "song", "spoken", "audioAd"].contains(kind), seconds >= 1, seconds <= Self.longest else { throw Problem("That can’t be listened to.") }
        let folder = within.appending(path: Self.name + UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let new = Job(id: id, kind: kind, seconds: seconds, folder: folder)
        job = new
        // A page that stops in the middle of sending leaves its sound here for a minute at most.
        watch = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard !Task.isCancelled, let self, job === new, new.process == nil else { return }
                if Date.now.timeIntervalSince(new.touched) > 60 { stop(); return }
            }
        }
    }

    private func add(_ id: String, clip: Int, from: Double, data: String) throws {
        guard let job, job.id == id, job.process == nil else { throw Problem("Listening has stopped.") }
        do {
            guard let bytes = Data(base64Encoded: data), !bytes.isEmpty, job.size + bytes.count <= Self.most, clip < Self.mostClips, clip == job.clips.count || clip == job.clips.count - 1, from.isFinite, from >= 0, from < job.seconds else { throw Problem("That can’t be listened to.") }
            if clip == job.clips.count {
                try job.file?.close()
                // Apple's readers go by the name's ending.
                let url = job.folder.appending(path: "\(clip).mp4"), path = url.path(percentEncoded: false)
                guard FileManager.default.createFile(atPath: path, contents: nil, attributes: [.posixPermissions: 0o600]) else { throw Problem("This Mac has no room to listen.") }
                job.file = try FileHandle(forWritingTo: url)
                job.clips.append(.init(path: path, from: from))
            }
            try job.file?.write(contentsOf: bytes)
            job.size += bytes.count; job.touched = .now
        } catch { stop(); throw error }
    }

    private func listen(_ id: String) async throws -> Any {
        guard let job, job.id == id, job.process == nil, !job.clips.isEmpty else { throw Problem("Listening has stopped.") }
        defer { if self.job === job { stop() } }
        try job.file?.close(); job.file = nil
        let process = Process(), input = Pipe(), output = Pipe()
        process.executableURL = ear
        process.environment = ["HOME": NSHomeDirectory(), "TMPDIR": NSTemporaryDirectory(), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
        process.standardInput = input; process.standardOutput = output; process.standardError = FileHandle.nullDevice
        process.qualityOfService = .userInitiated
        try process.run()
        job.process = process  // not before it runs: a process that never ran can't be stopped
        try input.fileHandleForWriting.write(contentsOf: JSONEncoder().encode(Ear.Ask(kind: job.kind, seconds: job.seconds, clips: job.clips, mayFetch: mayFetch)) + [10])

        // It speaks twice a second. Silence means it is stuck, and it is never waited for longer than this in all: a language may have to be fetched first.
        let last = Clock(), silence = silence, over = Date.now.addingTimeInterval(480 + job.seconds / 4)
        let guardian = Task.detached { while process.isRunning { try await Task.sleep(for: .milliseconds(250)); if last.age > silence || Date.now > over { process.terminate(); return } } }
        defer { guardian.cancel(); try? input.fileHandleForWriting.close(); if process.isRunning { process.terminate() } }
        var heard: Heard?
        for await line in Self.lines(output.fileHandleForReading) {
            last.touch()
            guard let said = try? JSONDecoder().decode(Ear.Say.self, from: line) else { continue }
            if let done = said.done { heard = done; break }
            if !job.stopped, let p = said.p { tell(id, p, said.what ?? "") }
        }
        if job.stopped { throw Problem("Listening was stopped.") }
        guard let heard else { throw Problem("This Mac couldn’t listen to it.") }
        return Self.any(heard)
    }

    /// For the page, with null for what is missing.
    static func any(_ h: Heard) -> Any {
        ["speech": h.speech.map { ["words": $0.words.map { ["from": $0.from, "to": $0.to, "text": $0.text] as [String: Any] }, "language": $0.language] as [String: Any] } ?? NSNull(),
         "music": h.music.map { ["bpm": $0.bpm ?? NSNull(), "key": $0.key ?? NSNull(), "sections": $0.sections, "loudness": $0.loudness ?? NSNull()] as [String: Any] } ?? NSNull()] as [String: Any]
    }

    /// Reading blocks, so it has a thread of its own.
    private nonisolated static func lines(_ file: FileHandle) -> AsyncStream<Data> {
        AsyncStream { c in
            Thread.detachNewThread {
                var waiting = Data()
                while true {
                    let part = file.availableData
                    if part.isEmpty { break }
                    waiting.append(part)
                    while let end = waiting.firstIndex(of: 10) { c.yield(Data(waiting[..<end])); waiting = Data(waiting[(end + 1)...]) }
                }
                c.finish()
            }
        }
    }
}

/// When something was last heard.
private final class Clock: @unchecked Sendable {
    private let lock = NSLock()
    private var at = Date.now
    var age: Double { lock.withLock { Date.now.timeIntervalSince(at) } }
    func touch() { lock.withLock { at = .now } }
}
