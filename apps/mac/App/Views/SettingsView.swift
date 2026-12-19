import ClimbOSKit
import SwiftUI

enum SettingsCategory: String, CaseIterable, Identifiable {
    case account, team, testing, chatApps, signIns, storage
    var id: Self { self }
    var title: String {
        switch self { case .account: "Account"; case .team: "Team"; case .testing: "Testing"; case .chatApps: "Chat apps"; case .signIns: "Sign-ins"; case .storage: "Sync and storage" }
    }
    var icon: IconName {
        switch self { case .account: .user; case .team: .users; case .testing: .gear; case .chatApps: .message; case .signIns: .lock; case .storage: .arrowsRotate }
    }
    /// What search looks through.
    var terms: [String] {
        switch self {
        case .account: ["Email", "Name", "Sign out", "Authenticator", "Recovery codes", "Credit", "Delete account"]
        case .team: ["People", "Invite", "Members", "Branding", "API keys", "Webhooks", "Domain"]
        case .testing: ["Number of visitors", "Visitors at once", "Spending limit", "Cost", "Pause"]
        case .chatApps: ["ChatGPT", "Claude Desktop", "MCP server", "Plan", "Connect"]
        case .signIns: ["Saved sign-ins", "Website login", "Remove"]
        case .storage: ["Reports folder", "Finder", "Disk space", "Screenshots", "Offline"]
        }
    }
    func matches(_ q: String) -> Bool { q.isEmpty || ([title] + terms).contains { $0.localizedCaseInsensitiveContains(q) } }
}

struct SettingsView: View {
    @State var category = SettingsCategory.account
    @Environment(AppModel.self) private var model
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
                        if model.sync == nil {
                            EmptyState(icon: .lock, title: "Sign in to climbOS first", message: "Settings belong to your account and team.")
                        } else { switch category {
                        case .account: AccountSettings()
                        case .team: TeamSettings()
                        case .chatApps: ChatAppSettings()
                        case .testing: TestingSettings()
                        case .signIns: SignInSettings()
                        case .storage: StorageSettings()
                        } }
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

private struct AccountSettings: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        let account = model.account
        Invitations()
        FormCard(title: "You", note: "Your authenticator app, recovery codes and other devices are managed on climbos.app.") {
            FormRow(title: "Name") { Text(account.person?.name ?? "").font(.ui).foregroundStyle(Theme.fg2) }
            FormRow(title: "Email") { Text(account.person?.email ?? "").font(.ui).foregroundStyle(Theme.fg2).textSelection(.enabled) }
            FormRow(title: "Sign-in and devices") { Button("Open") { model.openAccountPage("app/settings/account") }.buttonStyle(.climbSecondary) }
            FormRow(title: "This Mac") {
                if let why = model.accountIsBusy { Text(why).font(.meta).foregroundStyle(Theme.fg2) }
                Button("Sign out") { Task { await account.signOut() } }.buttonStyle(.climbSecondary).disabled(model.accountIsBusy != nil)
            }
        }
        FormCard(title: "Credit", note: account.team?.usesOwnKey == true ? "climbOS support allowed this team to use its own key, so Anthropic bills you directly." : "Every test in the team uses this credit, here and on the web. Packs start at $5 and are paid in your browser.") {
            if let team = account.team {
                if team.usesOwnKey { FormRow(title: "Anthropic key") { Text("ends in \(team.customKey.tail ?? "")").font(.ui).foregroundStyle(Theme.fg2) } }
                FormRow(title: team.name) {
                    Text(LiveRunView.money(team.credit)).font(.uiStrong).foregroundStyle(Theme.fg).monospacedDigit()
                    Button("Add credit") { model.openAccountPage("app/settings/credits") }.buttonStyle(.climbPrimary)
                }
            }
        }
    }
}

private struct TeamSettings: View {
    @Environment(AppModel.self) private var model
    @State private var email = ""
    @State private var role = "member"
    @State private var isSending = false
    @State private var message: String?

