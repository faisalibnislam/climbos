import AppKit
import PDFKit
import Testing
@testable import ClimbOS

/// PDFs made on this Mac. That they look like the server's was compared by eye; these keep the sizes and page breaks.
@MainActor @Suite(.serialized) struct PrintingTests {
    private func pdf(_ html: String) async throws -> PDFDocument {
        let file = URL.temporaryDirectory.appending(path: "climbos-test-\(UUID().uuidString).pdf")
        defer { try? FileManager.default.removeItem(at: file) }
        try await Printing.pdf(html, to: file)
        return try #require(PDFDocument(data: Data(contentsOf: file)))
    }
    private func at(_ text: String, _ d: PDFDocument) throws -> NSRect { let s = try #require(d.findString(text, withOptions: []).first); return s.bounds(for: s.pages[0]) }

    @Test func aPixelIsThreeQuartersOfAPointInsideHalfAnInch() async throws {
        let d = try await pdf("<!doctype html><style>body{margin:0;font:16px/20px Helvetica}p{margin:0}@media(max-width:719px){.wide{display:none}}</style><p>one<p style='margin-left:300px'>two<p class=wide style='margin-left:600px'>three")
        #expect(d.pageCount == 1 && d.page(at: 0)?.bounds(for: .mediaBox).size == NSSize(width: 612, height: 792))
        // 300 pixels are 225 points, as in Chromium. Left to itself, WebKit makes 240 of them.
        for (word, x) in [("one", 36.0), ("two", 261), ("three", 486)] { let found = try at(word, d).minX; #expect(abs(found - x) < 1, "\(word) is at \(found)") }
    }

    @Test func aCrashsLeftoversGoAtLaunchAndNothingElse() throws {
        let dir = URL.temporaryDirectory.appending(path: "printing-\(UUID().uuidString)", directoryHint: .isDirectory), files = FileManager.default
        try files.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: dir) }
        let left = Printing.file(within: dir), others = ["climbos-report.pdf", "climbos-hear-old", "\(UUID().uuidString).pdf"]
        for f in [left] + others.map({ dir.appending(path: $0) }) { try Data("x".utf8).write(to: f) }
        Printing.clear(within: dir)
        #expect(try files.contentsOfDirectory(atPath: dir.path(percentEncoded: false)).sorted() == others.sorted())
    }

    @Test func slidesKeepTheirOwnPaper() async throws {
        let html = "<!doctype html><style>@page{size:13.333in 7.5in;margin:0}body{margin:0}.slide{width:13.333in;height:7.5in;break-after:page}.slide:last-child{break-after:auto}</style><div class=slide>first</div><div class=slide>second</div>"
        #expect(Printing.paper(for: html) == .init(size: NSSize(width: 960, height: 540), margin: 0, own: true))
        #expect(Printing.paper(for: "<p>@page of a book") == .init(size: NSSize(width: 612, height: 792), margin: 36, own: false))
        let d = try await pdf(html)
        #expect(d.pageCount == 2 && d.page(at: 1)?.bounds(for: .mediaBox).size == NSSize(width: 960, height: 540) && d.page(at: 1)?.string?.contains("second") == true)
    }

    @Test func boxesInAGridStayWholeAndAHeadingGoesWithWhatFollows() async throws {
        let box = { (n: Int) in "<div style='border:1px solid;height:300px;break-inside:avoid'>top \(n)<p style='margin-top:240px'>end \(n)</p></div>" }
        let d = try await pdf("<!doctype html><style>body{margin:0;font:16px/20px Helvetica}h2{break-after:avoid;margin:0}</style><div style='display:grid;gap:14px'>\((1...5).map(box).joined())</div><div style='height:220px'></div><h2>Heading</h2><p style='margin:0;height:100px'>below</p>")
        for n in 1...5 { #expect(d.findString("top \(n)", withOptions: []).first?.pages.first === d.findString("end \(n)", withOptions: []).first?.pages.first, "\(n)") }
        // Three boxes of 300 with their distances are 928 pixels, and a page has 960.
        #expect(d.page(at: 0)?.string?.contains("end 3") == true && d.page(at: 0)?.string?.contains("top 4") == false)
        #expect(d.findString("Heading", withOptions: []).first?.pages.first === d.findString("below", withOptions: []).first?.pages.first)
    }

    /// The dial of a grade: a circle with its letter and number laid over it.
    @Test func aDrawingWithTextOverItStaysAsItIs() async throws {
        let d = try await pdf("<!doctype html><style>body{margin:0;font:16px/20px Helvetica}</style><div style='display:flex;flex-direction:column;align-items:center;justify-content:center;position:relative;width:300px;height:200px'><svg style='position:absolute;inset:0' width=300 height=200><circle cx=150 cy=100 r=90 /></svg><b>grade</b><span>50 of 100</span></div>")
        let grade = try at("grade", d), number = try at("50 of 100", d)
        #expect(abs(grade.midX - 148.5) < 2 && abs(number.midX - 148.5) < 2 && grade.minY > number.minY)
    }

    @Test func aPageCanRunNothingAndFetchNothing() async throws {
        let d = try await pdf("<!doctype html><p>kept</p><script>document.body.textContent = 'changed'</script><img src='http://127.0.0.1:9/x.png' loading=lazy><meta http-equiv=refresh content='0;url=http://127.0.0.1:9/'>")
        #expect(d.string?.contains("kept") == true && d.string?.contains("changed") == false)
    }

    /// The example report of the website, whose PDF from the server has 17 pages.
    @Test func theExampleReportHasTheServersPages() async throws {
        let file = try #require(Bundle(for: Marker.self).url(forResource: "sample-report", withExtension: "json"))
        let report = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: file))
        let d = try await pdf("<!doctype html><html lang=en><meta charset=utf-8><style>\(report["css"] ?? "")</style><body class=rp>\(report["page"] ?? "")</body></html>")
        #expect(d.pageCount == 17)
        for title in ["In five lines", "Fix these first", "Findings", "Visitors", "Technical checks", "How this was made"] { #expect(d.string?.contains(title) == true, "\(title)") }
    }
    private final class Marker {}
}
