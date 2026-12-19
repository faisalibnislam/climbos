import AppKit
import ClimbOSKit
import Observation

/// Keeps one team's reports, screenshots and visitor sets the same here and on climbos.app.
/// Work done without a connection waits in `sync.json` and is sent later.
@MainActor @Observable
final class Sync {
    enum State: Equatable { case starting, upToDate, working(String), offline, problem(String) }

    /// What is known about one test.
    struct Mark: Codable {
        /// Played by this copy of climbOS, which is the only one that may change it.
        var here = false
        /// climbos.app knows about it.
        var recorded = false
        /// Something here has not been sent yet.
        var waiting = false
        var source = "mac"
        /// The version that was last fetched.
        var version = 0.0
        /// Screenshots that were sent.
        var sent: Set<String> = []
        var summary: CloudRun?
    }
    private struct File: Codable { var since = 0.0; var marks: [String: Mark] = [:]; var sets: Set<String> = [] }

    private(set) var state = State.starting
    private var file: File
    @ObservationIgnored private let url: URL
    @ObservationIgnored private let team: String
    @ObservationIgnored private unowned let model: AppModel
    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var isBusy = false
    @ObservationIgnored private var again = false
    @ObservationIgnored private var isClosed = false
    @ObservationIgnored private var sending: Set<UUID> = []
    /// The visits as they were last sent, so only changes go out.
    @ObservationIgnored private var visits: [UUID: [String: Int]] = [:]

    private var cloud: CloudClient { model.account.client }

    init(folder: URL, team: String, model: AppModel) {
        url = folder.appending(path: "sync.json")
        self.team = team; self.model = model
        file = (try? JSONDecoder().decode(File.self, from: Data(contentsOf: url))) ?? File()
    }