    var body: some View {
        let account = model.account
        if let team = account.team {
            FormCard(title: "Team") {
                FormRow(title: "Working in") {
                    ClimbSelect(label: "Team", selection: Binding(get: { team.id }, set: { id in Task { do { try await account.choose(id) } catch { model.problem = error.localizedDescription } } }),
                                options: account.teams.map(\.id), title: { id in account.teams.first { $0.id == id }?.name ?? team.name })
                        .disabled(model.accountIsBusy != nil)
                }
                FormRow(title: "Your role") { Text(Account.teamTags[team.role] ?? "").font(.ui).foregroundStyle(Theme.fg2) }
            }
            FormCard(title: "People") {
                ForEach(team.people ?? []) { p in
                    HStack {
                        VStack(alignment: .leading, spacing: 1) { Text(p.name).font(.ui).foregroundStyle(Theme.fg); Text(p.email).font(.meta).foregroundStyle(Theme.fg2).textSelection(.enabled) }
                        Spacer()
                        Text(Account.teamTags[p.role] ?? "").font(.ui).foregroundStyle(Theme.fg2)
                    }
                }
                ForEach(team.invites ?? []) { i in FormRow(title: i.email) { Text("Invited").font(.ui).foregroundStyle(Theme.fg2) } }
                if team.manages {
                    HStack(spacing: 8) {
                        ClimbField(label: "Email", text: $email, prompt: "name@example.com", identifier: "team.invite").onSubmit(invite)
                        ClimbSelect(label: "Role", selection: $role, options: ["member", "admin"], title: { Account.teamTags[$0] ?? "" }, width: 110)
                        Button(isSending ? "Inviting…" : "Invite", action: invite).buttonStyle(.climbPrimary).disabled(!email.contains("@") || isSending)
                    }
                    if let message { Notice(text: message) }
                }
            } note: {
                HStack(spacing: 4) {
                    Text("Roles, branding, your own address, API keys and webhooks are on climbos.app.")
                    Button("Open") { model.openAccountPage("app/settings/team") }.buttonStyle(.climbLink)
                }
            }
        }
    }
    private func invite() {
        guard !isSending, email.contains("@") else { return }
        isSending = true; message = nil
        Task {
            do { try await model.account.invite(email.trimmingCharacters(in: .whitespaces), role: role); email = "" } catch { message = error.localizedDescription }
            isSending = false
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

/// How the team's new tests start, on every Mac and on the web.
private struct TestingSettings: View {
    @Environment(AppModel.self) private var model
    private func value<V>(_ path: WritableKeyPath<TeamDefaults, V>, _ d: TeamDefaults) -> Binding<V> {
        Binding(get: { model.account.team?.defaults[keyPath: path] ?? d[keyPath: path] }, set: { new in model.account.setDefaults(failed: { model.problem = $0 }) { $0[keyPath: path] = new } })
    }
    var body: some View {
        if let team = model.account.team {
            let d = team.defaults
            if !team.manages { Text("Owners and admins can change these.").font(.ui).foregroundStyle(Theme.fg2) }
            Group {
                if team.models == true {
                    FormCard(title: "Models", note: "Cheaper models notice less. If Opus or Sonnet declines a page for safety reasons, Anthropic may pass that request to another Claude model.") {
                        FormRow(title: "Visitors") {
                            ClimbSelect(label: "Visitors", selection: value(\.visitorModel, d), options: ClaudeModel.all.map(\.id), title: { id in
                                "\(ClaudeModel.named(id).title), \(NewTestView.dollars(TestSetup.estimate(visitors: 10, visitorModel: id, reportModel: d.reportModel) * model.account.share)) for 10"
                            }, width: 280)
                        }
                        FormRow(title: "Report") { ClimbSelect(label: "Report", selection: value(\.reportModel, d), options: ClaudeModel.all.map(\.id), title: { ClaudeModel.named($0).title }, width: 280) }
                    }
                }
                FormCard(title: "Visitors", note: "More at once is faster, but uses more memory.") {
                    FormRow(title: "Number of visitors") {
                        ClimbSelect(label: "Number of visitors", selection: value(\.visitorCount, d), options: Array(Set([5, 10, 25, 50, d.visitorCount])).sorted(), title: { "\($0)" }, width: 110)
                            .onChange(of: d.visitorCount) { model.draft.count = d.visitorCount }
                    }
                    FormRow(title: "Visitors at once") { ClimbSelect(label: "Visitors at once", selection: value(\.parallel, d), options: Array(1...6), title: { "\($0)" }, width: 110) }
                }
                FormCard(title: "Spending", note: "For each test. You can change it when you start one.") {
                    FormRow(title: "Pause and ask at") {
                        ClimbNumberField(label: "Pause and ask at", value: Binding(get: { (model.account.team?.defaults.spendLimit ?? d.spendLimit) / 1_000_000 }, set: { v in
                            model.account.setDefaults(failed: { model.problem = $0 }) { $0.spendLimit = (min(500, max(1, v)) * 1_000_000).rounded() }
                        }), format: .currency(code: "USD").precision(.fractionLength(0...2)), width: 110)
                            .onChange(of: d.spendLimit) { model.draft.limit = d.spendLimit / 1_000_000 }
                    }
                }
            }
            .disabled(!team.manages)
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
    private var state: String {
        switch model.sync?.state {
        case .upToDate: "Up to date"
        case .working(let what): what
        case .offline: "Offline"
        case .problem(let why): why
        default: "Starting"
        }
    }
    var body: some View {
        FormCard(title: "Sync", note: "Reports, screenshots and visitor sets are the same on every Mac and on climbos.app. What you do offline is sent later.") {
            FormRow(title: "Status") {
                Text(state).font(.ui).foregroundStyle(Theme.fg2).multilineTextAlignment(.trailing)
                Button("Sync now") { model.sync?.poke() }.buttonStyle(.climbSecondary)
            }
            if case .working = model.sync?.state { ProgressView().progressViewStyle(.linear) }
            FormRow(title: "Waiting to be sent") { Text("\(model.sync?.waiting ?? 0)").font(.ui).foregroundStyle(Theme.fg2).monospacedDigit() }
        }
        FormCard(title: "Reports", note: "To delete a report for the whole team, Control-click it in the sidebar.") {
            FormRow(title: "Reports on this Mac") { Text("\(model.runs.count)").font(.ui).foregroundStyle(Theme.fg2).monospacedDigit() }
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
