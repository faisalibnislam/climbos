import SwiftUI
import WebGradeKit

struct ReportView: View {
    @Environment(AppModel.self) private var model
    let run: Run

    var body: some View {
        VStack(spacing: 0) {
            TopBar {
                BarTitle(title: run.site?.name ?? run.host, subtitle: run.date.formatted(date: .abbreviated, time: .shortened))
                Spacer(minLength: 8)
                TabStrip()
                Spacer(minLength: 8)
                BarGroup {
                    BarIconButton(title: "Open Website", symbol: "safari", help: "Open \(run.setup.url.absoluteString) in your browser", identifier: "report.open") { NSWorkspace.shared.open(run.setup.url) }
                    BarIconButton(title: "Test Again", symbol: "arrow.clockwise", help: "Set up the same test again (⌘R)", identifier: "report.again") { model.testAgain(run) }
                    if model.isExporting { ProgressView().controlSize(.small).frame(width: 34) } else {
                        Menu {
                            Button("PDF…") { model.export(run, as: .pdf) }
                            Button("Web Page…") { model.export(run, as: .html) }
                        } label: {
                            Image(systemName: "square.and.arrow.up").font(.system(size: 14, weight: .medium)).frame(width: 18, height: 18).accessibilityLabel("Export")
                        }
                        .menuStyle(.button).buttonStyle(BarButtonStyle()).menuIndicator(.hidden).fixedSize()
                        .help("Export the report")
                    }
                }
            }
            switch model.tab {
            case .visitors: ReplayView(run: run)
            case .overview: page { OverviewPage(run: run) }
            case .findings: page { FindingsPage(run: run) }
            case .groups: page { GroupsPage(run: run) }
            case .technical: page { TechnicalPage(run: run) }
            case .compare: page { ComparePage(run: run) }
            }
        }
    }

    private func page<V: View>(@ViewBuilder _ content: () -> V) -> some View {
        ScrollView {
            content()
                .frame(maxWidth: 860, alignment: .leading)
                .padding(.horizontal, 24).padding(.top, 10).padding(.bottom, 32)
                .frame(maxWidth: .infinity)
        }
        .id(model.tab)
    }
}

/// The report's pages, in a capsule track with a capsule selection inset 3 points on every side.
private struct TabStrip: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        HStack(spacing: 0) {
            ForEach(ReportTab.allCases) { tab in
                let selected = model.tab == tab
                Button { model.tab = tab } label: {
                    Text(tab.title)
                        .font(.body.weight(selected ? .semibold : .regular))
                        .foregroundStyle(selected ? .primary : .secondary)
                        .padding(.horizontal, 9)
                        .frame(height: Metrics.barControlHeight - 6)
                        .background(selected ? Theme.hoverFill : .clear, in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("report.tab.\(tab.rawValue)")
            }
        }
        .padding(3)
        .glassEffect(.regular, in: .capsule)
        .fixedSize()
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Report pages")
    }
}

// MARK: - Shared pieces

/// A titled group on the report's leading edge.
private struct Block<Content: View>: View {
    let title: String
    var note: String?
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                if let note { Text(note).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
            }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct Panel<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        content
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.panelFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

private func whole(_ v: Double) -> String { String(Int(v.rounded())) }
private func one(_ v: Double) -> String { v.formatted(.number.precision(.fractionLength(1))) }

extension Severity {
    var color: Color {
        switch self { case .critical, .high: Color(nsColor: .systemRed); case .medium: Color(nsColor: .systemOrange); case .low: .secondary }
    }
    var symbol: String {
        switch self { case .critical: "exclamationmark.octagon.fill"; case .high: "exclamationmark.triangle.fill"; case .medium: "exclamationmark.circle"; case .low: "info.circle" }
    }
}

// MARK: - Overview

private struct OverviewPage: View {
    @Environment(AppModel.self) private var model
    let run: Run

