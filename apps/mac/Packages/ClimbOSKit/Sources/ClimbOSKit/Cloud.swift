import Foundation

/// A refusal from climbos.app, in words for the person.
public struct CloudProblem: LocalizedError, Equatable, Sendable {
    public var code: String
    public var message: String
    public init(code: String, message: String) { self.code = code; self.message = message }
    public var errorDescription: String? { message }
    public var isOffline: Bool { code == "offline" }
    public var isSignedOut: Bool { code == "signed_out" || code == "second_step" }
    static let offline = CloudProblem(code: "offline", message: "climbOS couldn’t be reached. Check your internet connection.")
}

/// Calls to climbos.app, made as this person.
public struct CloudClient: Sendable {
    public var base: URL
    public var token: String?
    let session: URLSession

    public init(base: URL, token: String? = nil, session: URLSession? = nil) {
        self.base = base; self.token = token
        if let session { self.session = session; return }
        let c = URLSessionConfiguration.ephemeral
        c.httpShouldSetCookies = false
        c.timeoutIntervalForRequest = 60
        self.session = URLSession(configuration: c)
    }

    private struct Answer<T: Decodable>: Decodable { var value: T?; var error: Problem?; struct Problem: Decodable { var code: String; var message: String } }

    /// The answer, or nil when there is none.
    public func ask<T: Decodable>(_ fn: String, _ args: [String: JSONValue] = [:], timeout: Double = 60, as type: T.Type = T.self) async throws -> T? {
        var r = URLRequest(url: base.appending(path: "api/rpc"))
        r.httpMethod = "POST"
        r.timeoutInterval = timeout
        r.setValue("application/json", forHTTPHeaderField: "content-type")
        r.setValue("mac", forHTTPHeaderField: "x-climbos-client")
        if let token { r.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
        r.httpBody = try JSONEncoder().encode(JSONValue.object(["fn": .string(fn), "args": .object(args)]))
        let data = try await send(r).0
        guard let answer = try? JSONDecoder().decode(Answer<T>.self, from: data) else { throw CloudProblem(code: "server", message: "climbOS had a problem. Try again in a minute.") }
        if let e = answer.error { throw CloudProblem(code: e.code, message: e.message) }
        return answer.value
    }
    /// The answer, when there must be one.
    public func get<T: Decodable>(_ fn: String, _ args: [String: JSONValue] = [:], timeout: Double = 60, as type: T.Type = T.self) async throws -> T {
        guard let v = try await ask(fn, args, timeout: timeout, as: type) else { throw CloudProblem(code: "server", message: "climbOS had a problem. Try again in a minute.") }
        return v
    }
    public func tell(_ fn: String, _ args: [String: JSONValue] = [:]) async throws { _ = try await ask(fn, args, as: JSONValue.self) }

    private func send(_ r: URLRequest) async throws -> (Data, HTTPURLResponse?) {
        do {
            let (data, response) = try await session.data(for: r)
            return (data, response as? HTTPURLResponse)
        } catch let e as URLError { throw e.code == .cancelled ? CancellationError() : CloudProblem.offline }
    }

    /// A screenshot of a test that ran somewhere else.
    public func picture(_ name: String, run: UUID, team: String) async throws -> Data? {
        var r = URLRequest(url: base.appending(path: "api/images/\(run.cloudID)/\(name)").appending(queryItems: [URLQueryItem(name: "team", value: team)]))
        if let token { r.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
        let (data, response) = try await send(r)
        return response?.statusCode == 200 ? data : nil
    }
    public func download(_ url: URL) async throws -> Data? {
        let (data, response) = try await send(URLRequest(url: url))
        return response?.statusCode == 200 ? data : nil
    }
    /// Sends a screenshot and gives it its name in the test.
    public func upload(_ data: Data, as name: String, run: UUID, team: String) async throws {
        let address: String = try await get("runs.uploadUrl", ["team": .string(team), "uuid": .string(run.cloudID)])
        guard let url = URL(string: address) else { throw CloudProblem.offline }
        var r = URLRequest(url: url)
        r.httpMethod = "POST"
        r.setValue("image/jpeg", forHTTPHeaderField: "content-type")
        r.httpBody = data
        struct Stored: Decodable { var storageId: String }
        guard let file = try? JSONDecoder().decode(Stored.self, from: try await send(r).0) else { throw CloudProblem(code: "server", message: "A screenshot couldn’t be sent.") }
        try await tell("runs.addImage", ["team": .string(team), "uuid": .string(run.cloudID), "name": .string(name), "file": .string(file.storageId)])
    }
}

extension UUID {
    /// The web app writes test ids in small letters.
    public var cloudID: String { uuidString.lowercased() }
}

// MARK: - What climbos.app answers

/// Who is signed in.
public struct Person: Codable, Sendable, Equatable {
    public struct Team: Codable, Sendable, Equatable, Identifiable { public var id: String; public var name: String; public var role: String }
    public struct Invite: Codable, Sendable, Equatable, Identifiable { public var id: String; public var team: String; public var role: String }
    /// "full", or the step of signing in that is still open: "setup" or "second".
    public var stage: String
    public var email: String
    public var needsName: Bool?
    public var name: String?
    public var team: String?
    public var teams: [Team]?
    public var invites: [Invite]?
    /// Works for climbOS. climbos.app checks this again on every admin call.
    public var staff: Bool?
    public init(stage: String, email: String, name: String? = nil, team: String? = nil, teams: [Team]? = nil, invites: [Invite]? = nil, staff: Bool? = nil) {
        self.staff = staff
        self.stage = stage; self.email = email; self.name = name; self.team = team; self.teams = teams; self.invites = invites
    }
}

/// How a team's new tests start. Amounts are in millionths of a dollar.
public struct TeamDefaults: Codable, Sendable, Equatable {
    public var spendLimit: Double, visitorCount: Int, parallel: Int
    public init(spendLimit: Double, visitorCount: Int, parallel: Int) {
        self.spendLimit = spendLimit; self.visitorCount = visitorCount; self.parallel = parallel
    }
}

public struct Team: Codable, Sendable, Equatable {
    public struct Key: Codable, Sendable, Equatable { public var allowed: Bool; public var tail: String?; public init(allowed: Bool, tail: String?) { self.allowed = allowed; self.tail = tail } }
    public struct Look: Codable, Sendable, Equatable { public var on: Bool; public var company: String; public var color: String; public var website: String; public var footer: String; public var logo: String? }
    public struct Member: Codable, Sendable, Equatable, Identifiable { public var id: String, name: String, email: String, role: String }
    public struct Invite: Codable, Sendable, Equatable, Identifiable { public var id: String, email: String, role: String }
    public var id: String, name: String, role: String
    public var people: [Member]?, invites: [Invite]?
    /// Millionths of a dollar.
    public var balance: Double, held: Double
    public var defaults: TeamDefaults
    /// Which model does which job. Shown only to a team that may choose; everyone else deals only in credit.
    public var use: ModelUse
    public var models: Bool, ownModels: Bool
    public var customKey: Key
    public var branding: Look?
    public init(id: String, name: String, role: String, balance: Double, held: Double = 0, defaults: TeamDefaults, use: ModelUse = ModelUse(), models: Bool = false, ownModels: Bool = false, customKey: Key = Key(allowed: false, tail: nil), branding: Look? = nil) {
        self.id = id; self.name = name; self.role = role; self.balance = balance; self.held = held; self.defaults = defaults; self.use = use; self.models = models; self.ownModels = ownModels; self.customKey = customKey; self.branding = branding
    }
    /// The team pays Anthropic itself instead of using credit.
    public var usesOwnKey: Bool { customKey.allowed && customKey.tail != nil }
    public var manages: Bool { role != "member" }
    public var credit: Double { balance / 1_000_000 }
}

/// A test as climbos.app lists it.
public struct CloudRun: Codable, Sendable, Equatable {
    public var uuid: String, host: String, status: String
    public var pause: String?, stage: String?
    public var place: String, source: String
    public var date: Double, visitors: Int, done: Int, charged: Double, limit: Double, updatedAt: Double
    public var deleted: Bool?
    public init(uuid: String, host: String, status: String, pause: String? = nil, stage: String? = nil, place: String = "cloud", source: String = "web", date: Double = 0, visitors: Int = 0, done: Int = 0,
                charged: Double = 0, limit: Double = 0, updatedAt: Double = 0) {
        self.uuid = uuid; self.host = host; self.status = status; self.pause = pause; self.stage = stage; self.place = place; self.source = source; self.date = date; self.visitors = visitors; self.done = done
        self.charged = charged; self.limit = limit; self.updatedAt = updatedAt
    }
    public var id: UUID? { UUID(uuidString: uuid) }
    public var isLive: Bool { ["queued", "running", "paused"].contains(status) }
}

public struct CloudSet: Codable, Sendable { public var id: String; public var name: String; public var people: String; public var deleted: Bool }
public struct CloudChanges: Codable, Sendable { public var now: Double; public var more: Bool; public var runs: [CloudRun]; public var sets: [CloudSet] }
public struct CloudTest: Codable, Sendable {
    public struct Visit: Codable, Sendable { public var visit: String; public var body: String }
    public var body: String, visits: [Visit]
}

// MARK: - Tests, the way climbos.app keeps them

extension Run {
    private static let encoder: JSONEncoder = { let e = JSONEncoder(); e.dateEncodingStrategy = .iso8601; e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]; return e }()
    static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { decoder in
            let s = try decoder.singleValueContainer().decode(String.self)
            if let date = (try? Date(s, strategy: .iso8601)) ?? (try? Date(s, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Not a date: \(s)"))
        }
        return d
    }()

    /// The test without its visits, which are kept one by one.
    public func cloudBody() throws -> String {
        var bare = self
        bare.visits = []
        guard case .object(var o) = try JSONDecoder().decode(JSONValue.self, from: Self.encoder.encode(bare)) else { return "" }
        o["id"] = .string(id.cloudID)
        if let previousRun { o["previousRun"] = .string(previousRun.cloudID) }
        return String(decoding: try Self.encoder.encode(JSONValue.object(o)), as: UTF8.self)
    }
    public static func cloudVisit(_ v: Visit) throws -> String { String(decoding: try encoder.encode(v), as: UTF8.self) }

    /// Puts a test from climbos.app together. `old` has the visits that were not sent again.
    public init(cloud: CloudTest, summary: CloudRun, old: Run?) throws {
        self = try Self.decoder.decode(Run.self, from: Data(cloud.body.utf8))
        var stored: [String: Visit] = [:]
        for v in old?.visits ?? [] { stored[v.id] = v }
        for v in cloud.visits { stored[v.visit] = try Self.decoder.decode(Visit.self, from: Data(v.body.utf8)) }
        visits = Run(id: id, date: date, setup: setup).visits.map { stored[$0.id] ?? $0 }
        status = summary.isLive ? .running : RunStatus(rawValue: summary.status) ?? .interrupted
        setup.spendLimit = summary.limit / 1_000_000
        spent = max(spent, summary.charged / 1_000_000)
    }
}

extension ClaudeModel {
    /// Credit costs 50% more than Claude does. A team on its own Anthropic key pays Anthropic's price.
    public static let share = 1.5
}
