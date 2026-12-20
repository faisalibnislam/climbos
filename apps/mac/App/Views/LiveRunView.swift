import ClimbOSKit
import SwiftUI

/// Screenshots from disk, kept in memory once read.
@MainActor
enum Pictures {
    private static let cache: NSCache<NSURL, NSImage> = { let c = NSCache<NSURL, NSImage>(); c.countLimit = 300; return c }()
    static func image(_ url: URL) -> NSImage? {
        if let i = cache.object(forKey: url as NSURL) { return i }
        guard let i = NSImage(contentsOf: url) else { return nil }
        cache.setObject(i, forKey: url as NSURL)
        return i
    }
}

/// What a visitor saw at a step, with the click marked.
struct StepPicture: View {
    @Environment(AppModel.self) private var model
    let run: Run
    let visit: Visit
    let step: Step
    var showsPoint = true
    /// Counts up when a screenshot arrives from climbos.app.
    @State private var arrived = 0

    var body: some View {
        let size = visit.device.viewport, file = model.store.image(step.screenshot, run: run.id)
        Group {
            if let image = Pictures.image(file) {
                Image(nsImage: image).resizable()
            } else {
                Rectangle().fill(Theme.surface2).overlay { Icon(.image, size: 18).foregroundStyle(Theme.fg3) }
            }
        }
        .aspectRatio(size.width / size.height, contentMode: .fit)
        .overlay {
            if showsPoint, let p = step.point {
                GeometryReader { g in
                    Circle().stroke(Color(nsColor: .systemRed), lineWidth: 3)
                        .background(Circle().stroke(.white, lineWidth: 6))
                        .frame(width: 22, height: 22)
                        .position(x: p.x / size.width * g.size.width, y: p.y / size.height * g.size.height)
                }
            }
        }
        .task(id: file) { if !step.screenshot.isEmpty, Pictures.image(file) == nil, await model.sync?.picture(step.screenshot, run: run.id) == true { arrived += 1 } }
        .id(arrived)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Screenshot of \(step.pageTitle.isEmpty ? step.url : step.pageTitle)")
        .accessibilityAddTraits(.isImage)
    }
}

extension Mood {
    var icon: IconName {
        switch self {
        case .delighted: .star
        case .interested: .eye
        case .neutral: .circle
        case .confused: .circleQuestion
        case .frustrated: .triangleExclamation
        case .suspicious: .shieldExclamation
        case .bored: .moon
        }
    }
}

struct LiveRunView: View {
    let test: any LiveTest
    @State private var confirmsStop = false
    static func money(_ v: Double) -> String { v.formatted(.currency(code: "USD")) }

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: test.run.host, subtitle: test.stage) {
                if let app = test.run.setup.chatApp {
                    Text("Played by \(app)").font(.ui).foregroundStyle(Theme.fg2).help("\(app) answers for the visitors on your own plan, so it uses none of your credit")
                } else {
                    Text("\(Self.money(test.run.spent)) of \(Self.money(test.spendLimit))")
                        .font(.ui).monospacedDigit().foregroundStyle(Theme.fg2)
                        .help("Spent so far, and the amount at which climbOS pauses and asks")
                }
                if let place = test.place {
                    Text(place).font(.ui).foregroundStyle(Theme.fg2)
                } else {
                    if test.pause == .byOwner {
                        AsyncButton(title: "Resume", icon: .play, help: "Resume the test", identifier: "live.resume") { await test.goOn(limit: nil) }
                    } else {
                        AsyncButton(title: "Pause", icon: .pause, help: "Pause after the current step", identifier: "live.pause") { await test.halt() }
                            .disabled(test.pause != nil)
                    }
                    Button { confirmsStop = true } label: { IconLabel("Stop", .stop, size: 12) }.buttonStyle(.climbSecondary).help("Stop the test").accessibilityIdentifier("live.stop")
                }
            }
            RunProgress(test: test)
            if let pause = test.pause, test.place == nil { PauseBanner(test: test, pause: pause) }
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 230), spacing: 14, alignment: .top)], spacing: 14) {
                    ForEach(test.run.visits) { LiveVisitorCard(run: test.run, visit: $0) }
                }
                .padding(Metrics.gutter)
            }
        }
        .confirmationDialog("Stop the test?", isPresented: $confirmsStop) {
            if !test.run.completed.isEmpty, test.isVisiting {
                Button("Write Report from \(test.run.completed.count) Finished") { Task { await test.finish() } }
            }
            Button("Stop Without a Report", role: .destructive) { Task { await test.stop() } }
            Button("Keep Testing", role: .cancel) {}
        } message: { Text("Visitors who are still browsing are left out. Finished visits are kept.") }
    }
}

/// How far the test is: a bar that fills as visitors finish, or moves while Claude reads or writes.
private struct RunProgress: View {
    let test: any LiveTest
    var body: some View {
        Group {
            if test.isVisiting {
                Meter(value: Double(test.run.completed.count), total: Double(max(test.run.visits.count, 1)))
            } else {
                ProgressView().progressViewStyle(.linear)
            }
        }
        .padding(.horizontal, Metrics.gutter).padding(.top, 16)
        .accessibilityLabel("Test progress")
        .accessibilityValue("\(test.run.completed.count) of \(test.run.visits.count) visitor\(test.run.visits.count == 1 ? "" : "s") done")
    }
}

/// A button whose action takes a moment, and that can't be pressed again until it is done.
private struct AsyncButton: View {
    let title: String
    var icon: IconName?
    var help = ""
    var identifier = ""
    var kind = ClimbButtonStyle.Kind.secondary
    let action: () async -> Void
    @State private var isBusy = false
    var body: some View {
        Button { isBusy = true; Task { await action(); isBusy = false } } label: { if let icon { IconLabel(title, icon, size: 12) } else { Text(title) } }
            .buttonStyle(.climb(kind)).disabled(isBusy).help(help).accessibilityIdentifier(identifier)
    }
}

