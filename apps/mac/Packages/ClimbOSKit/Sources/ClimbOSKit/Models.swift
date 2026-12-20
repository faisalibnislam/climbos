import Foundation

// MARK: - Visitors

public enum Device: String, Codable, CaseIterable, Sendable, Identifiable {
    case desktop, phone
    public var id: Self { self }
    public var title: String { self == .desktop ? "Desktop" : "Phone" }
    public var viewport: CGSize { self == .desktop ? CGSize(width: 1280, height: 800) : CGSize(width: 390, height: 844) }
    /// Pixels per point in the pictures Claude sees. Phone pages need more to stay readable.
    public var imageScale: CGFloat { self == .desktop ? 1 : 1.5 }
}

public enum EnglishLevel: String, Codable, CaseIterable, Sendable, Identifiable {
    case native, fluent, intermediate, basic
    public var id: Self { self }
    public var title: String { rawValue.capitalized }
}

public enum IncomeLevel: String, Codable, CaseIterable, Sendable, Identifiable {
    case low, middle, high
    public var id: Self { self }
    public var title: String { rawValue.capitalized }
}

public enum AccessNeed: String, Codable, CaseIterable, Sendable, Identifiable {
    case none, lowVision, colorBlind, dyslexia, limitedMobility, keyboardOnly
    public var id: Self { self }
    public var title: String {
        switch self {
        case .none: "None"
        case .lowVision: "Low vision"
        case .colorBlind: "Color blind"
        case .dyslexia: "Dyslexia"
        case .limitedMobility: "Limited hand movement"
        case .keyboardOnly: "Keyboard only"
        }
    }
    /// What climbOS changes in this visitor's browser, so the need isn't only role-played.
    public var simulation: String {
        switch self {
        case .none: "Nothing is changed."
        case .lowVision: "Pages are zoomed to 150%."
        case .colorBlind: "Screenshots are filtered for red-green color blindness."
        case .dyslexia: "Role-played by Claude. The browser is unchanged."
        case .limitedMobility: "Clicks land up to 10 points off target."
        case .keyboardOnly: "Clicking is disabled. The visitor uses Tab, Return and the arrow keys."
        }
    }
}

public struct Persona: Codable, Sendable, Identifiable, Hashable {
    public var id: String
    public var name: String
    public var age: Int
    public var gender: String
    public var country: String
    public var language: String
    public var english: EnglishLevel
    public var occupation: String
    public var income: IncomeLevel
    public var temperament: String
    public var device: Device
    public var need: AccessNeed
    /// Their picture: the number of one in packages/engine/src/faces.ts. Never part of a visitor's prompt.
    public var face: String?
    // 0 to 100
    public var techSkill: Int
    public var patience: Int
    public var priceSensitivity: Int
    public var trustThreshold: Int
    public var curiosity: Int
    public var attention: Int
    public var riskTolerance: Int
    public var impulsiveness: Int
    public var reading: Int
    public var frustrationTolerance: Int

    public init(id: String, name: String, age: Int, gender: String, country: String, language: String, english: EnglishLevel,
                occupation: String, income: IncomeLevel, temperament: String, device: Device, need: AccessNeed = .none,
                techSkill: Int, patience: Int, priceSensitivity: Int, trustThreshold: Int, curiosity: Int, attention: Int,
                riskTolerance: Int, impulsiveness: Int, reading: Int, frustrationTolerance: Int, face: String? = nil) {
        self.id = id; self.name = name; self.age = age; self.gender = gender; self.country = country
        self.language = language; self.english = english; self.occupation = occupation; self.income = income
        self.temperament = temperament; self.device = device; self.need = need
        self.techSkill = techSkill; self.patience = patience; self.priceSensitivity = priceSensitivity
        self.trustThreshold = trustThreshold; self.curiosity = curiosity; self.attention = attention
        self.riskTolerance = riskTolerance; self.impulsiveness = impulsiveness; self.reading = reading
        self.frustrationTolerance = frustrationTolerance; self.face = face
    }

