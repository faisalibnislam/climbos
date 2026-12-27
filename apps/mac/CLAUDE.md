# climbOS for Mac

A small Swift shell around the climbOS web app, for climbOS admins only. By Space Cherries LLC; it belongs to neither Macloving nor Airly Studio. Bundle ID `app.climbos.climbOS`, macOS 26+, Apple silicon. Never mention it on the website.

The owner decided on 2026-12-20: no native screens, one code base for web and Mac, Mac-only features stay. A WebKit window was chosen over Electron because macOS already has the browser engine. **Screens belong in `apps/web`, test logic in `packages/engine` and `apps/runner`.** Don't add either here.

## Layout

- `App/Shell.swift`: the window's web view, the bridge, navigation rules, downloads, notices, chat calls.
- `App/Player.swift`: starts the test helper and talks to it in lines of JSON. The helper is `apps/runner/src/mac.ts`, the cloud runner with another way in. It runs only during a test, and for ten minutes after one that a chat app played.
- `App/Keychain.swift`: the climbOS session cookie and the saved website sign-ins. `App/SignInWindow.swift` makes those sign-ins.
- `App/GoogleSignIn.swift` signs in with Google and `App/ConnectWindow.swift` connects a Gmail, Google Ads or Meta account, each in a system window: Google and Facebook refuse an app's own web view. The second opens only their pages and the site's `/link/fake`, and answers the page when that window closes: with `/link/finish?…`, or Settings with one of the website's own problem codes. The page (`apps/web/src/lib/connecting.ts`) finishes it without being left. If the page was reloaded meanwhile, the app loads the address itself.
- `App/Site.swift`: the server's address, and which pages open in the window or in the browser.
- `App/Listening.swift` takes the sound of a film or a recording from the page and gives back its words with their times, and its tempo, key and sections. `Ear` is the program that listens (`Contents/Helpers/climbos-ear`), one process for each file: Apple's frameworks keep up to 1.2 GB until their process ends. The rules for what may be believed are in `Shared/Heard.swift`. It answers null rather than something doubtful, since the paid service then does it. Apple can't open WebM, so the page packs the sound as MP4 first (`apps/web/src/lib/prepare/sound.ts`). From macOS 27 for music; on macOS 26 the page's own tempo stays.
- `App/Printing.swift` makes the PDF of a report from the page the server prints. What WebKit does otherwise than Chromium is evened out in the laid-out page, not in the report's own styles. The server's PDF stays the way out when it fails.
- `App/OldData.swift`: deletes what climbOS 1.5.14 and older left on a Mac, once, before anything else runs. Development builds skip it.
- `Helper`: `climbos-mcp`, which Claude Desktop, Claude Code and ChatGPT (through Codex) start over stdio. Chat apps know it as `climbos-local`; `climbos` is often the climbos.app connector, which can't play tests here. It passes calls to the app over `~/Library/Application Support/climbOS/mcp.sock`, with its version, and opens climbOS for `start_test`, `next_job`, `submit_job` and `check_connection`. `Shared` is in both targets.
- `App/ChatApps.swift`: finds every chat app settings file on this Mac (Claude Desktop and each `~/Library/Application Support/ClaudeProfiles/*` profile, `~/.claude.json` and each profile's `claude-config/.claude.json`, `~/.codex/config.toml`) and adds `climbos-local` to one. It copies the file first (`<file>.climbos-backup-<time>`), keeps its permissions and every other server, and renames only climbOS's own old `climbos` entry. `ChatCheck` starts the helper as a chat app would.
- `project.yml` is the project. Run `xcodegen generate` after adding files; the `.xcodeproj` is not committed.
- `Scripts/player.sh` packs Node, Playwright's WebKit and the runner into `Contents/Resources/player`. `Scripts/sign-player.sh` signs it, in builds and again in a release.

## The bridge

The page's side is `apps/web/src/lib/mac.ts`. Change both together. Older app versions stay in use for a while, so add messages and don't change what existing ones mean.

- Page to app, `webkit.messageHandlers.climbos.postMessage({ name, args })`: `play`, `signIn`, `signIns`, `removeSignIn`, `info`, `connectChat`, from the version whose `info` says `connect: true` `connect`, and from the versions whose `info` says `hear` and `print` those two, from those that say `carriesOn` `playing` (the test this Mac plays now), and from 1.7.1 `chatTargets`, `chatStatus` (calls per chat app and what a chat test waits for), `openChat` and `checkChat`. Only the main frame of the app's own server is answered.
- App to page: `window.climbOS.startForChat`, `chatTool`, `chatSeen`, `chatCheck` (from 1.7.1), `window.climbOS.open`, a `climbos` event for each menu item, `climbos-hear` events with how far listening is, and `climbos-wake` when the Mac wakes: the page then goes on with a test that waited for this Mac (`apps/web/src/screens/carry-on.tsx`), which it knows by `info.mac`.
- The page never gets a saved sign-in, and the helper never gets the climbOS session: only the lease of the test it plays, which `/api/lease` accepts for the calls in `LEASED` (`apps/cloud/client.ts`).
- What is met part by part (writing, video and sound, quick looks, ideas, shelves) is played without a browser, by the cloud's own code (`apps/cloud/host/here.ts`). Google's key never reaches a Mac: climbOS listens to a film for it, on credits (`apps/cloud/host/heard.ts`).

## Decisions (owner, December 2026)

- Visitors may fill in forms but never submit, pay, sign up or change a signed-in account. The engine enforces this in code. Don't weaken it.
- Chat apps play visitors on the person's own plan, one at a time, at most 10 and never signed in to the website.
- Nothing works signed out, the MCP server included.
- Direct download only, updated by Sparkle from updates.climbos.app. No App Store build. Not sandboxed, because the bundled browser brings its own sandbox and can't start inside another one; the hardened runtime is on.

## Testing

- `Scripts/xc.sh test`. The helper's tests are in `apps/runner/test/worker.test.ts`.
- Builds go to the internal disk. From an external one, macOS asks whether climbOS may read that drive, and the tests hang behind the question.
- For a try in the real app, start the local servers (root README), open a development build with `CLIMBOS_SERVER` and use `Scripts/drive.py`.

## Releases

- `Scripts/release.sh` checks that every piece of code in the app is signed with Developer ID and that the helper's browser starts and draws a PDF with pdf.js. Ask the owner before `--publish`.
- The Sparkle key is in the login keychain (account `climbos`), the public half in Info.plist. Never change it: installed copies would stop updating. The build number only goes up.
