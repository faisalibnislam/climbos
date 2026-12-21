import Foundation

/// Just enough TOML to find, replace or add one MCP server in Codex's config.toml. Every other line stays as it was, comments included.
///
/// A server can be written as its own table (`[mcp_servers.x]`), as an inline table (`x = { … }` under `[mcp_servers]`) or as dotted
/// keys (`x.command = …`), and values can run over several lines. The scanner follows strings, arrays and inline tables so a `[`
/// inside them is never taken for a table header.
enum TOML {
    struct Line {
        let text: Substring
        /// The key path a line belongs to: a header's own path, or its table's path plus the key. Empty for blank and comment lines.
        let path: [String]
        let isHeader: Bool, isComment: Bool
        /// A later line of a value that started on an earlier line.
        let isContinuation: Bool
    }

    /// Splits a dotted key or header on dots outside quotes, without the quotes.
    static func keyPath(_ s: Substring) -> [String] {
        var parts: [String] = [], current = "", quote: Character?
        for c in s {
            if let q = quote { if c == q { quote = nil } else { current.append(c) }; continue }
            switch c {
            case "\"", "'": quote = c
            case ".": parts.append(current.trimmingCharacters(in: .whitespaces)); current = ""
            default: current.append(c)
            }
        }
        parts.append(current.trimmingCharacters(in: .whitespaces))
        return parts
    }

    /// Reads the file line by line, keeping track of open strings and brackets.
    static func lines(_ text: String) -> [Line] {
        var out: [Line] = [], table: [String] = [], owner: [String] = []
        var multi: String?  // an open """ or ''' string
        var depth = 0  // open [ or { of a value
        for raw in text.split(separator: "\n", omittingEmptySubsequences: false) {
            if multi != nil || depth > 0 {
                scan(raw[...], &multi, &depth)
                out.append(Line(text: raw, path: owner, isHeader: false, isComment: false, isContinuation: true))
                continue
            }
            let t = raw.drop { $0 == " " || $0 == "\t" }
            if t.isEmpty || t.hasPrefix("#") {
                out.append(Line(text: raw, path: [], isHeader: false, isComment: true, isContinuation: false))
            } else if t.hasPrefix("[") {
                let inner = t.drop { $0 == "[" }
                var end = inner.startIndex, quote: Character?
                while end < inner.endIndex {
                    let c = inner[end]
                    if let q = quote { if c == q { quote = nil } } else if c == "\"" || c == "'" { quote = c } else if c == "]" { break }
                    end = inner.index(after: end)
                }
                table = keyPath(inner[inner.startIndex..<end])
                owner = table
                out.append(Line(text: raw, path: table, isHeader: true, isComment: false, isContinuation: false))
            } else {
                var at = t.startIndex, quote: Character?
                while at < t.endIndex {
                    let c = t[at]
                    if let q = quote { if c == q { quote = nil } } else if c == "\"" || c == "'" { quote = c } else if c == "=" { break }
                    at = t.index(after: at)
                }
                owner = table + keyPath(t[t.startIndex..<at])
                if at < t.endIndex { scan(t[t.index(after: at)...], &multi, &depth) }
                out.append(Line(text: raw, path: owner, isHeader: false, isComment: false, isContinuation: false))
            }
        }
        return out
    }

    /// Follows a value's characters: strings, comments and brackets.
    private static func scan(_ s: Substring, _ multi: inout String?, _ depth: inout Int) {
        var i = s.startIndex
        func rest(_ p: String) -> Bool { s[i...].hasPrefix(p) }
        while i < s.endIndex {
            if let m = multi {
                if rest(m) { multi = nil; i = s.index(i, offsetBy: 3); continue }
                if m == "\"\"\"", s[i] == "\\" { i = s.index(i, offsetBy: 2, limitedBy: s.endIndex) ?? s.endIndex; continue }
                i = s.index(after: i); continue
            }
            let c = s[i]
            if rest("\"\"\"") || rest("'''") { multi = String(s[i..<s.index(i, offsetBy: 3)]); i = s.index(i, offsetBy: 3); continue }
            if c == "\"" || c == "'" {  // a one-line string
                var j = s.index(after: i)
                while j < s.endIndex, s[j] != c { if c == "\"", s[j] == "\\" { j = s.index(j, offsetBy: 2, limitedBy: s.endIndex) ?? s.endIndex; continue }; j = s.index(after: j) }
                i = j < s.endIndex ? s.index(after: j) : j; continue
            }
            if c == "#" { return }
            if c == "[" || c == "{" { depth += 1 } else if c == "]" || c == "}" { depth = max(0, depth - 1) }
            i = s.index(after: i)
        }
    }