    public var ageBand: String {
        switch age {
        case ..<30: "18–29"
        case ..<45: "30–44"
        case ..<60: "45–59"
        default: "60+"
        }
    }
    public var skillBand: String { techSkill < 40 ? "Low" : techSkill < 70 ? "Medium" : "High" }
    public var patienceBand: String { patience < 40 ? "Low" : patience < 70 ? "Medium" : "High" }
    public var summary: String { "\(age), \(occupation), \(country)" }
}

// MARK: - Test setup

public enum TestMode: String, Codable, CaseIterable, Sendable, Identifiable {
    case blind, motivation, task
    public var id: Self { self }
    public var title: String {
        switch self {
        case .blind: "Blind exploration"
        case .motivation: "Motivation driven"
        case .task: "Task driven"
        }
    }
    public var explanation: String {
        switch self {
        case .blind: "Visitors get no goal and no hint about the site."
        case .motivation: "Claude gives each visitor a personal reason to visit, without instructions."
        case .task: "Every visitor tries the task you type."
        }
    }
}

public enum DeviceChoice: String, Codable, CaseIterable, Sendable, Identifiable {
    case mixed, desktop, phone
    public var id: Self { self }
    public var title: String {
        switch self {
        case .mixed: "Each visitor’s own"
        case .desktop: "All desktop"
        case .phone: "All phone"
        }
    }
}

public struct TestSetup: Codable, Sendable, Equatable {
    public var url: URL
    public var mode: TestMode
    public var task: String
    public var devices: DeviceChoice
    public var personas: [Persona]
    public var signedIn: Bool
    public var spendLimit: Double
    public var visitorModel: String
    public var reportModel: String
    /// Reads the site before the visits. Without one, the report’s model does.
    public var prepareModel: String?
    public var parallelVisitors: Int

    public init(url: URL, mode: TestMode = .blind, task: String = "", devices: DeviceChoice = .mixed, personas: [Persona],
                signedIn: Bool = false, spendLimit: Double = 20, visitorModel: String = ClaudeModel.opus.id,
                reportModel: String = ClaudeModel.opus.id, prepareModel: String? = nil, parallelVisitors: Int = 3) {
        self.url = url; self.mode = mode; self.task = task; self.devices = devices; self.personas = personas
        self.signedIn = signedIn; self.spendLimit = spendLimit; self.visitorModel = visitorModel
        self.reportModel = reportModel; self.prepareModel = prepareModel; self.parallelVisitors = parallelVisitors
    }

    public func device(for persona: Persona) -> Device {
        switch devices {
        case .mixed: persona.device
        case .desktop: .desktop
        case .phone: .phone
        }
    }

    /// Turns what someone typed into a web address. Plain host names get https, or http on this Mac.
    public static func url(from text: String) -> URL? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, !t.contains(" ") else { return nil }
        let lower = t.lowercased()
        let isLocal = ["localhost", "127.0.0.1", "[::1]"].contains { lower.hasPrefix($0) }
        let full = lower.hasPrefix("http://") || lower.hasPrefix("https://") ? t : (isLocal ? "http://" : "https://") + t
        guard let url = URL(string: full), ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
              let host = url.host(), host.contains(".") || host == "localhost" || host.contains(":") else { return nil }
        return url
    }
}

// MARK: - A visit

public enum Mood: String, Codable, CaseIterable, Sendable {
    case delighted, interested, neutral, confused, frustrated, suspicious, bored
    public var isNegative: Bool { [.confused, .frustrated, .suspicious, .bored].contains(self) }
}

public enum ActionKind: String, Codable, CaseIterable, Sendable {
    case click, hover, type, choose, scrollDown = "scroll_down", scrollUp = "scroll_up", back, tab, enter, escape, wait, leave
}

