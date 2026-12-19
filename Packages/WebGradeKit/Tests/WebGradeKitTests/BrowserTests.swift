import AppKit
import Testing
@testable import WebGradeKit

/// Real pages in real, invisible web views.
@MainActor @Suite(.serialized)
struct BrowserTests {
    func open(_ path: String, server: TestServer, device: Device = .desktop, need: AccessNeed = .none, signedIn: Bool = false) async throws -> BrowserSession {
        let b = BrowserSession(device: device, need: need, signedIn: signedIn)
        _ = try await b.open(server.base.appending(path: path))
        return b
    }
    func center(_ id: String, _ b: BrowserSession) async -> CGPoint {
        let v = await b.run("const r = document.querySelector(s).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]", ["s": id]) as? [NSNumber] ?? [0, 0]
        return CGPoint(x: v[0].doubleValue, y: v[1].doubleValue)
    }
    func click(_ id: String, _ b: BrowserSession) async { await b.click(await center(id, b)); _ = await b.settle() }

    @Test func clickingWorksAndDeadButtonsLookDead() async throws {
        let server = try await TestServer(Site.respond)
        let b = try await open("/", server: server); defer { b.close() }
        let start = try await b.picture()
        await click("#dead", b)
        let dead = try await b.picture()
        #expect(!dead.differs(from: start))
        await click("#works", b)
        #expect(try await b.picture().differs(from: dead))
        #expect(await b.state().title == "Tidy Pots")
    }

    @Test func hoverOpensMenus() async throws {
        let server = try await TestServer(Site.respond)
        let b = try await open("/", server: server); defer { b.close() }
        await b.hover(await center("#hover", b))
        _ = await b.settle()
        let shown = await b.run("return getComputedStyle(document.getElementById('menu')).display") as? String
        #expect(shown == "block")
    }

    @Test func linksBackAndScroll() async throws {
        let server = try await TestServer(Site.respond)
        let b = try await open("/", server: server); defer { b.close() }
        await b.scroll(pages: 0.85)
        _ = await b.settle()
        #expect(await b.state().y > 400)
        await b.scroll(pages: -1)
        _ = await b.settle()
        await click("a[href='/contact']", b)
        #expect(await b.state().title == "Contact")
        #expect(b.back())
        _ = await b.settle()
        #expect(await b.state().title == "Tidy Pots")
    }

    @Test func formsWithPersonalDetailsAreNeverSent() async throws {
        let server = try await TestServer(Site.respond)
        let b = try await open("/contact", server: server); defer { b.close() }
        await b.click(await center("[name=email]", b))
        #expect(await b.type("sam.reed@example.com"))
        #expect(await b.run("return document.querySelector('[name=email]').value") as? String == "sam.reed@example.com")
        await click("#send", b)
        #expect(b.takeEvents().stopped == "Send message")
        await click("#sneaky", b)
        await click("#direct", b)
        await b.click(await center("[name=email]", b))
        await b.press(.enter)
        _ = await b.settle()
        #expect(server.requests(to: "/submitted").isEmpty)
        #expect(server.requests(to: "/leak").isEmpty)
        #expect(await b.state().title == "Contact")
    }

    @Test func payingIsStoppedButSearchWorks() async throws {
        let server = try await TestServer(Site.respond)
        let b = try await open("/pricing", server: server); defer { b.close() }
        await click("#pay", b)
        #expect(b.takeEvents().stopped == "Place order")
        #expect(server.requests(to: "/paid").isEmpty)
        _ = try await b.open(server.base)
        await b.click(await center("[name=q]", b))
        #expect(await b.type("terracotta"))
        await b.press(.enter)
        _ = await b.settle()
        #expect(await b.state().title == "Results")
        #expect(server.requests(to: "/search?q=terracotta").count == 1)
    }

