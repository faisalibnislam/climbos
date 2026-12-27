import AppKit
import WebKit

/// Makes the PDF of a report on this Mac, from the same page the server prints in Chromium: the same paper, margins, colors and sizes, and page breaks where the page asks for them.
/// The page is only what was handed over: its scripts are off and nothing is fetched. The window it is laid out in is never shown.
@MainActor final class Printing: NSObject, WKNavigationDelegate {
    private var loaded: CheckedContinuation<Void, any Error>?, printed: CheckedContinuation<Bool, Never>?

    /// In points. The slides set their own size, without a margin. Everything else is on Letter with half an inch around it.
    struct Paper: Equatable { var size: NSSize, margin: CGFloat, own: Bool }
    static func paper(for html: String) -> Paper {
        guard let m = html.firstMatch(of: /@page\s*\{\s*size:\s*([\d.]+)in\s+([\d.]+)in/), let w = Double(m.1), let h = Double(m.2), (1...60).contains(w), (1...60).contains(h) else { return Paper(size: NSSize(width: 612, height: 792), margin: 36, own: false) }
        return Paper(size: NSSize(width: (w * 72).rounded(), height: (h * 72).rounded()), margin: 0, own: true)
    }

    /// Where a PDF is made before the person says where it goes: `climbos-`, a name of its own, `.pdf`.
    static func file(within: URL = .temporaryDirectory) -> URL { within.appending(path: "climbos-\(UUID().uuidString).pdf") }
    /// What a crash in the middle of a print left behind: a whole report. Asked for at launch, when nothing prints yet.
    static func clear(within: URL = .temporaryDirectory) {
        for f in (try? FileManager.default.contentsOfDirectory(at: within, includingPropertiesForKeys: nil)) ?? [] {
            if let name = f.lastPathComponent.wholeMatch(of: /climbos-(.+)\.pdf/), UUID(uuidString: String(name.1)) != nil { try? FileManager.default.removeItem(at: f) }
        }
    }

    /// Prints it to a file that doesn't exist yet. Throws after a minute, and the page asks the server instead.
    static func pdf(_ html: String, to file: URL, seconds: Double = 60) async throws {
        let one = Printing()
        let late = Task { try await Task.sleep(for: .seconds(seconds)); one.giveUp() }
        defer { late.cancel() }
        try await one.print(html, to: file)
    }

    private func print(_ html: String, to file: URL) async throws {
        let paper = Self.paper(for: html), width = (paper.size.width - 2 * paper.margin) * 4 / 3, height = (paper.size.height - 2 * paper.margin) * 4 / 3
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.defaultWebpagePreferences.allowsContentJavaScript = false
        c.preferences.shouldPrintBackgrounds = true
        let rules = try await WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "nothing", encodedContentRuleList: #"[{"trigger":{"url-filter":".*"},"action":{"type":"block"}},{"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},{"trigger":{"url-filter":"^about:"},"action":{"type":"ignore-previous-rules"}}]"#)
        guard let rules else { throw Problem(Self.failed) }
        c.userContentController.add(rules)
        // As wide as the paper inside its margins, in the page's own pixels, so rules for narrow screens match as they do on the server.
        let view = WKWebView(frame: NSRect(x: 0, y: 0, width: width, height: height), configuration: c)
        view.appearance = NSAppearance(named: .aqua)
        view.mediaType = "print"
        view.navigationDelegate = self
        let window = NSWindow(contentRect: view.frame, styleMask: .borderless, backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        window.contentView = view
        defer { view.navigationDelegate = nil; window.contentView = nil; window.close() }
        try await withCheckedThrowingContinuation { loaded = $0; view.loadHTMLString(html, baseURL: nil) }
        _ = try await view.callAsyncJavaScript(Self.fit, arguments: ["width": width, "height": height, "own": paper.own], in: nil, contentWorld: .defaultClient)
        guard !over else { throw Problem(Self.failed) }

        let info = NSPrintInfo(dictionary: [.jobDisposition: NSPrintInfo.JobDisposition.save, .jobSavingURL: file, .headerAndFooter: false])
        info.paperSize = paper.size
        info.orientation = paper.size.width > paper.size.height ? .landscape : .portrait
        info.topMargin = paper.margin; info.bottomMargin = paper.margin; info.leftMargin = paper.margin; info.rightMargin = paper.margin
        info.isHorizontallyCentered = false; info.isVerticallyCentered = false
        let work = view.printOperation(with: info)
        work.showsPrintPanel = false; work.showsProgressPanel = false
        work.view?.frame = view.bounds
        let ok = await withCheckedContinuation { printed = $0; work.runModal(for: window, delegate: self, didRun: #selector(ran), contextInfo: nil) }
        guard ok, !over, FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) else { throw Problem(Self.failed) }
    }
    private static let failed = "The PDF couldn’t be made on this Mac."
    private var over = false
    private func giveUp() {
        over = true
        loaded?.resume(throwing: Problem(Self.failed)); loaded = nil
        printed?.resume(returning: false); printed = nil
    }
    /// WebKit prints on a thread of its own, and AppKit calls back from there.
    @objc private nonisolated func ran(_ operation: NSPrintOperation, _ ok: Bool, _ context: UnsafeMutableRawPointer?) { Task { @MainActor in printed?.resume(returning: ok); printed = nil } }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded?.resume(); loaded = nil }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { loaded?.resume(throwing: error); loaded = nil }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { loaded?.resume(throwing: error); loaded = nil }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { giveUp() }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy { action.request.url?.scheme == "about" ? .allow : .cancel }

    /// What WebKit prints otherwise than Chromium, evened out in the laid-out page. The report itself stays as it is, so the server's PDF does too.
    /// - It fits 675 pixels on the width where Chromium has 720, unless the page needs more.
    /// - Pictures that wait to be scrolled to stay blank.
    /// - It breaks pages through the middle of a line inside grids and flex boxes, whatever `break-inside` says. So those with one thing below the other become plain blocks with the same distances,
    ///   rows become grids of their own that stay whole, and everything small stays whole.
    /// - It doesn't know `break-after: avoid`. A heading that asks for it reserves the room of what follows it.
    private static let fit = """
        const pictures = [...document.images];
        for (const i of pictures) i.loading = 'eager';
        await Promise.all(pictures.map((i) => i.decode().catch(() => {})));
        await document.fonts.ready;
        const add = (css) => { const s = document.createElement('style'); s.textContent = css; document.head.append(s); };
        add(`@media print{html{min-width:${width}px}}`);
        if (own) return;
        const box = (e) => e.getBoundingClientRect(), px = (v) => parseFloat(v) || 0, plan = [];
        for (const e of document.querySelectorAll('body *')) {
          if (e.closest('svg')) continue;
          const s = getComputedStyle(e), b = box(e);
          if (!b.height) continue;
          if (/^H[1-6]$/.test(e.tagName) && s.breakAfter === 'avoid') {
            const seen = (all) => all.find((x) => box(x).height);
            let next = e.nextElementSibling;
            while (next && !box(next).height) next = next.nextElementSibling;
            // The first thing in it that isn't broken up.
            for (let in_ = next; in_ && box(next).height > height * 0.12 && !/^(LI|TR)$/.test(next.tagName) && getComputedStyle(next).breakInside !== 'avoid'; next = in_) { in_ = seen([...next.children]); if (!in_) break; }
            if (!next) continue;
            const room = Math.min(box(next).bottom - b.bottom, height * 0.7);
            if (room > 0) plan.push(() => { e.classList.add('mac-keep'); e.style.setProperty('--mac-room', `${Math.ceil(room)}px`); });
            continue;
          }
          // Text on a color of its own stays with all of it.
          if (e.tagName === 'P' && b.height < height * 0.2 && s.backgroundColor !== 'rgba(0, 0, 0, 0)') plan.push(() => { e.style.breakInside = 'avoid'; });
          if (!/grid|flex/.test(s.display) || s.position === 'absolute') continue;
          const rows = [], over = [...e.children].some((k) => getComputedStyle(k).position === 'absolute') || [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
          for (const x of [...e.children].map((k) => ({ k, r: box(k) })).filter(({ r }) => r.height).sort((x, y) => x.r.top - y.r.top)) {
            const last = rows.at(-1);
            if (last && x.r.top < last.end - 1) { last.all.push(x); last.end = Math.max(last.end, x.r.bottom); } else rows.push({ all: [x], top: x.r.top, end: x.r.bottom });
          }
          const whole = () => { e.style.breakInside = 'avoid'; };
          // One row, something small, or a drawing with things laid over each other.
          if (rows.length < 2 || over || b.height < height * 0.12) { if (b.height < height) plan.push(whole); continue; }
          if (s.breakInside === 'avoid' && b.height < height) continue;
          const left = b.left + px(s.borderLeftWidth) + px(s.paddingLeft), wide = b.right - px(s.borderRightWidth) - px(s.paddingRight) - left;
          if (rows.every((r) => r.all.length === 1)) plan.push(() => {
            e.style.display = 'flow-root';
            rows.forEach(({ all: [{ k, r }], top }, n) => {
              k.style.marginBottom = '0';
              k.style.setProperty('margin-top', n ? `${top - rows[n - 1].end}px` : '0', 'important');
              if (r.width < wide - 1) { k.style.boxSizing = 'border-box'; k.style.width = `${r.width}px`; k.style.marginLeft = `${r.left - left}px`; }
            });
          });
          else if (b.height < height * 0.5) plan.push(whole);
          else if (s.display === 'grid') plan.push(() => {
            const columns = s.gridTemplateColumns, gap = s.columnGap;
            e.style.display = 'flow-root';
            rows.forEach((row, n) => {
              const line = document.createElement('div');
              line.style.cssText = `display:grid;grid-template-columns:${columns};column-gap:${gap};break-inside:avoid;margin-top:${n ? row.top - rows[n - 1].end : 0}px`;
              row.all[0].k.before(line);
              line.append(...row.all.map((x) => x.k));
            });
          });
        }
        for (const change of plan) change();
        add('.mac-keep{break-inside:avoid}.mac-keep::after{content:"";display:block;height:var(--mac-room);margin-bottom:calc(-1 * var(--mac-room))}img,tr,li{break-inside:avoid}');
        """
}
