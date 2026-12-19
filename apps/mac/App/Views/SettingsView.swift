import ClimbOSKit
import SwiftUI

enum SettingsCategory: String, CaseIterable, Identifiable {
    case claude, chatApps, testing, signIns, storage
    var id: Self { self }
    var title: String {
        switch self { case .claude: "Claude"; case .chatApps: "Chat apps"; case .testing: "Testing"; case .signIns: "Sign-ins"; case .storage: "Storage" }
    }
    var icon: IconName {
        switch self { case .claude: .key; case .chatApps: .message; case .testing: .users; case .signIns: .lock; case .storage: .hardDrive }
    }
    /// What search looks through.
    var terms: [String] {
        switch self {
        case .claude: ["API key", "Anthropic", "Visitor model", "Report model", "Opus", "Sonnet", "Haiku"]
        case .chatApps: ["ChatGPT", "Claude Desktop", "MCP server", "Plan", "Connect"]
        case .testing: ["Number of visitors", "Visitors at once", "Spending limit", "Cost", "Pause"]
        case .signIns: ["Saved sign-ins", "Account", "Website login", "Remove"]
        case .storage: ["Reports folder", "Finder", "Disk space", "Screenshots"]
        }
    }
    func matches(_ q: String) -> Bool { q.isEmpty || ([title] + terms).contains { $0.localizedCaseInsensitiveContains(q) } }
}

struct SettingsView: View {
    @State var category = SettingsCategory.claude
    @State private var search = ""
    @FocusState private var searching: Bool

    private var shown: [SettingsCategory] { SettingsCategory.allCases.filter { $0.matches(search.trimmingCharacters(in: .whitespaces)) } }

    var body: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 12) {
                SearchField(text: $search, prompt: "Search", identifier: "settings.search", focus: $searching)
                if shown.isEmpty {
                    Text("Nothing matches “\(search)”.").font(.meta).foregroundStyle(Theme.fg2).padding(.leading, 10)
                } else {
                    VStack(spacing: 2) {
                        ForEach(shown) { c in NavigationRow(title: c.title, icon: c.icon, isSelected: category == c) { category = c } }
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .padding(.top, Metrics.trafficLightsInset)
            .frame(width: 200)
            VStack(alignment: .leading, spacing: 0) {
                Text(category.title).font(.titleText).foregroundStyle(Theme.fg).accessibilityAddTraits(.isHeader).padding(.horizontal, Metrics.gutter).frame(height: 52)
                Theme.line2.frame(height: 1)
                ScrollView {
                    VStack(alignment: .leading, spacing: Metrics.section) {
                        switch category {
                        case .claude: ClaudeSettings()
                        case .chatApps: ChatAppSettings()
                        case .testing: TestingSettings()
                        case .signIns: SignInSettings()
                        case .storage: StorageSettings()
                        }
                    }
                    .padding(Metrics.gutter)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.panel, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: Radius.panel, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: Radius.panel, style: .continuous).strokeBorder(Theme.line2) }
            .padding([.top, .trailing, .bottom], Metrics.panelMargin)
        }
        .background(Theme.shell)
        .ignoresSafeArea()
        .background(TransparentTitleBar())
        .containerBackground(Theme.shell, for: .window)
        .tint(Theme.leaf)
        .frame(width: 780, height: 540)
        .onChange(of: search) { if let first = shown.first, !shown.contains(category) { category = first } }
    }
}

private struct ClaudeSettings: View {
    @Environment(AppModel.self) private var model
    @State private var key = ""
    @State private var isChecking = false
    @State private var message: String?
    @State private var confirmsRemove = false

    var body: some View {
        @Bindable var p = model.preferences
        FormCard(title: "API key", note: "Checking is free. The key goes only to Anthropic.") {
            if model.hasKey {
                FormRow(title: "Anthropic API key") {
                    IconLabel("In your keychain", .circleCheck).font(.ui).foregroundStyle(Theme.sage)
                    Button("Remove…") { confirmsRemove = true }.buttonStyle(.climbSecondary)
                }
            } else {
                HStack(spacing: 8) {
                    ClimbField(label: "API key", text: $key, prompt: "sk-ant-…", secure: true).onSubmit(check)
                    Button(isChecking ? "Checking…" : "Check and save", action: check).buttonStyle(.climbPrimary).disabled(key.trimmingCharacters(in: .whitespaces).isEmpty || isChecking)
                }
                .disabled(isChecking)
                HStack(spacing: 6) {
                    Text("No key yet?").foregroundStyle(Theme.fg2)
                    Button("Get one from Anthropic") { NSWorkspace.shared.open(URL(string: "https://platform.claude.com/settings/keys")!) }.buttonStyle(.climbLink)
                }
                .font(.ui)
            }
            if isChecking { ProgressView().progressViewStyle(.linear) }
            if let message { Notice(text: message) }
        }
        .confirmationDialog("Remove the API key?", isPresented: $confirmsRemove) {
            Button("Remove", role: .destructive) { model.removeKey() }
        } message: { Text("You’ll need to paste it again to run tests. This doesn’t cancel the key at Anthropic.") }
        FormCard(title: "Models", note: "Cheaper models notice less. If Opus or Sonnet declines a page for safety reasons, Anthropic may pass that request to another Claude model.") {
            FormRow(title: "Visitors") {
                ClimbSelect(label: "Visitors", selection: $p.visitorModel, options: ClaudeModel.all.map(\.id), title: { id in
                    "\(ClaudeModel.named(id).title), \(NewTestView.dollars(TestSetup.estimate(visitors: 10, visitorModel: id, reportModel: p.reportModel))) for 10"
                }, width: 280)
            }
            FormRow(title: "Report") { ClimbSelect(label: "Report", selection: $p.reportModel, options: ClaudeModel.all.map(\.id), title: { ClaudeModel.named($0).title }, width: 280) }
        }
    }

