import ClimbOSKit
import CryptoKit
import Foundation
import Observation

/// Who is signed in, the team they work in and its credit. Everything in climbOS needs it.
@MainActor @Observable
final class Account {
    /// What the last visit to climbos.app said, so the app opens without an internet connection.
    private struct Saved: Codable { var person: Person; var team: Team?; var gateway: URL }
    static let teamTags = ["owner": "Owner", "admin": "Admin", "member": "Member"]

    private(set) var person: Person?
    private(set) var team: Team?
    private(set) var gateway: URL?
    /// Why the person was signed out, if they didn't do it themselves.
    private(set) var notice: String?

    @ObservationIgnored private(set) var client: CloudClient
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let writeToken: (String) -> Bool
    @ObservationIgnored var onChange: () -> Void = {}
    @ObservationIgnored private var sending: Task<Void, Never>?

    var isSignedIn: Bool { person != nil }
    var teams: [Person.Team] { person?.teams ?? [] }
    var site: URL { client.base }
    /// Credit is worked out from Claude's price, plus climbOS's share. A team with its own key pays Anthropic's price.
    var share: Double { team?.usesOwnKey == true ? 1 : ClaudeModel.share }

    init(client: CloudClient, defaults: UserDefaults, readToken: () -> String?, writeToken: @escaping (String) -> Bool) {
        self.client = client; self.defaults = defaults; self.writeToken = writeToken
        if let token = readToken(), !token.isEmpty, let data = defaults.data(forKey: "account"), let saved = try? JSONDecoder().decode(Saved.self, from: data) {
            self.client.token = token
            person = saved.person; team = saved.team; gateway = saved.gateway
        }
    }

    /// climbos.app. A development build can use a copy of it on this Mac instead.
    static var server: URL {
        #if DEBUG
        if let s = ProcessInfo.processInfo.environment["CLIMBOS_SERVER"] ?? UserDefaults.standard.string(forKey: "server"), let url = URL(string: s), isSafe(url) { return url }
        #endif
        return URL(string: "https://climbos.app")!
    }
    /// The sign-in goes only over an encrypted connection, or to this Mac.
    nonisolated static func isSafe(_ url: URL) -> Bool {
        if url.scheme == "https" { return url.host() != nil }
        #if DEBUG
        return url.scheme == "http" && ["127.0.0.1", "localhost"].contains(url.host() ?? "")
        #else
        return false
        #endif
    }