    var body: some View {
        if let a = run.analysis, let card = Scorecard(run) {
            let stats = RunStats(run), n = stats.visitors
            VStack(alignment: .leading, spacing: 28) {
                HStack(alignment: .top, spacing: 24) {
                    VStack(spacing: 0) {
                        Text(card.letter).font(.system(size: 64, weight: .bold)).foregroundStyle(Theme.grade(card.letter))
                        Text("\(whole(card.overall)) of 100").foregroundStyle(.secondary).monospacedDigit()
                    }
                    .frame(width: 96)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Overall grade \(card.letter), \(whole(card.overall)) of 100")
                    VStack(alignment: .leading, spacing: 8) {
                        Text(a.headline).font(.title3.weight(.semibold))
                        Text(a.summary).textSelection(.enabled)
                        if run.setup.mode == .task { Text("Task: \(run.setup.task)").foregroundStyle(.secondary) }
                        Text("\(n) simulated visitors, \(run.setup.mode.title.lowercased())\(run.setup.signedIn ? ", signed in" : ""). Good for finding problems, not for predicting sales or sign-ups.")
                            .font(.subheadline).foregroundStyle(.secondary)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 8)
                }
                Block(title: "Grades") {
                    Panel {
                        Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 10) {
                            ForEach(card.scores) { s in
                                GridRow {
                                    Text(s.title)
                                    Text(s.letter).font(.headline).foregroundStyle(Theme.grade(s.letter))
                                    ProgressView(value: s.value, total: 100).frame(minWidth: 160).accessibilityHidden(true)
                                    Text(whole(s.value)).monospacedDigit().gridColumnAlignment(.trailing)
                                    Image(systemName: "info.circle").foregroundStyle(.tertiary).help(s.basis).accessibilityLabel(s.basis)
                                }
                            }
                        }
                    }
                }
                Block(title: "What happened") {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .topLeading), count: 3), alignment: .leading, spacing: 12) {
                        fact("\(a.understood.count) of \(n)", "understood the site")
                        fact("\(stats.friction) of \(n)", "left over a problem")
                        fact("\(stats.reachedFinal) of \(n)", "pressed a final button")
                        fact("\(stats.deadClicks) of \(stats.clicks)", "clicks did nothing visible")
                        fact(one(stats.averagePages), "pages seen on average")
                        fact(one(stats.averageSteps), "actions taken on average")
                    }
                }
                HStack(alignment: .top, spacing: 24) {
                    Block(title: "Why they left") { counts(stats.leaveReasons.map { ($0.reason.title, $0.count) }, of: n) }
                    Block(title: "Would they act?") { counts(stats.intents.map { ($0.intent.title, $0.count) }, of: n) }
                }
                if !a.features.isEmpty {
                    Block(title: "What they found", note: "How many visitors noticed each thing the site offers.") {
                        counts(a.features.map { ($0.name + ($0.primary ? " (main)" : ""), $0.visitors.count) }, of: n)
                    }
                }
                if !a.strengths.isEmpty {
                    Block(title: "What works") {
                        ForEach(Array(a.strengths.enumerated()), id: \.offset) { _, s in
                            Label { VStack(alignment: .leading, spacing: 1) { Text(s.title).font(.headline); Text(s.detail).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) } } icon: {
                                Image(systemName: "checkmark.circle").foregroundStyle(Color(nsColor: .systemGreen))
                            }
                        }
                    }
                }
                if !a.checkWithPeople.isEmpty {
                    Block(title: "Ask real people", note: "Simulated visitors can’t settle these.") {
                        ForEach(a.checkWithPeople, id: \.self) { q in
                            Label { Text(q).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "questionmark.bubble").foregroundStyle(.secondary) }
                        }
                    }
                }
            }
        }
    }

    private func fact(_ value: String, _ label: String) -> some View {
        Panel {
            VStack(alignment: .leading, spacing: 2) {
                Text(value).font(.title).monospacedDigit()
                Text(label).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func counts(_ rows: [(String, Int)], of total: Int) -> some View {
        Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 7) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                GridRow {
                    Text(row.0).lineLimit(2)
                    ProgressView(value: Double(row.1), total: Double(max(total, 1))).frame(minWidth: 70, maxWidth: 220).accessibilityHidden(true)
                    Text("\(row.1)").monospacedDigit().gridColumnAlignment(.trailing).accessibilityLabel("\(row.1) of \(total)")
                }
            }
        }
    }
}

