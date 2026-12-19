import ClimbOSKit
import SwiftUI

struct ReportView: View {
    @Environment(AppModel.self) private var model
    let run: Run
    @State private var isSharing = false

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 0) {
            PageHeader(title: run.site?.name ?? run.host, subtitle: "\(run.host) · \(run.date.formatted(date: .abbreviated, time: .shortened))") {
                IconButton(title: "Open website", icon: .arrowUpRightFromSquare, help: "Open \(run.setup.url.absoluteString) in your browser", identifier: "report.open") { NSWorkspace.shared.open(run.setup.url) }
                Button("Share") { isSharing = true }.buttonStyle(.climbSecondary).help("Make a link to this report").accessibilityIdentifier("report.share")
                    .disabled(model.sync?.mark(run.id)?.recorded != true)
                if model.isExporting {
                    Button {} label: { HStack(spacing: 6) { ProgressView().controlSize(.mini); Text("Exporting…") } }.buttonStyle(.climbSecondary).disabled(true)
                } else {
                    Menu {
                        Button("PDF…") { model.export(run, as: .pdf) }
                        Button("Web Page…") { model.export(run, as: .html) }
                    } label: { IconLabel("Export", .arrowUpFromBracket, size: 13) }
                    .menuStyle(.button).buttonStyle(.climbSecondary).menuIndicator(.hidden).fixedSize()
                    .help("Export the report")
                }
                Button { model.testAgain(run) } label: { IconLabel("Test again", .arrowsRotate, size: 13) }
                    .buttonStyle(.climbPrimary).help("Set up the same test again (⌘R)").accessibilityIdentifier("report.again")
            } tabs: {
                TabStrip(tabs: ReportTab.allCases.map { ($0, $0.title, "report.tab.\($0.rawValue)") }, selection: $model.tab)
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
        .sheet(isPresented: $isSharing) { ShareSheet(run: run) }
    }

    private func page<V: View>(@ViewBuilder _ content: () -> V) -> some View {
        ScrollView {
            content()
                .frame(maxWidth: 920, alignment: .leading)
                .padding(Metrics.gutter)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .id(model.tab)
    }
}

private func whole(_ v: Double) -> String { String(Int(v.rounded())) }
private func one(_ v: Double) -> String { v.formatted(.number.precision(.fractionLength(1))) }

extension Severity {
    var color: Color { switch self { case .critical, .high: Theme.red; case .medium: Theme.amber; case .low: Theme.fg2 } }
    var fill: Color { switch self { case .critical, .high: Theme.redSoft; case .medium: Theme.amberSoft; case .low: Theme.hover } }
    var icon: IconName { switch self { case .critical: .octagonExclamation; case .high: .triangleExclamation; case .medium: .circleExclamation; case .low: .circleInfo } }
}

/// An icon and a sentence, for lists of points.
private struct Point: View {
    let icon: IconName
    var color = Theme.fg3
    var title: String?
    let text: String
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Icon(icon, size: 14).foregroundStyle(color).padding(.top, 2)
            VStack(alignment: .leading, spacing: 2) {
                if let title { Text(title).font(.uiStrong).foregroundStyle(Theme.fg) }
                Text(text).font(.ui).foregroundStyle(title == nil ? Theme.fg : Theme.fg2)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }
}

// MARK: - Overview

private struct OverviewPage: View {
    @Environment(AppModel.self) private var model
    let run: Run

    var body: some View {
        if let a = run.analysis, let card = Scorecard(run) {
            let stats = RunStats(run), n = stats.visitors
            VStack(alignment: .leading, spacing: 32) {
                HStack(alignment: .top, spacing: 20) {
                    VStack(spacing: 8) {
                        GradeBadge(letter: card.letter, size: 88)
                        Text("\(whole(card.overall)) of 100").font(.meta).foregroundStyle(Theme.fg2).monospacedDigit()
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Overall grade \(card.letter), \(whole(card.overall)) of 100")
                    VStack(alignment: .leading, spacing: 8) {
                        Text(a.headline).font(.titleText).foregroundStyle(Theme.fg)
                        Text(a.summary).font(.bodyText).foregroundStyle(Theme.fg).lineSpacing(4).textSelection(.enabled)
                        if run.setup.mode == .task { Text("Task: \(run.setup.task)").font(.ui).foregroundStyle(Theme.fg2) }
                        Text("\(n) simulated visitor\(n == 1 ? "" : "s"), \(run.setup.mode.title.lowercased())\(run.setup.signedIn ? ", signed in" : ""). Good for finding problems, not for predicting sales or sign-ups.")
                            .font(.meta).foregroundStyle(Theme.fg2)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: 680, alignment: .leading)
                }
                PageSection(title: "What happened") {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .topLeading), count: 3), alignment: .leading, spacing: 12) {
                        fact("\(a.understood.count) of \(n)", "Understood the site")
                        fact("\(stats.friction) of \(n)", "Left over a problem")
                        fact("\(stats.reachedFinal) of \(n)", "Pressed a final button")
                        fact("\(stats.deadClicks) of \(stats.clicks)", "Clicks that did nothing visible")
                        fact(one(stats.averagePages), "Pages seen on average")
                        fact(one(stats.averageSteps), "Actions taken on average")
                    }
                }
                PageSection(title: "Grades") {
                    Panel {
                        Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 12) {
                            ForEach(card.scores) { s in
                                GridRow {
                                    Text(s.title)
                                    GradeBadge(letter: s.letter, size: 22)
                                    Meter(value: s.value, total: 100).frame(minWidth: 160).accessibilityHidden(true)
                                    Text(whole(s.value)).monospacedDigit().gridColumnAlignment(.trailing)
                                    Icon(.circleInfo, size: 13).foregroundStyle(Theme.fg3).help(s.basis).accessibilityHidden(false).accessibilityLabel(s.basis)
                                }
                            }
                        }
                        .font(.ui).foregroundStyle(Theme.fg)
                    }
                }
                HStack(alignment: .top, spacing: 24) {
                    PageSection(title: "Why they left") { counts(stats.leaveReasons.map { ($0.reason.title, $0.count) }, of: n) }
                    PageSection(title: "Would they act?") { counts(stats.intents.map { ($0.intent.title, $0.count) }, of: n) }
                }
                if !a.features.isEmpty {
                    PageSection(title: "What they found", note: "How many visitors noticed each thing the site offers.") {
                        counts(a.features.map { ($0.name + ($0.primary ? " (main)" : ""), $0.visitors.count) }, of: n)
                    }
                }
                if !a.strengths.isEmpty {
                    PageSection(title: "What works") {
                        ForEach(Array(a.strengths.enumerated()), id: \.offset) { _, s in Point(icon: .circleCheck, color: Theme.sage, title: s.title, text: s.detail) }
                    }
                }
                if !a.checkWithPeople.isEmpty {
                    PageSection(title: "Ask real people", note: "Simulated visitors can’t settle these.") {
                        ForEach(a.checkWithPeople, id: \.self) { Point(icon: .messageQuestion, text: $0) }
                    }
                }
            }
        }
    }

    private func fact(_ value: String, _ label: String) -> some View {
        Panel {
            VStack(alignment: .leading, spacing: 2) {
                Text(label).font(.meta).foregroundStyle(Theme.fg2)
                Text(value).font(.figure).foregroundStyle(Theme.fg).monospacedDigit()
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func counts(_ rows: [(String, Int)], of total: Int) -> some View {
        Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 7) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                GridRow {
                    Text(row.0).lineLimit(2)
                    Meter(value: Double(row.1), total: Double(max(total, 1))).frame(minWidth: 70, maxWidth: 220).accessibilityHidden(true)
                    Text("\(row.1)").monospacedDigit().gridColumnAlignment(.trailing).accessibilityLabel("\(row.1) of \(total)")
                }
            }
        }
        .font(.ui).foregroundStyle(Theme.fg)
    }
}

