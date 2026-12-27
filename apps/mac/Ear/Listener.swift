import AVFoundation
import MusicUnderstanding
import NaturalLanguage
import Speech
import Synchronization

/// How far it is. The work writes it, and main.swift tells the app twice a second.
final class HowFar: Sendable {
    private let state = Mutex<(p: Double, what: String)>((0, "Listening on this Mac"))
    var now: (Double, String) { state.withLock { ($0.p, $0.what) } }
    func at(_ p: Double, _ what: String? = nil) { state.withLock { $0.p = max($0.p, min(1, p)); if let what { $0.what = what } } }
}

/// Listens to the clips of one file. Whatever fails or takes too long is left out, and what was heard until then counts.
struct Listener: Sendable {
    let ask: Ear.Ask, progress = HowFar()
    private let assets: [(asset: AVURLAsset, from: Double)]

    init(_ ask: Ear.Ask) { self.ask = ask; assets = ask.clips.map { (AVURLAsset(url: URL(filePath: $0.path)), $0.from) } }

    func listen() async -> Heard {
        let wantsSpeech = Heard.wantsSpeech(ask.kind), wantsMusic = Heard.wantsMusic(ask.kind, clips: ask.clips.count)
        guard wantsSpeech || wantsMusic else { return Heard() }
        var voices: [Heard.Span]?, music: Heard.Music?
        if #available(macOS 27, *) {
            // Where there is a voice is asked in every case, since only that shows whether the words are complete. An estimate moves the bar: Apple's framework doesn't say how far it is.
            let guess = 4 + ask.seconds * 0.012, share = wantsSpeech ? 0.6 : 1
            let bar = Task { [progress] in let start = Date.now; while !Task.isCancelled { progress.at(share * (1 - exp(-1.5 * Date.now.timeIntervalSince(start) / guess))); try await Task.sleep(for: .milliseconds(300)) } }
            defer { bar.cancel() }
            let got = await within(60 + ask.seconds / 5) { try await understand(music: wantsMusic) }
            voices = got?.voices; music = got?.music
        }
        guard wantsSpeech else { return Heard(music: music) }
        progress.at(0.6, "Writing down what is said")
        // A film with music only: nothing to write down, and no reason to try one language after another.
        if let voices, voices.reduce(0, { $0 + $1.to - $1.from }) < 1 { return Heard(music: music) }
        return Heard(speech: await speech(voices: voices), music: music)
    }

    /// Runs it for at most so long. What is given up may go on in the background: the process ends soon and takes it along.
    private func within<T: Sendable>(_ seconds: Double, _ work: @escaping @Sendable () async throws -> T?) async -> T? {
        await withCheckedContinuation { (c: CheckedContinuation<T?, Never>) in
            let first = Mutex(true), end = { @Sendable (got: T?) in if first.withLock({ let was = $0; $0 = false; return was }) { c.resume(returning: got) } }
            let task = Task { end(try? await work()) }
            Task { try? await Task.sleep(for: .seconds(seconds)); task.cancel(); end(nil) }
        }
    }

    // MARK: Music

    @available(macOS 27, *)
    private func understand(music wanted: Bool) async throws -> (voices: [Heard.Span], music: Heard.Music?)? {
        var voices: [Heard.Span] = [], music: Heard.Music?
        for (asset, from) in assets {
            let r = try await MusicUnderstandingSession(asset: asset).analyze(for: wanted ? [.instrumentActivity, .rhythm, .key, .structure, .loudness] : [.instrumentActivity])
            guard let playing = r.instrumentActivity?.ranges else { return nil }
            func time(_ i: InstrumentActivityResult.Instrument) -> Double { (playing[i] ?? []).reduce(0) { $0 + $1.duration.seconds } }
            voices += (playing[.vocal] ?? []).map { Heard.Span(from: from + $0.start.seconds, to: from + $0.end.seconds) }
            guard wanted, Heard.isMusic(drum: time(.drum), bass: time(.bass), other: time(.other), seconds: ask.seconds, song: ask.kind == "song") else { continue }
            // The key it is in for most of the time, if there is one.
            let keys = Dictionary(grouping: r.key?.ranges ?? [], by: \.value).mapValues { $0.reduce(0) { $0 + $1.range.duration.seconds } }, main = keys.max { $0.value < $1.value }
            let bpm = r.rhythm?.beatsPerMinute.map(Double.init).flatMap { (20...400).contains($0) ? ($0 * 10).rounded() / 10 : nil }, loud = r.loudness.map { Double($0.integrated.value) }
            music = Heard.Music(bpm: bpm, key: main.flatMap { $0.value >= ask.seconds * 0.6 ? Heard.key(tonic: $0.key.tonic.rawValue, mode: $0.key.mode.rawValue) : nil },
                                sections: (r.structure?.sections ?? []).map { [Heard.rounded(max(0, $0.start.seconds)), Heard.rounded(min(ask.seconds, $0.end.seconds))] }.filter { $0[1] > $0[0] },
                                loudness: loud.flatMap { $0.isFinite ? ($0 * 10).rounded() / 10 : nil })
        }
        return (voices, music)
    }

    // MARK: Speech

    /// Tries the languages this Mac is used in, and then the one that the first try sounds like. Nil when none of them fits all of it.
    private func speech(voices: [Heard.Span]?) async -> Heard.Speech? {
        guard SpeechTranscriber.isAvailable else { return nil }
        var tried: Set<String> = []
        var next = Locale.preferredLanguages.map { Locale(identifier: $0) }
        /// Something was written down that makes no sense.
        var garbled = false
        while !next.isEmpty {
            let wanted = next.removeFirst()
            guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: wanted), let language = locale.language.languageCode?.identifier, tried.insert(language).inserted else { continue }
            // Only what sounds like another language is worth getting one for. With no word at all, it may as well be singing.
            guard await isThere(locale) || (ask.mayFetch && (tried.count == 1 || garbled)) else { continue }
            guard await fetch(locale), let words = await within(60 + ask.seconds / 6, { try await write(locale) }) else { continue }
            if !words.isEmpty, Heard.isBelievable(words) {
                // Without Apple's framework for music nobody can say where a voice is, so there has to be a word wherever there is a sound.
                var sounds = voices
                if sounds == nil { sounds = await loudParts() }
                guard Heard.covers(words, sounds ?? []) else { return nil }
                return Heard.Speech(words: Heard.phrases(words), language: locale.identifier(.bcp47))
            }
            // Nobody speaks, as far as can be told, so other languages wouldn't help.
            if words.isEmpty, voices == nil { return nil }
            if !garbled, !words.isEmpty {
                garbled = true
                // Spanish written down as English still reads a little like Spanish. Whether it is, the next try shows.
                let r = NLLanguageRecognizer()
                r.processString(words.map(\.text).joined())
                if let (l, p) = r.languageHypotheses(withMaximum: 1).first, p >= 0.5 { next.append(Locale(identifier: l.rawValue)) }
            }
        }
        return nil
    }

    private func isThere(_ locale: Locale) async -> Bool { await SpeechTranscriber.installedLocales.contains { $0.identifier(.bcp47) == locale.identifier(.bcp47) } }
    /// Has the system get what it needs for a language, once per Mac. False when it doesn't come: without internet, or when it stands still for 45 seconds.
    private func fetch(_ locale: Locale) async -> Bool {
        let module = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [])
        guard await AssetInventory.status(forModules: [module]) != .installed else { return true }
        // An app may keep a handful of languages. The one used longest ago makes room.
        let kept = await AssetInventory.reservedLocales
        if kept.count >= AssetInventory.maximumReservedLocales, let old = kept.first { await AssetInventory.release(reservedLocale: old) }
        guard let request = try? await AssetInventory.assetInstallationRequest(supporting: [module]) else { return await AssetInventory.status(forModules: [module]) == .installed }
        let name = Locale(identifier: "en").localizedString(forLanguageCode: locale.language.languageCode?.identifier ?? "") ?? "this language"
        let before = progress.now.1, start = progress.now.0, stuck = Mutex((done: 0.0, at: Date.now))
        progress.at(0, "Getting \(name) for this Mac, once")
        defer { progress.at(0, before) }
        return await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            let first = Mutex(true), end = { @Sendable (ok: Bool) in if first.withLock({ let was = $0; $0 = false; return was }) { c.resume(returning: ok) } }
            let load = Task { do { try await request.downloadAndInstall(); end(true) } catch { end(false) } }
            Task { [progress] in
                while first.withLock({ $0 }) {
                    let done = request.progress.fractionCompleted
                    progress.at(start + 0.2 * done)
                    let still = stuck.withLock { s in if done > s.done { s = (done, .now) }; return Date.now.timeIntervalSince(s.at) }
                    if still > 45 { load.cancel(); end(false) }
                    try? await Task.sleep(for: .milliseconds(300))
                }
            }
        }
    }

    /// Everything that is said, in one language. It stops early when it plainly is another one.
    private func write(_ locale: Locale) async throws -> [Heard.Word] {
        let module = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange, .transcriptionConfidence])
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else { return [] }
        let analyzer = SpeechAnalyzer(modules: [module], options: .init(priority: .userInitiated, modelRetention: .whileInUse))
        let start = progress.now.0, seconds = ask.seconds, sound = Sound(clips: assets, format: format), wrong = Mutex(false)
        let written = Task { [progress] in
            var words: [Heard.Word] = []
            for try await r in module.results {
                for run in r.text.runs {
                    let time = run.audioTimeRange ?? r.range
                    words.append(.init(from: min(seconds, max(0, time.start.seconds)), to: min(seconds + 1, time.end.seconds), text: String(r.text[run.range].characters), sure: run.transcriptionConfidence ?? 0))
                }
                progress.at(start + (1 - start) * r.range.end.seconds / seconds)
                if Heard.isWrongLanguage(words) { wrong.withLock { $0 = true }; await analyzer.cancelAndFinishNow(); break }
            }
            return words.sorted { $0.from < $1.from }
        }
        do {
            if let end = try await analyzer.analyzeSequence(sound) { try await analyzer.finalizeAndFinish(through: end) } else { await analyzer.cancelAndFinishNow() }
        } catch where !wrong.withLock({ $0 }) {
            // Its results never end after an error, so nobody waits for them.
            written.cancel()
            Task { await analyzer.cancelAndFinishNow() }
            throw error
        } catch {}
        return try await written.value
    }

    /// Where it isn't quiet, in steps of half a second.
    private func loudParts() async -> [Heard.Span] {
        guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true) else { return [] }
        var spans: [Heard.Span] = []
        for (asset, from) in assets {
            guard let reader = try? await ClipReader(asset, as: format) else { return [.init(from: 0, to: ask.seconds)] }
            var at = from
            while let b = reader.next() {
                let n = Int(b.frameLength), step = 8000, data = b.int16ChannelData![0]
                for s in stride(from: 0, to: n, by: step) {
                    let e = min(n, s + step), sum = (s..<e).reduce(0.0) { $0 + pow(Double(data[$1]) / 32768, 2) }
                    if (sum / Double(e - s)).squareRoot() > 0.01 { spans.append(.init(from: at + Double(s) / 16_000, to: at + Double(e) / 16_000)) }
                }
                at += Double(n) / 16_000
            }
        }
        return Heard.joined(spans, within: 0.5)
    }
}

