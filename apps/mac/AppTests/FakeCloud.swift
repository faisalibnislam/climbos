import Foundation
import Synchronization
@testable import ClimbOS
@testable import ClimbOSKit

/// A stand-in for climbos.app that keeps one team in memory. No test reaches the real one.
final class FakeCloud: Sendable {
    struct Stored { var summary: CloudRun; var body: String; var visits: [String: String] = [:]; var images: Set<String> = [] }
    struct State {
        var offline = false, signedOut = false, proved = false, use = ModelUse()
        var team = FakeCloud.team()
        var runs: [String: Stored] = [:]
        var sets: [String: CloudSet] = [:]
        var calls: [(fn: String, args: JSONValue)] = []
        var clock = 1_000.0
    }
    let state = Mutex(State())
    let id = UUID().uuidString.lowercased()

    private static let all = Mutex<[String: FakeCloud]>([:])
    init() { Self.all.withLock { $0[id] = self } }
    var client: CloudClient {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [Wire.self]
        return CloudClient(base: URL(string: "https://\(id).test")!, session: URLSession(configuration: c))
    }
    func calls(_ fn: String) -> [JSONValue] { state.withLock { $0.calls.filter { $0.fn == fn }.map(\.args) } }

    static func team(balance: Double = 12_500_000) -> Team {
        Team(id: "team1", name: "Tidy Studio", role: "owner", balance: balance,
             defaults: TeamDefaults(spendLimit: 20_000_000, visitorCount: 10, parallel: 3))
    }
    static let person = Person(stage: "full", email: "ann@example.com", name: "Ann Reed", team: "team1", teams: [.init(id: "team1", name: "Tidy Studio", role: "owner")], invites: [], staff: true)

