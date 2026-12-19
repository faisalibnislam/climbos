import Foundation

public struct Score: Sendable, Equatable, Identifiable {
    public var id: String
    public var title: String
    public var value: Double
    public var weight: Double
    public var basis: String
    public var letter: String { Scorecard.letter(value) }
}

/// Every number in a report is counted here from the visit records. Claude judges text; it never supplies totals.
public struct Scorecard: Sendable, Equatable {
    public var scores: [Score]
    public var overall: Double
    public var letter: String { Self.letter(overall) }

    public static func letter(_ v: Double) -> String {
        switch v { case 90...: "A"; case 80..<90: "B"; case 70..<80: "C"; case 60..<70: "D"; default: "F" }
    }

    static func average(_ v: [Int]) -> Double { v.isEmpty ? 0 : Double(v.reduce(0, +)) / Double(v.count) }
    /// A 1 to 5 rating as 0 to 100.
    static func percent(_ rating: Double) -> Double { max(0, (rating - 1) / 4 * 100) }

    public init?(_ run: Run) {
        let done = run.completed
        guard let analysis = run.analysis, !done.isEmpty else { return nil }
        let n = Double(done.count), answers = done.compactMap(\.interview)
        let stats = RunStats(run)
        let understood = Double(analysis.understood.count) / n * 100
        let primary = analysis.features.filter(\.primary)
        let discovery = primary.isEmpty ? nil : primary.reduce(0) { $0 + Double($1.visitors.count) / n * 100 } / Double(primary.count)
        let liveClicks = stats.clicks == 0 ? 100 : (1 - Double(stats.deadClicks) / Double(stats.clicks)) * 100
        let friction = Double(done.count { $0.leaveReason.isFriction }) / n * 100
        let ease = Self.percent(Self.average(answers.map(\.ease)))
        let needs = done.filter { $0.persona.need != .none }.compactMap(\.interview)

        var s = [
            Score(id: "clarity", title: "Clarity", value: understood * 0.5 + Self.percent(Self.average(answers.map(\.clarity))) * 0.5, weight: 0.25,
                  basis: "Half: visitors who understood the purpose. Half: their clarity rating."),
            Score(id: "navigation", title: "Navigation", value: discovery.map { $0 * 0.6 + liveClicks * 0.4 } ?? liveClicks, weight: 0.2,
                  basis: discovery == nil ? "Clicks that did something." : "60%: visitors who found the main features. 40%: clicks that did something."),
            Score(id: "trust", title: "Trust", value: Self.percent(Self.average(answers.map(\.trust))), weight: 0.2, basis: "Visitors’ trust rating."),
            Score(id: "ease", title: "Ease of use", value: ease * 0.6 + (100 - friction) * 0.4, weight: 0.2,
                  basis: "60%: ease rating. 40%: visitors who didn’t leave because of a problem."),
        ]
        if let measured = run.audit?.score(.accessibility) {
            let people = needs.isEmpty ? nil : Self.percent(Self.average(needs.map(\.ease)))
            s.append(Score(id: "accessibility", title: "Accessibility", value: people.map { measured * 0.7 + $0 * 0.3 } ?? measured, weight: 0.15,
                           basis: people == nil ? "Measured checks." : "70%: measured checks. 30%: ease rating from visitors with access needs."))
        }
        scores = s
        overall = s.reduce(0) { $0 + $1.value * $1.weight } / s.reduce(0) { $0 + $1.weight }
    }
}

public struct RunStats: Sendable, Equatable {
    public var visitors = 0, clicks = 0, deadClicks = 0, reachedFinal = 0, friction = 0, oneScreen = 0
    public var averageSteps = 0.0, averagePages = 0.0
    public var leaveReasons: [(reason: LeaveReason, count: Int)] = []
    public var intents: [(intent: Intent, count: Int)] = []

    public init(_ run: Run) {
        let done = run.completed
        visitors = done.count
        let steps = done.flatMap(\.steps)
        clicks = steps.count { $0.act.action == .click }
        deadClicks = steps.count { $0.act.action == .click && $0.nothingHappened }
        reachedFinal = done.count { !$0.stoppedAt.isEmpty }
        friction = done.count { $0.leaveReason.isFriction }
        oneScreen = done.count { $0.steps.count <= 1 }
        averageSteps = Scorecard.average(done.map(\.steps.count))
        averagePages = Scorecard.average(done.map(\.pagesSeen))
        leaveReasons = LeaveReason.allCases.map { r in (r, done.count { $0.leaveReason == r }) }.filter { $0.1 > 0 }.sorted { $0.1 > $1.1 }
        intents = Intent.allCases.map { i in (i, done.count { $0.interview?.intent == i }) }
    }
    public static func == (a: RunStats, b: RunStats) -> Bool {
        a.visitors == b.visitors && a.clicks == b.clicks && a.deadClicks == b.deadClicks && a.averageSteps == b.averageSteps
    }
}

