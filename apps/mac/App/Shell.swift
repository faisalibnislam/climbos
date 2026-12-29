import AppKit
import Observation
import UserNotifications
import WebKit

/// The window's page and everything it may ask of this Mac. The interface itself is the web app.
@MainActor @Observable
final class Shell: NSObject {
    enum State { case opening, ready, failed }
    private(set) var state = State.opening
    /// A report or a running test is on screen, so the Report menu has something to act on.
    private(set) var showsTest = false
    /// Whether the page has anywhere to go, for the Go menu.
    private(set) var canGoBack = false
    private(set) var canGoForward = false

    @ObservationIgnored let view: PageView
    @ObservationIgnored let player = Player()
    @ObservationIgnored private var session = Session()
    @ObservationIgnored private let choices = Choices()
    @ObservationIgnored private var watchers: [NSKeyValueObservation] = []
    @ObservationIgnored private var waking: (any NSObjectProtocol)?
    @ObservationIgnored private var signIn: SignInWindow?
    @ObservationIgnored private let google = GoogleSignIn()
    @ObservationIgnored private let connecting = ConnectWindow()
    @ObservationIgnored let listening = Listening()
    /// How many pages the window has loaded. Moving around inside the web app loads none.
    @ObservationIgnored private var pages = 0
    private static let home = Site.address.appending(path: "app")

