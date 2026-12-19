import AppKit
import SwiftUI
@testable import ClimbOS
@testable import ClimbOSKit

/// A made-up finished test of a made-up shop, for screenshots and view tests.
@MainActor
enum Sample {
    private struct Page: View {
        let phone: Bool, second: Bool
        var body: some View {
            VStack(alignment: .leading, spacing: phone ? 18 : 28) {
                HStack { Text("Tidy Pots").font(.system(size: 22, weight: .bold)); Spacer(); if !phone { Text("Shop    Care    Delivery    Contact").font(.system(size: 16)) } else { Image(systemName: "line.3.horizontal") } }
                Text(second ? "Delivery and returns" : "Pots for small balconies").font(.system(size: phone ? 32 : 46, weight: .semibold))
                Text("Light, frost-proof planters that hook over a railing.").font(.system(size: 18)).foregroundStyle(.gray)
                Text("Learn more").font(.system(size: 17, weight: .medium)).padding(.horizontal, 22).padding(.vertical, 12).background(Color(red: 0.2, green: 0.42, blue: 0.36), in: Capsule()).foregroundStyle(.white)
                HStack(spacing: 18) { ForEach(0..<(phone ? 2 : 4), id: \.self) { i in RoundedRectangle(cornerRadius: 10).fill(Color(red: 0.86 - Double(i) * 0.05, green: 0.72, blue: 0.6)).frame(height: phone ? 170 : 240) } }
                Spacer()
            }
            .padding(phone ? 22 : 60).frame(width: phone ? 390 : 1280, height: phone ? 844 : 800).background(.white).foregroundStyle(.black).environment(\.colorScheme, .light)
        }
    }
    private static func jpeg(phone: Bool, second: Bool) -> Data {
        let r = ImageRenderer(content: Page(phone: phone, second: second)); r.scale = 1
        return NSBitmapImageRep(cgImage: r.cgImage!).representation(using: .jpeg, properties: [.compressionFactor: 0.7])!
    }

