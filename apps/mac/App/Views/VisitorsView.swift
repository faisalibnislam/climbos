import ClimbOSKit
import SwiftUI

struct VisitorsView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var editing: Persona?
    @State private var isWriting = false
    @State private var confirmsRestore = false
    @State private var confirmsDelete = false
    @FocusState private var searching: Bool

    private var set: VisitorSet { model.sets.first { $0.id == model.selectedSet } ?? model.sets[0] }
    private var people: [Persona] {
        let q = search.trimmingCharacters(in: .whitespaces)
        return q.isEmpty ? set.people : set.people.filter { "\($0.name) \($0.summary) \($0.language) \($0.need.title) \($0.ageBand) \($0.device.title)".localizedCaseInsensitiveContains(q) }
    }

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 0) {
            PageHeader(title: "Visitors", subtitle: "\(set.people.count) people who can visit your website") {
                Button { isWriting = true } label: { IconLabel("Write visitors", .sparkles) }
                    .buttonStyle(.climbSecondary).help("Have Claude write visitors for your audience").accessibilityIdentifier("visitors.write")
                Button { editing = .blank } label: { IconLabel("Add visitor", .plus) }
                    .buttonStyle(.climbPrimary).help("Add a visitor to this set").accessibilityIdentifier("visitors.add")
            }
            HStack(spacing: 8) {
                ClimbSelect(label: "Set of visitors", selection: $model.selectedSet, options: model.sets.map(\.id), title: { id in model.sets.first { $0.id == id }?.name ?? "" }, width: 240)
                if set.id == VisitorSet.builtInID {
                    Button("Restore original fifty…") { confirmsRestore = true }.buttonStyle(.climbGhost)
                } else {
                    Button("Delete set…") { confirmsDelete = true }.buttonStyle(.climbGhost)
                }
                Spacer(minLength: 0)
                SearchField(text: $search, prompt: "Search visitors", identifier: "visitors.search", focus: $searching).frame(width: 220)
            }
            .padding(.horizontal, Metrics.gutter).padding(.vertical, 12)
            if people.isEmpty {
                EmptyState(icon: .magnifyingGlass, title: "No visitor matches “\(search)”") { Button("Clear search") { search = "" }.buttonStyle(.climbSecondary) }
                    .frame(maxHeight: .infinity)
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
                    .padding(.horizontal, Metrics.gutter).padding(.top, 4).padding(.bottom, Metrics.gutter)
                }
            }
        }
        .sheet(item: $editing) { p in PersonEditor(person: p, isNew: !set.people.contains { $0.id == p.id }, others: set.people.filter { $0.id != p.id }) { model.savePerson($0, in: set.id) } }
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

/// A visitor's picture, made by AI. It only ever stands beside the name. Initials show while it loads or without a connection.
struct PersonBadge: View {
    let person: Persona
    var size: CGFloat = 32
    @State private var picture: NSImage?
    var body: some View {
        ZStack {
            Theme.limeSoft
            if let picture { Image(nsImage: picture).resizable().interpolation(.high).scaledToFill() }
            else { Text(person.initials).font(.inter(size * 0.38, .medium)).foregroundStyle(Theme.sage) }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .accessibilityHidden(true)
        .task(id: person.face) { picture = if let face = person.face { await Self.load(face, large: size > 64) } else { nil } }
    }
    private static let loaded = NSCache<NSString, NSImage>()
    private static func load(_ face: String, large: Bool) async -> NSImage? {
        let key = "\(face) \(large)" as NSString
        if let known = loaded.object(forKey: key) { return known }
        guard let image = await Faces.file(face, large: large).flatMap(NSImage.init(data:)) else { return nil }
        loaded.setObject(image, forKey: key)
        return image
    }
}

private struct PersonCard: View {
    let person: Persona
    @State private var isHovered = false
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                PersonBadge(person: person, size: 44)
                VStack(alignment: .leading, spacing: 1) {
                    Text(person.name).font(.uiStrong).foregroundStyle(Theme.fg)
                    Text(person.summary).font(.meta).foregroundStyle(Theme.fg2)
                }
                .lineLimit(1)
                Spacer(minLength: 0)
            }
            Text(person.temperament).font(.ui).foregroundStyle(Theme.fg2).lineLimit(3, reservesSpace: true).multilineTextAlignment(.leading)
            HStack(spacing: 12) {
                IconLabel(person.device.title, person.device.icon, size: 12)
                if person.need != .none { IconLabel(person.need.title, .universalAccess, size: 12) }
            }
            .font(.meta).foregroundStyle(Theme.fg2).lineLimit(1)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(fill: isHovered ? Theme.surface2 : Theme.surface, line: isHovered ? Theme.line3 : Theme.line2)
        .contentShape(RoundedRectangle(cornerRadius: Radius.card))
        .onHover { isHovered = $0 }
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the editor")
    }
}

