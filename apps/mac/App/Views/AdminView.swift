import ClimbOSKit
import SwiftUI

/// For climbOS staff: the model for each job, what the models cost, and who may use their own key and models.
struct AdminSettings: View {
    @Environment(AppModel.self) private var model
    @State var admin: Admin?
    @State private var search = ""
    @State private var code = ""
    @FocusState private var searching: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.section) {  // a stack, so loading starts while it is still empty
            if let admin {
                if let problem = admin.problem { Notice(text: problem) }
                if admin.waiting != nil { proof(admin) }
                if let use = admin.use {
                    ModelJobs(use: use, share: ClaudeModel.share, note: "For every team that hasn’t been allowed to choose. New tests use a change at once.") { new in Task { await admin.choose(new) } }
                        .disabled(admin.isWorking || admin.waiting != nil)
                } else if admin.problem == nil { ProgressView().controlSize(.small).frame(maxWidth: .infinity) }
                ModelPrices()
                access(admin)
            }
        }
        .task {
            let desk = admin ?? Admin(account: model.account)
            admin = desk
            await desk.load()
        }
        .task(id: search) {
            guard let admin, admin.found != nil else { return }
            try? await Task.sleep(for: .milliseconds(300))
            if !Task.isCancelled { await admin.search(search) }
        }
    }

    private func proof(_ admin: Admin) -> some View {
        FormCard(title: "Confirm it’s you", note: "This change affects other people’s tests, so climbOS asks for a fresh code. It counts for ten minutes.") {
            FormRow(title: "Authenticator code") {
                ClimbField(label: "Authenticator code", text: $code, prompt: "123456", identifier: "admin.code").frame(width: 110).onSubmit { confirm(admin) }
                Button("Cancel") { code = ""; admin.cancel() }.buttonStyle(.climbSecondary)
                Button("Confirm") { confirm(admin) }.buttonStyle(.climbPrimary).disabled(code.filter(\.isNumber).count != 6 || admin.isWorking)
            }
        }
    }
    private func confirm(_ admin: Admin) {
        let typed = code.filter(\.isNumber)
        guard typed.count == 6 else { return }
        code = ""
        Task { await admin.prove(typed) }
    }

    private func access(_ admin: Admin) -> some View {
        FormCard(title: "Own key and models") {
            SearchField(text: $search, prompt: "Team name or email", identifier: "admin.search", focus: $searching)
            if let found = admin.found {
                if found.users.isEmpty && found.teams.isEmpty { Text("Nothing found").font(.ui).foregroundStyle(Theme.fg2) }
                ForEach(found.teams) { t in
                    entry(t.name, "Team of \(t.owner), \(LiveRunView.money(t.balance / 1_000_000)) credit\(t.hasKey ? ", uses its own key" : "")", t.customKeyAllowed) { on in Task { await admin.allow(team: t.id, on, searching: search) } }
                }
                ForEach(found.users) { u in
                    entry(u.email, u.suspended ? "Account, suspended" : "Account, for every team they own", u.customKeyAllowed) { on in Task { await admin.allow(user: u.id, on, searching: search) } }
                }
            }
        } note: {
            HStack(spacing: 4) {
                Text("Switch on to let a team or account add its own Anthropic key and choose models. Credit and suspensions are on climbos.app.")
                Button("Open") { model.openAccountPage("app/admin") }.buttonStyle(.climbLink)
            }
        }
        .disabled(admin.isWorking && admin.found == nil || admin.waiting != nil)
    }
    private func entry(_ title: String, _ detail: String, _ isOn: Bool, set: @escaping @MainActor @Sendable (Bool) -> Void) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.ui).foregroundStyle(Theme.fg).lineLimit(1).truncationMode(.middle)
                Text(detail).font(.meta).foregroundStyle(Theme.fg2).lineLimit(1).truncationMode(.middle)
            }
            Spacer(minLength: 0)
            Toggle("Own key and models for \(title)", isOn: Binding(get: { isOn }, set: set)).toggleStyle(.switch).controlSize(.small).labelsHidden()
        }
    }
}

/// Which Claude model does which job, with what each costs for a test of ten.
struct ModelJobs: View {
    let use: ModelUse
    let share: Double
    let note: String
    let change: (ModelUse) -> Void
    private static let visitors = 10

    var body: some View {
        FormCard(title: "Which model does what", note: note) {
            ForEach(ModelJob.allCases) { job in
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(job.title).font(.ui).foregroundStyle(Theme.fg)
                        Text(job.note).font(.meta).foregroundStyle(Theme.fg2).fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                    Text(ModelPrices.dollars(use.estimate(job, visitors: Self.visitors))).font(.ui).monospacedDigit().foregroundStyle(Theme.fg2).accessibilityLabel("About \(ModelPrices.dollars(use.estimate(job, visitors: Self.visitors)))")
                    ClimbSelect(label: job.title, selection: Binding(get: { use[job] }, set: { id in var new = use; new[job] = id; if new != use { change(new) } }),
                                options: ClaudeModel.all.map(\.id), title: { ClaudeModel.named($0).title }, width: 176, identifier: "model.\(job.rawValue)")
                }
            }
            let total = use.estimate(visitors: Self.visitors)
            FormRow(title: "A test with \(Self.visitors) visitors") {
                Text("\(ModelPrices.dollars(total)) at Anthropic\(share > 1 ? ", \(ModelPrices.dollars(total * share)) of credit" : "")").font(.uiStrong).monospacedDigit().foregroundStyle(Theme.fg)
            }
        }
    }
}

struct ModelPrices: View {
    static func dollars(_ v: Double) -> String { v.formatted(.currency(code: "USD").precision(.fractionLength(v < 0.1 ? 3 : 2))) }
    private static func perMillion(_ v: Double) -> String { v.formatted(.currency(code: "USD").precision(.fractionLength(v < 1 ? 2 : 0))) }

    private func cell(_ text: String) -> some View { Text(text).font(.ui).monospacedDigit().foregroundStyle(Theme.fg).frame(width: 64, alignment: .trailing) }
    var body: some View {
        FormCard(title: "All the models", note: "Anthropic’s prices for a million tokens, checked on December 20, 2026. Older models cost the same or more, so they aren’t offered.") {
            HStack(spacing: 8) {
                Text("Model").frame(maxWidth: .infinity, alignment: .leading)
                ForEach(["Input", "Output", "10 visits"], id: \.self) { Text($0).frame(width: 64, alignment: .trailing) }
            }
            .font(.metaMedium).foregroundStyle(Theme.fg2)
            ForEach(ClaudeModel.all) { m in
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(m.title).font(.ui).foregroundStyle(Theme.fg)
                        Text("\(m.note) Speed: \(m.speed.lowercased()).").font(.meta).foregroundStyle(Theme.fg2).fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    cell(Self.perMillion(m.input)); cell(Self.perMillion(m.output)); cell(Self.dollars(m.estimatePerVisitor * 10))
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}