public enum LeaveReason: String, Codable, CaseIterable, Sendable {
    case notLeaving = "not_leaving", satisfied, taskDone = "task_done", notForMe = "not_for_me", confused, lostTrust = "lost_trust"
    case tooExpensive = "too_expensive", bored, frustrated, tooSlow = "too_slow", broken, blockedByBotCheck = "bot_check"
    case ranOutOfPatience = "ran_out_of_patience"

    public var title: String {
        switch self {
        case .notLeaving: "Still browsing"
        case .satisfied: "Satisfied"
        case .taskDone: "Finished the task"
        case .notForMe: "Not for them"
        case .confused: "Confused"
        case .lostTrust: "Didn’t trust it"
        case .tooExpensive: "Too expensive"
        case .bored: "Bored"
        case .frustrated: "Frustrated"
        case .tooSlow: "Too slow"
        case .broken: "Something was broken"
        case .blockedByBotCheck: "Stopped by a bot check"
        case .ranOutOfPatience: "Ran out of patience"
        }
    }
    /// Left because the site was hard to use, as opposed to simply not wanting it.
    public var isFriction: Bool { [.confused, .frustrated, .tooSlow, .broken, .ranOutOfPatience].contains(self) }
}

/// What a visitor decides to do next.
public struct Act: Codable, Sendable, Equatable {
    public var comment: String
    public var mood: Mood
    public var issue: String
    public var action: ActionKind
    public var target: String
    public var x: Int
    public var y: Int
    public var text: String
    public var count: Int
    public var leaveReason: LeaveReason
    enum CodingKeys: String, CodingKey { case comment, mood, issue, action, target, x, y, text, count, leaveReason = "leave_reason" }

    public init(comment: String, mood: Mood = .neutral, issue: String = "", action: ActionKind, target: String = "", x: Int = 0,
                y: Int = 0, text: String = "", count: Int = 1, leaveReason: LeaveReason = .notLeaving) {
        self.comment = comment; self.mood = mood; self.issue = issue; self.action = action; self.target = target
        self.x = x; self.y = y; self.text = text; self.count = count; self.leaveReason = leaveReason
    }
}

public struct Step: Codable, Sendable, Identifiable, Equatable {
    public var id: Int { index }
    public var index: Int
    public var url: String
    public var pageTitle: String
    public var act: Act
    /// File name of the screenshot the visitor was looking at when they decided.
    public var screenshot: String
    /// The click or tap, in points of the visitor's screen.
    public var point: CGPoint?
    public var nothingHappened: Bool
    /// The label of a final button (sign up, pay, send) that climbOS stopped.
    public var stoppedAt: String?
    public var loadSeconds: Double?
}

public enum Intent: String, Codable, CaseIterable, Sendable {
    case actNow = "act_now", maybeLater = "maybe_later", unlikely, no
    public var title: String {
        switch self {
        case .actNow: "Would act now"
        case .maybeLater: "Maybe later"
        case .unlikely: "Unlikely"
        case .no: "No"
        }
    }
}

public enum TaskOutcome: String, Codable, CaseIterable, Sendable {
    case notApplicable = "not_applicable", completed, partly, gaveUp = "gave_up"
}

public struct Interview: Codable, Sendable, Equatable {
    public var purpose: String
    public var couldDo: [String]
    public var clarity: Int
    public var ease: Int
    public var trust: Int
    public var wouldReturn: Int
    public var intent: Intent
    public var taskOutcome: TaskOutcome
    public var best: String
    public var worst: String
    public var trustReason: String
    public var confusingWords: [String]
    public var oneChange: String
    enum CodingKeys: String, CodingKey {
        case purpose, couldDo = "could_do", clarity, ease, trust, wouldReturn = "would_return", intent
        case taskOutcome = "task_outcome", best, worst, trustReason = "trust_reason", confusingWords = "confusing_words"
        case oneChange = "one_change"
    }
    public init(purpose: String, couldDo: [String] = [], clarity: Int, ease: Int, trust: Int, wouldReturn: Int, intent: Intent,
                taskOutcome: TaskOutcome = .notApplicable, best: String = "", worst: String = "", trustReason: String = "",
                confusingWords: [String] = [], oneChange: String = "") {
        self.purpose = purpose; self.couldDo = couldDo; self.clarity = clarity; self.ease = ease; self.trust = trust
        self.wouldReturn = wouldReturn; self.intent = intent; self.taskOutcome = taskOutcome; self.best = best
        self.worst = worst; self.trustReason = trustReason; self.confusingWords = confusingWords; self.oneChange = oneChange
    }
}

