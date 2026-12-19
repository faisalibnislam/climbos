import ClimbOSKit
import SwiftUI

struct MainWindowView: View {
    static let welcomedKey = "welcomed"
    @Environment(AppModel.self) private var model
    @AppStorage(MainWindowView.welcomedKey) private var welcomed = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.panel, style: .continuous)
        Group {
            if model.sync != nil {
                HStack(spacing: 0) {
                    SidebarView()
                        .frame(width: Metrics.sidebarWidth)
                    screen
                        .frame(minWidth: Metrics.panelMinWidth, maxWidth: .infinity, maxHeight: .infinity)
                        .background(Theme.surface, in: shape)
                        .clipShape(shape)
                        .overlay { shape.strokeBorder(Theme.line2) }
                        .padding([.top, .trailing, .bottom], Metrics.panelMargin)
                }
                .sheet(isPresented: Binding(get: { !welcomed && !ClimbOSApp.isTesting }, set: { if !$0 { welcomed = true } })) { WelcomeView() }
            } else if model.account.isSignedIn { NoTeamView() } else { AccountSignIn() }
        }
        .frame(minWidth: Metrics.sidebarWidth + Metrics.panelMinWidth + Metrics.panelMargin)
        .background(Theme.shell)
        .ignoresSafeArea()
        .containerBackground(Theme.shell, for: .window)
        .frame(minHeight: 600)
        .tint(Theme.leaf)
        .alert("Something went wrong", isPresented: Binding(get: { model.problem != nil }, set: { if !$0 { model.problem = nil } })) {
            Button("OK") {}
        } message: { Text(model.problem ?? "") }
    }

    @ViewBuilder private var screen: some View {
        switch model.destination {
        case .newTest: NewTestView()
        case .visitors: VisitorsView()
        case .run(let id):
            if let test = model.liveTest(id) {
                LiveRunView(test: test)
            } else if let run = model.run(id) {
                if run.analysis != nil { ReportView(run: run) } else { UnfinishedRunView(run: run) }
            } else {
                NewTestView()
            }
        }
    }
}

struct SidebarView: View {
    @Environment(AppModel.self) private var model
    @State private var deleting: Run?
    @State private var search = ""
    @FocusState private var searching: Bool

    private var runs: [Run] {
        let q = search.trimmingCharacters(in: .whitespaces)
        return q.isEmpty ? model.runs : model.runs.filter { "\($0.host) \($0.site?.name ?? "")".localizedCaseInsensitiveContains(q) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Image("Logo").resizable().scaledToFit().frame(height: 20).padding(.leading, 10).accessibilityLabel("climbOS")
            if !model.runs.isEmpty {
                SearchField(text: $search, prompt: "Find a report", hint: "⌘K", identifier: "sidebar.search", focus: $searching).padding(.top, 16)
            }
            VStack(spacing: 2) {
                NavigationRow(title: "New test", icon: .plus, isSelected: model.destination == .newTest) { model.destination = .newTest }
                    .accessibilityIdentifier("sidebar.newTest")
                NavigationRow(title: "Visitors", icon: .users, isSelected: model.destination == .visitors) { model.destination = .visitors }
                    .accessibilityIdentifier("sidebar.visitors")
            }
            .padding(.top, 14)
            if !model.runs.isEmpty {
                Text("Reports").font(.captionText).foregroundStyle(Theme.fg2).padding(.leading, 10).padding(.top, 16).padding(.bottom, 4)
                    .accessibilityAddTraits(.isHeader)
            }
            ScrollView {
                LazyVStack(spacing: 2) {
                    ForEach(runs) { saved in
                        let run = model.run(saved.id) ?? saved
                        RunRow(run: run, isSelected: model.destination == .run(run.id), isRunning: model.liveTest(run.id) != nil) { model.destination = .run(run.id) }
                            .contextMenu {
                                Button("Test Again") { model.testAgain(run) }
                                Button("Delete…", role: .destructive) { deleting = run }.disabled(model.liveTest(run.id) != nil)
                            }
                    }
                    if runs.isEmpty, !search.isEmpty { Text("No report matches “\(search)”.").font(.meta).foregroundStyle(Theme.fg2).frame(maxWidth: .infinity, alignment: .leading).padding(10) }
                }
                .padding(1)
            }
            .scrollIndicators(.never)
            .padding(-1)
            VStack(spacing: 8) {
                if model.isOutOfCredit {
                    Button { model.openAccountPage("app/settings/credits") } label: { IconLabel("Add credit", .circleDollar).frame(maxWidth: .infinity) }.buttonStyle(.climbPrimary)
                }
                SettingsLink {
                    HStack(spacing: 8) { Icon(.gear).foregroundStyle(Theme.fg2); Text("Settings").font(.ui); Spacer(minLength: 0) }
                }
                .buttonStyle(NavigationRowStyle(isSelected: false))
                .help("Open Settings (⌘,)")
                AccountMenu()
            }
            .padding(.top, 8)
        }
        .padding(.horizontal, 12)
        .padding(.top, Metrics.trafficLightsInset)
        .padding(.bottom, 12)
        .focusable()
        .focusEffectDisabled()
        .onMoveCommand { direction in
            let all = [Destination.newTest, .visitors] + runs.map { .run($0.id) }
            guard let i = all.firstIndex(of: model.destination) else { return }
            switch direction {
            case .up where i > 0: model.destination = all[i - 1]
            case .down where i < all.count - 1: model.destination = all[i + 1]
            default: break
            }
        }
        .onChange(of: model.findsReport) { if model.findsReport { searching = true; model.findsReport = false } }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Sidebar")
        .confirmationDialog("Delete the report for \(deleting?.host ?? "")?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { run in
            Button("Delete", role: .destructive) { Task { await model.delete(run) } }
        } message: { _ in Text("It goes for the whole team, here and on the web. Links to it stop working.") }
    }
}