    private func check() {
        guard !isChecking else { return }
        isChecking = true; message = nil
        Task {
            do { try await model.saveKey(key); key = "" } catch { message = error.localizedDescription }
            isChecking = false
        }
    }
}

/// How to connect ChatGPT and Claude Desktop. The sandbox keeps climbOS from changing their settings itself.
private struct ChatAppSettings: View {
    @State private var copied: String?

    private func copyButton(_ title: String, _ text: String) -> some View {
        Button(copied == title ? "Copied" : title) {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            copied = title
        }
        .buttonStyle(.climbSecondary)
    }
    var body: some View {
        FormCard(title: "ChatGPT") {
            Text("In ChatGPT, open Settings > MCP servers, add a server named climbos, choose STDIO and paste the command. Then restart ChatGPT.").font(.ui).foregroundStyle(Theme.fg).fixedSize(horizontal: false, vertical: true)
            FormRow(title: "Command") { copyButton("Copy command", ChatApps.helper.path(percentEncoded: false)) }
        }
        FormCard(title: "Claude Desktop", note: "Then ask, for example: “Test example.com with 3 climbOS visitors.” The chat plays the visitors on your own plan, one at a time, and the test appears here. Chats can have access to your other tools, so test only websites you trust this way. Connect again if you move climbOS.") {
            Text("In Claude, open Settings > Developer > Edit Config and add this to the file. If it already lists servers, add only the climbos part. Then restart Claude.").font(.ui).foregroundStyle(Theme.fg).fixedSize(horizontal: false, vertical: true)
            FormRow(title: "Configuration") { copyButton("Copy configuration", ChatApps.claudeConfiguration) }
        }
    }
}

private struct TestingSettings: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        @Bindable var p = model.preferences
        FormCard(title: "Visitors", note: "More at once is faster, but uses more memory and can reach Anthropic’s rate limit on a new account.") {
            FormRow(title: "Number of visitors") {
                ClimbSelect(label: "Number of visitors", selection: $p.visitorCount, options: [5, 10, 25, 50], title: { "\($0)" }, width: 110)
                    .onChange(of: p.visitorCount) { model.draft.count = p.visitorCount }
            }
            FormRow(title: "Visitors at once") { ClimbSelect(label: "Visitors at once", selection: $p.parallel, options: [1, 2, 3, 5, 8], title: { "\($0)" }, width: 110) }
        }
        FormCard(title: "Spending", note: "For each test. Amounts are worked out from Anthropic’s list prices, so your bill can differ slightly.") {
            FormRow(title: "Pause and ask at") { ClimbNumberField(label: "Pause and ask at", value: $p.spendLimit, format: .currency(code: "USD").precision(.fractionLength(0...2)), width: 110) }
        }
    }
}

private struct SignInSettings: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        let hosts = model.preferences.signIns.keys.sorted()
        FormCard(title: "Saved sign-ins", note: "Cookies and site data from the Sign in window, kept on this Mac. climbOS never sees or stores your passwords. Removing a sign-in here doesn’t sign you out on the website’s side.") {
            if hosts.isEmpty { Text("No saved sign-ins").font(.ui).foregroundStyle(Theme.fg2) }
            ForEach(hosts, id: \.self) { host in
                FormRow(title: host) { Button("Remove") { Task { await model.removeSignIn(host) } }.buttonStyle(.climbSecondary) }
            }
        }
    }
}

private struct StorageSettings: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        FormCard(title: "Reports", note: "Reports and screenshots stay on this Mac. To delete one, Control-click it in the sidebar.") {
            FormRow(title: "Saved reports") { Text("\(model.runs.count)").font(.ui).foregroundStyle(Theme.fg2).monospacedDigit() }
            FormRow(title: "Location") {
                Button("Show in Finder") {
                    try? FileManager.default.createDirectory(at: model.store.folder, withIntermediateDirectories: true)
                    NSWorkspace.shared.activateFileViewerSelecting([model.store.folder])
                }
                .buttonStyle(.climbSecondary)
            }
        }
    }
}
