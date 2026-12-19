import SwiftUI

/// The first thing a new person sees, and what Help > Welcome to climbOS brings back.
struct WelcomeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openSettings) private var openSettings

    private let points: [(icon: IconName, title: String, detail: String)] = [
        (.users, "Fifty visitors, no instructions", "Each one decides where to click, what to read and when to leave."),
        (.hand, "Nothing is submitted", "Visitors can fill in forms. climbOS stops them before they send, buy or sign up."),
        (.circleDollar, "You pay Anthropic directly", "Claude plays the visitors on your API key. You see an estimate first, and a test pauses at your limit."),
        (.image, "Screenshots go to Anthropic", "Claude sees the pages that visitors see. Reports are stored on this Mac."),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Image("Logo").resizable().scaledToFit().frame(height: 26).accessibilityLabel("climbOS")
            Text("See your website through other people’s eyes").font(.pageTitle).foregroundStyle(Theme.fg).lineLimit(2).fixedSize(horizontal: false, vertical: true).padding(.top, 24)
            Text("Enter a website. Simulated visitors of different ages, countries and abilities look around it, and you get a graded report.")
                .font(.bodyText).foregroundStyle(Theme.fg2).fixedSize(horizontal: false, vertical: true).padding(.top, 6)
            VStack(alignment: .leading, spacing: 16) {
                ForEach(points, id: \.title) { p in
                    HStack(alignment: .top, spacing: 12) {
                        Icon(p.icon).foregroundStyle(Theme.sage).frame(width: 32, height: 32).background(Theme.limeSoft, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(p.title).font(.uiStrong).foregroundStyle(Theme.fg)
                            Text(p.detail).font(.ui).foregroundStyle(Theme.fg2).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.vertical, 24)
            Text("Start with ten visitors. Treat what they find as problems to check, and ask real people before big decisions.")
                .font(.meta).foregroundStyle(Theme.fg2).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Spacer()
                if model.hasKey {
                    Button("Start") { dismiss() }.buttonStyle(.climbPrimary).keyboardShortcut(.defaultAction)
                } else {
                    Button("Later") { dismiss() }.buttonStyle(.climbSecondary).keyboardShortcut(.cancelAction)
                    Button("Add API key") { dismiss(); openSettings() }.buttonStyle(.climbPrimary).keyboardShortcut(.defaultAction)
                }
            }
            .padding(.top, 24)
        }
        .padding(32)
        .frame(width: 520)
        .background(Theme.surface)
    }
}

struct AboutView: View {
    static var version: String { Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "" }
    private var copyright: String { Bundle.main.infoDictionary?["NSHumanReadableCopyright"] as? String ?? "" }

    var body: some View {
        VStack(spacing: 0) {
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 96, height: 96).accessibilityHidden(true)
            Image("Logo").resizable().scaledToFit().frame(height: 22).padding(.top, 12).accessibilityLabel("climbOS")
            Text("Version \(Self.version)").font(.ui).foregroundStyle(Theme.fg2).padding(.top, 8).textSelection(.enabled)
            HStack(spacing: 8) {
                Button("Website") { NSWorkspace.shared.open(URL(string: "https://climbos.app")!) }
                Button("Licenses") { if let url = Bundle.main.url(forResource: "LICENSES", withExtension: "md") { NSWorkspace.shared.open(url) } }
            }
            .buttonStyle(.climbSecondary)
            .padding(.top, 20)
            Text(copyright).font(.captionText).foregroundStyle(Theme.fg2).padding(.top, 20)
        }
        .padding(.horizontal, 40).padding(.top, 36).padding(.bottom, 24)
        .frame(width: 380)
        .background(Theme.surface)
        .ignoresSafeArea()
    }
}