public enum VisitStatus: Codable, Sendable, Equatable {
    case waiting, browsing, interview, finished, stopped, failed(String)
}

public struct Visit: Codable, Sendable, Identifiable, Equatable {
    /// V01, V02, …: how the report refers to this visitor.
    public var id: String
    public var persona: Persona
    public var device: Device
    public var situation: String
    public var status: VisitStatus = .waiting
    public var steps: [Step] = []
    public var leaveReason: LeaveReason = .notLeaving
    public var interview: Interview?
    public var patienceLeft: Int = 100

    public init(id: String, persona: Persona, device: Device, situation: String = "") {
        self.id = id; self.persona = persona; self.device = device; self.situation = situation
    }
    public var isComplete: Bool { status == .finished && interview != nil }
    public var pagesSeen: Int { Set(steps.map { $0.url.split(separator: "#").first.map(String.init) ?? $0.url }).count }
    public var stoppedAt: [String] { steps.compactMap(\.stoppedAt) }
}

// MARK: - Site, audit, analysis

public struct SiteProfile: Codable, Sendable, Equatable {
    public struct Feature: Codable, Sendable, Equatable {
        public var name: String
        public var primary: Bool
        public init(name: String, primary: Bool) { self.name = name; self.primary = primary }
    }
    public var name: String
    public var purpose: String
    public var audience: String
    public var features: [Feature]
    public init(name: String, purpose: String, audience: String, features: [Feature]) {
        self.name = name; self.purpose = purpose; self.audience = audience; self.features = features
    }
}

public enum CheckResult: String, Codable, Sendable { case pass, warning, fail, notChecked }
public enum CheckArea: String, Codable, CaseIterable, Sendable, Identifiable {
    case speed, accessibility, links, mobile, search, security
    public var id: Self { self }
    public var title: String {
        switch self {
        case .speed: "Speed"
        case .accessibility: "Accessibility"
        case .links: "Links and errors"
        case .mobile: "Phone layout"
        case .search: "Search basics"
        case .security: "Security"
        }
    }
}

public struct AuditCheck: Codable, Sendable, Identifiable, Equatable {
    public var id: String
    public var area: CheckArea
    public var title: String
    public var result: CheckResult
    public var detail: String
    public var examples: [String]
    public var weight: Double
    public init(id: String, area: CheckArea, title: String, result: CheckResult, detail: String, examples: [String] = [], weight: Double = 1) {
        self.id = id; self.area = area; self.title = title; self.result = result; self.detail = detail
        self.examples = examples; self.weight = weight
    }
}

public struct AuditPage: Codable, Sendable, Equatable {
    public var url: String
    public var title: String
    public var text: String
    public var loadSeconds: Double
}

public struct Audit: Codable, Sendable, Equatable {
    public var pages: [AuditPage]
    public var checks: [AuditCheck]
    public init(pages: [AuditPage], checks: [AuditCheck]) { self.pages = pages; self.checks = checks }

    /// 0 to 100: passes count in full, warnings half, unchecked items not at all.
    public func score(_ area: CheckArea? = nil) -> Double? {
        let used = checks.filter { $0.result != .notChecked && (area == nil || $0.area == area) }
        let total = used.reduce(0) { $0 + $1.weight }
        guard total > 0 else { return nil }
        let earned = used.reduce(0) { $0 + $1.weight * ($1.result == .pass ? 1 : $1.result == .warning ? 0.5 : 0) }
        return earned / total * 100
    }
}

