import AppKit
import JavaScriptCore
import OSLog
import WebKit

/// A team's own name and look on its reports, instead of climbOS's.
public struct Brand: Codable, Sendable, Equatable {
    public var company: String
    public var color: String
    public var website: String
    public var footer: String
    /// The logo as a data: address, so the report stays one file.
    public var logo: String?
    public init(company: String, color: String, website: String = "", footer: String = "", logo: String? = nil) {
        self.company = company; self.color = color; self.website = website; self.footer = footer; self.logo = logo
    }
}

/// The report as one HTML file with everything inside it: no scripts, no links to outside files.
/// The page itself is written by packages/engine, the same code the website runs, in Resources/report.js.
public struct ReportHTML: Sendable {
    let run: Run
    let previous: Run?
    let store: RunStore
    /// The PDF keeps each visit's steps as text. Pictures appear only beside findings, so it stays short enough to read.
    let forPDF: Bool
    let brand: Brand?
    /// Visitors' pictures from `Faces.files`. Without them the report shows initials.
    let faces: [String: Data]

    public struct Failed: LocalizedError { public var errorDescription: String? { "The report couldn’t be drawn." } }

    public init(run: Run, previous: Run? = nil, store: RunStore, forPDF: Bool = false, brand: Brand? = nil, faces: [String: Data] = [:]) {
        self.run = run; self.previous = previous; self.store = store; self.forPDF = forPDF; self.brand = brand; self.faces = faces
    }

    public func html() throws -> String {
        struct Options: Encodable { let previous: Run?, brand: Brand?, pdf: Bool, timeZone: String }
        let picture: @convention(block) (String, String) -> String = { name, use in
            if forPDF, use == "step" { return "" }
            let width = run.visits.first { v in v.steps.contains { $0.screenshot == name } }?.device == .phone ? (use == "finding" ? 320 : 260) : use == "finding" ? 680 : 420
            guard let d = try? Data(contentsOf: store.image(name, run: run.id)), let small = Self.shrink(d, width: width) else { return "" }
            return "data:image/jpeg;base64," + small.base64EncodedString()
        }
        return try Self.call("page", [Self.json(run), Self.json(Options(previous: previous, brand: brand, pdf: forPDF, timeZone: TimeZone.current.identifier)), picture, Self.source(faces)])
    }

    /// The charts of the Overview tab, as a page of their own.
    public static func overview(_ run: Run, faces: [String: Data] = [:]) throws -> String { try call("overview", [json(run), source(faces)]) }

    private static func source(_ faces: [String: Data]) -> @convention(block) (String) -> String {
        { faces[$0].map { "data:image/webp;base64," + $0.base64EncodedString() } ?? "" }
    }

    static func json(_ v: some Encodable) throws -> String {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        return String(decoding: try e.encode(v), as: UTF8.self)
    }
    static func call(_ name: String, _ arguments: [Any]) throws -> String {
        guard let file = Bundle.module.url(forResource: "report", withExtension: "js"), let js = JSContext() else { throw Failed() }
        js.evaluateScript(try String(contentsOf: file, encoding: .utf8))
        let values = arguments.map { $0 is String || $0 is Int ? $0 : JSValue(object: $0, in: js) as Any }
        guard let page = js.objectForKeyedSubscript("climbOSReport")?.invokeMethod(name, withArguments: values), js.exception == nil, page.isString else {
            Logger(subsystem: "app.climbos.climbOS", category: "report").error("\(js.exception?.toString() ?? "no page", privacy: .public)")
            throw Failed()
        }
        return page.toString()
    }

    static func shrink(_ data: Data, width: Int, quality: Double = 0.55) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil), image.width > 0 else { return nil }
        let w = min(width, image.width), h = max(1, image.height * w / image.width)
        guard let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        c.interpolationQuality = .high
        c.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        return c.makeImage().flatMap { NSBitmapImageRep(cgImage: $0).representation(using: .jpeg, properties: [.compressionFactor: quality]) }
    }

    public static func describe(_ a: Act) -> String {
        let t = a.target.isEmpty ? "" : " “\(a.target)”"
        return switch a.action {
        case .click: "Clicked\(t)"
        case .hover: "Pointed at\(t)"
        case .type: "Typed “\(a.text)”" + (a.target.isEmpty ? "" : " in\(t)")
        case .choose: "Chose “\(a.text)”"
        case .scrollDown: "Scrolled down"
        case .scrollUp: "Scrolled up"
        case .back: "Went back"
        case .tab: a.count > 1 ? "Pressed Tab \(a.count) times" : "Pressed Tab"
        case .enter: "Pressed Return"
        case .escape: "Pressed Escape"
        case .wait: "Waited"
        case .leave: "Left the site"
        }
    }
}

/// Turns a report into a paged PDF, without showing a window or a print panel.
@MainActor
public final class ReportPDF: NSObject, WKNavigationDelegate {
    private let webView: WKWebView
    private let window: NSWindow
    private var loaded: CheckedContinuation<Void, Error>?
    private var printed: CheckedContinuation<Bool, Never>?

    public struct Failed: LocalizedError { public var errorDescription: String? { "The PDF couldn’t be made." } }

    private override init() {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.defaultWebpagePreferences.allowsContentJavaScript = false
        let frame = NSRect(x: 0, y: 0, width: 800, height: 1000)
        webView = WKWebView(frame: frame, configuration: c)
        window = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        super.init()
        webView.appearance = NSAppearance(named: .aqua)
        window.contentView = webView
        webView.navigationDelegate = self
    }

    public static func write(_ html: String, to url: URL) async throws {
        let maker = ReportPDF()
        try await withCheckedThrowingContinuation { maker.loaded = $0; maker.webView.loadHTMLString(html, baseURL: nil) }
        let temporary = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".pdf")
        defer { try? FileManager.default.removeItem(at: temporary) }
        let info = NSPrintInfo(dictionary: [.jobDisposition: NSPrintInfo.JobDisposition.save, .jobSavingURL: temporary])
        info.topMargin = 48; info.bottomMargin = 48; info.leftMargin = 48; info.rightMargin = 48
        info.horizontalPagination = .fit
        info.isVerticallyCentered = false
        let op = maker.webView.printOperation(with: info)
        op.showsPrintPanel = false
        op.showsProgressPanel = false
        op.view?.frame = NSRect(origin: .zero, size: info.paperSize)
        let ok = await withCheckedContinuation { c in
            maker.printed = c
            op.runModal(for: maker.window, delegate: maker, didRun: #selector(didPrint(_:success:context:)), contextInfo: nil)
        }
        guard ok, let data = try? Data(contentsOf: temporary), !data.isEmpty else { throw Failed() }
        try data.write(to: url, options: .atomic)
    }

    /// AppKit calls this from its own printing thread.
    @objc nonisolated private func didPrint(_ op: NSPrintOperation, success: Bool, context: UnsafeMutableRawPointer?) {
        Task { @MainActor in printed?.resume(returning: success); printed = nil }
    }
    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded?.resume(); loaded = nil }
    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { loaded?.resume(throwing: error); loaded = nil }
}
