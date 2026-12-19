import SwiftUI
import WebGradeKit

struct MainWindowView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        let shape = RoundedRectangle(cornerRadius: Metrics.containerRadius, style: .continuous)
        HStack(spacing: 0) {
            SidebarView()
                .frame(width: Metrics.sidebarWidth)
            screen
                .frame(minWidth: Metrics.cardMinWidth, maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(nsColor: .controlBackgroundColor), in: shape)
                .clipShape(shape)
                .shadow(color: .black.opacity(0.02), radius: 5, y: 1)
                .padding([.top, .trailing, .bottom], Metrics.containerMargin)
        }
        .ignoresSafeArea()
        .containerBackground(for: .window) { WindowMaterial() }
        .frame(minHeight: 600)
        .alert("Something went wrong", isPresented: Binding(get: { model.problem != nil }, set: { if !$0 { model.problem = nil } })) {
            Button("OK") {}
        } message: { Text(model.problem ?? "") }
    }

    @ViewBuilder private var screen: some View {
        switch model.destination {
        case .newTest: NewTestView()
        case .visitors: VisitorsView()
        case .run(let id):
            if let engine = model.engine, engine.run.id == id, engine.stage != .done {
                LiveRunView(engine: engine)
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

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: NavigationMetrics.rowSpacing) {
                NavigationRow(title: "New Test", symbol: "plus.circle", isSelected: model.destination == .newTest) { model.destination = .newTest }
                    .accessibilityIdentifier("sidebar.newTest")
                NavigationRow(title: "Visitors", symbol: "person.2", isSelected: model.destination == .visitors) { model.destination = .visitors }
                    .accessibilityIdentifier("sidebar.visitors")
                if !model.runs.isEmpty {
                    Text("Reports")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .padding(.leading, NavigationMetrics.rowPadding)
                        .padding(.top, 16)
                        .padding(.bottom, 4)
                        .accessibilityAddTraits(.isHeader)
                }
                ForEach(model.runs) { saved in
                    let run = model.run(saved.id) ?? saved
                    RunRow(run: run, isSelected: model.destination == .run(run.id), isRunning: model.engine?.run.id == run.id) {
                        model.destination = .run(run.id)
                    }
                    .contextMenu {
                        Button("Test Again") { model.testAgain(run) }
                        Button("Move to Trash…", role: .destructive) { deleting = run }
                            .disabled(model.engine?.run.id == run.id)
                    }
                }
            }
            .padding(.horizontal, NavigationMetrics.outerInset)
            .padding(.top, Metrics.trafficLightsInset)
            .padding(.bottom, NavigationMetrics.outerInset)
        }
        .scrollIndicators(.never)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !model.hasKey {
                SettingsLink {
                    Label("Add API Key…", systemImage: "key").frame(maxWidth: .infinity)
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .padding(NavigationMetrics.outerInset)
            }
        }
        .focusable()
        .focusEffectDisabled()
        .onMoveCommand { direction in
            let all = [Destination.newTest, .visitors] + model.runs.map { .run($0.id) }
            guard let i = all.firstIndex(of: model.destination) else { return }
            switch direction {
            case .up where i > 0: model.destination = all[i - 1]
            case .down where i < all.count - 1: model.destination = all[i + 1]
            default: break
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Sidebar")
        .confirmationDialog("Move the report for \(deleting?.host ?? "") to the Trash?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { run in
            Button("Move to Trash", role: .destructive) { model.delete(run) }
        } message: { _ in Text("Its screenshots and visits go with it.") }
    }
}

/// One report in the sidebar: grade, website and date, on two lines.
private struct RunRow: View {
    let run: Run
    let isSelected: Bool
    let isRunning: Bool
    let action: () -> Void
    @State private var isHovered = false

    private var detail: String {
        if isRunning { return "\(run.completed.count) of \(run.visits.count) visitors done" }
        return run.analysis == nil ? "Not finished" : run.date.formatted(date: .abbreviated, time: .shortened)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: NavigationMetrics.rowCorner, style: .continuous)
        let card = Scorecard(run)
        Button(action: action) {
            HStack(spacing: NavigationMetrics.iconGap) {
                Group {
                    if isRunning { ProgressView().controlSize(.small) } else {
                        Text(card?.letter ?? "–").font(.headline).foregroundStyle(card.map { Theme.grade($0.letter) } ?? .secondary)
                    }
                }
                .frame(width: NavigationMetrics.iconColumn)
                VStack(alignment: .leading, spacing: 0) {
                    Text(run.host).font(.body.weight(isSelected ? .semibold : .regular)).truncationMode(.middle)
                    Text(detail).font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                }
                .lineLimit(1)
                Spacer(minLength: 4)
            }
            .padding(.horizontal, NavigationMetrics.rowPadding)
            .frame(height: 42)
            .background {
                if isSelected { shape.fill(.clear).glassEffect(.regular.interactive(), in: shape) } else if isHovered { shape.fill(Theme.hoverFill) }
            }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
        .help(run.setup.url.absoluteString)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(run.host), \(card.map { "grade \($0.letter), " } ?? "")\(detail)")
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    }
}