// MARK: - Groups

public enum GroupKind: String, CaseIterable, Sendable, Identifiable {
    case age, device, skill, patience, language, country, need, gender, income, job
    public var id: Self { self }
    public var title: String {
        switch self {
        case .age: "Age"
        case .device: "Device"
        case .skill: "Technology skill"
        case .patience: "Patience"
        case .language: "Level of English"
        case .country: "Country"
        case .need: "Access need"
        case .gender: "Gender"
        case .income: "Income"
        case .job: "Job"
        }
    }
    /// Groups where a model's stereotypes could pass for results.
    public var needsCaution: Bool { [.gender, .income, .country, .job].contains(self) }
    func value(_ v: Visit) -> String {
        switch self {
        case .age: v.persona.ageBand
        case .device: v.device.title
        case .skill: v.persona.skillBand
        case .patience: v.persona.patienceBand
        case .language: v.persona.english.title
        case .country: v.persona.country
        case .need: v.persona.need.title
        case .gender: v.persona.gender
        case .income: v.persona.income.title
        case .job: v.persona.occupation.prefix(1).uppercased() + v.persona.occupation.dropFirst()
        }
    }
    var order: [String] {
        switch self {
        case .age: ["18–29", "30–44", "45–59", "60+"]
        case .skill, .patience: ["Low", "Medium", "High"]
        case .language: EnglishLevel.allCases.map(\.title)
        case .need: AccessNeed.allCases.map(\.title)
        case .income: IncomeLevel.allCases.map(\.title)
        default: []
        }
    }
}

public struct GroupRow: Sendable, Identifiable, Equatable {
    public var id: String { name }
    public var name: String
    public var count: Int
    public var understood: Int
    public var friction: Int
    public var clarity: Double, ease: Double, trust: Double, wouldReturn: Double
    /// Below this, a difference says more about the individual than the group.
    public var isSmall: Bool { count < 3 }

    public static func rows(_ kind: GroupKind, run: Run) -> [GroupRow] {
        let understood = Set(run.analysis?.understood ?? [])
        let groups = Dictionary(grouping: run.completed) { kind.value($0) }
        let order = kind.order
        return groups.map { name, visits in
            let a = visits.compactMap(\.interview)
            return GroupRow(name: name, count: visits.count, understood: visits.count { understood.contains($0.id) },
                            friction: visits.count { $0.leaveReason.isFriction }, clarity: Scorecard.average(a.map(\.clarity)),
                            ease: Scorecard.average(a.map(\.ease)), trust: Scorecard.average(a.map(\.trust)), wouldReturn: Scorecard.average(a.map(\.wouldReturn)))
        }.sorted {
            let (i, j) = (order.firstIndex(of: $0.name) ?? 99, order.firstIndex(of: $1.name) ?? 99)
            return i != j ? i < j : $0.count != $1.count ? $0.count > $1.count : $0.name < $1.name
        }
    }
}

// MARK: - Comparing runs

public struct Comparison: Sendable, Equatable {
    public struct Change: Sendable, Equatable, Identifiable {
        public var id: String { title }
        public var title: String
        public var before: Double, after: Double
        public var delta: Double { after - before }
    }
    public var previousDate: Date
    public var changes: [Change]
    public var gone: [String]
    public var still: [String]
    /// Why the two runs aren't like for like. Empty when only the site can have changed.
    public var differences: [String]

    public init?(_ run: Run, previous: Run) {
        guard let now = Scorecard(run), let then = Scorecard(previous) else { return nil }
        previousDate = previous.date
        changes = [Change(title: "Overall", before: then.overall, after: now.overall)] + now.scores.compactMap { s in
            then.scores.first { $0.id == s.id }.map { Change(title: s.title, before: $0.value, after: s.value) }
        }
        if let a = run.audit?.score(), let b = previous.audit?.score() { changes.append(Change(title: "Technical checks", before: b, after: a)) }
        gone = run.analysis?.earlier.filter { !$0.stillPresent }.map(\.title) ?? []
        still = run.analysis?.earlier.filter(\.stillPresent).map(\.title) ?? []
        var d: [String] = []
        if Set(run.completed.map(\.persona)) != Set(previous.completed.map(\.persona)) { d.append("different visitors") }
        if run.setup.mode != previous.setup.mode || run.setup.task != previous.setup.task { d.append("a different kind of test") }
        if run.setup.devices != previous.setup.devices { d.append("different devices") }
        if run.setup.visitorModel != previous.setup.visitorModel { d.append("a different Claude model") }
        if run.setup.signedIn != previous.setup.signedIn { d.append("a different sign-in state") }
        if run.setup.url != previous.setup.url { d.append("a different starting page") }
        differences = d
    }
}
