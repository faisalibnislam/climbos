import MaclovingKit
import MaclovingOnboarding
import SwiftUI
import UniformTypeIdentifiers
import WebGradeKit

@main
struct WebGradeApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    private var model: AppModel { appDelegate.model }

    /// Unit tests launch the app as their host: keep it invisible so it never takes focus or opens a window.
    static let isTesting = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil

    init() {
        if Self.isTesting { NSApplication.shared.setActivationPolicy(.prohibited) }
    }

    var body: some Scene {
        Window("WebGrade", id: "main") {
            MainWindowView()
                .environment(model)
                .maclovingOnboarding(pages: onboardingPages)
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1180, height: 780)
        .defaultLaunchBehavior(Self.isTesting ? .suppressed : .automatic)
        .windowResizability(.contentMinSize)
        .commands {
            MaclovingCommands(macloving: model.macloving)
            MaclovingOnboardingCommand(pages: onboardingPages)
            WebGradeCommands(model: model)
        }

        Window("Sign In", id: "sign-in") {
            SignInView()
                .environment(model)
        }
        .defaultSize(width: 1000, height: 760)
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
    /// Tests build their own models, so the host never reads the owner's reports, settings or API key.
    let model = WebGradeApp.isTesting
        ? AppModel(folder: .temporaryDirectory.appending(path: "webgrade-host"), defaults: UserDefaults(suiteName: "webgrade-host")!, readKey: { nil }, writeKey: { _ in false })
        : AppModel()

    func applicationDidFinishLaunching(_ notification: Notification) {
        if !WebGradeApp.isTesting { model.listenForChatApps() }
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

struct WebGradeCommands: Commands {
    let model: AppModel

    private var shown: Run? { if case .run(let id) = model.destination { model.run(id) } else { nil } }

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Test") { model.destination = .newTest }
                .keyboardShortcut("n")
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
                .disabled(shown == nil || model.engine?.run.id == shown?.id)
        }
    }
}
