import Foundation

/// What was heard of a film or a recording on this Mac, as the page gets it. Either part is missing when it can't be trusted: the paid service then writes it down as before.
struct Heard: Codable, Equatable, Sendable {
    var speech: Speech?
    var music: Music?

    struct Speech: Codable, Equatable, Sendable { var words: [Phrase], language: String }
    /// A few words, with their times in seconds from the start of the whole file.
    struct Phrase: Codable, Equatable, Sendable { var from: Double, to: Double, text: String }
    /// `sections` are from and to of each. `loudness` is the whole piece's, in LUFS.
    struct Music: Codable, Equatable, Sendable { var bpm: Double?; var key: String?; var sections: [[Double]]; var loudness: Double? }

    /// A word as Apple's recognizer gives it, and how sure it is of it, from 0 to 1.
    struct Word: Equatable, Sendable { var from: Double, to: Double, text: String, sure: Double }
    struct Span: Equatable, Sendable { var from: Double, to: Double }
}

/// When what was heard may be believed. Apart from the listening itself, so it can be tested without a sound.
extension Heard {
    static func rounded(_ x: Double) -> Double { (x * 100).rounded() / 100 }
    private static func letters(_ w: Word) -> Double { Double(w.text.count) }
    static func sureness(_ words: some Collection<Word>) -> Double {
        let all = words.reduce(0) { $0 + letters($1) }
        return all > 0 ? words.reduce(0) { $0 + letters($1) * $1.sure } / all : 0
    }

    /// The recognizer writes something down in any language. In the wrong one it is hardly sure of any of it: 0.07 for Spanish and 0.15 for Polish heard as English, against 0.9 for English.
    static func isWrongLanguage(_ words: [Word]) -> Bool { words.reduce(0) { $0 + letters($1) } >= 120 && sureness(words) < 0.4 }
    /// All in all sure, and no longer stretch that isn't: a film may change its language halfway.
    static func isBelievable(_ words: [Word]) -> Bool {
        guard sureness(words) >= 0.6 else { return false }
        var unsure = 0
        for n in stride(from: 0, to: words.count, by: 12) { let part = words[n..<min(n + 12, words.count)]; if sureness(part) < 0.45 { unsure += part.count } }
        return Double(unsure) <= Double(words.count) * 0.15
    }

    /// Whether there are words wherever there is a voice. A second language, or a song in a film, is often left out without a sign, and visitors would never learn of it.
    static func covers(_ words: [Word], _ voices: [Span]) -> Bool {
        // A speaker's pauses belong to what is said.
        let said = joined(words.map { Span(from: $0.from, to: $0.to) }, within: 2)
        let voiced = joined(voices, within: 0), all = voiced.reduce(0) { $0 + $1.to - $1.from }
        let found = voiced.reduce(0) { sum, v in sum + said.reduce(0) { $0 + max(0, min(v.to, $1.to) - max(v.from, $1.from)) } }
        return all - found <= max(3, all * 0.1)
    }
    static func joined(_ spans: [Span], within gap: Double) -> [Span] {
        spans.sorted { $0.from < $1.from }.reduce(into: []) { out, s in
            if let last = out.last, s.from <= last.to + gap { out[out.count - 1].to = max(last.to, s.to) } else { out.append(s) }
        }
    }

    /// Short pieces, cut between words: people meet a film in steps of a few seconds, and what is said has to fall in the right one.
    static func phrases(_ words: [Word], longest: Double = 3) -> [Phrase] {
        var out: [Phrase] = [], open = false
        for w in words where !w.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            if open, let last = out.last, w.to - last.from <= longest, w.from - last.to <= 1 { out[out.count - 1].text += w.text; out[out.count - 1].to = max(last.to, w.to) }
            else { out.append(Phrase(from: w.from, to: w.to, text: w.text)) }
            open = !(w.text.trimmingCharacters(in: .whitespacesAndNewlines).last.map { ".!?。！？".contains($0) } ?? false)
        }
        return out.map { Phrase(from: rounded($0.from), to: rounded(max($0.from, $0.to)), text: $0.text.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }

    /// A drum, a bass and other instruments, in seconds. Speech has a "tempo" too when it is asked for one, 70 beats for a calm voice, so without instruments there is no music.
    /// In a film they have to play through most of it: with music in half of one, 120 beats came out as 118 and 115.
    static func isMusic(drum: Double, bass: Double, other: Double, seconds: Double, song: Bool) -> Bool {
        song ? max(drum, bass, other) >= seconds * 0.5 : max(drum, bass) >= seconds * 0.7
    }
    /// "cSharp" and "minor" as people write it.
    static func key(tonic: String, mode: String) -> String {
        let note = tonic.prefix(1).uppercased(), sign = tonic.hasSuffix("Sharp") ? " sharp" : tonic.hasSuffix("Flat") ? " flat" : ""
        return "\(note)\(sign) \(mode)"
    }

    /// The kinds of the web app (`MediaKind`). Of a song only the music is measured: sung words are written down badly, so they stay with the paid service.
    static func wantsSpeech(_ kind: String) -> Bool { kind != "song" }
    /// Clips are up to ten minutes long, and a tempo of one of them isn't the tempo of the whole.
    static func wantsMusic(_ kind: String, clips: Int) -> Bool { kind != "spoken" && clips == 1 }
}

/// What the app asks its listener, and what it says back, each a line of JSON.
enum Ear {
    struct Clip: Codable, Sendable { var path: String, from: Double }
    /// `mayFetch` lets the system get a language it doesn't have yet. climbOS's own tests never do.
    struct Ask: Codable, Sendable { var kind: String, seconds: Double, clips: [Clip], mayFetch: Bool }
    struct Say: Codable, Sendable { var p: Double?; var what: String?; var done: Heard? }
}
