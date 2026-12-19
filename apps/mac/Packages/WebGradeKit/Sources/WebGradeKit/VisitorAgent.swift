import Foundation

/// How long a visitor lasts. WebGrade counts this itself, because language models keep going long after people would stop.
public struct Patience: Sendable, Equatable {
    public private(set) var left: Double = 100
    private let perStep: Double
    private let annoyance: Double

    public init(_ p: Persona) {
        // From about 5 screens for the least patient to about 22 for the most.
        let stamina = (Double(p.patience) * 0.5 + Double(p.attention) * 0.3 + Double(p.curiosity) * 0.2) / 100
        perStep = 100 / (5 + 17 * stamina)
        annoyance = 22 - 16 * Double(p.frustrationTolerance) / 100
    }
    public mutating func spend(mood: Mood, nothingHappened: Bool, loadSeconds: Double) {
        var cost = perStep
        if nothingHappened { cost += annoyance }
        if loadSeconds > 3 { cost += min(annoyance * (loadSeconds - 3) / 4, annoyance * 2) }
        switch mood {
        case .frustrated: cost += annoyance * 0.6
        case .confused, .suspicious, .bored: cost += annoyance * 0.35
        case .interested: cost *= 0.85
        case .delighted: cost *= 0.65
        case .neutral: break
        }
        left = max(0, left - cost)
    }
    public var isGone: Bool { left <= 0 }
    public var words: String {
        switch left {
        case 65...: "You have plenty of patience left."
        case 35..<65: "Your patience is starting to fade."
        default: "You are nearly out of patience and would leave unless something holds you."
        }
    }
}

/// Asked before every call to Claude; suspends while the run is paused and throws when it has ended.
public protocol SpendGate: Sendable {
    func pass() async throws
    func add(_ usage: Usage, model: ClaudeModel) async
}

/// Plays one visitor from the first screen to the closing questions.
@MainActor
struct VisitorAgent {
    let client: any Brain
    let setup: TestSetup
    let gate: any SpendGate
    let signIn: SignInState?
    let save: (Data, String) throws -> Void
    let update: (Visit) -> Void

    func run(_ start: Visit) async throws -> Visit {
        var visit = start
        let p = visit.persona
        let model = ClaudeModel.named(setup.visitorModel)
        let browser = BrowserSession(device: visit.device, need: p.need, signedIn: setup.signedIn)
        defer { browser.close() }
        if let signIn { try await browser.restore(signIn) }

        visit.status = .browsing
        update(visit)
        var load = try await browser.open(setup.url)
        var picture = try await browser.picture()
        var page = await browser.state()
        var patience = Patience(p)

        // The first block is the same for every visitor, so they share its cached copy.
        let system: [JSONValue] = [
            ["type": "text", "text": .string(VisitorPrompt.study), "cache_control": ["type": "ephemeral"]],
            ["type": "text", "text": .string(VisitorPrompt.person(p, device: visit.device))],
        ]
        let tools = [VisitorPrompt.act, VisitorPrompt.interview]
        // This conversation is only ever added to: Claude's thinking blocks are valid only with their exact history.
        var messages: [JSONValue] = [["role": "user", "content": [
            ["type": "text", "text": .string(VisitorPrompt.opening(setup, situation: visit.situation) + "\n\n" + describe(page, load: load, patience: patience))],
            image(picture),
        ]]]

        func ask(_ tool: String) async throws -> (id: String, input: JSONValue) {
            var limit = 6_000
            for _ in 0..<4 {
                try await gate.pass()
                let reply = try await client.send(model: model, system: system, messages: messages, tools: tools, schema: nil, effort: "low", maxTokens: limit)
                await gate.add(reply.usage, model: .named(reply.model))
                switch reply.stopReason {
                case "refusal": throw ClaudeError.declined
                case "max_tokens": limit *= 2; continue
                default: break
                }
                guard !reply.content.isEmpty else { continue }
                messages.append(["role": "assistant", "content": .array(reply.content)])
                if let use = reply.toolUses.first {
                    if use.name == tool { return (use.id, use.input) }
                    messages.append(["role": "user", "content": [["type": "tool_result", "tool_use_id": .string(use.id), "is_error": true,
                                                                  "content": .string("Use the \(tool) tool now.")]]])
                } else {
                    messages.append(["role": "user", "content": .string("Use the \(tool) tool now.")])
                }
            }
            throw ClaudeError.unreadable
        }

        var ending = ""
        var pendingTool = ""
        while ending.isEmpty {
            let (id, input) = try await ask("act")
            pendingTool = id
            guard let act = try? input.decode(Act.self) else { throw ClaudeError.unreadable }
            let file = String(format: "%@-%02d.jpg", visit.id, visit.steps.count)
            try save(picture.jpeg, file)
            var step = Step(index: visit.steps.count, url: page.url, pageTitle: page.title, act: act, screenshot: file, point: nil,
                            nothingHappened: false, stoppedAt: nil, loadSeconds: nil)
            if act.action == .leave {
                visit.steps.append(step)
                visit.leaveReason = act.leaveReason == .notLeaving ? .satisfied : act.leaveReason
                ending = "You closed the website."
                break
            }

            let before = (picture, page)
            let started = ContinuousClock.now
            let (note, point) = await perform(act, browser: browser, persona: p, stepIndex: step.index)
            step.point = point
            load = await browser.settle(since: started)
            let failure = browser.takeLoadError()
            picture = try await browser.picture()
            page = await browser.state()
            let events = browser.takeEvents()
            let moved = page.url != before.1.url
            if moved { step.loadSeconds = load }
            step.stoppedAt = events.stopped
            let expectsChange = [.click, .choose, .enter, .back].contains(act.action)
            step.nothingHappened = expectsChange && !moved && events.stopped == nil && events.dialog == nil && note == nil
                && !picture.differs(from: before.0) && page.y == before.1.y
            visit.steps.append(step)
            patience.spend(mood: act.mood, nothingHappened: step.nothingHappened || failure != nil, loadSeconds: moved ? load : 0)
            visit.patienceLeft = Int(patience.left)
            update(visit)

            var notes: [String] = []
            if let note { notes.append(note) }
            if step.nothingHappened { notes.append("Nothing seems to have happened.") }
            if let s = events.stopped { notes.append("You pressed “\(s)”. The study stops it here, so count it as done.") }
            if let d = events.dialog { notes.append("A message popped up and was closed: “\(d.prefix(200))”") }
            if let failure { notes.append("The page didn't load: \(failure)") }
            if browser.crashed { notes.append("The page crashed.") }

            if patience.isGone || browser.crashed || visit.steps.count >= 30 {
                visit.leaveReason = browser.crashed ? .broken : .ranOutOfPatience
                ending = (notes + [browser.crashed ? "You closed the website." : "You've had enough and closed the website."]).joined(separator: " ")
            } else {
                notes.append(describe(page, load: moved ? load : nil, patience: patience))
                messages.append(["role": "user", "content": [["type": "tool_result", "tool_use_id": .string(id),
                                                              "content": [["type": "text", "text": .string(notes.joined(separator: " "))], image(picture)]]]])
            }
        }

        visit.status = .interview
        update(visit)
        messages.append(["role": "user", "content": [["type": "tool_result", "tool_use_id": .string(pendingTool),
                                                      "content": .string(VisitorPrompt.over(ending))]]])
        let answers = try await ask("interview").input
        guard let interview = try? answers.decode(Interview.self) else { throw ClaudeError.unreadable }
        visit.interview = interview
        visit.status = .finished
        update(visit)
        return visit
    }

