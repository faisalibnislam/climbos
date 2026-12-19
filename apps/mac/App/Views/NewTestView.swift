import SwiftUI
import WebGradeKit

struct NewTestView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow
    @FocusState private var addressFocused: Bool

    private var counts: [Int] {
        let most = model.currentSet.people.count
        return Array(Set([5, 10, 25, 50, model.draft.count].filter { $0 < most } + [most])).sorted()
    }
    private var estimate: Double {
        TestSetup.estimate(visitors: min(model.draft.count, model.currentSet.people.count), visitorModel: model.preferences.visitorModel, reportModel: model.preferences.reportModel)
    }
    static func dollars(_ v: Double) -> String { v < 1 ? "under $1" : "about \(v.formatted(.currency(code: "USD").precision(.fractionLength(0))))" }

    var body: some View {
        @Bindable var model = model
        @Bindable var preferences = model.preferences
        VStack(spacing: 0) {
            TopBar {
                BarTitle(title: "New Test")
                Spacer(minLength: 8)
                if let why = model.draftProblem, !model.draft.address.isEmpty || !model.hasKey {
                    Text(why).font(.body).foregroundStyle(.secondary).lineLimit(1)
                }
                Button { Task { await model.start() } } label: {
                    Text(model.isStarting ? "Starting…" : "Start Test").padding(.horizontal, 4)
                }
                .buttonStyle(.glassProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(model.draftProblem != nil || model.isStarting)
                .help("Send the visitors (⌘Return)")
                .accessibilityIdentifier("newTest.start")
            }
            Form {
                Section {
                    TextField("Website", text: $model.draft.address, prompt: Text("example.com"))
                        .focused($addressFocused)
                        .autocorrectionDisabled()
                        .onSubmit { Task { await model.start() } }
                        .accessibilityIdentifier("newTest.address")
                } footer: {
                    Text("Test websites that are yours or that you have permission to test. Addresses on this Mac, such as localhost:3000, work too.")
                }
                Section("What visitors are told") {
                    Picker("What visitors are told", selection: $model.draft.mode) {
                        ForEach(TestMode.allCases) { mode in
                            VStack(alignment: .leading, spacing: 1) {
                                Text(mode.title)
                                Text(mode.explanation).font(.subheadline).foregroundStyle(.secondary)
                            }
                            .padding(.vertical, 2)
                            .tag(mode)
                        }
                    }
                    .pickerStyle(.radioGroup)
                    .labelsHidden()
                    if model.draft.mode == .task {
                        TextField("Task", text: $model.draft.task, prompt: Text("Find out what delivery to Spain costs"), axis: .vertical)
                            .lineLimit(1...4)
                    }
                }
                Section {
                    Picker("Who visits", selection: $model.draft.setID) {
                        ForEach(model.sets) { Text($0.name).tag($0.id) }
                    }
                    Picker("Number of visitors", selection: Binding(get: { min(model.draft.count, model.currentSet.people.count) }, set: { model.draft.count = $0 })) {
                        ForEach(counts, id: \.self) { Text("\($0)").tag($0) }
                    }
                    Picker("Devices", selection: $model.draft.devices) {
                        ForEach(DeviceChoice.allCases) { Text($0.title).tag($0) }
                    }
                } header: { Text("Visitors") } footer: {
                    HStack {
                        Text("The first ten cover every age group, both devices and several countries.")
                            .opacity(model.draft.setID == VisitorSet.builtInID ? 1 : 0)
                        Spacer()
                        Button("See Visitors") { model.selectedSet = model.draft.setID; model.destination = .visitors }.buttonStyle(.link)
                    }
                }
                Section {
                    Toggle("Visit while signed in", isOn: $model.draft.signIn)
                    if model.draft.signIn {
                        if let host = model.draftHost {
                            let saved = model.preferences.signIns[host] != nil
                            LabeledContent(host) {
                                HStack {
                                    Text(saved ? "Sign-in saved" : "Not signed in").foregroundStyle(.secondary)
                                    Button(saved ? "Open…" : "Sign In…") { model.signInURL = model.draftURL; openWindow(id: "sign-in") }
                                }
                            }
                        } else {
                            Text("Enter the website first.").foregroundStyle(.secondary)
                        }
                    }
                } footer: {
                    if model.draft.signIn {
                        Text("Use a test account if you can. Visitors act inside this account, and what it shows goes to Anthropic in screenshots. WebGrade stops buttons and requests that would change the account, but a website can work in ways it doesn’t recognize.")
                    }
                }
                Section {
                    LabeledContent("Estimate", value: Self.dollars(estimate).capitalizedFirst)
                    LabeledContent("Pause and ask at") {
                        TextField("Pause and ask at", value: $preferences.spendLimit, format: .currency(code: "USD").precision(.fractionLength(0...2)))
                            .labelsHidden()
                            .multilineTextAlignment(.trailing)
                            .frame(width: 90)
                    }
                } header: { Text("Cost") } footer: {
                    Text("Anthropic charges your API account. Visitors play on \(ClaudeModel.named(model.preferences.visitorModel).title); change that in Settings.")
                }
            }
            .formStyle(.grouped)
            .scrollContentBackground(.hidden)
            .frame(maxWidth: 720)
        }
        .onAppear { addressFocused = model.draft.address.isEmpty }
    }
}

extension String { var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() } }