// MARK: - Findings

private struct FindingsPage: View {
    @Environment(AppModel.self) private var model
    let run: Run

    var body: some View {
        let findings = run.analysis?.findings ?? []
        if findings.isEmpty {
            ContentUnavailableView("No problems stood out", systemImage: "checkmark.circle", description: Text("Visitors got around without trouble."))
        } else {
            LazyVStack(alignment: .leading, spacing: 14) {
                Text("\(findings.count) problems, worst first. A problem only one visitor hit can still be real.").foregroundStyle(.secondary)
                ForEach(findings) { FindingCard(run: run, finding: $0) }
            }
        }
    }
}

private struct FindingCard: View {
    @Environment(AppModel.self) private var model
    let run: Run
    let finding: Finding

    private var evidence: [(visit: Visit, step: Step)] {
        finding.evidence.compactMap { e in run.visit(e.visitor).flatMap { v in v.steps.indices.contains(e.step) ? (v, v.steps[e.step]) : nil } }
    }

    var body: some View {
        Panel {
            HStack(alignment: .top, spacing: 18) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 6) {
                        Label(finding.severity.title, systemImage: finding.severity.symbol).foregroundStyle(finding.severity.color).font(.body.weight(.medium))
                        Text("· \(finding.area.title) · \(finding.visitors.count) of \(run.completed.count) visitors").foregroundStyle(.secondary)
                    }
                    Text(finding.title).font(.title3.weight(.semibold))
                    Text(finding.detail)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Fix (\(finding.effort.rawValue) effort)").font(.headline)
                        Text(finding.recommendation)
                    }
                    ForEach(Array(evidence.enumerated()), id: \.offset) { _, e in
                        Button { model.show(Evidence(visitor: e.visit.id, step: e.step.index)) } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Image(systemName: "quote.opening").font(.subheadline).foregroundStyle(.tertiary).accessibilityHidden(true)
                                Text("\(e.step.act.comment) \(Text("\(e.visit.persona.name), \(e.visit.persona.age)").foregroundStyle(.secondary))")
                                    .multilineTextAlignment(.leading)
                            }
                        }
                        .buttonStyle(.plain)
                        .help("See this step")
                    }
                }
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                if let e = evidence.first {
                    Button { model.show(Evidence(visitor: e.visit.id, step: e.step.index)) } label: {
                        StepPicture(run: run, visit: e.visit, step: e.step)
                            .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                            .frame(width: e.visit.device == .phone ? 110 : 240)
                    }
                    .buttonStyle(.plain)
                    .help("See this step")
                }
            }
        }
    }
}

// MARK: - Replay

/// Steps through one visit: what the visitor saw, did and said.
struct ReplayView: View {
    @Environment(AppModel.self) private var model
    let run: Run

    private var visits: [Visit] { run.visits.filter { !$0.steps.isEmpty } }
    private var visit: Visit? { visits.first { $0.id == model.replay.visitor } ?? visits.first }
    private func index(_ v: Visit) -> Int { min(max(model.replay.step, 0), v.steps.count - 1) }
    private func go(_ v: Visit, _ by: Int) {
        let i = index(v) + by
        if v.steps.indices.contains(i) { model.replay = Evidence(visitor: v.id, step: i) }
    }