// MARK: - Findings

private struct FindingsPage: View {
    @Environment(AppModel.self) private var model
    let run: Run

    var body: some View {
        let findings = run.analysis?.findings ?? []
        if findings.isEmpty {
            EmptyState(icon: .circleCheck, title: "No problems stood out", message: "Visitors got around without trouble.")
        } else {
            LazyVStack(alignment: .leading, spacing: 12) {
                Text("\(findings.count) problems, worst first. A problem only one visitor hit can still be real.").font(.ui).foregroundStyle(Theme.fg2)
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
                    HStack(spacing: 8) {
                        Tag(text: finding.severity.title, icon: finding.severity.icon, ink: finding.severity.color, fill: finding.severity.fill)
                        Text("\(finding.area.title) · \(finding.visitors.count) of \(run.completed.count) visitor\(run.completed.count == 1 ? "" : "s")").font(.meta).foregroundStyle(Theme.fg2)
                    }
                    Text(finding.title).font(.titleText).foregroundStyle(Theme.fg)
                    Text(finding.detail).foregroundStyle(Theme.fg2)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Fix (\(finding.effort.rawValue) effort)").font(.uiStrong)
                        Text(finding.recommendation)
                    }
                    .padding(.vertical, 2)
                    ForEach(Array(evidence.enumerated()), id: \.offset) { _, e in
                        Button { model.show(Evidence(visitor: e.visit.id, step: e.step.index)) } label: {
                            HStack(alignment: .top, spacing: 8) {
                                Icon(.quoteLeft, size: 11).foregroundStyle(Theme.leaf).padding(.top, 3)
                                Text("\(e.step.act.comment) \(Text("\(e.visit.persona.name), \(e.visit.persona.age)").foregroundStyle(Theme.fg2))")
                                    .multilineTextAlignment(.leading)
                            }
                        }
                        .buttonStyle(.plain)
                        .help("See this step")
                    }
                }
                .font(.ui).foregroundStyle(Theme.fg).lineSpacing(2)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                if let e = evidence.first {
                    Button { model.show(Evidence(visitor: e.visit.id, step: e.step.index)) } label: {
                        StepPicture(run: run, visit: e.visit, step: e.step)
                            .clipShape(RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line2))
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
                    LazyVStack(spacing: 2) {
                        ForEach(visits) { v in VisitorRow(visit: v, isSelected: v.id == visit?.id) { model.replay = Evidence(visitor: v.id, step: 0) }.id(v.id) }
                    }
                    .padding(12)
                }
                .onAppear { proxy.scrollTo(visit?.id) }
            }
            .frame(width: 216)
            .background(Theme.surface2)
            Theme.line2.frame(width: 1)
            if let v = visit { detail(v) } else { EmptyState(icon: .users, title: "No visits") }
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
                    Text(v.persona.name).font(.titleText).foregroundStyle(Theme.fg)
                    Text("\(v.persona.summary) · \(v.device.title)\(v.persona.need == .none ? "" : " · \(v.persona.need.title)")").foregroundStyle(Theme.fg2)
                    if !v.situation.isEmpty { Text(v.situation).foregroundStyle(Theme.fg2).padding(.top, 4) }
                }
                .font(.ui)
                StepPicture(run: run, visit: v, step: s)
                    .clipShape(RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line3))
                    .frame(maxHeight: v.device == .phone ? 460 : 420)
                    .frame(maxWidth: .infinity)
                HStack(spacing: 10) {
                    IconButton(title: "Previous step", icon: .chevronLeft, help: "Previous step (←)", identifier: "replay.previous") { go(v, -1) }.disabled(i == 0)
                    Slider(value: Binding(get: { Double(i) }, set: { model.replay = Evidence(visitor: v.id, step: Int($0.rounded())) }), in: 0...Double(max(v.steps.count - 1, 1)))
                        .labelsHidden().disabled(v.steps.count < 2).accessibilityLabel("Step").accessibilityValue("\(i + 1) of \(v.steps.count)")
                    IconButton(title: "Next step", icon: .chevronRight, help: "Next step (→)", identifier: "replay.next") { go(v, 1) }.disabled(i == v.steps.count - 1)
                    Text("\(i + 1) of \(v.steps.count)").font(.ui).foregroundStyle(Theme.fg2).monospacedDigit().frame(minWidth: 56, alignment: .trailing)
                }
                Panel {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 6) {
                            Text(ReportHTML.describe(s.act)).font(.uiStrong)
                            Spacer(minLength: 0)
                            Tag(text: s.act.mood.rawValue.capitalized, icon: s.act.mood.icon, ink: s.act.mood.isNegative ? Theme.amber : Theme.fg2, fill: s.act.mood.isNegative ? Theme.amberSoft : Theme.hover)
                        }
                        Text("“\(s.act.comment)”")
                        if !s.act.issue.isEmpty { IconLabel(s.act.issue, .circleExclamation).foregroundStyle(Theme.amber) }
                        if s.nothingHappened { IconLabel("Nothing seemed to happen.", .arrowPointer).foregroundStyle(Theme.fg2) }
                        if let b = s.stoppedAt { IconLabel("climbOS stopped “\(b)” before anything was sent.", .hand).foregroundStyle(Theme.fg2) }
                        Text(s.url).font(.meta).foregroundStyle(Theme.fg3).lineLimit(1).truncationMode(.middle)
                    }
                    .font(.ui).foregroundStyle(Theme.fg)
                    .textSelection(.enabled)
                }
                if let a = v.interview { InterviewPanel(visit: v, answers: a) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: 760, alignment: .leading)
            .padding(Metrics.gutter)
            .frame(maxWidth: .infinity)
        }
    }
}

