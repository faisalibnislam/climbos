import AppKit
import Observation
import SwiftUI
import UniformTypeIdentifiers
import ClimbOSKit
import WebKit

enum Destination: Hashable { case newTest, visitors, run(UUID) }

enum ReportTab: String, CaseIterable, Identifiable {
    case overview, findings, visitors, groups, technical, compare
    var id: Self { self }
    var title: String { rawValue.capitalized }
}

/// A named group of visitors: the built-in fifty, or a set written for one audience.
struct VisitorSet: Codable, Identifiable, Equatable {
    static let builtInID = "built-in"
    var id: String
    var name: String
    var people: [Persona]
    static var builtIn: VisitorSet { VisitorSet(id: builtInID, name: "Everyday mix", people: PersonaLibrary.builtIn) }
}

/// The form on the New Test screen.
struct Draft: Equatable {
    var address = ""
    var mode = TestMode.blind
    var task = ""
    var setID = VisitorSet.builtInID
    var count = 10
    var devices = DeviceChoice.mixed
    var signIn = false
}

/// What a person chose in Settings.
@MainActor @Observable
final class Preferences {
    @ObservationIgnored let store: UserDefaults
    var visitorModel: String { didSet { store.set(visitorModel, forKey: "visitorModel") } }
    var reportModel: String { didSet { store.set(reportModel, forKey: "reportModel") } }
    var spendLimit: Double { didSet { store.set(spendLimit, forKey: "spendLimit") } }
    var visitorCount: Int { didSet { store.set(visitorCount, forKey: "visitorCount") } }
    var parallel: Int { didSet { store.set(parallel, forKey: "parallel") } }
    /// Website host to the identifier of the data store that holds its sign-in.
    var signIns: [String: String] { didSet { store.set(signIns, forKey: "signIns") } }

    init(store: UserDefaults) {
        self.store = store
        visitorModel = store.string(forKey: "visitorModel") ?? ClaudeModel.opus.id
        reportModel = store.string(forKey: "reportModel") ?? ClaudeModel.opus.id
        spendLimit = store.object(forKey: "spendLimit") as? Double ?? 20
        visitorCount = store.object(forKey: "visitorCount") as? Int ?? 10
        parallel = store.object(forKey: "parallel") as? Int ?? 3
        signIns = store.dictionary(forKey: "signIns") as? [String: String] ?? [:]
    }
}

@MainActor @Observable
final class AppModel {
    @ObservationIgnored let store: RunStore
    @ObservationIgnored private let setsFile: URL
    @ObservationIgnored private let readKey: () -> String?
    @ObservationIgnored private let writeKey: (String) -> Bool
    @ObservationIgnored private let api: URL
    let preferences: Preferences

    var destination = Destination.newTest
    var draft = Draft()
    private(set) var runs: [Run]
    private(set) var engine: RunEngine?
    private(set) var sets: [VisitorSet]
    var selectedSet = VisitorSet.builtInID
    private(set) var hasKey: Bool

    /// Set by Find Report; the sidebar then moves the cursor to its search field.
    var findsReport = false
    var tab = ReportTab.overview
    /// The visitor and step open in the Visitors tab.
    var replay = Evidence(visitor: "V01", step: 0)
    var problem: String?
    var isStarting = false
    var isExporting = false
    /// The site whose sign-in window is open.
    var signInURL: URL?
    /// Passes questions to the chat app that is playing the visitors.
    @ObservationIgnored var chat: ChatBrain?
    @ObservationIgnored var chatRun: UUID?
    @ObservationIgnored private var activity: (any NSObjectProtocol)?

    init(folder: URL = .applicationSupportDirectory.appending(path: "climbOS", directoryHint: .isDirectory), defaults: UserDefaults = .standard,
         readKey: @escaping () -> String? = Keychain.read, writeKey: @escaping (String) -> Bool = { Keychain.write($0) },
         api: URL = URL(string: "https://api.anthropic.com")!) {
        store = RunStore(folder: folder.appending(path: "Runs", directoryHint: .isDirectory))
        setsFile = folder.appending(path: "visitors.json")
        self.readKey = readKey; self.writeKey = writeKey; self.api = api
        let preferences = Preferences(store: defaults)
        self.preferences = preferences
        hasKey = readKey()?.isEmpty == false
        runs = store.load()
        sets = (try? JSONDecoder().decode([VisitorSet].self, from: Data(contentsOf: setsFile))) ?? [.builtIn]
        draft.count = preferences.visitorCount
    }

    // MARK: API key