    private func value<T: Encodable>(_ v: T) -> JSONValue { (try? JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(v))) ?? .null }

    /// The answer to one call, or the error's code and words.
    private func answer(_ fn: String, _ a: JSONValue, _ s: inout State) -> Result<JSONValue, CloudProblem> {
        s.clock += 1
        // The session travels in a header only, as climbos.app expects.
        if a["token"] != nil || a["by"] != nil { return .failure(.init(code: "invalid", message: "Unexpected field")) }
        if fn.hasPrefix("runs.") || fn.hasPrefix("shares."), a["team"]?.string != "team1" { return .failure(.init(code: "not_found", message: "That team doesn’t exist.")) }
        let uuid = a["uuid"]?.string ?? ""
        switch fn {
        case "auth.start", "auth.signOut", "teams.setDefaults", "runs.control", "auth.chooseTeam": return .success(.null)
        case "auth.checkEmail": return .success(a["code"]?.string == "123456" ? ["ok": true, "stage": "second", "token": "session"] : ["ok": false, "message": "That code isn’t right."])
        case "auth.checkSecond": s.proved = a["code"]?.string == "654321"; return .success(a["code"]?.string == "654321" ? ["ok": true] : ["ok": false, "message": "That code isn’t right."])
        case "auth.me": return .success(value(Self.person))
        case "models.get": return .success(value(s.use))
        case "models.set":
            guard s.proved else { return .failure(.init(code: "prove", message: "Enter a code from your authenticator app.")) }
            s.use = (try? JSONDecoder().decode(ModelUse.self, from: JSONEncoder().encode(a["use"] ?? .null))) ?? s.use
            return .success(.null)
        case "admin.search": return .success(["users": [["id": "u1", "email": "ann@example.com", "name": "Ann Reed", "customKeyAllowed": false, "suspended": false]],
            "teams": [["id": "team1", "name": "Tidy Studio", "owner": "ann@example.com", "balance": 12_500_000, "customKeyAllowed": true, "hasKey": false]]])
        case "gateway.address": return .success("https://gateway.invalid")
        case "teams.get": return .success(value(s.team))
        case "tests.record":
            guard let run = try? Run.decoder.decode(Run.self, from: Data((a["body"]?.string ?? "").utf8)) else { return .failure(.init(code: "invalid", message: "That test can’t be read.")) }
            s.runs[run.id.cloudID] = Stored(summary: CloudRun(uuid: run.id.cloudID, host: run.host, status: "running", place: "mac", source: a["source"]?.string ?? "", limit: a["limit"]?.double ?? 0, updatedAt: s.clock), body: a["body"]?.string ?? "")
            return .success(["uuid": .string(run.id.cloudID)])
        case "runs.save":
            guard var r = s.runs[uuid] else { return .failure(.init(code: "not_found", message: "That test doesn’t exist.")) }
            for v in a["visits"]?.array ?? [] { r.visits[v["visit"]?.string ?? ""] = v["body"]?.string }
            if let b = a["body"]?.string { r.body = b }
            if let x = a["status"]?.string { r.summary.status = x }
            if let x = a["limit"]?.double { r.summary.limit = x }
            r.summary.updatedAt = s.clock
            s.runs[uuid] = r
            return .success(["updatedAt": .double(s.clock), "deleted": .bool(r.summary.deleted == true)])
        case "runs.uploadUrl": return .success(.string("https://\(id).test/upload"))
        case "runs.addImage": s.runs[uuid]?.images.insert(a["name"]?.string ?? ""); return .success(.null)
        case "runs.remove": s.runs[uuid]?.summary.deleted = true; s.runs[uuid]?.summary.updatedAt = s.clock; return .success(.null)
        case "runs.get":
            guard let r = s.runs[uuid], case .object(var o) = value(r.summary) else { return .failure(.init(code: "not_found", message: "That test doesn’t exist.")) }
            o["body"] = .string(r.body)
            o["visits"] = .array(r.visits.sorted { $0.key < $1.key }.map { ["visit": .string($0.key), "body": .string($0.value)] })
            return .success(.object(o))
        case "runs.changes":
            let since = a["since"]?.double ?? 0
            return .success(value(CloudChanges(now: s.clock, more: false, runs: s.runs.values.map(\.summary).filter { $0.updatedAt > since }, sets: Array(s.sets.values))))
        case "people.save": return .success(.null)
        case "shares.of": return .success(.null)
        case "shares.create": return .success(["share": "abc", "host": .null])
        default: return .failure(.init(code: "unknown", message: "Unknown function \(fn)"))
        }
    }

    private func respond(_ path: String, _ token: String?, _ body: Data) -> (Int, Data)? {
        state.withLock { s in
            if s.offline { return nil }
            if path == "/upload" { return (200, Data(#"{"storageId":"file"}"#.utf8)) }
            if path.hasPrefix("/api/images/") { return (200, Data("picture".utf8)) }
            let ask = (try? JSONDecoder().decode(JSONValue.self, from: body)) ?? .null, fn = ask["fn"]?.string ?? ""
            s.calls.append((fn, ask["args"] ?? .null))
            let open = ["auth.start", "auth.checkEmail"].contains(fn)
            let out: Result<JSONValue, CloudProblem> = !open && (s.signedOut || token != "Bearer session") ? .failure(.init(code: "signed_out", message: "Sign in to continue.")) : answer(fn, ask["args"] ?? .null, &s)
            let json: JSONValue = switch out { case .success(let v): ["value": v]; case .failure(let e): ["error": ["code": .string(e.code), "message": .string(e.message)]] }
            return (200, (try? JSONEncoder().encode(json)) ?? Data())
        }
    }

    final class Wire: URLProtocol {
        override class func canInit(with request: URLRequest) -> Bool { request.url?.host()?.hasSuffix(".test") == true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func stopLoading() {}
        override func startLoading() {
            var body = request.httpBody ?? Data()
            if let s = request.httpBodyStream {
                s.open(); defer { s.close() }
                var part = [UInt8](repeating: 0, count: 65_536)
                while case let n = s.read(&part, maxLength: part.count), n > 0 { body.append(contentsOf: part[..<n]) }
            }
            let cloud = FakeCloud.all.withLock { $0[String(request.url!.host()!.dropLast(5))] }
            guard let (status, data) = cloud?.respond(request.url!.path(), request.value(forHTTPHeaderField: "authorization"), body) else {
                client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)); return
            }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        }
    }
}
