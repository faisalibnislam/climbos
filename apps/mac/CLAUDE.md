# climbOS

A Mac app that tests websites with simulated visitors. By Space Cherries LLC; it belongs to neither Macloving nor Airly Studio. Bundle ID `app.climbos.climbOS`, macOS 26+, Apple silicon, sandboxed. Until 2026-12-19 it was called WebGrade and lived in its own repository; its history is in this one.

## Layout

- `Packages/ClimbOSKit`: the engine, no interface. `RunEngine` runs a test; `VisitorAgent` and `VisitorPrompt` are one visitor; `BrowserSession` and `PageScript` are the invisible browser; `TechnicalAudit`, `Analyst` (Claude writes findings), `Scoring`, `RunStore`, `Faces`. `ReportHTML` runs `Resources/report.js`, which comes from `packages/engine`: after a change there run `pnpm --filter @climbos/engine run bundle`.
- `App`: SwiftUI. `AppModel` holds state; `Design` holds the climbOS look: `Theme` (colors, type, metrics), `Controls` (buttons, fields, cards) and `IconName`. Use these instead of SF Symbols or default styles.
- `Helper`: `climbos-mcp`, the MCP server that ChatGPT and Claude Desktop start (stdio). It lives in `Contents/Helpers`, passes calls to the app over a socket in the app group `7K32QQ2FX8.app.climbos.climbOS`, and opens climbOS only for `start_test`. `ChatBrain` stands in for `ClaudeClient` (both are a `Brain`); `App/Models/ChatApps.swift` joins them.
- `project.yml` is the project. Run `xcodegen generate` after adding files; the `.xcodeproj` is not committed.
- `Scripts/generate_icon.swift` draws the icon. `Scripts/fa-icons.py` imports interface icons from the owner's Font Awesome Pro pack (licensed: never publish the files).
- `OldData` deletes what climbOS 1.5.14 and older left on a Mac, once. Its paths must match the sandbox exceptions in `Config/climbOS.entitlements`; a test checks that.
- `Scripts/release.sh` makes a release. Ask the owner before `--publish`.

## Decisions (owner, December 2026)

- Visitors may fill in forms but never submit, pay, sign up or change a signed-in account. `PageScript` and `BrowserSession` enforce this in code. Don't weaken it.
- Gender and income are never in a visitor's prompt; they are for grouping only. Behavior traits lead.
- Patience is counted in code, not left to Claude.
- Groups of one or two visitors are marked as small. The report says simulated visitors don't predict sales.
- Spending limit: pause and ask, never overrun silently or stop without asking.
- For climbOS admins only. Nothing works signed out, the MCP server included. Claude is called through climbOS's gateway and paid with credit, or on a key that an admin allowed for the team. ChatGPT and Claude Desktop can play visitors too.
- Every visitor has a picture, chosen by `packages/engine/src/faces.ts` through `Faces.swift`. How someone looks never reaches a prompt.
- Direct download only, updated by Sparkle from updates.climbos.app. No App Store build.
- The look is climbOS's, made from real macOS windows, menus and controls.
- Chat apps play visitors on the person's own plan, one at a time, at most 10 and never signed in to the website. The same safety rules apply. climbOS doesn't use a Claude plan login itself: Anthropic requires an API key for that.
- The sign-in token lives in the keychain. Anthropic keys never reach the Mac.

## Testing

- `swift test` in the package, `Scripts/xc.sh test` for the app. Neither shows a window. `Scripts/snapshots.sh` for pictures.
- Builds go to the internal disk. From an external one, macOS asks whether climbOS may read that drive, and the tests hang behind the question.
- The API is tested against a local stand-in (`FakeClaude`), so a live run still needs a real key.

## Releases

- The Sparkle key is in the login keychain (account `climbos`), the public half in Info.plist. Never change it: installed copies would stop updating. The build number only goes up.
- Still to try before 1.6.0 goes out: the MCP server in Claude Desktop itself. ChatGPT's command-line tool was tried on 2026-12-19.
