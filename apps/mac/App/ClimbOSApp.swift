import SwiftUI
import UserNotifications

@main
struct ClimbOSApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    /// Unit tests launch the app as their host: keep it invisible so it never takes focus or opens a window.
    static let isTesting = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil

    init() { if Self.isTesting { NSApplication.shared.setActivationPolicy(.prohibited) } }

    var body: some Scene {
        Window("climbOS", id: "main") { MainView(shell: appDelegate.shell) }
            .windowStyle(.hiddenTitleBar)
            .defaultSize(width: 1180, height: 780)
            .defaultLaunchBehavior(Self.isTesting ? .suppressed : .automatic)
            .windowResizability(.contentMinSize)
            .commands { ClimbOSCommands(shell: appDelegate.shell, updates: appDelegate.updates) }

        Window("About climbOS", id: "about") { AboutView() }
            .windowStyle(.hiddenTitleBar)
            .windowResizability(.contentSize)
            .defaultLaunchBehavior(.suppressed)
            .restorationBehavior(.disabled)
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    let shell: Shell
    let updates: Updates

    override init() {
        signal(SIGPIPE, SIG_IGN)  // a helper that quits must not take the app with it
        #if !DEBUG
        if !ClimbOSApp.isTesting { OldData.removeOnce() }  // first: the old app's folders have this app's names
        #endif
        shell = Shell()
        updates = Updates(starts: !ClimbOSApp.isTesting && Site.isLive)
        super.init()
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        guard !ClimbOSApp.isTesting else { return }
        UNUserNotificationCenter.current().delegate = shell
        shell.open()
        shell.listenForChatApps()
    }
    func applicationWillTerminate(_ notification: Notification) { shell.listening.stop() }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let test = shell.player.test else { return .terminateNow }
        let alert = NSAlert()
        alert.messageText = "A test is still running"
        alert.informativeText = test.isChat ? "If you quit, the test stops. Finished visits are kept." : "If you quit, the test waits. Open climbOS again to go on with it."
        alert.addButton(withTitle: "Keep Running")
        alert.addButton(withTitle: "Quit")
        guard alert.runModal() == .alertSecondButtonReturn else { return .terminateCancel }
        Task { await shell.player.stop(); sender.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }
}

/// The web app, or what to do when it can't be reached.
private struct MainView: View {
    let shell: Shell

    var body: some View {
        ZStack {
            Color(nsColor: Theme.shell)
            Web(view: shell.view).opacity(shell.state == .ready ? 1 : 0)
            switch shell.state {
            case .ready: EmptyView()
            case .opening:
                VStack(spacing: 14) { ProgressView().progressViewStyle(.linear).tint(Theme.lime).frame(width: 180); Text("Opening climbOS").font(.climb(13)).foregroundStyle(Theme.quiet) }
            case .failed:
                VStack(spacing: 6) {
                    Text("climbOS can’t be reached").font(.climb(16, "SemiBold")).foregroundStyle(Theme.text)
                    Text("Check this Mac’s internet connection, then try again.").font(.climb(13)).foregroundStyle(Theme.quiet)
                    Button("Try Again") { shell.retry() }.buttonStyle(.climb(true)).padding(.top, 10)
                }
            }
        }
        .ignoresSafeArea()
        .frame(minWidth: 900, minHeight: 600)
        .background(WindowFrame(name: "climbOS main window"))
    }
}

private struct ClimbOSCommands: Commands {
    let shell: Shell
    @ObservedObject var updates: Updates
    @Environment(\.openWindow) private var openWindow
    private static let tabs = [("Overview", "overview"), ("Findings", "findings"), ("Visitors", "visitors"), ("Groups", "groups"), ("Technical", "technical"), ("Compare", "compare")]

    var body: some Commands {
        CommandGroup(replacing: .appInfo) {
            Button("About climbOS") { openWindow(id: "about") }
            Button("Check for Updates…") { updates.check() }.disabled(!updates.canCheck)
        }
        CommandGroup(replacing: .appSettings) { Button("Settings…") { send("settings") }.keyboardShortcut(",") }
        CommandGroup(replacing: .newItem) {
            Button("New Test") { send("new") }.keyboardShortcut("n")
            Button("Find Report") { send("find") }.keyboardShortcut("k")
        }
        CommandGroup(replacing: .importExport) { Button("Export…") { send("export") }.keyboardShortcut("e").disabled(!shell.showsTest) }
        CommandGroup(replacing: .sidebar) {
            Button("Reload") { shell.reload() }.keyboardShortcut("r", modifiers: [.command, .shift])
            Divider()
            Button("Actual Size") { shell.view.pageZoom = 1 }.keyboardShortcut("0")
            Button("Zoom In") { shell.view.pageZoom = min(2, shell.view.pageZoom + 0.1) }.keyboardShortcut("+")
            Button("Zoom Out") { shell.view.pageZoom = max(0.7, shell.view.pageZoom - 0.1) }.keyboardShortcut("-")
            Divider()
        }
        CommandMenu("Go") {
            Button("Back") { shell.back() }.keyboardShortcut("[").disabled(!shell.canGoBack)
            Button("Forward") { shell.forward() }.keyboardShortcut("]").disabled(!shell.canGoForward)
        }
        CommandMenu("Report") {
            Group {
                ForEach(Array(Self.tabs.enumerated()), id: \.offset) { i, tab in
                    Button(tab.0) { send(tab.1) }.keyboardShortcut(KeyEquivalent(Character("\(i + 1)")))
                }
                Divider()
                Button("Test Again") { send("again") }.keyboardShortcut("r")
            }.disabled(!shell.showsTest)
        }
        CommandGroup(replacing: .help) { Button("climbOS Website") { NSWorkspace.shared.open(URL(string: "https://climbos.app")!) } }
    }
    private func send(_ name: String) { openWindow(id: "main"); shell.command(name) }
}

struct AboutView: View {
    static var version: String { Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "" }
    private var copyright: String { Bundle.main.infoDictionary?["NSHumanReadableCopyright"] as? String ?? "" }

    var body: some View {
        VStack(spacing: 0) {
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 96, height: 96).accessibilityHidden(true)
            Image("Logo").resizable().scaledToFit().frame(height: 22).padding(.top, 12).accessibilityLabel("climbOS")
            Text("Version \(Self.version)").font(.climb(13)).foregroundStyle(Theme.quiet).padding(.top, 8).textSelection(.enabled)
            HStack(spacing: 8) {
                Button("Website") { NSWorkspace.shared.open(URL(string: "https://climbos.app")!) }
                Button("Licenses") { if let url = Bundle.main.url(forResource: "LICENSES", withExtension: "md") { NSWorkspace.shared.open(url) } }
            }
            .buttonStyle(.climb(false)).padding(.top, 20)
            Text(copyright).font(.climb(11, "Medium")).foregroundStyle(Theme.quiet).padding(.top, 20)
        }
        .padding(.horizontal, 40).padding(.top, 36).padding(.bottom, 24)
        .frame(width: 380).background(Theme.surface).ignoresSafeArea()
    }
}