    override init() {
        let c = WKWebViewConfiguration()
        // Nothing of the session is written to disk except the sign-in, which Session keeps in the keychain, and a few choices such as light or dark (see Choices).
        c.websiteDataStore = .nonPersistent()
        c.applicationNameForUserAgent = "climbOS-Mac/\(AboutView.version)"
        c.preferences.isElementFullscreenEnabled = false
        c.userContentController.addUserScript(WKUserScript(source: Self.setUp, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        choices.follow(c)
        view = PageView(frame: .zero, configuration: c)
        super.init()
        Printing.clear()
        c.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "climbos")
        c.userContentController.add(Drag(view: view), contentWorld: .defaultClient, name: "drag")
        c.userContentController.addUserScript(WKUserScript(source: Self.drag, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        view.navigationDelegate = self
        view.uiDelegate = self
        // An app window, not a browser: no swiping back, no link previews, no pinch zoom (the View menu zooms).
        view.allowsBackForwardNavigationGestures = false
        view.allowsLinkPreview = false
        view.allowsMagnification = false
        view.underPageBackgroundColor = Theme.shell
        view.setValue(false, forKey: "drawsBackground")  // the window's color shows until the page paints, so no white flash
        #if DEBUG
        view.isInspectable = true
        #endif
        watchers = [
            view.observe(\.canGoBack, options: [.initial, .new]) { [weak self] v, _ in MainActor.assumeIsolated { self?.canGoBack = v.canGoBack } },
            view.observe(\.canGoForward, options: [.initial, .new]) { [weak self] v, _ in MainActor.assumeIsolated { self?.canGoForward = v.canGoForward } },
            view.observe(\.url) { [weak self] v, _ in MainActor.assumeIsolated { self?.showsTest = v.url?.path().hasPrefix("/app/tests/") == true } }]
        listening.tell = { [weak self] id, p, what in self?.view.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('climbos-hear', { detail: { id, p, what } }))", arguments: ["id": id, "p": p, "what": what], in: nil, in: .page) }
        player.ended = { [weak self] in self?.announce($0, status: $1) }
        // A test that waited for this Mac goes on when it wakes. The page looks for one, as it does when it opens.
        waking = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.view.evaluateJavaScript("window.dispatchEvent(new Event('climbos-wake'))") }
        }
    }

    /// The web app leaves room for the window buttons.
    private static let setUp = "document.documentElement.dataset.mac = ''"
    /// The empty parts at the top of the page move the window, as a title bar would.
    private static let drag = """
        document.addEventListener('dragstart', e => { if (!e.target.closest?.('[draggable="true"]')) e.preventDefault(); }, true);
        document.addEventListener('mousedown', e => {
          if (e.button !== 0 || e.clientY > 52 || e.target.closest('a,button,input,select,textarea,label,[role],[tabindex],img')) return;
          webkit.messageHandlers.drag.postMessage(e.detail);
        }, true);
        """

    func open() {
        Task {
            await session.restore(to: view.configuration.websiteDataStore.httpCookieStore)
            await choices.restore(to: view.configuration.websiteDataStore.httpCookieStore)
            view.load(URLRequest(url: Self.home))
        }
    }
    func retry() { state = .opening; view.load(URLRequest(url: view.url.flatMap { Site.place($0) == .here ? $0 : nil } ?? Self.home)) }
    func back() { if view.canGoBack { view.goBack() } }
    func forward() { if view.canGoForward { view.goForward() } }
    func reload() { if state == .failed { retry() } else { view.reload() } }

    /// A menu item, carried out by the page.
    func command(_ name: String) { view.evaluateJavaScript("window.dispatchEvent(new CustomEvent('climbos', { detail: '\(name)' }))") }
    private func show(_ path: String) { view.callAsyncJavaScript("window.climbOS ? window.climbOS.open(path) : location.assign(path)", arguments: ["path": path], in: nil, in: .page) }

    // MARK: Tests on this Mac

    /// `play` and the sign-ins, as the page asks for them in apps/web/src/lib/mac.ts.
    private func answer(_ name: String, _ a: JSONValue) async throws -> Any {
        switch name {
        case "play":
            guard let gateway = a["gateway"]?.string.flatMap(URL.init(string:)), Site.isSafe(gateway), let test = a["test"] else { throw Problem("The test couldn’t be read.") }
            let signIn = a["signInHost"]?.string.map { SignIns.read($0) ?? "" }
            if signIn == "" { throw Problem("Sign in to the website on this Mac first.") }
            askToNotify()
            try await player.play(server: Site.address, gateway: gateway, test: test, signIn: signIn)
            return NSNull()
        case "signIn":
            guard let url = a["url"]?.string.flatMap(URL.init(string:)), ["http", "https"].contains(url.scheme), let host = a["host"]?.string else { throw Problem("That isn’t a web address.") }
            signIn?.close()
            let window = SignInWindow(url: url, host: host)
            signIn = window
            defer { if signIn === window { signIn = nil } }
            guard let saved = await window.run() else { return false }
            guard SignIns.write(host, saved) else { throw Problem("The sign-in couldn’t be kept in the keychain.") }
            return true
        case "signIns": return SignIns.hosts
        case "removeSignIn": SignIns.remove(a["host"]?.string ?? ""); return NSNull()
        case "info": return Self.info
        case "playing": return player.playing ?? NSNull()
        case "connect":
            guard let url = a["url"]?.string.flatMap(URL.init(string:)) else { throw Problem("That isn’t a web address.") }
            let from = pages
            guard let next = try await connecting.ask(url, in: view.window) else { return NSNull() }
            // The page that asked finishes it and stays, with whatever is typed in it. If it was reloaded or left meanwhile, nobody would hear the answer.
            if pages != from { view.load(URLRequest(url: next)); return NSNull() }
            return ConnectWindow.answer(next)
        case "hear": return try await listening.answer(a)
        case "copy":
            // A copy of a website goes to climbOS's own store, and nowhere that isn't encrypted.
            if let to = a["to"]?.string, URL(string: to).map(Site.isSafe) != true { throw Problem("The copy couldn’t be sent.") }
            return await player.copy(a).any
        case "print":
            guard let html = a["html"]?.string, !html.isEmpty, let name = a["name"]?.string else { throw Problem("There is nothing to print.") }
            return try await savePDF(html, name: name)
        case "connectChat":
            // 1.7.0 and older pages ask for Claude Desktop's usual file only.
            let all = ChatApps.targets(), id = a["target"]?.string, helper = Self.chatHelper
            guard let target = id.map({ id in all.first { $0.id == id } }) ?? (a["app"]?.string == "claude" ? all.first : nil) else { throw Problem("That chat app’s settings aren’t on this Mac.") }
            // Claude Code's CLI can take a few seconds; the window stays responsive.
            let done = try await Task.detached { try ChatApps.connect(target, helper: helper, claude: target.format == .claudeCode ? ChatApps.claudeCLI() : nil) }.value
            return ["path": target.file.path(percentEncoded: false), "backup": done.backup?.path(percentEncoded: false) ?? NSNull(), "label": target.label, "how": done.how,
                    "state": ChatApps.state(of: target, helper: helper).rawValue] as [String: Any]
        case "chatTargets":
            let helper = Self.chatHelper
            let list: JSONValue = await Task.detached {
                let running = ChatOpeners.runningClaude()
                return .array(ChatApps.targets().map { t in
                    let open = t.format == .claudeDesktop && t.dataFolder.map { running.contains($0.standardizedFileURL.path(percentEncoded: false)) } == true
                    return ["id": .string(t.id), "app": .string(t.app), "label": .string(t.label), "path": .string(t.file.path(percentEncoded: false)), "state": .string(ChatApps.state(of: t, helper: helper).rawValue),
                            "note": ChatApps.note(of: t).map(JSONValue.string) ?? .null, "snippet": .string(ChatApps.snippet(t.format, helper: helper)), "running": .bool(open)]
                })
            }.value
            return list.any
        case "chatStatus": return await chatStatus()
        case "chatOpeners":
            // The launchers of the Claude profiles that have climbOS come first; the page lets the person pick when there are several.
            let app = a["app"]?.string ?? "", helper = Self.chatHelper
            let list: JSONValue = await Task.detached {
                let all = ChatOpeners.list(app)
                let connected = ChatApps.targets().filter { ($0.app == app || (app == "Claude Code" && $0.app == "Claude Desktop")) && ChatApps.state(of: $0, helper: helper) == .connected }.compactMap(\.dataFolder)
                let best = Set(ChatOpeners.best(all, connected: connected).map(\.id))
                return .array(all.map { ["id": .string($0.id), "name": .string($0.name), "best": .bool(best.contains($0.id))] })
            }.value
            return list.any
        case "openChat":
            if let id = a["opener"]?.string { return await ChatOpeners.open(a["app"]?.string ?? "", id: id) ?? NSNull() }
            // 1.7.1 pages without a choice: the only opener, if there is just one.
            let all = ChatOpeners.list(a["app"]?.string ?? "")
            guard all.count == 1 else { return NSNull() }
            return await ChatOpeners.open(a["app"]?.string ?? "", id: all[0].id) ?? NSNull()
        case "checkChat": return await checkChat()
        default: throw Problem("This version of climbOS for Mac can’t do that. Check for updates.")
        }
    }

    /// The PDF first, and then where it goes, as with a file from the server. False when the person thinks better of it.
    private func savePDF(_ html: String, name: String) async throws -> Bool {
        let made = Printing.file()
        defer { try? FileManager.default.removeItem(at: made) }
        try await Printing.pdf(html, to: made)
        guard let url = await place(for: name) else { return false }
        do { try FileManager.default.moveItem(at: made, to: url) } catch { throw Problem("The PDF couldn’t be saved there. Choose another folder.") }
        return true
    }
    /// Asks where to save a file, and makes room for it there.
    private func place(for name: String) async -> URL? {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.canCreateDirectories = true
        guard let window = view.window, await panel.beginSheetModal(for: window) == .OK, let url = panel.url else { return nil }
        try? FileManager.default.removeItem(at: url)  // the panel has asked whether to replace it
        return url
    }

    // MARK: Chat apps

    /// What the page asks of this build. `pages` says its helper plays Page tests (a PDF, a picture or text drawn as a page),
    /// `emails` that it plays newsletter and cold email tests in an inbox, `ads` that it plays search ad tests on a results page,
    /// `social` that it plays social ad, social post, banner, profile and prototype tests,
    /// `docs` that it plays deck, proposal, one-pager, press release and job post tests,
    /// `more` that it plays email sequences, product emails, app listings, videos, AI answers, brand voices, support replies and translated pages, `screenReader` that it plays people who use a screen reader, `confirm` that it plays the second group that confirms a test's findings, `hear` that it listens to films and recordings, `print` that it makes the PDF of a report, `reads` that it plays what is met part by part (writing, video and sound, quick looks, ideas and shelves) and versions of it, `battle` that it plays a Competitor Battle, `fileBlanks` that it fills in the blanks of a Word file or a deck for each reader, `everyday` that it plays the types for jobs and everyday life (applications, CVs, portfolios, messages, speeches, fundraisers and invitations), `copies` that it saves a copy of a website and plays tests on one, `carriesOn` that it answers `playing`, says when this Mac wakes and has a name in `mac`. The web offers This Mac and chat apps for them only when the key is true, whatever the version says.
    static var info: [String: Any] { ["version": AboutView.version, "chatHelper": chatHelper, "pages": true, "emails": true, "ads": true, "social": true, "docs": true, "more": true, "screenReader": true, "confirm": true, "panels": true, "goMenu": true, "connect": true, "hear": true, "print": true, "reads": true, "battle": true, "everyday": true, "copies": true, "fileBlanks": true, "carriesOn": true, "mac": Player.mac()] }
    static var chatHelper: String { Bundle.main.bundleURL.appending(path: "Contents/Helpers/climbos-mcp").path(percentEncoded: false) }
    @ObservationIgnored private var lastSeen = Date.distantPast
    /// The last call from each chat app since climbOS opened, and how many of its calls are being answered now.
    private struct Call { var at: Date, tool: String, version: String?, open: Int, checked: Date? }
    @ObservationIgnored private var calls: [String: Call] = [:]

    /// What the page shows about chat apps on this Mac: who called and when, and what a test a chat app plays waits for.
    private func chatStatus() async -> [String: Any] {
        let apps = calls.sorted { $0.value.at > $1.value.at }.map { app, c in
            ["app": app, "at": (c.at.timeIntervalSince1970 * 1000).rounded(), "tool": c.tool, "version": c.version ?? NSNull(), "busy": c.open > 0,
             "checked": c.checked.map { ($0.timeIntervalSince1970 * 1000).rounded() } ?? NSNull()] as [String: Any]
        }
        let test = await player.status()
        return ["version": AboutView.version, "helper": Self.chatHelper, "apps": apps, "test": test?.any ?? NSNull(), "connected": await connectedChatApps()]
    }

    /// The chat apps that have climbOS in their settings on this Mac. Their files are read every ten seconds at most, since the page asks for this status all the time.
    private func connectedChatApps() async -> [String] {
        if let known = connected, Date.now.timeIntervalSince(known.at) < 10 { return known.apps }
        let helper = Self.chatHelper
        let apps = await Task.detached { ChatApps.targets().filter { ChatApps.state(of: $0, helper: helper) == .connected }.map(\.app) }.value
        let once = apps.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        connected = (.now, once)
        return once
    }
    @ObservationIgnored private var connected: (at: Date, apps: [String])?

    /// Proves what climbOS can prove by itself: the helper a chat app starts answers, and this copy of climbOS is the one that listens.
    private func checkChat() async -> [String: Any] {
        let helper = Self.chatHelper
        var out: [String: Any] = ["helper": helper]
        let hello = await Task.detached { ChatCheck.run(helper) }.value
        switch hello {
        case .success(let (version, tools)): out["helperOk"] = true; out["helperVersion"] = version; out["tools"] = tools
        case .failure(let problem): out["helperOk"] = false; out["problem"] = problem.localizedDescription
        }
        let ping = try? JSONEncoder().encode(["tool": "ping"] as JSONValue)
        let reply = try? await LocalSocket.ask(LocalSocket.path, ping ?? Data())
        let answer = reply.flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) }
        out["listening"] = answer != nil
        // 1.7.0 and older answer without saying which copy they are: that is another climbOS, never this one.
        if let answer { out["otherApp"] = answer["app"]?.string.map { $0 == Bundle.main.bundlePath ? NSNull() : $0 as Any } ?? "an older copy of climbOS" } else { out["otherApp"] = NSNull() }
        return out
    }

    func listenForChatApps() {
        do {
            try LocalSocket.listen(LocalSocket.path) { [weak self] request in
                let m = (try? JSONDecoder().decode(JSONValue.self, from: request)) ?? .null
                let reply = await self?.counted(app: m["app"]?.string ?? "Chat app", tool: m["tool"]?.string ?? "", version: m["version"]?.string, m["arguments"] ?? [:])
                return (try? JSONEncoder().encode(reply ?? .null)) ?? Data()
            }
        } catch { NSLog("Chat apps can't connect: %@", error.localizedDescription) }
    }
    /// Notes each call a chat app makes, so the page can say it is connected and what it is doing.
    private func counted(app: String, tool: String, version: String?, _ arguments: JSONValue) async -> JSONValue {
        guard tool != "ping", !tool.hasPrefix("debug.") else { return await chatCall(app: app, tool: tool, arguments) }
        calls[app] = Call(at: .now, tool: tool, version: version, open: (calls[app]?.open ?? 0) + 1, checked: tool == "check_connection" ? .now : calls[app]?.checked)
        defer { calls[app]?.open -= 1; calls[app]?.at = .now }
        return await chatCall(app: app, tool: tool, arguments)
    }
    private func chatCall(app: String, tool: String, _ arguments: JSONValue) async -> JSONValue {
        #if DEBUG
        if !Site.isLive, let r = await debugCall(tool, arguments) { return r }
        #endif
        if tool != "ping", Date.now.timeIntervalSince(lastSeen) > 60 {
            lastSeen = .now
            _ = try? await view.callAsyncJavaScript("window.climbOS?.chatSeen?.(app)", arguments: ["app": app], in: nil, contentWorld: .page)
        }
        switch tool {
        case "ping": return ["content": [["type": "text", "text": "ready"]], "isError": false, "app": .string(Bundle.main.bundlePath)]
        case "check_connection":
            do {
                for _ in 0..<60 where state == .opening { try await Task.sleep(for: .milliseconds(250)) }
                let js = """
                    for (let i = 0; i < 60 && !window.climbOS && location.pathname.startsWith('/app'); i++) await new Promise(r => setTimeout(r, 250));
                    return window.climbOS?.chatCheck ? await window.climbOS.chatCheck(app) : { text: 'climbOS is open on this Mac but not signed in. Open climbOS and sign in, then check again.', isError: true }
                    """
                let r = try await view.callAsyncJavaScript(js, arguments: ["app": app], in: nil, contentWorld: .page) as? [String: Any] ?? [:]
                let busy = player.test.map { $0.isChat ? " A test of \($0.host) is running and waits for you: call next_job to play it." : " climbOS is busy with a test of \($0.host)." } ?? ""
                return MCPServer.result("\(r["text"] as? String ?? "climbOS had a problem. Try again.")\(busy) (climbOS \(AboutView.version) on this Mac.)", isError: r["isError"] as? Bool ?? false)
            } catch { return MCPServer.result(error.localizedDescription, isError: true) }
        case "next_job", "submit_job":
            // A test in progress comes first: its questions come from the helper.
            if tool == "next_job", let test = player.test { return test.isChat ? await player.chat("next", [:], from: app, fresh: true) : MCPServer.result("climbOS is busy with another test. Wait for it to finish.", isError: true) }
            do {
                for _ in 0..<60 where state == .opening { try await Task.sleep(for: .milliseconds(250)) }
                let js = """
                    for (let i = 0; i < 60 && !window.climbOS && location.pathname.startsWith('/app'); i++) await new Promise(r => setTimeout(r, 250));
                    return window.climbOS?.chatTool ? await window.climbOS.chatTool(app, tool, args) : { text: 'Sign in to climbOS first. Open climbOS on this Mac and sign in, then try again.', isError: true }
                    """
                let r = try await view.callAsyncJavaScript(js, arguments: ["app": app, "tool": tool, "args": arguments.any], in: nil, contentWorld: .page) as? [String: Any] ?? [:]
                if r["played"] is String { return await player.chat("next", [:], from: app, fresh: true) }
                let images = (r["images"] as? [String] ?? []).compactMap { Data(base64Encoded: $0) }
                return MCPServer.result(r["text"] as? String ?? "climbOS had a problem. Try again.", images: images, isError: r["isError"] as? Bool ?? false)
            } catch { return MCPServer.result(error.localizedDescription, isError: true) }
        case "start_test":
            if let test = player.test { return MCPServer.result(test.isChat ? "A test is already running. Call next to go on with it." : "climbOS is busy with another test. Wait for it to finish.", isError: true) }
            do {
                for _ in 0..<60 where state == .opening { try await Task.sleep(for: .milliseconds(250)) }
                // Just after opening, the page may be there before its scripts are.
                let js = """
                    for (let i = 0; i < 60 && !window.climbOS && location.pathname.startsWith('/app'); i++) await new Promise(r => setTimeout(r, 250));
                    return window.climbOS ? await window.climbOS.startForChat(app, args) : { problem: null }
                    """
                let r = try await view.callAsyncJavaScript(js, arguments: ["app": app, "args": arguments.any], in: nil, contentWorld: .page) as? [String: Any]
                if r?["uuid"] is String { return await player.chat(tool, arguments, from: app, fresh: true) }
                throw Problem(r?["problem"] as? String ?? "Sign in to climbOS first. Open climbOS on this Mac and sign in, then try again.")
            } catch { return MCPServer.result(error.localizedDescription, isError: true) }
        default: return await player.chat(tool, arguments, from: app)
        }
    }

    #if DEBUG
    /// Lets a script check a development build that uses a server on this Mac: Scripts/drive.py.
    private func debugCall(_ tool: String, _ a: JSONValue) async -> JSONValue? {
        switch tool {
        case "debug.js":
            do {
                let r = try await view.callAsyncJavaScript(a["code"]?.string ?? "", arguments: [:], in: nil, contentWorld: .page)
                return ["value": JSONValue(any: r ?? NSNull())]
            } catch { return ["error": .string((error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription)] }
        case "debug.menu": command(a["name"]?.string ?? ""); return .null
        case "debug.signInDone": signIn?.save(); return .null
        case "debug.picture":
            guard let image = try? await view.takeSnapshot(configuration: nil), let tiff = image.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { return ["error": "no picture"] }
            try? png.write(to: URL(filePath: a["path"]?.string ?? ""))
            return .null
        default: return nil
        }
    }
    #endif

    // MARK: Notices

    private func askToNotify() { UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in } }
    private func announce(_ test: Player.Test, status: String) {
        guard !NSApp.isActive, let text = ["finished": "The report is ready.", "failed": "The test didn’t finish.", "interrupted": "The test stopped before the report was written."][status] else { return }
        let c = UNMutableNotificationContent()
        // One without a name comes as “your song”, which starts a notice with a capital.
        c.title = test.host.hasPrefix("your ") ? "Y" + test.host.dropFirst() : test.host; c.body = text; c.sound = .default; c.userInfo = ["path": "/app/tests/\(test.uuid)"]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: test.uuid, content: c, trigger: nil))
    }
}