    var body: some View {
        HStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: NavigationMetrics.rowSpacing) {
                        ForEach(visits) { v in VisitorRow(visit: v, isSelected: v.id == visit?.id) { model.replay = Evidence(visitor: v.id, step: 0) }.id(v.id) }
                    }
                    .padding(.horizontal, 12).padding(.bottom, 12)
                }
                .onAppear { proxy.scrollTo(visit?.id) }
            }
            .frame(width: 216)
            Divider()
            if let v = visit { detail(v) } else { ContentUnavailableView("No visits", systemImage: "person.2") }
        }
        .focusable()
        .focusEffectDisabled()
        .onMoveCommand { d in
            guard let v = visit, let i = visits.firstIndex(of: v) else { return }
            switch d {
            case .left: go(v, -1)
            case .right: go(v, 1)
            case .up where i > 0: model.replay = Evidence(visitor: visits[i - 1].id, step: 0)
            case .down where i < visits.count - 1: model.replay = Evidence(visitor: visits[i + 1].id, step: 0)
            default: break
            }
        }
    }

    private func detail(_ v: Visit) -> some View {
        let i = index(v), s = v.steps[i]
        return ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(v.persona.name).font(.title3.weight(.semibold))
                    Text("\(v.persona.summary) · \(v.device.title)\(v.persona.need == .none ? "" : " · \(v.persona.need.title)")").foregroundStyle(.secondary)
                    if !v.situation.isEmpty { Text(v.situation).foregroundStyle(.secondary).padding(.top, 4) }
                }
                StepPicture(run: run, visit: v, step: s)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Color(nsColor: .separatorColor)))
                    .frame(maxHeight: v.device == .phone ? 460 : 420)
                    .frame(maxWidth: .infinity)
                HStack(spacing: 10) {
                    Button("Previous Step", systemImage: "chevron.left") { go(v, -1) }.disabled(i == 0).help("Previous step (←)")
                    Slider(value: Binding(get: { Double(i) }, set: { model.replay = Evidence(visitor: v.id, step: Int($0.rounded())) }), in: 0...Double(max(v.steps.count - 1, 1)))
                        .labelsHidden().disabled(v.steps.count < 2).accessibilityLabel("Step").accessibilityValue("\(i + 1) of \(v.steps.count)")
                    Button("Next Step", systemImage: "chevron.right") { go(v, 1) }.disabled(i == v.steps.count - 1).help("Next step (→)")
                    Text("\(i + 1) of \(v.steps.count)").foregroundStyle(.secondary).monospacedDigit().frame(minWidth: 56, alignment: .trailing)
                }
                .labelStyle(.iconOnly)
                Panel {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 6) {
                            Text(ReportHTML.describe(s.act)).font(.headline)
                            Spacer(minLength: 0)
                            Label(s.act.mood.rawValue.capitalized, systemImage: s.act.mood.symbol).foregroundStyle(.secondary)
                        }
                        Text("“\(s.act.comment)”")
                        if !s.act.issue.isEmpty { Label(s.act.issue, systemImage: "exclamationmark.circle").foregroundStyle(Color(nsColor: .systemOrange)) }
                        if s.nothingHappened { Label("Nothing seemed to happen.", systemImage: "cursorarrow.slash").foregroundStyle(.secondary) }
                        if let b = s.stoppedAt { Label("WebGrade stopped “\(b)” before anything was sent.", systemImage: "hand.raised").foregroundStyle(.secondary) }
                        Text(s.url).font(.subheadline).foregroundStyle(.tertiary).lineLimit(1).truncationMode(.middle)
                    }
                    .textSelection(.enabled)
                }
                if let a = v.interview { InterviewPanel(visit: v, answers: a) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: 760, alignment: .leading)
            .padding(.horizontal, 24).padding(.top, 4).padding(.bottom, 28)
            .frame(maxWidth: .infinity)
        }
    }
}