    private static func isOurs(_ path: [String], _ name: String) -> Bool { path.count >= 2 && path[0] == "mcp_servers" && path[1] == name }

    /// Whether the server is there, and the command it starts.
    static func entry(_ text: String, _ name: String) -> (exists: Bool, command: String?) {
        var exists = false, command: String?
        for line in lines(text) where isOurs(line.path, name) && !line.isContinuation {
            exists = true
            if line.path.count == 3, line.path[2] == "command" { command = command ?? firstString(after: "=", in: line.text) }
            if line.path.count == 2, !line.isHeader, let r = line.text.range(of: #"\bcommand\s*=\s*"#, options: .regularExpression) {
                command = command ?? firstString(after: nil, in: line.text[r.upperBound...])
            }
        }
        return (exists, command)
    }
    /// The first basic or literal string after `marker`.
    private static func firstString(after marker: String?, in s: Substring) -> String? {
        var rest = s
        if let marker, let r = s.range(of: marker) { rest = s[r.upperBound...] }
        rest = rest.drop { $0 == " " || $0 == "\t" }
        if rest.hasPrefix("'"), let end = rest.dropFirst().firstIndex(of: "'") { return String(rest[rest.index(after: rest.startIndex)..<end]) }
        guard rest.hasPrefix("\"") else { return nil }
        var j = rest.index(after: rest.startIndex)
        while j < rest.endIndex, rest[j] != "\"" { if rest[j] == "\\" { j = rest.index(j, offsetBy: 2, limitedBy: rest.endIndex) ?? rest.endIndex; continue }; j = rest.index(after: j) }
        guard j < rest.endIndex else { return nil }
        return try? JSONDecoder().decode(String.self, from: Data(rest[rest.startIndex...j].utf8))
    }

    static func quoted(_ s: String) -> String {
        let data = (try? JSONEncoder().encode(s)) ?? Data("\"\"".utf8)
        return String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\\/", with: "/")
    }

    /// Takes out every line of the server, however it was written, then adds it as its own table at the end.
    /// Comments just before the next table stay with that table.
    static func upsert(_ text: String, _ name: String, _ values: [String: Any]) -> String {
        var kept: [Substring] = [], held: [Substring] = [], inside = false
        for line in lines(text) {
            if line.isComment {
                if inside { held.append(line.text) } else { kept.append(line.text) }
                continue
            }
            let ours = isOurs(line.path, name)
            if line.isHeader { inside = ours }
            if ours { held = []; continue }  // comments between the server's own keys go with it
            // No second blank line where the server was.
            if kept.last.map({ $0.trimmingCharacters(in: .whitespaces).isEmpty }) == true { held = Array(held.drop { $0.trimmingCharacters(in: .whitespaces).isEmpty }) }
            kept += held; held = []
            kept.append(line.text)
        }
        while kept.last?.trimmingCharacters(in: .whitespaces).isEmpty == true { kept.removeLast() }
        var table = ["[mcp_servers.\(name)]"]
        for key in values.keys.sorted() {
            if let s = values[key] as? String { table.append("\(key) = \(quoted(s))") }
            else if let a = values[key] as? [String] { table.append("\(key) = [\(a.map(quoted).joined(separator: ", "))]") }
        }
        return (kept.isEmpty ? "" : kept.joined(separator: "\n") + "\n\n") + table.joined(separator: "\n") + "\n"
    }
}
