import AppKit
import MaclovingOnboarding
import SwiftUI
import Testing
@testable import WebGrade
@testable import WebGradeKit

/// Draws every screen in a window that is never shown, in light and dark, for looking at. Scripts/snapshots.sh copies the files out.
@MainActor @Suite("Snapshots", .serialized)
struct SnapshotTests {
    static let out = FileManager.default.temporaryDirectory.appending(path: "snapshots", directoryHint: .isDirectory)
    static let wide = CGSize(width: 1180, height: 780)
    static let narrow = CGSize(width: Metrics.sidebarWidth + Metrics.cardMinWidth + Metrics.containerMargin, height: 600)

    func render<V: View>(_ view: V, _ name: String, _ size: CGSize = wide) throws {
        try FileManager.default.createDirectory(at: Self.out, withIntermediateDirectories: true)
        for dark in [false, true] {
            let look = NSAppearance(named: dark ? .darkAqua : .aqua)!
            let host = NSHostingView(rootView: view.frame(width: size.width, height: size.height).background(Color(nsColor: .windowBackgroundColor)))
            host.frame = CGRect(origin: .zero, size: size)
            let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.appearance = look; host.appearance = look
            window.contentView = host
            for _ in 0..<12 { host.layoutSubtreeIfNeeded(); RunLoop.main.run(until: Date().addingTimeInterval(0.04)) }
            let rep = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            try #require(rep.representation(using: .png, properties: [:])).write(to: Self.out.appending(path: "\(name)-\(dark ? "dark" : "light").png"))
            window.close()
        }
    }

    @Test func newTest() throws {
        let m = try Sample.model()
        m.draft.address = "tidypots.example"
        try render(MainWindowView().environment(m), "01-new-test")
        m.draft.mode = .task; m.draft.signIn = true
        try render(MainWindowView().environment(m), "02-new-test-task-narrow", Self.narrow)
        try render(MainWindowView().environment(try Sample.model(runs: 0, hasKey: false)), "03-first-launch")
    }

    @Test func visitors() throws {
        let m = try Sample.model(); m.destination = .visitors
        try render(MainWindowView().environment(m), "04-visitors")
    }

    @Test func report() throws {
        let m = try Sample.model(); m.destination = .run(m.runs[1].id)
        for (i, tab) in ReportTab.allCases.enumerated() {
            m.tab = tab
            if tab == .compare { m.destination = .run(m.runs[0].id) }
            if tab == .visitors { m.replay = Evidence(visitor: "V02", step: 1) }
            try render(MainWindowView().environment(m), "1\(i)-report-\(tab.rawValue)", CGSize(width: 1180, height: 900))
        }
        m.destination = .run(m.runs[1].id); m.tab = .findings
        try render(MainWindowView().environment(m), "16-report-narrow", Self.narrow)
    }

    @Test func running() throws {
        let m = try Sample.model(runs: 1)
        let live = try Sample.run(in: m.store, finished: 4)
        let e = RunEngine(resuming: live, client: ClaudeClient(key: ""), store: m.store, previous: nil)
        e.show(.visiting, pause: nil)
        try render(LiveRunView(engine: e).environment(m), "20-running", CGSize(width: 940, height: 760))
        e.show(.visiting, pause: .spendLimit)
        try render(LiveRunView(engine: e).environment(m), "21-limit", CGSize(width: 760, height: 560))
        var stopped = live; stopped.status = .interrupted
        try render(UnfinishedRunView(run: stopped).environment(m), "22-unfinished", CGSize(width: 940, height: 560))
    }

    @Test func settings() throws {
        let m = try Sample.model(runs: 1), none = try Sample.model(runs: 0, hasKey: false)
        m.preferences.signIns = ["tidypots.example": UUID().uuidString]
        for c in SettingsCategory.allCases { try render(SettingsView(category: c).environment(m), "30-settings-\(c.rawValue)", CGSize(width: 760, height: 500)) }
        try render(SettingsView().environment(none), "31-settings-no-key", CGSize(width: 760, height: 500))
    }

    /// Opt-in: the kit's writer has crashed test hosts after saving its files.
    @Test(.enabled(if: ProcessInfo.processInfo.environment["WEBGRADE_ONBOARDING"] == "1"))
    func onboarding() throws { try MaclovingOnboarding.writeSnapshots(to: Self.out.appending(path: "onboarding", directoryHint: .isDirectory), pages: onboardingPages) }
}