    /// Where this person keeps this team's reports. People who share a Mac never see each other's.
    func folder(in root: URL) -> URL? {
        guard let person, let team, team.id.wholeMatch(of: /[\w-]+/) != nil else { return nil }
        let name = SHA256.hash(data: Data(person.email.lowercased().utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
        return root.appending(path: "Accounts/\(name)/\(team.id)", directoryHint: .isDirectory)
    }

    // MARK: Signing in

    enum Step: Equatable { case code, setup, second, done }
    struct Wrong: LocalizedError { let errorDescription: String? }
    struct Secret: Decodable, Equatable { var secret: String; var uri: String }

    func sendCode(to email: String) async throws { notice = nil; try await client.tell("auth.start", ["email": .string(email)]) }

    func checkEmail(_ email: String, code: String) async throws -> Step {
        struct Answer: Decodable { var ok: Bool; var message: String?; var stage: String?; var token: String? }
        let a: Answer = try await client.get("auth.checkEmail", ["email": .string(email), "code": .string(code), "device": .string(Host.current().localizedName ?? "Mac")])
        guard a.ok, let token = a.token else { throw Wrong(errorDescription: a.message ?? "That code isn’t right.") }
        client.token = token
        switch a.stage {
        case "setup": return .setup
        case "second": return .second
        default: try await enter(); return .done
        }
    }
    func needsName() async throws -> Bool { try await client.get("auth.me", as: Person.self).needsName ?? false }
    func beginSetup() async throws -> Secret { try await client.get("auth.beginTotp") }
    /// Turns on the authenticator app and gives the recovery codes, which are shown once. `enter` follows.
    func confirmSetup(code: String, name: String?) async throws -> [String] {
        struct Answer: Decodable { var ok: Bool; var message: String?; var recovery: [String]? }
        var args: [String: JSONValue] = ["code": .string(code)]
        if let name { args["name"] = .string(name) }
        let a: Answer = try await client.get("auth.confirmTotp", args)
        guard a.ok, let codes = a.recovery else { throw Wrong(errorDescription: a.message ?? "That code isn’t right.") }
        return codes
    }
    func checkSecond(_ code: String) async throws {
        struct Answer: Decodable { var ok: Bool; var message: String? }
        let a: Answer = try await client.get("auth.checkSecond", ["code": .string(code)])
        guard a.ok else { throw Wrong(errorDescription: a.message ?? "That code isn’t right.") }
        try await enter()
    }
    /// A fresh code, for a change that needs one. The person is signed in already.
    func prove(_ code: String) async throws {
        struct Answer: Decodable { var ok: Bool; var message: String? }
        let a: Answer = try await client.get("auth.checkSecond", ["code": .string(code)])
        guard a.ok else { throw Wrong(errorDescription: a.message ?? "That code isn’t right.") }
    }
    /// Signing in is complete: remember it and open the team.
    func enter() async throws {
        let me: Person = try await client.get("auth.me")
        guard me.stage == "full" else { throw Wrong(errorDescription: "Signing in isn’t finished yet.") }
        guard let url = URL(string: try await client.get("gateway.address")), Self.isSafe(url) else { throw Wrong(errorDescription: "climbOS had a problem. Try again in a minute.") }
        let team: Team? = if let id = me.team { try await client.get("teams.get", ["team": .string(id)]) } else { nil }
        guard writeToken(client.token ?? "") else { throw Wrong(errorDescription: "The keychain didn’t accept your sign-in. Unlock your keychain and try again.") }
        gateway = url; person = me; self.team = team; notice = nil
        save()
        onChange()
    }
    private func save() {
        guard let person, let gateway, let data = try? JSONEncoder().encode(Saved(person: person, team: team, gateway: gateway)) else { return }
        defaults.set(data, forKey: "account")
    }
    /// Leaves a half-finished sign-in.
    func startOver() async { try? await client.tell("auth.signOut"); client.token = nil }
    func signOut() async { let old = client; forget(); try? await old.tell("auth.signOut") }
    /// The session was ended from another device, or ran out.
    func expire() { forget(); notice = "You were signed out. Sign in again to go on." }
    private func forget() {
        _ = writeToken("")
        defaults.removeObject(forKey: "account")
        client.token = nil
        person = nil; team = nil; gateway = nil; notice = nil
        onChange()
    }

    // MARK: The team

    /// Asks for the team's credit, settings and people. Throws away an answer that arrives after a change of team.
    func refresh() async throws {
        guard let id = team?.id else { return }
        let new: Team = try await client.get("teams.get", ["team": .string(id)])
        guard team?.id == id else { return }
        var kept = new
        if sending != nil { kept.defaults = team?.defaults ?? new.defaults }
        if kept != team { team = kept; save() }
    }
    /// Who the person is and which teams they are in.
    func refreshPerson() async throws {
        let me: Person = try await client.get("auth.me")
        guard person != nil, me.stage == "full" else { return }
        if me != person { person = me; save() }
        if let team, !teams.contains(where: { $0.id == team.id }) { try await open(me.team) }  // removed from the team
        else if team == nil, me.team != nil { try await open(me.team) }
    }
    private func open(_ id: String?) async throws {
        let new: Team? = if let id { try await client.get("teams.get", ["team": .string(id)]) } else { nil }
        guard person != nil else { return }
        team = new
        save()
        onChange()
    }
    func choose(_ id: String) async throws {
        guard id != team?.id else { return }
        try await client.tell("auth.chooseTeam", ["team": .string(id)])
        try await open(id)
    }
    func answer(_ invite: Person.Invite, accept: Bool) async throws {
        let joined: String? = try await client.ask("teams.answerInvite", ["id": .string(invite.id), "accept": .bool(accept)])
        person = try await client.get("auth.me")
        save()
        if let joined { try await open(joined) }
    }
    func invite(_ email: String, role: String) async throws {
        guard let team else { return }
        try await client.tell("teams.invite", ["team": .string(team.id), "email": .string(email), "role": .string(role)])
        try await refresh()
    }

    /// Changes how the team's new tests start. Shown at once, and sent after the last change.
    func setDefaults(failed: @escaping (String) -> Void, _ change: (inout TeamDefaults) -> Void) {
        guard var now = team, now.manages else { return }
        change(&now.defaults)
        guard now != team else { return }
        team = now
        sending?.cancel()
        sending = Task {
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            let d = now.defaults
            do {
                try await client.tell("teams.setDefaults", ["team": .string(now.id), "defaults": [
                    "spendLimit": .double(d.spendLimit), "visitorCount": .int(d.visitorCount), "parallel": .int(d.parallel),
                ]])
            } catch { failed("The settings couldn’t be saved. \(error.localizedDescription)") }
            guard !Task.isCancelled else { return }
            sending = nil
            try? await refresh()
        }
    }

    /// The team's own choice of models, or nil to follow climbOS's.
    func setModels(_ use: ModelUse?) async throws {
        guard let team else { return }
        try await client.tell("models.setForTeam", ["team": .string(team.id), "use": use?.json ?? .null])
        try await refresh()
    }

    /// A page of climbos.app, where the person signs in with their browser.
    func page(_ path: String) -> URL { site.appending(path: path) }
}
