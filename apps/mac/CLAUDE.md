# WebGrade

Read the Macloving rules in `../CLAUDE.md` first. Slug `webgrade`, bundle ID `com.macloving.webgrade`, macOS 26+, sandboxed.

## Layout

- `Packages/WebGradeKit`: the engine, no interface. `RunEngine` runs a test; `VisitorAgent` and `VisitorPrompt` are one visitor; `BrowserSession` and `PageScript` are the invisible browser; `TechnicalAudit`, `Analyst` (Claude writes findings), `Scoring`, `RunStore`, `ReportHTML`.
- `App`: SwiftUI. `AppModel` holds state; `Views/WindowChrome.swift` holds the shared window pieces and metrics.
- `Helper`: `webgrade-mcp`, the MCP server that ChatGPT and Claude Desktop start (stdio). It lives in `Contents/Helpers`, passes calls to the app over a socket in the app group `7K32QQ2FX8.com.macloving.webgrade`, and opens WebGrade only for `start_test`. `ChatBrain` stands in for `ClaudeClient` (both are a `Brain`); `App/Models/ChatApps.swift` joins them.
- `project.yml` is the project. Run `xcodegen generate` after adding files; the `.xcodeproj` is not committed.
- `Scripts/generate_icon.swift` draws the icon.

## Decisions (owner, December 2026)

- Visitors may fill in forms but never submit, pay, sign up or change a signed-in account. `PageScript` and `BrowserSession` enforce this in code. Don't weaken it.
- Gender and income are never in a visitor's prompt; they are for grouping only. Behavior traits lead.
- Patience is counted in code, not left to Claude.
- Groups of one or two visitors are marked as small. The report says simulated visitors don't predict sales.
- Spending limit: pause and ask, never overrun silently or stop without asking.
- No Macloving sign-in for now. Decide access before a release.
- Chat apps play visitors on the person's own plan, one at a time, at most 10 and never signed in to the website. The same safety rules apply. WebGrade doesn't use a Claude plan login itself: Anthropic requires an API key for that.
- The API key lives in the keychain and goes only to api.anthropic.com.

## Testing

- `swift test` in the package, `Scripts/xc.sh test` for the app. Neither shows a window. `Scripts/snapshots.sh` for pictures.
- Glass controls draw with wrong text colors in offscreen pictures. Check those on screen.
- The API is tested against a local stand-in (`FakeClaude`), so a live run still needs a real key.

## Before the first release

- Try the MCP server in Claude Desktop itself. It was tried with ChatGPT's command-line tool on 2026-12-19, not in either app's window.
- Owner reviews the onboarding pictures (light and dark).
- Choose direct download or App Store. The Sparkle key exists (keychain account `webgrade`, public half in Info.plist); ask Macloving Main to back it up before the first release. Never change it after that.
- Version 1.0.0 is in `Config/Version.xcconfig`.