/// One clip as plain samples, read bit by bit.
private final class ClipReader {
    private let reader: AVAssetReader, output: AVAssetReaderTrackOutput, format: AVAudioFormat
    init(_ asset: AVURLAsset, as format: AVAudioFormat) async throws {
        guard let track = try await asset.loadTracks(withMediaType: .audio).first else { throw CocoaError(.fileReadCorruptFile) }
        reader = try AVAssetReader(asset: asset)
        output = AVAssetReaderTrackOutput(track: track, outputSettings: format.settings)
        self.format = format
        reader.add(output)
        guard reader.startReading() else { throw reader.error ?? CocoaError(.fileReadCorruptFile) }
    }
    func next() -> AVAudioPCMBuffer? {
        while let sample = output.copyNextSampleBuffer() {
            let frames = AVAudioFrameCount(sample.numSamples)
            guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else { continue }
            buffer.frameLength = frames
            guard CMSampleBufferCopyPCMDataIntoAudioBufferList(sample, at: 0, frameCount: Int32(frames), into: buffer.mutableAudioBufferList) == noErr else { continue }
            return buffer
        }
        return nil
    }
}

/// All clips one after another, handed over as the recognizer asks for them. An hour at once would be over a hundred megabytes.
private struct Sound: AsyncSequence, Sendable {
    typealias Element = AnalyzerInput
    let clips: [(asset: AVURLAsset, from: Double)], format: AVAudioFormat

    struct AsyncIterator: AsyncIteratorProtocol {
        fileprivate var left: ArraySlice<(asset: AVURLAsset, from: Double)>, format: AVAudioFormat
        private var reader: ClipReader?
        /// In samples: seconds would be rounded, and the recognizer refuses a buffer that begins a hair before the last one ended.
        private var at: Int64 = 0
        fileprivate init(_ clips: [(asset: AVURLAsset, from: Double)], _ format: AVAudioFormat) { left = clips[...]; self.format = format }
        mutating func next() async throws -> AnalyzerInput? {
            while true {
                try Task.checkCancellation()
                if let buffer = reader?.next() {
                    defer { at += Int64(buffer.frameLength) }
                    return AnalyzerInput(buffer: buffer, bufferStartTime: CMTime(value: at, timescale: CMTimeScale(format.sampleRate)))
                }
                guard let clip = left.popFirst() else { return nil }
                // A clip can come out a few thousandths longer than it says, and time never goes back.
                at = Swift.max(at, Int64(clip.from * format.sampleRate))
                reader = try await ClipReader(clip.asset, as: format)
            }
        }
    }
    func makeAsyncIterator() -> AsyncIterator { AsyncIterator(clips, format) }
}
