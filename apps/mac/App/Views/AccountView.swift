import AppKit
import ClimbOSKit
import CoreImage.CIFilterBuiltins
import SwiftUI
import UniformTypeIdentifiers

/// Signing in to climbOS: an emailed code, then a code from an authenticator app.
struct AccountSignIn: View {
    enum Page { case email, code, setup, second, recovery }
    @Environment(AppModel.self) private var model
    @State var page = Page.email
    @State var email = ""
    @State private var code = ""
    @State private var name = ""
    @State var needsName = false
    @State var secret: Account.Secret?
    @State private var showsKey = false
    @State var codes: [String] = []
    @State private var hasSaved = false
    @State private var usesRecovery = false
    @State private var sentAgain = false
    @State private var error: String?
    @State private var work: Task<Void, Never>?

    private var words: (title: String, detail: String) {
        switch page {
        case .email: ("Sign in to climbOS", "We’ll email you a code. If you’re new, this makes your account too.")
        case .code: ("Check your email", "Type the code we sent to \(email).")
        case .setup: ("Add an authenticator app", "Scan this with an app such as Apple Passwords, 1Password or Google Authenticator. You’ll need its code each time you sign in.")
        case .second: usesRecovery ? ("Use a recovery code", "Each code works once.") : ("Enter your second code", "Open your authenticator app and type the code for climbOS.")
        case .recovery: ("Save your recovery codes", "If you lose your phone, these are the only way back in. We won’t show them again.")
        }
    }
    private var isReady: Bool {
        guard work == nil else { return false }
        return switch page {
        case .email: email.contains("@")
        case .code: code.count == 6
        case .setup: code.count == 6 && secret != nil && (!needsName || !name.trimmingCharacters(in: .whitespaces).isEmpty)
        case .second: code.count >= (usesRecovery ? 8 : 6)
        case .recovery: hasSaved
        }
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 28) {
                Image("Logo").resizable().scaledToFit().frame(height: 26).accessibilityLabel("climbOS")
                VStack(alignment: .leading, spacing: 20) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(words.title).font(.pageTitle).foregroundStyle(Theme.fg).accessibilityAddTraits(.isHeader)
                        Text(words.detail).font(.bodyText).foregroundStyle(Theme.fg2)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    if page == .email, let notice = model.account.notice { Notice(text: notice) }
                    fields.disabled(work != nil)
                    if let error { Notice(text: error) }
                    if sentAgain, page == .code, error == nil { Text("Sent again. Only the newest code works.").font(.meta).foregroundStyle(Theme.sage) }
                    if work != nil { ProgressView().progressViewStyle(.linear).accessibilityLabel("Working") }
                    Button(action: submit) { Text(button).frame(maxWidth: .infinity) }
                        .buttonStyle(.climb(.primary, .large)).keyboardShortcut(.defaultAction).disabled(!isReady).accessibilityIdentifier("account.continue")
                    links.font(.ui)
                }
                .padding(28).card(Radius.panel)
            }
            .frame(width: 420)
            .padding(.vertical, 64)
            .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.center, for: .alignment)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var button: String {
        switch page {
        case .email: work == nil ? "Email me a code" : "Sending…"
        case .code: work == nil ? "Continue" : "Checking…"
        case .setup: work == nil ? "Turn on and continue" : "Checking…"
        case .second: work == nil ? "Sign in" : "Checking…"
        case .recovery: work == nil ? "Open climbOS" : "Opening…"
        }
    }

    @ViewBuilder private var fields: some View {
        switch page {
        case .email:
            ClimbField(label: "Email", text: $email, prompt: "you@example.com", height: 40, identifier: "account.email", focusOnAppear: true).textContentType(.username)
        case .code: CodeField(label: "Code from your email", code: $code, done: submit)
        case .setup:
            VStack(spacing: 12) {
                if let secret {
                    if let image = Self.qr(secret.uri) {
                        Image(nsImage: image).interpolation(.none).resizable().frame(width: 164, height: 164).padding(8)
                            .background(.white, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous)).overlay { RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(Theme.line2) }
                            .accessibilityLabel("QR code for your authenticator app")
                    }
                    if showsKey {
                        Text(Self.spaced(secret.secret)).font(.system(size: 13, design: .monospaced)).foregroundStyle(Theme.fg).multilineTextAlignment(.center).textSelection(.enabled)
                        CopyButton(title: "Copy key", text: secret.secret)
                    } else { Button("Can’t scan it? Type a key instead") { showsKey = true }.buttonStyle(.climbLink).font(.ui) }
                } else if error == nil { ProgressView().controlSize(.small).frame(height: 180) }
            }
            .frame(maxWidth: .infinity)
            .task { if secret == nil { prepareSetup() } }
            if needsName { labelled("Your name") { ClimbField(label: "Your name", text: $name, height: 40, identifier: "account.name", focusOnAppear: true).textContentType(.name) } }
            labelled("Code from the app") { CodeField(label: "Code from the app", code: $code, focuses: !needsName, done: submit) }
        case .second:
            if usesRecovery { ClimbField(label: "Recovery code", text: $code, height: 44, identifier: "account.recovery", focusOnAppear: true).onSubmit(submit) }
            else { CodeField(label: "Code from your authenticator app", code: $code, done: submit) }
        case .recovery:
            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) { ForEach(codes, id: \.self) { Text($0).font(.system(size: 13, design: .monospaced)) } }
                .textSelection(.enabled).padding(16).card(Radius.card, fill: Theme.surface2)
            HStack(spacing: 8) { CopyButton(title: "Copy codes", text: codes.joined(separator: "\n")); Button("Save as file…", action: saveCodes).buttonStyle(.climbSecondary) }
            Toggle("I’ve saved these codes", isOn: $hasSaved).toggleStyle(.checkbox).font(.ui)
        }
    }
    private func labelled<V: View>(_ title: String, @ViewBuilder _ field: () -> V) -> some View {
        VStack(alignment: .leading, spacing: 6) { Text(title).font(.uiMedium).foregroundStyle(Theme.fg); field() }
    }

    @ViewBuilder private var links: some View {
        switch page {
        case .email:
            HStack(spacing: 4) {
                Text("By continuing you agree to the").foregroundStyle(Theme.fg2)
                Button("terms") { model.openAccountPage("terms") }.buttonStyle(.climbLink)
                Text("and").foregroundStyle(Theme.fg2)
                Button("privacy policy") { model.openAccountPage("privacy") }.buttonStyle(.climbLink)
            }
            .font(.meta).frame(maxWidth: .infinity)
        case .code:
            HStack {
                Button("Use another address") { go(.email) }
                Spacer()
                Button("Send it again") { run { try await model.account.sendCode(to: email); code = ""; sentAgain = true } }
            }
            .buttonStyle(.climbLink).disabled(work != nil)
        case .setup, .second:
            HStack {
                if page == .second { Button(usesRecovery ? "Use your authenticator app" : "Use a recovery code") { usesRecovery.toggle(); code = ""; error = nil }; Spacer() }
                Button("Use another address") { run { await model.account.startOver(); secret = nil; go(.email) } }
            }
            .buttonStyle(.climbLink).frame(maxWidth: .infinity).disabled(work != nil)
        case .recovery: EmptyView()
        }
    }

    private func go(_ p: Page) { page = p; code = ""; error = nil; sentAgain = false; usesRecovery = false }
    private func run(_ action: @escaping () async throws -> Void) {
        guard work == nil else { return }
        error = nil
        work = Task {
            do { try await action() } catch {
                self.error = error.localizedDescription
                if error is Account.Wrong { code = "" }
            }
            work = nil
        }
    }
    private func prepareSetup() { run { needsName = try await model.account.needsName(); secret = try await model.account.beginSetup() } }
    private func submit() {
        guard isReady else { return }
        let account = model.account
        switch page {
        case .email: run { email = email.trimmingCharacters(in: .whitespaces); try await account.sendCode(to: email); go(.code) }
        case .code: run {
            switch try await account.checkEmail(email, code: code) { case .setup: go(.setup); case .second: go(.second); case .code, .done: break }
        }
        case .setup: run { codes = try await account.confirmSetup(code: code, name: needsName ? name : nil); go(.recovery) }
        case .second: run { try await account.checkSecond(code) }
        case .recovery: run { try await account.enter() }
        }
    }
    private func saveCodes() {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.plainText]
        panel.nameFieldStringValue = "climbOS recovery codes"
        let text = "climbOS recovery codes\nEach one works once.\n\n\(codes.joined(separator: "\n"))\n"
        panel.begin { r in
            guard r == .OK, let url = panel.url else { return }
            do { try Data(text.utf8).write(to: url, options: .atomic) } catch { self.error = "The codes couldn’t be saved: \(error.localizedDescription)" }
        }
    }

    static func spaced(_ s: String) -> String { stride(from: 0, to: s.count, by: 4).map { String(s.dropFirst($0).prefix(4)) }.joined(separator: " ") }
    static func qr(_ text: String) -> NSImage? {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(text.utf8)
        f.correctionLevel = "M"
        guard let out = f.outputImage, let image = CIContext().createCGImage(out, from: out.extent) else { return nil }
        return NSImage(cgImage: image, size: out.extent.size)
    }
}

