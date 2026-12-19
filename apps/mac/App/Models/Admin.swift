import ClimbOSKit
import Foundation
import Observation

/// What climbOS staff can change for everyone. climbos.app checks on every call that the person works for climbOS.
@MainActor @Observable
final class Admin {
    struct Found: Decodable, Equatable {
        struct User: Decodable, Equatable, Identifiable { var id: String; var email: String; var name: String; var customKeyAllowed: Bool; var suspended: Bool }
        struct Team: Decodable, Equatable, Identifiable { var id: String; var name: String; var owner: String; var balance: Double; var customKeyAllowed: Bool; var hasKey: Bool }
        var users: [User]
        var teams: [Team]
    }
    private(set) var use: ModelUse?
    private(set) var found: Found?
    private(set) var isWorking = false
    private(set) var problem: String?
    /// A change that waits for a code from the authenticator app.
    private(set) var waiting: (() async throws -> Void)?

    @ObservationIgnored private let account: Account
    init(account: Account) { self.account = account }

    func load() async { await attempt { [self] in use = try await account.client.get("models.get"); try await look("") } }
    func search(_ text: String) async { await attempt { [self] in try await look(text) } }
    private func look(_ text: String) async throws {
        let new: Found = try await account.client.get("admin.search", ["text": .string(text)])
        guard !Task.isCancelled else { return }
        found = new
    }

    func choose(_ new: ModelUse) async {
        let old = use
        use = new  // shown at once
        await change(undo: { [self] in use = old }) { [self] in
            try await account.client.tell("models.set", ["use": new.json])
            use = new
            try? await account.refresh()
        }
    }
    func allow(team id: String, _ allowed: Bool, searching text: String) async {
        await change { [self] in try await account.client.tell("admin.allowCustomKey", ["team": .string(id), "allowed": .bool(allowed)]); try await look(text); try? await account.refresh() }
    }
    func allow(user id: String, _ allowed: Bool, searching text: String) async {
        await change { [self] in try await account.client.tell("admin.allowCustomKey", ["user": .string(id), "allowed": .bool(allowed)]); try await look(text); try? await account.refresh() }
    }

    /// Goes on with the waiting change, if the code is right.
    func prove(_ code: String) async {
        guard let waiting else { return }
        await attempt { [self] in try await account.prove(code); self.waiting = nil; try await waiting() }
    }
    func cancel() { waiting = nil; problem = nil; Task { await load() } }

    private func change(undo: () -> Void = {}, _ work: @escaping () async throws -> Void) async {
        isWorking = true; problem = nil
        defer { isWorking = false }
        do { try await work() } catch let e as CloudProblem where e.code == "prove" { waiting = work } catch { undo(); problem = error.localizedDescription }
    }
    private func attempt(_ work: () async throws -> Void) async {
        isWorking = true; problem = nil
        defer { isWorking = false }
        do { try await work() } catch is CancellationError {} catch { problem = error.localizedDescription }
    }
}

extension ModelUse {
    var json: JSONValue { ["people": .string(people), "prepare": .string(prepare), "visitors": .string(visitors), "report": .string(report)] }
}
