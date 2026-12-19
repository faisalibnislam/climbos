import SwiftUI
import WebGradeKit

enum SettingsCategory: String, CaseIterable, Identifiable {
    case claude, chatApps, testing, signIns, storage
    var id: Self { self }
    var title: String {
        switch self { case .claude: "Claude"; case .chatApps: "Chat Apps"; case .testing: "Testing"; case .signIns: "Sign-ins"; case .storage: "Storage" }
    }
    var symbol: String {
        switch self { case .claude: "key"; case .chatApps: "bubble.left.and.bubble.right"; case .testing: "person.2"; case .signIns: "person.badge.key"; case .storage: "internaldrive" }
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

    private var shown: [SettingsCategory] { SettingsCategory.allCases.filter { $0.matches(search.trimmingCharacters(in: .whitespaces)) } }

    var body: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 12) {
                NativeSearchField(text: $search, prompt: "Search", identifier: "settings.search")
                if shown.isEmpty {
                    Text("No results").foregroundStyle(.secondary).padding(.leading, NavigationMetrics.rowPadding)
                } else {
                    VStack(spacing: NavigationMetrics.rowSpacing) {
                        ForEach(shown) { c in NavigationRow(title: c.title, symbol: c.symbol, isSelected: category == c) { category = c } }
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, NavigationMetrics.outerInset)
            .padding(.top, Metrics.trafficLightsInset)
            .frame(width: 190)
            VStack(alignment: .leading, spacing: 0) {
                Text(category.title).font(.title3.weight(.semibold)).padding(.leading, 28).padding(.top, 18).accessibilityAddTraits(.isHeader)
                Form {
                    switch category {
                    case .claude: ClaudeSettings()
                    case .chatApps: ChatAppSettings()
                    case .testing: TestingSettings()
                    case .signIns: SignInSettings()
                    case .storage: StorageSettings()
                    }
                }
                .formStyle(.grouped)
                .scrollContentBackground(.hidden)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Color(nsColor: .controlBackgroundColor))
        }
        .ignoresSafeArea()
        .background(TransparentTitleBar())
        .containerBackground(for: .window) { WindowMaterial() }
        .frame(width: 760, height: 500)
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
        Section {
            if model.hasKey {
                LabeledContent("API key") {
                    HStack {
                        Label("In your keychain", systemImage: "checkmark.circle").foregroundStyle(.secondary).fixedSize()
                        Button("Remove…") { confirmsRemove = true }
                    }
                }
            } else {
                SecureField("API key", text: $key, prompt: Text("sk-ant-…")).onSubmit(check).disabled(isChecking)
                HStack {
                    Link("Get a key", destination: URL(string: "https://platform.claude.com/settings/keys")!)
                    Spacer()
                    if isChecking { ProgressView().controlSize(.small) }
                    Button("Check and Save", action: check).disabled(key.trimmingCharacters(in: .whitespaces).isEmpty || isChecking)
                }
            }
            if let message { Label(message, systemImage: "exclamationmark.triangle").foregroundStyle(.red) }
        } footer: { Text("Checking is free. The key goes only to Anthropic.") }
        .confirmationDialog("Remove the API key?", isPresented: $confirmsRemove) {
            Button("Remove", role: .destructive) { model.removeKey() }
        } message: { Text("You’ll need to paste it again to run tests. This doesn’t cancel the key at Anthropic.") }
        Section {
            Picker("Visitors", selection: $p.visitorModel) {
                ForEach(ClaudeModel.all) { m in Text("\(m.title), \(NewTestView.dollars(TestSetup.estimate(visitors: 10, visitorModel: m.id, reportModel: p.reportModel))) for 10").tag(m.id) }
            }
            Picker("Report", selection: $p.reportModel) { ForEach(ClaudeModel.all) { Text($0.title).tag($0.id) } }
        } header: { Text("Models") } footer: {
            Text("Cheaper models notice less. If Opus or Sonnet declines a page for safety reasons, Anthropic may pass that request to another Claude model.")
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

/// How to connect ChatGPT and Claude Desktop. The sandbox keeps WebGrade from changing their settings itself.
private struct ChatAppSettings: View {
    @State private var copied: String?

    private func copyButton(_ title: String, _ text: String) -> some View {
        Button(copied == title ? "Copied" : title) {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            copied = title
        }
    }
    var body: some View {
        Section {
            Text("In ChatGPT, open Settings > MCP servers, add a server named webgrade, choose STDIO and paste the command. Then restart ChatGPT.")
            LabeledContent("Command") { copyButton("Copy Command", ChatApps.helper.path(percentEncoded: false)) }
        } header: { Text("ChatGPT") }
        Section {
            Text("In Claude, open Settings > Developer > Edit Config and add this to the file. If it already lists servers, add only the webgrade part. Then restart Claude.")
            LabeledContent("Configuration") { copyButton("Copy Configuration", ChatApps.claudeConfiguration) }
        } header: { Text("Claude Desktop") } footer: {
            Text("Then ask, for example: “Test example.com with 3 WebGrade visitors.” The chat plays the visitors on your own plan, one at a time, and the test appears here. Chats can have access to your other tools, so test only websites you trust this way. Connect again if you move WebGrade.")
        }
    }
}

private struct TestingSettings: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        @Bindable var p = model.preferences
        Section {
            Picker("Number of visitors", selection: $p.visitorCount) { ForEach([5, 10, 25, 50], id: \.self) { Text("\($0)").tag($0) } }
                .onChange(of: p.visitorCount) { model.draft.count = p.visitorCount }
            Picker("Visitors at once", selection: $p.parallel) { ForEach([1, 2, 3, 5, 8], id: \.self) { Text("\($0)").tag($0) } }
        } footer: { Text("More at once is faster, but uses more memory and can reach Anthropic’s rate limit on a new account.") }
        Section {
            LabeledContent("Pause and ask at") {
                TextField("Pause and ask at", value: $p.spendLimit, format: .currency(code: "USD").precision(.fractionLength(0...2))).labelsHidden().multilineTextAlignment(.trailing).frame(width: 90)
            }
        } header: { Text("Spending") } footer: { Text("For each test. Amounts are worked out from Anthropic’s list prices, so your bill can differ slightly.") }
    }
}

private struct SignInSettings: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        let hosts = model.preferences.signIns.keys.sorted()
        Section {
            if hosts.isEmpty { Text("No saved sign-ins").foregroundStyle(.secondary) }
            ForEach(hosts, id: \.self) { host in
                LabeledContent(host) { Button("Remove") { Task { await model.removeSignIn(host) } } }
            }
        } footer: { Text("Cookies and site data from the Sign In window, kept on this Mac. WebGrade never sees or stores your passwords. Removing a sign-in here doesn’t sign you out on the website’s side.") }
    }
}

private struct StorageSettings: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        Section {
            LabeledContent("Reports", value: "\(model.runs.count)")
            LabeledContent("Location") {
                Button("Show in Finder") {
                    try? FileManager.default.createDirectory(at: model.store.folder, withIntermediateDirectories: true)
                    NSWorkspace.shared.activateFileViewerSelecting([model.store.folder])
                }
            }
        } footer: { Text("Reports and screenshots stay on this Mac. To delete one, Control-click it in the sidebar.") }
    }
}