private struct VisitorRow: View {
    let visit: Visit
    let isSelected: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 1) {
                Text("\(visit.persona.name), \(visit.persona.age)").font(isSelected ? .uiMedium : .ui).foregroundStyle(Theme.fg)
                Text(visit.isComplete ? visit.leaveReason.title : "Didn’t finish").font(.inter(11))
                    .foregroundStyle(visit.leaveReason.isFriction ? Theme.amber : Theme.fg2)
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(NavigationRowStyle(isSelected: isSelected, height: 44))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

private struct InterviewPanel: View {
    let visit: Visit
    let answers: Interview
    var body: some View {
        PageSection(title: "After the visit") {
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
            .font(.ui).foregroundStyle(Theme.fg)
            .textSelection(.enabled)
        }
    }
    @ViewBuilder private func row(_ label: String, _ value: String) -> some View {
        if !value.isEmpty { GridRow { Text(label).foregroundStyle(Theme.fg2).fixedSize(); Text(value).frame(maxWidth: .infinity, alignment: .leading) } }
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
                PageSection(title: "Differences that stood out") {
                    ForEach(notes, id: \.self) { n in
                        Point(icon: .arrowRightArrowLeft, text: n)
                    }
                }
            }
            HStack(spacing: 10) {
                Text("Compare by").font(.ui).foregroundStyle(Theme.fg2)
                ClimbSelect(label: "Compare by", selection: $kind, options: GroupKind.allCases) { $0.title }
            }
            Panel {
                Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 9) {
                    GridRow {
                        Text(kind.title)
                        ForEach(["Visitors", "Understood", "Problem exits", "Clarity", "Ease", "Trust"], id: \.self) { Text($0).gridColumnAlignment(.trailing) }
                    }
                    .font(.metaMedium).foregroundStyle(Theme.fg2)
                    Theme.line2.frame(height: 1)
                    ForEach(rows) { r in
                        GridRow {
                            Text(r.name).frame(maxWidth: .infinity, alignment: .leading)
                            Text("\(r.count)"); Text("\(r.understood)"); Text("\(r.friction)")
                            Text(one(r.clarity)); Text(one(r.ease)); Text(one(r.trust))
                        }
                        .monospacedDigit()
                        .foregroundStyle(r.isSmall ? Theme.fg2 : Theme.fg)
                    }
                }
                .font(.ui)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text("Ratings are out of 5. Problem exits are visitors who left because something was hard, slow or broken.")
                if rows.contains(where: \.isSmall) { Text("Gray rows have one or two visitors. They describe those individuals, not a group.") }
                if kind.needsCaution { Text("Read this one with care: differences here can come from the AI model’s assumptions about people.") }
            }
            .font(.meta).foregroundStyle(Theme.fg2)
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
                Text("Measured by climbOS on \(audit.pages.count) pages with Safari’s engine, from this Mac.\(audit.score().map { " Technical score: \(whole($0)) of 100. Only the accessibility checks count toward the grade." } ?? "")")
                    .font(.ui).foregroundStyle(Theme.fg2).fixedSize(horizontal: false, vertical: true)
                ForEach(CheckArea.allCases) { area in
                    let checks = audit.checks.filter { $0.area == area }
                    if !checks.isEmpty {
                        PageSection(title: area.title) {
                            Panel {
                                VStack(alignment: .leading, spacing: 0) {
                                    ForEach(Array(checks.enumerated()), id: \.element.id) { i, c in
                                        if i > 0 { Theme.line.frame(height: 1).padding(.vertical, 12).padding(.leading, 26) }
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

    private var look: (icon: IconName, color: Color, word: String) {
        switch check.result {
        case .pass: (.circleCheck, Theme.sage, "Pass")
        case .warning: (.circleExclamation, Theme.amber, "Could be better")
        case .fail: (.circleXmark, Theme.red, "Problem")
        case .notChecked: (.circleMinus, Theme.fg3, "Not checked")
        }
    }
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Icon(look.icon).foregroundStyle(look.color).help(look.word).accessibilityHidden(false).accessibilityLabel(look.word)
            VStack(alignment: .leading, spacing: 2) {
                Text(check.title).font(.uiStrong).foregroundStyle(Theme.fg)
                Text(check.detail).foregroundStyle(Theme.fg2).fixedSize(horizontal: false, vertical: true)
                if !check.examples.isEmpty {
                    DisclosureGroup(isExpanded: $isOpen) {
                        VStack(alignment: .leading, spacing: 3) {
                            ForEach(check.examples, id: \.self) { Text($0).font(.meta).foregroundStyle(Theme.fg2).lineLimit(3) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                        .padding(.top, 2)
                    } label: { Text("Examples").foregroundStyle(Theme.sage) }
                    .padding(.top, 2)
                }
            }
            .font(.ui)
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
                    Text("Since \(c.previousDate.formatted(date: .long, time: .shortened))").font(.titleText).foregroundStyle(Theme.fg)
                    Text(c.differences.isEmpty
                        ? "Same visitors and settings. AI models don’t behave identically twice, so treat changes of a few points as noise."
                        : "Not like for like: this test had \(c.differences.formatted(.list(type: .and))).")
                        .foregroundStyle(Theme.fg2).fixedSize(horizontal: false, vertical: true)
                    Button("Open the earlier report") { model.destination = .run(previous.id); model.tab = .overview }.buttonStyle(.climbLink)
                }
                .font(.ui)
                Panel {
                    Grid(alignment: .leading, horizontalSpacing: 24, verticalSpacing: 9) {
                        GridRow { Text("Score"); ForEach(["Before", "Now", "Change"], id: \.self) { Text($0).gridColumnAlignment(.trailing) } }
                            .font(.metaMedium).foregroundStyle(Theme.fg2)
                        Theme.line2.frame(height: 1)
                        ForEach(c.changes) { ch in
                            let d = Int(ch.delta.rounded())
                            GridRow {
                                Text(ch.title).frame(maxWidth: .infinity, alignment: .leading)
                                Text(whole(ch.before)).foregroundStyle(Theme.fg2)
                                Text(whole(ch.after))
                                Text(d > 0 ? "+\(d)" : "\(d)").foregroundStyle(abs(d) < 5 ? Theme.fg2 : d > 0 ? Theme.sage : Theme.red)
                            }
                            .monospacedDigit()
                        }
                    }
                    .font(.ui).foregroundStyle(Theme.fg)
                }
                list("Not seen this time", c.gone, .circleCheck, Theme.sage)
                list("Still there", c.still, .circleExclamation, Theme.amber)
            }
        } else {
            EmptyState(icon: .arrowRightArrowLeft, title: "Nothing to compare yet", message: "Fix something, then test this website again with the same visitors.") {
                Button("Test again") { model.testAgain(run) }.buttonStyle(.climbPrimary)
            }
        }
    }
    @ViewBuilder private func list(_ title: String, _ items: [String], _ icon: IconName, _ color: Color) -> some View {
        if !items.isEmpty {
            PageSection(title: title) { ForEach(items, id: \.self) { t in Point(icon: icon, color: color, text: t) } }
        }
    }
}