public enum Severity: String, Codable, CaseIterable, Sendable {
    case critical, high, medium, low
    public var title: String { rawValue.capitalized }
    public var rank: Int { Self.allCases.firstIndex(of: self)! }
}
public enum FindingArea: String, Codable, CaseIterable, Sendable {
    case clarity, navigation, trust, content, forms, pricing, accessibility, performance, visual
    public var title: String { rawValue.capitalized }
}
public enum FixEffort: String, Codable, CaseIterable, Sendable { case small, medium, large }

public struct Evidence: Codable, Sendable, Equatable, Hashable {
    public var visitor: String
    public var step: Int
    public init(visitor: String, step: Int) { self.visitor = visitor; self.step = step }
}

public struct Finding: Codable, Sendable, Identifiable, Equatable {
    public var id: String
    public var title: String
    public var area: FindingArea
    public var severity: Severity
    public var detail: String
    public var recommendation: String
    public var effort: FixEffort
    public var visitors: [String]
    public var evidence: [Evidence]
    public init(id: String, title: String, area: FindingArea, severity: Severity, detail: String, recommendation: String,
                effort: FixEffort, visitors: [String], evidence: [Evidence]) {
        self.id = id; self.title = title; self.area = area; self.severity = severity; self.detail = detail
        self.recommendation = recommendation; self.effort = effort; self.visitors = visitors; self.evidence = evidence
    }
}

public struct Analysis: Codable, Sendable, Equatable {
    public struct FeatureFound: Codable, Sendable, Equatable {
        public var name: String
        public var primary: Bool
        public var visitors: [String]
        public init(name: String, primary: Bool, visitors: [String]) { self.name = name; self.primary = primary; self.visitors = visitors }
    }
    public struct Strength: Codable, Sendable, Equatable {
        public var title: String
        public var detail: String
        public var visitors: [String]
        public init(title: String, detail: String, visitors: [String]) { self.title = title; self.detail = detail; self.visitors = visitors }
    }
    public struct Earlier: Codable, Sendable, Equatable {
        public var title: String
        public var stillPresent: Bool
        public init(title: String, stillPresent: Bool) { self.title = title; self.stillPresent = stillPresent }
    }
    public var headline: String
    public var summary: String
    public var understood: [String]
    public var features: [FeatureFound]
    public var findings: [Finding]
    public var strengths: [Strength]
    public var groupNotes: [String]
    public var earlier: [Earlier]
    /// Questions only real people can answer.
    public var checkWithPeople: [String]
    public init(headline: String, summary: String, understood: [String], features: [FeatureFound], findings: [Finding],
                strengths: [Strength], groupNotes: [String], earlier: [Earlier], checkWithPeople: [String] = []) {
        self.headline = headline; self.summary = summary; self.understood = understood; self.features = features
        self.findings = findings; self.strengths = strengths; self.groupNotes = groupNotes; self.earlier = earlier
        self.checkWithPeople = checkWithPeople
    }
}

// MARK: - A run

public enum RunStatus: String, Codable, Sendable { case running, finished, interrupted, failed }

public struct Run: Codable, Sendable, Identifiable, Equatable {
    public var id: UUID
    public var date: Date
    public var setup: TestSetup
    public var status: RunStatus
    public var failure: String?
    public var site: SiteProfile?
    public var audit: Audit?
    public var visits: [Visit]
    public var analysis: Analysis?
    public var previousRun: UUID?
    public var spent: Double

    public init(id: UUID = UUID(), date: Date = .now, setup: TestSetup) {
        self.id = id; self.date = date; self.setup = setup; status = .running; spent = 0
        visits = setup.personas.enumerated().map {
            Visit(id: String(format: "V%02d", $0.offset + 1), persona: $0.element, device: setup.device(for: $0.element))
        }
    }
    public var host: String { (setup.url.host() ?? setup.url.absoluteString).replacing(/^www\./, with: "") }
    public var completed: [Visit] { visits.filter(\.isComplete) }
    public func visit(_ id: String) -> Visit? { visits.first { $0.id == id } }
}