extension Device { var icon: IconName { self == .desktop ? .laptop : .mobile } }

private struct PersonEditor: View {
    @State var person: Persona
    let isNew: Bool
    let others: [Persona]
    let save: (Persona) -> Void
    /// The person as they were, so their picture stays the same until their age, gender or country changes.
    @State private var original: Persona?
    @State private var skip = 0
    @Environment(\.dismiss) private var dismiss

    private func choosePicture() {
        guard let original else { return }
        let same = person.gender == original.gender && person.country == original.country && person.ageBand == original.ageBand
        if same, skip == 0, let face = original.face { person.face = face; return }
        person.face = Faces.choose(for: person, besides: others, like: person.country == original.country ? original.face : nil, skip: skip) ?? person.face
    }
    private func trait(_ title: String, _ low: String, _ high: String, _ key: WritableKeyPath<Persona, Int>) -> some View {
        FormRow(title: title) {
            Text(low).font(.meta).foregroundStyle(Theme.fg2).frame(width: 84, alignment: .trailing)
            Slider(value: Binding(get: { Double(person[keyPath: key]) }, set: { person[keyPath: key] = Int($0.rounded()) }), in: 0...100) { Text(title) }
                .labelsHidden().controlSize(.small).frame(width: 190)
                .accessibilityValue("\(person[keyPath: key]) of 100")
            Text(high).font(.meta).foregroundStyle(Theme.fg2).frame(width: 84, alignment: .leading)
        }
    }
    private func field(_ title: String, _ key: WritableKeyPath<Persona, String>, prompt: String = "", focus: Bool = false) -> some View {
        FormRow(title: title) { ClimbField(label: title, text: $person[dynamicMember: key], prompt: prompt, focusOnAppear: focus).frame(width: 280) }
    }

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: isNew ? "Add a visitor" : "Edit \(person.name)")
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.section) {
                    HStack(spacing: 14) {
                        PersonBadge(person: person, size: 88)
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Made by AI. Only for your reports: Claude never sees it.").font(.meta).foregroundStyle(Theme.fg2)
                            Button("Another picture") { skip += 1; choosePicture() }.buttonStyle(.climbSecondary)
                        }
                    }
                    .onAppear { if original == nil { original = person; if person.face == nil { choosePicture() } } }
                    .onChange(of: [person.gender, person.country, "\(person.age)"]) { if person != original { choosePicture() } }
                    FormCard(title: "Who they are") {
                        field("Name", \.name, focus: isNew)
                        FormRow(title: "Age") { ClimbNumberField(label: "Age", value: $person.age, format: .number) }
                        field("Job", \.occupation, prompt: "primary school teacher")
                        field("Country", \.country)
                        field("First language", \.language)
                        FormRow(title: "English") { ClimbSelect(label: "English", selection: $person.english, options: EnglishLevel.allCases) { $0.title } }
                        FormRow(title: "Device") { ClimbSelect(label: "Device", selection: $person.device, options: Device.allCases) { $0.title } }
                        FormRow(title: "Access need") { ClimbSelect(label: "Access need", selection: $person.need, options: AccessNeed.allCases) { $0.title } }
                    } note: {
                        if person.need != .none { Text(person.need.simulation) }
                    }
                    FormCard(title: "Behavior", note: "These steer the visit more than age, job or country do.") {
                        ClimbField(label: "Habits", text: $person.temperament, prompt: "How they use websites and what they care about", lines: 2...5)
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
                    }
                    FormCard(title: "For grouping only", note: "Claude isn’t told these, because models fill them in with stereotypes. The report can still group by them.") {
                        field("Gender", \.gender)
                        FormRow(title: "Income") { ClimbSelect(label: "Income", selection: $person.income, options: IncomeLevel.allCases) { $0.title } }
                    }
                }
                .padding(Metrics.gutter)
            }
            SheetFooter {
                Button("Cancel") { dismiss() }.buttonStyle(.climbSecondary).keyboardShortcut(.cancelAction)
                Button(isNew ? "Add visitor" : "Save") {
                    person.age = min(100, max(18, person.age))
                    save(person)
                    dismiss()
                }
                .buttonStyle(.climbPrimary)
                .keyboardShortcut(.defaultAction)
                .disabled([person.name, person.occupation, person.country].contains { $0.trimmingCharacters(in: .whitespaces).isEmpty })
            }
        }
        .frame(width: 600, height: 660)
        .background(Theme.surface)
        .tint(Theme.leaf)
    }
}

