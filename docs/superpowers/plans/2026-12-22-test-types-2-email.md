# Test types, phase 2: email. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Newsletters and cold emails can be tested like a website: readers find the email in a realistic inbox among 8 other emails, open it or not, read, reply, report spam or click, and the report adds free email checks (SPF, DKIM, DMARC, MX, spam words, links, unsubscribe and more). With it come confirmed findings ("seen twice"), "Fix and test again" for subject lines, and templates for both email types.

**Architecture:** Two new kinds in the engine (`newsletter`, `coldEmail`) carry the wording. A new package `@climbos/email` reads an email (.eml, .html, pasted HTML or text), cleans its HTML and runs the free checks; DNS lookups go through an injected resolver. `@climbos/scenes` draws an inbox scene whose paths say what each reader did (`/email`, `/email/reply`, `/email/spam`…), so the engine counts opens and replies from the steps, with no new question to the reader. Confirmed findings are a second pass of 3 other people inside the same run, matched with one cheap call. "Fix and test again" starts a three-side "versions" comparison with the same people and reasons.

**Tech stack:** TypeScript, Vitest, convex-test, Next.js 16, Playwright WebKit, postal-mime, sanitize-html, htmlparser2, postcss, node:dns, SwiftUI (one key in the Mac bridge).

**Spec:** [docs/superpowers/specs/2026-12-21-more-test-types-design.md](../specs/2026-12-21-more-test-types-design.md) (phase 2 and its "Improvements": confirmed findings, fix and test again, templates for the email types), with the Email table in [docs/plans/2026-12-21-audit-types-plan.md](../../plans/2026-12-21-audit-types-plan.md) and items "Confirmed findings", "Fix and test again" and "Templates per test type" in [docs/plans/2026-12-21-improvements.md](../../plans/2026-12-21-improvements.md).

Work on a new branch `test-types-2` from `test-types-1` (at or after 041fd275).

## Global constraints

- A website test plays, asks and reports exactly as before: `promptsMark()` is `1b556a5b8b6d6533` for a setup without `subject`, every request in `packages/engine/src/kinds/website-request.json` is unchanged (`speaks.test.ts`), and the sha256 of the examples run's report HTML pinned in phase 1.5 Task 6 is unchanged.
- A page test keeps its words: `promptsMark` of a page setup stays `7136afd0365bde2c` (pinned in Task 1 before anything else changes).
- `ENGINE_VERSION` stays 3. Nothing in this phase changes a website or page result.
- climbOS never sends an email. The reply form in the scene posts to the scene host, the page guard stops its Send button, and no code opens an SMTP connection or probes a mail server. The checks only read public DNS records.
- Simulated readers don't predict open, click or reply rates. Every email report, comparison and export says so in the kind's `caveat`.
- Gender and income never appear in a prompt, a filler email, a template, a written subject line or a card.
- No public URL shows an email under test. Scenes are served only inside the runner's browser on `scene.climbos.invalid`; uploaded and fetched files are read through lease- or team-checked cloud calls.
- A remote image is fetched only once, on the web server at start, with the same private-address rules as `link.ts` (checked name, pinned addresses, each redirect checked). At most 20 images, 2 MB each, PNG, JPEG, GIF or WebP only. Everything else is an "Image not shown" box.
- UI: no native browser UI (custom menus, dialogs, file pickers), 12px radius at most, one-line subtitles, autosave, a progress bar for any wait over 0.5 s, centred content, the same on web and Mac. Copy is short and plain, as in DESIGN.md. Write "climbOS" in prose. Never mention the Mac app on the public site.
- The inbox scene looks like a generic mail app: no real company's name, logo, colours or layout signature (no Gmail, Outlook or Apple Mail look-alike). Filler senders are made up.
- New runtime dependencies are pinned to an exact version (`pnpm add -E`). Any dependency the runner uses must work in the Mac helper: esbuild bundles pure-JS packages into `helper.mjs`; anything native or read from disk at run time is copied by `apps/runner/helper.mjs`, and `helper.mjs --check` proves it (Task 9).
- The Mac bridge only grows: add keys, never change what existing ones mean (`apps/mac/CLAUDE.md`).
- Convex code: object syntax, validators on args and returns, `withIndex` reads, every read bounded with `take` or `paginate`.
- Run from the repo root with `export PATH=$HOME/.nvm/versions/node/v24.22.2/bin:$PATH`. Never commit `apps/relay/` or `apps/cloud/test/preview.harness.test.ts`. Commit locally after each task; don't push.
- Tests never call real Claude, real DNS, real mail servers, Fly, Vercel or a cloud Convex. DNS tests use a fake `Dns`.
- At most 3 agents at once. Order: Task 1 first. Then three lanes: engine (2, 3, 14), email package (4, 5, 6, 7), cloud and data (10, 18). Task 8 after 2, 4 and 5; 9 after 7 and 8; 11 after 4 and 10; 12 after 11; 13 after 3; 15 after 12 and 14; 16 after 3 and 11; 17 after 13 and 16; 19 after 15 and 18; 20 last.
- Ask the owner before any deploy (Convex, then Fly runner, then Vercel) and before a Mac release.

## Review focus

1. **Hostile email HTML** (`<script>`, `onerror=`, `javascript:` links, `<iframe>`, `<object>`, `<form>`, `<base href>`, `<meta http-equiv="refresh">`, CSS `@import` and remote `url()`, a `position:fixed` box over the whole screen): nothing runs, nothing loads, nothing covers the inbox's own bar. Pinned in Task 5 and Task 9.
2. **Remote images that misbehave**: a redirect to `127.0.0.1` or `169.254.169.254`, an SVG, an HTML page served as `image/png`, a 3 MB picture, a server that never answers. Each becomes an "Image not shown" box and the start still answers within 30 s. Pinned in Task 11.
3. **DNS that doesn't cooperate**: a timeout, SERVFAIL, two SPF records, `Mail.Example.COM` or an IDN domain, a subdomain with no DMARC of its own. Checks fall back to the organisation's domain or say "not checked"; the test never fails. Pinned in Task 7.
4. **Awkward .eml files**: quoted-printable ISO-8859-1, a base64 UTF-8 subject (`=?UTF-8?B?…?=`), text only, HTML only, `cid:` inline pictures. Subject, preview and body come out right and inline pictures show. Pinned in Task 4 and Task 8.
5. **A 200-character subject with emoji and right-to-left text on a phone**: one line, cut with an ellipsis, no sideways scrolling in the inbox. Pinned in Task 8.

---

### Task 1: Newsletter and cold email kinds

**Files:**
- Modify: `packages/engine/src/types.ts`, `packages/engine/src/kinds/index.ts`, `packages/engine/shared/engine.json` (`titles.check` gains three entries), `packages/engine/src/index.ts`
- Create: `packages/engine/src/kinds/email.ts`
- Test: `packages/engine/src/kinds/kinds.test.ts`, `packages/engine/src/kinds/people.test.ts`

