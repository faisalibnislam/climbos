import AVFoundation
import Foundation
import Speech
import Testing
@testable import ClimbOS

/// Listening on this Mac. The sounds are made here, with the system's voices and a few sines, and no test lets the system fetch a language.
@MainActor @Suite(.serialized) struct ListeningTests {
    private func folder() throws -> URL {
        let url = URL.temporaryDirectory.appending(path: "climbos-test-\(UUID().uuidString.prefix(8))", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }
    private func left(in folder: URL) -> [String] { ((try? FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))) ?? []).filter { $0.hasPrefix("climbos-hear-") } }
    private func run(_ tool: String, _ arguments: [String]) throws {
        let p = Process()
        p.executableURL = URL(filePath: tool); p.arguments = arguments
        try p.run(); p.waitUntilExit()
        #expect(p.terminationStatus == 0, "\(tool)")
    }
    /// Sends a file as the page does, in pieces, and gives what the app answers.
    private func hear(_ file: URL, kind: String, seconds: Double, with l: Listening, id: String = "a") async throws -> JSONValue {
        _ = try await l.answer(["do": "begin", "id": .string(id), "kind": .string(kind), "seconds": .double(seconds)])
        let data = try Data(contentsOf: file)
        for at in stride(from: 0, to: data.count, by: 100_000) { _ = try await l.answer(["do": "piece", "id": .string(id), "clip": 0, "from": 0, "data": .string(data[at..<min(data.count, at + 100_000)].base64EncodedString())]) }
        return JSONValue(any: try await l.answer(["do": "end", "id": .string(id)]))
    }
    /// A listener that does what a line of shell says.
    private func pretend(_ script: String, in folder: URL) throws -> URL {
        let file = folder.appending(path: "ear")
        try "#!/bin/sh\n\(script)\n".write(to: file, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path(percentEncoded: false))
        return file
    }
    /// Two chords, a bass, a drum on each beat and a hiss on every other one, at 120 beats a minute.
    private func tune(_ seconds: Int, to file: URL) throws {
        let rate = 44_100.0, format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1)!, all = Int(rate) * seconds
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(all))!
        buffer.frameLength = AVAudioFrameCount(all)
        var seed: UInt32 = 1
        for i in 0..<all {
            let t = Double(i) / rate, beat = t.truncatingRemainder(dividingBy: 0.5), n = Int(t / 0.5), chord = [[261.63, 329.63, 392.0], [196.0, 246.94, 293.66], [174.61, 220.0, 261.63], [261.63, 329.63, 392.0]][n / 4 % 4]
            seed = seed &* 1_664_525 &+ 1_013_904_223
            let drum = 0.6 * exp(-22 * beat) * sin(2 * .pi * (50 * beat + 3 * (1 - exp(-30 * beat)))), hiss = n % 2 == 1 ? 0.2 * exp(-30 * beat) * (Double(seed) / Double(UInt32.max) * 2 - 1) : 0
            let bass = 0.2 * exp(-2 * beat) * sin(2 * .pi * chord[0] / 4 * t), keys = chord.reduce(0) { $0 + 0.06 * sin(2 * .pi * $1 * t) + 0.02 * sin(4 * .pi * $1 * t) }
            buffer.floatChannelData![0][i] = Float(max(-1, min(1, drum + hiss + bass + keys)))
        }
        let wav = file.deletingPathExtension().appendingPathExtension("wav")
        do { try AVAudioFile(forWriting: wav, settings: format.settings).write(from: buffer) }
        try run("/usr/bin/afconvert", ["-f", "m4af", "-d", "aac", wav.path(percentEncoded: false), file.path(percentEncoded: false)])
    }

    // MARK: When it may be believed

    private func words(_ text: String, from: Double = 0, each: Double = 0.4, sure: Double = 0.9) -> [Heard.Word] {
        text.split(separator: " ").enumerated().map { n, w in .init(from: from + Double(n) * each, to: from + Double(n) * each + each * 0.9, text: (n == 0 ? "" : " ") + w, sure: sure) }
    }

    @Test func wordsInTheWrongLanguageAreNotBelieved() {
        let good = words("Good morning and welcome to the kitchen garden show today we plant tomatoes on a balcony")
        #expect(Heard.isBelievable(good) && !Heard.isWrongLanguage(good))
        let bad = words("Jing Dobre Vitam es Programiro Grognitrem Jishai Posajime Pomidorina Magalim Balconia Pod Shribna es Guduja Donichka Shvirja eso eso Podlevai Roshlini Kazhdego", sure: 0.15)
        #expect(!Heard.isBelievable(bad) && Heard.isWrongLanguage(bad))
        // Too little to give up on early.
        #expect(!Heard.isWrongLanguage(Array(bad.prefix(4))))
        // The second half is in another language, and the recognizer made something up.
        #expect(!Heard.isBelievable(good + good.map { var w = $0; w.from += 10; w.to += 10; w.sure = 0.2; return w }))
        #expect(!Heard.isBelievable([]))
    }

    @Test func wordsHaveToBeWhereverThereIsAVoice() {
        let said = words(Array(repeating: "word", count: 50).joined(separator: " "))  // 0 to 20 seconds
        #expect(Heard.covers(said, [.init(from: 0, to: 20)]) && Heard.covers(said, [.init(from: 0, to: 22)]))
        // Another language, or a song, that was left out without a word.
        #expect(!Heard.covers(said, [.init(from: 0, to: 20), .init(from: 30, to: 45)]))
        #expect(!Heard.covers([], [.init(from: 0, to: 5)]))
        // A speaker's pause isn't a gap, and a voice counts once however it is cut up.
        #expect(Heard.covers(words("one two three", from: 0) + words("four five six", from: 2.5), [.init(from: 0, to: 3), .init(from: 1, to: 3.7)]))
    }

    @Test func wordsComeInShortPiecesWithTheirTimes() {
        let all = Heard.phrases(words("Good morning. My name is Laura and today we are going to plant tomatoes", each: 0.5) + words("later", from: 60))
        #expect(all.first == .init(from: 0, to: 0.95, text: "Good morning."))
        #expect(all.allSatisfy { $0.to - $0.from <= 3 && !$0.text.hasPrefix(" ") && $0.to >= $0.from })
        #expect(all.map(\.text).joined(separator: " ") == "Good morning. My name is Laura and today we are going to plant tomatoes later")
        #expect(all.last?.from == 60)
        #expect(Heard.phrases([]).isEmpty)
    }

    @Test func aVoiceAloneIsNoMusicAndKeysReadAsPeopleWriteThem() {
        #expect(!Heard.isMusic(drum: 0, bass: 0, other: 12, seconds: 34, song: false) && !Heard.isMusic(drum: 0, bass: 0, other: 0, seconds: 34, song: true))
        #expect(Heard.isMusic(drum: 34, bass: 0, other: 34, seconds: 34, song: false) && Heard.isMusic(drum: 0, bass: 0, other: 30, seconds: 34, song: true))
        // Music in half of a film says little about the film's tempo, and what was measured there was off.
        #expect(!Heard.isMusic(drum: 49, bass: 16, other: 49, seconds: 83, song: false))
        #expect(Heard.key(tonic: "cSharp", mode: "minor") == "C sharp minor" && Heard.key(tonic: "bFlat", mode: "major") == "B flat major" && Heard.key(tonic: "a", mode: "minor") == "A minor")
        #expect(!Heard.wantsSpeech("song") && Heard.wantsSpeech("video") && !Heard.wantsMusic("spoken", clips: 1) && !Heard.wantsMusic("song", clips: 2) && Heard.wantsMusic("audioAd", clips: 1))
    }

    // MARK: The bridge

    @Test func piecesBecomeOneFileAndNothingStaysBehind() async throws {
        let dir = try folder()
        defer { try? FileManager.default.removeItem(at: dir) }
        // It copies the file it was given, says how far it is, and answers.
        let ear = try pretend("""
            read line; path=$(echo "$line" | sed 's/.*"path":"\\([^"]*\\)".*/\\1/; s/\\\\\\\\//g'); cp "$path" "\(dir.path(percentEncoded: false))/copy"; stat -f %Lp "$path" > "\(dir.path(percentEncoded: false))/mode"
            echo '{"p":0.5,"what":"Listening on this Mac"}'; echo 'nonsense'
            echo '{"done":{"speech":{"language":"en-US","words":[{"from":0,"to":1.5,"text":"Hello"}]},"music":{"bpm":120,"sections":[[0,16]],"key":"C major"}}}'
            """, in: dir)
        let l = Listening(ear: ear, mayFetch: false, within: dir)
        var told: [String] = []
        l.tell = { id, p, what in told.append("\(id) \(p) \(what)") }
        let sound = dir.appending(path: "sound"), bytes = Data((0..<250_000).map { UInt8(truncatingIfNeeded: $0 &* 31) })
        try bytes.write(to: sound)
        let got = try await hear(sound, kind: "video", seconds: 20, with: l)
        #expect(got["speech"]?["words"]?.array?.first == ["from": 0, "to": .double(1.5), "text": "Hello"] && got["speech"]?["language"] == "en-US")
        #expect(got["music"] == ["bpm": 120, "key": "C major", "sections": [[0, 16]], "loudness": .null])
        #expect(told == ["a 0.5 Listening on this Mac"])
        #expect(try Data(contentsOf: dir.appending(path: "copy")) == bytes)
        #expect(try String(contentsOf: dir.appending(path: "mode"), encoding: .utf8) == "600\n")
        #expect(left(in: dir).isEmpty)
    }

    @Test func whatItCannotHearIsNull() throws {
        let nothing = JSONValue(any: Listening.any(Heard()))
        #expect(nothing == ["speech": .null, "music": .null])
    }

    @Test func aStopASilenceACrashAndAMissingListenerAllEndAndCleanUp() async throws {
        let dir = try folder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let sound = dir.appending(path: "sound")
        try Data([1, 2, 3]).write(to: sound)
        // Stopped by the page, while it listens.
        let slow = Listening(ear: try pretend("read line; while true; do echo '{\"p\":0.1,\"what\":\"x\"}'; sleep 0.1; done", in: dir), mayFetch: false, within: dir)
        slow.tell = { _, _, _ in Task { _ = try? await slow.answer(["do": "stop", "id": "a"]) } }
        await #expect(throws: Problem.self) { try await hear(sound, kind: "video", seconds: 20, with: slow) }
        #expect(left(in: dir).isEmpty)
        // It says nothing any more.
        let stuck = Listening(ear: try pretend("exec sleep 60", in: dir), mayFetch: false, silence: 0.5, within: dir), start = Date.now
        await #expect(throws: Problem.self) { try await hear(sound, kind: "video", seconds: 20, with: stuck) }
        #expect(Date.now.timeIntervalSince(start) < 10 && left(in: dir).isEmpty)
        let broken = Listening(ear: try pretend("exit 1", in: dir), mayFetch: false, within: dir)
        await #expect(throws: (any Error).self) { try await hear(sound, kind: "video", seconds: 20, with: broken) }
        let gone = Listening(ear: URL(filePath: "/nowhere/ear"), mayFetch: false, within: dir)
        await #expect(throws: (any Error).self) { try await hear(sound, kind: "video", seconds: 20, with: gone) }
        #expect(left(in: dir).isEmpty)
    }

    @Test func oddMessagesAreRefusedAndACrashsLeftoversGo() async throws {
        let dir = try folder()
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir.appending(path: "climbos-hear-old"), withIntermediateDirectories: true)
        let l = Listening(ear: URL(filePath: "/nowhere"), mayFetch: false, within: dir)
        #expect(left(in: dir).isEmpty)
        for odd: JSONValue in [[:], ["do": "begin"], ["do": "begin", "id": "a", "kind": "website", "seconds": 5], ["do": "begin", "id": "a", "kind": "song", "seconds": 90_000], ["do": "piece", "id": "a", "clip": 0, "data": "AAAA"], ["do": "end", "id": "a"], ["do": "dance", "id": "a"]] {
            await #expect(throws: Problem.self, "\(odd)") { _ = try await l.answer(odd) }
        }
        // Another job's piece, a clip out of turn, and something that isn't base64. After a bad piece the sound is gone.
        for odd: JSONValue in [["do": "piece", "id": "b", "clip": 0, "from": 0, "data": "AAAA"], ["do": "piece", "id": "a", "clip": 3, "from": 0, "data": "AAAA"], ["do": "piece", "id": "a", "clip": 0, "from": 0, "data": "?"], ["do": "piece", "id": "a", "clip": 0, "from": 99, "data": "AAAA"]] {
            _ = try await l.answer(["do": "begin", "id": "a", "kind": "song", "seconds": 5])
            await #expect(throws: Problem.self, "\(odd)") { _ = try await l.answer(odd) }
        }
        // A new one ends the one before, and leaving the page ends all.
        _ = try await l.answer(["do": "begin", "id": "a", "kind": "song", "seconds": 5])
        _ = try await l.answer(["do": "begin", "id": "b", "kind": "song", "seconds": 5])
        #expect(left(in: dir).count == 1)
        l.stop()
        #expect(left(in: dir).isEmpty)
    }

    // MARK: Real sound

    @Test(.timeLimit(.minutes(3))) func aVoiceIsWrittenDownWithItsTimes() async throws {
        guard SpeechTranscriber.isAvailable, await SpeechTranscriber.installedLocales.contains(where: { $0.identifier(.bcp47) == "en-US" }), Locale.preferredLanguages.contains(where: { $0.hasPrefix("en") }) else { return }
        let dir = try folder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "voice.m4a")
        try run("/usr/bin/say", ["-v", "Samantha", "-o", file.path(percentEncoded: false), "--file-format=m4af", "--data-format=aac", "Good morning, and welcome to the kitchen garden show. Today we are going to plant tomatoes on a small balcony. Water them every morning, and never let the soil dry out."])
        let seconds = try await AVURLAsset(url: file).load(.duration).seconds
        let got = try await hear(file, kind: "video", seconds: seconds, with: Listening(mayFetch: false, within: dir))
        let said = try #require(got["speech"]?["words"]?.array), text = said.compactMap { $0["text"]?.string }.joined(separator: " ").lowercased()
        #expect(got["speech"]?["language"]?.string?.hasPrefix("en") == true && text.contains("welcome to the kitchen garden show") && text.contains("plant tomatoes on a small balcony"))
        let water = try #require(said.first { $0["text"]?.string?.lowercased().contains("water") == true }?["from"]?.double)
        #expect(water > seconds * 0.5 && water < seconds)
        // Nobody plays anything, so there is no tempo, though Apple's framework gives one when it is asked.
        #expect(got["music"] == .null)
        #expect(left(in: dir).isEmpty)
    }

    @Test(.timeLimit(.minutes(3))) func aTuneHasItsTempoAndKeyAndNoWords() async throws {
        guard #available(macOS 27, *) else { return }
        let dir = try folder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "tune.m4a")
        try tune(40, to: file)
        let l = Listening(mayFetch: false, within: dir)
        var told: [(Date, Double)] = []
        l.tell = { _, p, _ in told.append((.now, p)) }
        let got = try await hear(file, kind: "song", seconds: 40, with: l)
        let bpm = try #require(got["music"]?["bpm"]?.double)
        #expect(abs(bpm - 120) < 1.5 && got["music"]?["key"] == "C major" && got["speech"] == .null)
        #expect(got["music"]?["sections"]?.array?.isEmpty == false && (got["music"]?["loudness"]?.double ?? 0) < 0)
        #expect(told.map(\.1) == told.map(\.1).sorted() && zip(told, told.dropFirst()).allSatisfy { $1.0.timeIntervalSince($0.0) < 1.5 })
    }
}