    func mark(_ id: UUID) -> Mark? { file.marks[id.cloudID] }
    /// How many reports and visitor sets still have to be sent.
    var waiting: Int { file.marks.values.count { $0.waiting } + file.sets.count }
    private func save() {
        guard !isClosed, let data = try? JSONEncoder().encode(file) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: .atomic)
    }

    // MARK: When

    /// Syncs now, and from then on every so often.
    func poke() {
        guard !isClosed else { return }
        if isBusy { again = true; return }
        loop?.cancel()
        loop = Task { [weak self] in
            while !Task.isCancelled {
                guard let wait = await self?.once() else { return }
                try? await Task.sleep(for: wait)
            }
        }
    }
    func close() { isClosed = true; loop?.cancel() }

    private var pace: Duration {
        if model.engine?.pause == .credit || model.showsRemoteTest { return .seconds(4) }
        return .seconds(NSApp.isActive || model.engine != nil ? 20 : 120)
    }

    /// One round: send what waits, then fetch what changed.
    @discardableResult func once() async -> Duration {
        guard !isBusy, !isClosed else { return pace }
        isBusy = true
        defer { isBusy = false }
        repeat {
            again = false
            do {
                try await model.account.refresh()
                var trouble: String?
                for id in file.sets { do { try await sendSet(id) } catch { trouble = try Self.keepGoing(error) ?? trouble } }
                for run in model.runs where mark(run.id)?.waiting == true && model.engine?.run.id != run.id {
                    if state != .starting { state = .working("Sending the report for \(run.host)") }
                    do { try await send(run.id) } catch { trouble = try Self.keepGoing(error) ?? trouble }
                }
                try await fetch()
                state = trouble.map(State.problem) ?? .upToDate
            } catch is CancellationError { return pace } catch let e as CloudProblem where e.isSignedOut {
                if !isClosed { model.account.expire() }
                return pace
            } catch let e as CloudProblem where e.isOffline { state = .offline } catch { state = .problem(error.localizedDescription) }
            save()
        } while again && !isClosed
        return pace
    }
    /// One report that can't be sent doesn't hold up the others; a lost connection holds up all.
    private static func keepGoing(_ error: any Error) throws -> String? {
        guard let e = error as? CloudProblem, !e.isOffline, !e.isSignedOut else { throw error }
        return e.code == gone ? nil : e.message
    }
    /// Deleted on climbos.app while it was being sent.
    private static let gone = "gone"

    // MARK: Sending

    /// A test this Mac is about to play. The credit and the limit are kept by climbos.app, so it has to know first.
    func record(_ run: Run, source: String) async throws {
        struct Known: Decodable { var uuid: String }
        let _: Known = try await cloud.get("tests.record", ["team": .string(team), "body": .string(try run.cloudBody()), "limit": .double((run.setup.spendLimit * 1_000_000).rounded()), "source": .string(source)])
        file.marks[run.id.cloudID, default: Mark()].recorded = true
        own(run.id, source: source)
    }
    /// Marks a test as played here, to be sent.
    func own(_ id: UUID, source: String) {
        file.marks[id.cloudID, default: Mark()].here = true
        file.marks[id.cloudID]?.source = source
        file.marks[id.cloudID]?.waiting = true
        save()
    }

    /// Sends what changed in a test that is being played. Problems wait for the next time.
    func sendLive(_ engine: RunEngine) async {
        do {
            try await send(engine.run.id, engine)
            if case .problem = state { state = .upToDate }
        } catch let e as CloudProblem {
            if e.isOffline { state = .offline } else if !e.isSignedOut, e.code != Self.gone { state = .problem(e.message) }
        } catch {}
    }

    private func send(_ id: UUID, _ engine: RunEngine? = nil) async throws {
        guard !sending.contains(id), let run = engine?.run ?? model.run(id) else { return }
        let live = engine.map { $0.stage != .done } ?? false
        sending.insert(id)
        defer { sending.remove(id) }
        let key = id.cloudID
        if mark(id)?.recorded != true { try await record(run, source: mark(id)?.source ?? "mac") }
        let base: [String: JSONValue] = test(id)
        struct Kept: Decodable { var deleted: Bool }
        func put(_ change: [String: JSONValue]) async throws {
            let kept: Kept = try await cloud.get("runs.save", base.merging(change) { $1 })
            if kept.deleted { model.dropped(id); throw CloudProblem(code: Self.gone, message: "") }
        }
        let changed = try run.visits.compactMap { v -> (String, String)? in
            let body = try Run.cloudVisit(v)
            return visits[id]?[v.id] == body.hashValue ? nil : (v.id, body)
        }
        for start in stride(from: 0, to: changed.count, by: 6) {
            let part = changed[start..<min(start + 6, changed.count)]
            try await put(["visits": .array(part.map { ["visit": .string($0.0), "body": .string($0.1)] })])
            for (v, body) in part { visits[id, default: [:]][v] = body.hashValue }
        }
        var head: [String: JSONValue] = ["visits": [], "body": .string(try run.cloudBody()), "done": .int(run.completed.count), "limit": .double((run.setup.spendLimit * 1_000_000).rounded())]
        if let card = Scorecard(run) { head["score"] = .double(card.overall) }
        if let words = run.analysis?.headline ?? run.failure { head["headline"] = .string(String(words.prefix(300))) }
        if let engine, live {
            file.marks[key]?.waiting = true
            head["status"] = .string(engine.pause == nil ? "running" : "paused")
            head["pause"] = switch engine.pause { case nil: .null; case .byOwner: "owner"; case .spendLimit: "limit"; case .credit: "credit" }
            head["stage"] = .string(LocalTest.words(engine))
            try await put(head)
            try await sendPictures(id)
        } else {
            // The report shows as finished only when its screenshots are there too.
            try await sendPictures(id)
            head["status"] = .string(run.status == .running ? "interrupted" : run.status.rawValue)
            try await put(head)
            file.marks[key]?.waiting = false
        }
        save()
    }

    private func sendPictures(_ id: UUID) async throws {
        let folder = model.store.directory(id), key = id.cloudID, cloud = cloud, team = team
        let names = ((try? FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))) ?? []).filter { $0.hasSuffix(".jpg") && mark(id)?.sent.contains($0) != true }.sorted()
        try await withThrowingTaskGroup(of: String.self) { group in
            var left = names[...]
            func next() {
                guard let name = left.popFirst() else { return }
                group.addTask { try await cloud.upload(Data(contentsOf: folder.appending(path: name)), as: name, run: id, team: team); return name }
            }
            for _ in 0..<4 { next() }
            while let done = try await group.next() { file.marks[key]?.sent.insert(done); next() }
        }
    }

    /// A higher limit has to be known to climbos.app before the visitors go on.
    func raiseLimit(of id: UUID, to dollars: Double) async throws {
        try await cloud.tell("runs.save", ["team": .string(team), "uuid": .string(id.cloudID), "visits": [], "limit": .double((dollars * 1_000_000).rounded())])
    }

    func changed(set id: String) { file.sets.insert(id); save(); if model.syncs { poke() } }
    private func sendSet(_ id: String) async throws {
        let set = model.sets.first { $0.id == id }
        let people: JSONValue = if let set, set != .builtIn { try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(set.people)) } else { .null }
        try await cloud.tell("people.save", ["team": .string(team), "id": .string(id), "name": .string(set?.name ?? "Deleted"), "people": people])
        if model.sets.first(where: { $0.id == id }) == set { file.sets.remove(id) }  // otherwise it changed again meanwhile
    }

    // MARK: Fetching

    private struct Whole: Decodable {
        var summary: CloudRun, test: CloudTest
        init(from decoder: any Decoder) throws { summary = try CloudRun(from: decoder); test = try CloudTest(from: decoder) }
    }

    private func fetch() async throws {
        while !isClosed {
            let c: CloudChanges = try await cloud.get("runs.changes", ["team": .string(team), "since": .double(file.since)])
            guard !isClosed else { return }
            for s in c.sets where !file.sets.contains(s.id) { model.received(s) }
            for (i, r) in c.runs.enumerated() {
                if c.runs.count > 3 { state = .working("Fetching reports, \(i + 1) of \(c.runs.count)") }
                try await receive(r)
            }
            let moved = c.now > file.since
            file.since = c.now
            save()
            guard c.more, moved else { return }
        }
    }

    private func receive(_ r: CloudRun) async throws {
        guard let id = r.id else { return }
        if r.deleted == true { file.marks[r.uuid] = nil; return model.dropped(id) }
        let old = model.run(id), known = mark(id)
        if known?.here == true, old != nil { file.marks[r.uuid]?.summary = r; return }
        if old != nil, known?.version == r.updatedAt { return }
        var args: [String: JSONValue] = ["team": .string(team), "uuid": .string(r.uuid)]
        if old != nil, let known { args["since"] = .double(known.version) }
        let whole: Whole
        do { whole = try await cloud.get("runs.get", args) } catch let e as CloudProblem where e.code == "not_found" { return }
        guard !isClosed, let run = try? Run(cloud: whole.test, summary: whole.summary, old: old) else { return }  // written by a newer climbOS
        file.marks[r.uuid] = Mark(recorded: true, source: r.source, version: whole.summary.updatedAt, summary: whole.summary)
        model.received(run)
    }

    /// A screenshot that isn't on this Mac yet.
    func picture(_ name: String, run: UUID) async -> Bool {
        guard mark(run)?.here != true, !name.isEmpty, let data = try? await cloud.picture(name, run: run, team: team) else { return false }
        return (try? model.store.save(data, as: name, run: run)) != nil
    }
    func pictures(of run: Run) async {
        guard mark(run.id)?.here != true else { return }
        let names = run.visits.flatMap { $0.steps.map(\.screenshot) }.filter { !$0.isEmpty && !FileManager.default.fileExists(atPath: model.store.image($0, run: run.id).path(percentEncoded: false)) }
        await withTaskGroup(of: Void.self) { group in
            var left = names[...]
            for _ in 0..<6 { if let n = left.popFirst() { group.addTask { _ = await self.picture(n, run: run.id) } } }
            while await group.next() != nil { if let n = left.popFirst() { group.addTask { _ = await self.picture(n, run: run.id) } } }
        }
    }

    // MARK: Other people's and the cloud's tests

    func control(_ id: UUID, _ command: String, limit: Double? = nil) async throws {
        var args: [String: JSONValue] = ["team": .string(team), "uuid": .string(id.cloudID), "command": .string(command)]
        if let limit { args["limit"] = .double((limit * 1_000_000).rounded()) }
        try await cloud.tell("runs.control", args)
        if model.syncs { poke() }
    }
    func delete(_ id: UUID) async throws {
        if mark(id)?.recorded == true {
            do { try await cloud.tell("runs.remove", ["team": .string(team), "uuid": .string(id.cloudID)]) } catch let e as CloudProblem where e.code == "not_found" {}
        }
        file.marks[id.cloudID] = nil
        save()
    }

    // MARK: Sharing

    private struct Share: Decodable { var share: String; var host: String? }
    private func link(_ s: Share?) -> URL? { s.flatMap { s in s.host.map { URL(string: "https://\($0)/\(s.share)")! } ?? cloud.base.appending(path: "r/\(s.share)") } }
    private func test(_ id: UUID) -> [String: JSONValue] { ["team": .string(team), "uuid": .string(id.cloudID)] }
    func shareLink(_ id: UUID) async throws -> URL? { link(try await cloud.ask("shares.of", test(id))) }
    func share(_ id: UUID) async throws -> URL? { link(try await cloud.get("shares.create", test(id))) }
    func unshare(_ id: UUID) async throws { try await cloud.tell("shares.remove", test(id)) }
}
