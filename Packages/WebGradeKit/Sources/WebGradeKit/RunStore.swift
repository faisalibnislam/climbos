import Foundation

/// Runs on disk: one folder each, with run.json and the screenshots.
public struct RunStore: Sendable {
    public let folder: URL
    public init(folder: URL) { self.folder = folder }
    public static var standard: RunStore { RunStore(folder: .applicationSupportDirectory.appending(path: "WebGrade/Runs", directoryHint: .isDirectory)) }

    public func directory(_ id: UUID) -> URL { folder.appending(path: id.uuidString, directoryHint: .isDirectory) }
    public func image(_ name: String, run: UUID) -> URL { directory(run).appending(path: name) }

    public func save(_ run: Run) throws {
        try FileManager.default.createDirectory(at: directory(run.id), withIntermediateDirectories: true)
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        try e.encode(run).write(to: directory(run.id).appending(path: "run.json"), options: .atomic)
    }
    public func save(_ data: Data, as name: String, run: UUID) throws {
        try FileManager.default.createDirectory(at: directory(run), withIntermediateDirectories: true)
        try data.write(to: image(name, run: run), options: .atomic)
    }
    public func load() -> [Run] {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .iso8601
        let folders = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return folders.compactMap { f -> Run? in
            guard let data = try? Data(contentsOf: f.appending(path: "run.json")), var run = try? d.decode(Run.self, from: data) else { return nil }
            // The app quit or crashed during this run.
            if run.status == .running { run.status = .interrupted }
            return run
        }.sorted { $0.date > $1.date }
    }
    public func delete(_ id: UUID) throws { try FileManager.default.trashItem(at: directory(id), resultingItemURL: nil) }
}