**Interfaces:**
- Produces:
  - `CheckArea` gains `"sending" | "content" | "rules"`; titles "Sending and authentication", "Subject and content", "Unsubscribe and sender" (appended after `security`, so website order is unchanged)
  - `type Part = "subject" | "preview" | "sender" | "body"`; `Finding.part?: Part`; `Finding.seen?: 1 | 2` (Task 14 fills it)
  - `SubjectFile.source?: string` (the remote address a fetched image came from)
  - `Kind` gains optional `inbox?: "personal" | "work"` (drawn in an inbox scene with this kind of other mail), `parts?: readonly Part[]` (asked of the analyst), `caveat?: string` (the reports' "simulations" line), `dark?: boolean` (some readers read in dark mode)
  - `KINDS.newsletter`, `KINDS.coldEmail` (`kinds/email.ts`), both with `reader: "reader"`, `readers: "readers"`, `studyName: "inbox study"`, `parts: ["subject", "preview", "sender", "body"]`, `dark: true`, `checks: () => []` (their checks need the file and DNS, so the runner adds them, Task 9), `shows(mime)`: `message/rfc822`, `text/html` and `image/(png|jpeg|gif|webp)` (images only as fetched remote pictures)
  - newsletter: `noun "newsletter"`, `plural "newsletters"`, `inbox: "personal"`, `wants: ["media"]`; coldEmail: `noun "email"`, `plural "emails"`, `inbox: "work"`, `wants: ["work", "media"]`
  - `caveat` (both): "Simulated readers are good at finding problems. They don’t predict open, click or reply rates."
  - `opening(setup, situation)`: the situation line as the page kind writes it, then newsletter: "This is your email inbox as you find it today. Go through it the way you normally would: open what you'd open and skip the rest."; coldEmail: "This is your work inbox as you find it today. Some senders you know and some you don't. Go through it the way you normally would." Blind mode leaves the situation out; task mode is never prepared for email (`prepare` forces motivation).
  - `study`: `text.study` with "looking at a website, for a usability study" → "going through their email, for an inbox study", the "How real people use websites" section replaced by exactly:
    ```
    How real people go through email
    - They scan the sender and the subject line, and sometimes the first words after it. Most emails are never opened.
    - Opening an email isn't reading it. They glance at the top and decide fast.
    - They delete, skip or report spam without much thought when an email isn't for them.
    - They reply only when they really would. Replying, clicking and doing nothing are all normal results.
    - They don't open every email for completeness, and they don't try to help the study.
    ```
    and every other "website"/"site" made "email" (the act and interview tools are reworded the same way, as `page.ts` does; `would_return` reads "How likely they are to open this sender's next email. 1 is never, 3 is maybe, 5 is certainly"; `intent` reads "Whether they would do what the email asks, such as reply, click or buy").
  - `says`: technology and trust lines in email words (`it: "this email"`).

- [ ] **Step 1: Pin the page mark first.** In `kinds.test.ts` add `expect(promptsMark({ ...site, subject: pageSubject })).toBe("7136afd0365bde2c")` and run `npx vitest run src/kinds` in `packages/engine`. Expected: PASS (it pins today's value).
- [ ] **Step 2: Write the failing tests** in `kinds.test.ts`:
  - `KINDS.newsletter!.readers === "readers"`, `.noun === "newsletter"`, `.inbox === "personal"`; `KINDS.coldEmail!.wants` equals `["work", "media"]` and `.inbox === "work"`
  - neither study, act nor interview text matches `/website|\bsite\b/i`; both studies contain "How real people go through email"
  - `opening` for motivation with "You signed up last spring" starts with "Your situation: You signed up last spring\n\n" and for blind has no "Your situation"
  - `shows`: true for `message/rfc822`, `text/html`, `image/png`; false for `application/pdf`, `image/svg+xml`, `video/mp4`
  - `promptsMark()` is `1b556a5b8b6d6533`, the page mark is `7136afd0365bde2c`, and the newsletter and cold email marks are 16 hex digits, different from both and from each other
  - `title("check", "sending")` is "Sending and authentication" and `ids("check").slice(0, 8)` equals the eight website areas in today's order
  
  and in `people.test.ts`: `person(p, "desktop", KINDS.coldEmail!.wants, KINDS.coldEmail)` for a persona with `work` and `media` contains "You work as" and "Your inbox is busy", and matches neither `p.gender` as a word nor `/income|low|middle|high income/i`.
- [ ] **Step 3:** Run `npx vitest run src/kinds` in `packages/engine`. Expected: FAIL, kinds missing.
- [ ] **Step 4:** Implement `kinds/email.ts` (one shared builder for both kinds), register them, add the types and titles.
- [ ] **Step 5:** Run the engine suite and `pnpm -r --if-present typecheck`. Expected: PASS, including "website prompts are unchanged" and the report hash pin.
- [ ] **Step 6:** Commit "Email: newsletter and cold email kinds".

### Task 2: What readers did in the inbox

**Files:**
- Create: `packages/engine/src/inbox.ts`, `packages/engine/src/inbox.test.ts`
- Modify: `packages/engine/src/index.ts`

**Interfaces:**
- Consumes: `kindOf`, `Kind.inbox` (Task 1).
- Produces:
  - `INBOX = { list: "/", email: "/email", reply: "/email/reply", sent: "/email/sent", spam: "/email/spam", deleted: "/email/deleted", link: "/email/link/", other: "/other/" } as const` (the scene's paths; Task 8 draws them)
  - `type InboxActs = { opened: boolean; openedAt: number | null; drafted: boolean; replied: boolean; spam: boolean; deleted: boolean; clicks: number; others: number }`
  - `inboxActs(v: Visit): InboxActs`: from each step's path (`onPage`-style, query and hash ignored): `opened` when any step is on `/email` or below; `openedAt` the first such step index; `drafted` a step on `/email/reply`; `replied` a step on `/email/reply` with `stoppedAt` set, or any step on `/email/sent`; `spam`, `deleted` a step on those pages; `clicks` the number of distinct `/email/link/N`; `others` the number of distinct `/other/N`
  - `inboxSummary(run: Run): { readers: number; opened: number; drafted: number; replied: number; spam: number; deleted: number; clicked: number } | null` over `completed(run)`; null when the kind has no `inbox`
  - `prefersDark(p: Persona): boolean`: a stable third of people, from a hash of `p.id` (no other trait)
  - `inboxVersus(runs: Run[]): { sides: { opened: number; replied: number; spam: number }[]; people: { persona: Persona; opened: boolean[] }[]; dropped: number } | null`: only people (by `persona.id`) who finished every side; `dropped` counts the rest; null for fewer than 2 runs or a run without an inbox kind
  - `inboxFigures(run: Run, from?: FaceSource): string` and `inboxVersusFigures(runs: Run[], names: string[], from?: FaceSource): string` (HTML in the `rf` figure style, each ending with the kind's `caveat`)

- [ ] **Step 1: Write the failing tests** with visits built from step paths on `https://scene.climbos.invalid`:
  - steps `/`, `/` → nothing opened; steps `/`, `/email`, `/email/reply` (stoppedAt "Send") → `opened`, `openedAt: 1`, `drafted`, `replied`
  - `/email/link/2`, `/email/link/2`, `/email/link/5` → `clicks: 2`; `/other/3` → `others: 1`, `opened: false`
  - `/email?x=1#top` counts as opened
  - `inboxSummary` of a website run is null; of a 4-reader newsletter run with 2 openers is `{ readers: 4, opened: 2, … }`
  - `inboxVersus` of three runs where one person failed on side 2 leaves that person out and `dropped === 1`; a website run among them gives null
  - `prefersDark` gives the same answer twice for one id and is true for between 25% and 42% of the 50 everyday people
  - `inboxFigures` of a newsletter run contains "don’t predict open"
- [ ] **Step 2:** Run `npx vitest run src/inbox.test.ts` in `packages/engine`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Engine suite passes.
- [ ] **Step 5:** Commit "Email: count opens, replies and spam from what readers did".

### Task 3: The engine speaks email

**Files:**
- Modify: `packages/engine/src/analyst.ts` (`analyse` schema, `transcript`), `packages/engine/src/visitor.ts` (`Browsers` type, `playVisit`), `packages/engine/src/figures.ts` (`overview` hero), `packages/engine/src/report.ts` (hero), `packages/engine/src/run.ts` (only to pass the kind where needed)
- Test: `packages/engine/src/kinds/speaks.test.ts`, `packages/engine/src/kinds/email-speaks.test.ts`

**Interfaces:**
- Consumes: Task 1 kinds, Task 2 `inboxActs`, `prefersDark`.
- Produces:
  - `analyse` adds to each finding `part: { type: "string", enum: kind.parts, description: "Which part of the email it is about" }` only when `kind.parts` is set; the draft's `part` becomes `Finding.part`
  - `transcript(v, note?, inbox?: InboxActs)`: with `inbox`, one more line after `left:`: `  inbox: opened the email at step 2, started a reply, pressed Send, reported spam, deleted it, clicked 1 link, opened 1 other email` (only the parts that happened; "didn't open the email" when not opened). `analyse` passes it only for inbox kinds.
  - `Browsers = (device, need, signal, locale?, look?: { dark: boolean }) => Promise<Browser>`; `playVisit` passes `look` only when `kind.dark`, as `{ dark: prefersDark(p) }`, so website and page calls keep four arguments
  - the report and overview heroes use `kind.caveat` in place of the "predicting sales" sentence when it is set

- [ ] **Step 1: Write the failing tests** in `email-speaks.test.ts`, with the fake recording `Brain` of `speaks.test.ts`:
  - a newsletter run's analyst request schema has a `part` enum `["subject","preview","sender","body"]`; a website run's request still equals the recorded fixture (existing test, unchanged file)
  - a newsletter run's analyst user text has "inbox: opened the email at step 1"; a website run's has no "inbox:"
  - a newsletter run's browser factory receives `{ dark: prefersDark(p) }` as fifth argument; a website run's factory receives four arguments
  - the export of a finished newsletter run contains the caveat and not "sign up or buy"
- [ ] **Step 2:** Run `npx vitest run src/kinds` in `packages/engine`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Engine suite passes; `promptsMark()` unchanged; report hash pin unchanged.
- [ ] **Step 5:** Commit "Email: the analyst and the reports speak email".

### Task 4: The email package reads an email

**Files:**
- Create: `packages/email/package.json` (`@climbos/email`, private, AGPL, `type: module`, exports `.` → `src/index.ts`, `./clean` → `src/clean.ts`, `./node` → `src/node.ts`; dependencies `@climbos/engine` workspace, `postal-mime`, `htmlparser2`, exact versions), `packages/email/tsconfig.json`, `packages/email/src/index.ts`, `packages/email/src/parse.ts`, `packages/email/src/read.ts`
- Create: `packages/email/test/fixtures/` (`plain.eml` text only, `html-only.eml`, `latin1-qp.eml` quoted-printable ISO-8859-1 with a `=?UTF-8?B?…?=` subject, `cid.eml` with an inline PNG, `signed.eml` with `DKIM-Signature: … d=mail.example.com; s=s1; …`, `List-Unsubscribe` and `List-Unsubscribe-Post`, `newsletter.html` with a hidden preheader), `packages/email/test/parse.test.ts`
- Modify: root `tsconfig`/workspace lists the way `packages/scenes` is listed; `scripts/check.mjs` runs `packages/email` tests

**Interfaces:**
- Consumes: `Subject` from `@climbos/engine`.
- Produces:
  - `type EmailFile = { name: string; mime: string; bytes: Uint8Array }` (a `SceneFile` fits)
  - `type Link = { href: string; text: string }`; `type Img = { src: string; width?: number; height?: number; alt: string; pixel: boolean }`
  - `type Email = { subject: string; preview: string; fromName: string; fromAddress: string; replyTo: string | null; html: string | null; text: string | null; source: "eml" | "html" | "text"; parts: { html: boolean; text: boolean }; dkim: { domain: string; selector: string }[]; listUnsubscribe: string | null; listUnsubscribePost: string | null; authResults: string[]; inline: { cid: string; mime: string; bytes: Uint8Array }[]; size: number }`
  - `parseEml(bytes: Uint8Array): Promise<Email>` (postal-mime; works in the browser too, Task 12 uses it)
  - `emailOf(subject: Subject, files: EmailFile[], o?: { base?: string }): Promise<Email>`: source is the first `.eml`, else the first `.html`, else `subject.text` (`fields.format === "html"` means HTML). Then the person's words win: `subject.title` is the subject line, `fields.preview`, `fields.fromName`, `fields.fromAddress` replace parsed values when not empty.
  - `textOf(html: string): string` (visible text: no `<style>`, `<script>`, `<head>`, or elements with `display:none` inline)
  - `linksOf(html: string, base?: string): Link[]`, `imagesOf(html: string, base?: string): Img[]` (`pixel` when width and height are both ≤ 2, or the address contains `open`, `track`, `pixel` or `beacon` as a path part)
  - `previewOf(email: Email): string`: `fields`-given preview, else the first hidden preheader's text, else the first 140 characters of the visible text
  - `remoteImages(email: Email, most = 20): string[]`: distinct `https:` or `http:` image addresses that aren't pixels, in order

- [ ] **Step 1: Write the failing tests** in `parse.test.ts`, one per fixture: subject, from name and address, `parts`, preview and body text are as written in the fixture (the ISO-8859-1 one keeps "Grüße" and "café"); `cid.eml` has one `inline` with its cid; `signed.eml` gives `dkim: [{ domain: "mail.example.com", selector: "s1" }]` and both List headers; `emailOf` with a title and `fields.preview` overrides both; pasted text with `format: "html"` gives `source: "html"`; `remoteImages` skips a 1×1 image and `https://t.example.com/open/abc.gif`.
- [ ] **Step 2:** Run `npx vitest run` in `packages/email`. Expected: FAIL, module missing.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Tests pass; typecheck clean.
- [ ] **Step 5:** Commit "Email: read .eml, .html and pasted emails".

### Task 5: Cleaning an email for the scene

**Files:**
- Create: `packages/email/src/clean.ts`, `packages/email/test/clean.test.ts`, `packages/email/test/fixtures/hostile.html`
- Modify: `packages/email/package.json` (`sanitize-html`, `postcss`, exact versions)

**Interfaces:**
- Consumes: `Email`, `linksOf`, `imagesOf` (Task 4).
- Produces: `clean(email: Email, o: { image(src: string): string | null; link(n: number): string }): { html: string; css: string; blocked: number; links: Link[] }`
  - keeps layout HTML (tables, divs, spans, headings, lists, `img`, `a`, inline `style`); drops `script`, `iframe`, `object`, `embed`, `form`, `input`, `button`, `base`, `meta`, `link`, `svg`, every `on*` attribute and any URL that isn't `https:`, `http:`, `mailto:`, `cid:` or a scene path
  - `img src`: `cid:` and remote addresses go through `o.image`; `null` becomes `<span class="blocked" style="width:Wpx;height:Hpx">Image not shown</span>` (alt text inside when there is one; width capped at 600) and counts in `blocked`
  - every `a href` becomes `o.link(n)` (n from 1 in document order; `links[n-1]` keeps the original); `mailto:` links too
  - CSS from `<style>` and inline styles: `@import`, `@font-face` with remote sources and remote `url()` removed; `position: fixed` and `position: sticky` become `static`; every selector is scoped under `.mail` (`body`, `html`, `:root` become `.mail`), inside `@media` too, so the email's styles can't reach the inbox's own bar
- [ ] **Step 1: Write the failing tests** on `hostile.html` (Review focus 1): the output has no `<script`, `onerror`, `javascript:`, `<iframe`, `<form`, `<base`, `http-equiv`, `@import`, `position:fixed`; every remaining `href` starts with `/email/link/`; a style rule `body{background:#000}` comes out as `.mail{background:#000}`; `@media (max-width:600px){.col{width:100%}}` keeps its media query with `.mail .col`; an image with `o.image` returning null becomes a "Image not shown" box with its alt text; `blocked` counts it; a `cid:` image the caller maps to `/f/cid/1` keeps that `src`.
- [ ] **Step 2:** Run `npx vitest run test/clean.test.ts` in `packages/email`. Expected: FAIL.
- [ ] **Step 3:** Implement with `sanitize-html` (allow-list) and `postcss` (scoping).
- [ ] **Step 4:** Tests pass.
- [ ] **Step 5:** Commit "Email: clean an email's HTML for the inbox scene".

### Task 6: Free content checks

**Files:**
- Create: `packages/email/src/checks.ts`, `packages/email/src/words.ts` (`SPAM_WORDS`, about 80 phrases such as "act now", "100% free", "risk-free", "guaranteed", "winner", "cash bonus", "urgent", "limited time", "click here", "no obligation"), `packages/email/test/checks.test.ts`

**Interfaces:**
- Consumes: Task 4; `Check` from `@climbos/engine`.
- Produces: `contentChecks(email: Email, o: { type: "newsletter" | "coldEmail"; brand: string /* host */ }): Check[]`, `spamWords(text: string): string[]` (whole words, case-insensitive). Each check has `examples` (at most 5) naming what was found. The rules, weights given as newsletter / cold email (– means not shown):

| id | area | weight | pass | warning | fail |
|---|---|---|---|---|---|
| `spamWords` | content | 2 / 3 | none | 1 or 2 found | 3 or more, or one in the subject line |
| `subjectLine` | content | 2 / 2 | 1 to 60 characters, not all capitals, at most one ! or ? | over 60 ("phones cut it off"), all capitals, two or more ! or ? | empty; for cold email, "Re:" or "Fwd:" on an email that isn't a reply |
| `preview` | content | 1 / 1 | 30 to 140 characters of preview text set | none set, or it starts "View in browser" / "View this email" | – |
| `imageText` | content | 2 / 1 | 300+ characters of text, or no images | under 300 characters and an image | under 50 characters and an image |
| `plainText` | content | 1 / 2 | .eml with a text part, or pasted text | .eml with HTML only | – (pasted HTML or .html: notChecked, "Upload the .eml to check this.") |
| `size` | content | 1 / 1 | HTML up to 102 KB | over 102 KB ("Gmail cuts emails over 102 KB") | – |
| `darkMode` | content | 0 / – | has `prefers-color-scheme` or a `color-scheme` meta | neither | – |
| `phoneLayout` | content | 0 / – | viewport meta, an `@media` width rule, or no fixed width over 640 px | a fixed width over 640 px and no `@media` rule | – |
| `linkCount` | links | 1 / 2 | newsletter up to 40; cold up to 2 | newsletter 41+; cold 3 or 4 | cold 5+ |
| `shorteners` | links | 2 / 3 | none of bit.ly, tinyurl.com, t.co, ow.ly, goo.gl, rebrand.ly, buff.ly, is.gd, cutt.ly, shorturl.at, lnkd.in | newsletter: any | cold: any |
| `linkText` | links | 3 / 3 | no link whose text is a web address on another host than its target | – | any |
| `tracking` | privacy | 0 / 2 | no pixel images, no click-tracking redirects | any (cold email: "tracking pixels and redirects make cold email more likely to land in spam") | – |
| `unsubscribe` | rules | 3 / 1 | a link or line with unsubscribe, opt out or manage preferences (cold: a line such as "reply no" counts) | cold: none | newsletter: none |
| `fromAddress` | rules | 1 / 2 | a From name, and an address on the brand's domain or a subdomain | no name, a no-reply address, or another domain than the brand's | – |
| `freeMailbox` | sending | – / 2 | not a free mailbox | sent from gmail.com, googlemail.com, outlook.com, hotmail.com, live.com, yahoo.com, icloud.com, aol.com, proton.me, gmx.com | – |
| `address` | rules | 2 / 1 | a postal address found (street number with a street word, PO Box, or a US, UK, Canadian, German or Australian postcode) | none found ("climbOS looks for common address patterns and can miss one") | – |
| `listUnsubscribe` | rules | 3 / 0 | header with an https or mailto address and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` | header without one-click | newsletter: no header. Without an .eml: notChecked |

- [ ] **Step 1: Write the failing tests:** one case per row and result (pass, warning, fail, notChecked where it exists), built from small HTML strings and the Task 4 fixtures; a newsletter run gets no `freeMailbox` check and a cold email no `darkMode` or `phoneLayout`; `spamWords("FREE money, act now!")` finds "free money"-style phrases from the list and doesn't flag "freedom".
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** Tests pass.
- [ ] **Step 5:** Commit "Email: free content, link and unsubscribe checks".

### Task 7: Sending checks over DNS

**Files:**
- Create: `packages/email/src/auth.ts`, `packages/email/src/node.ts`, `packages/email/test/auth.test.ts`

**Interfaces:**
- Consumes: Task 4.
- Produces:
  - `type Dns = { txt(name: string): Promise<string[]>; mx(name: string): Promise<{ exchange: string; priority: number }[]> }`: resolves `[]` when the name has no such record (NXDOMAIN, NODATA), rejects when the lookup failed (timeout, SERVFAIL)
  - `orgDomain(domain: string): string`: lower-cased, IDN to punycode, the last two labels, or three when the second-last is one of `co, com, org, net, ac, gov, edu` and the last has two letters
  - `authChecks(email: Email, o: { dns: Dns; type: "newsletter" | "coldEmail" }): Promise<Check[]>`, all area `sending`, weights 3, 3, 3, 2, on the From address's domain; lookups cached per call; 15 s for all of them, after which the rest are notChecked:
    - `spf`: one `v=spf1` TXT ending in `-all` or `~all` passes; `?all`, `+all` or no `all` warns; none, or two or more SPF records, fails
    - `dkim`: for each `email.dkim` selector, `<s>._domainkey.<d>` TXT with a non-empty `p=`; pass when found and `orgDomain(d) === orgDomain(from)`; warning when found but not aligned; fail when an .eml has no signature, or the key is missing or empty. Without an .eml, try `google`, `selector1`, `selector2`, `k1`, `s1`, `default`, `mail`, `dkim`: found is a warning ("found a key for selector X; upload the .eml to check the signature"), none is notChecked
    - `dmarc`: `_dmarc.<from domain>`, then `_dmarc.<org domain>`; `p=quarantine` or `p=reject` passes, `p=none` warns, none fails
    - `mx`: records that aren't the null MX `.` pass; none or null MX fails
    - a rejected lookup makes that check notChecked with "The DNS lookup didn’t answer. Try the test again later." `examples` hold the record found (first 200 characters) and, for an .eml, its `Authentication-Results` lines
  - `nodeDns(o?: { timeoutMs?: number }): Dns` over `node:dns/promises` `Resolver` (timeout 5 s, 2 tries), mapping `ENOTFOUND`/`ENODATA` to `[]`
- [ ] **Step 1: Write the failing tests** with a fake `Dns` (a map of names to answers, or a rejection): each check's pass, warning, fail and notChecked; two SPF records fail; `Mail.Example.COM` and `bücher.example` look up lower-case punycode names; `news.shop.co.uk` without DMARC falls back to `_dmarc.shop.co.uk`; a fake that never resolves gives notChecked within the 15 s budget (fake timers); `nodeDns` is never called in tests.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** Tests pass.
- [ ] **Step 5:** Commit "Email: SPF, DKIM, DMARC and MX checks".

### Task 8: The inbox scene

**Files:**
- Create: `packages/scenes/src/inbox.ts`, `packages/scenes/src/fillers.ts`, `packages/scenes/src/fillers.json` (about 40 personal and 40 work fillers: made-up sender name and address, subject, preview, a short body of 2 to 4 paragraphs), `packages/scenes/src/inbox.test.ts`
- Modify: `packages/scenes/src/index.ts`, `packages/scenes/package.json` (`@climbos/email`)

**Interfaces:**
- Consumes: `INBOX` (Task 2), `Email`, `clean` (Tasks 4, 5), `Kind.inbox`.
- Produces:
  - `Scene` gains `read?: string` (the path the audit reads and pictures; `/email` for inbox scenes) and `email?: Email`
  - `scene(subject, files, device, email?: Email): Scene`: kinds with `inbox` draw `inboxScene`, the rest `pageScene` as before
  - `fillers(seed: string, inbox: "personal" | "work", n = 8): Filler[]` with `Filler = { from: string; address: string; subject: string; preview: string; body: string; time: string; unread: boolean }`: a seeded pick (mulberry32 over a hash of the seed), never two from one sender, never one whose subject equals the tested one; 5 unread
  - `inboxScene(subject: Subject, files: SceneFile[], device: Device, email: Email): Scene` with the seed `subject.fields.seed ?? subject.title`, the tested email at a seeded position 2 to 6 (unread), and these pages: `/` the list; `/email` the tested email (bar with "Inbox" back link, Reply, Report spam and Delete; sender name and address, "to me", time; then the cleaned body in `<div class="mail">` with its scoped CSS); `/email/reply` a compose page (To, "Re: subject", a text box, Send in a `<form method="post" action="/email/sent">`, Discard back to `/email`); `/email/sent` "This study never sends email."; `/email/spam` "Moved to spam." and `/email/deleted` "Deleted.", each with a link back to `/`; `/email/link/N` "This link opens HOST in your browser. In this study it goes no further." with Back; `/other/N` each filler with a Back link. Pages are HTML entries in `files` (mime `text/html`); pictures at `/f/cid/N` and `/f/r/N` (fetched images matched by `SubjectFile.source`)
  - desktop (1280 wide): a top bar with the word "Mail" and a search box, a left list of folders (Inbox with the unread count, Starred, Sent, Drafts, Spam, Trash), rows of sender, "subject — preview" and time; phone (390 wide): rows of a round initial, sender and time, subject on one line, preview on two lines
  - `@media (prefers-color-scheme: dark)` darkens the mail app's own parts; the email body keeps its own colours unless its CSS has a dark rule
  - no `<script>` anywhere; system fonts; radius at most 12px; neutral grey and one blue; no logo
- [ ] **Step 1: Write the failing tests:**
  - the list has 9 rows; the tested subject and preview appear once; the same seed gives byte-identical HTML twice; another seed moves the tested row or changes a filler
  - `fillers` returns 8 distinct senders and never the tested subject; no filler text matches a list of real brands (Gmail, Google, Outlook, Microsoft, Apple, Amazon, Netflix, PayPal, Facebook, LinkedIn)
  - `/email` contains the cleaned body inside `.mail`, the bar links and no `<script`; a `cid:` picture is served from `/f/cid/1`; a remote image with a fetched file of the same `source` is served from `/f/r/1`, one without is an "Image not shown" box
  - `/email/reply` has a form posting to `/email/sent` with a Send button
  - Review focus 5: a 200-character subject with "🎉" and Hebrew text gives a phone row with `white-space:nowrap`, `overflow:hidden`, `text-overflow:ellipsis` and `min-width:0` on its flex children, and no fixed width over 390 in the phone scene
  - Review focus 4: `cid.eml` drawn through `emailOf` shows its inline picture
- [ ] **Step 2:** Run `npx vitest run` in `packages/scenes`. Expected: FAIL.
- [ ] **Step 3:** Implement; write `fillers.json` by hand (varied: friends, a school, a gym, a utility bill, a local shop, newsletters, calendar invites, colleagues, other pitches for the work inbox).
- [ ] **Step 4:** Scenes tests pass, including the page scene's.
- [ ] **Step 5:** Commit "Email: an inbox scene with 8 other emails".

### Task 9: The runner plays email tests

**Files:**
- Modify: `apps/runner/src/subject.ts` (`subjectFiles` keeps `.eml`, `.html` and fetched images for inbox kinds; `scenes(subject, files, email?)`; `subjectAuditor` reads `scene.read`, adds email checks), `apps/runner/src/worker.ts` (builds `email` with `emailOf`, passes `nodeDns()`, gives `look.dark` to the browser), `apps/runner/src/browser.ts` (`CloudBrowser.open(…, scene?, colorScheme?: "light" | "dark")` sets the context's `colorScheme`), `apps/runner/src/mac.ts` (`--check` also reads and cleans a tiny inline .eml and prints `email: <subject>, <n> characters`), `apps/runner/package.json` (`@climbos/email`)
- Test: `apps/runner/test/subject.test.ts`, `apps/runner/test/email.test.ts`

**Interfaces:**
- Consumes: Tasks 2 to 8; `Dns` (Task 7).
- Produces: `subjectAuditor(engine, scene, kind, subject, o?: { dns?: Dns }): Auditor`: for a scene with `read`, opens `SCENE_URL` + `read` for text and both pictures; checks are `kind.checks(subject)` plus, with `scene.email`, `contentChecks(email, { type, brand })` and `authChecks(email, { dns, type })` (`brand` is the run's stored host, carried as `subject.fields.brand`, set by Task 11).

- [ ] **Step 1: Write the failing tests** in `email.test.ts` (WebKit, fake brain, fake `Dns`):
  - a newsletter subject from `signed.eml` plays one reader who clicks the tested row and leaves; the visit's steps reach `/email`, and `inboxActs` says `opened`
  - Review focus 1: with `hostile.html` as the email, no request leaves the scene host (count through the route handler) and a screenshot's top 56 px match the bar's colour
  - the audit's page text is the email's text, not the inbox list, and its checks include `spf`, `dkim`, `spamWords` with the fake DNS answers
  - a reader with `look: { dark: true }` gets `prefers-color-scheme: dark` (`matchMedia` true in the page)
  - pressing Send on `/email/reply` is stopped (`stoppedAt` set) and `/email/sent` is never requested
- [ ] **Step 2:** Run `npx vitest run test/email.test.ts` in `apps/runner`. Expected: FAIL.
- [ ] **Step 3:** Implement. Website and page tests take today's path unchanged.
- [ ] **Step 4:** Runner suite passes. Then `node apps/runner/helper.mjs <tmp>/player` and the `--check` line from `scripts/check.mjs`. Expected: the output has the `email:` line, proving postal-mime, sanitize-html, htmlparser2 and postcss are packed. If esbuild leaves any of them external or one reads files at run time, copy it in `helper.mjs` like `axe-core`.
- [ ] **Step 5:** Commit "Email: the runner plays inbox scenes and runs the email checks".

### Task 10: Cloud: email files and three-side subject comparisons

**Files:**
- Modify: `apps/cloud/convex/assets.ts` (`sources`), `apps/cloud/convex/runs.ts` (`create` and `startRuns` rules, `ownFiles`, `fetchedFiles`), `apps/cloud/table.ts` (web may call `assets.sources`)
- Test: `apps/cloud/test/email.test.ts`

**Interfaces:**
- Produces:
  - `assets.sources({ token, team, ids }) => { id: string; mime: string; url: string }[]`: members and up, the team's own assets with mime `message/rfc822` or `text/html`, at most 10 ids
  - `ownFiles(body)` (subject files without `source`, at most 10) and `fetchedFiles(body)` (with `source`, at most 20) replace the single 10-file rule; `runs.asset` still hands out any file the subject names
  - `runs.create` accepts `more` of length 1 with `relation: "versions"` when every body's subject type is `newsletter` or `coldEmail` (three sides: 0, 1, 2); anything else keeps "Compare with up to three competitors."
- [ ] **Step 1: Write the failing tests:** a member gets a URL for their team's .eml and nothing for a PDF or another team's file; a viewer is refused; a newsletter run with 10 own files and 20 fetched images starts, 11 own files or 21 fetched are refused; a versions comparison of three newsletter bodies starts with sides 0, 1, 2 under one `pair`; three website bodies as versions are refused with the old message.
- [ ] **Step 2:** Run `npx vitest run test/email.test.ts --exclude "**/preview.harness*"` in `apps/cloud`. Expected: FAIL.
- [ ] **Step 3:** Implement. **Step 4:** Cloud suite passes.
- [ ] **Step 5:** Commit "Email: cloud reads email files and runs three-side subject comparisons".

### Task 11: Starting an email test on the server

**Files:**
- Modify: `apps/web/src/server/link.ts` (`fetchPublic`; `fetchLink` keeps its behaviour on top of it; `shownFor(kind)`), `apps/web/src/server/tests.ts` (`subjectOf` for inbox kinds, `Who.macEmails`, `NO_EMAILS`), `apps/web/src/server/actions.ts`, `apps/web/src/app/api/v1/[...path]/route.ts`, `apps/web/src/app/api/mcp/route.ts` and `apps/web/src/server/assistant.ts` (wherever subject types are listed in words, list Page, Newsletter and Cold email)
- Create: `apps/web/src/server/email-images.ts`, `apps/web/src/server/email-start.test.ts`, `apps/web/package.json` (`@climbos/email`)

**Interfaces:**
- Consumes: Task 4 (`emailOf`, `remoteImages`), Task 10 (`assets.sources`, file caps).
- Produces:
  - `fetchPublic(typed: string, o: { allowed(mime: string): boolean; most: number; seconds: number; accept: string }): Promise<{ bytes: Uint8Array; mime: string; charset?: string; name: string }>` (the checked, pinned, redirect-checked fetch of `link.ts`)
  - `fetchImages(urls: string[]): Promise<{ url: string; bytes: Uint8Array; mime: string }[]>`: 4 at a time, 10 s each and 25 s in all, 2 MB each, mime from the response and confirmed by the file's first bytes (PNG, JPEG, GIF or WebP signature); failures are left out
  - `subjectOf` for a kind with `inbox`: fields allowed are `preview`, `fromName`, `fromAddress`, `format` (`text` or `html`), `seed`, `brand` (others refused); needs text, one .eml or .html, or a link (`text/html` stored as a `.html` asset); reads each email file through `assets.sources`; the subject line is `title`, else the .eml's Subject, else "Add the subject line."; the From address is `fields.fromAddress`, else the .eml's From, else "Type the address this email is sent from."; an address that isn't `name@domain.tld` is refused; sets `seed` (8 random hex) when missing and `brand` to the test's host; fetches `remoteImages` (relative ones against the link) and keeps each as an asset with `source`
  - `prepare` refuses an email test on a Mac or chat app without `who.macEmails`: "This Mac can’t play email tests yet. Update climbOS, or run the test on climbOS servers."
- [ ] **Step 1: Write the failing tests** (mocked `fetch` and cloud, as in `tests.test.ts`):
  - pasted HTML with a title, preview and From prepares `subject.type === "newsletter"`, `fields.seed` of 8 hex digits and `fields.brand` the host
  - an .eml without a typed subject or From takes both from the file; with neither, the plain sentences above
  - Review focus 2: images at a name that resolves to `127.0.0.1`, one redirecting to `http://169.254.169.254/`, an `image/svg+xml`, `text/html` served as `image/png`, a 3 MB PNG and a hung server are all left out, a good PNG is kept with its `source`, and `subjectOf` returns within 30 s (fake timers)
  - 25 remote images keep the first 20; a 1×1 pixel is never fetched
  - a Mac start of a cold email without `macEmails` fails with the sentence above; a Page test is unchanged
- [ ] **Step 2:** Run `npx vitest run src/server/email-start.test.ts` in `apps/web`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Web tests pass, including `tests.test.ts`; typecheck clean.
- [ ] **Step 5:** Commit "Email: the server starts newsletter and cold email tests".

### Task 12: New test: the Newsletter and Cold email forms

**Files:**
- Create: `apps/web/src/screens/new-test-email.tsx`, `apps/web/src/screens/new-test-email.test.tsx`
- Modify: `apps/web/src/lib/test-types.ts` (`LOOKS`), `apps/web/src/screens/app.ts` (`DraftSubject.fields?: Record<string, string>`; `Draft.confirm?: boolean | null`, `Draft.template?: string`), `apps/web/src/screens/new-test-types.tsx` (`subjectStart` sends fields; `againOf` keeps fields and drops files with `source`; `MacInfo.emails`; `macPlays`), `apps/web/src/screens/new-test.tsx` (shows `EmailForm` for inbox kinds), `apps/web/src/lib/uploads.ts` (`mimeOf`), `apps/web/src/ui/icons.ts` (`newspaper`, Font Awesome Pro 7 Sharp Regular, from the metadata named at the end of this plan), `apps/mac/App/Shell.swift` (`info` gains `"emails": true`), `apps/mac/CHANGELOG.md` (unreleased: "Plays newsletter and cold email tests.")

**Interfaces:**
- Consumes: Task 11 inputs; `parseEml` (Task 4).
- Produces:
  - `LOOKS.newsletter = { title: "Newsletter", note: "Readers find it in their inbox", icon: "newspaper", shows: ".eml or .html files, or pasted text" }`, `LOOKS.coldEmail = { title: "Cold email", note: "The people you target find it in a busy work inbox", icon: "paper-plane", shows: ".eml or .html files, or pasted text" }`
  - `mimeOf(file: File): string`: `file.type`, or by extension `.eml` → `message/rfc822`, `.html`/`.htm` → `text/html`
  - `macPlays(type: SubjectType, info: MacInfo): boolean` (website always; page `info.pages`; newsletter and cold email `info.emails === true`); `offersMac` and `waitsForMac` use it, and `tests.start` / `tests.startAudiences` send `macEmails: macPlays(type, info) || undefined` beside `macPages`
  - `prefill(bytes: Uint8Array): Promise<{ title?: string; preview?: string; fromName?: string; fromAddress?: string }>`: what an added .eml fills in, only into empty fields
  - `emailWhy(d: Draft): string | null` ("Add the subject line.", "Type the address this email is sent from.", "Paste the email or add an .eml or .html file.", plus the upload states `pageWhy` already has)
  - `EmailForm({ d, set, add, remove, retry })`: section "The email": Subject line (`Field`, 200), Preview text (`Field`, 200, note "The words inboxes show after the subject. Leave empty to use the email's first words."), From name and From address (two fields in a row), a `Segmented` "Paste text | Paste HTML" over one `TextArea`, `FileDrop` with `.eml` and `.html` ("An .eml file gives the most checks: its headers show DKIM and List-Unsubscribe."), and "Or a link to the web version" (`Field`). Section "Which website is this for?" prefilled from the From domain when empty. The Quick check row as in `PageForm`.
- [ ] **Step 1: Write the failing tests:** the picker lists Website, Page, Newsletter, Cold email; choosing Newsletter shows the email form; Start is disabled with each `emailWhy` reason in turn; dropping `signed.eml` fills subject, From name and address but not a field already typed; `mimeOf` of `a.eml` with empty type is `message/rfc822`; `macPlays("coldEmail", { pages: true })` is false and with `emails: true` is true; `againOf` of a run whose subject has a fetched image leaves that file out and keeps `fields`.
- [ ] **Step 2:** Run the web tests for these files; FAIL.
- [ ] **Step 3:** Implement with the kit's `Field`, `TextArea`, `Segmented`, `FileDrop`, `Card`, `Row`, `Switch`.
- [ ] **Step 4:** Web tests pass; `apps/mac/Scripts/xc.sh test` passes (add the key to any test that lists `info`).
- [ ] **Step 5:** Commit "Email: New test forms for newsletters and cold emails".

### Task 13: The report for email tests

**Files:**
- Create: `apps/web/src/screens/inbox-card.tsx`, `apps/web/src/screens/inbox-card.test.tsx`
- Modify: `apps/web/src/screens/report.tsx` (Overview shows `InboxCard` for inbox kinds, above the figures), `packages/engine/src/report.ts` (export: an "In the inbox" section from `inboxFigures` for inbox kinds)

**Interfaces:**
- Consumes: `inboxSummary`, `inboxActs`, `inboxFigures`, `Kind.caveat` (Task 2, 3).
- Produces: `InboxCard({ run }: { run: Run })`: four stat tiles in Inter tabular figures, "Opened it" (`4 of 10`), "Started a reply", "Reported spam", "Clicked a link"; under them, faces of who opened in order of `openedAt`; the caveat as the card's note. The Checks tab needs no change: it lists areas by `ids("check")`, so the new areas show with their titles.
- [ ] **Step 1: Write the failing tests:** a newsletter run with 2 of 4 openers renders "2 of 4" and the caveat; a website run renders no card; the export of a newsletter run has "In the inbox"; the export of the examples run is byte-identical to the pinned hash.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** Engine and web suites pass.
- [ ] **Step 5:** Check in the local preview (`.claude/launch.json` "climbos-preview", harness on 127.0.0.1:3299): start a newsletter quick check from `newsletter.html`, watch the reader replay go from the inbox into the email, open Checks. Screenshots on web and at the Mac window width (1180 px) for the owner.
- [ ] **Step 6:** Commit "Email: the report shows what happened in the inbox".

### Task 14: Confirmed findings in the engine

**Files:**
- Modify: `packages/engine/src/types.ts` (`Setup.confirm`, `Run.confirm`), `packages/engine/src/run.ts` (`confirmPass`, `report`), `packages/engine/src/analyst.ts` (`sameProblems`), `packages/engine/src/spread.ts` (`confirmPeople`), `packages/engine/src/claude.ts` (`estimateConfirm`), `packages/engine/src/figures.ts` (`seenNote`)
- Create: `packages/engine/src/confirm.test.ts`

**Interfaces:**
- Produces:
  - `Setup.confirm?: { personas: Persona[] }`; `Run.confirm?: { visits: Visit[]; findings: Finding[]; failed?: string }` (kept in the run's body, not in `visits`, so every count, grade and group stays on the first group)
  - `confirmPeople(all: Persona[], used: Persona[]): Persona[]`: `quickPeople` of the people not in `used`; when fewer than 3 are left, `quickPeople(all)`
  - `estimateConfirm(use: ModelUse): number`: `estimateJob` of situations, visitors, report and check for 3
  - `Analyst.sameProblems(main: Finding[], second: Finding[]): Promise<Set<string>>`: one call on the check model, schema `{ seen: [{ finding: <main id enum>, same_as: <second id enum> }] }`, system text: "Two groups of simulated readers tried the same thing. For each finding of the first group, say which finding of the second group describes the same problem, if any." Returns the main ids that were matched.
  - `RunEngine`: after the first group's visits, when `setup.confirm` is set, writes reasons for the 3 (motivation mode), plays them as visits `C01`–`C03` (screens `C01-00.jpg`…) with progress detail "A second group of 3 checks the findings", and keeps them in `run.confirm.visits`. In `report()`, after `settle`: analyses the second group alone as a quick check (the same `analyse`, on `{ ...run, visits: confirm.visits, setup: { ...setup, quick: true, confirm: undefined } }`), keeps its findings in `run.confirm.findings`, then sets `seen` to 2 on matched findings and 1 on the rest. A failure here sets `run.confirm.failed` and leaves `seen` unset; the report stands.
  - `seenNote(run): string | null`: "4 of 6 findings were seen by a second group of 3 people too." or, with `failed`, "The second group couldn’t be compared, so findings aren’t marked." Null without `run.confirm`.
- [ ] **Step 1: Write the failing tests** (fake brain, fake browsers, as in `speaks.test.ts`): a run without `confirm` sends exactly the requests it sends today (recorded fixtures unchanged); with `confirm`, 3 more visits are played and stored in `run.confirm.visits`, `completed(run)` and `scorecard(run)` are the same as without; a matched finding has `seen: 2`, an unmatched one `seen: 1`; a failing `sameProblems` leaves `seen` unset and sets `failed`; `confirmPeople(builtIn[0].people, quick)` shares nobody with `quick`; `estimateConfirm` is positive and below `estimate(use, 3)`.
- [ ] **Step 2:** Run `npx vitest run src/confirm.test.ts` in `packages/engine`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Engine suite passes; website mark and fixtures unchanged.
- [ ] **Step 5:** Commit "Confirmed findings: a second group of 3 checks what the first found".

### Task 15: Confirmed findings in the app

**Files:**
- Create: `apps/web/src/screens/seen-tag.tsx`, `apps/web/src/screens/seen-tag.test.tsx`
- Modify: `apps/web/src/server/tests.ts` (`startInput.confirm`, `prepare` picks the people; `runs.create` gets `visitors` plus the 3), `apps/web/src/screens/new-test.tsx` (the switch and the cost), `apps/web/src/screens/report.tsx` (`FindingCard` header, Overview note), `packages/engine/src/report.ts` (export: the tag after the severity and the note, only when `run.confirm` exists)

**Interfaces:**
- Consumes: Task 14.
- Produces:
  - `startInput.confirm?: boolean`; `prepare` refuses it with a comparison or an audience test: "Confirming findings works with one test of one group."
  - `confirmDefault(type: SubjectType, kind: Draft["kind"]): boolean` (the New test kind from `screens/app.ts`, not the engine's `Kind`): true only for a quick check of a newsletter or cold email
  - New test: a Row "Confirm findings", note "3 more people try it, and findings both groups hit are marked. About $X more." with `X = estimateConfirm(use)` (× 1.5 on credit); the cost estimate and the default spending limit include it; `Draft.confirm` null means `confirmDefault`
  - `SeenTag({ seen }: { seen: 1 | 2 })`: Tag "Seen twice" (green) with tooltip "A second group of 3 people ran into it too."; Tag "Seen once" (gray) with tooltip "Only the first group ran into it. Rare problems can still be real."
- [ ] **Step 1: Write the failing tests:** `confirmDefault("newsletter", "quick")` is true, `("website", "quick")` and `("newsletter", "full")` false; a prepared quick newsletter has 3 people in `setup.confirm` none of whom are in `setup.personas`; `confirm` with `other` fails with the sentence; `SeenTag` renders both texts; a report of a run without `confirm` shows no tag (existing report tests unchanged).
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** Engine and web suites pass.
- [ ] **Step 5:** Commit "Confirmed findings: the switch, the cost and the tags".

### Task 16: Fix and test again: writing subject lines and starting the comparison

**Files:**
- Create: `apps/web/src/server/rewrite.ts`, `apps/web/src/server/rewrite.test.ts`
- Modify: `apps/web/src/server/tests.ts` (`subjectVersions`), `apps/web/src/server/actions.ts` (`tests.subjectOptions`, `tests.compareSubjects`), `apps/web/src/server/people.ts` (`Act.kind` gains `"rewrite"`), `apps/web/src/screens/spending.tsx` (`TYPE_NAME.rewrite` "Subject lines")

**Interfaces:**
- Consumes: `Finding.part` (Task 3), `spamWords` (Task 6), three-side versions (Task 10), `gateway`.
- Produces:
  - `type SubjectOption = { subject: string; preview: string; why: string }`
  - `canRewrite(run: Run, f: Finding): boolean`: an inbox kind, a finished run, `f.part` is `subject` or `preview`
  - `writeSubjects(brain: Brain, model: string, input: { subject: string; preview: string; text: string /* first 3,000 characters */; finding: Finding; quotes: string[]; audience: string }, signal: AbortSignal): Promise<SubjectOption[]>`: one call, schema of exactly 2 options; the system text says: keep to what the email says (no new facts, numbers, discounts or names), at most 60 characters for the subject and 140 for the preview, no spam words, two different approaches, `why` in one plain sentence. Options over the limits, equal to the original (ignoring case and spaces) or with a spam word are sent back once with the reason; what is still wrong is dropped; none left fails "climbOS couldn’t write better subject lines this time. Try again."
  - `tests.subjectOptions({ uuid, finding })` → `{ original: { subject, preview }, options: SubjectOption[], people: number, estimate: number }` on the team's `prepare` model through `gateway(token, team, act("rewrite", "Wrote subject lines"))`; members and up
  - `subjectVersions(who, uuid, options: { subject: string; preview: string }[] /* 1 or 2, edited by the person */)`: refuses anything `canRewrite` refuses; the sides are the original subject and the options, each a copy of the stored setup with `title` and `fields.preview` changed and everything else the same: people, `fields.seed`, files, `quick`, models, `situations` from the original visits' reasons, no `confirm`; starts them with `runs.create` as `relation: "versions"` (`other` and `more`), the spending limit split evenly like `prepareAudiences`
- [ ] **Step 1: Write the failing tests** with a fake brain: two good options come back as given; one 75-character option and one with "act now" are sent back once, and the reply's good ones are kept; both bad twice fails with the sentence; `canRewrite` is false for a website run and for a `body` finding; `subjectVersions` with two options creates sides whose setups differ only in `subject.title` and `subject.fields.preview`, share `situations` taken from the original visits, and sum to at most the limit; a viewer is refused; a chat-made run asks for credit the way `retest` does.
- [ ] **Step 2:** Run `npx vitest run src/server/rewrite.test.ts` in `apps/web`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Web tests pass.
- [ ] **Step 5:** Commit "Fix and test again: climbOS writes two subject lines and tests them with the same people".

### Task 17: Fix and test again in the report and the comparison

**Files:**
- Create: `apps/web/src/screens/fix-again.tsx`, `apps/web/src/screens/fix-again.test.tsx`
- Modify: `apps/web/src/screens/report.tsx` (`FindingCard`: "Fix and test again" button when `canRewrite`, members and up), `apps/web/src/screens/pair.tsx` (names and the inbox figure), `packages/engine/src/versus.ts` (`sideNames` for subject versions)

**Interfaces:**
- Consumes: Task 16 actions, `inboxVersusFigures` (Task 2).
- Produces:
  - `FixAgain({ uuid, finding, onClose })`: a `Sheet` "Fix and test again": a progress bar while the options are written ("Writing two subject lines"), then three rows (Original, read-only; Option A and Option B as editable subject and preview `Field`s with their `why` under them), the line "The same N people read all three. About $X." and Start; after start it goes to the comparison page
  - `sideNames` for `relation: "versions"` when the runs have an inbox kind: `"Original"`, `"Option A"`, `"Option B"`; `pairName` gives "HOST, subject lines"; each side shows its subject line under its name
  - the comparison page shows `inboxVersusFigures` above the usual figures for inbox kinds: opened, replied and spam per side, then a row per person with a mark under each side they opened, then "Only people who finished every side are compared." when `dropped > 0`, then the caveat
- [ ] **Step 1: Write the failing tests:** the button shows on a `part: "subject"` finding of a finished newsletter for a member and not for a viewer or a `body` finding; the sheet shows the progress bar until the options come, then three rows, and Start is disabled while an option is empty or over 60 characters; `sideNames` for three newsletter runs gives Original, Option A, Option B; the pair page for three newsletter runs renders the per-person table and the caveat.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** Engine and web suites pass.
- [ ] **Step 5:** Check in the local preview: from a subject-line finding, write options, edit one, start, open the comparison when it finishes. Screenshot for the owner.
- [ ] **Step 6:** Commit "Fix and test again: from a subject-line finding to a three-way comparison".

### Task 18: Built-in people get work and media profiles

**Files:**
- Modify: `packages/engine/shared/engine.json` (`personas`: `media` on all 50), `packages/engine/shared/us.json` (`us-professionals` and `us-small-business`: `work` and `media`; `us-shoppers` and `us-mix-1`: `media`)
- Create: `packages/engine/src/built-in-profiles.test.ts`

**Interfaces:**
- Produces: data only. Each value is chosen by hand to fit the person's occupation, age and country (an owner of a bakery: `level: "owner"`, `industry: "food and drink"`, `companySize: "1-10"`, `buys: "decides"`). Inbox load follows the job and attention trait, networks follow age and job; never gender or income.
- [ ] **Step 1: Write the failing tests:** every person in those groups has the fields, each value in its allowed list; in each group of 20 or more every inbox value is at least 15%; at least 5 different networks appear in each group; `promptsMark()` is `1b556a5b8b6d6533` and the page mark `7136afd0365bde2c`; `speaks.test.ts` fixtures unchanged.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Fill in the data. **Step 4:** Engine suite passes.
- [ ] **Step 5:** Commit "People: work and media profiles for the built-in groups email tests use".

### Task 19: Templates for newsletters and cold emails

**Files:**
- Create: `apps/web/src/lib/templates.ts`, `apps/web/src/lib/templates.test.ts`
- Modify: `apps/web/src/screens/new-test-email.tsx` (a "Start from a template" `Tiles` above the email section, for the chosen type)

**Interfaces:**
- Consumes: `Draft` (Task 12), `confirm` (Task 15), the groups of Task 18.
- Produces:
  - `type Template = { id: string; type: "newsletter" | "coldEmail"; title: string; note: string; set: string; count: number; devices: Devices; quick: boolean; confirm: boolean }`
  - `TEMPLATES: Template[]`:

| id | type | title | group | count | devices | quick | confirm |
|---|---|---|---|---|---|---|---|
| `monthly-newsletter` | newsletter | Monthly newsletter | `built-in` | 10 | mixed | no | yes |
| `sale-newsletter` | newsletter | Sale or promotion | `us-shoppers` | 10 | phone | no | yes |
| `product-update` | newsletter | Product update | `us-professionals` | 10 | mixed | no | no |
| `newsletter-quick` | newsletter | Quick subject check | `us-mix-1` | 3 | mixed | yes | yes |
| `cold-first` | coldEmail | First cold email | `us-professionals` | 10 | desktop | no | yes |
| `cold-follow-up` | coldEmail | Follow-up email | `us-professionals` | 10 | desktop | no | no |
| `cold-small-business` | coldEmail | To small-business owners | `us-small-business` | 10 | mixed | no | yes |
| `cold-quick` | coldEmail | Quick check | `us-professionals` | 3 | desktop | yes | yes |

  - `templatesFor(type: SubjectType): Template[]`; `applyTemplate(d: Draft, t: Template): Draft` sets `set`, `sets: []`, `count`, `devices`, `kind` (quick or full), `confirm` and `template`, and leaves the email itself as typed
- [ ] **Step 1: Write the failing tests:** each template's group exists in `builtIn`; `applyTemplate` of `sale-newsletter` gives `set: "us-shoppers"`, `devices: "phone"`, `count: 10`, `kind: "full"`, `confirm: true` and keeps `subject`; no template text mentions gender or income; the form shows the four tiles for Newsletter and four others for Cold email.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** Web tests pass.
- [ ] **Step 5:** Commit "Templates for newsletters and cold emails".

### Task 20: Hand-off

- [ ] **Step 1:** Run `pnpm check` (it now includes `packages/email` and the helper's `email:` line). Expected: every step ✓.
- [ ] **Step 2:** Try one real test of each type on the local stack with the owner's own newsletter .eml (no real Claude in automated tests; this one is by hand and only with the owner's OK for the spend).
- [ ] **Step 3:** Update `HANDOFF.md`: Features (newsletter and cold email tests, email checks, confirmed findings, fix and test again, templates), Current state, Next steps (deploy order; Mac release with `emails: true`; phase 3 plan), Change log. Commit "Test types phase 2: hand-off".
- [ ] **Step 4:** Ask the owner before deploying (Convex, then Fly runner, then Vercel) and before the Mac release.

> Controller note: the Font Awesome Pro metadata with sharp regular paths is at "/Users/faisalislam/Library/CloudStorage/Dropbox/Font Collection/Font Awesome/Font Awesome 7/fontawesome-pro-plus_v7.3.0_desktop 2/metadata/icon-families.json" (icons go into apps/web/src/ui/icons.ts as [viewBox, path]).