private struct VisitorRow: View {
    let visit: Visit
    let isSelected: Bool
    let action: () -> Void
    @State private var isHovered = false
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: NavigationMetrics.rowCorner, style: .continuous)
        Button(action: action) {
            VStack(alignment: .leading, spacing: 0) {
                Text("\(visit.persona.name), \(visit.persona.age)").font(.body.weight(isSelected ? .semibold : .regular))
                Text(visit.isComplete ? visit.leaveReason.title : "Didn’t finish").font(.subheadline)
                    .foregroundStyle(visit.leaveReason.isFriction ? Color(nsColor: .systemOrange) : .secondary)
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, NavigationMetrics.rowPadding)
            .frame(height: 42)
            .background(isSelected || isHovered ? Theme.hoverFill : .clear, in: shape)
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

private struct InterviewPanel: View {
    let visit: Visit
    let answers: Interview
    var body: some View {
        Block(title: "After the visit") {
            Grid(alignment: .topLeading, horizontalSpacing: 16, verticalSpacing: 8) {
                row("What the site is for", answers.purpose)
                row("Ratings", "Clarity \(answers.clarity) · Ease \(answers.ease) · Trust \(answers.trust) · Would return \(answers.wouldReturn), out of 5")
                row("Would act", answers.intent.title)
                row("Best", answers.best)
                row("Worst", answers.worst)
                row("Trust", answers.trustReason)
                if !answers.confusingWords.isEmpty { row("Confusing words", answers.confusingWords.joined(separator: ", ")) }
                row("Would change", answers.oneChange)
                row("Left", visit.leaveReason.title)
            }
            .textSelection(.enabled)
        }
    }
    @ViewBuilder private func row(_ label: String, _ value: String) -> some View {
        if !value.isEmpty { GridRow { Text(label).foregroundStyle(.secondary).fixedSize(); Text(value).frame(maxWidth: .infinity, alignment: .leading) } }
    }
}

// MARK: - Groups

private struct GroupsPage: View {
    let run: Run
    @State private var kind = GroupKind.age

    var body: some View {
        let rows = GroupRow.rows(kind, run: run)
        VStack(alignment: .leading, spacing: 20) {
            if let notes = run.analysis?.groupNotes, !notes.isEmpty {
                Block(title: "Differences that stood out") {
                    ForEach(notes, id: \.self) { n in
                        Label { Text(n).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "arrow.left.arrow.right").foregroundStyle(.secondary) }
                    }
                }
            }
            Picker("Compare by", selection: $kind) { ForEach(GroupKind.allCases) { Text($0.title).tag($0) } }.fixedSize()
            Panel {
                Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 9) {
                    GridRow {
                        Text(kind.title)
                        ForEach(["Visitors", "Understood", "Problem exits", "Clarity", "Ease", "Trust"], id: \.self) { Text($0).gridColumnAlignment(.trailing) }
                    }
                    .font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
                    Divider()
                    ForEach(rows) { r in
                        GridRow {
                            Text(r.name).frame(maxWidth: .infinity, alignment: .leading)
                            Text("\(r.count)"); Text("\(r.understood)"); Text("\(r.friction)")
                            Text(one(r.clarity)); Text(one(r.ease)); Text(one(r.trust))
                        }
                        .monospacedDigit()
                        .foregroundStyle(r.isSmall ? .secondary : .primary)
                    }
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                Text("Ratings are out of 5. Problem exits are visitors who left because something was hard, slow or broken.")
                if rows.contains(where: \.isSmall) { Text("Gray rows have one or two visitors. They describe those individuals, not a group.") }
                if kind.needsCaution { Text("Read this one with care: differences here can come from the AI model’s assumptions about people.") }
            }
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Technical

private struct TechnicalPage: View {
    let run: Run
    var body: some View {
        if let audit = run.audit {
            VStack(alignment: .leading, spacing: 24) {
                Text("Measured by WebGrade on \(audit.pages.count) pages with Safari’s engine, from this Mac.\(audit.score().map { " Technical score: \(whole($0)) of 100. Only the accessibility checks count toward the grade." } ?? "")")
                    .foregroundStyle(.secondary)
                ForEach(CheckArea.allCases) { area in
                    let checks = audit.checks.filter { $0.area == area }
                    if !checks.isEmpty {
                        Block(title: area.title) {
                            Panel {
                                VStack(alignment: .leading, spacing: 0) {
                                    ForEach(Array(checks.enumerated()), id: \.element.id) { i, c in
                                        if i > 0 { Divider().padding(.vertical, 10).padding(.leading, 26) }
                                        CheckRow(check: c)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private struct CheckRow: View {
    let check: AuditCheck
    @State private var isOpen = false

    private var look: (symbol: String, color: Color, word: String) {
        switch check.result {
        case .pass: ("checkmark.circle.fill", Color(nsColor: .systemGreen), "Pass")
        case .warning: ("exclamationmark.circle.fill", Color(nsColor: .systemOrange), "Could be better")
        case .fail: ("xmark.octagon.fill", Color(nsColor: .systemRed), "Problem")
        case .notChecked: ("minus.circle", .secondary, "Not checked")
        }
    }
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: look.symbol).foregroundStyle(look.color).frame(width: 18).accessibilityLabel(look.word)
            VStack(alignment: .leading, spacing: 2) {
                Text(check.title).font(.headline)
                Text(check.detail).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                if !check.examples.isEmpty {
                    DisclosureGroup("Examples", isExpanded: $isOpen) {
                        VStack(alignment: .leading, spacing: 3) {
                            ForEach(check.examples, id: \.self) { Text($0).font(.subheadline).foregroundStyle(.secondary).lineLimit(3) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                        .padding(.top, 2)
                    }
                    .padding(.top, 2)
                }
            }
        }
    }
}

// MARK: - Compare

private struct ComparePage: View {
    @Environment(AppModel.self) private var model
    let run: Run

    var body: some View {
        if let previous = model.previous(of: run), let c = Comparison(run, previous: previous) {
            VStack(alignment: .leading, spacing: 24) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Since \(c.previousDate.formatted(date: .long, time: .shortened))").font(.title3.weight(.semibold))
                    Text(c.differences.isEmpty
                        ? "Same visitors and settings. AI models don’t behave identically twice, so treat changes of a few points as noise."
                        : "Not like for like: this test had \(c.differences.formatted(.list(type: .and))).")
                        .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    Button("Open the Earlier Report") { model.destination = .run(previous.id); model.tab = .overview }.buttonStyle(.link)
                }
                Panel {
                    Grid(alignment: .leading, horizontalSpacing: 24, verticalSpacing: 9) {
                        GridRow { Text("Score"); ForEach(["Before", "Now", "Change"], id: \.self) { Text($0).gridColumnAlignment(.trailing) } }
                            .font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
                        Divider()
                        ForEach(c.changes) { ch in
                            let d = Int(ch.delta.rounded())
                            GridRow {
                                Text(ch.title).frame(maxWidth: .infinity, alignment: .leading)
                                Text(whole(ch.before)).foregroundStyle(.secondary)
                                Text(whole(ch.after))
                                Text(d > 0 ? "+\(d)" : "\(d)").foregroundStyle(abs(d) < 5 ? .secondary : d > 0 ? Color(nsColor: .systemGreen) : Color(nsColor: .systemRed))
                            }
                            .monospacedDigit()
                        }
                    }
                }
                list("Not seen this time", c.gone, "checkmark.circle", Color(nsColor: .systemGreen))
                list("Still there", c.still, "exclamationmark.circle", Color(nsColor: .systemOrange))
            }
        } else {
            ContentUnavailableView {
                Label("Nothing to compare yet", systemImage: "arrow.left.arrow.right")
            } description: { Text("Fix something, then test this website again with the same visitors.") } actions: {
                Button("Test Again") { model.testAgain(run) }
            }
            .padding(.top, 80)
        }
    }
    @ViewBuilder private func list(_ title: String, _ items: [String], _ symbol: String, _ color: Color) -> some View {
        if !items.isEmpty {
            Block(title: title) { ForEach(items, id: \.self) { t in Label { Text(t) } icon: { Image(systemName: symbol).foregroundStyle(color) } } }
        }
    }
}