/// The title of a sheet, on its own line above a hairline.
struct SheetHeader: View {
    let title: String
    var body: some View {
        VStack(spacing: 0) {
            Text(title).font(.titleText).foregroundStyle(Theme.fg).accessibilityAddTraits(.isHeader).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, Metrics.gutter).frame(height: 52)
            Theme.line2.frame(height: 1)
        }
    }
}

/// The buttons of a sheet, on the right under a hairline.
struct SheetFooter<Buttons: View>: View {
    @ViewBuilder var buttons: Buttons
    var body: some View {
        VStack(spacing: 0) {
            Theme.line2.frame(height: 1)
            HStack(spacing: 8) { Spacer(minLength: 0); buttons }.padding(.horizontal, Metrics.gutter).frame(height: 60)
        }
    }
}

private struct WriteVisitorsSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var audience = ""
    @State private var count = 10
    @State private var error: String?
    @State private var work: Task<Void, Never>?

    private func write() {
        error = nil
        work = Task {
            do { try await model.writeVisitors(audience: audience.trimmingCharacters(in: .whitespacesAndNewlines), count: count); dismiss() } catch is CancellationError {} catch {
                self.error = error.localizedDescription
            }
            work = nil
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Write visitors for your audience")
            VStack(alignment: .leading, spacing: 16) {
                ClimbField(label: "Audience", text: $audience, prompt: "Independent café owners in Spain and Portugal who do their own bookkeeping", lines: 3...6, focusOnAppear: true)
                HStack {
                    Text("Number of visitors").font(.ui).foregroundStyle(Theme.fg)
                    Spacer()
                    ClimbSelect(label: "Number of visitors", selection: $count, options: [5, 10, 15, 25], title: { "\($0)" }, width: 110)
                }
                Text("Everyone fits what you write here. Claude varies the rest. You can edit them afterward. This uses a little credit.")
                    .font(.meta).foregroundStyle(Theme.fg2).fixedSize(horizontal: false, vertical: true)
                if let error { Notice(text: error) }
                if work != nil {
                    VStack(alignment: .leading, spacing: 6) {
                        ProgressView().progressViewStyle(.linear)
                        Text("Claude is writing \(count) visitors. This can take a minute.").font(.meta).foregroundStyle(Theme.fg2)
                    }
                }
            }
            .disabled(work != nil)
            .padding(Metrics.gutter)
            SheetFooter {
                Button("Cancel") { work?.cancel(); dismiss() }.buttonStyle(.climbSecondary).keyboardShortcut(.cancelAction)
                Button("Write visitors", action: write)
                    .buttonStyle(.climbPrimary)
                    .keyboardShortcut(.defaultAction)
                    .disabled(work != nil || audience.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .frame(width: 500)
        .background(Theme.surface)
        .tint(Theme.leaf)
    }
}

/// Something that went wrong, in red.
struct Notice: View {
    let text: String
    var body: some View {
        HStack(alignment: .top, spacing: 8) { Icon(.triangleExclamation, size: 14).padding(.top, 1); Text(text).fixedSize(horizontal: false, vertical: true) }
            .font(.ui).foregroundStyle(Theme.red).padding(.horizontal, 12).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.redSoft, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
    }
}
