# The Mac app, the public site and the release: implementation plan (5 of 5)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the Mac app everything that can runs on the Mac, the public site shows the new tests, and the whole release is checked and ready for the owner's yes.

**Spec:** `docs/superpowers/specs/2026-12-27-media-writing-ideas-design.md`, Parts 1 (chat app), 7 and 8.

## Global Constraints

Those of plan 1, and:
- A test never changes from the chat app to paid Claude by itself. Listening is always the server's.
- Chat app: books up to 40,000 words. Above that New test offers paid Claude and shows the credits first.
- A test waits up to 7 days for its Mac and goes on by itself when the app opens. It never moves to the cloud.
- macOS 26 at least, Apple Silicon. Apple's Music Understanding only on macOS 27, behind `#available`.
- The public site never mentions the Mac app, local MCP, Gemini or model names. The privacy page and the list of services name Google.
- Nothing is deployed, released, published or bought without the owner's yes.

## Review Focus

- An older Mac app meets the new website: it offers only what it can play.
- The chat app is closed in the middle of chapter 6, or a different chat app comes back.
- Two Macs of one person are open when a waiting test may go on.
- Speech in a language Apple doesn't have, or with its files not downloaded yet.
- The Mac has no internet while it prepares a file.

---

### Task 1: The chat app reads along

**Files:** Modify `packages/engine/src/chat.ts`, `apps/runner/src/mac.ts`, `convex/localMcp.ts`, `convex/runs.ts` with tests.

- [ ] Tests: each new part is sent once, then each person with their own notes; no person sees another's; the text of earlier parts isn't sent again; after 10 quiet minutes the test waits and goes on at the same part; `credits.reserve` still refuses Claude for a chat test and allows listening.

### Task 2: Reading tests on the Mac

**Files:** Modify `apps/runner/src/mac.ts`, `worker.ts` (uses `host` without a browser for `READS`), `apps/mac/App/Shell.swift` (`info` flags), `apps/web/src/lib/mac-says.ts`, `server/tests.ts`, `convex/runs.ts` with tests.

- [ ] Tests: all new kinds, versions of them one after another, and battles play on the Mac; paid calls go to the new address and not to Fly; `charge` leaves out the servers' part for a Mac test's paid calls, and an estimate says the same.

### Task 3: On this Mac by default, and carrying on

**Files:** Modify `apps/web/src/screens/app.ts`, `new-test.tsx`, `convex/runs.ts` (7 days), `apps/mac/App/Player.swift` with tests.

- [ ] Tests: in the Mac app New test starts on "This Mac" and the connected chat app, for every kind it plays; the person's own choice is kept for that test only; the app takes up its waiting test on opening and says so; with two Macs only the one that had it takes it for the first day.

### Task 4: Speech, music and PDFs on the Mac

**Files:** Create `apps/mac/App/Listening.swift`, `apps/mac/App/Printing.swift` with tests. Modify `Shell.swift` (messages `hear` and `print`), `apps/web/src/lib/mac.ts`, `lib/prepare/media.ts`, `server/report.ts`.

- [ ] Tests: the page sends the small sound copy in pieces and gets words with times, tempo, key, sections and loudness, or null; Gemini is then asked without words; the PDF of the example report has the same pages as the server's; both have a progress bar and can be stopped.

### Task 5: The chat app does the rest

**Files:** Modify `convex/localMcp.ts`, `apps/web/src/server/suggest.ts`, the callers for translating a report and "Fix and test again", with tests.

- [ ] Tests: with a chat app chosen, suggested groups, translations and rewrites go to it and cost nothing.

### Task 6: Public pages, examples, help, API

**Files:** `apps/web/src/app/(site)/**`, `site/**`, the sample reports, `/docs`, the MCP tools.

- [ ] Five pages (video, audio, writing, ideas and names, Competitor Battle), each with an example report made from work climbOS owns; the mega menu, the sitemap, share pictures; titles and descriptions; `node scripts/web-check.mjs`; the text goes through the humanizer rules; API, MCP and their docs know the new types and stay private.

### Task 7: Privacy and terms

- [ ] The privacy page, the terms and the list of services: what is uploaded, that Google hears and watches it, that files are deleted after 30 days, that unpublished work stays the person's own. Written for the owner's yes.

### Task 8: Everything together

- [ ] All suites, `web-check`, the Mac app's tests, a security look at uploads, the new address and the Mac messages, and a review of the whole branch by a fresh reader on the most capable model.
- [ ] A written list for the owner: the Google key, the cost of the real tests, the privacy text, the Mac version number, and the order of the release: Convex, runner, website, Mac app.
- [ ] After his yes to the cost: 10 comparisons of two Gemini models, one real test of each type, one whole novel, and known strong and weak works that the reports must tell apart. `COMING` is emptied only in the release commit.