    func client() -> ClaudeClient? {
        guard let key = readKey(), !key.isEmpty else { return nil }
        return ClaudeClient(key: key, base: api)
    }

    /// Checks a key with Anthropic, which is free, and keeps it when it works.
    func saveKey(_ text: String) async throws {
        let key = text.trimmingCharacters(in: .whitespacesAndNewlines)
        try await ClaudeClient(key: key, base: api).checkKey()
        guard writeKey(key) else { throw Problem("The key works, but the keychain didn’t accept it. Unlock your keychain and try again.") }
        hasKey = true
    }
    func removeKey() { hasKey = !writeKey("") && hasKey }

    struct Problem: LocalizedError { let text: String; init(_ t: String) { text = t }; var errorDescription: String? { text } }

    // MARK: Visitor sets

    var currentSet: VisitorSet { sets.first { $0.id == draft.setID } ?? sets[0] }
    private func saveSets() {
        do {
            try FileManager.default.createDirectory(at: setsFile.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(sets).write(to: setsFile, options: .atomic)
        } catch { problem = "The visitors couldn’t be saved: \(error.localizedDescription)" }
    }
    func savePerson(_ p: Persona, in setID: String) {
        guard let s = sets.firstIndex(where: { $0.id == setID }) else { return }
        if let i = sets[s].people.firstIndex(where: { $0.id == p.id }) { sets[s].people[i] = p } else { sets[s].people.append(p) }
        saveSets()
    }
    func removePerson(_ id: String, from setID: String) {
        guard let s = sets.firstIndex(where: { $0.id == setID }), sets[s].people.count > 1 else { return }
        sets[s].people.removeAll { $0.id == id }
        saveSets()
    }
    func removeSet(_ id: String) {
        guard id != VisitorSet.builtInID else { return }
        sets.removeAll { $0.id == id }
        if draft.setID == id { draft.setID = VisitorSet.builtInID }
        if selectedSet == id { selectedSet = VisitorSet.builtInID }
        saveSets()
    }
    func restoreBuiltIn() {
        if let i = sets.firstIndex(where: { $0.id == VisitorSet.builtInID }) { sets[i] = .builtIn }
        saveSets()
    }
    func writeVisitors(audience: String, count: Int) async throws {
        guard var client = client() else { throw Problem("Add your Anthropic API key in Settings first.") }
        client.attempts = 3  // someone is watching, so say what is wrong soon
        let people = try await RunEngine.tailoredVisitors(audience: audience, count: count, client: client, model: preferences.reportModel)
        guard !people.isEmpty else { throw ClaudeError.unreadable }
        let name = audience.count > 40 ? audience.prefix(38).trimmingCharacters(in: .whitespaces) + "…" : audience
        let set = VisitorSet(id: UUID().uuidString, name: name, people: people)
        sets.append(set)
        selectedSet = set.id
        saveSets()
    }

    // MARK: Running a test

    var isRunning: Bool { engine.map { $0.stage != .done } ?? false }
    var draftURL: URL? { TestSetup.url(from: draft.address) }
    var draftHost: String? { draftURL.flatMap { Self.host($0) } }
    static func host(_ url: URL) -> String? { url.host()?.lowercased().replacing(/^www\./, with: "") }

    /// Why the test can't start yet, in words for the person, or nil.
    var draftProblem: String? {
        if !hasKey { return "Add your Anthropic API key in Settings." }
        if draft.address.trimmingCharacters(in: .whitespaces).isEmpty { return "Enter a website." }
        if draftURL == nil { return "That isn’t a web address." }
        if draft.mode == .task, draft.task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Type the task." }
        if draft.signIn, preferences.signIns[draftHost ?? ""] == nil { return "Sign in to the website first." }
        if isRunning { return "Another test is running." }
        return nil
    }

    func start() async {
        guard draftProblem == nil, !isStarting, let url = draftURL, let client = client() else { return }
        isStarting = true
        defer { isStarting = false }
        var signIn: SignInState?
        if draft.signIn, let host = draftHost, let store = signInStore(host) {
            do { signIn = try await SignInState(copying: store) } catch {
                problem = "Your sign-in for \(host) couldn’t be read. Sign in again."
                return
            }
        }
        let setup = TestSetup(url: url, mode: draft.mode, task: draft.mode == .task ? draft.task.trimmingCharacters(in: .whitespacesAndNewlines) : "",
                              devices: draft.devices, personas: Array(currentSet.people.prefix(draft.count)), signedIn: signIn != nil,
                              spendLimit: preferences.spendLimit, visitorModel: preferences.visitorModel, reportModel: preferences.reportModel,
                              parallelVisitors: preferences.parallel)
        begin(RunEngine(setup: setup, client: client, store: store, signIn: signIn, previous: latestReport(for: url)))
    }

    func latestReport(for url: URL, before date: Date = .distantFuture) -> Run? {
        runs.first { $0.analysis != nil && $0.date < date && Self.host($0.setup.url) == Self.host(url) }
    }

    /// Writes the report of a test that stopped early, from the visitors who finished.
    func finishReport(_ run: Run) {
        guard !isRunning else { return problem = "Wait for the running test to finish." }
        guard let client = client() else { return problem = "Add your Anthropic API key in Settings first." }
        var run = run
        if run.setup.chatApp != nil { run.setup.reportModel = preferences.reportModel }  // the chat is gone, so the API writes it
        begin(RunEngine(resuming: run, client: client, store: store, previous: latestReport(for: run.setup.url, before: run.date)))
    }

    func begin(_ engine: RunEngine) {
        self.engine = engine
        keep(engine.run)
        destination = .run(engine.run.id)
        tab = .overview
        replay = Evidence(visitor: "V01", step: 0)
        activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleSystemSleepDisabled], reason: "Testing a website")
        engine.start()
        Task {
            await engine.wait()
            keep(engine.run)
            if let activity { ProcessInfo.processInfo.endActivity(activity) }
            activity = nil
            if self.engine === engine { self.engine = nil }
            if !ClimbOSApp.isTesting { NSApp.requestUserAttention(.informationalRequest) }
        }
    }
    private func keep(_ run: Run) {
        if let i = runs.firstIndex(where: { $0.id == run.id }) { runs[i] = run } else { runs.insert(run, at: 0) }
    }
    /// The run with its latest progress.
    func run(_ id: UUID) -> Run? { engine?.run.id == id ? engine?.run : runs.first { $0.id == id } }
    func previous(of run: Run) -> Run? { run.previousRun.flatMap { id in runs.first { $0.id == id } } }

    func testAgain(_ run: Run) {
        draft = Draft(address: run.setup.url.absoluteString, mode: run.setup.mode, task: run.setup.task, setID: draft.setID, count: run.setup.personas.count,
                      devices: run.setup.devices, signIn: run.setup.signedIn)
        // Use the same people, so the two reports can be compared.
        if let match = sets.first(where: { Array($0.people.prefix(run.setup.personas.count)) == run.setup.personas }) { draft.setID = match.id } else {
            let set = VisitorSet(id: run.id.uuidString, name: "From \(run.host)", people: run.setup.personas)
            if !sets.contains(where: { $0.id == set.id }) { sets.append(set); saveSets() }
            draft.setID = set.id
        }
        destination = .newTest
    }
    func delete(_ run: Run) {
        guard engine?.run.id != run.id else { return }
        do { try store.delete(run.id) } catch { return problem = "The report couldn’t be moved to the Trash: \(error.localizedDescription)" }
        runs.removeAll { $0.id == run.id }
        if destination == .run(run.id) { destination = .newTest }
    }
    func show(_ e: Evidence) { replay = e; tab = .visitors }

    // MARK: Signing in

    func signInStore(_ host: String) -> WKWebsiteDataStore? {
        preferences.signIns[host].flatMap(UUID.init(uuidString:)).map { WKWebsiteDataStore(forIdentifier: $0) }
    }
    func removeSignIn(_ host: String) async {
        guard let id = preferences.signIns[host].flatMap(UUID.init(uuidString:)) else { return }
        preferences.signIns[host] = nil
        await WKWebsiteDataStore(forIdentifier: id).removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        try? await WKWebsiteDataStore.remove(forIdentifier: id)
    }

    // MARK: Export

    func export(_ run: Run, as type: UTType) {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [type]
        panel.nameFieldStringValue = "climbOS \(run.host) \(run.date.formatted(.iso8601.year().month().day()))"
        panel.begin { response in
            guard response == .OK, let url = panel.url else { return }
            Task { await self.write(run, as: type, to: url) }
        }
    }
    func write(_ run: Run, as type: UTType, to url: URL) async {
        isExporting = true
        defer { isExporting = false }
        let report = ReportHTML(run: run, previous: previous(of: run), store: store, forPDF: type == .pdf)
        let html = await Task.detached { report.html() }.value
        do {
            if type == .pdf { try await ReportPDF.write(html, to: url) } else { try Data(html.utf8).write(to: url, options: .atomic) }
        } catch { problem = "The report couldn’t be saved: \(error.localizedDescription)" }
    }
}
