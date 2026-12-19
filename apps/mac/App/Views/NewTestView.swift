import ClimbOSKit
import SwiftUI

struct NewTestView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow

    private var counts: [Int] {
        let most = model.currentSet.people.count
        return Array(Set([5, 10, 25, 50, model.draft.count].filter { $0 < most } + [most])).sorted()
    }
    private var estimate: Double {
        guard let d = model.account.team?.defaults else { return 0 }
        return TestSetup.estimate(visitors: min(model.draft.count, model.currentSet.people.count), visitorModel: d.visitorModel, reportModel: d.reportModel) * model.account.share
    }
    static func dollars(_ v: Double) -> String { v < 1 ? "under $1" : "about \(v.formatted(.currency(code: "USD").precision(.fractionLength(0))))" }

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 0) {
            PageHeader(title: "New test", subtitle: "Send simulated visitors to a website and get a graded report.") {
                if let why = model.draftProblem, !model.draft.address.isEmpty || model.isOutOfCredit {
                    Text(why).font(.ui).foregroundStyle(Theme.fg2).lineLimit(1)
                }
                Button(model.isStarting ? "Starting…" : "Start test") { Task { await model.start() } }
                    .buttonStyle(.climbPrimary)
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(model.draftProblem != nil || model.isStarting)
                    .help("Send the visitors (⌘Return)")
                    .accessibilityIdentifier("newTest.start")
            }
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.section) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Website").font(.sectionTitle).foregroundStyle(Theme.fg).accessibilityAddTraits(.isHeader)
                        ClimbField(label: "Website", text: $model.draft.address, prompt: "example.com", height: 40, identifier: "newTest.address", focusOnAppear: model.draft.address.isEmpty)
                            .autocorrectionDisabled()
                            .onSubmit { Task { await model.start() } }
                        Text("Test websites that are yours or that you have permission to test. Addresses on this Mac, such as localhost:3000, work too.")
                            .font(.meta).foregroundStyle(Theme.fg2).fixedSize(horizontal: false, vertical: true)
                    }
                    FormCard(title: "What visitors are told") {
                        Picker("What visitors are told", selection: $model.draft.mode) {
                            ForEach(TestMode.allCases) { mode in
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(mode.title).font(.uiMedium).foregroundStyle(Theme.fg)
                                    Text(mode.explanation).font(.meta).foregroundStyle(Theme.fg2)
                                }
                                .padding(.vertical, 5).padding(.leading, 4)
                                .tag(mode)
                            }
                        }
                        .pickerStyle(.radioGroup)
                        .labelsHidden()
                        if model.draft.mode == .task {
                            ClimbField(label: "Task", text: $model.draft.task, prompt: "Find out what delivery to Spain costs", lines: 1...4, focusOnAppear: model.draft.task.isEmpty)
                        }
                    }
                    FormCard(title: "Visitors") {
                        FormRow(title: "Who visits") {
                            ClimbSelect(label: "Who visits", selection: $model.draft.setID, options: model.sets.map(\.id)) { id in model.sets.first { $0.id == id }?.name ?? "" }
                        }
                        FormRow(title: "Number of visitors") {
                            ClimbSelect(label: "Number of visitors", selection: Binding(get: { min(model.draft.count, model.currentSet.people.count) }, set: { model.draft.count = $0 }), options: counts) { "\($0)" }
                        }
                        FormRow(title: "Devices") {
                            ClimbSelect(label: "Devices", selection: $model.draft.devices, options: DeviceChoice.allCases) { $0.title }
                        }
                    } note: {
                        HStack {
                            Text("The first ten cover every age group, both devices and several countries.").opacity(model.draft.setID == VisitorSet.builtInID ? 1 : 0)
                            Spacer()
                            Button("See visitors") { model.selectedSet = model.draft.setID; model.destination = .visitors }.buttonStyle(.climbLink)
                        }
                    }
                    FormCard {
                        FormRow(title: "Visit while signed in") { Toggle("Visit while signed in", isOn: $model.draft.signIn).labelsHidden().toggleStyle(.switch).controlSize(.small) }
                        if model.draft.signIn {
                            if let host = model.draftHost {
                                let saved = model.preferences.signIns[host] != nil
                                FormRow(title: host) {
                                    Text(saved ? "Sign-in saved" : "Not signed in").font(.ui).foregroundStyle(Theme.fg2)
                                    Button(saved ? "Open…" : "Sign in…") { model.signInURL = model.draftURL; openWindow(id: "sign-in") }.buttonStyle(.climbSecondary)
                                }
                            } else {
                                Text("Enter the website first.").font(.ui).foregroundStyle(Theme.fg2)
                            }
                        }
                    } note: {
                        if model.draft.signIn {
                            Text("Use a test account if you can. Visitors act inside this account, and what it shows goes to Anthropic in screenshots. climbOS stops buttons and requests that would change the account, but a website can work in ways it doesn’t recognize.")
                        }
                    }
                    FormCard(title: "Cost", note: "\(model.account.team?.usesOwnKey == true ? "Anthropic charges your own API key." : "Tests use your team’s credit. You pay for what the test used, not the estimate.")\(model.account.team?.models == true ? " Visitors play on \(ClaudeModel.named(model.account.team?.defaults.visitorModel ?? "").title)." : "")") {
                        FormRow(title: "Estimate") { Text(Self.dollars(estimate).capitalizedFirst).font(.ui).foregroundStyle(Theme.fg2).monospacedDigit() }
                        FormRow(title: "Pause and ask at") {
                            ClimbNumberField(label: "Pause and ask at", value: $model.draft.limit, format: .currency(code: "USD").precision(.fractionLength(0...2)))
                        }
                    }
                }
                .frame(maxWidth: Metrics.formWidth, alignment: .leading)
                .padding(Metrics.gutter)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}

extension String { var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() } }