/// Six digits in one field, sent as soon as they are all there.
private struct CodeField: View {
    let label: String
    @Binding var code: String
    var focuses = true
    let done: () -> Void
    var body: some View {
        ClimbField(label: label, text: $code, prompt: "000000", height: 44, identifier: "account.code", focusOnAppear: focuses)
            .textContentType(.oneTimeCode)
            .multilineTextAlignment(.center)
            .onChange(of: code) { old, new in
                let digits = String(new.filter { $0.isASCII && $0.isNumber }.prefix(6))
                if digits != new { code = digits } else if digits.count == 6, old.count < 6 { done() }
            }
    }
}

struct CopyButton: View {
    let title: String
    let text: String
    var kind = ClimbButtonStyle.Kind.secondary
    @State private var copied = false
    var body: some View {
        Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            copied = true
        } label: { IconLabel(copied ? "Copied" : title, copied ? .check : .copy, size: 12) }
        .buttonStyle(.climb(kind))
        .onChange(of: text) { copied = false }
        .task(id: copied) { if copied { try? await Task.sleep(for: .seconds(2)); copied = false } }
    }
}

/// Signed in, but in no team: the last one was deleted, or its owner removed this person.
struct NoTeamView: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        VStack(spacing: 0) {
            EmptyState(icon: .users, title: "You aren’t in a team", message: "Reports and credit belong to a team. Make one on climbos.app, or accept an invitation.") {
                Button("Sign out") { Task { await model.account.signOut() } }.buttonStyle(.climbSecondary)
                Button("Open climbos.app") { model.openAccountPage("app") }.buttonStyle(.climbPrimary)
            }
            Invitations().frame(width: 460)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Teams that asked this person to join.
struct Invitations: View {
    @Environment(AppModel.self) private var model
    @State private var answering: String?
    var body: some View {
        let invites = model.account.person?.invites ?? []
        if !invites.isEmpty {
            FormCard(title: invites.count == 1 ? "Invitation" : "Invitations") {
                ForEach(invites) { i in
                    FormRow(title: i.team) {
                        Button("Decline") { answer(i, false) }.buttonStyle(.climbSecondary)
                        Button(answering == i.id ? "Joining…" : "Join") { answer(i, true) }.buttonStyle(.climbPrimary)
                    }
                    .disabled(answering != nil || model.accountIsBusy != nil)
                }
            }
        }
    }
    private func answer(_ i: Person.Invite, _ accept: Bool) {
        answering = i.id
        Task {
            do { try await model.account.answer(i, accept: accept) } catch { model.problem = error.localizedDescription }
            answering = nil
        }
    }
}

/// A link to a finished report for people without an account.
struct ShareSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let run: Run
    @State private var link: URL?
    @State private var isBusy = true
    @State private var error: String?

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Share this report")
            VStack(alignment: .leading, spacing: 16) {
                Toggle(isOn: Binding(get: { link != nil }, set: set)) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Anyone with the link").font(.ui).foregroundStyle(Theme.fg)
                        Text("They see the report, without its cost or your team.").font(.meta).foregroundStyle(Theme.fg2)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .toggleStyle(.switch).controlSize(.small).disabled(isBusy)
                if let link {
                    HStack(spacing: 8) {
                        Text(link.absoluteString).font(.ui).foregroundStyle(Theme.fg).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                            .padding(.horizontal, 12).frame(maxWidth: .infinity, alignment: .leading).frame(height: Metrics.control).card(Radius.control, fill: Theme.surface2)
                        CopyButton(title: "Copy link", text: link.absoluteString, kind: .primary)
                    }
                }
                if isBusy { ProgressView().progressViewStyle(.linear) }
                if let error { Notice(text: error) }
                HStack(spacing: 4) {
                    Text(model.account.team?.branding.flatMap { $0.on ? "The page carries the \($0.company) branding." : nil } ?? "You can put your own logo and address on shared reports.").foregroundStyle(Theme.fg2)
                    Button("Branding") { model.openAccountPage("app/settings/branding") }.buttonStyle(.climbLink)
                }
                .font(.meta)
            }
            .padding(Metrics.gutter)
            SheetFooter { Button("Done") { dismiss() }.buttonStyle(.climbPrimary).keyboardShortcut(.defaultAction) }
        }
        .frame(width: 500).background(Theme.surface).tint(Theme.leaf)
        .task { await work { link = try await model.sync?.shareLink(run.id) } }
    }
    private func set(_ on: Bool) {
        Task { await work { if on { link = try await model.sync?.share(run.id) } else { try await model.sync?.unshare(run.id); link = nil } } }
    }
    private func work(_ action: () async throws -> Void) async {
        isBusy = true; error = nil
        do { try await action() } catch is CancellationError {} catch { self.error = error.localizedDescription }
        isBusy = false
    }
}