private struct PauseBanner: View {
    @Environment(AppModel.self) private var model
    let test: any LiveTest
    let pause: RunEngine.Pause
    @State private var extra = 10.0

    private var title: String { switch pause { case .byOwner: "Paused"; case .spendLimit: "The spending limit is reached"; case .credit: "The team is out of credit" } }
    private var detail: String {
        switch pause {
        case .byOwner: "Visitors wait where they are."
        case .spendLimit: "\(test.run.completed.count) of \(test.run.visits.count) visitors are done. The report itself costs a little more."
        case .credit: "Add a credit pack, then continue. Visitors wait where they are."
        }
    }
    var body: some View {
        HStack(spacing: 12) {
            Icon(pause == .byOwner ? .circlePause : .circleDollar, size: 18).foregroundStyle(Theme.amber)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.uiStrong).foregroundStyle(Theme.fg)
                Text(detail).font(.ui).foregroundStyle(Theme.fg2)
            }
            Spacer(minLength: 8)
            switch pause {
            case .byOwner: AsyncButton(title: "Resume", kind: .primary) { await test.goOn(limit: nil) }
            case .spendLimit:
                if !test.run.completed.isEmpty { AsyncButton(title: "Finish with \(test.run.completed.count)") { await test.finish() } }
                ClimbSelect(label: "Add", selection: $extra, options: [5.0, 10, 20, 50], title: { "$\(Int($0)) more" }, width: nil)
                AsyncButton(title: "Continue", kind: .primary) { await test.goOn(limit: max(test.spendLimit, test.run.spent) + extra) }
            case .credit:
                Button("Add credit") { model.openAccountPage("app/settings/credits") }.buttonStyle(.climbSecondary)
                AsyncButton(title: "Continue", kind: .primary) { await test.goOn(limit: nil) }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(Theme.amberSoft, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .padding(.horizontal, Metrics.gutter).padding(.top, 16)
        .accessibilityElement(children: .contain)
    }
}

private struct LiveVisitorCard: View {
    let run: Run
    let visit: Visit

    private var status: String {
        switch visit.status {
        case .waiting: "Waiting"
        case .browsing: visit.steps.isEmpty ? "Arriving" : "Step \(visit.steps.count)"
        case .interview: "Answering questions"
        case .finished: "Left: \(visit.leaveReason.title.lowercasedFirst)"
        case .stopped: "Stopped"
        case .failed: "Couldn’t finish"
        }
    }
    private var words: String {
        if case .failed(let why) = visit.status { return why }
        return visit.steps.last.map { "“\($0.act.comment)”" } ?? visit.persona.temperament
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            ZStack {
                Rectangle().fill(Theme.surface2)
                if let step = visit.steps.last { StepPicture(run: run, visit: visit, step: step).padding(visit.device == .phone ? 8 : 0) }
                else { PersonBadge(person: visit.persona, size: 80) }
            }
            .frame(height: 144)
            .clipped()
            Theme.line.frame(height: 1)
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    PersonBadge(person: visit.persona, size: 26)
                    Text(visit.persona.name).font(.uiStrong).foregroundStyle(Theme.fg).lineLimit(1)
                    Spacer(minLength: 0)
                    if let mood = visit.steps.last?.act.mood {
                        Icon(mood.icon, size: 14).foregroundStyle(mood.isNegative ? Theme.amber : Theme.fg3).help(mood.rawValue.capitalized).accessibilityHidden(false).accessibilityLabel("Mood: \(mood.rawValue)")
                    }
                }
                Text(words).font(.ui).foregroundStyle(Theme.fg2).lineLimit(3, reservesSpace: true)
                HStack(spacing: 8) {
                    Text(status).lineLimit(1)
                    Spacer(minLength: 0)
                    if visit.status == .browsing {
                        Meter(value: Double(visit.patienceLeft), total: 100).frame(width: 60).help("Patience left").accessibilityLabel("Patience left")
                    }
                }
                .font(.meta).foregroundStyle(Theme.fg2).monospacedDigit()
                .frame(height: 18)
            }
            .padding(12)
        }
        .background(Theme.surface, in: shape)
        .clipShape(shape)
        .overlay { shape.strokeBorder(Theme.line2) }
        .opacity(visit.status == .waiting || visit.status == .stopped ? 0.6 : 1)
        .accessibilityElement(children: .combine)
    }
}

extension String { var lowercasedFirst: String { prefix(1).lowercased() + dropFirst() } }

/// A test that stopped before its report was written.
struct UnfinishedRunView: View {
    @Environment(AppModel.self) private var model
    let run: Run

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: run.host, subtitle: run.date.formatted(date: .abbreviated, time: .shortened)) { EmptyView() }
            EmptyState(icon: .circleExclamation, title: "This test didn’t finish", message: [
                run.failure ?? (run.completed.isEmpty ? "It was stopped before any visitor finished." : "It was stopped before the report was written."),
                run.completed.isEmpty ? "" : "\(run.completed.count) of \(run.visits.count) visitors finished.",
            ].joined(separator: " ")) {
                Button("Test again") { model.testAgain(run) }.buttonStyle(.climbSecondary)
                if model.canFinish(run) {
                    Button("Write report from \(run.completed.count) finished") { model.finishReport(run) }.buttonStyle(.climbPrimary)
                }
            }
            .frame(maxHeight: .infinity)
        }
    }
}
