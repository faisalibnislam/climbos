import Foundation
import Testing
@testable import WebGradeKit

/// Opt-in, because it needs the internet: WEBGRADE_REAL_SITE=https://example.com swift test --filter RealSiteTests
/// Reads a few pages of a real website. No Claude, no clicks.
@MainActor @Suite struct RealSiteTests {
    @Test(.enabled(if: ProcessInfo.processInfo.environment["WEBGRADE_REAL_SITE"] != nil))
    func auditsARealSite() async throws {
        let url = try #require(URL(string: ProcessInfo.processInfo.environment["WEBGRADE_REAL_SITE"]!))
        let result = try await TechnicalAudit(url: url, signedIn: false, signIn: nil, maxPages: 4).run { _ in }
        #expect(!result.audit.pages.isEmpty)
        #expect(result.audit.pages.contains { $0.text.count > 100 })
        for c in result.audit.checks { print("CHECK", c.area.title, "|", c.title, "|", c.result, "|", c.detail) }
        for p in result.audit.pages { print("PAGE", p.url, p.text.count, p.loadSeconds) }
        if let out = ProcessInfo.processInfo.environment["WEBGRADE_OUT"] {
            try result.homeDesktop.write(to: URL(filePath: out + "/real-desktop.jpg")); try result.homePhone.write(to: URL(filePath: out + "/real-phone.jpg"))
        }
    }
}