    private func image(_ p: PagePicture) -> JSONValue {
        ["type": "image", "source": ["type": "base64", "media_type": "image/jpeg", "data": .string(p.jpeg.base64EncodedString())]]
    }

    private func describe(_ page: PageState, load: Double?, patience: Patience) -> String {
        var parts = [page.position]
        if let load, load > 3 { parts.append("You waited \(Int(load.rounded())) seconds for this page.") }
        parts.append(patience.words)
        return parts.joined(separator: " ")
    }

    /// Carries out the action. Returns a note when it couldn't be done, and where the click landed.
    private func perform(_ act: Act, browser: BrowserSession, persona: Persona, stepIndex: Int) async -> (String?, CGPoint?) {
        let size = browser.device.viewport, scale = browser.device.imageScale
        var point = CGPoint(x: min(max(CGFloat(act.x) / scale, 1), size.width - 1), y: min(max(CGFloat(act.y) / scale, 1), size.height - 1))
        let pointing = [.click, .hover, .type, .choose].contains(act.action)
        if pointing, persona.need == .keyboardOnly, act.action != .type {
            return ("You don't use a mouse. Use tab, enter, escape or scrolling.", nil)
        }
        if pointing, persona.need == .limitedMobility {
            let angle = Double((stepIndex * 137 + persona.age * 31) % 360) * .pi / 180
            let distance = Double((stepIndex * 53 + persona.age * 17) % 11)
            point.x = min(max(point.x + distance * cos(angle), 1), size.width - 1)
            point.y = min(max(point.y + distance * sin(angle), 1), size.height - 1)
        }
        switch act.action {
        case .click:
            let target = await browser.probe(point)
            if !target.options.isEmpty {
                return ("The list offers: \(target.options.joined(separator: "; ")). Use choose to pick one.", point)
            }
            await browser.click(point)
            return (nil, point)
        case .hover:
            await browser.hover(point)
            return (nil, point)
        case .type:
            if persona.need == .keyboardOnly {
                return (await browser.type(act.text) ? nil : "No text field is selected, so nothing was typed.", nil)
            }
            await browser.click(point)
            try? await Task.sleep(for: .milliseconds(250))
            return (await browser.type(act.text) ? nil : "That isn't a text field, so nothing was typed.", point)
        case .choose:
            return (await browser.choose(act.text, at: point) ? nil : "That option isn't in a list there.", point)
        case .scrollDown:
            await browser.scroll(pages: 0.85)
            return (nil, nil)
        case .scrollUp:
            await browser.scroll(pages: -0.85)
            return (nil, nil)
        case .back:
            return (browser.back() ? nil : "There is no previous page.", nil)
        case .tab:
            for _ in 0..<min(max(act.count, 1), 15) { await browser.press(.tab) }
            return (nil, nil)
        case .enter:
            await browser.press(.enter)
            return (nil, nil)
        case .escape:
            await browser.press(.escape)
            return (nil, nil)
        case .wait:
            try? await Task.sleep(for: .seconds(2))
            return (nil, nil)
        case .leave:
            return (nil, nil)
        }
    }
}
