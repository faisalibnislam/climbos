import ClimbOSKit
import SwiftUI
import UniformTypeIdentifiers

@main
struct ClimbOSApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    private var model: AppModel { appDelegate.model }

    /// Unit tests launch the app as their host: keep it invisible so it never takes focus or opens a window.
    static let isTesting = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil

    init() {
        if Self.isTesting { NSApplication.shared.setActivationPolicy(.prohibited) }
    }

    var body: some Scene {
        Window("climbOS", id: "main") {
            MainWindowView()
                .environment(model)
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1180, height: 780)
        .defaultLaunchBehavior(Self.isTesting ? .suppressed : .automatic)
        .windowResizability(.contentMinSize)
        .commands {
            AboutCommands(updates: appDelegate.updates)
            ClimbOSCommands(model: model)
        }

        Window("Sign In", id: "sign-in") {
            SignInView()
                .environment(model)
        }
        .defaultSize(width: 1000, height: 760)
        .defaultLaunchBehavior(.suppressed)
        .restorationBehavior(.disabled)

        Window("About climbOS", id: "about") { AboutView() }
            .windowStyle(.hiddenTitleBar)
            .windowResizability(.contentSize)
            .defaultLaunchBehavior(.suppressed)
            .restorationBehavior(.disabled)

        Settings {
            SettingsView()
                .environment(model)
        }
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    /// Tests build their own models, so the host never reads the owner's reports, settings or sign-in.
    let model = ClimbOSApp.isTesting
        ? AppModel(folder: .temporaryDirectory.appending(path: "climbos-host"), defaults: UserDefaults(suiteName: "climbos-host")!, cloud: CloudClient(base: URL(string: "https://climbos.invalid")!), readToken: { nil }, writeToken: { _ in false })
        : AppDelegate.ownModel()

    /// A development build that uses a server on this Mac keeps its reports, settings and sign-in apart from the real ones.
    private static func ownModel() -> AppModel {
        #if DEBUG
        if Account.server.host() != "climbos.app" {
            Keychain.service = "app.climbos.climbOS.session.local"
            return AppModel(folder: .applicationSupportDirectory.appending(path: "climbOS Local", directoryHint: .isDirectory), defaults: UserDefaults(suiteName: "climbos-local")!)
        }
        #endif
        return AppModel()
    }
    let updates = Updates(starts: !ClimbOSApp.isTesting)

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard !ClimbOSApp.isTesting else { return }
        OldData.removeOnce()
        model.listenForChatApps()
    }
    func applicationDidBecomeActive(_ notification: Notification) {
        guard !ClimbOSApp.isTesting, model.account.isSignedIn else { return }
        model.sync?.poke()
        Task { try? await model.account.refreshPerson() }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard model.isRunning else { return .terminateNow }
        let alert = NSAlert()
        alert.messageText = "A test is still running."
        alert.informativeText = "If you quit, visitors who are browsing stop. You can write a report later from the ones who finished."
        alert.addButton(withTitle: "Keep Running")
        alert.addButton(withTitle: "Quit")
        return alert.runModal() == .alertFirstButtonReturn ? .terminateCancel : .terminateNow
    }
}

/// About, updates and help.
private struct AboutCommands: Commands {
    @ObservedObject var updates: Updates
    @Environment(\.openWindow) private var openWindow
    @AppStorage(MainWindowView.welcomedKey) private var welcomed = false

    var body: some Commands {
        CommandGroup(replacing: .appInfo) {
            Button("About climbOS") { openWindow(id: "about") }
            Button("Check for Updates…") { updates.check() }.disabled(!updates.canCheck)
        }
        CommandGroup(replacing: .help) {
            Button("Welcome to climbOS") { openWindow(id: "main"); welcomed = false }
            Button("climbOS Website") { NSWorkspace.shared.open(URL(string: "https://climbos.app")!) }
        }
    }
}

struct ClimbOSCommands: Commands {
    let model: AppModel

    private var shown: Run? { if case .run(let id) = model.destination { model.run(id) } else { nil } }

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Test") { model.destination = .newTest }
                .keyboardShortcut("n")
                .disabled(model.sync == nil)
            Button("Find Report") { model.findsReport = true }
                .keyboardShortcut("k")
                .disabled(model.runs.isEmpty)
        }
        // The sidebar is always visible, so there is no Show/Hide Sidebar item.
        CommandGroup(replacing: .sidebar) {}
        CommandGroup(replacing: .importExport) {
            Button("Export as PDF…") { if let shown { model.export(shown, as: .pdf) } }
                .keyboardShortcut("e")
                .disabled(shown?.analysis == nil)
            Button("Export as Web Page…") { if let shown { model.export(shown, as: .html) } }
                .keyboardShortcut("e", modifiers: [.command, .shift])
                .disabled(shown?.analysis == nil)
        }
        CommandMenu("Report") {
            ForEach(Array(ReportTab.allCases.enumerated()), id: \.element) { i, tab in
                Button(tab.title) { model.tab = tab }
                    .keyboardShortcut(KeyEquivalent(Character("\(i + 1)")), modifiers: .command)
            }
            .disabled(shown?.analysis == nil)
            Divider()
            Button("Test Again") { if let shown { model.testAgain(shown) } }
                .keyboardShortcut("r")
                .disabled(shown.map { model.liveTest($0.id) != nil } ?? true)
        }
    }
}