struct Problem: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

extension Shell: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard let path = response.notification.request.content.userInfo["path"] as? String else { return }
        await show(path)
    }
}

extension Shell: WKScriptMessageHandlerWithReply {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        let origin = message.frameInfo.securityOrigin, base = Site.address
        guard message.frameInfo.isMainFrame, origin.protocol == base.scheme, origin.host == base.host(), origin.port == base.port ?? 0,
              let body = message.body as? [String: Any], let name = body["name"] as? String else { return (nil, "Not allowed.") }
        do { return (try await answer(name, JSONValue(any: body["args"] ?? [:])), nil) } catch { return (nil, error.localizedDescription) }
    }
}

extension Shell: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        if action.shouldPerformDownload { return .download }
        guard action.targetFrame?.isMainFrame != false, let url = action.request.url else { return .allow }
        switch Site.place(url) {
        case .here: return .allow
        case .signIn: view.load(URLRequest(url: Site.address.appending(path: "sign-in")))
        case .google:
            let next = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "next" }?.value ?? "/app"
            google.start(next: next, in: view.window) { [weak self] page in self?.view.load(URLRequest(url: page)) }
        case .browser: NSWorkspace.shared.open(url)
        case .nowhere: if url.scheme == "about" || url.scheme == "blob" { return .allow }
        }
        return .cancel
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy { response.canShowMIMEType ? .allow : .download }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { pages += 1; listening.stop() }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { state = .ready }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { failed(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { failed(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
    private func failed(_ error: any Error) {
        let e = error as NSError
        if e.domain == NSURLErrorDomain, e.code == NSURLErrorCancelled { return }
        if e.domain == "WebKitErrorDomain", e.code == 102 { if state == .opening, view.url != nil { state = .ready }; return }  // opened in the browser, or became a download
        state = .failed
    }
}

extension Shell: WKUIDelegate {
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, ["http", "https", "mailto"].contains(url.scheme) { NSWorkspace.shared.open(url) }
        return nil
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        guard let window = view.window, await panel.beginSheetModal(for: window) == .OK else { return nil }
        return panel.urls
    }
}

extension Shell: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        await place(for: suggestedFilename)
    }
}

