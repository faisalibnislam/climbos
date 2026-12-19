import Foundation
import Observation

/// Carries out one test: checks the site, sends the visitors, then writes the report.
@MainActor @Observable
public final class RunEngine {
    public enum Stage: Equatable, Sendable { case checking(String), understanding, visiting, writing, done }
    public enum Pause: Equatable, Sendable { case byOwner, spendLimit, credit }

    public private(set) var run: Run
    public private(set) var stage: Stage = .checking("Opening the site")
    public private(set) var pause: Pause?
    public private(set) var isEnding = false
    public var spendLimit: Double { run.setup.spendLimit }

    @ObservationIgnored private let client: any Brain
    @ObservationIgnored private let store: RunStore
    @ObservationIgnored private let signIn: SignInState?
    @ObservationIgnored private let previous: Run?
    @ObservationIgnored private var waiters: [CheckedContinuation<Void, Never>] = []
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var visitors: Task<Void, Error>?

    public init(setup: TestSetup, client: any Brain, store: RunStore, signIn: SignInState? = nil, previous: Run? = nil) {
        var new = Run(setup: setup)
        new.previousRun = previous?.id
        run = new
        self.client = client; self.store = store; self.signIn = signIn; self.previous = previous
    }

    /// Picks up a run that was interrupted: writes its report from the visitors who finished.
    public init(resuming old: Run, client: any Brain, store: RunStore, previous: Run?) {
        var old = old
        old.status = .running
        old.failure = nil
        old.previousRun = previous?.id
        run = old
        stage = .writing
        signIn = nil
        self.client = client; self.store = store; self.previous = previous
    }

    // MARK: Control

    public func start() { if task == nil { task = Task { await work() } } }
    public func wait() async { await task?.value }
    public func pauseByOwner() { if pause == nil, stage != .done { pause = .byOwner } }
    public func resume(limit: Double? = nil) {
        if let limit { run.setup.spendLimit = limit }
        pause = nil
        let w = waiters; waiters = []
        w.forEach { $0.resume() }
    }
    /// Stops the visitors who are still browsing and reports on the finished ones.
    public func finishNow() {
        guard stage != .writing, stage != .done else { return }
        isEnding = true
        visitors?.cancel()
        resume()
    }
    /// Ends everything without a report. Finished visits are kept.
    public func cancel() {
        isEnding = true
        task?.cancel()
        visitors?.cancel()
        resume()
    }

    /// Puts the engine in a given state so a screen can be drawn in tests.
    func show(_ stage: Stage, pause: Pause?) { self.stage = stage; self.pause = pause }

    private struct Gate: SpendGate {
        let engine: RunEngine
        /// The report is allowed past the limit: the owner chose to finish, and the visits are already paid for.
        let ignoresLimit: Bool
        func pass() async throws { try await engine.pass(ignoresLimit: ignoresLimit) }
        func add(_ reply: ClaudeReply) async { await engine.add(reply) }
    }
    /// The service knows what the test cost so far. Calls can finish out of order, so the amount only grows.
    private func add(_ reply: ClaudeReply) {
        run.spent = max(run.spent + (reply.charged ?? reply.usage.cost(.named(reply.model))), reply.total ?? 0)
    }
    /// Waits for the person when the credit or the limit doesn't cover a call, then asks again.
    private struct Waiting: Brain {
        let engine: RunEngine
        let brain: any Brain
        func send(model: ClaudeModel, system: [JSONValue], messages: [JSONValue], tools: [JSONValue], schema: JSONValue?, effort: String, maxTokens: Int) async throws -> ClaudeReply {
            while true {
                do { return try await brain.send(model: model, system: system, messages: messages, tools: tools, schema: schema, effort: effort, maxTokens: maxTokens) }
                catch ClaudeError.needsCredit { try await engine.hold(.credit) }
                catch ClaudeError.needsLimit { try await engine.hold(.spendLimit) }
            }
        }
    }
    private func brain(pastLimit: Bool) -> any Brain { Waiting(engine: self, brain: client.paid(by: run.id, pastLimit: pastLimit)) }
    private func hold(_ why: Pause) async throws {
        try Task.checkCancellation()
        if pause == nil { pause = why }
        await withCheckedContinuation { waiters.append($0) }
        try Task.checkCancellation()
    }
    private func pass(ignoresLimit: Bool) async throws {
        while true {
            try Task.checkCancellation()
            if pause == nil, !ignoresLimit, run.spent >= run.setup.spendLimit { pause = .spendLimit }
            guard pause != nil else { return }
            await withCheckedContinuation { waiters.append($0) }
        }
    }