    static func run(in store: RunStore, date: Date = Date(timeIntervalSince1970: 1_797_600_000), better: Bool = false, previous: UUID? = nil, finished: Int = 10) throws -> Run {
        var run = Run(date: date, setup: TestSetup(url: URL(string: "https://www.tidypots.example")!, mode: .motivation, personas: Array(PersonaLibrary.builtIn.prefix(10))))
        let images = [Device.desktop: (jpeg(phone: false, second: false), jpeg(phone: false, second: true)), .phone: (jpeg(phone: true, second: false), jpeg(phone: true, second: true))]
        let talk: [(String, Mood, ActionKind, String)] = [
            ("Pots for balconies. Fine, that’s what I searched for. What does this green button do?", .interested, .click, "Learn more"),
            ("Nothing happened. Did I miss it? I’ll try again.", .confused, .click, "Learn more"),
            ("Let me look for delivery instead.", .neutral, .click, "Delivery"),
            ("Nine weeks is a long time for a pot, and it’s in tiny gray letters.", .frustrated, .scrollDown, ""),
        ]
        for i in run.visits.indices {
            let d = run.visits[i].device, id = run.visits[i].id
            run.visits[i].situation = "You moved into a flat with a narrow balcony last month. A neighbor mentioned planters that hang on the railing."
            guard i < finished else { run.visits[i].status = i == finished ? .browsing : .waiting; if i > finished { continue }; run.visits[i].patienceLeft = 62; run.visits[i].steps = []; continue }
            for (n, t) in talk.enumerated() {
                let name = "\(id)-0\(n).jpg"
                try store.save(n > 2 ? images[d]!.1 : images[d]!.0, as: name, run: run.id)
                run.visits[i].steps.append(Step(index: n, url: "https://www.tidypots.example/\(n > 2 ? "delivery" : "")", pageTitle: n > 2 ? "Delivery" : "Tidy Pots",
                                               act: Act(comment: t.0, mood: t.1, issue: n == 1 ? "The Learn more button doesn’t respond" : "", action: t.2, target: t.3), screenshot: name,
                                               point: t.2 == .click ? (d == .phone ? CGPoint(x: 85, y: 203) : CGPoint(x: 130, y: 262)) : nil, nothingHappened: n < 2 && t.2 == .click && !better, stoppedAt: nil, loadSeconds: 0.8))
            }
            run.visits[i].status = .finished
            run.visits[i].leaveReason = better ? .satisfied : [.frustrated, .notForMe, .satisfied, .confused, .ranOutOfPatience][i % 5]
            run.visits[i].interview = Interview(purpose: "An online shop for planters that hang on a balcony railing.", couldDo: ["Buy planters"], clarity: 4 + i % 2, ease: better ? 4 : 2 + i % 3, trust: 3 + i % 2, wouldReturn: 3,
                                                intent: [.maybeLater, .unlikely, .actNow, .no][i % 4], best: "The photos show the size straight away.", worst: "The green button does nothing.", trustReason: "No address or phone number.", confusingWords: ["frost-proof"], oneChange: "Put the delivery time next to the price.")
        }
        func check(_ id: String, _ a: CheckArea, _ t: String, _ r: CheckResult, _ d: String, _ e: [String] = []) -> AuditCheck { AuditCheck(id: id, area: a, title: t, result: r, detail: d, examples: e) }
        run.audit = Audit(pages: [AuditPage(url: "https://www.tidypots.example/", title: "Tidy Pots", text: "", loadSeconds: 1.1), AuditPage(url: "https://www.tidypots.example/delivery", title: "Delivery", text: "", loadSeconds: 0.9)], checks: [
            check("fcp", .speed, "First content appears", .pass, "1.1 s on the home page. Good is 1.8 s or less."), check("weight", .speed, "Page weight", .warning, "At least 3.4 MB in 41 requests on the home page."),
            check("contrast", .accessibility, "Text contrast", .fail, "14 of 96 text elements are too faint against a plain background.", ["2.1:1 “Delivery takes nine weeks”"]), check("alt", .accessibility, "Image descriptions", .warning, "1 of 22 images have no alt attribute.", ["/img/hero.jpg"]),
            check("names", .accessibility, "Named buttons and links", .pass, "0 of 38 buttons and links have no name for screen readers."),
            check("broken", .links, "Broken links", .warning, "1 broken of 24 tested.", ["404: https://www.tidypots.example/care"]), check("viewport", .mobile, "Set up for phones", .pass, "The page adapts to the screen width."),
            check("title", .search, "Page titles", .pass, "Every page has a title."), check("https", .security, "Secure connection", .pass, "Every page uses HTTPS."),
        ])
        run.site = SiteProfile(name: "Tidy Pots", purpose: "Sells planters for balcony railings.", audience: "People with small balconies.", features: [])
        run.spent = 2.84
        run.previousRun = previous
        guard finished == 10 else { return run }
        let ids = run.visits.map(\.id)
        run.analysis = Analysis(
            headline: better ? "People now reach the planters, but delivery time still puts them off" : "People understand the shop, then get stuck on a button that does nothing",
            summary: "Visitors knew within seconds that the shop sells balcony planters. Most then pressed Learn more, which doesn’t respond, and several tried it twice. Those who went on found the nine-week delivery time late and in faint text. Make the button work first, then show delivery time next to the price.",
            understood: Array(ids.prefix(9)), features: [.init(name: "Buy planters", primary: true, visitors: Array(ids.prefix(better ? 9 : 4))), .init(name: "Delivery terms", primary: false, visitors: Array(ids.prefix(6))), .init(name: "Care guide", primary: false, visitors: [])],
            findings: (better ? [] : [Finding(id: "F1", title: "Learn more does nothing", area: .navigation, severity: .critical, detail: "The largest button on the home page doesn’t respond to a click or tap. People pressed it twice, then looked elsewhere or left.", recommendation: "Link the button to the planters, and name it for what it opens, such as See planters.", effort: .small, visitors: Array(ids.prefix(8)), evidence: [Evidence(visitor: "V01", step: 1), Evidence(visitor: "V03", step: 0)])]) + [
                Finding(id: "F2", title: "Delivery time is hidden", area: .content, severity: .high, detail: "The nine-week wait appears only on the delivery page, in pale gray. People who found it felt misled.", recommendation: "Show the delivery time beside every price, in normal text.", effort: .small, visitors: Array(ids.prefix(4)), evidence: [Evidence(visitor: "V02", step: 3)]),
                Finding(id: "F3", title: "No way to see who runs the shop", area: .trust, severity: .medium, detail: "One cautious visitor looked for an address and found none.", recommendation: "Add an address and phone number to the footer.", effort: .small, visitors: ["V05"], evidence: [Evidence(visitor: "V05", step: 2)]),
            ],
            strengths: [.init(title: "Clear from the first screen", detail: "The headline and photo say what the shop sells.", visitors: ids)],
            groupNotes: ["Phone visitors pressed Learn more again more often than desktop visitors, because nothing on the screen changed."],
            earlier: better ? [.init(title: "Learn more does nothing", stillPresent: false), .init(title: "Delivery time is hidden", stillPresent: true)] : [],
            checkWithPeople: ["Would people wait nine weeks if they knew it before choosing a pot?", "Is the price right for renters?"])
        run.status = .finished
        return run
    }

    /// An app with its own folder and settings. `old` puts the reports where climbOS kept them before it had accounts.
    static func model(runs: Int = 2, signedIn: Bool = true, cloud: FakeCloud = FakeCloud(), team: Team = FakeCloud.team(), old: Bool = false) throws -> AppModel {
        let folder = FileManager.default.temporaryDirectory.appending(path: "sample-\(UUID().uuidString)")
        let defaults = UserDefaults(suiteName: "sample-\(UUID().uuidString)")!
        cloud.state.withLock { $0.team = team }
        struct Saved: Encodable { var person = FakeCloud.person; var team: Team; var gateway = URL(string: "https://gateway.invalid")! }
        defaults.set(try JSONEncoder().encode(Saved(team: team)), forKey: "account")
        let account = Account(client: cloud.client, defaults: defaults, readToken: { "session" }, writeToken: { _ in true })
        let store = RunStore(folder: old ? folder.appending(path: "Runs") : account.folder(in: folder)!.appending(path: "Runs"))
        if runs > 0 {
            let first = try run(in: store)
            try store.save(first)
            if runs > 1 { try store.save(try run(in: store, date: first.date.addingTimeInterval(90_000), better: true, previous: first.id)) }
        }
        return AppModel(folder: folder, defaults: defaults, cloud: cloud.client, readToken: { signedIn ? "session" : nil }, writeToken: { _ in true }, syncs: false)
    }
}