/// The team at the bottom of the sidebar, with its credit, and the ways to change either.
private struct AccountMenu: View {
    @Environment(AppModel.self) private var model
    private var detail: String {
        switch model.sync?.state {
        case .working(let what): return what
        case .offline: return model.sync.map { $0.waiting > 0 ? "Offline, \($0.waiting) waiting to sync" : "Offline" } ?? "Offline"
        case .problem: return "Couldn’t sync"
        default: return model.account.team.map { $0.usesOwnKey ? "Own Anthropic key" : "\(LiveRunView.money($0.credit)) credit" } ?? ""
        }
    }
    var body: some View {
        let account = model.account
        Menu {
            if account.teams.count > 1 {
                Picker("Team", selection: Binding(get: { account.team?.id ?? "" }, set: { id in Task { do { try await account.choose(id) } catch { model.problem = error.localizedDescription } } })) {
                    ForEach(account.teams) { Text($0.name).tag($0.id) }
                }
                .pickerStyle(.inline).disabled(model.accountIsBusy != nil)
                Divider()
            }
            Button("Add Credit…") { model.openAccountPage("app/settings/credits") }
            Button("Open climbos.app") { model.openAccountPage("app") }
            Button("Sync Now") { model.sync?.poke() }
            Divider()
            Button("Sign Out") { Task { await account.signOut() } }.disabled(model.accountIsBusy != nil)
        } label: {
            HStack(spacing: 10) {
                Text(String((account.team?.name ?? "").prefix(1)).uppercased()).font(.uiStrong).foregroundStyle(Theme.sage).frame(width: 24, height: 24)
                    .background(Theme.limeSoft, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
                VStack(alignment: .leading, spacing: 1) {
                    Text(account.team?.name ?? "").font(.ui).foregroundStyle(Theme.fg)
                    Text(detail).font(.inter(11)).foregroundStyle(Theme.fg2).monospacedDigit()
                }
                .lineLimit(1)
                Spacer(minLength: 0)
                Icon(.anglesUpDown, size: 11).foregroundStyle(Theme.fg3)
            }
        }
        .menuStyle(.button).buttonStyle(NavigationRowStyle(isSelected: false, height: 44)).menuIndicator(.hidden)
        .help(account.person?.email ?? "")
        .accessibilityLabel("Team \(account.team?.name ?? ""), \(detail)")
        .accessibilityIdentifier("sidebar.account")
    }
}

/// A letter grade on its own color.
struct GradeBadge: View {
    let letter: String?
    var size: CGFloat = 24
    var body: some View {
        Text(letter ?? "–")
            .font(.inter(size * 0.5, .semibold))
            .foregroundStyle(letter.map(Theme.grade) ?? Theme.fg2)
            .frame(width: size, height: size)
            .background(letter.map(Theme.gradeFill) ?? Theme.hover, in: RoundedRectangle(cornerRadius: size > 40 ? Radius.panel : Radius.chip, style: .continuous))
    }
}

/// One report in the sidebar: grade, website and date, on two lines.
private struct RunRow: View {
    let run: Run
    let isSelected: Bool
    let isRunning: Bool
    let action: () -> Void

    private var detail: String {
        if isRunning { return "\(run.completed.count) of \(run.visits.count) visitor\(run.visits.count == 1 ? "" : "s") done" }
        return run.analysis == nil ? "Not finished" : run.date.formatted(date: .abbreviated, time: .shortened)
    }

    var body: some View {
        let card = Scorecard(run)
        Button(action: action) {
            HStack(spacing: 10) {
                if isRunning { ProgressView().controlSize(.small).frame(width: 24) } else { GradeBadge(letter: card?.letter) }
                VStack(alignment: .leading, spacing: 1) {
                    Text(run.host).font(isSelected ? .uiMedium : .ui).foregroundStyle(Theme.fg).truncationMode(.middle)
                    Text(detail).font(.inter(11)).foregroundStyle(Theme.fg2).monospacedDigit()
                }
                .lineLimit(1)
                Spacer(minLength: 0)
            }
        }
        .buttonStyle(NavigationRowStyle(isSelected: isSelected, height: 44))
        .help(run.setup.url.absoluteString)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(run.host), \(card.map { "grade \($0.letter), " } ?? "")\(detail)")
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    }
}
