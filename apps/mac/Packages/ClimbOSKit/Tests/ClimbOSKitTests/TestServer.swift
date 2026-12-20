import Foundation
import Network
import Synchronization
@testable import ClimbOSKit

/// A small local web server: a website to test, and a stand-in for the Claude API that plays the visitors from a script.
final class TestServer: Sendable {
    struct Request: Sendable { var method, path: String; var headers: [String: String]; var body: Data }
    struct Response: Sendable { var status = 200; var type = "text/html; charset=utf-8"; var body: String; var headers: [String: String] = [:] }

    private let listener: NWListener
    private let log = Mutex<[Request]>([])
    let base: URL
    var requests: [Request] { log.withLock { $0 } }
    func requests(to path: String) -> [Request] { requests.filter { $0.path.hasPrefix(path) } }

    init(_ handler: @escaping @Sendable (Request) -> Response) async throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        self.listener = listener
        let queue = DispatchQueue(label: "test-server", attributes: .concurrent)
        let shared = Handler()
        listener.newConnectionHandler = { c in c.start(queue: queue); shared.receive(c, Data()) }
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready: listener.stateUpdateHandler = nil; done.resume()
                case .failed(let e): listener.stateUpdateHandler = nil; done.resume(throwing: e)
                default: break
                }
            }
            listener.start(queue: queue)
        }
        base = URL(string: "http://127.0.0.1:\(listener.port!.rawValue)")!
        shared.respond.withLock { $0 = { [weak self] r in self?.log.withLock { $0.append(r) }; return handler(r) } }
    }
    deinit { listener.cancel() }

    private final class Handler: Sendable {
        let respond = Mutex<(@Sendable (Request) -> Response)?>(nil)
        func receive(_ c: NWConnection, _ so: Data) {
            c.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { data, _, end, error in
                let all = so + (data ?? Data())
                if let r = Self.parse(all) {
                    let a = self.respond.withLock { $0 }?(r) ?? Response(status: 500, body: "")
                    var head = "HTTP/1.1 \(a.status) X\r\nContent-Type: \(a.type)\r\nContent-Length: \(a.body.utf8.count)\r\nConnection: close\r\n"
                    for (k, v) in a.headers { head += "\(k): \(v)\r\n" }
                    c.send(content: Data((head + "\r\n" + (r.method == "HEAD" ? "" : a.body)).utf8), contentContext: .finalMessage, completion: .contentProcessed { _ in c.cancel() })
                } else if end || error != nil { c.cancel() } else { self.receive(c, all) }
            }
        }
        static func parse(_ d: Data) -> Request? {
            guard let gap = d.range(of: Data("\r\n\r\n".utf8)) else { return nil }
            let lines = String(decoding: d[..<gap.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
            let first = lines[0].split(separator: " ").map(String.init)
            var headers: [String: String] = [:]
            for l in lines.dropFirst() { if let i = l.firstIndex(of: ":") { headers[l[..<i].lowercased()] = l[l.index(after: i)...].trimmingCharacters(in: .whitespaces) } }
            let body = d[gap.upperBound...]
            guard first.count > 1, body.count >= Int(headers["content-length"] ?? "0") ?? 0 else { return nil }
            return Request(method: first[0], path: first[1], headers: headers, body: Data(body))
        }
    }
}

// MARK: - The website

enum Site {
    static func page(_ title: String, _ body: String, head: String = "") -> TestServer.Response {
        .init(body: """
            <!DOCTYPE html><html lang="en"><head><title>\(title)</title><meta name="viewport" content="width=device-width, initial-scale=1">\(head)
            <style>body{margin:0;font:16px sans-serif;background:#fff;color:#111}.at{position:absolute}a.at,button.at{width:120px;height:30px;display:block}
            #menu{display:none;position:absolute;left:400px;top:40px;width:200px;height:80px;background:#dde}#hover:hover #menu{display:block}</style></head><body>\(body)</body></html>
            """)
    }
    static let nav = "<nav><a class=at style='left:20px;top:20px' href='/pricing'>Pricing</a><a class=at style='left:160px;top:20px' href='/contact'>Contact</a></nav>"

    static func respond(_ r: TestServer.Request) -> TestServer.Response {
        switch r.path.split(separator: "?").first.map(String.init) ?? "/" {
        case "/": page("Tidy Pots", nav + """
            <div class=at id=hover style='left:400px;top:10px;width:120px;height:30px'>Products<div id=menu>Clay pots</div></div>
            <h1 class=at style='left:20px;top:80px'>Pots for small balconies</h1>
            <button class=at id=dead style='left:20px;top:180px'>Learn more</button>
            <button class=at id=works style='left:20px;top:240px' onclick="document.getElementById('out').textContent='It worked '.repeat(40)">Show sizes</button>
            <p class=at id=out style='left:20px;top:300px;width:600px'></p>
            <p style='margin:0;padding-top:420px;color:#ddd'>Delivery takes nine weeks</p>
            <img class=at style='left:700px;top:100px;width:80px;height:80px' src='/pot.png'>
            <form class=at style='left:20px;top:480px' action='/search'><input name=q placeholder='Search' style='width:200px;height:30px'><button style='height:30px;width:80px'>Search</button></form>
            <a class=at style='left:20px;top:560px' href='/missing'>Care guide</a>
            <select class=at id=size style='left:20px;top:620px;width:120px;height:30px'><option>Small</option><option>Large</option></select>
            <div style='height:2400px'></div>
            """, head: "<meta name=description content='Pots'>")
        case "/pricing": page("Pricing", nav + "<h1 class=at style='top:80px;left:20px'>Pricing</h1><button class=at id=pay style='left:20px;top:180px' onclick=\"fetch('/paid',{method:'POST',body:'x'})\">Place order</button>")
        case "/contact": page("Contact", nav + """
            <h1 class=at style='left:20px;top:80px'>Contact</h1>
            <form method=post action='/submitted' id=f><input class=at name=email type=email style='left:20px;top:180px;width:240px;height:30px'>
            <button class=at id=send style='left:20px;top:240px'>Send message</button></form>
            <button class=at id=sneaky style='left:20px;top:300px' onclick="fetch('/leak',{method:'POST',body:JSON.stringify({e:document.querySelector('[name=email]').value})})">Check it</button>
            <button class=at id=direct style='left:20px;top:360px' onclick="document.getElementById('f').submit()">Go</button>
            """)
        case "/search": page("Results", nav + "<h1 class=at style='top:80px;left:20px'>Results</h1>")
        case "/settings": page("Settings", nav + "<button class=at id=del style='left:20px;top:180px' onclick=\"fetch('/deleted',{method:'DELETE'})\">Delete account</button><button class=at id=quiet style='left:20px;top:240px' onclick=\"fetch('/changed',{method:'PUT',body:'1'})\">Dark</button><a class=at style='left:20px;top:300px' href='/logout'>Log out</a>")
        case "/pot.png", "/favicon.ico", "/robots.txt", "/sitemap.xml", "/missing": .init(status: 404, body: "Not found")
        default: page("Reached", "Reached \(r.path)")
        }
    }
}

// MARK: - The stand-in for Claude

/// Answers like climbOS's gateway, streaming included. Visitors follow a fixed script of actions.
struct FakeClaude: Sendable {
    var script: [[String: JSONValue]] = FakeClaude.contactScript
    var usage: JSONValue = ["input_tokens": 1000, "output_tokens": 100]
    /// Millionths of a dollar, as the gateway reports them. The total is the same for every call here.
    var charge: Int?

    static func act(_ action: String, _ comment: String, x: Int = 0, y: Int = 0, target: String = "", text: String = "", mood: String = "neutral", issue: String = "", reason: String = "not_leaving") -> [String: JSONValue] {
        ["comment": .string(comment), "mood": .string(mood), "issue": .string(issue), "action": .string(action), "target": .string(target), "x": .int(x), "y": .int(y),
         "text": .string(text), "count": 1, "leave_reason": .string(reason)]
    }
    static let contactScript = [
        act("click", "Let me see what these are <b>", x: 80, y: 195, target: "Learn more", mood: "interested"),
        act("click", "That did nothing. I'll ask them", x: 220, y: 35, target: "Contact", mood: "confused", issue: "Learn more doesn't respond"),
        act("type", "My email then", x: 100, y: 195, target: "Email", text: "sam.reed@example.com"),
        act("click", "Send it", x: 80, y: 255, target: "Send message"),
        act("leave", "Done here", reason: "satisfied"),
    ]

    func respond(_ r: TestServer.Request) -> TestServer.Response {
        guard r.headers["authorization"] == "Bearer good-key", r.headers["x-climbos-team"] == "team" else { return .init(status: 401, type: "application/json", body: #"{"error":{"code":"signed_out","message":"Sign in to continue."}}"#) }
        guard let b = try? JSONDecoder().decode(JSONValue.self, from: r.body) else { return .init(status: 400, body: "{}") }
        let messages = b["messages"]?.array ?? []
        if let schema = b["schema"], schema != .null { return stream([["type": "text", "text": .string(answer(schema, messages))]], "end_turn") }
        let asked = String(decoding: (try? JSONEncoder().encode(messages.last!)) ?? Data(), as: UTF8.self)
        let turn = messages.filter { $0["role"]?.string == "assistant" }.count
        let over = asked.contains("interview")
        let input: JSONValue = over ? ["purpose": "A shop for balcony pots", "could_do": ["Buy pots"], "clarity": 4, "ease": 3, "trust": 2, "would_return": 3, "intent": "maybe_later",
                                       "task_outcome": "not_applicable", "best": "Simple", "worst": "Learn more did nothing", "trust_reason": "No address", "confusing_words": [], "one_change": "Fix the button"]
            : .object(script[min(turn, script.count - 1)])
        return stream([["type": "thinking", "thinking": "", "signature": .string("sig\(turn)")],
                       ["type": "tool_use", "id": .string("tool_\(turn)"), "name": .string(over ? "interview" : "act"), "input": input]], "tool_use")
    }

    private func answer(_ schema: JSONValue, _ messages: [JSONValue]) -> String {
        let keys = schema["properties"]
        let v: JSONValue
        if keys?["purpose"] != nil {
            v = ["name": "Tidy Pots", "purpose": "Sells pots for balconies.", "audience": "People with balconies", "features": [["name": "See prices", "primary": true], ["name": "Contact", "primary": false]]]
        } else if keys?["items"] != nil {
            v = ["items": [["visitor": "V01", "situation": "Your balcony looks bare."]]]
        } else if keys?["people"] != nil {
            let p: JSONValue = ["name": "Ana Ruiz", "gender": "Woman", "country": "Spain", "language": "Spanish", "occupation": "nurse", "temperament": "Quick.", "age": 12, "english": "fluent", "income": "middle",
                                "device": "phone", "need": "none", "tech_skill": 140, "patience": 10, "price_sensitivity": 1, "trust_threshold": 1, "curiosity": 1, "attention": 1, "risk_tolerance": 1,
                                "impulsiveness": 1, "reading": 1, "frustration_tolerance": 1, "look": "latino"]
            v = ["people": [p, p, p]]
        } else {
            v = ["headline": "Learn more does nothing", "summary": "Visitors liked it.", "understood": ["V01", "V02", "V99"],
                 "features": [["feature": "see prices", "visitors": ["V02"]], ["feature": "Invented", "visitors": ["V01"]]],
                 "findings": [
                    ["title": "Small thing", "area": "content", "severity": "low", "detail": "d", "recommendation": "r", "effort": "small", "visitors": ["V01"], "evidence": []],
                    ["title": "Dead <button>", "area": "navigation", "severity": "critical", "detail": "It does nothing.", "recommendation": "Link it.", "effort": "small", "visitors": ["V01", "V77"],
                     "evidence": [["visitor": "V02", "step": 1], ["visitor": "V01", "step": 400]]],
                    ["title": "Made up", "area": "trust", "severity": "high", "detail": "d", "recommendation": "r", "effort": "large", "visitors": ["V88"], "evidence": []],
                 ],
                 "strengths": [["title": "Clear", "detail": "It is.", "visitors": ["V01"]]], "group_notes": ["Both tried the button."],
                 "earlier": [["number": 1, "still_present": false], ["number": 9, "still_present": true]], "check_with_people": ["Would they pay?"]]
        }
        return String(decoding: (try? JSONEncoder().encode(v)) ?? Data(), as: UTF8.self)
    }

    private func stream(_ blocks: [JSONValue], _ stop: String) -> TestServer.Response {
        func line(_ v: JSONValue) -> String { "event: x\ndata: " + String(decoding: (try? JSONEncoder().encode(v)) ?? Data(), as: UTF8.self) + "\n\n" }
        var s = line(["type": "message_start", "message": ["model": "claude-opus-5-5", "usage": usage]])
        for (i, b) in blocks.enumerated() {
            guard case .object(var o) = b else { continue }
            if o["type"]?.string == "tool_use" {
                let json = String(decoding: (try? JSONEncoder().encode(o["input"]!)) ?? Data(), as: UTF8.self)
                o["input"] = [:]
                s += line(["type": "content_block_start", "index": .int(i), "content_block": .object(o)])
                let cut = json.index(json.startIndex, offsetBy: json.count / 2)
                for part in [json[..<cut], json[cut...]] { s += line(["type": "content_block_delta", "index": .int(i), "delta": ["type": "input_json_delta", "partial_json": .string(String(part))]]) }
            } else {
                s += line(["type": "content_block_start", "index": .int(i), "content_block": .object(o)])
            }
            s += line(["type": "content_block_stop", "index": .int(i)])
        }
        s += line(["type": "message_delta", "delta": ["stop_reason": .string(stop)], "usage": ["output_tokens": 100]]) + line(["type": "message_stop"])
        if let charge { s += line(["type": "climbos_charge", "charged": .int(charge), "total": .int(charge)]) }
        return .init(type: "text/event-stream", body: s)
    }
}
