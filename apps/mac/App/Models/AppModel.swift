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
    static var builtIn: VisitorSet { VisitorSet(id: builtInID, name: "Fifty everyday people", people: PersonaLibrary.builtIn) }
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
    /// Dollars at which the test pauses and asks.
    var limit = 20.0
}

/// What is kept for this Mac alone.
@MainActor @Observable
final class Preferences {
    @ObservationIgnored let store: UserDefaults
    /// Website host to the identifier of the data store that holds its sign-in.
    var signIns: [String: String] { didSet { store.set(signIns, forKey: "signIns") } }

    init(store: UserDefaults) {
        self.store = store
        signIns = store.dictionary(forKey: "signIns") as? [String: String] ?? [:]
    }
}

@MainActor @Observable
final class AppModel {
    @ObservationIgnored private let root: URL
    /// The signed-in person's copy of the team's reports.
    private(set) var store: RunStore
    @ObservationIgnored private var setsFile: URL
    let preferences: Preferences
    let account: Account
    private(set) var sync: Sync?
    /// The team whose reports are open.
    @ObservationIgnored private var opened: URL?

    var destination = Destination.newTest
    var draft = Draft()
    private(set) var runs: [Run] = []
    private(set) var engine: RunEngine?
    private(set) var sets: [VisitorSet] = [.builtIn]
    var selectedSet = VisitorSet.builtInID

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
         cloud: CloudClient = CloudClient(base: Account.server), readToken: () -> String? = Keychain.read, writeToken: @escaping (String) -> Bool = { Keychain.write($0) }, syncs: Bool = true) {
        self.syncs = syncs
        root = folder
        store = RunStore(folder: folder.appending(path: "Signed out"))
        setsFile = folder.appending(path: "Signed out/visitors.json")
        preferences = Preferences(store: defaults)
        account = Account(client: cloud, defaults: defaults, readToken: readToken, writeToken: writeToken)
        account.onChange = { [weak self] in self?.open() }
        open()
    }

    // MARK: The account

    /// Opens the reports of the team that is signed in, or closes them.
    private func open() {
        let folder = account.folder(in: root)
        guard folder != opened else { return }
        opened = folder
        engine?.cancel()
        sync?.close()
        sync = nil
        destination = .newTest
        problem = nil
        selectedSet = VisitorSet.builtInID
        guard let folder, let team = account.team else {
            store = RunStore(folder: root.appending(path: "Signed out"))
            runs = []; sets = [.builtIn]; draft = Draft()
            return
        }
        let adopted = adopt(folder)
        store = RunStore(folder: folder.appending(path: "Runs", directoryHint: .isDirectory))
        setsFile = folder.appending(path: "visitors.json")
        sets = (try? JSONDecoder().decode([VisitorSet].self, from: Data(contentsOf: setsFile))) ?? [.builtIn]
        if let i = sets.firstIndex(where: { $0.id == VisitorSet.builtInID }) { sets[i].name = VisitorSet.builtIn.name } else { sets.insert(.builtIn, at: 0) }
        let sync = Sync(folder: folder, team: team.id, model: self)
        runs = store.load().map { run in
            guard let mark = sync.mark(run.id), !mark.here, mark.summary?.isLive == true else { return run }
            var run = run; run.status = .running; return run
        }
        self.sync = sync
        if adopted {
            for run in runs { sync.own(run.id, source: run.setup.chatApp == nil ? "mac" : "chat") }
            for set in sets where set != .builtIn { sync.changed(set: set.id) }
        }
        newDraft()
        if syncs { sync.poke() }
    }
    /// Tests turn this off and sync by hand.
    @ObservationIgnored let syncs: Bool
    private func newDraft() {
        draft = Draft()
        if let d = account.team?.defaults { draft.count = d.visitorCount; draft.limit = d.spendLimit / 1_000_000 }
    }
    /// Reports made before climbOS had accounts go to the first team that signs in.
    private func adopt(_ folder: URL) -> Bool {
        let files = FileManager.default, old = root.appending(path: "Runs", directoryHint: .isDirectory), new = folder.appending(path: "Runs", directoryHint: .isDirectory)
        guard files.fileExists(atPath: old.path(percentEncoded: false)), !files.fileExists(atPath: new.path(percentEncoded: false)) else { return false }
        do {
            try files.createDirectory(at: folder, withIntermediateDirectories: true)
            try files.moveItem(at: old, to: new)
            try? files.moveItem(at: root.appending(path: "visitors.json"), to: folder.appending(path: "visitors.json"))
            return true
        } catch { return false }
    }
    /// Why the account can't change right now.
    var accountIsBusy: String? { isRunning || isStarting ? "Wait for the running test to finish." : nil }

    func client() -> ClaudeClient? {
        guard let token = account.client.token, let team = account.team, let gateway = account.gateway else { return nil }
        return ClaudeClient(token: token, team: team.id, base: gateway)
    }
    var isOutOfCredit: Bool { account.team.map { !$0.usesOwnKey && $0.balance <= 0 } ?? false }
    func openAccountPage(_ path: String) { NSWorkspace.shared.open(account.page(path)) }

    struct Problem: LocalizedError { let text: String; init(_ t: String) { text = t }; var errorDescription: String? { text } }

    // MARK: Visitor sets

    var currentSet: VisitorSet { sets.first { $0.id == draft.setID } ?? sets[0] }
    private func saveSets(_ changed: String) {
        do {
            try FileManager.default.createDirectory(at: setsFile.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(sets).write(to: setsFile, options: .atomic)
        } catch { problem = "The visitors couldn’t be saved: \(error.localizedDescription)" }
        if !changed.isEmpty { sync?.changed(set: changed) }
    }
    /// A set that someone else changed, or that was changed on the web.
    func received(_ s: CloudSet) {
        let people = s.deleted ? nil : try? JSONDecoder().decode([Persona].self, from: Data(s.people.utf8))
        let new = people.flatMap { $0.isEmpty ? nil : VisitorSet(id: s.id, name: s.id == VisitorSet.builtInID ? VisitorSet.builtIn.name : s.name, people: $0) }
        guard s.deleted || new != nil else { return }
        if let i = sets.firstIndex(where: { $0.id == s.id }) {
            if let new { sets[i] = new } else if s.id == VisitorSet.builtInID { sets[i] = .builtIn } else { forgetSet(s.id) }
        } else if let new { sets.append(new) }
        saveSets("")
    }
    private func forgetSet(_ id: String) {
        sets.removeAll { $0.id == id }
        if draft.setID == id { draft.setID = VisitorSet.builtInID }
        if selectedSet == id { selectedSet = VisitorSet.builtInID }
    }
    func savePerson(_ p: Persona, in setID: String) {
        guard let s = sets.firstIndex(where: { $0.id == setID }) else { return }
        if let i = sets[s].people.firstIndex(where: { $0.id == p.id }) { sets[s].people[i] = p } else { sets[s].people.append(p) }
        saveSets(setID)
    }
    func removePerson(_ id: String, from setID: String) {
        guard let s = sets.firstIndex(where: { $0.id == setID }), sets[s].people.count > 1 else { return }
        sets[s].people.removeAll { $0.id == id }
        saveSets(setID)
    }
    func removeSet(_ id: String) {
        guard id != VisitorSet.builtInID else { return }
        forgetSet(id)
        saveSets(id)
    }
    func restoreBuiltIn() {
        if let i = sets.firstIndex(where: { $0.id == VisitorSet.builtInID }) { sets[i] = .builtIn }
        saveSets(VisitorSet.builtInID)
    }
    func writeVisitors(audience: String, count: Int) async throws {
        guard var client = client() else { throw Problem("Sign in to climbOS first.") }
        client.attempts = 3  // someone is watching, so say what is wrong soon
        let people = try await RunEngine.tailoredVisitors(audience: audience, count: count, client: client, model: (account.team?.use ?? ModelUse()).people)
        guard !people.isEmpty else { throw ClaudeError.unreadable }
        let name = audience.count > 40 ? audience.prefix(38).trimmingCharacters(in: .whitespaces) + "…" : audience
        let set = VisitorSet(id: UUID().uuidString, name: name, people: people)
        sets.append(set)
        selectedSet = set.id
        saveSets(set.id)
    }

    // MARK: Running a test

    var isRunning: Bool { engine.map { $0.stage != .done } ?? false }
    var draftURL: URL? { TestSetup.url(from: draft.address) }
    var draftHost: String? { draftURL.flatMap { Self.host($0) } }
    static func host(_ url: URL) -> String? { url.host()?.lowercased().replacing(/^www\./, with: "") }

    /// Why the test can't start yet, in words for the person, or nil.
    var draftProblem: String? {
        if !account.isSignedIn || sync == nil { return "Sign in to climbOS first." }
        if isOutOfCredit { return "Add credit first." }
        if draft.address.trimmingCharacters(in: .whitespaces).isEmpty { return "Enter a website." }
        if draftURL == nil { return "That isn’t a web address." }
        if draft.mode == .task, draft.task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Type the task." }
        if draft.signIn, preferences.signIns[draftHost ?? ""] == nil { return "Sign in to the website first." }
        if isRunning { return "Another test is running." }
        return nil
    }

    func start() async {
        guard draftProblem == nil, !isStarting, let url = draftURL, let client = client(), let sync, let team = account.team else { return }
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
                              devices: draft.devices, personas: (try? Faces.give(Array(currentSet.people.prefix(draft.count)))) ?? Array(currentSet.people.prefix(draft.count)), signedIn: signIn != nil,
                              spendLimit: draft.limit, visitorModel: team.use.visitors, reportModel: team.use.report, prepareModel: team.use.prepare, parallelVisitors: team.defaults.parallel)
        let engine = RunEngine(setup: setup, client: client, store: store, signIn: signIn, previous: latestReport(for: url))
        do { try await sync.record(engine.run, source: "mac") } catch { return problem = "The test couldn’t start. \(error.localizedDescription)" }
        begin(engine, source: "mac")
    }

    func latestReport(for url: URL, before date: Date = .distantFuture) -> Run? {
        runs.first { $0.analysis != nil && $0.date < date && Self.host($0.setup.url) == Self.host(url) }
    }

    /// Writes the report of a test that stopped early, from the visitors who finished.
    func finishReport(_ run: Run) {
        if sync?.mark(run.id)?.here != true {
            Task { do { try await sync?.control(run.id, "finish") } catch { problem = error.localizedDescription } }
            return
        }
        guard !isRunning else { return problem = "Wait for the running test to finish." }
        guard let client = client() else { return problem = "Sign in to climbOS first." }
        var run = run
        if run.setup.chatApp != nil { run.setup.reportModel = (account.team?.use ?? ModelUse()).report }  // the chat is gone, so Claude writes it
        begin(RunEngine(resuming: run, client: client, store: store, previous: latestReport(for: run.setup.url, before: run.date)), source: "mac")
    }
    /// A stopped test can be finished where its visits are: here, or in the cloud.
    func canFinish(_ run: Run) -> Bool {
        guard !run.completed.isEmpty, run.site != nil, run.audit != nil, let mark = sync?.mark(run.id) else { return false }
        return mark.here || mark.summary?.place == "cloud"
    }

    func begin(_ engine: RunEngine, source: String) {
        self.engine = engine
        sync?.own(engine.run.id, source: source)
        keep(engine.run)
        destination = .run(engine.run.id)
        tab = .overview
        replay = Evidence(visitor: "V01", step: 0)
        activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleSystemSleepDisabled], reason: "Testing a website")
        engine.start()
        let sync = sync
        if syncs { sync?.poke() }  // credit moves now, so ask for it more often
        Task {
            while engine.stage != .done {
                if syncs { await sync?.sendLive(engine) }
                try? await Task.sleep(for: .seconds(2))
            }
            if syncs { sync?.poke() }
        }
        Task {
            await engine.wait()
            if self.sync === sync { keep(engine.run) }
            if let activity { ProcessInfo.processInfo.endActivity(activity) }
            activity = nil
            if self.engine === engine { self.engine = nil }
            if !ClimbOSApp.isTesting { NSApp.requestUserAttention(.informationalRequest) }
        }
    }
    private func keep(_ run: Run) {
        if let i = runs.firstIndex(where: { $0.id == run.id }) { runs[i] = run } else { runs.insert(run, at: runs.firstIndex { $0.date < run.date } ?? runs.count) }
    }
    /// A test from climbos.app: new, or further along.
    func received(_ run: Run) {
        do { try store.save(run) } catch { problem = "The report couldn’t be saved: \(error.localizedDescription)" }
        keep(run)
    }
    /// Someone deleted this test.
    func dropped(_ id: UUID) {
        if engine?.run.id == id { engine?.cancel() }
        runs.removeAll { $0.id == id }
        try? FileManager.default.removeItem(at: store.directory(id))
        if destination == .run(id) { destination = .newTest }
    }
    /// The test on a run's page while it is under way, wherever that is.
    func liveTest(_ id: UUID) -> (any LiveTest)? {
        if let engine, engine.run.id == id { return engine.stage == .done ? nil : LocalTest(engine: engine, model: self) }
        guard let run = run(id), run.status == .running, let mark = sync?.mark(id), !mark.here, let info = mark.summary, info.isLive else { return nil }
        return RemoteTest(run: run, info: info, model: self)
    }
    var showsRemoteTest: Bool { if case .run(let id) = destination { liveTest(id) is RemoteTest } else { false } }

    /// The run with its latest progress.
    func run(_ id: UUID) -> Run? { engine?.run.id == id ? engine?.run : runs.first { $0.id == id } }
    func previous(of run: Run) -> Run? { run.previousRun.flatMap { id in runs.first { $0.id == id } } }

    func testAgain(_ run: Run) {
        draft = Draft(address: run.setup.url.absoluteString, mode: run.setup.mode, task: run.setup.task, setID: draft.setID, count: run.setup.personas.count,
                      devices: run.setup.devices, signIn: run.setup.signedIn, limit: max(1, run.setup.spendLimit))
        // Use the same people, so the two reports can be compared.
        if let match = sets.first(where: { Array($0.people.prefix(run.setup.personas.count)) == run.setup.personas }) { draft.setID = match.id } else {
            let set = VisitorSet(id: run.id.uuidString, name: "From \(run.host)", people: run.setup.personas)
            if !sets.contains(where: { $0.id == set.id }) { sets.append(set); saveSets(set.id) }
            draft.setID = set.id
        }
        destination = .newTest
    }
    /// Deletes a report for the whole team.
    func delete(_ run: Run) async {
        guard liveTest(run.id) == nil else { return }
        do { try await sync?.delete(run.id) } catch { return problem = "The report couldn’t be deleted. \(error.localizedDescription)" }
        do { try store.delete(run.id) } catch { problem = "The report’s files couldn’t be moved to the Trash: \(error.localizedDescription)" }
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
        await sync?.pictures(of: run)
        var brand: Brand?
        if let look = account.team?.branding, look.on {
            let logo = if let url = look.logo.flatMap(URL.init(string:)) { try? await account.client.download(url) } else { Data?.none }
            brand = Brand(company: look.company, color: look.color, website: look.website, footer: look.footer, logo: logo.map { "data:image/png;base64,\($0.base64EncodedString())" })
        }
        let report = ReportHTML(run: run, previous: previous(of: run), store: store, forPDF: type == .pdf, brand: brand, faces: await Faces.files(for: run))
        do {
            let html = try await Task.detached { try report.html() }.value
            if type == .pdf { try await ReportPDF.write(html, to: url) } else { try Data(html.utf8).write(to: url, options: .atomic) }
        } catch { problem = "The report couldn’t be saved: \(error.localizedDescription)" }
    }
}