    // MARK: Work

    private func work() async {
        do {
            if stage != .writing { try await visit() }
            try await report()
            run.status = .finished
        } catch {
            run.status = run.completed.isEmpty ? .failed : .interrupted
            if !(error is CancellationError) { run.failure = error.localizedDescription }
        }
        for i in run.visits.indices where [.waiting, .browsing, .interview].contains(run.visits[i].status) { run.visits[i].status = .stopped }
        pause = nil
        stage = .done
        do { try store.save(run) } catch { run.failure = "The report couldn’t be saved: \(error.localizedDescription)" }
    }

    private func visit() async throws {
        try store.save(run)
        let gate = Gate(engine: self, ignoresLimit: false)
        let analyst = Analyst(client: brain(pastLimit: false), model: .named(run.setup.prepareModel ?? run.setup.reportModel), gate: gate)
        let audit = try await TechnicalAudit(url: run.setup.url, signedIn: run.setup.signedIn, signIn: signIn).run { stage = .checking($0) }
        run.audit = audit.audit
        try store.save(audit.homeDesktop, as: "home-desktop.jpg", run: run.id)
        try store.save(audit.homePhone, as: "home-phone.jpg", run: run.id)

        stage = .understanding
        let site = try await analyst.profile(audit.audit, desktop: audit.homeDesktop, phone: audit.homePhone)
        run.site = site
        if run.setup.mode == .motivation {
            let situations = try await analyst.situations(run.visits, site: site)
            for i in run.visits.indices { run.visits[i].situation = situations[run.visits[i].id] ?? "A link to this website caught your eye while you were online." }
        }
        try store.save(run)

        stage = .visiting
        let group = Task { try await sendVisitors(gate) }
        visitors = group
        if isEnding { group.cancel() }
        do { try await withTaskCancellationHandler { try await group.value } onCancel: { group.cancel() } } catch is CancellationError where isEnding {}
        try Task.checkCancellation()
    }

    private func sendVisitors(_ gate: Gate) async throws {
        let id = run.id, store = store
        let agent = VisitorAgent(client: brain(pastLimit: false), setup: run.setup, gate: gate, signIn: signIn,
                                 save: { try store.save($0, as: $1, run: id) }, update: { [weak self] v in self?.update(v) })
        try await withThrowingTaskGroup(of: Visit.self) { group in
            var waiting = run.visits[...]
            for _ in 0..<max(1, run.setup.parallelVisitors) {
                if let visit = waiting.popFirst() { group.addTask { try await self.send(visit, agent) } }
            }
            while let done = try await group.next() {
                update(done)
                try store.save(run)
                if let visit = waiting.popFirst() { group.addTask { try await self.send(visit, agent) } }
            }
        }
    }

    /// One visitor's failure doesn't end the test, unless it would hit every visitor, such as a rejected key.
    private func send(_ visit: Visit, _ agent: VisitorAgent) async throws -> Visit {
        do { return try await agent.run(visit) } catch {
            try Task.checkCancellation()
            if let e = error as? ClaudeError, e.stopsRun { throw e }
            var failed = run.visit(visit.id) ?? visit
            failed.status = .failed(error.localizedDescription)
            return failed
        }
    }

    private func update(_ visit: Visit) {
        if let i = run.visits.firstIndex(where: { $0.id == visit.id }) { run.visits[i] = visit }
    }

    private struct NobodyFinished: LocalizedError {
        var reason: String?
        var errorDescription: String? { "No visitor finished, so there is nothing to report." + (reason.map { " The first problem was: \($0)" } ?? "") }
    }

    private func report() async throws {
        guard let site = run.site, let audit = run.audit, !run.completed.isEmpty else {
            throw NobodyFinished(reason: run.visits.lazy.compactMap { if case .failed(let m) = $0.status { m } else { nil } }.first)
        }
        stage = .writing
        let analyst = Analyst(client: brain(pastLimit: true), model: .named(run.setup.reportModel), gate: Gate(engine: self, ignoresLimit: true))
        run.analysis = try await analyst.analyse(run, site: site, audit: audit, previous: previous?.analysis)
    }

    /// Writes visitors for an audience the owner described.
    public static func tailoredVisitors(audience: String, count: Int, client: any Brain, model: String) async throws -> [Persona] {
        struct Open: SpendGate { func pass() async throws {}; func add(_ reply: ClaudeReply) async {} }
        return try await Analyst(client: client, model: .named(model), gate: Open()).people(audience: audience, count: count)
    }
}
