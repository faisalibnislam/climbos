import SwiftUI
import WebGradeKit

struct VisitorsView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var editing: Persona?
    @State private var isWriting = false
    @State private var confirmsRestore = false
    @State private var confirmsDelete = false

    private var set: VisitorSet { model.sets.first { $0.id == model.selectedSet } ?? model.sets[0] }
    private var people: [Persona] {
        let q = search.trimmingCharacters(in: .whitespaces)
        return q.isEmpty ? set.people : set.people.filter { "\($0.name) \($0.summary) \($0.language) \($0.need.title) \($0.ageBand) \($0.device.title)".localizedCaseInsensitiveContains(q) }
    }

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 0) {
            TopBar {
                BarTitle(title: "Visitors", subtitle: "\(set.people.count) people")
                Spacer(minLength: 8)
                BarGroup {
                    Menu {
                        Picker("Set", selection: $model.selectedSet) { ForEach(model.sets) { Text($0.name).tag($0.id) } }.pickerStyle(.inline).labelsHidden()
                        Divider()
                        if set.id == VisitorSet.builtInID { Button("Restore Original Fifty…") { confirmsRestore = true } } else { Button("Delete “\(set.name)”…", role: .destructive) { confirmsDelete = true } }
                    } label: { Text(set.name).lineLimit(1).frame(maxWidth: 180) }
                    .menuStyle(.button)
                    .buttonStyle(BarButtonStyle())
                    .fixedSize()
                    .help("Choose a set of visitors")
                    BarIconButton(title: "Write Visitors", symbol: "wand.and.stars", help: "Have Claude write visitors for your audience", identifier: "visitors.write") { isWriting = true }
                    BarIconButton(title: "Add Visitor", symbol: "plus", help: "Add a visitor to this set", identifier: "visitors.add") { editing = .blank }
                }
                NativeSearchField(text: $search, prompt: "Search", identifier: "visitors.search").frame(width: 170)
            }
            if people.isEmpty {
                ContentUnavailableView.search(text: search).frame(maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 250), spacing: 12, alignment: .top)], spacing: 12) {
                        ForEach(people) { p in
                            Button { editing = p } label: { PersonCard(person: p) }
                                .buttonStyle(.plain)
                                .contextMenu {
                                    Button("Edit…") { editing = p }
                                    Button("Delete", role: .destructive) { model.removePerson(p.id, from: set.id) }.disabled(set.people.count < 2)
                                }
                        }
                    }
                    .padding(.horizontal, 20).padding(.top, 6).padding(.bottom, 20)
                }
            }
        }
        .sheet(item: $editing) { p in PersonEditor(person: p, isNew: !set.people.contains { $0.id == p.id }) { model.savePerson($0, in: set.id) } }
        .sheet(isPresented: $isWriting) { WriteVisitorsSheet() }
        .confirmationDialog("Restore the original fifty visitors?", isPresented: $confirmsRestore) {
            Button("Restore", role: .destructive) { model.restoreBuiltIn() }
        } message: { Text("Your changes to this set are lost. Reports keep the visitors they were made with.") }
        .confirmationDialog("Delete “\(set.name)”?", isPresented: $confirmsDelete) {
            Button("Delete", role: .destructive) { model.removeSet(set.id) }
        } message: { Text("Reports keep the visitors they were made with.") }
    }
}

extension Persona {
    static var blank: Persona {
        Persona(id: UUID().uuidString, name: "", age: 35, gender: "Woman", country: "United States", language: "English", english: .native, occupation: "", income: .middle, temperament: "",
                device: .desktop, techSkill: 50, patience: 50, priceSensitivity: 50, trustThreshold: 50, curiosity: 50, attention: 50, riskTolerance: 50, impulsiveness: 50, reading: 50, frustrationTolerance: 50)
    }
    var initials: String { name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined() }
}

/// Initials on a quiet disc. No invented faces: these are not real people.
struct PersonBadge: View {
    let person: Persona
    var size: CGFloat = 32
    var body: some View {
        Text(person.initials)
            .font(size > 28 ? .body.weight(.medium) : .subheadline.weight(.medium))
            .foregroundStyle(.secondary)
            .frame(width: size, height: size)
            .background(Theme.panelFill, in: Circle())
            .accessibilityHidden(true)
    }
}

private struct PersonCard: View {
    let person: Persona
    @State private var isHovered = false
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                PersonBadge(person: person)
                VStack(alignment: .leading, spacing: 1) {
                    Text(person.name).font(.headline)
                    Text(person.summary).font(.subheadline).foregroundStyle(.secondary)
                }
                .lineLimit(1)
                Spacer(minLength: 0)
            }
            Text(person.temperament).font(.body).foregroundStyle(.secondary).lineLimit(3, reservesSpace: true).multilineTextAlignment(.leading)
            HStack(spacing: 12) {
                Label(person.device.title, systemImage: person.device.symbol)
                if person.need != .none { Label(person.need.title, systemImage: "accessibility") }
            }
            .font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(isHovered ? Theme.hoverFill : Theme.panelFill, in: shape)
        .contentShape(shape)
        .onHover { isHovered = $0 }
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the editor")
    }
}