    @Test func signedInAccountsCannotBeChanged() async throws {
        let server = try await TestServer(Site.respond)
        let b = try await open("/settings", server: server, signedIn: true); defer { b.close() }
        for id in ["#del", "#quiet", "a[href='/logout']"] { await click(id, b) }
        #expect(server.requests(to: "/deleted").isEmpty)
        #expect(server.requests(to: "/changed").isEmpty)
        #expect(server.requests(to: "/logout").isEmpty)
        #expect(await b.state().title == "Settings")
    }

    @Test func listsAreReadAndChosenWithoutAMenu() async throws {
        let server = try await TestServer(Site.respond)
        let b = try await open("/", server: server); defer { b.close() }
        let p = await center("#size", b)
        #expect(await b.probe(p).options == ["Small", "Large"])
        #expect(await b.choose("Large", at: p))
        #expect(await b.run("return document.getElementById('size').value") as? String == "Large")
        #expect(await !b.choose("Huge", at: p))
    }

    @Test func keyboardVisitorsCanTabAndPressReturn() async throws {
        let server = try await TestServer(Site.respond)
        let b = try await open("/", server: server, need: .keyboardOnly); defer { b.close() }
        for _ in 0..<3 { await b.press(.tab) }
        let focus = await b.run("return document.activeElement.textContent") as? String
        #expect(focus == "Learn more")
        for _ in 0..<1 { await b.press(.tab) }
        await b.press(.enter)
        #expect((await b.run("return document.getElementById('out').textContent") as? String)?.contains("It worked") == true)
    }

    @Test func phoneAndLowVisionScreensHaveTheRightSize() async throws {
        let server = try await TestServer(Site.respond)
        let phone = try await open("/", server: server, device: .phone); defer { phone.close() }
        #expect((await phone.run("return innerWidth") as? NSNumber)?.intValue == 390)
        #expect((await phone.run("return navigator.userAgent") as? String)?.contains("iPhone") == true)
        let image = try #require(NSBitmapImageRep(data: try await phone.picture().jpeg))
        #expect(image.pixelsWide == 585)
        let low = try await open("/", server: server, need: .lowVision); defer { low.close() }
        // Clicks still have to land where the visitor sees the control.
        await low.click(CGPoint(x: 80 * 1.5, y: 255 * 1.5))
        _ = await low.settle()
        #expect((await low.run("return document.getElementById('out').textContent") as? String)?.contains("It worked") == true)
    }

    @Test func nothingAppearsOnScreen() async throws {
        let server = try await TestServer(Site.respond)
        let b = try await open("/", server: server); defer { b.close() }
        let mine = (CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []).filter { $0[kCGWindowOwnerPID as String] as? Int32 == ProcessInfo.processInfo.processIdentifier }
        #expect(mine.isEmpty)
        #expect(await b.run("return document.visibilityState") as? String == "visible")
    }

    @Test func aSiteThatDoesNotExistIsReported() async throws {
        let b = BrowserSession(device: .desktop); defer { b.close() }
        await #expect(throws: BrowserError.self) { _ = try await b.open(URL(string: "http://127.0.0.1:1/")!) }
    }

    @Test func aRefusedVisitIsReported() async throws {
        let server = try await TestServer { _ in .init(status: 403, body: "No robots") }
        await #expect { _ = try await TechnicalAudit(url: server.base).run { _ in } } throws: { $0.localizedDescription.contains("403") }
    }

    @Test func auditMeasuresTheSite() async throws {
        let server = try await TestServer(Site.respond)
        let r = try await TechnicalAudit(url: server.base).run { _ in }
        func check(_ id: String) -> AuditCheck? { r.audit.checks.first { $0.id == id } }
        #expect(r.audit.pages.count == 3)
        #expect(check("broken")?.result == .warning)
        #expect(check("broken")?.examples.first?.contains("/missing") == true)
        #expect(check("alt")?.result == .fail)
        #expect(check("contrast")?.examples.contains { $0.contains("Delivery") } == true)
        #expect(check("labels")?.result == .fail)
        #expect(check("https")?.result == .fail)
        #expect(check("viewport")?.result == .pass)
        #expect(check("lang")?.result == .pass)
        #expect(!r.homePhone.isEmpty)
    }
}