/// The page, with a context menu that has only what makes sense in an app.
final class PageView: WKWebView {
    fileprivate var lastClick: NSEvent?
    override func mouseDown(with event: NSEvent) { lastClick = event; super.mouseDown(with: event) }
    /// Only what text needs: copy, paste, look up and spelling. No Reload, Back, Open Link or Inspect Element (that stays in debug builds).
    private static let kept: Set<String> = {
        var k: Set<String> = ["Copy", "Cut", "Paste", "PasteAsPlainText", "SelectAll", "LookUp", "Translate", "CopyLink", "CopyImage", "SpellingMenu", "SpellingGuess", "IgnoreSpelling", "LearnSpelling", "NoGuessesFound"]
        #if DEBUG
        k.insert("InspectElement")
        #endif
        return k
    }()
    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        menu.items.removeAll { item in
            guard !item.isSeparatorItem else { return false }
            let id = item.identifier?.rawValue ?? ""
            return !Self.kept.contains(id.replacingOccurrences(of: "WKMenuItemIdentifier", with: "")) && !(id.isEmpty && item.action == #selector(NSText.copy(_:)))
        }
        // No separator at either end or twice in a row.
        while menu.items.first?.isSeparatorItem == true { menu.removeItem(at: 0) }
        while menu.items.last?.isSeparatorItem == true { menu.removeItem(at: menu.items.count - 1) }
        for i in stride(from: menu.items.count - 1, to: 0, by: -1) where menu.items[i].isSeparatorItem && menu.items[i - 1].isSeparatorItem { menu.removeItem(at: i) }
        super.willOpenMenu(menu, with: event)
    }
    /// Pinch and smart zoom stay off: the View menu sets the size.
    override func magnify(with event: NSEvent) {}
    override func smartMagnify(with event: NSEvent) {}
}

private final class Drag: NSObject, WKScriptMessageHandler {
    weak var view: PageView?
    init(view: PageView) { self.view = view }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let window = view?.window else { return }
        if message.body as? Int == 2 {
            switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") { case "None": break; case "Minimize": window.performMiniaturize(nil); default: window.performZoom(nil) }
        } else if NSEvent.pressedMouseButtons & 1 == 1, let click = view?.lastClick { window.performDrag(with: click) }
    }
}