extension Device { var symbol: String { self == .desktop ? "laptopcomputer" : "iphone" } }

private struct PersonEditor: View {
    @State var person: Persona
    let isNew: Bool
    let save: (Persona) -> Void
    @Environment(\.dismiss) private var dismiss

    private func trait(_ title: String, _ low: String, _ high: String, _ key: WritableKeyPath<Persona, Int>) -> some View {
        LabeledContent(title) {
            Slider(value: Binding(get: { Double(person[keyPath: key]) }, set: { person[keyPath: key] = Int($0.rounded()) }), in: 0...100) { Text(title) } minimumValueLabel: {
                Text(low).font(.subheadline).foregroundStyle(.secondary).frame(width: 90, alignment: .trailing)
            } maximumValueLabel: { Text(high).font(.subheadline).foregroundStyle(.secondary).frame(width: 90, alignment: .leading) }
            .labelsHidden()
            .accessibilityValue("\(person[keyPath: key]) of 100")
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            Form {
                Section {
                    TextField("Name", text: $person.name)
                    TextField("Age", value: $person.age, format: .number)
                    TextField("Job", text: $person.occupation, prompt: Text("primary school teacher"))
                    TextField("Country", text: $person.country)
                    TextField("First language", text: $person.language)
                    Picker("English", selection: $person.english) { ForEach(EnglishLevel.allCases) { Text($0.title).tag($0) } }
                    Picker("Device", selection: $person.device) { ForEach(Device.allCases) { Text($0.title).tag($0) } }
                    Picker("Access need", selection: $person.need) { ForEach(AccessNeed.allCases) { Text($0.title).tag($0) } }
                } footer: { Text(person.need.simulation) }
                Section {
                    TextField("Habits", text: $person.temperament, prompt: Text("How they use websites and what they care about"), axis: .vertical).lineLimit(2...5)
                    trait("Technology", "Struggles", "Expert", \.techSkill)
                    trait("Patience", "Leaves fast", "Persists", \.patience)
                    trait("Attention", "Skims", "Notices", \.attention)
                    trait("Reading", "Avoids it", "Reads all", \.reading)
                    trait("Curiosity", "Stays put", "Explores", \.curiosity)
                    trait("Trust", "Trusting", "Wary", \.trustThreshold)
                    trait("Price", "Relaxed", "Counts cents", \.priceSensitivity)
                    trait("Risk", "Careful", "Bold", \.riskTolerance)
                    trait("Impulse", "Thinks first", "Acts first", \.impulsiveness)
                    trait("Frustration", "Quick", "Calm", \.frustrationTolerance)
                } header: { Text("Behavior") } footer: { Text("These steer the visit more than age, job or country do.") }
                Section {
                    TextField("Gender", text: $person.gender)
                    Picker("Income", selection: $person.income) { ForEach(IncomeLevel.allCases) { Text($0.title).tag($0) } }
                } header: { Text("For grouping only") } footer: { Text("Claude isn’t told these, because models fill them in with stereotypes. The report can still group by them.") }
            }
            .formStyle(.grouped)
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                Button(isNew ? "Add" : "Save") {
                    person.age = min(100, max(18, person.age))
                    save(person)
                    dismiss()
                }
                .keyboardShortcut(.defaultAction)
                .disabled([person.name, person.occupation, person.country].contains { $0.trimmingCharacters(in: .whitespaces).isEmpty })
            }
            .padding(16)
        }
        .frame(width: 580, height: 640)
    }
}

private struct WriteVisitorsSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var audience = ""
    @State private var count = 10
    @State private var error: String?
    @State private var isAccountLimit = false
    @State private var work: Task<Void, Never>?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Write visitors for your audience").font(.title3.weight(.semibold))
            TextField("Audience", text: $audience, prompt: Text("Independent café owners in Spain and Portugal who do their own bookkeeping"), axis: .vertical)
                .lineLimit(3...6)
                .labelsHidden()
                .disabled(work != nil)
            Picker("Number of visitors", selection: $count) { ForEach([5, 10, 15, 25], id: \.self) { Text("\($0)").tag($0) } }
                .fixedSize()
                .disabled(work != nil)
            Text("Everyone fits what you write here. Claude varies the rest. You can edit them afterward.")
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
            if error != nil, isAccountLimit { Link("Open your limits in the Claude Console", destination: URL(string: "https://platform.claude.com/spending/rate-limits")!) }
            HStack {
                if work != nil { ProgressView().controlSize(.small); Text("Writing…").foregroundStyle(.secondary) }
                Spacer()
                Button("Cancel", role: .cancel) { work?.cancel(); dismiss() }.keyboardShortcut(.cancelAction)
                Button("Write Visitors") {
                    error = nil
                    work = Task {
                        do { try await model.writeVisitors(audience: audience.trimmingCharacters(in: .whitespacesAndNewlines), count: count); dismiss() } catch is CancellationError {} catch {
                            self.error = error.localizedDescription
                            isAccountLimit = (error as? ClaudeError)?.isAccountLimit == true
                        }
                        work = nil
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(work != nil || audience.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(20)
        .frame(width: 480)
    }
}
