import ClimbOSKit

/// A test that is under way, here or somewhere else.
@MainActor
protocol LiveTest {
    var run: Run { get }
    var stage: String { get }
    /// Visitors are browsing, so progress can be counted.
    var isVisiting: Bool { get }
    var pause: RunEngine.Pause? { get }
    var isEnding: Bool { get }
    /// Where it runs, when it can't be controlled from here.
    var place: String? { get }
    func halt() async
    func goOn(limit: Double?) async
    func finish() async
    func stop() async
}
extension LiveTest { var spendLimit: Double { run.setup.spendLimit } }

/// A test this Mac plays.
struct LocalTest: LiveTest {
    let engine: RunEngine
    let model: AppModel
    var run: Run { engine.run }
    var stage: String { Self.words(engine) }
    var isVisiting: Bool { engine.stage == .visiting }
    var pause: RunEngine.Pause? { engine.pause }
    var isEnding: Bool { engine.isEnding }
    var place: String? { nil }

    static func words(_ engine: RunEngine) -> String {
        let who = engine.run.setup.chatApp ?? "Claude", n = engine.run.visits.count
        if engine.isEnding, engine.stage == .visiting { return "Finishing" }
        return switch engine.stage {
        case .checking(let what): what
        case .understanding: "\(who) is reading the site"
        case .visiting: "\(engine.run.completed.count) of \(n) visitor\(n == 1 ? "" : "s") done"
        case .writing: "\(who) is writing the report"
        case .done: "Done"
        }
    }
    func halt() async { engine.pauseByOwner() }
    func goOn(limit: Double?) async {
        if let limit {
            do { try await model.sync?.raiseLimit(of: run.id, to: limit) } catch { return model.problem = "The limit couldn’t be raised. \(error.localizedDescription)" }
        }
        engine.resume(limit: limit)
    }
    func finish() async { engine.finishNow() }
    func stop() async { engine.cancel() }
}

/// A test in the cloud, or on a teammate's Mac, as climbos.app last described it.
struct RemoteTest: LiveTest {
    let run: Run
    let info: CloudRun
    let model: AppModel
    var isVisiting: Bool { run.site != nil && run.completed.count < run.visits.count && run.visits.contains { $0.status != .waiting } }
    var stage: String {
        if info.status == "queued" { return "Waiting for a free spot" }
        return isVisiting ? "\(run.completed.count) of \(run.visits.count) visitors done" : info.stage.flatMap { $0.isEmpty ? nil : $0 } ?? "Getting ready"
    }
    var pause: RunEngine.Pause? {
        guard info.status == "paused" else { return nil }
        return switch info.pause { case "limit": .spendLimit; case "credit": .credit; default: .byOwner }
    }
    var isEnding: Bool { false }
    var place: String? { info.place == "mac" ? "Playing on another Mac" : nil }

    private func control(_ command: String, limit: Double? = nil) async {
        do { try await model.sync?.control(run.id, command, limit: limit) } catch { model.problem = error.localizedDescription }
    }
    func halt() async { await control("pause") }
    func goOn(limit: Double?) async { await control("resume", limit: limit) }
    func finish() async { await control("finish") }
    func stop() async { await control("cancel") }
}
