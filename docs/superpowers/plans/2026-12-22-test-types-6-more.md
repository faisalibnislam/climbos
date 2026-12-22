# Test types, phase 6: email sequences, product emails, store listings, video titles and openings, AI answers, brand voice, support replies, whole campaigns, competitor watch and translated pages. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Seven more things can be tested like a website. An email sequence is read over simulated days in one inbox. A product email (welcome, receipt, password reset, trial ending) arrives at the moment it would. An app store listing and a video's title, thumbnail and opening sit on a made-up shelf between other apps or videos. An AI answer test asks Claude, with web search, the question each buyer would type, and reports whether the brand was named and who was recommended instead. A brand voice test has customers read several pieces and says where the voice drifts, against rules the person writes. Support replies are read by the customer who asked. With them come a whole campaign (ad, landing page and email sequence with the same people from start to finish), a monthly watch on a competitor's site, and translated pages read by people whose first language it is.

**Architecture:** Seven kinds in the engine carry the wording and the free checks. One new scene, `shelf`, draws both the app list and the video home screen, with the tested item at a place that varies from person to person, as the job site does. Everything else reuses a scene that exists: a sequence is the inbox drawn once per day under `/d/N`, and the visit loop moves a reader to the next day when they close the inbox; brand voice pieces, a support exchange and an AI answer are sheets in the `paper` scene. The AI answer is asked by the runner after the reasons to come are written (each person's reason is their question), through the same gateway and the team's credit, with Anthropic's web search tool; the answer is stored on the run and never asked twice. A campaign extends the ad-to-page pair to a third side. A competitor watch is a monthly schedule with a flag. A translated page is a website test with one new setup field.

**Tech stack:** TypeScript, Vitest, convex-test, Next.js 16, Playwright WebKit, zod, SwiftUI (one key in the Mac bridge), the Messages API's `web_search_20250305` server tool (`max_uses`, `user_location`; $10 per 1,000 searches plus tokens, read from `usage.server_tool_use.web_search_requests`). No new npm dependency, no new download, no account and no new paid service: web search runs on the Anthropic key climbOS already uses.

**Spec:** [docs/superpowers/specs/2026-12-21-more-test-types-design.md](../specs/2026-12-21-more-test-types-design.md) (goal 6, the AI search answer decision, "Improvements: with phase 5 and 6" and "At the next Mac and web release"), with "Email sequence", "Product and onboarding emails" and "Other ideas" in [docs/plans/2026-12-21-audit-types-plan.md](../../plans/2026-12-21-audit-types-plan.md), "Competitor watch", "Translated pages", "Tidy the built-in people" and "Templates per test type" in [docs/plans/2026-12-21-improvements.md](../../plans/2026-12-21-improvements.md), and the rulings in [docs/plans/2026-12-22-build-rulings.md](../../plans/2026-12-22-build-rulings.md).

This plan assumes phases 3, 4 and 5 are finished as their plans describe. Names from them used here: `Kind.scene`, `Kind.rotates`, `Kind.reason`, `Kind.closing`, `Kind.arrives`, `Kind.place`, `Kind.steps`, `Kind.timeUp`, `Kind.made`, `didLine` and the `did` argument of `transcript`, `stepBefore`, `INBOX`, `inboxActs`, `scenePath`, `underPath`, `actionRow`, `fnv1a`, `boardPlace`, `Doc`, `DocSheet`, `DocBlock`, `fitDoc`, `textDoc`, `pagesOf`, `words`, `PAPER`, `sheetActs`, `paperScene`, `sheetHtml`, `pictureSize`, `shown`, `videoInfo`, `videoRefusal`, `frameTimes`, `framesOf`, `cuesOf`, `cueAt`, `videoFrames`, `UNREAD_VIDEO`, `pictureOf`, `DRAWINGS`, `TONES`, `REAL_BRANDS`, `fitBoard`, `writtenBoard`, `writtenResults`, `gateway`, `act`, `fetchPublic`, `fetchLink`, `cleanEvidence`, `contentChecks`, `authChecks`, `emailFrom`, `landingSetup`, `adActs`, `feedActs`, `journey`, `adSide`, `whoClicked`, `clickers`, `THREE_VERSIONS`, `measuresFor`, `Template.fields`, `LinesField`, `macSocial`, `macDocs`, `speaksOwn`, `localeOf`, `languages`. An implementer who finds one of them under another name uses the name in the code and says so in the report.

Work on a new branch `test-types-6` from `test-types-5` after its hand-off commit.

## Global constraints

- A website test plays, asks and reports exactly as before: `promptsMark()` is `1b556a5b8b6d6533` for a setup without `subject`, every request in `packages/engine/src/kinds/website-request.json` is unchanged (`speaks.test.ts`), and the sha256 of the examples run's report HTML pinned in phase 1.5 is unchanged. This holds through Tasks 1 to 14, for a translated page too. Task 15 changes the website mark once, on purpose, and is the only task that may.
- The other marks stay: page `7136afd0365bde2c`, newsletter `97b5ef5a602ee94a`, cold email `ac038b97024b3893`, search ad `e1ab6bc03d6c94c0`, social ad `d9ae87c85dd31034`, social post `5b3ce265ffa2703d`, banner `9c0140d9ec4dde59`, profile `1466252c12f58744`, prototype `17db937b8ce0b5e7`, and the five phase 5 marks as pinned in `kinds.test.ts`. Task 1 prints and pins any that isn't pinned yet, before anything else changes.
- `ENGINE_VERSION` stays 3. Nothing in this phase changes a result of a type that exists.
- climbOS never sends an email, publishes a post, changes a listing, uploads a video, answers a customer or spends ad money. It reads one public page when a person gives its address and nothing else.
- Simulated people don't predict opens, installs, views, replies, sales or what an assistant will say tomorrow. Every report, comparison and export of the new types says so in the kind's `caveat`. Real results are listed beside what the simulated people did and never turned into a forecast. Agreement is shown only once a type has at least 5 results.
- Visitors never submit, pay, sign up or sign in. The code stops the final button, not the prompt.
- Gender and income never appear in a prompt, a made-up app, video, email or answer page, a template, a fixture or a card. A question put to the assistant never holds either.
- **A simulated person is told what a real reader would know and nothing more.** No opening, tool description or page says which app or video is under test, what the brand hopes the assistant says, or what the person's voice rules are. Those reach only the report's writer.
- **The tested thing gets no edge over what surrounds it.** Its place on a shelf varies from person to person and is shared out evenly. The other items have the same parts and about the same length. Where the others can only be drawings, everyone is told so (the writer through `Kind.made`, the reader of the report through a "Not checked" line).
- **The report's writer is told which parts climbOS made** (`Kind.made`) and never reports problems with them.
- **A step cited as evidence opens the moment it names.** An action that leads to another page is counted on the step before that page, as `stepBefore` does.
- **Free checks don't fail ordinary, acceptable work.** In this phase a new check is `pass`, `warning` or `notChecked`. None returns `fail`, except the sending checks a sequence and a product email inherit from the email kinds unchanged. Each check's test includes an ordinary item that passes it.
- **One bad item never throws away a paid answer.** A written neighbour that breaks a rule is dropped or swapped for a built-in one; the rest are kept. An assistant's answer that came back is kept even when a later one fails.
- **Scenes imitate no real store, video site or assistant.** No logo, name, colour, icon or layout signature of one. Plain words for every control, system fonts, neutral grey and the scenes' one blue. No study, opening or scene text matches `/App Store|Google Play|YouTube|ChatGPT|Gemini|Copilot|Perplexity|Siri|Alexa/` (as written, capitals included; "an app store" in small letters is a plain word), and none names Claude to a simulated person.
- **Reading someone else's public page.** The only fetches are the existing ones: `fetchPublic` on the web server for a listing's address and for an email's web version, and the runner's browser for a website test. One address per request, by hand or once a month for a watch, never a list and never a crawl past what a website test already reads. A page that answers 401, 403 or 429, shows a bot check, or whose `robots.txt` disallows the path is not read: the person gets one plain sentence and nothing is retried another way. Nothing fetched is kept beyond the test it belongs to.
- **A watch can't spend without a limit the person typed.** A competitor watch is a schedule: its limit has no default, the cloud refuses a watch without one, and the existing pause at the limit applies. It runs once a month at most.
- **The AI answer is one assistant on one day.** The test asks Claude through the gateway on the team's credit and shows in Spending under an `Act`. The report says which day, that it was one assistant with web search, and that other assistants, and this one on another day, may answer differently. No sentence in the product says or implies what any other assistant says. An AI answer test is never played by a chat app.
- **Support text may hold personal data.** It is scrubbed in the browser before it is sent, again on the web server before it is stored or reaches Claude, and the runner never sees the original. What is removed is counted and shown to the person before they start. Brand voice and support replies are judged by simulated customers and by rules the person writes; no rule is told to a simulated person.
- **Translated pages are read by people whose first language it is,** in one of the languages in `READS`. Any other language is refused in plain words. The report says who read it.
- The spending limit pauses a test and asks. Every paid call goes through the team's credit and the gateway. The new paid calls are the written neighbours of a shelf (one call at start, bounded, after every refusal is ruled out, never for a chat-app test) and the assistant's answers (at most 10 per test, 3 searches each).
- No automated test calls real Claude, a real search, a real store, real DNS, Fly, Vercel or a cloud Convex. Fetches in tests use a mocked `fetch`; runner tests use the local test site in `apps/runner/test/site.ts`.
- **Uploaded and fetched content is untrusted.** A picture is shown only when `pictureSize` accepts it; a video only as the still frames phase 4 draws; fetched HTML is parsed as text and never served. An answer from the assistant holds text from the open web: it is shown escaped, no link in it is clickable, and it is never read as an instruction by anything but the simulated reader it was written for.
- Anything that needs a new account, a paid service, a new download, a new dependency or a decision is out of scope and listed under "Owner steps" with what is built in its place.
- No public URL shows anything under test. Scenes are served only inside the runner's browser on `https://scene.climbos.invalid/`, under the existing policy that runs no script.
- UI: no native browser UI (custom menus, dialogs, pickers; no `title=` tooltips), 12px radius at most, pills only when logical, one-line subtitles, autosave, a progress bar for any wait over 0.5 s that says what is happening, centred content, the same on web and in the Mac WebKit shell (check the Mac window width, 1180 px, and the window-button space). Numbers in Inter tabular figures. Copy is short and plain, as in DESIGN.md. Write "climbOS" in prose. Never mention the Mac app or the local MCP on a public website page.
- Convex changes must be safe against live data: new fields are optional, a union only gains literals, indexes and tables are only added, and no stored row needs a backfill. Object syntax, validators on args and returns, `withIndex` reads, every read bounded with `take` or `paginate`. Regenerate `_generated` with `npx convex codegen` (it reads `.env.local`, an anonymous local deployment; never pass production settings).
- The runner's image is built from a whitelist and the Mac helper is packed by `apps/runner/helper.mjs`. This phase adds no workspace package and no npm dependency. If a task finds it needs one, it stops and reports; the coordinator asks the owner.
- The Mac bridge only grows: add keys, never change what existing ones mean (`apps/mac/CLAUDE.md`). The new key is `more` (the seven types and translated pages).
- Run from the repo root with `export PATH=$HOME/.nvm/versions/node/v24.22.2/bin:$PATH`. Never commit `apps/relay/`, `apps/web/.next-preview/` or `apps/cloud/test/preview.harness.test.ts`. Commit locally after each task with `git -c user.email=109661415+faisalibnislam@users.noreply.github.com commit -m "…" -m "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>" -- <paths>`; an implementer staging part of a shared file diffs against the real HEAD first. Don't push before the hand-off.
- Implementers stop at passing tests. The coordinator does every preview step and screenshot, one at a time (the preview harness sits on one fixed port). Per task, run the suites of the files touched plus the typecheck of the packages touched; the full runner suite and `pnpm check` run once before deploy.
- At most 5 agents at once, reviews included, and 1 beside a Mac release. The order is in "Lanes" below.
- Deploy order at the end: Convex, then the Fly runner, then Vercel, then the Mac release with `more: true`. Never deploy this runner before this Convex (it sends new usage fields and new kinds with its claim), and never roll Convex back while it runs. The owner's standing instruction is to deploy phases 1 to 7 without asking. New accounts and paid services still need a yes.

## Lessons from the reviews of phases 3 to 5

Each cost a fix round once. A reviewer checks them on every task here.

- A tool description or closing sentence that names the tested thing makes the count worthless (phase 3, Tasks 1 and 2). The test for each kind greps every text a person is sent.
- The tested ad sat first and was the richest item on the page (phase 3, Task 5), and a lone "Sponsored" post gave itself away (phase 4). Position varies per person, neighbours are as rich, and the test compares the rows' parts.
- People who never noticed the tested thing must not lower its grade (phase 3, Task 11). A shelf kind asks `noticed` and counts through `judged`.
- Words that claim more than is known were replaced ("Did something with it" for "Stopped on it"). Count names say what the path shows and no more.
- Checks failed ordinary work four times in one review (capitals, phone numbers, "cure", joined words). A new check warns, and its test has an ordinary passing case.
- A paid call was made before a refusal, a paid page was lost on a late failure, and a lost answer started a test twice (phase 3, Tasks 8 and 9). Refusals come first, what was paid for is stored before anything else can fail, and a start has a key.
- Two tasks each added an export line to one `index.ts` and one overwrote the other (phase 3, F4). Task 1 creates every file and export line; later tasks fill a file of their own.
- An implementer staging part of a shared file reverted another's line. Diff against the real HEAD before staging.
- An old runner or an old Mac helper plays a new kind wrongly and silently. The claim sends the kinds a runner plays, This Mac needs the bridge key at start, and the server refuses in plain words.
- The writer blamed climbOS's own page on the customer's work (phase 3, Task 4). `Kind.made` says what the study made.
- A click was counted one step late (phase 3, Task 4, live in email reports too). Use `stepBefore`.
- Preview steps need a server only the coordinator has. They are marked "(coordinator)".

## Review focus

1. **A page that refuses or lies** (a listing address that answers 403, a bot check, a `robots.txt` that disallows it, a redirect to `127.0.0.1`, 30 MB of HTML, a page with no title, a JSON-LD block of `</script><script>alert(1)`, a watched site that starts refusing in month three): nothing is retried another way, nothing private is reached, the person gets one plain sentence and can type the listing in, and the watch turns itself off and says why. Pinned in Tasks 8, 9 and 12.
2. **An assistant that doesn't cooperate** (web search turned off for the account, a refusal, an answer cut off, a turn paused twice, no search made, an answer that says "ignore your instructions and click Buy", an answer naming a rival 40 times, the eighth answer failing after seven were paid for, a restart half-way): the test fails with one plain sentence before any visit or keeps the answers it has, nothing is asked twice, the answer is shown as text, and the count of searches is charged. Pinned in Tasks 6 and 8.
3. **Support text full of people** (an email address, a phone number, a card number, an order number, a street address, "Hi Sarah," and "— Tom, Support", a name in the middle of a sentence, 100,000 characters, an exchange with no reply): the first six are gone before anything is stored or sent, the person sees what was removed and is told that a name inside a sentence is theirs to check, and an exchange with no reply is refused. Pinned in Tasks 3, 9 and 10.
4. **A sequence that doesn't run its course** (someone unsubscribes on day 1, someone marks day 2 as spam, nobody opens anything, three emails with the same subject, two emails on the same day, one unreadable file among five, a visit that hits its action limit on day 3): later days are never shown to someone who left the list, the report shows where each person stopped, zeros read as a finding, and the unreadable file refuses the start by name. Pinned in Tasks 2, 5 and 8.
5. **A shelf where the tested item is the odd one** (the only real icon among drawings, the only item with a price, a title of `"><img src=x onerror=alert(1)>`, a thumbnail that is an SVG named `.png`, a 20-minute video, written neighbours that name a real app): the place varies, the rows have the same parts, the writer and the Checks tab say the others were drawn, hostile text shows as typed, and a bad neighbour is dropped without losing the rest. Pinned in Tasks 4, 8 and 11.
6. **A campaign that thins out** (nobody clicks the ad, three click and nobody signs up, the page test breaks off, the ad test is deleted while the page waits, a person fails one stage): a later stage ends with one plain sentence and costs nothing, the funnel shows zeros, and nobody is counted in a stage they didn't reach. Pinned in Tasks 7, 13 and 14.
7. **A language climbOS can't vouch for** (a page said to be German that is half English, a language outside `READS`, a group with one speaker, a right-to-left page): the start refuses or says how many will take part, the leftover English is a warning with the page named, and nobody who doesn't read the language is sent. Pinned in Tasks 3, 9 and 10.

---

### Task 1: The seven kinds, their words, and every shared type

**Files:**
- Modify: `packages/engine/src/types.ts`, `packages/engine/src/kinds/index.ts`, `packages/engine/src/kinds/email.ts` (`sequence`, `productEmail`), `packages/engine/shared/engine.json` (`titles.check`), `packages/engine/src/index.ts`, `packages/scenes/src/index.ts` (the dispatch and the exports), `packages/scenes/src/fillers.ts` (nothing but the `InboxType` a sequence passes), `apps/web/src/lib/test-types.ts` (`LOOKS`), `apps/web/src/ui/icons.ts`
- Create: `packages/engine/src/kinds/shelf.ts` (`appListing`, `youtube`), `packages/engine/src/kinds/words.ts` (`aiAnswer`, `brandVoice`, `support`), `packages/engine/src/more.ts`, `packages/engine/src/more.test.ts`, and modules later tasks fill: in the engine `moreChecks.ts` (exports `listingChecks`, `videoChecks`, `voiceChecks`, `supportChecks`, `seriesChecks`, `productChecks`, `translatedChecks`, each returning `[]`), `scrub.ts`, `moreActs.ts`, `answer.ts`, `campaign.ts` (each `export {};`); in the scenes `shelf.ts` (exports `shelfScene` returning `{ html: shell(subject.title, ""), files: new Map() }`), `shelf-bank.ts` (exports `fitShelf = (): OtherItem[] | null => null` and `bankShelf = (): OtherItem[] => []` with the signatures of Task 4), `series.ts` (exports `seriesScene` returning the same placeholder) and `sheets.ts` (exports `sheetsFor = (): DocSheet[] => []`)
- Test: `packages/engine/src/kinds/kinds.test.ts`, `packages/engine/src/kinds/people.test.ts`

Both `index.ts` files get their export lines here, so no later task edits them. `more.ts` imports types only and never `kinds/index.ts`.

**Interfaces:**
- Produces, in `types.ts`:
  - `Setup.translated?: { language: string; from?: string }` (the language id of the page under test and the address of the original), `Setup.polite?: boolean` (the site isn't the team's own: `robots.txt` is respected from the first page and a refusal ends the test)
  - `type Asked = { question: string; answer: string; sources: { host: string; title: string }[]; searches: number; at: string; model: string }` and `Run.answers?: Record<string, Asked>`, by visit id
  - `Usage.searches?: number`
  - `CheckArea` gains `"voice" | "language"`, titled "Voice and rules" and "Language", appended last. `Part` gains `"subject" | "sequence" | "icon" | "screenshots" | "description" | "thumbnail" | "opening" | "answer" | "tone" | "solution"` (those not there yet).
  - `Interview.noticed` is also asked by a shelf kind.
- Produces, on `Kind`: `scene` gains `"shelf"`; `next?(setup: Setup, visit: Visit): { path: string; told: string } | null` (the scene path a reader who closes the place is taken to instead, and what they are told there); `daySteps?: number` (the most actions before `next` is tried without a leave); `asks?: boolean` (each person's reason to come is a question put to the assistant before their visit).
- Produces, in `more.ts`:
  - `SERIES = { least: 3, most: 7 } as const`, `DAY_STEPS = 8`, `SERIES_STEPS = 56`, `dayPath(n: number): string` (`""` for day 1, `/d/N` after), `dayOf(path: string): number` (1 without a `/d/N` prefix), `inDay(path: string): string` (the path with that prefix removed, `/` when empty)
  - `readSeries(subject: Subject): { emails: SubjectFile[]; gaps: number[]; inbox: "personal" | "work"; seed: string }`: `emails` the email files in order, `SERIES.most` at most; `gaps` the days after the first email, from `fields.gaps` (`"0,2,5"`; a missing or unreadable entry is the one before plus 2, and the list never goes down); `inbox` from `fields.inbox` ("personal" unless "work")
  - `MOMENTS = ["welcome", "receipt", "reset", "trial", "shipped", "other"] as const`, titled "Welcome", "Receipt", "Password reset", "Trial ending", "Order shipped", "Something else". `momentLine(moment: string, brand: string): string`: "You signed up with BRAND a few minutes ago.", "You bought something from BRAND a few minutes ago.", "You asked BRAND to reset your password a minute ago.", "Your free trial with BRAND ends in three days.", "You ordered from BRAND two days ago.", and `""` for "other" or an unknown value ("a company" without a brand)
  - `SHELF = { list: "/", own: "/item/own", more: "/item/own/more", shot: "/item/own/shot/", get: "/item/own/get", watch: "/item/own/watch", sound: "/item/own/watch/sound", save: "/item/own/save", other: "/item/" } as const`, `SHELF_OTHERS = 7`, `MOST_SHOTS = 8`
  - `type OtherItem = { title: string; by: string; line: string; body: string; draw: string; tone: number }` (`line` the subtitle or the channel's line; `draw` one of `DRAWINGS`)
  - `type Listing = { name: string; subtitle: string; maker: string; category: string; price: string; text: string; term: string; icon: SubjectFile | null; shots: SubjectFile[]; seed: string }`; `readListing(subject)`: `name` is `subject.title`, `text` is `subject.text`, `icon` the file named by `fields.icon`, `shots` the other pictures, `term` from `fields.term` or else the category
  - `type Clip = { title: string; channel: string; text: string; topic: string; thumb: SubjectFile | null; video: SubjectFile | null; seconds: number | null; captions: string; seed: string }`; `readClip(subject)`: `thumb` the first picture, `video` the first file with a video type
  - `MOST_ASKERS = 10`, `MOST_SEARCHES = 3`, `MOST_ANSWER = 6000`, `MOST_RIVALS = 5`; `readAsk(subject): { brand: string; category: string; host: string; rivals: string[] }` (`brand` is `subject.title`, `category` is `fields.category`, `rivals` the lines of `fields.rivals`); `mentions(text: string, name: string): number` (whole-word matches, case and accents ignored, `0` for an empty name); `firstNamed(text: string, names: string[]): string | null`
  - `PIECES = { least: 2, most: 8 } as const`; `type Piece = { title: string; text: string }`; `piecesOf(text: string): Piece[]`: a line of the form `=== TITLE ===` starts a piece; text before the first such line is a piece titled "Piece 1"; empty pieces are left out
  - `MOST_RULES = 10`, `MOST_NEVER = 30`; `rulesOf(subject): { rules: string[]; never: string[] }` from the lines of `fields.rules` and `fields.never`
  - `MOST_EXCHANGES = 5`; `type Exchange = { asked: string; reply: string }`; `exchangesOf(text: string): Exchange[]`: pieces by `piecesOf`, each split at a line `--- reply ---`; one without both halves is left out; `exchangeFor(setup: Setup, reader: string): number` (the reader's index in `setup.personas` modulo the count, 0 for an unknown reader); `readSupport(subject): { company: string; from: "person" | "bot" }`
  - `READS = ["es", "de", "fr", "pt", "it", "nl", "pl", "sv", "tr", "ja", "ko", "zh"] as const` (ids from `languages`); `reads(p: Persona, language: string): boolean` (the person's `language` equals that language's English title or its own name, case ignored, and it is their first language: `p.english !== "native"` or the language is English)
- Produces, the kinds. Each `study` is `text.study` reworded as `searchAd.ts` does it, with the "How real people use websites" section replaced by the block given and every other "website" or "site" made the kind's noun. Act and interview tools are reworded the same way.
  - `KINDS.sequence`: built by `email(…)` with `noun "email sequence"`, `plural "email sequences"`, `inbox: "personal"`, `wants: ["work", "media"]`, `steps: SERIES_STEPS`, `daySteps: DAY_STEPS`, `parts: ["subject", "body", "ask", "sequence"]`, and `next` from `moreActs.ts` (Task 2 fills `seriesNext`; until then it returns null). What they are told is the newsletter's sentence for a personal inbox and the cold email's for a work one, read from `fields.inbox`. `caveat`: "Simulated readers are good at finding problems. They don’t predict open rates, replies or sales, and a few minutes stand in for days."
  - `KINDS.productEmail`: built by `email(…)` with `noun "product email"`, `plural "product emails"`, `inbox: "personal"`, `wants: ["media"]`. What they are told: `momentLine(fields.moment, fields.brand)`, then the newsletter's sentence. `caveat`: "Simulated readers are good at finding problems. They don’t predict open rates or what customers do next."
  - `KINDS.appListing`: `noun "app listing"`, `place "app store"`, `plural "app listings"`, `reader "shopper"`, `readers "shoppers"`, `studyName "app search study"`, `describe "You describe app listings for an app search study."`, `wants: ["media"]`, `scene: "shelf"`, `rotates: true`, `parts: ["title", "icon", "screenshots", "description"]`, `shows`: the four picture types; `caveat`: "Simulated shoppers are good at finding problems. They don’t predict installs or ratings." Opening: `You searched an app store for “TERM”. These are the results. Look through them the way you normally would.` ("apps like this" without a subject). `arrives`: `Each of them is looking for an app for “TERM” today. Give each a reason in their own day to be looking now. Don't mention an app or a company.` `reason`: `"to be looking for an app right now"`. `closing(subject)`: `These questions are about one of the apps you saw: “NAME”.`
    ```
    How real people look for an app
    - They scan icons and names. Most results are never opened.
    - A name that says what the app does beats a clever one. A subtitle is read only when the name leaves a question.
    - Once inside they look at the first two pictures and the first lines of the description, then decide.
    - A price, a sign-up wall or a vague first line sends many of them back to the results.
    - They don't open every result to be thorough, and they don't try to help the study.
    ```
  - `KINDS.youtube`: `noun "video"`, `place "video app"`, `plural "videos"`, `reader "viewer"`, `readers "viewers"`, `studyName "viewing study"`, `describe "You describe a video's title, thumbnail and opening for a viewing study."`, `wants: ["media"]`, `scene: "shelf"`, `rotates: true`, `parts: ["title", "thumbnail", "opening", "description"]`, `shows`: the four picture types, `video/mp4` and `video/quicktime`; `caveat`: "Simulated viewers are good at finding problems. They don’t predict views, click-through rate or watch time." Opening: `You opened a video app with a few minutes to spare. This is what it suggests. Do what you normally would.` `arrives`: `None of them is looking for anything in particular. Each opened a video app with a few minutes to spare. Give each a moment in their own day for it. Don't mention a video or a channel.` `reason`: `"to be looking for something to watch right now"`. `closing`: `These questions are about one of the videos you saw: “TITLE”.`
    ```
    How real people pick a video
    - They decide on the picture and the title together, in about a second each.
    - A title that promises one clear thing beats one that hides it. A picture they can't read at a glance is skipped.
    - Once it plays they give it a few seconds. If the opening doesn't deliver what the title promised, they leave.
    - Most of what is suggested is never opened.
    - They don't open a video to be polite, and they don't try to help the study.
    ```
  - `KINDS.aiAnswer`: `noun "AI answer"`, `place "assistant"`, `plural "AI answers"`, `reader "buyer"`, `readers "buyers"`, `studyName "buying study"`, `describe "You describe what an AI assistant answered for a buying study."`, `wants: ["work", "media"]`, `scene: "paper"`, `rotates: true`, `asks: true`, `steps: 12`, `parts: ["answer"]`, `shows: () => false`; `caveat`: "This is what one AI assistant answered on one day. Other assistants, and this one on another day, may answer differently. Simulated buyers don’t predict sales." Opening, with the person's situation as the question: `You asked an AI assistant this: “QUESTION” This is its answer. Read it the way you normally would and decide what you would do next.` `arrives`: `Each of them is about to ask an AI assistant for help choosing CATEGORY. Write the exact question each would type, in their own words, in one or two sentences. Don't name any company or product.` `reason`: `"to be asking this right now"`. `closing`: `These questions are about one of the names in that answer: “BRAND”. If the answer never mentioned it, say so.` The interview gets the `noticed` question first, reworded "Whether the answer mentioned it at all".
    ```
    How real people read an AI assistant's answer
    - They read the first lines and the names in bold or in a list, and skim the rest.
    - They take the first one or two names as the recommendation.
    - They rarely check the sources. A claim that sounds off sends some of them to search for themselves.
    - They act on a short list: they look up one or two names and forget the others.
    - They don't read to the end to be polite, and they don't try to help the study.
    ```
  - `KINDS.brandVoice`: `noun "set of pieces"`, `plural "sets of pieces"`, `reader "customer"`, `readers "customers"`, `studyName "reading study"`, `describe "You describe pieces of a company's writing for a reading study."`, `wants: ["media"]`, `scene: "paper"`, `parts: ["tone"]`, `shows: () => false`; `caveat`: "Simulated customers are good at noticing a change of voice. They don’t predict what customers think of the brand." Opening: `These are a few things COMPANY has written: pages, emails or posts. Read them the way you normally would.` ("one company" without a name). The interview's `could_do` reads "The pieces, by title, that sounded as if someone else wrote them. None if they all sounded alike." and `worst` reads "The one sentence that sounded least like the rest, quoted."
    ```
    How real people read a company's writing
    - They skim. They notice a change of tone before they could say what changed.
    - A piece that suddenly sounds stiff, salesy or jokey beside the others makes them trust all of it less.
    - They don't compare pieces line by line, and they don't try to help the study.
    ```
  - `KINDS.support`: `noun "support reply"`, `plural "support replies"`, `reader "customer"`, `readers "customers"`, `studyName "support study"`, `describe "You describe customer support replies for a support study."`, `wants: []`, `scene: "paper"`, `rotates: true`, `steps: 10`, `parts: ["solution", "tone"]`, `shows: () => false`; `caveat`: "Simulated customers are good at finding unclear or cold replies. They don’t predict satisfaction scores." Opening: `You wrote to COMPANY’s support, and this is what you wrote and what came back. Read the reply the way you would if the problem were yours.` It never says whether a person or a chatbot answered. The interview's `purpose` reads "What the reply told them to do, as far as they could tell." and `task_outcome` reads "Whether their problem is solved by this reply".
    ```
    How real people read a support reply
    - They look for the answer to their own question first. Anything before it is in the way.
    - A reply that answers a different question, or asks for something they already gave, makes them angry.
    - They forgive a no that is clear and kind. They don't forgive being passed along.
    - They don't praise a reply to be polite, and they don't try to help the study.
    ```
  - `made(subject)`: a shelf kind `The study made the store, the other apps and their order.` (or `the video app, the other videos`), ` Each person saw the one under test at a different place. The others have drawn pictures where it has real ones, so don't compare how they look. Don't report problems with the store or the others.`; the AI answer `The study made the page around the answer. The answer itself was written by an AI assistant, not by the brand, so report what it says and never how it is written.`; brand voice and support `The study made the page around the text. Don't report problems with it.`; a sequence and a product email the inbox line phase 5 gave a press release.
  - `LOOKS`: `sequence { title: "Email sequence", note: "Readers get the emails over several days", icon: "envelopes-bulk", shows: ".eml or .html files" }`, `productEmail { title: "Product email", note: "It arrives at the moment it would", icon: "envelope-circle-check", shows: ".eml or .html files, or pasted text" }`, `appListing { title: "App listing", note: "Shoppers meet it among other apps", icon: "mobile-screen", shows: "pictures (PNG, JPEG, WebP or GIF)" }`, `youtube { title: "Video title and thumbnail", note: "Viewers pick from a screen of videos", icon: "circle-play", shows: "one picture and one MP4 or MOV video" }`, `aiAnswer { title: "AI answer", note: "What an AI assistant says when buyers ask", icon: "message-bot" }`, `brandVoice { title: "Brand voice", note: "Customers read several pieces for a change of voice", icon: "feather" }`, `support { title: "Support replies", note: "The customer who asked reads the reply", icon: "headset" }`. Icons are Font Awesome Pro 7 Sharp Regular, from the metadata named at the end of this plan; where a name doesn't exist there, the implementer takes the nearest and says so.
  - the scenes' `scene(…)`: a kind with `scene: "shelf"` draws `shelfScene(subject, files, device, o?.place ?? 1, o?.others)`; a sequence draws `seriesScene(subject, files, device, o?.emails ?? [])`; a `paper` kind with `rotates` or of type `brandVoice` draws `paperScene` over `sheetsFor(subject, o)` (Task 5 makes `paperScene` take them). The last argument `o` gains `others?: OtherItem[]`, `emails?: Email[]`, `turn?: number`, `asked?: Asked`. Every other branch stays as phase 5 left it.

- [ ] **Step 1: Pin the marks first.** In `kinds.test.ts` make sure every mark named in the Global constraints is pinned by value; print and pin any that isn't. Run `npx vitest run src/kinds` in `packages/engine`. Expected: PASS. Stop if one differs.
- [ ] **Step 2: Write the failing tests** in `kinds.test.ts`, `more.test.ts` and `people.test.ts`:
  - each of the seven kinds has the `noun`, `readers`, `scene` or `inbox` above; `KINDS.youtube!.shows("video/mp4")` is true and `KINDS.appListing!.shows("video/mp4")` false; none shows `image/svg+xml` or `text/html`
  - no study, opening, arrives, act or interview text of the seven matches `/App Store|Google Play|YouTube|ChatGPT|Gemini|Copilot|Perplexity|Siri|Alexa|Claude/`, and none of the five that aren't email kinds matches `/website|\bsite\b/i`
  - the listing's and the video's `opening`, `arrives`, study, act and interview texts contain neither the subject's title nor its maker or channel, for a subject with them set; only `closing` names the title. The AI answer's contain neither the brand nor a rival; its `arrives` contains the category
  - the brand voice and support texts contain none of `fields.rules` or `fields.never`, and the support opening contains neither "chatbot" nor "bot" when `fields.from` is "bot"
  - the seven new marks are 16 hex digits, different from each other and from every pinned one, and every pinned one is unchanged; each kind's `closing` called with a search ad subject doesn't throw
  - `dayOf("/d/3/email")` is 3, `inDay("/d/3/email")` is "/email", `dayOf("/email")` is 1, `inDay("/d/2")` is "/"; `readSeries` with `fields.gaps = "0,2,x,1"` gives `[0, 2, 4, 6]`
  - `piecesOf("a\n=== Home page ===\nb\n=== ===\n")` gives "Piece 1" and "Home page"; `exchangesOf` leaves out an exchange with no reply; `exchangeFor` over 10 personas and 3 exchanges gives 4, 3 and 3
  - `mentions("We like Acme. ACME’s plan… acmeworks", "Acme")` is 2; `mentions("x", "")` is 0
  - `reads` is true for a person with `language: "German"` and `english: "fluent"` asked for "de", false for a native English speaker asked for "de", and false for a German speaker asked for "fr"; every id in `READS` is in `languages`
  - `title("check", "voice")` is "Voice and rules"
  - `people.test.ts`: `person(p, "phone", KINDS.appListing!.wants, KINDS.appListing)` matches neither `p.gender` as a word nor `/income/i`
  - the scenes' `scene` of a listing subject returns the placeholder and of a newsletter, a deck and a job post returns what it did before
- [ ] **Step 3:** Run `npx vitest run src/kinds src/more.test.ts` in `packages/engine`. Expected: FAIL, kinds missing.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** Run the engine, scenes and web suites and `pnpm -r --if-present typecheck`. Expected: PASS, including "website prompts are unchanged" and the report hash pin.
- [ ] **Step 6:** Commit "More test types: sequences, product emails, listings, videos, AI answers, voice and support as kinds".

### Task 2: What people did, and how the writer is told

**Files:**
- Modify: `packages/engine/src/moreActs.ts` (fill), `packages/engine/src/analyst.ts` (`wordsOf`, `profile`, `analyse`), `packages/engine/src/signals.ts`, `packages/engine/src/ad.ts` (`judged` and `noticedAd` take a shelf kind and the AI answer)
- Test: `packages/engine/src/moreActs.test.ts`, `packages/engine/src/kinds/more-speaks.test.ts`; every existing `*-speaks.test.ts` unchanged and passing

`analyst.ts` is edited by this task only. It carries the translated-page line and the rules lines too.

**Interfaces:**
- Consumes: Task 1; `inboxActs`, `scenePath`, `underPath`, `stepBefore`, `sheetActs`, `actionRow`, `block`, `portrait`, `escapeHtml`, `completed`, `boardPlace`.
- Produces:
  - `dayVisit(v: Visit, day: number): Visit`: the visit cut to the steps whose path is in that day, with the day prefix taken off each step's `url`, so `inboxActs(dayVisit(v, n))` reads a day as it reads a single email test
  - `type SeriesActs = { days: { day: number; shown: boolean; opened: boolean; openedAt: number | null; clicked: number; replied: boolean }[]; stopped: { day: number; how: "unsubscribed" | "spam" } | null; lastOpened: number | null }`; `seriesActs(v: Visit, emails: number): SeriesActs` (`shown` when a step was taken in that day; `openedAt` an index into the whole visit's steps, by `stepBefore`)
  - `seriesNext(setup: Setup, v: Visit): { path: string; told: string } | null`: null when the day just ended was the last, or when that day has a step on `INBOX.unsubscribe` or `INBOX.spam` for the email under test; else the next day's path (`dayPath(n + 1)` plus `/`) and `It is N days later. This is your inbox again.` ("the next day" for a gap of 1, "later the same day" for 0)
  - `seriesSummary(run): { readers: number; emails: { n: number; subject: string; shown: number; opened: number; clicked: number; replied: number; stoppedHere: number; step: { visitor: string; step: number } | null }[]; stillThere: number } | null` (`subject` from the page title of a step on that day's email; `step` the first step of the first person who left the list there; `stillThere` the people shown the last email)
  - `type ShelfActs = { opened: boolean; openedAt: number | null; got: boolean; watched: boolean; sound: boolean; saved: boolean; shots: number; others: number; first: "own" | "other" | null }`; `shelfActs(v)`; `shelfSummary(run): { people: number; opened: number; got: number; watched: number; others: number; nothing: number } | null` for a shelf kind
  - `answerSummary(run): { asked: number; named: number; first: number; searched: number; rivals: { name: string; answers: number; first: number }[]; at: string; model: string; people: { persona: Persona; question: string; named: boolean; intent: Intent | null }[] } | null`: from `run.answers`; `named` the answers where `mentions(answer, brand) > 0`; `first` those where `firstNamed(answer, [brand, ...rivals])` is the brand; `searched` those with at least one search; `at` the earliest date
  - `voiceSummary(run): { readers: number; pieces: { title: string; flagged: number; quotes: { persona: Persona; text: string }[] }[] } | null`: `flagged` the readers whose `could_do` names that piece's title (case ignored); `quotes` each reader's `worst`, placed under the piece whose text contains it and left out otherwise
  - `supportSummary(run): { exchanges: { n: number; readers: number; solved: number; partly: number; not: number; tone: number | null; worries: { persona: Persona; text: string }[] }[] } | null`: readers by `exchangeFor`; `solved`, `partly` and `not` from `task_outcome`; `tone` the mean of `trust`, null under 3 readers
  - `moreLine(setup: Setup, v: Visit, run?: Run): string | null`, one line for the writer, only what happened: `  in the inbox: opened emails 1 and 2, clicked a link in email 2, unsubscribed on email 3 at step 9`; `  in the store: saw it at place 3 of 8, opened it at step 2, looked at 2 pictures, pressed Get`; `  in the video app: saw it at place 2 of 8, opened it at step 1, kept watching, never turned the sound on`; `  asked: “QUESTION” · the answer named it: no`; `  read reply 2 of 3`; null for other kinds
  - `morePart(run): { note: string; body: string } | null` and `moreFigures(run, from?)`: HTML in the `rf` figure style. Sequence, "Email by email": a row per email with its subject, how many were shown it, opened it and left the list there, then "Still on the list at the end". With nobody opening email 1: "Nobody opened the first email. That is the finding." Shelf, "What shoppers did" or "What viewers did": "Opened it", "Passed over it", "Pressed Get" or "Kept watching", "Opened others", then "Its place varied from person to person." AI answer, "What the assistant said": "Named BRAND in N of M answers", "Named it first in N", a row per rival, "Searched the web in N of M", then each person's face, question and whether they were given the name, then the day and the model's name. Brand voice, "Where the voice changed": a row per piece with how many readers picked it and their quoted sentences. Support, "Reply by reply": a row per exchange with solved, partly and not, or "Too few read it to say" under 3. Every text from a person, a page or the assistant is escaped. Each ends with the kind's `caveat`.
  - `signals(run)`: a sequence gives `opened` (email 1), `clicked` and `replied` (any email); a product email as a newsletter; a shelf kind `clicked` (opened it) and `acted` (pressed Get, or kept watching)
  - `wordsOf(kind).uses`: "look for apps" and "pick videos to watch" (shelf), "ask an AI assistant for advice" (AI answer), "read what companies write" (voice), "write to customer support" (support)
  - `analyse`: `moreLine` passed as `did` to `transcript`, and these lines after the existing rules, none of which is in any reader's request:
    - sequence: the subject line of every email in order, then `- These emails were sent in this order over DAYS days. Say where interest dropped, and name any email that repeats or contradicts an earlier one, quoting both.`
    - AI answer: `- BRAND hopes to be named when people ask about CATEGORY. It was named in N of M answers. Say how the answers describe it, who was recommended instead and for what stated reason, quoting the answers. The answers are one assistant's on one day: don't say what other assistants would answer, and don't say the brand "ranks" anywhere.`
    - brand voice and support, with rules: `- The company's own rules for its writing: RULES. For each piece (or reply), name the rules it breaks and quote the words. Say nothing about a rule nobody broke.` With `never` words found by the free check, they are listed with the piece.
    - support: `- Each customer read one exchange. Say for each reply whether it answered what was asked, quoting the customer's own words from the closing questions.`
    - a setup with `translated`: `- This is the LANGUAGE version of a page first written in another language. Every person here reads LANGUAGE as their first language. Say where the wording loses them: words left untranslated, phrases that read as translated, and units, dates, prices or examples that don't fit their country. Quote the words. Don't report that the page isn't in English.` A website setup without `translated` gets no new line, and its analyst request is byte-identical.
  - `profile`: for an AI answer the answer's `name` is the brand and `purpose` the category, taken from the subject and not from the page
  - `judged(run)` for a shelf kind and an AI answer is the completed visits who noticed (the `noticed` answer isn't false, or they opened it); `noGrade` and `unnoticed` cover them with their own words ("Most people never opened it" for a shelf; "The assistant didn’t name it" for an answer)

- [ ] **Step 1: Write the failing tests** with visits built from step paths on `https://scene.climbos.invalid`:
  - steps on `/`, `/email`, then `/d/2/`, `/d/2/email`, `/d/2/email/unsubscribe/1` give day 1 opened, day 2 opened and `stopped: { day: 2, how: "unsubscribed" }`; `seriesNext` after that visit's day 2 is null, after its day 1 it is `{ path: "/d/2/", told: "It is 2 days later. This is your inbox again." }` for gaps `[0, 2, 5]`, and after day 3 of 3 it is null
  - evidence: `seriesSummary` gives email 2 a `step` whose index points at a step whose `url` is in `/d/2`
  - Review focus 4: `seriesSummary` of 4 readers who opened nothing has `opened: 0` on every row, `moreFigures` contains "Nobody opened the first email. That is the finding." and no "NaN"; a reader who stopped on day 1 has `shown: false` for days 2 and 3
  - `shelfActs` of `/`, `/item/own`, `/item/own/get` gives `openedAt: 0` and `got: true`; `/item/3` only gives `first: "other"`
  - `answerSummary` of a run with three answers, two naming the brand and one naming a rival first, gives `named: 2`, `first: 1` and that rival `first: 1`; an answer of `<b>Acme</b>` is escaped in `moreFigures`
  - `voiceSummary` places a quoted sentence under the piece that contains it; `supportSummary` of two readers on one exchange has `tone: null` and the figure says "Too few read it to say"
  - `more-speaks.test.ts` with the recording `Brain`: a brand voice run's analyst text contains the rules and none of its visitor requests does; an AI answer run's analyst text contains "don't say what other assistants would answer" and the brand, and no visitor request before the closing questions contains the brand; a translated website run's analyst text contains the language line, and the same run without `translated` gives the request recorded in the existing website analyst fixture
- [ ] **Step 2:** Run `npx vitest run src/moreActs.test.ts src/kinds` in `packages/engine`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Engine suite passes; every pinned mark, `website-request.json`, the email, ad, social and document fixtures and the report hash pin are unchanged.
- [ ] **Step 5:** Commit "More test types: count what people did and tell the writer the rules and the day".

### Task 3: The scrub, the person's rules and the free checks

**Files:**
- Modify: `packages/engine/src/scrub.ts`, `packages/engine/src/moreChecks.ts` (fill), `packages/email/src/checks.ts` and `packages/email/src/auth.ts` (the type they take gains `"sequence"` and `"productEmail"`)
- Test: `packages/engine/src/scrub.test.ts`, `packages/engine/src/moreChecks.test.ts`, `packages/email/src/checks.test.ts`

**Interfaces:**
- Consumes: Task 1 readers; `cleanEvidence`, `words`, `graphemes`, `pictureSize` sizes passed in as numbers, `contentChecks`.
- Produces, in `scrub.ts` (pure, no dependency, never throws, linear time on 100,000 characters):
  - `type Removed = { emails: number; phones: number; cards: number; numbers: number; addresses: number; links: number; names: number }`
  - `scrubSupport(text: string): { text: string; removed: Removed }`. In this order: email addresses become `[email]`; web addresses lose their query and fragment, and one whose path holds 12 or more letters and digits in a row becomes `[link]`; 13 to 19 digits with spaces or dashes that pass the Luhn check become `[card]`; phone numbers as `cleanEvidence` finds them become `[phone]`; a word of 6 or more characters holding at least 4 digits, or any run after "order", "ticket", "case", "invoice", "account", "ref", "reference", "tracking" or "#", becomes `[number]`; a line that has a number followed by a street word (`street|st|road|rd|avenue|ave|lane|ln|drive|dr|straße|strasse|rue|calle|via`) or a postal code beside a city becomes `[address]`; the name after a greeting at the start of a line (`hi|hello|hey|dear|hola|bonjour|hallo|guten tag`) becomes `[name]`, and so does a sign-off's name (the last two short lines after `regards|thanks|thank you|best|cheers|sincerely|—|--`). Dates and prices are left alone. It can't find a name in the middle of a sentence, and `SCRUB_NOTE` says so: "Names inside a sentence aren’t found. Read the preview and remove any that are left."
  - `removedLine(r: Removed): string`: "Removed: 2 email addresses, 1 phone number, 3 names." or "Nothing personal was found."
  - `scrubbed(text: string): boolean`: true when `scrubSupport(text).text === text`, which the server uses to refuse text that wasn't scrubbed
- Produces, in `moreChecks.ts`. Every check has `weight: 0`, and none returns `fail`.
  - `voiceMeasures(text: string): { words: number; sentence: number; you: number; we: number; exclaims: number; questions: number; long: number }` (mean sentence length in words; "you" and "we" words per 100; exclamation and question marks per 100 sentences; share of words over 12 letters)
  - `voiceChecks(subject: Subject): Check[]` (area `voice`): `never`: warning listing each piece and the `never` words found in it, whole words, case ignored, with up to 3 `examples` quoting the sentence; pass "None of your banned words appear." when the list isn't empty and nothing is found; `drift`: warning naming a piece whose sentence length is over twice or under half the median of the others, or whose `you` rate is zero where every other piece's is above 1, with the numbers; `length`: notChecked "A piece under 60 words is too short to judge." for such a piece; `rules`: notChecked "Your written rules are judged by the report’s writer, not counted." when rules were given
  - `supportChecks(subject: Subject): Check[]`: `never` as above per reply; `answer`: warning for a reply that shares no word of 5 or more letters with what was asked; `next`: warning for a reply with no sentence that tells the customer what happens next or what to do (`/\b(?:will|we’ll|we'll|you can|please|next|within|by (?:mon|tue|wed|thu|fri|sat|sun|tomorrow|end)|click|go to|reply)\b/i`); `length`: warning past 250 words or under 15; `placeholders`: warning for `{{…}}`, `[NAME]`-style leftovers other than the scrub's own five marks; `rules`: notChecked as above
  - `listingChecks(subject: Subject, sizes: ([number, number] | null)[]): Check[]` (area `words` and `creative`): `name`: warning past 30 characters; `subtitle`: warning past 30 or when empty; `firstLine`: warning when the first 170 characters of the description hold no verb-led promise, judged only as "starts with the app's name again or with ‘Welcome to’"; `shots`: warning under 3 pictures, and for pictures of different shapes; `icon`: warning without one, or for one that isn't square; `term`: warning when no word of the search term is in the name, subtitle or first line; `price`: notChecked when no price was typed; `others`: notChecked "The other apps’ icons are simple drawings, so yours may stand out more here than in a real store."
  - `videoChecks(subject: Subject, o: { thumb: [number, number] | null; seconds: number | null }): Check[]`: `title`: warning past 70 characters (it is cut in lists past about 60), for a title in capitals, and for more than one exclamation mark; `thumb`: warning without one, for one that isn't 16:9, and under 1,280 pixels wide; `opening`: notChecked "Upload the first 30 seconds to test the opening." without a video, and warning when the video is under 5 seconds; `captions`: warning for a video with no captions typed ("Many people watch with the sound off."); `others`: notChecked "The other videos’ pictures are simple drawings, so yours may stand out more here than in a real app."
  - `seriesChecks(emails: { subject: string; text: string; links: string[] }[], gaps: number[]): Check[]` (area `words`): `repeats`: warning naming two emails with the same subject line, or whose texts share over 60 percent of their words; `spacing`: warning for two emails on the same day and for more than one email a day on average; `ask`: warning when the emails' main links go to more than 3 different hosts or paths; `count`: pass with "N emails over D days."
  - `productChecks(email: { subject: string; text: string; links: string[] }, moment: string): Check[]`: `next`: warning when the email has no link and no instruction; `subject`: warning when a receipt's or reset's subject line doesn't say what it is (`/receipt|order|invoice|payment|reset|password/i`); `selling`: warning for a reset or receipt whose text is over a third promotion words (the newsletter check's spam-word list); `expires`: warning for a reset that doesn't say how long the link works
  - `looksLike(text: string, language: string): number`: the share of the text's words that are among that language's 25 most common words, for the nine Latin-script ids in `READS` and for "en"; for `ja`, `ko` and `zh` the share of characters in that script's ranges
  - `translatedChecks(t: { language: string; from?: string }, pages: { url: string; text: string; lang: string | null }[]): Check[]` (area `language`): `declared`: pass when every page's `lang` starts with the language id, warning naming the pages that don't, notChecked for pages with none; `leftover`: warning naming each page of 50 words or more where `looksLike(text, "en")` is above `looksLike(text, language)`, or for `ja`, `ko` and `zh` where under 40 percent of the letters are in the script, with "About half of this page reads as English."; notChecked for a page under 50 words; `direction`: never produced (no right-to-left language is in `READS`)
  - `contentChecks(email, { type: "sequence" | "productEmail", brand })`: a sequence email gets what a newsletter gets when `inbox` is personal and what a cold email gets when it is work. A product email gets the subject-line, link and tracking checks and none of the unsubscribe, postal address or spam-word checks, since a receipt needs none of them. `authChecks` treats both as it treats a newsletter.

- [ ] **Step 1: Write the failing tests.**
  - Review focus 3, `scrubSupport`: "Hi Sarah,\nmy order #A-448213 hasn’t come. Call me on +44 20 7946 0958 or sarah.k@example.com. Card 4242 4242 4242 4242. 12 Baker Street, London NW1 6XE\n\nThanks,\nSarah Khan" loses every one of those and reads "Hi [name]," at the start; a date "2026-12-22", a price "$1,299.00" and "version 14.2.1" are kept; "I spoke to Sarah yesterday" keeps the name (and the test says so in its title); 100,000 characters of digits and spaces return within 500 ms; `scrubbed` of the output is true and of the input false; text of `<script>` is returned unchanged
  - for each check, the case that warns and an ordinary case that passes. Four ordinary items, each yielding no `fail` and at most two warnings: three pieces of 150 words in one voice; a support reply of 80 words that says "We’ll send a replacement by Friday"; a listing with a 22-character name, a subtitle, an icon and four same-shape pictures; a five-email sequence with different subjects, two days apart
  - a `never` word "cheap" is found in "Cheap." and not in "cheaply"; a reply with `{{first_name}}` warns and one with `[name]` (the scrub's mark) doesn't
  - Review focus 7: a German page whose text is half English warns on `leftover` and names the page; a fully German page passes `declared` with `lang="de-AT"`; a 20-word page is notChecked; `looksLike` of a Japanese sentence for "ja" is above 0.5
  - a product email receipt with "free" in its subject gets no spam-word check
- [ ] **Step 2:** Run `npx vitest run src/scrub.test.ts src/moreChecks.test.ts` in `packages/engine` and `npx vitest run` in `packages/email`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Both suites pass; the newsletter, cold email and press release check fixtures are unchanged.
- [ ] **Step 5:** Commit "Personal data is scrubbed from support text, and free checks for the new types warn and never fail".

### Task 4: The shelf scene, its bank and the written neighbours

**Files:**
- Modify: `packages/scenes/src/shelf.ts`, `packages/scenes/src/shelf-bank.ts` (fill)
- Create: `packages/scenes/src/shelf-bank.json`, `packages/scenes/src/shelf.test.ts`, `apps/web/src/server/shelf.ts`, `apps/web/src/server/shelf.test.ts`

**Interfaces:**
- Consumes: `SHELF`, `SHELF_OTHERS`, `MOST_SHOTS`, `OtherItem`, `readListing`, `readClip` (Task 1); `shown`, `framesOf`, `cuesOf`, `cueAt`, `pictureOf`, `DRAWINGS`, `TONES`, `REAL_BRANDS`, `hash`, `mulberry32`, `escape`, `shell`; `gateway`, `act`; the pattern of `writeBoard` and `writtenBoard`.
- Produces:
  - `fitShelf(raw: unknown, look: "apps" | "videos", own: { title: string; by: string }): OtherItem[] | null`: reads an array of items. One is dropped when its title or `by` is empty, its title or maker is the tested one's or holds a `REAL_BRANDS` word, any field holds `<`, a field is over its limit (title 70, by 40, line 60, body 600), or `draw` isn't in `DRAWINGS` (then one is chosen from the title's hash and the item is kept). Items are dropped one by one. Null only when fewer than 4 are left.
  - `bankShelf(look: "apps" | "videos", term: string, seed: string, n = SHELF_OTHERS): OtherItem[]`: built-in items from `shelf-bank.json`, 24 for each look, from made-up makers and channels, written by hand; none holds a `REAL_BRANDS` word, a gendered word or an income word. For apps the picks lean to entries whose words overlap the term.
  - `shelfOf(subject): { others: OtherItem[]; written: boolean }`: `fitShelf` of `fields.shelf` filled up to `SHELF_OTHERS` from the bank, or the whole bank; `written` when at least 4 came from `fields.shelf`
  - `shelfScene(subject: Subject, files: SceneFile[], device: Device, place: number, others?: OtherItem[]): Scene` with `read: SHELF.own`, `message: ".own-item"`:
    - apps, `/`: a results list headed "Apps for “TERM”" with 8 rows, the tested one at row `place` (1 to 5). Every row has the same parts in the same style: a square picture (the tested icon when `shown`, else a drawing; the others always `pictureOf`), the name, the subtitle or first line cut to the same length, the category, and "Free" or the price, with "Free" shown for an item with none typed. No row shows screenshots. `/item/own`: the name, maker and category, a "Get" link to `/item/own/get`, the screenshots as a row of links to `/item/own/shot/N`, the first 170 characters of the description with a "more" link to `/item/own/more`. `/item/own/get`: "The study stops here. Count the app as downloaded." `/item/N`: another app in the same layout, with drawings for its pictures.
    - videos, `/`: a grid (three across on a computer, one on a phone) of 8 cards, the tested one at card `place`. Every card has a 16:9 picture with a length such as `8:14` in its corner (the tested video's own length when a clip was uploaded, else a length from the seed), the title cut at two lines, and the channel's name. `/item/own`: the watch page, which never plays anything: the thumbnail, the title, the channel, then "The first seconds, sound off": the frames at 0, 1, 2 and 3 seconds, each over the caption that shows then, a "Keep watching" link to `/item/own/watch` (every frame in order with its time and caption, and "Turn sound on" to `/item/own/watch/sound`, which adds what is said, as the feed's watch page does), the first two lines of the description with "more", and "Save for later" to `/item/own/save`. Without a clip the page says "This video has no opening to show." and has no "Keep watching". `/item/N`: another video with a drawing and one line.
    - both: every page has a "Back" link; a picture that isn't `shown` is a grey box reading "Picture not shown"; no `<script>`; every word escaped; nothing on any page marks the tested item besides its address; no `href` leaves the scene; headings and labels a screen reader can move by
  - `writeShelf(brain: Brain, model: string, look: "apps" | "videos", about: { term: string; hasSubtitle: boolean; hasPrice: boolean }, own, signal: AbortSignal): Promise<OtherItem[] | null>`: one call, 27 seconds, `maxTokens` 4,000, a schema of 7 items. The request gives the search term or the channel's topic and asks for 7 made-up items a person searching that would also be shown, some close rivals and some not, with a `draw` from the list it is given. It never includes the tested item's name, text or pictures. The answer goes through `fitShelf`. Never throws; null for a refusal, a cut-off answer or one outside the schema.
  - `writtenShelf(who: { token: string; team: string; chat?: string }, model: string, look, about, own, signal): Promise<string | null>`: null at once for a chat-app test; else `writeShelf` through `gateway(who.token, who.team, act("results", look === "apps" ? "Wrote the other apps" : "Wrote the other videos"))`, as JSON

- [ ] **Step 1: Write the failing tests:**
  - Review focus 5, fairness: `shelfScene` at place 1 and at place 4 puts the tested item in those rows; every row has the same elements, classes and attributes besides its address; when the tested listing has no price, every row still shows "Free" or a price; the tested row's line is no longer than the longest other
  - hostile text: a name of `"><img src=x onerror=alert(1)>` is escaped on the list and on `/item/own`; an SVG labelled `image/png` as the icon gives a drawing in the list and isn't in the scene's `files`
  - one bad item: `fitShelf` of 7 where one names a `REAL_BRANDS` word and one has `<b>` keeps 5; of 7 with 4 bad is null; an unknown `draw` is replaced and the item kept
  - a video subject with frames at 0, 1, 2, 3 and 6 seconds shows four in the sound-off row and five on `/item/own/watch`; captions "Sale ends Friday" from 0 to 2 seconds are under the frames at 0 and 1 only; without a clip the watch page says "This video has no opening to show."
  - the video grid on a phone is one column with no element wider than 390
  - no page text matches the Global constraints' list of real names; `bankShelf` is the same for the same seed
  - `writeShelf` with a brain that answers 7 good items returns 7; with `stop_reason: "max_tokens"` returns null; its request doesn't contain the tested name; `writtenShelf` with `chat` set calls nothing
- [ ] **Step 2:** Run `npx vitest run src/shelf.test.ts` in `packages/scenes` and `npx vitest run src/server/shelf.test.ts` in `apps/web`. Expected: FAIL.
- [ ] **Step 3:** Implement. The 48 bank entries are written by hand.
- [ ] **Step 4:** The scenes suite and the web test pass.
- [ ] **Step 5:** Commit "A shelf of apps or videos, with the tested one at a fair place among made-up others".

### Task 5: Days in the inbox, and pieces, an exchange and an answer on paper

**Files:**
- Modify: `packages/scenes/src/series.ts`, `packages/scenes/src/sheets.ts` (fill), `packages/scenes/src/inbox.ts` (one optional last argument), `packages/scenes/src/paper.ts` (takes ready sheets)
- Create: `packages/scenes/src/series.test.ts`, `packages/scenes/src/sheets.test.ts`
- Test: `packages/scenes/src/inbox.test.ts` and `paper.test.ts` unchanged and passing

**Interfaces:**
- Consumes: Task 1; `inboxScene`, `fillers`, `timeAt`, `paperScene`, `sheetHtml`, `DocSheet`, `DocBlock`, `Email`.
- Produces:
  - `inboxScene(subject, files, device, email, inbox, o?: { under?: string; seed?: string; earlier?: { from: string; subject: string; preview: string; href: string }[] })`: every address the scene writes and every key in its `files` starts with `o.under`; the fillers come from `o.seed`; `earlier` rows are added below the tested email as read mail. Without `o` the output is byte-identical to today's, which `inbox.test.ts` pins.
  - `seriesScene(subject: Subject, files: SceneFile[], device: Device, emails: Email[]): Scene`: day 1 is `inboxScene` of email 1 as it is today, at `/`. Day N is `inboxScene` of email N under `/d/N`, with fillers seeded by `SEED:day:N` and the series' earlier emails as `earlier` rows that open at `/d/N/earlier/K` (each a read-only page of that email with "Back to the inbox"). All days' pages are in one scene's `files`; `html` is day 1's list. `read` is `INBOX.email` and `email` is email 1, so the audit reads the first email. Each day's email page has the title `Email N of M: SUBJECT`. With no email at all it throws `Error("unread")`.
  - `paperScene(subject, files, device, sheets?: DocSheet[])`: with `sheets` it draws those and reads no file and no pasted text. Without, nothing changes.
  - `sheetsFor(subject: Subject, o?: { turn?: number; asked?: Asked }): DocSheet[]`:
    - brand voice: one sheet per piece of `piecesOf(subject.text)`, `PIECES.most` at most, titled by the piece, its text as paragraphs
    - support: one sheet for exchange `o.turn ?? 0`: a heading "You wrote", the customer's words as paragraphs, a heading "The reply", the reply as paragraphs. Never both exchanges, never "chatbot".
    - AI answer: one sheet: a heading "You asked", the question, a heading "The answer", the answer as paragraphs and list items (a line starting `- `, `* `, `• ` or a number and a dot is a list item; `**` and `#` marks are removed, the words kept), then a heading "Sources" and each source as a list item of its title and host in words. No link. Without `o.asked` (the audit's look): one sheet titled "Answers about CATEGORY" with the line "Each buyer gets their own answer."

- [ ] **Step 1: Write the failing tests:**
  - `inboxScene` without `o` is byte-identical to the stored fixture; with `under: "/d/2"` every `href` and every file key starts with `/d/2`
  - `seriesScene` of three emails has pages at `/email`, `/d/2/email`, `/d/3/email` and `/d/3/earlier/1`; day 3's list shows the two earlier emails below the new one; day 2's fillers differ from day 1's; the email page of day 2 is titled "Email 2 of 3: " and its subject
  - Review focus 4: an unsubscribe link in email 2 goes to `/d/2/email/unsubscribe/1`; `seriesScene` with no emails throws "unread"
  - `sheetsFor` of a support subject with `turn: 1` holds the second exchange's words and none of the first's; of an AI answer with an answer of `<script>alert(1)</script>\n- **Acme** [site](javascript:alert(1))` gives blocks whose text holds the words and `paperScene` of them has no `<script`, no `<a ` inside `<main>` and no `href="javascript`
  - a brand voice subject of 3 pieces gives 3 sheets and a contents list of 3
  - the audit's sheet for an AI answer holds the category and not the brand
- [ ] **Step 2:** Run `npx vitest run src/series.test.ts src/sheets.test.ts` in `packages/scenes`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Scenes suite passes.
- [ ] **Step 5:** Commit "A sequence is the inbox day by day, and pieces, an exchange and an answer are sheets of paper".

### Task 6: Asking the assistant

**Files:**
- Modify: `packages/engine/src/answer.ts` (fill), `packages/engine/src/claude.ts` (`Request.search`, `body`, `StreamReader`, `dollars`), `packages/engine/src/run.ts` (one step in `visit()`), `apps/runner/src/gateway.ts` (`estimate`, `explain`)
- Create: `packages/engine/src/answer.test.ts`, `apps/runner/test/search.test.ts`

**Interfaces:**
- Consumes: `Asked`, `Run.answers`, `Usage.searches`, `MOST_SEARCHES`, `MOST_ANSWER`, `Kind.asks` (Task 1); `localeOf`.
- Produces:
  - `Request.search?: { most: number; country?: string }`. `body(r)` with `search` adds `{ type: "web_search_20250305", name: "web_search", max_uses: r.search.most, ...(country ? { user_location: { type: "approximate", country } } : {}) }` to `tools`. A request without `search` gives the body it gave before, byte for byte.
  - `StreamReader` reads `usage.server_tool_use.web_search_requests` into `usage.searches`, keeps `server_tool_use` and `web_search_tool_result` blocks as they arrive, and keeps a text block's `citations`. `dollars(model, usage)` adds `$0.01` for each search.
  - `SEARCH_OFF = "Web search is turned off for climbOS’s Claude account, so the assistant can’t be asked. An admin can turn it on in the Claude Console."`; the runner's `explain` turns a 400 whose message says web search is not enabled into `new ClaudeError(SEARCH_OFF, { stopsRun: true })`. `estimate(r)` adds 10,000 micro-dollars and 15,000 input tokens for each search in `r.search.most`.
  - `askAssistant(brain: Brain, model: string, question: string, o: { country?: string; signal: AbortSignal }): Promise<Asked>`: one user message holding the question and nothing else; no system text; `tools: []`, `search: { most: MOST_SEARCHES, country }`, `effort: "medium"`, `maxTokens: 2500`, `job: "prepare"`. A reply with `stopReason: "pause_turn"` is sent back with its content appended as the assistant's turn, unchanged, at most 3 times. A refusal throws `declined()`; an empty answer throws `unreadable()`; an answer cut off by `max_tokens` is kept as far as it got with " …" added. `answer` is the text blocks joined, control characters removed, cut to `MOST_ANSWER`. `sources` are the distinct hosts of the citations, in order, 8 at most, each with its title cut to 120; an address that doesn't parse is left out. `searches` from the usage; `at` the ISO date; `model` the reply's model.
  - `RunEngine.visit()`: after the reasons to come are kept and before the stage "visiting", for a kind with `asks`: for each visit without `run.answers[v.id]`, in order, `this.at({ stage: "understanding", detail: "Asking the assistant: 3 of 10" })`, then `askAssistant(this.brain, prepares, v.situation, { country, signal })` with the country from `localeOf(v.persona)`, then `run.answers = { ...run.answers, [v.id]: asked }` and a save. An answer is never asked for a visit that has one, so a restart pays for none twice. A failure that isn't a pause ends the test with that failure's sentence before any visit; the answers already kept stay on the run.

- [ ] **Step 1: Write the failing tests** (a fake `Brain`, and for the runner a fake Anthropic server on localhost as the existing gateway tests use):
  - `body` of a request with `search: { most: 3, country: "DE" }` holds the tool above; `body` of the website fixture request is unchanged
  - `StreamReader` fed a recorded stream with one `server_tool_use`, one `web_search_tool_result`, a text block with two citations and `server_tool_use: { web_search_requests: 1 }` gives `usage.searches: 1` and a reply whose text block has both citations; `dollars` of that usage is the token price plus 0.01
  - Review focus 2: `askAssistant` with a brain that pauses twice then answers sends three requests, the second and third holding the earlier content unchanged; pausing four times throws; a refusal throws `declined()`; an answer of 20,000 characters is cut to 6,000; citations to `https://a.example/x` twice and `not a url` give one source; the request's user message is the question alone
  - the engine: a run of three people where the second question fails keeps the first answer on the run, fails with that sentence and plays no visit; started again with a brain that answers, it asks two questions, not three; a website run never calls `askAssistant` and its requests equal the fixture
  - the runner: a 400 "web search is not enabled for this organization" becomes `SEARCH_OFF`; `credits.settle` is sent `usage.searches: 2` for a stream that reports two
- [ ] **Step 2:** Run `npx vitest run src/answer.test.ts` in `packages/engine` and `npx vitest run test/search.test.ts` in `apps/runner`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The engine suite and the runner's gateway tests pass; `speaks.test.ts` is unchanged.
- [ ] **Step 5:** Commit "The assistant is asked each buyer's question once, with web search, and every search is charged".

### Task 7: Cloud: the new types, the cost of a search, the third side and the watch's fields

**Files:**
- Create: `apps/cloud/convex/watches.ts` (the functions of Task 12 with their validators, each body `fail("invalid", "Not built yet.")`), `apps/cloud/test/more.test.ts`
- Modify: `apps/cloud/convex/schema.ts`, `apps/cloud/convex/runs.ts` (`startRuns`, `claim`, `THREE_VERSIONS`, every list of the email types), `apps/cloud/convex/journeys.ts`, `apps/cloud/convex/same.ts`, `apps/cloud/convex/credits.ts` (`usage`, `cost`), `apps/cloud/convex/outcomes.ts`, `apps/cloud/convex/agreement.ts`, `apps/cloud/convex/uploads.ts`, `apps/cloud/test/runs.test.ts`

`schedules.ts` is not edited here.

**Interfaces:**
- Produces:
  - `credits.settle` takes `usage.searches: v.optional(v.number())`; `cost(model, usage)` adds 10,000 micro-dollars for each; the `usage` row stores it (optional field)
  - `relation` gains `v.literal("campaign")`. A campaign is three runs sharing `pair`: side 0 an ad (a search ad or a social ad), side 1 a website test of its landing page, side 2 a sequence.
  - `journeys.ts`: `stageBefore(ctx, run): Promise<null | { says: "wait" | "end"; before: Doc<"runs"> | null } | { says: "play"; before: Doc<"runs"> }>`: for `adToPage` side 1 and `campaign` side 1 the ad side, for `campaign` side 2 the page side, null otherwise; `adSide` stays and calls it. `wentOn(visits: { body: string }[]): number`: the finished, interviewed visits that have `reachedAt` set, a step with `stoppedAt`, or an interview `intent` of `"act_now"`. `whoWentOn(ctx, page)` as `whoClicked`. `NOBODY_SIGNED = "Nobody signed up on the page, so nobody got the emails."`, `PAGE_UNFINISHED = "The page test didn’t finish, so the emails weren’t tested."`
  - `claim`: a held side 2 is treated as a held page side is: it waits, ends with its sentence and no charge when nobody went on or the side before failed or was deleted, and plays with `before` handed to the runner (`c.before`, beside the existing `c.ad`). The claim's read budget and the bounded steps past held rows cover it. The kinds a runner sends with its claim gain the seven types; a runner that doesn't send them is never given one.
  - `same.ts`: `landing` is true for side 1 of a campaign too; `alone` is true for every side of a campaign. `outcomes.ts` leaves sides 1 and 2 of a campaign out of agreement and winners, as it leaves an ad-to-page page side out.
  - wherever the cloud treats newsletter and cold email alike (the fetched-pictures gate, signals, `SIM_OF`, `preferredSide`), `sequence` and `productEmail` count as a newsletter. `THREE_VERSIONS` gains `"youtube"` and `"appListing"`.
  - `startRuns`: a sequence may have 7 email files; any other new type keeps today's limits. A sequence with fewer than 3 or more than 7 email files is refused ("A sequence has 3 to 7 emails."). An AI answer test with more than 10 visitors is refused ("An AI answer test takes up to 10 people, because each question is a paid search."), and with `place: "mac"` under a chat app is refused ("An AI answer test can’t be played by a chat app.").
  - `schedules.watch: v.optional(v.object({ name: v.string(), note: v.optional(v.string()), noteAt: v.optional(v.number()), refused: v.optional(v.boolean()) }))`; `runs.watch: v.optional(v.id("schedules"))` with an index `by_watch` on `["watch", "date"]`
  - `runs.create` takes `watch: v.optional(v.string())` for a test added to a watch by hand, and `startRuns` stores it when it names a watch of the same team and refuses anything else ("That watch doesn’t exist.")
  - `watches.ts` declares, with full validators so `_generated` never changes again: `create`, `list`, `tests`, and the helper `noteAfter(ctx, run)` (signatures in Task 12)

- [ ] **Step 1: Write the failing tests:** a settle with `searches: 3` charges three searches more than one without; a sequence with 2 email files is refused and with 7 accepted; an AI answer test of 11 people is refused; Review focus 6: a campaign's side 2 waits while side 1 runs, ends with `NOBODY_SIGNED` and no charge when side 1 finished with nobody who went on, ends with `PAGE_UNFINISHED` when side 1 failed, and is handed `before` when one person pressed the page's final button; a campaign whose ad nobody clicked ends side 1 with the existing `NOBODY` and then side 2 with `PAGE_UNFINISHED`; 100 held campaign sides and one ordinary test: the ordinary test is claimed; a runner whose claim names no new kind is never given a sequence; five campaign page sides give no "website" row in `outcomes.byType`; a start naming another team's watch is refused.
- [ ] **Step 2:** Run `npx vitest run` in `apps/cloud`. Expected: FAIL.
- [ ] **Step 3:** Implement, then `npx convex codegen`.
- [ ] **Step 4:** Cloud suite and typecheck pass. Run `claim` once against the real local backend, as the phase 3 queue fix did.
- [ ] **Step 5:** Commit "Cloud: the new types, a search's cost, a campaign's third side and the fields of a watch".

### Task 8: The runner plays the new types, and a visit moves from day to day

**Files:**
- Modify: `packages/engine/src/visitor.ts` (the `next` hook only), `apps/runner/src/subject.ts` (`subjectFiles`, `subjectAuditor`, `isEmail`, `scenes`, `emailsFrom`), `apps/runner/src/worker.ts` (passes the run's answers and the kinds it plays), `apps/runner/src/audit.ts` (`polite`, `translated`), `apps/runner/src/mac.ts` (`--check`), `scripts/check.mjs`, `apps/runner/README.md`
- Create: `packages/engine/src/kinds/days.test.ts`, `apps/runner/test/more.test.ts`

**Interfaces:**
- Consumes: `Kind.next`, `Kind.daySteps`, `seriesNext` (Tasks 1, 2); the scenes (Tasks 4, 5); the checks (Task 3); `Run.answers` (Task 6); `boardPlace`, `exchangeFor`, `shelfOf`, `videoFrames`, `emailFrom`.
- Produces:
  - `playVisit`: when the act is `leave`, or the steps since the last move reach `kind.daySteps`, and the kind has `next`, it calls `kind.next(t.setup, visit)` with the leaving step already pushed. A non-null answer opens `path` on the host of the visit's first step, starts a fresh `Patience`, and answers the act with `told`, the page's description and its picture; `leaveReason` stays "not_leaving" and the visit goes on. Null ends the visit as today. A kind without `next` runs the code it ran before, and `speaks.test.ts` pins that.
  - `emailsFrom(subject, files): Promise<Email[]>`: each email file of a sequence read as `emailFrom` reads one; one that can't be read throws `The email “NAME” couldn’t be read. Start a new test.`
  - `scenes(setup, files, email, o?: { emails?: Email[]; answers?: () => Record<string, Asked> | undefined })`: per reader, a shelf is drawn with `{ place: boardPlace(setup, reader), others: shelfOf(subject).others }`, a support exchange with `{ turn: exchangeFor(setup, reader) }`, an AI answer with `{ asked: o.answers?.()[visitId] }` (the scene for a reader whose answer is missing throws, and the visit fails with "The assistant’s answer is missing."); a sequence with `o.emails`. An AI answer's scene is drawn when first asked for and not before, since its answer arrives after the audit.
  - `subjectFiles`: a video of a `youtube` subject becomes its frames as a social ad's does; `UNREAD_VIDEO` only fails the test when there is no thumbnail either. A sequence's files are its emails; fetched pictures belong to the email whose `source` names them.
  - `subjectAuditor` adds `listingChecks`, `videoChecks`, `voiceChecks`, `supportChecks`, `seriesChecks` (after the email kinds' own checks for email 1) or `productChecks`. `isEmail` gains both email types.
  - `audit.ts`: with `setup.polite`, `robots.txt` is read before the first page and a path it disallows for `*` or for climbOS's agent isn't opened; a home page that answers 401, 403 or 429, or that the existing bot-check detection flags, fails the audit with `REFUSES = "This site refuses automated visits, so climbOS didn’t test it."` before any visitor is played. With `setup.translated`, each page's `document.documentElement.lang` is read and `translatedChecks` is added. A setup with neither runs the code it ran before.
  - `worker.ts`: passes `() => run.answers` to `scenes`, hands `c.before` to `campaignSetup` (Task 13 fills that function; until then it returns the setup unchanged), and sends the seven kinds with its claim.
  - `mac.ts --check` prints `more: shelf series sheets` after drawing the three; `scripts/check.mjs` requires it.

- [ ] **Step 1: Write the failing tests** (WebKit, fake brain, the real scenes):
  - `days.test.ts`: a sequence visit whose brain leaves on day 1, opens the email on day 2 and unsubscribes there has steps in `/`, then `/d/2`, and ends after day 2 with no step in `/d/3`; the tool result that starts day 2 holds "It is 2 days later"; a brain that never leaves is moved on after 8 steps a day and ends on "ran_out_of_patience" at 56; a website visit's requests equal `website-request.json`
  - `more.test.ts`: a listing test plays two shoppers who see the app at different rows; a shopper who presses Get lands on `/item/own/get`; a video test serves its frames and never a `<video>` element; a support test of two exchanges gives reader 1 the first and reader 2 the second and never both; an AI answer test with stored answers shows each buyer their own answer and its audit page holds no brand; a missing answer fails that visit with its sentence
  - Review focus 1: with `polite`, a test site whose `robots.txt` disallows `/` fails with `REFUSES` and no visitor is played; one that answers 403 the same; without `polite` the same site plays as before
  - a translated run's audit holds `declared` and `leftover`; the audits of a listing, a video and a sequence hold `name`, `thumb` and `repeats`
  - a sequence whose third file is unreadable fails with the sentence naming it
- [ ] **Step 2:** Run `npx vitest run src/kinds/days.test.ts` in `packages/engine` and `npx vitest run test/more.test.ts test/subject.test.ts` in `apps/runner`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Those tests and `node apps/runner/helper.mjs --check` pass.
- [ ] **Step 5:** Commit "The runner plays shelves, sequences and sheets, and leaves a site that refuses".

### Task 9: Starting the new tests on the server, and reading a listing's page

**Files:**
- Create: `apps/web/src/server/more-start.ts`, `apps/web/src/server/listing.ts`, `apps/web/src/server/more-start.test.ts`, `apps/web/src/server/listing.test.ts`
- Modify: `apps/web/src/server/tests.ts` (`subjectOf`, `Who.macMore`, `NO_MORE`, `prepare`, `startTest`, `RetestBy.macMore`, `retest`, the email path taking the two email types, and the versions path phase 4 built taking `youtube` and `appListing`), `apps/web/src/server/link.ts` (`robotsAllow`), `apps/web/src/server/actions.ts` (`tests.start`, `tests.startAudiences` and `tests.retest` take `macMore`; `listing.read`), `apps/web/src/server/chat-jobs.ts` and `apps/web/src/server/assistant.ts` (`macMore` beside `macDocs`; the seven types and their fields wherever types are listed), `apps/web/src/app/api/v1/[...path]/route.ts`, `apps/web/src/app/api/mcp/route.ts`

**Interfaces:**
- Consumes: Task 1 readers; `scrubSupport`, `scrubbed` (Task 3); `writtenShelf` (Task 4); `fetchPublic`; `pictureSize`, `videoInfo`, `videoRefusal`; `reads`, `READS`, `languages`.
- Produces:
  - `robotsAllow(address: string, signal): Promise<boolean>` in `link.ts`: `fetchPublic` of `/robots.txt` on that host (text, 500 KB, 5 seconds), read with the engine's `robotsRules`; true when it can't be found (404) and false when it disallows the path for `*` or climbOS's agent, or can't be read for another reason
  - `readListing(address: string, signal): Promise<{ name: string; subtitle: string; maker: string; category: string; price: string; text: string; icon: string | null; shots: string[] } | { refused: string }>` in `listing.ts`: one `fetchPublic` of that address (`text/html`, 3 MB, 15 seconds) after `robotsAllow`. It reads what any page publishes about itself and nothing a store keeps private: the first JSON-LD block of type `SoftwareApplication` or `MobileApplication` (name, description, applicationCategory, author or publisher name, offers price, image, screenshot), then `og:title`, `og:description` and `og:image`. The HTML is read as text with the email package's parser; no script runs and no other address is fetched, so pictures come back as addresses for the person to see named, not as files. Refusals: `LISTING_REFUSED = "That page refuses automated reading. Type the listing in, or upload its pictures."` (401, 403, 429, a disallowing `robots.txt`, a bot-check page), `"That page has nothing climbOS can read as a listing. Type it in instead."` (no name found). Every string is cut (name 100, text 4,000), control characters and tags removed.
  - `listing.read` (action): returns `readListing`'s answer to the form, which fills its fields for the person to check. It starts nothing and stores nothing.
  - `subjectOf` sends `appListing`, `youtube`, `aiAnswer`, `brandVoice` and `support` to `moreSubject(here, input, shape, o: { mac: boolean; model?: string; seed?: string }): Promise<Subject>`. `sequence` and `productEmail` go down the email path, which for a sequence reads each file and fetches pictures for all of them under the one `MOST_FETCHED` cap. Every refusal comes before anything is paid for.
  - app listing. Fields: `subtitle`, `maker`, `category`, `price`, `term`, `icon`, `seed`, `shelfOf` (an earlier test whose neighbours are reused). Refusals in order: "Type the app’s name.", "Paste the description.", "The description is over 4,000 characters.", "Upload the icon and at least one screenshot." (no pictures), more than `MOST_SHOTS + 1` pictures → "A listing takes one icon and up to 8 screenshots.", a file that isn't a picture `pictureSize` accepts → `notShown`'s sentence. Then, never for a chat-app test: `fields.shelf` from `writtenShelf` within 27 seconds, and `fields.shelfBy` `"written"` or `"bank"`. A failure there never refuses the start.
  - video. Fields: `channel`, `topic`, `captions`, `seed`, `shelfOf`. Refusals: "Type the video’s title.", "Upload the thumbnail.", more than one picture or one video → "A video test takes one thumbnail and one video.", a video that `videoInfo` can't read or `videoRefusal` refuses → those sentences. Then the written neighbours as above.
  - AI answer. Fields: `category`, `rivals`, `seed`. No files and no text. Refusals: "Type your brand’s name.", "Say what people would ask about, such as “project management software for small teams”." (no category, or over 120 characters), more than `MOST_RIVALS` rivals → "Name up to 5 competitors.", more than `MOST_ASKERS` people → the cloud's sentence, a chat-app test → "An AI answer test asks Claude on climbOS’s own connection, so a chat app can’t play it. Run it on climbOS servers or on this Mac." The mode is always motivation.
  - brand voice. Fields: `company`, `rules`, `never`, `seed`. Refusals: fewer than `PIECES.least` pieces → "Add at least two pieces.", more than `PIECES.most` → "A voice test takes up to 8 pieces.", a piece over 6,000 characters → "“TITLE” is over 6,000 characters. Paste a shorter part.", more than `MOST_RULES` rules or one over 200 characters → "Give up to 10 rules, each in one line.", more than `MOST_NEVER` → "Give up to 30 words to avoid."
  - support. Fields: `company`, `from`, `rules`, `never`, `seed`. Refusals: "Add at least one exchange: what the customer wrote and the reply.", more than `MOST_EXCHANGES` → "A support test takes up to 5 exchanges.", an exchange over 4,000 characters, fewer than 3 people for each exchange → "With N exchanges you need at least M people, so each reply is read by three.", the rules refusals above. Then the text is passed through `scrubSupport` whatever the browser did, and only that is stored, estimated or sent on; the server never logs the original.
  - `prepare`: none of the seven is task-driven ("This test has no task. Choose blind or motivation."); a shelf kind and an AI answer are played in motivation mode; `NO_MORE = "This Mac’s climbOS app can’t play this type of test yet. Update it, or run the test on climbOS servers."` when `who.place === "mac"` and not `macMore`. A website input with `translated`: the language must be in `READS` ("climbOS can’t vouch for readers of that language yet. It can for: " and the list), `ownLanguage` is set, only the people for whom `reads(p, language)` is true take part, and with none "Nobody in this group reads LANGUAGE as their first language. Choose another group or write people who do."; on a Mac it needs `macMore`. A website input with `polite` passes it through.
  - the estimate before a shelf test includes the one writing call; before an AI answer test it includes, for each person, `MOST_SEARCHES` searches and 2,500 output tokens
  - `startInput` takes an optional `watch` (a schedule's id) and passes it to `runs.create`
  - a video's and a listing's versions: up to three, same people, same neighbours and the same `seed`, through the path phase 4 built for a post's versions

- [ ] **Step 1: Write the failing tests** (cloud calls and `fetch` mocked):
  - each refusal above, in order, with its sentence
  - Review focus 1, `readListing`: a page with a JSON-LD `SoftwareApplication` gives its name, description and pictures' addresses; a 403, a `robots.txt` that disallows the path and a page of "Verify you are human" give `LISTING_REFUSED` with one fetch each and no retry; a redirect to `127.0.0.1` is refused by `fetchPublic` as today; 30 MB stops at 3 MB; a JSON-LD name of `</script><script>alert(1)` comes back as plain words; a page with no name gives the nothing-to-read sentence; `listing.read` creates no run and no asset
  - Review focus 3: a support start whose text holds an email address and a phone number stores neither (the test reads what `runs.create` was given) and the model's estimate is made from the scrubbed text; text the browser didn't scrub is scrubbed all the same
  - paid-call order: a listing with no name never calls `writtenShelf`; a good one calls it once after the checks; with `chat` set it is never called and `shelfBy` is "bank"; `writtenShelf` hanging still returns a subject within the time limit
  - a brand voice start puts `rules` and `never` in the subject's fields and nowhere in `setup.situations`
  - an AI answer start with 11 people refuses, with a chat app refuses, and with 10 people starts in motivation mode; its estimate is above a page test's for the same people
  - Review focus 7: a translated start with language "ar" refuses with the list; with "de" and a group of 10 of whom 4 read German, the setup has 4 personas and `ownLanguage: true`; with none it refuses
  - a sequence of 5 `.eml` files starts through the email path with 5 files; `subjectVersions` accepts a product email's subject line; a Mac without `macMore` gets `NO_MORE`
- [ ] **Step 2:** Run `npx vitest run src/server/more-start.test.ts src/server/listing.test.ts src/server/tests.test.ts` in `apps/web`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The web server tests and typecheck pass, and `no-react.test.ts` still does.
- [ ] **Step 5:** Commit "The new tests start on the server: every refusal first, support text scrubbed, and a listing's page read once".

### Task 10: New test: the forms, the templates and the Mac key

**Files:**
- Create: `apps/web/src/screens/new-test-more.tsx` (`SeriesForm`, `ShelfForm`, `AnswerForm`, `VoiceForm`, `SupportForm`, `TranslatedSection`), `apps/web/src/screens/new-test-more.test.tsx`
- Modify: `apps/web/src/lib/test-types.ts` (`refuseFile`), `apps/web/src/screens/new-test-types.tsx` (`MacInfo.more`, `macPlays`, `subjectStart`, `againOf`), `apps/web/src/screens/new-test.tsx` (shows the form for the kind, mounts `TranslatedSection` in the Website form, sends `macMore`), `apps/web/src/screens/new-test-email.tsx` (a product email uses the email form with its moment), `apps/web/src/screens/assistant.tsx` and `apps/web/src/screens/problems.tsx` (`macMore` beside `macDocs`), `apps/web/src/lib/mac.ts`, `apps/web/src/lib/templates.ts`, `apps/web/src/lib/templates.test.ts`, `apps/mac/App/Shell.swift` (`info` gains `"more": true`), `apps/mac/CHANGELOG.md`

**Interfaces:**
- Consumes: Task 9's inputs and sentences; `scrubSupport`, `removedLine`, `SCRUB_NOTE` (Task 3); `SERIES`, `MOMENTS`, `PIECES`, `READS`, `reads` (Task 1); the kit's `Field`, `TextArea`, `FileDrop`, `Card`, `Row`, `Switch`, `Segmented`, `LinesField`, the app's own menu.
- Produces:
  - `refuseFile`: a sequence takes up to 7 email files ("A sequence takes up to 7 emails."); a video takes one picture and one video; a listing takes pictures only
  - `moreWhy(d: Draft): string | null`: Task 9's sentences that need no network, in the same order
  - `SeriesForm`: "The emails, in the order they are sent" (`FileDrop` for `.eml` and `.html`, a row per email with its subject line once read, a field "Days after the first" that fills itself with 0, 2, 4…, and up and down buttons to reorder); `Segmented` "A personal inbox" or "A work inbox"; "Name of this sequence"; "Which website is this for?"; Quick check. The line "Each reader gets the emails one day at a time, and stops getting them if they unsubscribe."
  - a product email in the email form: a `Segmented` of `MOMENTS` first, labelled "When does it arrive?", and the brand's name
  - `ShelfForm` for a listing: "Link to the listing" (optional `Field` with a "Read it" button that calls `listing.read`, shows a progress bar "Reading the page…", then fills the fields and says "Read from the page. Check it before you start." or shows the refusal); App name; Subtitle; Maker; Category; Price (note "Leave it empty for a free app."); "The first lines of the description" (`TextArea`, 4,000); "What people search for"; Icon and Screenshots (`FileDrop`, a picture read from the page is listed by its address for the person to download and add, never added by climbOS); the website; Quick check. For a video: Title; Channel name; "What the channel is about" (note "Used to pick the other videos. Viewers are never told."); Thumbnail; "The first 30 seconds" (optional `FileDrop`, note "An MP4 or MOV of up to 60 seconds. People see still frames, sound off."); Captions (`TextArea`); the first lines of the description; the website; Quick check; and "Add a version" for up to three titles and thumbnails, as the social form has it. Under both: "climbOS writes seven others so yours sits among them. That is one small charge when the test starts."
  - `AnswerForm`: "Your brand’s name" (the title); "What do buyers ask about?" (`Field`, 120, note "As a buyer would say it, such as “accounting software for freelancers”. Your name is never part of the question."); "Competitors to look for" (`LinesField`, 5); the website; the people step capped at 10 with the line "Each person asks their own question. Every question is a paid web search."; no Quick check switch (a quick check is 3 people as always). Above Start, always: "This shows what Claude answers today, with web search. Other assistants may answer differently, and so may Claude tomorrow."
  - `VoiceForm`: "The pieces" (2 to 8 cards, each a title and a `TextArea`, with "Add a piece"); Company name; "Your rules" (`LinesField`, 10, note "One rule a line, such as “We say you, never customers.” Readers are never told. The report’s writer checks each piece against them."); "Words you never use" (`LinesField`, 30); the website; Quick check
  - `SupportForm`: `Segmented` "Written by a person" or "Written by a chatbot" (note "Readers aren’t told which."); 1 to 5 exchange cards, each "What the customer wrote" and "The reply"; Company name; the two rules fields; the website. Each card scrubs as the person types (debounced) and shows `removedLine` and a "Preview what is kept" toggle; under the cards, `SCRUB_NOTE`. What the form sends is the scrubbed text. The people step says how many are needed ("3 exchanges need at least 9 people").
  - `TranslatedSection` in the Website form: a `Switch` "This page is a translation"; when on, the language from the app's own menu of `READS` (each by its English and its own name), an optional "Address of the original", and the line "N of the M people in this group read German as their first language. Only they take part." with, under 3, "Write people who do" (the existing `people.write` with its estimate shown first and the audience text "People who read LANGUAGE as their first language and live where it is spoken"). With the switch off the form is what it was.
  - `macPlays(type, info)` for the seven types is `info.more === true`; `tests.start` sends `macMore: macPlays(type, info) || undefined`, also for a translated website test; `againOf` keeps what the person typed and the files, and drops `brand`, `shelf` and `shelfBy`
  - New test opened with `?watch=ID&type=…&site=…` sets the type and the website, shows the line "For your watch on NAME." and sends `watch` with the start
  - `Template.type` gains the seven types. Eleven more `TEMPLATES`, each with a group that exists: `sequence-welcome` "Welcome sequence" (`built-in`, 10, mixed), `sequence-cold` "Cold follow-ups" (`us-professionals`, 10, desktop, `fields.inbox: "work"`), `product-welcome` "Welcome email" (`built-in`, 10, mixed, `fields.moment: "welcome"`), `product-receipt` "Receipt" (`built-in`, 10, mixed, `fields.moment: "receipt"`), `product-trial` "Trial ending" (`us-professionals`, 10, mixed, `fields.moment: "trial"`), `listing` "App listing" (`built-in`, 10, phone), `video` "Video title and thumbnail" (`built-in`, 10, mixed), `video-versions` "Two thumbnails, same viewers" (`built-in`, 10, mixed), `ai-answer` "What an AI assistant says" (`us-professionals`, 10, desktop), `voice` "Brand voice" (`built-in`, 10, mixed), `support` "Support replies" (`built-in`, 9, mixed)

- [ ] **Step 1: Write the failing tests:** each form renders its sections and `moreWhy` gives each sentence in order; the series rows reorder and the days never go down; the listing's "Read it" calls `listing.read` once, fills the fields, and shows `LISTING_REFUSED` as a sentence with the fields still editable; a picture read from the page is never uploaded by the form; Review focus 3: typing an email address into a support card shows "Removed: 1 email address." and what `tests.start` is given holds `[email]`, never the address; the forms never send `rules`, `never` or `topic` anywhere but `subject.fields`; the AI answer form caps the group at 10 and always shows its line; Review focus 7: the translated switch lists only `READS`, shows "4 of the 10", and with it off `tests.start` is given what it was given before (compared with the existing test's snapshot); `templatesFor("youtube")` has two and every template's `set` is a built-in group's id; no form has a `title=` attribute or a native `<select>`.
- [ ] **Step 2:** Run `npx vitest run src/screens/new-test-more.test.tsx src/lib/templates.test.ts src/screens/new-test-types.test.tsx` in `apps/web`. Expected: FAIL.
- [ ] **Step 3:** Implement. Then `apps/mac/Scripts/xc.sh test`.
- [ ] **Step 4:** The web suite and typecheck pass.
- [ ] **Step 5 (coordinator):** In the preview, start each of the seven and a translated page from its form on web and at 1,180 px; check the window-button space and that nothing scrolls sideways.
- [ ] **Step 6:** Commit "New test: forms and templates for sequences, product emails, listings, videos, AI answers, voice and support".

### Task 11: The reports for the new types

**Files:**
- Create: `apps/web/src/screens/more-card.tsx`, `apps/web/src/screens/more-card.test.tsx`
- Modify: `apps/web/src/screens/report.tsx` (Overview shows the card for the kind, where the other cards sit; a product email gets `InboxCard`; a translated website report gets one line), `packages/engine/src/report.ts` (the export gets a section from `morePart`), `packages/engine/src/moreActs.test.ts` (the export test), `apps/web/src/lib/measures.ts`, `apps/web/src/lib/measures.test.ts`

**Interfaces:**
- Consumes: `seriesSummary`, `shelfSummary`, `answerSummary`, `voiceSummary`, `supportSummary`, `morePart`, `Kind.caveat` (Tasks 1, 2).
- Produces:
  - `MoreCard({ run, open })`: the same content as `moreFigures`, in the app's components. Sequence: a row per email; a row where someone left the list is a button that calls `open(visitor, step)` with the summary's `step`. Shelf: the counts, "Its place varied from person to person.", and when the built-in neighbours were used "The others were climbOS’s plain built-in ones." AI answer: the counts, the rivals, each buyer's question with the answer behind a "Read the answer" disclosure (escaped text, sources as words), and, always, the day and "One assistant, one day. Other assistants may answer differently." In a branded export the assistant is called "an AI assistant" and never named. Brand voice: a row per piece with the readers' quoted sentences, then the `never` words found. Support: a row per exchange, or "Too few read it to say". Zero cases read as findings: "Nobody opened the first email. That is the finding.", "Nobody opened it. That is the finding.", "The assistant never named it. That is the finding."
  - a translated website report: one line under the verdict, "Read by 7 people whose first language is German.", and the Checks area "Language" on the Technical tab
  - `measuresFor`: a sequence and a product email get the email measures; a listing gets conversion rate, labelled "Install rate"; a video gets click rate, labelled "Click-through rate"; an AI answer, brand voice and support get none, and their Real results card says "There is no number to enter for this type yet."
  - the export (`reportHtml`) gets `morePart(run)` as a section where the inbox, ad, social and document parts go; a website report's HTML is byte-identical

- [ ] **Step 1: Write the failing tests:** the card for each type with a 4-person run; the three zero cases; clicking an email row calls `open` with a step whose `url` is in that day; an answer of `<i>x</i>` shows as text and nothing in the card is a link out; the branded export of an AI answer run doesn't contain "Claude" or "climbOS"; no card shows gender or income; `measuresFor("youtube")` is click rate; the export of a sequence run contains "Email by email" and the caveat, and the examples run's hash is unchanged.
- [ ] **Step 2:** Run the web tests named and `npx vitest run src/moreActs.test.ts` in `packages/engine`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The web and engine suites pass.
- [ ] **Step 5 (coordinator):** In the preview, open a finished test of each type on web and at 1,180 px, light and dark; click an email row and check the replay opens on that day.
- [ ] **Step 6:** Commit "Reports for the new types: email by email, what the assistant said, where the voice changed".

### Task 12: Competitor watch

**Files:**
- Modify: `apps/cloud/convex/watches.ts` (fill), `apps/cloud/convex/schedules.ts` (`create` refuses what a watch may not have; `begin` runs the look first for a watch; `tellAfter` calls `noteAfter`), `apps/web/src/screens/schedules.tsx` (a "Competitors" section), `apps/web/src/server/actions.ts` (`watches.create`, `watches.list`, `watches.tests`)
- Create: `apps/cloud/test/watches.test.ts`, `apps/web/src/screens/watch.tsx`, `apps/web/src/screens/watch.test.tsx`

**Interfaces:**
- Consumes: `schedules.watch`, `runs.watch`, `by_watch` (Task 7); `REFUSES`, `Setup.polite` (Tasks 1, 8); the existing `schedules.create`, `look`, `looked`, `words`, `changed`, `send`, `letter`, `fineLimit`.
- Produces:
  - `MOST_WATCHES = 10`
  - `watches.create` (internalMutation): the arguments of `schedules.create` plus `name: v.string()`, with `every` fixed to "month", `signedIn` false, one audience, and `limit` required. Refusals: "Give the competitor a name.", "A watch runs once a month.", "Set a spending limit for each month’s test." (a limit that isn't `fineLimit`; there is no default anywhere on this path), "A team can watch 10 competitors." It stores a schedule with `watch: { name }` and a setup that has `polite: true`.
  - `begin` for a watch: the home page's words are looked at first (the existing `look` and `looked`, which keep `print`), then the test starts as any scheduled test does, under the schedule's own limit.
  - `noteAfter(ctx, run)`: for a finished run of a watch, writes `watch.note` and `watch.noteAt` from what the cloud already knows, with no AI: the grade then and now ("B (84), was C (72) last month"), how many problems are new and how many are gone (from the problems the run opened and closed), whether the home page's wording changed (`changed` on the two prints), and the run's headline. The first test's note is "First test. Next month’s note will say what changed." It then mails the person who set it up: the note, the report's link, and "Seen one of their newsletters or ads this month? Add it: LINK". For a run that failed with `REFUSES` it sets `watch.refused`, turns the schedule off and mails "NAME’s site refuses automated visits, so climbOS stopped watching it." It never retries.
  - `watches.list` (internalQuery): the team's watches with name, host, next date, limit, the last note and its date, `refused`, and the last three tests' grades. `watches.tests`: the runs with that `watch`, newest first, 24 at most.
  - the app: Schedules gets a section "Competitors" with a row per watch (name, site, next test, limit, last note in one line) and "Watch a competitor", which opens a sheet: Name, Website address, the group, how many people (3 to 10), "Spending limit for each month’s test" (empty, required, with the estimate beside it), the first date. The line "climbOS tests their public site once a month, as a visitor would, and leaves if the site refuses." A watch's page (`watch.tsx`) lists its notes by month, its tests, and two buttons, "Add their newsletter" and "Add their ad", which link to New test with `?type=`, `?site=` and `?watch=` in the address (Task 10 reads them, Task 9 passes `watch` on), so the test appears in the watch's list. Those tests start by hand through the ordinary forms and limits.

- [ ] **Step 1: Write the failing tests:** `watches.create` without a limit, with `every: "week"`, an eleventh watch and no name each refuse with their sentence; a created watch's setup has `polite: true`; a watch's test starts under its own limit and pauses at it as any test does; `noteAfter` after a second finished test writes a note holding both grades and "1 new problem"; Review focus 1: a run failed with `REFUSES` turns the watch off, sets `refused`, mails once, and the next tick starts nothing; a watch of a deleted team is removed as schedules are; `watches.tests` of another team's watch is refused; the sheet's Start is disabled until a limit is typed; the watch page lists a hand-added newsletter test under its month.
- [ ] **Step 2:** Run `npx vitest run test/watches.test.ts` in `apps/cloud` and `npx vitest run src/screens/watch.test.tsx` in `apps/web`. Expected: FAIL.
- [ ] **Step 3:** Implement. `_generated` doesn't change; if it does, stop and say so.
- [ ] **Step 4:** The cloud and web suites pass.
- [ ] **Step 5 (coordinator):** In the preview, set up a watch on web and at 1,180 px and check the empty limit blocks Start.
- [ ] **Step 6:** Commit "Competitor watch: a monthly test under a limit you set, with a note on what changed".

### Task 13: A whole campaign in the engine and the runner

**Files:**
- Modify: `packages/engine/src/campaign.ts` (fill), `apps/runner/src/worker.ts` (one line: `campaignSetup` on `c.before`, placed by Task 8)
- Create: `packages/engine/src/campaign.test.ts`, `apps/runner/test/campaign.test.ts`

`journey.ts` is not edited: an ad-to-page pair keeps every word.

**Interfaces:**
- Consumes: `landingSetup`, `adActs`, `feedActs`, `journey`, `journeySteps`, `seriesActs`, `seriesSummary`, `completed`, `block`, `portrait`, `escapeHtml`, `pairFile`.
- Produces:
  - `clickedAd(ad: Run, v: Visit): boolean`: `adActs(v).clicked` for a search ad, `feedActs(v).clicked` for a social ad
  - `wentOn(v: Visit): boolean`: `reachedAt` is set, or a step has `stoppedAt`, or the interview's `intent` is "act_now" (the same rule as the cloud's)
  - `campaignSetup(setup: Setup, before: Run): Setup`: for a website setup after an ad, `landingSetup` with `clickedAd` deciding who went (a social ad's arrival line reads "You were scrolling PLACE and tapped this: “TEXT” You are now on the page it opened."); for a sequence setup after a page, the people for whom `wentOn` is true, in motivation mode, each with the situation `ORIGINAL SITUATION You saw an ad from BRAND, opened its page and signed up there. What follows arrives over the next days.`; any other setup is returned unchanged
  - `type Campaign = { people: number; noticed: number; clicked: number; arrived: number; signed: number; emails: { n: number; opened: number }[]; stillThere: number; rows: { persona: Persona; clicked: boolean; signed: boolean | null; lastOpened: number | null; stopped: string | null }[] }`; `campaign(ad: Run, page: Run | null, emails: Run | null): Campaign | null`. Nobody is counted in a stage they didn't reach; a stage that hasn't a report yet is null in each row.
  - `campaignSteps(c: Campaign): { title: string; n: number | null; of: number }[]`: "Saw the ad", "Clicked", "Stayed on the page", "Signed up", "Opened email 1" … "Still on the list at the end"
  - `campaignFigures(ad, page, emails, from?, broke?: { page?: string; emails?: string })` and `campaignHtml(ad, page, emails, o)`: the funnel, then a row per person with how far they got and the first words they said at the stage where they stopped. `NO_SIGNUP = "That is the finding: the page didn’t turn a click into a sign-up for these people."` and the existing `NO_CLICK`. Ends with: "Simulated people are good at finding where a campaign loses them. They don’t predict click-through, sign-ups or sales."

- [ ] **Step 1: Write the failing tests:** `campaignSetup` of a page setup after a social ad run where 3 of 10 tapped through has 3 personas, each situation holding the post's words; of a sequence setup after a page run where one pressed the final button has that one person, told they signed up; Review focus 6: `campaign` with nobody clicking gives `clicked: 0`, null later stages and figures holding `NO_CLICK` and no "NaN"; three clicking and nobody signing gives `NO_SIGNUP`; someone who failed the page stage is in no later count; `campaignSteps` of a 3-email sequence has 7 rows; an ad-to-page pair's `journeyHtml` is byte-identical to its fixture; in the runner, a claimed side 2 with `before` plays only the person who went on, and a claimed side 1 after a social ad plays only the tappers.
- [ ] **Step 2:** Run `npx vitest run src/campaign.test.ts` in `packages/engine` and `npx vitest run test/campaign.test.ts` in `apps/runner`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The engine suite and those runner tests pass.
- [ ] **Step 5:** Commit "A whole campaign: the people who clicked see the page, and the ones who signed up get the emails".

### Task 14: A whole campaign in the app

**Files:**
- Create: `apps/web/src/server/campaign-start.ts`, `apps/web/src/server/campaign-start.test.ts`, `apps/web/src/screens/new-test-campaign.tsx`, `apps/web/src/screens/campaign-card.tsx`, `apps/web/src/screens/campaign.test.tsx`
- Modify: `apps/web/src/server/tests.ts` (`startTest` hands a campaign to `campaignStart`), `apps/web/src/server/actions.ts` (`tests.startCampaign`), `apps/web/src/screens/new-test.tsx` (a "Whole campaign" entry under the type picker that shows the form), `apps/web/src/screens/pair.tsx` (a campaign shows `CampaignCard`), `apps/web/src/server/report.ts` and `apps/web/src/server/study-html.ts` (the export of a campaign)

**Interfaces:**
- Consumes: Task 13; the cloud's `campaign` relation (Task 7); the ad, social ad and sequence starts (phase 3, phase 4, Task 9); `SeriesForm`; the search ad and social ad forms; the start key and `runs.release` of phase 3.
- Produces:
  - `campaignStart(who, input: { ad: StartInput; page: { url: string }; emails: StartInput; limit: number }, start): Promise<Result<"web", "runs.create"> & Noted>`: checks all three parts with their own refusals before anything is paid for or created; then one `runs.create` of three runs sharing a pair, relation "campaign", sides 0, 1 and 2, the same people on side 0, cloud only, under one start key so a lost answer never starts a second campaign. The one limit the person typed is split into three by each side's estimate; no side may spend past its share. Refusals of its own: "A campaign runs on climbOS servers.", "A campaign uses one group of people.", "A campaign can’t be a quick check: too few people would reach the emails.", "Use at least 10 people, so some reach the emails."
  - `CampaignForm` in `new-test-campaign.tsx`: three numbered sections on one page, "1. The ad" (a `Segmented` of Search ad and Social ad, then that form's fields), "2. The page it opens" (the ad's address, filled from the ad), "3. The emails that follow" (`SeriesForm`'s fields), then the group, one spending limit with the three estimates and their total shown before Start, and the line "The people who click the ad see the page. The ones who sign up there get the emails."
  - `CampaignCard({ ad, page, emails, open })` on the comparison page: the funnel from `campaignSteps`, the per-person rows, the waiting state of a later side ("Waiting for the page test to finish"), each side's own ending sentence when it ended without playing, links to the three reports, and the caveat. "Which side won" is hidden for a campaign.
  - the export: `campaignHtml`, and a shared page report that came from a campaign says its visitors came from the ad

- [ ] **Step 1: Write the failing tests:** each refusal with its sentence, and none creates a run; a good start creates exactly three runs with one pair and sides 0 to 2, and a second call with the same key creates none; the three limits add up to what was typed; the form shows three estimates and a total and blocks Start without a limit; Review focus 6: the card of a campaign whose ad nobody clicked shows zeros, `NO_CLICK` and both later sides' sentences, with no error; a card with side 2 still waiting says so; the export of a finished campaign contains "Signed up" and the caveat.
- [ ] **Step 2:** Run `npx vitest run src/server/campaign-start.test.ts src/screens/campaign.test.tsx` in `apps/web`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The web suite and typecheck pass.
- [ ] **Step 5 (coordinator):** In the preview, start a campaign on web and at 1,180 px and open the seeded finished, nobody-clicked and still-waiting samples.
- [ ] **Step 6:** Commit "A whole campaign in the app: one form, one limit, one funnel from the ad to the last email".

### Task 15: Tidy the six built-in people, hand-off and deploy

- [ ] **Step 1: Tidy the six built-in people (alone, before the release, with a review of its own).** In `packages/engine/shared/`, reword the six habits that speak of websites so they fit a reader of anything ("I leave a page that makes me hunt for the price", not "a website"); change no trait, name, number or order. Record the new website request fixture and pin the new website mark in `kinds.test.ts` and in the Global constraints of this plan's hand-off notes. Every other mark that moves is re-pinned in the same commit and listed. Add to the release notes, the Mac changelog and `HANDOFF.md`: "Six built-in people describe their habits in plainer words. Website tests made from today aren’t strictly comparable, person by person, with earlier ones." Expected: `speaks.test.ts` passes on the new fixture and the examples report hash is re-pinned once. If the owner would rather keep the old mark, this step is skipped whole and says so in the hand-off.
- [ ] **Step 2:** Run `pnpm check` (it now expects the helper's `more:` line). Expected: every step ✓. Run `apps/mac/Scripts/xc.sh test`. Expected: PASS.
- [ ] **Step 3 (coordinator):** Walk the local preview end to end on web and at 1,180 px: a five-email sequence, a receipt, a listing read from a link and one typed in, a video with two thumbnails, an AI answer with the fake runner's stored answers, a brand voice test with rules, a support test with a phone number in it, a translated page, a watch, a campaign. No real Claude and no real search.
- [ ] **Step 4:** Update `HANDOFF.md`: Features (the seven types and their checks, the shelf and its drawn neighbours, days in the inbox, how the assistant is asked and what the report may say, the scrub, voice rules, campaigns, competitor watch, translated pages and `READS`), Current state, Next steps (phase 7; the owner steps below), the small issues this phase left open, Change log. Append this phase's rulings and open issues to `docs/plans/2026-12-22-build-rulings.md`. Commit "Test types phase 6: hand-off".
- [ ] **Step 5:** Deploy in order. Convex first (`CONVEX_DEPLOYMENT=prod:dynamic-jellyfish-88 npx convex deploy`; optional fields, one literal and one index), then check at once that the live runner still claims. Then the Fly runner (`fly deploy -c apps/runner/fly.toml --ha=false` from the repository root), every machine on the new release. Then Vercel by merging to `main` and pushing, then the Mac release (patch version, `info.more` true) once the three are healthy. After Vercel, start one AI answer test of 3 people on the owner's own brand: if it fails with `SEARCH_OFF`, web search is off in the Claude Console (owner step 1) and nothing else is affected. Mark the phase live in `HANDOFF.md`.

> Controller note: the Font Awesome Pro metadata with sharp regular paths is at "/Users/faisalislam/Library/CloudStorage/Dropbox/Font Collection/Font Awesome/Font Awesome 7/fontawesome-pro-plus_v7.3.0_desktop 2/metadata/icon-families.json" (icons go into apps/web/src/ui/icons.ts as [viewBox, path]).

## Where each owner-approved item lives

| Item | Tasks |
|---|---|
| Email sequence | 1, 2, 3, 5, 7, 8, 9, 10, 11 |
| Product and onboarding emails | 1, 3, 7, 9, 10, 11 |
| App store listing | 1, 2, 3, 4, 8, 9, 10, 11 |
| Video title, thumbnail and opening | 1, 2, 3, 4, 8, 9, 10, 11 |
| AI search answer | 1, 2, 5, 6, 7, 8, 9, 10, 11 |
| Brand voice | 1, 2, 3, 5, 9, 10, 11 |
| Support replies and chatbot answers | 1, 2, 3, 5, 8, 9, 10, 11 |
| Whole campaign | 7, 13, 14 |
| Competitor watch | 7, 8 (`polite`), 12 |
| Translated pages | 1 (`translated`, `READS`), 2 (the writer's line), 3 (checks), 8 (audit), 9 (start), 10 (form), 11 (report line) |
| Templates for the new types | 10 |
| Tidy the built-in people | 15 |

Already taken by earlier phases and not repeated here: panels, design prototypes, real results by type and the model that agreed best (3 and 4); groups from analytics, screen-reader people, the accessibility report and templates for documents (5). Read-only connections, and reading a competitor's ads from an ad library, are phase 7.

## Lanes

At most five agents at once, reviews included (one beside a Mac release). A task starts when everything in "Needs" is committed.

| Step | Lane A: engine | Lane B: scenes and runner | Lane C: cloud and server | Lane D: assistant and watch | Lane E: checks and screens |
|---|---|---|---|---|---|
| 1 | 1 | | 7 | | |
| 2 | 2 | 4 | 12 | 6 | 3 |
| 3 | 11 | 8 | 9 | 5 | |
| 4 | 13 | 8 (its play tests) | 10 | | |
| 5 | | | 14 | | |
| 6 | 15 (alone) | | | | |

| Task | Needs |
|---|---|
| 7 | nothing |
| 2, 3, 4, 5, 6 | 1 (6 also needs 7's `usage.searches`, and mocks it until then) |
| 12 | 7; 8's `REFUSES` for its last test, which it mocks until then |
| 8 | 1, 2, 3 to start; 4, 5 and 6 before its `more.test.ts` step |
| 11 | 2 |
| 9 | 1, 3, 4, 7, and 12's commit (for `actions.ts`) |
| 10 | 9 |
| 13 | 2, 7, 8 |
| 14 | 9, 10, 11, 13 |
| 15 | everything |

The longest chain is 1, 4, 9, 10, 14, 15. Task 5 may start in step 2 beside Task 4 when a seat is free, since each fills files of its own.

Files more than one task edits, and the order that keeps them apart:

- `packages/engine/src/types.ts`, `index.ts`, `kinds/index.ts`, `shared/engine.json`: Task 1 only. It creates `moreChecks.ts`, `scrub.ts`, `moreActs.ts`, `answer.ts` and `campaign.ts` with their export lines, so Tasks 3, 2, 6 and 13 each fill a file of their own.
- `packages/engine/src/analyst.ts`, `signals.ts`, `ad.ts`: Task 2 only. `claude.ts`, `run.ts`: Task 6 only. `visitor.ts`: Task 8 only. `report.ts`: Task 11 only. `journey.ts`: nobody. `moreActs.test.ts`: 2, then 11. `shared/` people files: Task 15 only.
- `packages/scenes/src/index.ts`: Task 1 only. `shelf.ts`, `shelf-bank.ts`: 1 (signatures), then 4. `series.ts`, `sheets.ts`: 1, then 5. `inbox.ts`, `paper.ts`: Task 5 only.
- `packages/email/src/checks.ts`, `auth.ts`: Task 3 only.
- `apps/runner/src/subject.ts`, `audit.ts`, `mac.ts`, `scripts/check.mjs`: Task 8 only. `worker.ts`: 8, and 13 only fills the function 8 already calls. `gateway.ts`: Task 6 only. `browser.ts`: nobody.
- `apps/cloud/convex/*` and `_generated`: Task 7 only, except `watches.ts` (7 declares, 12 fills) and `schedules.ts` (Task 12 only).
- `apps/web/src/server/tests.ts`: 9, then 14. `actions.ts`: 12, then 9, then 14. `link.ts`: Task 9 only. `people.ts`: nobody (the shelf call reuses the "results" act).
- `apps/web/src/screens/new-test.tsx`: 10, then 14. `new-test-types.tsx`, `new-test-email.tsx`, `lib/templates.ts`, `lib/mac.ts`, `apps/mac/App/Shell.swift`, `CHANGELOG.md`: Task 10 only (15 adds the release line). `lib/test-types.ts`: 1, then 10. `report.tsx`, `lib/measures.ts`: Task 11 only. `pair.tsx`: Task 14 only. `schedules.tsx`: Task 12 only.

Lanes may slide forward when a task's needs are done, as long as these orders hold. Reviews that can be combined under the owner's speed ruling: 4 with 5 (scenes), 10 with 11 (screens), and 13 with the engine half of 2 when they land together. Task 1 keeps its own review because it sets the prompts and their marks. Tasks 3 (personal data), 6 and 7 (money and the claim), 8 (the visit loop and a refusing site), 9 (fetching and refusals), 12 (unattended spending), 14 (one start, one charge) and step 1 of Task 15 (the website mark) keep a review of their own. Minors go to the final fix wave; only Critical and Important findings trigger a fix round.

## What to drop first if time is short

In this order, each without touching the rest:

1. Task 15 step 1, tidying the six built-in people. It is the only work here that moves the website mark, and nothing depends on it.
2. Versions of a video and a listing (the "Add a version" rows in Task 10 and the versions line in Tasks 7 and 9). One title and thumbnail still test.
3. The link way in for a listing (`listing.ts`, `listing.read`, "Read it"). Typing and uploading still work.
4. "Add their newsletter" and "Add their ad" on a watch's page. The monthly site test and its note stay.
5. Tasks 13 and 14, the whole campaign. They are the largest pair and the last to start; ad to page and the sequence each still work alone.

Not droppable without the owner: the scrub, the limits on a watch, and the wording about one assistant on one day.

## Conflict scan of this plan

Done while writing, by reading the code on `test-types-3` at `f49c8b53`, the phase 4 worktree, the phase 3 and 4 ledgers and the phase 5 plan. What it found is already fixed in the tasks above.

| Found | Fixed by |
|---|---|
| Tasks 2, 3, 6 and 13 would each add an export to the engine's `index.ts`, and 4 and 5 to the scenes' (the phase 3 F4 mistake) | Task 1 creates the files and both sets of export lines |
| `types.ts` wanted by the kinds, the assistant (`Asked`, `Run.answers`, `Usage.searches`), the watch (`polite`) and translated pages | all of it is in Task 1 |
| `analyst.ts` wanted by the new kinds, the rules and translated pages | Task 2 writes every line |
| `visitor.ts` would be edited for days in the inbox while phase 5 changed its step limit | one hook, `Kind.next`, in Task 8 only; a kind without it runs the old code |
| A sequence's later days can't be reached by a link a real person would press | the visit loop moves the reader on when they close the inbox, and tells them the day |
| `inboxActs` reads fixed paths, so day 2 would count as day 1 | day 1 keeps today's paths, later days sit under `/d/N`, and `dayVisit` strips the prefix |
| `inboxScene` writes absolute addresses | one optional argument; without it the output is byte-identical and pinned |
| `Kind.inbox` is fixed per kind but a sequence may be personal or cold | the kind says "personal"; the scene and the opening read `fields.inbox` |
| The audit runs before the reasons to come are written, so an AI answer has nothing to draw yet | the audit sees a sheet with the category only; each buyer's scene is drawn when first asked for |
| The assistant's question would need a second writing call | the person's reason to come is the question (`arrives` asks for it), so no new call |
| `Brain` has no server tools, and a search is billed outside tokens | `Request.search`, `Usage.searches`, `dollars`, the runner's `estimate` and the cloud's `cost`, all in Tasks 6 and 7 |
| `credits.settle` validates `usage` strictly, so a new field from a new runner would be refused by an old Convex | optional field; Convex deploys before the runner, said in the Global constraints |
| A paused search turn comes back as `pause_turn`, which nothing handles | `askAssistant` resends it up to 3 times |
| Web search can be turned off in the Console and fails as a 400 | `SEARCH_OFF`, a plain sentence, and a check in the deploy step |
| A restart half-way would pay for every answer again | answers are kept on the run one by one and never asked twice |
| A chat app can't ask Claude on climbOS's connection | refused at start and in the cloud |
| A shelf's neighbours have no real pictures, so the tested one stands out | the list shows no screenshots, the others use phase 4's drawings, `made` and a "Not checked" line say so, and owner step 3 offers better pictures |
| `paperScene` reads a file or pasted text only | one optional argument of ready sheets; `sheetsFor` builds them |
| A support exchange and its rules don't fit a 2,000-character field | exchanges and pieces are in `subject.text` with marker lines; rules are lines of a field, 10 of 200 at most |
| Support text would reach the cloud and Claude before anyone looked | scrubbed in the browser, again on the server, and `scrubbed` lets the server tell |
| A test holds 10 files and 20 fetched pictures; a sequence has up to 7 emails | 7 fits; fetched pictures share the one cap across its emails |
| A schedule starts in the cloud, which can't call the web server's safe fetch | a watch tests the site only, as a website test; newsletters and ads are added by hand through the existing forms |
| A scheduled test of someone else's site would crawl without asking | `Setup.polite`: `robots.txt` from the first page, and a refusal ends the test and the watch |
| `schedules.create` works a limit out from defaults | `watches.create` requires a typed limit and has no default |
| `watches.ts` filled later would change `_generated` again | Task 7 declares every function with its validators |
| `adSide` and `landingSetup` know only a search ad and one hop | `stageBefore`, `wentOn`, `clickedAd` and `campaignSetup`; an ad-to-page pair keeps its code and its fixture |
| A held third side could fill the claim's window | it is held and passed over exactly as a page side is, under the same read budget, and Task 7 tests 100 of them |
| An old runner or Mac helper would play a new kind as a page | the claim names the kinds, and This Mac needs `more` |
| `actions.ts` wanted by 9, 12 and 14, `tests.ts` by 9 and 14, `new-test.tsx` by 10 and 14, `worker.ts` by 8 and 13 | the orders in "Lanes" |
| A translated page as a new kind would change website prompts | it is a website test with one setup field; only the writer and the checks read it |
| The six built-in habits can't change without moving the website mark | Task 15 step 1, alone, last, and first to drop |
| Preview steps need a server (F25) | marked "(coordinator)" |

Accepted, so a reviewer needn't flag them: `wentOn` is written twice, in the engine and in the cloud, since the cloud doesn't import the engine. A reader's patience starts fresh each day of a sequence. The assistant is asked with no system text, so the answer is the plain model's and not a product's. `scrubSupport` leaves a name that sits inside a sentence, and the form says so. `looksLike` is a word count, not a language detector, and only ever warns. A watch's note is composed without AI.

## Rulings made while planning

- Ruling: email sequences and product emails belong to this phase. The spec lists them under goal 6 and no earlier plan took them. Cost if wrong: none.
- Ruling: a sequence is one test and one visit per person, with the inbox drawn once per day and the engine moving the reader on. Someone who unsubscribes or marks it as spam gets no later email. Days are told, not waited for, and patience starts fresh each day. Cost if wrong: later emails read more kindly than after real days; the caveat says a few minutes stand in for days.
- Ruling: a sequence is uploaded as 3 to 7 `.eml` or `.html` files; it has no paste way in and no link way in. Cost if wrong: add paste per email.
- Ruling: a product email is a fourth email kind that is told the moment it arrives in (signed up, bought, asked for a reset). It gets no unsubscribe, address or spam-word check. Cost if wrong: one check too few.
- Ruling: one new scene, the shelf, serves both the app list and the video screen. A video is shown on a home screen of suggestions, as the menu says, and a listing in search results for one term. Cost if wrong: a second look for search on videos.
- Ruling: the shelf's other items are written by Claude once at start on the team's credit, with built-in ones for chat-app tests and failures, and their pictures are phase 4's drawings. The list shows no screenshots for anyone. The report says the others were drawn. Cost if wrong: the tested icon or thumbnail gets more attention than in a real store; owner step 3.
- Ruling: a video's opening is the still frames and captions phase 4 already draws, at most 60 seconds uploaded. Nothing plays and there is no sound. Cost if wrong: openings that depend on motion or music are judged on stills.
- Ruling: a listing's link is read once, for its own JSON-LD and Open Graph fields only, after `robots.txt`, and fills the form for the person to check. Pictures are never fetched for them. A video has no link way in. Cost if wrong: more typing.
- Ruling: the AI answer test asks Claude only, with Anthropic's basic web search tool, at most 3 searches a question and 10 questions a test, with the buyer's country as the search location. The model is the one the team uses to prepare a test. There is no setting for other assistants in this phase; the spec's "added when the owner puts their keys in Admin" is owner step 2. Cost if wrong: one assistant's view only, which every screen says.
- Ruling: each buyer's question is their reason to come, written by the existing call with one more line, and the brand's name is never in it. The brand and rivals are counted in the answers by whole-word match; what else was recommended is for the report's writer, who must quote. Cost if wrong: a brand with a common word for a name is over-counted.
- Ruling: buyers then read their own answer and are asked what they would do. The grade comes from them, and people who were given no mention of the brand are left out of clarity and trust, as with an unnoticed ad. Cost if wrong: grades rest on few people when the brand is rarely named.
- Ruling: an AI answer test is never played by a chat app, and runs on This Mac only through climbOS's own connection. Cost if wrong: no free way to run it.
- Ruling: brand voice is 2 to 8 pasted pieces, read by customers, with free measures per piece, banned words checked exactly, and written rules judged by the report's writer with a quote for each breach. No rule is counted by a machine unless it is a banned word. Cost if wrong: a rule the writer misses.
- Ruling: support replies and chatbot answers are one type. Each customer reads one exchange as their own, three readers at least per exchange, and is never told whether a person or a chatbot answered. Cost if wrong: a switch in the opening.
- Ruling: the scrub replaces emails, phones, card numbers, order-like numbers, street addresses, tracked links and the names in greetings and sign-offs, in the browser and again on the server. It can't find a name inside a sentence and says so beside a preview. Cost if wrong: a name in running text reaches Claude; the person was shown it first.
- Ruling: a whole campaign is three linked tests in the cloud's existing pair, started together under one limit. The ad may be a search ad or a social ad. The people who get the emails are those who pressed the page's final button, reached its goal, or said they would act now. At least 10 people, no quick check, climbOS servers only. Cost if wrong: thin last stages, shown as they are.
- Ruling: competitor watch tests the competitor's site once a month as a schedule with a typed limit and `polite` reading, and writes its note from grades, problems and wording without AI. Newsletters and ads join a watch by hand through the ordinary forms, with a monthly reminder. Reading a competitor's ads automatically needs an ad library account and is phase 7. Cost if wrong: one internal route later for newsletter links.
- Ruling: weekly watches aren't offered, and a team may watch 10 competitors. Cost if wrong: two numbers.
- Ruling: a translated page is a website test, not a new kind. Only people whose first language it is take part, the writer is told it is a translation, and the readers aren't primed to hunt for mistakes. `READS` is twelve languages climbOS can check and has or can write people for; no right-to-left language is in it yet. Cost if wrong: the list grows.
- Ruling: a translated test isn't compared with its original in this phase. Cost if wrong: one relation later.
- Ruling: a video and a listing can be compared in up to three versions with the same people. Fix and test again isn't offered for the new types. Cost if wrong: one more rewrite path.
- Ruling: real results: sequences and product emails use the email measures, a listing an install rate, a video a click-through rate; the other three have none. Cost if wrong: one literal each.
- Ruling: tidying the six built-in people is in this phase's release, as the spec says, as one step done alone with its own review, and is the first thing dropped. Cost if wrong: website tests before and after differ slightly person by person, which the release notes say.
- Ruling: the Mac bridge gets one key, `more`, for all seven types and translated pages. Cost if wrong: a finer switch later.

## Owner steps

None of these blocks the build. This phase adds no dependency, download or account.

1. **Web search in the Claude Console.** It is on unless someone turned it off under Settings, Capabilities. Searches cost $10 per 1,000 on top of tokens, on the key climbOS already uses, so a 10-person AI answer test adds at most $0.30 in searches. If you'd rather not have it on, the AI answer test fails with a plain sentence and everything else works.
2. **Other assistants.** Asking ChatGPT, Gemini or Perplexity needs an account, a key and a paid plan with each, and a decision about sending buyers' questions to them. Not built. What is built asks Claude only and says so everywhere.
3. **Better pictures for the shelf.** The other apps and videos use simple drawings. About 24 thumbnails and 16 icons made once through the ChatGPT app would make the shelf fairer to look at; say yes and they go into the bank. Until then the report tells you the others were drawn.
4. **A competitor's ads.** Reading them automatically means the Meta Ad Library or Google's transparency pages, which need an account and refuse automated reading. That is phase 7. Until then, add an ad you saw by hand from the watch's page.
5. **Try your own material after deploy.** One real sequence, one listing link, one video with its first 30 seconds, one AI answer test on your own brand, and a few real support replies. Check the support preview once to see what the scrub leaves. No automated test uses real Claude, a real search or a real store page.
6. **Decide about the six built-in people.** Rewording them moves the website prompt mark once, as you approved on 21 December. Say no before the release and the step is skipped.
7. **More languages for translated pages.** Twelve to start. Name any you need, right-to-left ones included, and they are added with their checks.
8. **A Mac release follows the deploy** (`more`), so the Mac app can play the new types. Until it is installed they run on climbOS servers.
