import SwiftUI
import WebGradeKit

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

    var body: some View {
        let size = visit.device.viewport
        Group {
            if let image = Pictures.image(model.store.image(step.screenshot, run: run.id)) {
                Image(nsImage: image).resizable()
            } else {
                Rectangle().fill(Theme.panelFill).overlay { Image(systemName: "photo").foregroundStyle(.tertiary) }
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
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Screenshot of \(step.pageTitle.isEmpty ? step.url : step.pageTitle)")
        .accessibilityAddTraits(.isImage)
    }
}

extension Mood {
    var symbol: String {
        switch self {
        case .delighted: "star"
        case .interested: "eye"
        case .neutral: "circle"
        case .confused: "questionmark.circle"
        case .frustrated: "exclamationmark.triangle"
        case .suspicious: "exclamationmark.shield"
        case .bored: "moon.zzz"
        }
    }
}

struct LiveRunView: View {
    @Environment(AppModel.self) private var model
    let engine: RunEngine
    @State private var confirmsStop = false

    private var stage: String {
        if engine.isEnding, engine.stage == .visiting { return "Finishing" }
        return switch engine.stage {
        case .checking(let what): what
        case .understanding: "\(engine.run.setup.chatApp ?? "Claude") is reading the site"
        case .visiting: "\(engine.run.completed.count) of \(engine.run.visits.count) visitors done"
        case .writing: "\(engine.run.setup.chatApp ?? "Claude") is writing the report"
        case .done: "Done"
        }
    }
    private static func money(_ v: Double) -> String { v.formatted(.currency(code: "USD")) }

    var body: some View {
        VStack(spacing: 0) {
            TopBar {
                BarTitle(title: engine.run.host, subtitle: stage)
                Spacer(minLength: 8)
                if let app = engine.run.setup.chatApp {
                    Text("Played by \(app)").foregroundStyle(.secondary).help("\(app) answers for the visitors on your own plan, so nothing is charged to your API account")
                } else {
                    Text("\(Self.money(engine.run.spent)) of \(Self.money(engine.spendLimit))")
                        .monospacedDigit().foregroundStyle(.secondary)
                        .help("Spent so far, and the amount at which WebGrade pauses and asks")
                }
                BarGroup {
                    if engine.pause == .byOwner {
                        BarIconButton(title: "Resume", symbol: "play.fill", help: "Resume the test", identifier: "live.resume") { engine.resume() }
                    } else {
                        BarIconButton(title: "Pause", symbol: "pause.fill", help: "Pause after the current step", identifier: "live.pause") { engine.pauseByOwner() }
                            .disabled(engine.pause != nil)
                    }
                    BarIconButton(title: "Stop", symbol: "stop.fill", help: "Stop the test", identifier: "live.stop") { confirmsStop = true }
                }
            }
            if let pause = engine.pause { PauseBanner(engine: engine, pause: pause) }
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 230), spacing: 14, alignment: .top)], spacing: 14) {
                    ForEach(engine.run.visits) { LiveVisitorCard(run: engine.run, visit: $0) }
                }
                .padding(.horizontal, 20).padding(.top, 6).padding(.bottom, 20)
            }
        }
        .confirmationDialog("Stop the test?", isPresented: $confirmsStop) {
            if !engine.run.completed.isEmpty, engine.stage == .visiting {
                Button("Write Report from \(engine.run.completed.count) Finished") { engine.finishNow() }
            }
            Button("Stop Without a Report", role: .destructive) { engine.cancel() }
            Button("Keep Testing", role: .cancel) {}
        } message: { Text("Visitors who are still browsing are left out. Finished visits are kept.") }
    }
}

private struct PauseBanner: View {
    let engine: RunEngine
    let pause: RunEngine.Pause
    @State private var extra = 10.0

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: pause == .spendLimit ? "dollarsign.circle" : "pause.circle").font(.system(size: 20)).foregroundStyle(.secondary).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(pause == .spendLimit ? "The spending limit is reached" : "Paused").font(.headline)
                Text(pause == .spendLimit ? "\(engine.run.completed.count) of \(engine.run.visits.count) visitors are done. The report itself costs a little more." : "Visitors wait where they are.")
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            if pause == .spendLimit {
                if !engine.run.completed.isEmpty { Button("Finish with \(engine.run.completed.count)") { engine.finishNow() } }
                Picker("Add", selection: $extra) { ForEach([5.0, 10, 20, 50], id: \.self) { Text("$\(Int($0)) more").tag($0) } }.labelsHidden().fixedSize()
                Button("Continue") { engine.resume(limit: max(engine.spendLimit, engine.run.spent) + extra) }.buttonStyle(.borderedProminent)
            } else {
                Button("Resume") { engine.resume() }.buttonStyle(.borderedProminent)
            }
        }
        .padding(14)
        .background(Theme.panelFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .padding(.horizontal, 20).padding(.bottom, 12)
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
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            ZStack {
                Rectangle().fill(Theme.panelFill)
                if let step = visit.steps.last { StepPicture(run: run, visit: visit, step: step).padding(visit.device == .phone ? 8 : 0) }
                else { PersonBadge(person: visit.persona, size: 44) }
            }
            .frame(height: 144)
            .clipped()
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text(visit.persona.name).font(.headline).lineLimit(1)
                    Spacer(minLength: 0)
                    if let mood = visit.steps.last?.act.mood {
                        Image(systemName: mood.symbol).foregroundStyle(mood.isNegative ? Color(nsColor: .systemOrange) : .secondary).help(mood.rawValue.capitalized).accessibilityLabel("Mood: \(mood.rawValue)")
                    }
                }
                Text(words).foregroundStyle(.secondary).lineLimit(3, reservesSpace: true)
                HStack(spacing: 8) {
                    Text(status).lineLimit(1)
                    Spacer(minLength: 0)
                    if visit.status == .browsing {
                        ProgressView(value: Double(visit.patienceLeft), total: 100).frame(width: 60).help("Patience left").accessibilityLabel("Patience left")
                    }
                }
                .font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                .frame(height: 18)
            }
            .padding(12)
        }
        .background(Theme.panelFill, in: shape)
        .clipShape(shape)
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
            TopBar {
                BarTitle(title: run.host, subtitle: run.date.formatted(date: .abbreviated, time: .shortened))
                Spacer(minLength: 8)
            }
            ContentUnavailableView {
                Label("This test didn’t finish", systemImage: "exclamationmark.circle")
            } description: {
                Text(run.failure ?? (run.completed.isEmpty ? "It was stopped before any visitor finished." : "It was stopped before the report was written."))
                if !run.completed.isEmpty { Text("\(run.completed.count) of \(run.visits.count) visitors finished.") }
            } actions: {
                if !run.completed.isEmpty, run.site != nil, run.audit != nil {
                    Button("Write Report from \(run.completed.count) Finished") { model.finishReport(run) }.buttonStyle(.borderedProminent)
                }
                Button("Test Again") { model.testAgain(run) }
            }
            .frame(maxHeight: .infinity)
        }
    }
}
