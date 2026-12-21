# Test types, phase 5: documents, groups from analytics, screen-reader people and the accessibility report. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Five kinds of document can be tested like a website. A sales or pitch deck is flipped through slide by slide. A proposal or quote is read page by page by people with a say in the decision. A one-pager, case study or lead magnet gets half a minute and a question about what stuck. A press release arrives in a journalist's inbox between other pitches. A job post sits on a job site between other posts. With them come free checks, templates, a group of people matched to a team's real traffic from a file they export or numbers they type, people who use a screen reader and hear the page instead of seeing it, and an accessibility report grouped by WCAG rule.

**Architecture:** Five kinds in the engine carry the wording and the free checks. `Kind.scene` gains `slides`, `paper` and `board`, and a press release is a third email kind that reuses the whole inbox path. A PDF is drawn by the pdf.js path that Page tests already use, which now also returns each page's text. A PowerPoint or Word file is a zip of XML: the web server and the runner walk its directory without unpacking anything, and the runner unpacks only the parts it needs inside its own sealed WebKit with the browser's `DecompressionStream`, so Fly and the packed Mac helper need nothing new. Those files are shown as words and pictures, never with their design, and everyone is told so. A traffic file is read in the person's browser and never uploaded; only percentages are kept. A screen-reader person gets Playwright's accessibility snapshot as a numbered list and no picture.

**Tech stack:** TypeScript, Vitest, convex-test, Next.js 16, Playwright WebKit 1.66 (`ariaSnapshot({ mode: "ai" })`, `aria-ref=` locators), pdf.js (already in the runner), axe-core (already in the runner), zod, SwiftUI (two keys in the Mac bridge). No new npm dependency, no new download, no account and no paid service.

**Spec:** [docs/superpowers/specs/2026-12-21-more-test-types-design.md](../specs/2026-12-21-more-test-types-design.md) (goal 5 and "Improvements: with phase 5 and 6"), with the Documents table in [docs/plans/2026-12-21-audit-types-plan.md](../../plans/2026-12-21-audit-types-plan.md), "Groups from your analytics", "Screen-reader people", "Accessibility report" and "Templates per test type" in [docs/plans/2026-12-21-improvements.md](../../plans/2026-12-21-improvements.md), and the rulings in [docs/plans/2026-12-22-build-rulings.md](../../plans/2026-12-22-build-rulings.md).

This plan assumes phases 3 and 4 are finished as their plans describe ([2026-12-22-test-types-3-ads.md](2026-12-22-test-types-3-ads.md), [2026-12-22-test-types-4-social.md](2026-12-22-test-types-4-social.md)). Names from them used here: `Kind.scene`, `Kind.reason`, `Kind.closing`, `Kind.place`, `Kind.rotates`, `didLine` and the `did` argument of `transcript`, `pictureSize`, `shown`, `SceneFile.at`, `within` and `pdfPages` in the runner's `subject.ts`, `landingFields`, `socialSubject`, `Template.fields`, `measuresFor`, `macSocial`, `fnv1a`, `scenePath`, `underPath`, `actionRow`, `REAL_BRANDS`, `writtenResults`. `Kind.made` is new here (Task 1). An implementer who finds one of them under another name uses the name in the code and says so in the report.

Work on a new branch `test-types-5` from `test-types-4` after its hand-off commit.

## Global constraints

- A website test plays, asks and reports exactly as before: `promptsMark()` is `1b556a5b8b6d6533` for a setup without `subject`, every request in `packages/engine/src/kinds/website-request.json` is unchanged (`speaks.test.ts`), and the sha256 of the examples run's report HTML pinned in phase 1.5 is unchanged. This holds for every person whose access need isn't `screenReader`.
- The other marks stay: page `7136afd0365bde2c`, newsletter `97b5ef5a602ee94a`, cold email `ac038b97024b3893`, and the search ad mark and the five phase 4 marks as pinned in `kinds.test.ts`. Task 1 prints and pins any of those that isn't pinned yet, before anything else changes.
- `ENGINE_VERSION` stays 3. Nothing in this phase changes a website, page, email, ad or social result.
- climbOS never sends an email, publishes a post, submits a job application, contacts a journalist or calls an analytics service. Read-only connections to Google Analytics and the others are phase 7.
- Simulated people don't predict coverage, applications, signed deals, downloads or sales. Every report, comparison and export of the new types says so in the kind's `caveat`. Real results are listed beside what the simulated people did and never turned into a forecast. Agreement is shown only once a type has at least 5 results.
- Visitors never submit, pay, sign up or sign in. The code stops the final button, not the prompt. This holds for a screen-reader person who presses a button with the keyboard.
- Gender and income never appear in a prompt, a made-up job post, a filler email, a template, a fixture, a card or a traffic shape. A traffic file's gender, age and income columns are never read.
- **A simulated person is told what a real reader would know and nothing more.** No opening, tool description or page says which job post is under test, what the sender hopes people remember, or who the employer wants. Those reach only the report's writer.
- **The tested thing gets no edge over what surrounds it.** A job post's place in the list varies from person to person and is shared out evenly. The other posts have the same parts and about the same length. A press release's subject line gets the same row as the other emails.
- **The report's writer is told which parts climbOS made** (`Kind.made`) and never reports problems with them: the viewer around a deck, the inbox, the job site and its other posts, and the whole look of a PowerPoint or Word file that was shown as words and pictures.
- **A step cited as evidence opens the moment it names.** "Left on slide 7 at step 6" means `steps[6]` is the step taken while slide 7 was on screen. An action that leads to another page is counted on the step before that page, as `stepBefore` in `analyst.ts` does.
- **Free checks don't fail ordinary, acceptable work.** In this phase a document check is `pass`, `warning` or `notChecked`. None returns `fail`. Each check's test includes an ordinary document that passes it.
- **One bad item never throws away a paid answer.** A written job post that breaks a rule is dropped or swapped for a built-in one; the rest are kept.
- The spending limit pauses a test and asks. Every paid call goes through the team's credit and the gateway and shows in Spending under an `Act`. The one new paid call, the other job posts written at start, is bounded, comes after every refusal has been ruled out, and is never made for a chat-app test.
- No automated test calls real Claude, a real analytics service, real DNS, Fly, Vercel or a cloud Convex. Fetches in tests use a mocked `fetch`; runner tests use the local test site in `apps/runner/test/site.ts`.
- **Uploaded documents are untrusted.** A PDF must start with `%PDF-`. A PowerPoint or Word file must be a zip whose directory names `ppt/presentation.xml` or `word/document.xml`; an old `.ppt` or `.doc`, a password-protected file, a file with macros, one with more than 2,000 parts or more than 200 MB unpacked is refused in plain words before the test starts. Files are 25 MB at most. At most 30 slides or pages are shown. A picture inside a file is shown only when `pictureSize` accepts it (PNG, JPEG, GIF or WebP, 8,000 pixels a side, 40 million in all); EMF, WMF, SVG and TIFF are never shown. Macros, embedded files and OLE objects are never opened. No link in a document is followed, and none is drawn as a link. The server checks before the test starts and the runner checks again. A zip is unpacked only inside the runner's sealed WebKit on `office.climbos.invalid`, never in the runner's own process, part by part with a byte limit and a time limit on each.
- **A document never plays as a blank page.** A file that can't be read fails the test with one plain sentence.
- **Traffic files stay on the person's computer.** The file is read in the browser and never uploaded. climbOS stores country codes, device shares, a returning share and a date, and nothing typed freely. A file that lists individual people (an email, user id, client id or IP column) is refused.
- Anything that needs a new account, a paid service, a new download or a new dependency is out of scope and listed under "Owner steps" at the end.
- No public URL shows a document under test. Scenes are served only inside the runner's browser on `https://scene.climbos.invalid/`, under the existing policy that runs no script. A scene never reaches the network.
- UI: no native browser UI (custom menus, dialogs, pickers; no `title=` tooltips), 12px radius at most, pills only when logical, one-line subtitles, autosave, a progress bar for any wait over 0.5 s that says what is happening, centred content, the same on web and in the Mac WebKit shell (check the Mac window width, 1180 px, and the window-button space). Numbers in Inter tabular figures. Copy is short and plain, as in DESIGN.md. Write "climbOS" in prose. Never mention the Mac app or the local MCP on a public website page.
- Convex changes must be safe against live data: new fields are optional, a union only gains literals, indexes and tables are only added, and no stored row needs a backfill. Object syntax, validators on args and returns, `withIndex` reads, every read bounded with `take` or `paginate`. Regenerate `_generated` with `npx convex codegen` (it reads `.env.local`, an anonymous local deployment; never pass production settings).
- The runner's image is built from a whitelist and the Mac helper is packed by `apps/runner/helper.mjs`. This phase adds no workspace package and no npm dependency. If a task finds it needs one, it stops and reports; the coordinator asks the owner.
- The Mac bridge only grows: add keys, never change what existing ones mean (`apps/mac/CLAUDE.md`). The new keys are `docs` (the five types) and `screenReader`.
- Run from the repo root with `export PATH=$HOME/.nvm/versions/node/v24.22.2/bin:$PATH`. Never commit `apps/relay/`, `apps/web/.next-preview/` or `apps/cloud/test/preview.harness.test.ts`. Commit locally after each task with `git -c user.email=109661415+faisalibnislam@users.noreply.github.com commit -m "…" -m "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>" -- <paths>`; an implementer staging part of a shared file diffs against the real HEAD first. Don't push before the hand-off.
- Implementers stop at passing tests. The coordinator does every preview step and screenshot, one at a time (the preview harness sits on one fixed port). Per task, run the suites of the files touched plus the typecheck of the packages touched; the full runner suite and `pnpm check` run once before deploy.
- At most 5 agents at once, reviews included, and 1 beside a Mac release. The order is in "Lanes" below.
- Deploy order at the end: Convex, then the Fly runner, then Vercel, then the Mac release with `docs: true` and `screenReader: true`. The owner's standing instruction is to deploy phases 1 to 7 without asking. New accounts and paid services still need a yes.

## Review focus

1. **Files that lie or fight back** (an HTML page or a program named `.pptx`, a `.pptm` renamed `.pptx`, a password-protected `.docx`, a zip whose one part unpacks to 4 GB, a zip of 50,000 parts, a zip cut off after 2 KB, an XML part with a `<!DOCTYPE` and entities, a picture inside that is an SVG or says 30,000 pixels wide, a PDF with a password, a PDF of 400 pages, a PDF that never finishes drawing): nothing runs, nothing leaves the sealed browser, the start refuses in plain words, the runner never waits past its limits, and the test never plays a blank document. Pinned in Tasks 4, 8 and 11.
2. **Words that misbehave** (a slide that says `<script>alert(1)</script>`, a job title of `"><img src=x onerror=alert(1)>`, a hyperlink to `javascript:alert(1)`, right-to-left text and emoji, a 20,000-word Word file, a table of 500 rows, a paragraph with no spaces): the words show as typed, nothing runs, no link is clickable, long content is cut with a note, and a phone page never scrolls sideways. Pinned in Tasks 1, 5, 6 and 8.
3. **A document nobody gets through** (nobody passes slide 1, nobody opens the job post, a skim that ends on the clock before the reader acts): the report shows zeros and one plain line, no card errors, and a visit ended by the clock still has its closing questions and counts as finished. Pinned in Tasks 1, 2 and 13.
4. **A traffic file that isn't what it claims** (a list of users with email addresses, a semicolon file with a byte-order mark, percentages instead of counts, a "(not set)" row and a totals row, shares that don't add up, a 50 MB file, a country nobody in the group lives in): nothing is uploaded, the person gets one plain sentence or a group with what's missing said, and only percentages are stored. Pinned in Tasks 7 and 14.
5. **A page a screen reader can't make sense of** (nothing in the accessibility tree, 5,000 items, an item number that no longer exists after the page changed, a link that is off screen until it has focus, a dialog that traps focus, a final button pressed with the keyboard): the person hears what a screen reader would, a stale number gets a plain note, the final button is still stopped, and an old Mac helper is never offered such a person. Pinned in Tasks 9 and 12.
6. **Blame in the wrong place** (a Word file shown without its design, the built-in job posts used because the written ones failed, the inbox's own buttons, a slide list the study drew): the writer is told what the study made, no finding is about it, and the Checks tab says "Not checked" for the design. Pinned in Tasks 2 and 3.

---

### Task 1: The five kinds, their words, and every shared type

**Files:**
- Modify: `packages/engine/src/types.ts`, `packages/engine/src/kinds/index.ts`, `packages/engine/src/kinds/email.ts` (`pressRelease`), `packages/engine/shared/engine.json` (`titles.check`, `titles.need`, `titles.simulation`, `titles.leave`), `packages/engine/src/index.ts`, `packages/engine/src/visitor.ts` (the step limit only), `packages/scenes/src/fillers.ts` (`InboxType` gains `"press"`, which uses the work bank and times until Task 6), `apps/web/src/lib/test-types.ts` (`LOOKS`), `apps/web/src/ui/icons.ts`, `apps/web/src/server/tests.ts` (the `need` enum of `persona` gains `"screenReader"`)
- Create: `packages/engine/src/kinds/docs.ts` (`deck`, `proposal`, `onePager`), `packages/engine/src/kinds/job.ts`, `packages/engine/src/doc.ts`, `packages/engine/src/doc.test.ts`, `packages/engine/shared/roles.json` (`[]`), and five modules later tasks fill: `docChecks.ts` (exports `docChecks = (_s: Subject, _f?: DocFacts): Check[] => []`, and `jobChecks`, `pressChecks` returning `[]`), `docActs.ts`, `traffic.ts`, `heard.ts`, `access.ts` (each `export {};`)
- Test: `packages/engine/src/kinds/kinds.test.ts`, `packages/engine/src/kinds/people.test.ts`

`index.ts` gets its export lines for the new files here, so no later task edits it. `doc.ts` imports types only and never `kinds/index.ts`.

**Interfaces:**
- Produces, in `types.ts`:
  - `Need` gains `"screenReader"`, titled "Screen reader", with the simulation line "They get no picture. They hear the page as a screen reader reads it and move by headings, links and controls."
  - `Leave` gains `"time_up"`, titled "Time was up". It is added wherever leave reasons are listed for reports and never to the act tool's `leave_reason` choices, which would change the website prompts. `isFriction("time_up")` is false.
  - `Step.heard?: string` (what the screen reader read out before this step, 1,200 characters at most). `slimVisit` drops it.
  - `type AccessRule = { id: string; help: string; impact: string; criteria: string[]; places: number; pages: number; examples: Place[] }` and `Audit.access?: AccessRule[]`
  - `CheckArea` gains `"layout" | "substance"`, titled "Length and layout" and "What it says", appended last. `Part` gains `"opening" | "slides" | "proof" | "ask" | "summary" | "scope" | "price" | "terms" | "title" | "pay" | "duties" | "requirements" | "company"`.
  - `builtIn` gains `...(roles as typeof american)` from `shared/roles.json`, last.
- Produces, on `Kind`: `scene` gains `"slides" | "paper" | "board"`; `inbox` gains `"press"`; `steps?: number` (the most actions one visit takes; 30 when missing); `timeUp?: string` (said when `steps` ends a visit); `made?(subject: Subject): string` (one or two sentences for the report's writer on what the study made).
- Produces, in `visitor.ts`: the limit `visit.steps.length >= 30` reads `kind.steps ?? 30`. When that limit ends a visit and the kind has `timeUp`, the ending is `kind.timeUp` and `leaveReason` is `"time_up"`; otherwise nothing changes.
- Produces, in `doc.ts`:
  - `PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation"`, `DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"`, `PDF = "application/pdf"`, `isOffice(mime: string): boolean`
  - `MOST_SHEETS = 30`, `MOST_BLOCKS = 60`, `MOST_BLOCK_TEXT = 2000`, `MOST_ROWS = 40`, `MOST_CELLS = 8`, `MOST_DOC_PICTURES = 40`, `MOST_DOC_WORDS = 20_000`, `PAGE_WORDS = 450`, `GLANCE_STEPS = 6`, `DECK_STEPS = 45`, `BOARD_OTHERS = 7`, `BOARD_PLACES = 5`
  - `DECK = { first: "/", slide: "/s/", all: "/all", end: "/end" } as const`, `PAPER = { first: "/", page: "/p/", contents: "/contents" } as const`, `BOARD = { list: "/", own: "/job/own", apply: "/job/own/apply", save: "/job/own/save", company: "/job/own/company", other: "/job/" } as const`
  - `sheetOf(path: string): number | null`: `/` is 1, `/s/N` and `/p/N` are N, anything else null
  - `type DocBlock = { t: "h"; text: string; level: 1 | 2 | 3 } | { t: "p"; text: string } | { t: "li"; text: string } | { t: "table"; rows: string[][] } | { t: "pic"; name: string; alt: string }`, `type DocSheet = { title: string; blocks: DocBlock[] }`, `type Doc = { sheets: DocSheet[]; total: number; embedded: number; hidden: number }` (`total` sheets in the file, `embedded` files not opened, `hidden` pictures not shown)
  - `fitDoc(raw: unknown): Doc | null`: keeps only those shapes, cut to the limits above, control characters removed. Never throws.
  - `textDoc(text: string): Doc`: pasted text. A line starting `# `, `## ` or `### ` is a heading, a line starting `- `, `* ` or `• ` a list item, blank lines part paragraphs. `pagesOf(blocks: DocBlock[]): DocSheet[]` starts a new sheet at a heading once the sheet has 250 words, and at `PAGE_WORDS` words in any case; a sheet's title is its first heading, else its first 60 characters.
  - `words(text: string): number` (`Intl.Segmenter` with `granularity: "word"`, counting word-like segments)
  - `type DocFacts = { drawn: boolean; total: number; shown: number; scanned: boolean; embedded: number; hidden: number; sheets: { title: string; words: number; text: string; smallest: number | null }[] }` (`smallest` is the smallest text height as a share of the page's height, PDFs only; `text` 4,000 characters at most)
  - `FORMS = ["onePager", "caseStudy", "leadMagnet"] as const`, titled "One-pager", "Case study", "Lead magnet"
  - `readDoc(subject: Subject): { file: SubjectFile | null; drawn: boolean; form: (typeof FORMS)[number]; sender: string; points: string[]; seed: string }`: `file` the first file the kind shows; `drawn` when it is a PDF or a picture; `form` from `fields.form` ("onePager" when missing or unknown); `sender` from `fields.sender`; `points` the lines of `fields.points`, three at most
  - `type Job = { title: string; company: string; place: string; pay: string; where: "site" | "hybrid" | "remote" | ""; hours: "full" | "part" | "contract" | ""; text: string; term: string; wanted: string; seed: string }`; `readJob(subject): Job` (`title` is `subject.title`, `text` is `subject.text`, `term` is `fields.term` or else the title; a missing field is `""`)
  - `type OtherJob = { title: string; company: string; place: string; pay: string; where: Job["where"]; summary: string; body: string }`
  - `boardPlace(setup: Setup, reader: string): number`: `1 + ((fnv1a("place:" + seed) + i) % BOARD_PLACES)` with `i` the reader's index in `setup.personas`, so places are shared out evenly; 1 for an unknown reader
- Produces, the kinds. Each `study` is `text.study` reworded as `searchAd.ts` does it, with the "How real people use websites" section replaced by the block given and every other "website" or "site" made the kind's noun. Act and interview tools are reworded the same way.
  - `KINDS.deck`: `noun "deck"`, `plural "decks"`, `reader "reader"`, `readers "readers"`, `studyName "reading study"`, `describe "You describe slide decks for a reading study."`, `wants: ["work"]`, `scene: "slides"`, `steps: DECK_STEPS`, `parts: ["opening", "slides", "proof", "price", "ask"]`, `shows`: PDF and PPTX; `caveat`: "Simulated readers are good at finding problems. They don’t predict whether a deal closes or money is raised." Opening, after the situation line: `SENDER sent you this deck. You have a few minutes between other things. Go through it the way you normally would: read what holds you, skip what doesn't, and close it when you have seen enough.` ("Someone" without a sender).
    ```
    How real people read a deck they were sent
    - They flip. Most slides get a few seconds, and a slide full of text gets skipped.
    - They look for what it is, what it costs or asks, and why they should believe it. Often they jump ahead to find it.
    - They stop when they have their answer or lose interest. Few reach the last slide.
    - They don't read every slide to be polite, and they don't try to help the study.
    ```
  - `KINDS.proposal`: `noun "proposal"`, `plural "proposals"`, `reader "reader"`, `studyName "reading study"`, `describe "You describe proposals and quotes for a reading study."`, `wants: ["work"]`, `scene: "paper"`, `parts: ["summary", "scope", "price", "terms", "ask"]`, `shows`: PDF and DOCX; `caveat`: "Simulated readers are good at finding problems. They don’t predict whether a proposal is accepted." Opening: `SENDER sent your company this proposal, and it is on your desk because your company has to decide on it. Read it the way you would before that decision.`
    ```
    How real people read a proposal
    - They look for the price first, then for what they get for it.
    - They read the parts that touch their own job and skim the rest.
    - They look for what could go wrong: a vague scope, missing dates, terms that tie them in.
    - They rarely decide alone. They think about who else must agree and what those people will ask.
    - They don't read every page to be polite, and they don't try to help the study.
    ```
  - `KINDS.onePager`: `noun "one-pager"`, `plural "one-pagers"`, `reader "reader"`, `studyName "reading study"`, `describe "You describe short documents for a reading study."`, `wants: ["work"]`, `scene: "paper"`, `steps: GLANCE_STEPS`, `timeUp: "Your half-minute is up, and you put it away."`, `parts: ["headline", "body", "proof", "ask"]`, `shows`: PDF, DOCX and the four picture types; `caveat`: "Simulated readers are good at finding problems. They don’t predict downloads, leads or sales." Opening: `SENDER sent you this. You have about half a minute before your next thing. Skim it the way you normally would.` The interview's `purpose` reads "What they remember it said, in their own words. Only what stuck." and `could_do` reads "The claims, names or numbers they remember. Only what they could repeat to a colleague."
    ```
    How real people skim a short document
    - They give it half a minute at most.
    - They read the headline, the biggest numbers and whatever is in bold, and look at the pictures.
    - They remember one or two things, often not the ones the writer wanted.
    - They believe a claim more when a name, a number or a customer stands behind it.
    - They don't study it to be polite, and they don't try to help the study.
    ```
  - `KINDS.pressRelease`: built by `email(…)` in `email.ts` with `inbox: "press"`, `wants: ["work", "media"]`, `reader "journalist"`, `readers "journalists"` and what they are told: `This is your work inbox as you find it today. Much of it is news that people hope you will cover. Go through it the way you normally would.` `caveat`: "Simulated journalists are good at finding problems. They don’t predict coverage." `intent` reads "Whether they would cover it, ask for more or pass it to a colleague". The newsletter and cold email kinds keep every word and their marks.
  - `KINDS.jobPost`: `noun "job post"`, `place "job site"`, `plural "job posts"`, `reader "job seeker"`, `readers "job seekers"`, `studyName "job search study"`, `describe "You describe job posts for a job search study."`, `wants: ["work"]`, `scene: "board"`, `rotates: true`, `parts: ["title", "pay", "duties", "requirements", "company"]`, `shows: () => false`; `caveat`: "Simulated job seekers are good at finding problems. They don’t predict how many people apply or who is hired." Opening: `You searched a job site for “TERM”. These are the results. Look through them the way you normally would.` ("jobs like yours" without a subject). `arrives`: `Each of them is looking at jobs like “TERM” today. Give each a reason in their own working life to be looking now. Don't mention a company or a particular post.` `reason`: `"to be looking at jobs right now"`. `closing(subject)`: `These questions are about one of the posts you saw: “TITLE” at COMPANY.` ("one of the posts you saw" when either is missing; it never throws, since `promptsMark` calls it with a search ad). The interview gets the search ad's `noticed` question first, and `intent` reads "Whether they would apply: now, maybe later, unlikely or no".
    ```
    How real people look through job posts
    - They scan titles, companies, places and pay. Most posts are never opened.
    - A post with no pay or no place loses many of them before they open it.
    - Once inside they look for what the work is, what is asked of them and what they get. A long list of requirements puts off people who meet most of it.
    - They save far more posts than they apply to. Applying takes effort, so they do it only when the job fits.
    - They don't open every post to be thorough, and they don't try to help the study.
    ```
  - `made(subject)`: deck `The study made the viewer around the slides: the bar, the buttons and the slide list. Don't report problems with them.`; proposal and one-pager the same with "pages" and "contents list"; a job post `The study made the job site, the other posts and their order. Each person saw the post under test at a different place in the list. Don't report problems with the site or the other posts.` plus, when `fields.boardBy` is `"bank"`, ` The other posts were climbOS's plain built-in ones, so don't compare their writing with the post's.`; a press release `The study made the inbox and the other emails. Don't report problems with them.` When `readDoc(subject).drawn` is false, a deck, proposal or one-pager adds: ` The file was shown as words and pictures only. Its fonts, colours, spacing and layout are the study's, not the author's. Report nothing about how it looks.`
  - `LOOKS`: `deck { title: "Deck", note: "Readers flip through your slides", icon: "presentation-screen", shows: "one PDF or PowerPoint file (.pptx)" }`, `proposal { title: "Proposal", note: "People with a say in the decision read it", icon: "file-signature", shows: "one PDF or Word file (.docx), or pasted text" }`, `onePager { title: "One-pager", note: "Readers skim it for half a minute", icon: "file", shows: "one PDF, Word file (.docx) or picture, or pasted text" }`, `pressRelease { title: "Press release", note: "Journalists find it in their inbox", icon: "tower-broadcast", shows: ".eml or .html files, or pasted text" }`, `jobPost { title: "Job post", note: "Job seekers meet it among other posts", icon: "briefcase" }`. The five icons are Font Awesome Pro 7 Sharp Regular, from the metadata named at the end of this plan.

- [ ] **Step 1: Pin the marks first.** In `kinds.test.ts` make sure the search ad mark and the five phase 4 marks are pinned by value; print and pin any that isn't. Run `npx vitest run src/kinds` in `packages/engine`. Expected: PASS. Stop if the website, page or email marks differ from the Global constraints.
- [ ] **Step 2: Write the failing tests** in `kinds.test.ts`, `doc.test.ts` and `people.test.ts`:
  - each of the five kinds has the `noun`, `readers`, `scene` or `inbox` above; `KINDS.deck!.shows(PPTX)` is true and `shows(DOCX)` false; none shows `image/svg+xml`, `text/html`, `application/vnd.ms-powerpoint` or `application/vnd.ms-powerpoint.presentation.macroEnabled.12`
  - no study, act or interview text of the deck, proposal, one-pager or job post matches `/website|\bsite\b/i` (the job post's own "job site" excepted)
  - the job post's `opening`, `arrives`, study, act and interview texts contain neither the subject's title nor its company nor `fields.wanted`, for a subject with all three set; only `closing` names the title and company
  - a one-pager's opening contains none of `fields.points`
  - the five new marks are 16 hex digits, different from each other and from every pinned one, and every pinned one is unchanged; `KINDS.jobPost!.closing!({ type: "searchAd", title: "", files: [], fields: {} })` doesn't throw
  - `made` of a deck with a PPTX file contains "Report nothing about how it looks" and with a PDF doesn't
  - `title("check", "layout")` is "Length and layout"; `title("need", "screenReader")` is "Screen reader"; `title("leave", "time_up")` is "Time was up"
  - `sheetOf("/")` is 1, `sheetOf("/s/12")` is 12, `sheetOf("/all")` is null
  - Review focus 2: `fitDoc` of a sheet whose text is `<script>alert(1)</script>` keeps the text as typed; of 500 table rows keeps 40; of `"nonsense"` and of `{ sheets: 3 }` is null; `textDoc` of 1,000 words gives three sheets, and of text with no spaces gives one sheet and doesn't hang
  - `words("Hello, wörld — 你好")` counts 3 or 4 as `Intl.Segmenter` does, and the test pins the number it prints
  - `boardPlace` over 10 personas gives each of the 5 places twice
  - Review focus 3, in a visitor test with the fake brain of `speaks.test.ts`: a one-pager visit that never leaves ends after 6 steps with `leaveReason: "time_up"`, the ending text is the kind's `timeUp`, the interview is asked and the visit is complete; a website visit still ends at 30 with "ran_out_of_patience"
  - `people.test.ts`: `person(p, "desktop", KINDS.proposal!.wants, KINDS.proposal)` matches neither `p.gender` as a word nor `/income/i`
- [ ] **Step 3:** Run `npx vitest run src/kinds src/doc.test.ts` in `packages/engine`. Expected: FAIL, kinds missing.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** Run the engine, scenes and web suites and `pnpm -r --if-present typecheck`. Expected: PASS, including "website prompts are unchanged" and the report hash pin.
- [ ] **Step 6:** Commit "Document tests: decks, proposals, one-pagers, press releases and job posts as kinds".

### Task 2: What people did with a document, and how the writer is told

**Files:**
- Modify: `packages/engine/src/docActs.ts` (fill), `packages/engine/src/analyst.ts` (`wordsOf`, `profile`, `analyse`, `secondLook`; export `stepBefore`), `packages/engine/src/signals.ts`
- Test: `packages/engine/src/docActs.test.ts`, `packages/engine/src/kinds/doc-speaks.test.ts`; every existing `*-speaks.test.ts` unchanged and passing

`analyst.ts` is edited by this task only, so it also carries the two lines Task 9 needs.

**Interfaces:**
- Consumes: Task 1; `scenePath`, `underPath`, `actionRow`, `block`, `mark`, `plural`, `portrait`, `escapeHtml`, `completed`.
- Produces:
  - `type SheetActs = { seen: number[]; reached: number; of: number | null; finished: boolean; list: boolean; leftOn: number | null; leftAt: number | null }`; `sheetActs(v: Visit): SheetActs`: `seen` the distinct sheets stood on, in order; `reached` the highest; `of` the M of a step's `pageTitle` (`Slide N of M: …` or `Page N of M: …`, null when no step has one); `finished` a step on `DECK.end` or `reached === of`; `list` a step on `DECK.all` or `PAPER.contents`; `leftOn` the sheet of the last step that is on one, `leftAt` that step's `index`
  - `type SheetSummary = { readers: number; finished: number; list: number; sheets: { n: number; title: string; saw: number; leftHere: number; bad: number; step: { visitor: string; step: number } | null }[] }`; `deckSummary(run)` and `paperSummary(run)`, null for other kinds: one row per sheet up to the highest anyone reached; `title` from the `pageTitle` of a step on it; `bad` the people whose mood on it was confused, frustrated or bored; `step` the first step taken on that sheet by the first person who left there, for the replay link
  - `glanceSummary(run): { readers: number; timeUp: number; said: { persona: Persona; purpose: string; items: string[] }[] } | null`: for a kind with `timeUp`; `purpose` and `could_do` from each interview
  - `seatOf(p: Persona): "decides" | "budget" | "uses" | "advises" | null`: "budget" when the occupation matches `/financ|account|controller|treasur|procure|purchas|\bCFO\b/i`, else from `work.buys` (decides, uses, influences as "advises"), null for "none" or no work profile. `SEATS`: "Decides", "Holds the budget", "Would use it", "Advises".
  - `committee(run): { seat: keyof typeof SEATS; people: Persona[]; intents: Record<Intent, number>; worries: { persona: Persona; text: string }[] }[] | null`: for a proposal; `worries` each person's interview `worst`, trimmed, empty ones left out; seats with nobody left out
  - `type BoardActs = { opened: boolean; openedAt: number | null; applied: boolean; saved: boolean; company: boolean; others: number; first: "own" | "other" | null }`; `boardActs(v)`: `opened` a step on `BOARD.own` or below, `openedAt` the `index` of the step before the first such step (`stepBefore`); `applied` a step on `BOARD.apply`; `others` the distinct `/job/N` with N a number
  - `boardSummary(run): { seekers: number; opened: number; applied: number; saved: number; others: number; nothing: number } | null`; `applicants(run): { persona: Persona; intent: Intent; opened: boolean }[]` in the order act_now, maybe_later, unlikely, no
  - `docLine(setup: Setup, v: Visit): string | null`: one line for the writer, only what happened: `  in the deck: saw slides 1 to 4 and 9, opened the slide list, left on slide 9 at step 6`; `  in the proposal: read pages 1, 2 and 5, left on page 5 at step 4`; `  on the job site: saw the post at place 3 of 8, opened it at step 2, saved it` ("didn't open it"); a one-pager adds `the half-minute ran out` when it did; null for other kinds
  - `docPart(run): { note: string; body: string } | null` and `docFigures(run, from?)`: HTML in the `rf` figure style. Deck, "Slide by slide": a row per slide with its title, how many saw it and how many left there, then "Reached the last slide" and "Opened the slide list"; with nobody past slide 1, the line "Nobody got past the first slide. That is the finding." Proposal, "How far readers got" in the same form, then "What each seat at the table worried about": per seat, its people's faces and each `worst` answer escaped. One-pager, "What stuck after half a minute": each reader's face, `purpose` and remembered items, escaped. Job post, "What job seekers did": "Opened it", "Passed over it", "Started to apply", "Saved it", "Opened other posts", then "Who would apply": each person's face, occupation and answer, then the line "Its place in the list varied from person to person." Each ends with the kind's `caveat`.
  - `signals(run)` adds `clicked` (opened the post) and `acted` (started to apply) for a job post. A press release counts as the email kinds do.
  - `wordsOf(kind).uses`: "read decks they are sent" (slides), "read proposals and short documents" (paper), "look for jobs" (board)
  - `analyse`: after the existing rules, one line `- ${kind.made(subject)}` for a kind with `made`; `docLine` passed as `did` to `transcript`. For a job post with `fields.wanted`, one more line: `- The employer hopes to hear from: “WANTED”. In the group notes say whether the people who would apply look like that, and whether the others were right to pass. Judge by occupation and experience only.` For a one-pager with points: `- The writer hoped people would remember: POINTS. Say who did.` Neither sentence is in any reader's request.
  - `profile`: for a one-pager with points, the answer's `features` are replaced by the points (each `primary: true`), so the existing "who noticed what" card reads as who remembered what
  - for Task 9: when any finished visit's persona has `need: "screenReader"`, `analyse` adds `- IDS used a screen reader and got no picture, only what it read out. Their problems are real for blind people even when the screen looks fine. Don't mark them down for missing what was only visible.`; `secondLook` adds, for an evidence step with `heard`, a text block `What the screen reader read out at that step:` and the text, before the picture

- [ ] **Step 1: Write the failing tests** with visits built from step paths on `https://scene.climbos.invalid`:
  - steps on `/`, `/s/2`, `/s/3` leaving on the third → `seen [1, 2, 3]`, `leftOn: 3`, `leftAt: 2`; with `/all` then `/s/9` → `list: true`, `reached: 9`; page titles of "Slide 3 of 3: Price" give `of: 3` and `finished: true`
  - evidence: `deckSummary` of that run gives slide 3 a `step` of `{ visitor: "V01", step: 2 }`, and `steps[2].url` ends in `/s/3`; `boardActs` of `/`, `/job/own` gives `openedAt: 0`, the step the click was made on
  - Review focus 3: `deckSummary` of 4 readers who all left on `/` has one row with `leftHere: 4`, and `docFigures` contains "Nobody got past the first slide. That is the finding." and no "NaN"; `boardSummary` where nobody opened is zeros with `nothing: 4`
  - `seatOf` of a "Finance director" is "budget", of a nurse with `buys: "uses"` is "uses", of someone without `work` is null; `committee` leaves out empty seats and escapes a `worst` of `<b>x</b>` in `docFigures`
  - `applicants` lists an `act_now` person before a `no`
  - `doc-speaks.test.ts` with the recording `Brain`: a job post run's analyst text contains the `wanted` sentence and "place 3 of 8", and none of its visitor requests contains the `wanted` text; a PPTX deck run's analyst text contains "Report nothing about how it looks"; a website run's has none of these lines; a run with a screen-reader person contains "used a screen reader", and `secondLook` of a step with `heard` sends that text
- [ ] **Step 2:** Run `npx vitest run src/docActs.test.ts src/kinds` in `packages/engine`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Engine suite passes; every pinned mark, `website-request.json`, the email and ad fixtures and the report hash pin are unchanged.
- [ ] **Step 5:** Commit "Document tests: count how far people got and tell the writer what the study made".

### Task 3: Free checks for the five types

**Files:**
- Modify: `packages/engine/src/docChecks.ts` (fill), `packages/email/src/checks.ts` and `packages/email/src/auth.ts` (the type they take gains `"pressRelease"`)
- Test: `packages/engine/src/docChecks.test.ts`, `packages/email/src/checks.test.ts`

**Interfaces:**
- Consumes: `DocFacts`, `readDoc`, `readJob`, `words` (Task 1).
- Produces. Every check has `weight: 0` unless said, and none returns `fail`.
  - `docChecks(subject: Subject, facts?: DocFacts): Check[]`: without `facts`, `[]`. Shared by deck, proposal and one-pager:
    - `look` (layout): pass "Shown as designed." when `facts.drawn`; else notChecked "Uploaded as a PowerPoint or Word file, so people saw its words and pictures without the design. Export a PDF to test the real look."
    - `cut` (layout): warning "Only the first 30 of N were shown." when `total > shown`
    - `pictures` (layout): warning "N pictures are in a format climbOS can’t show, such as EMF or SVG, and were left out." when `hidden > 0`; notChecked "N embedded files weren’t opened." when `embedded > 0` and nothing is hidden
    - `readable` (substance): warning "The pages are pictures with no text behind them. A screen reader, a search and copy-and-paste get nothing." when `scanned`
    - `next` (substance): pass when the last three sheets (the whole text for a one-pager) match `/@|https?:\/\/|www\.|\b(?:contact|call|book|reply|sign|schedule|next steps?|get in touch)\b/i` or a phone number; else warning "The end names no next step and no way to reach you."
  - deck only: `slides` (layout): warning past 20 "N slides. People who are sent a deck rarely get past 15 to 20."; `wordy` (layout): warning listing the slides over 75 words; `small` (layout): for a PDF, warning listing slides whose `smallest` is under 0.025, notChecked otherwise; `titles` (substance): warning when more than a third of the slides have no title
  - proposal only: `price` (substance): pass "A price is on page N." for the first sheet matching a currency amount (`$`, `€`, `£`, `¥` or `USD|EUR|GBP|CAD|AUD` beside digits); else warning "No price found in the text. If the price is in a picture, people can still see it."; `length` (layout): warning past 4,000 words, with the reading time at 230 words a minute
  - one-pager only: `pages` (layout): warning past 2 pages for a one-pager and past 4 for a case study, none for a lead magnet; `wordy` (layout): warning past 600 words on a one-pager; `proof` (substance, case study): warning "No number backs the result." without a figure beside `%`, `×`, `x` or a currency
  - `jobChecks(subject: Subject): Check[]`: `title` (substance): warning past 60 characters, for a title in capitals, or for `/ninja|rockstar|guru|wizard|superstar/i`; `pay` (substance): warning "No pay is shown. Many job seekers skip a post without it, and some places require it." when `pay` is empty and the text has no currency amount; `place` (substance): warning when `place` and `where` are both empty; `length` (layout): warning under 100 or over 900 words; `requirements` (substance): warning when a section headed `requirements|qualifications|must have|you have|what you bring` has more than 10 list lines; `wording` (substance): warning with the phrases found from `young`, `recent graduate`, `digital native`, `native English speaker`, `native speaker`, `able-bodied`, `manpower`, `he will`, `she will`, `salesman`, `chairman`, `work hard, play hard`; `apply` (substance): warning when nothing says how to apply
  - `pressChecks(text: string, subjectLine: string): Check[]`: `headline` (substance): warning past 100 characters; `quote` (substance): warning without a quoted sentence of 8 words or more; `contact` (substance): warning without an email address or phone number; `length` (layout): warning under 150 or over 800 words
  - `contentChecks(email, { type: "pressRelease", brand })` returns the subject-line, link and tracking checks a cold email gets and none of the unsubscribe, postal address or spam-word checks. `authChecks` treats a press release as a cold email.

- [ ] **Step 1: Write the failing tests.** For each check, the case that warns and an ordinary case that passes. Then four ordinary documents built in the test, each of which yields no `fail` and at most two warnings: a 12-slide PDF deck of 40 words a slide with a contact on the last slide; a 3-page proposal with "$4,800" on page 2 and "Reply to accept"; a 420-word job post with pay, place and "Apply with your CV"; a 450-word press release with a quote and a press contact. A job post with "native English speaker" warns and names the phrase. A PPTX deck's `look` is notChecked, never a warning (Review focus 6). A press release email with "free" in its subject gets no spam-word check.
- [ ] **Step 2:** Run `npx vitest run src/docChecks.test.ts` in `packages/engine` and `npx vitest run` in `packages/email`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Both suites pass; the newsletter and cold email check fixtures are unchanged.
- [ ] **Step 5:** Commit "Document tests: free checks that warn and never fail ordinary work".

### Task 4: Reading rules for uploaded documents, and the scene skeleton

**Files:**
- Create: `packages/scenes/src/office.ts`, `packages/scenes/src/office.test.ts`, `packages/scenes/src/doc-files.ts`, `packages/scenes/src/doc-files.test.ts`, `packages/scenes/src/zip.fixture.ts`, and files Tasks 5 and 6 fill: `slides.ts`, `paper.ts`, `board.ts` (each exports its scene function returning `{ html: shell(subject.title, ""), files: new Map() }`), `board-bank.ts` (exports `fitBoard = (): OtherJob[] | null => null` and `bankBoard = (): OtherJob[] => []` with the signatures of Task 6)
- Modify: `packages/scenes/src/index.ts` (the dispatch, the exports, a sixth optional argument `o?: { place?: number }` on `scene`)

**Interfaces:**
- Consumes: `Doc`, `DocFacts`, `fitDoc`, `words`, `MOST_SHEETS`, `PPTX`, `DOCX` (Task 1); `pictureSize`.
- Produces, in `office.ts`. Pure, no dependency, never throws, and nothing is ever unpacked here:
  - `MOST_PARTS = 2000`, `MOST_UNPACKED = 200 * 1024 * 1024`, `MOST_PART = 20 * 1024 * 1024`, `MOST_PACKED_PICTURE = 5 * 1024 * 1024`
  - `isPdf(bytes: Uint8Array): boolean` (`%PDF-` within the first 1,024 bytes); `isOle(bytes): boolean` (starts `D0 CF 11 E0 A1 B1 1A E1`: an old Office file or a password-protected one)
  - `type ZipPart = { name: string; method: number; packed: number; size: number; at: number; locked: boolean }`; `zipParts(bytes): ZipPart[] | null`: the file must start `PK\x03\x04`; it finds the end-of-directory record in the last 65,557 bytes and reads the directory. Null for no record, a directory that runs past the file, a zip64 marker, more than `MOST_PARTS` entries, or a name with `..`, a backslash or a leading `/`. `locked` is the encryption flag.
  - `type OfficeInfo = { kind: "pptx" | "docx"; sheets: number; parts: number; unpacked: number; macros: boolean; embedded: number; locked: boolean }`; `officeInfo(bytes): OfficeInfo | null`: `kind` from `ppt/presentation.xml` or `word/document.xml` (null with neither or both); `sheets` the names matching `^ppt/slides/slide\d+\.xml$` (0 for a Word file); `macros` any name ending `vbaProject.bin` or `vbaData.xml`; `embedded` the names under an `embeddings/` folder or starting `oleObject`
  - `officeRefusal(bytes, name: string, want: "pptx" | "docx" | "any"): string | null`, in this order: `isOle` → `NAME is an older PowerPoint or Word file, or it has a password. Save it as .pptx, .docx or PDF without a password.`; no `officeInfo`, or a kind that isn't wanted → `NAME isn’t a file climbOS can read here. Upload a PDF, or a .pptx or .docx saved from PowerPoint, Keynote, Google Slides, Word or Google Docs.`; `macros` → `NAME contains macros. Save it without them, or export a PDF.`; `locked`, or `unpacked` over `MOST_UNPACKED`, or any wanted part over `MOST_PART` → `NAME is too large inside to open safely. Export it as a PDF.`
  - `wanted(parts: ZipPart[], kind): ZipPart[]`: the parts the runner may unpack and no others: `[Content_Types].xml`, `ppt/presentation.xml`, `ppt/_rels/presentation.xml.rels`, each `ppt/slides/slideN.xml` and its `_rels`, `word/document.xml`, `word/_rels/document.xml.rels`, `word/styles.xml`, `word/numbering.xml`, and pictures under `ppt/media/` or `word/media/` ending `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp` of at most `MOST_PACKED_PICTURE` packed. Never notes, comments, macros, embeddings, custom XML or anything else.
- Produces, in `doc-files.ts`:
  - what the runner hands a scene for one document file `F`: for a PDF, the page pictures as today (`page-N.png`, `from: F`) and `{ name: "text.json", mime: "application/json", from: F, bytes: <JSON of { text: string; smallest: number | null }[]> }`; for a PowerPoint or Word file, `{ name: "doc.json", mime: "application/json", from: F, bytes: <JSON of Doc> }` and its pictures as `{ name: "pic-N.<ext>", mime, from: F }`
  - `docOf(files: SceneFile[], from: string): Doc | null` (through `fitDoc`; a `pic` block is kept only when a file of that name from `F` exists and `shown` accepts it, else it becomes a paragraph "Picture not shown" and counts in `hidden`); `textsOf(files, from): { text: string; smallest: number | null }[]` (`[]` unless the JSON is an array of that shape; each text cut to 4,000)
  - `docFacts(subject: Subject, files: SceneFile[]): DocFacts | null`: from the PDF's pages and texts (`scanned` when it has pages and under 20 words in all), from `docOf`, or from `textDoc(subject.text)`; null when the kind has no `scene` of `slides` or `paper`
  - `zipOf(entries: { name: string; bytes: Uint8Array; deflate?: boolean; size?: number; locked?: boolean }[]): Uint8Array` in `zip.fixture.ts`, for tests here, in the runner and on the web server. It writes a valid zip with `node:zlib`'s `deflateRawSync`, and lets a test lie about `size`.
  - `scene(…)`: a kind with `scene` of `slides`, `paper` or `board` draws `slidesScene(subject, files, device)`, `paperScene(subject, files, device)` or `boardScene(subject, device, o?.place ?? 1)`. Every other branch and parameter stays as phase 4 left it.

- [ ] **Step 1: Write the failing tests** (every fixture built with `zipOf`):
  - `officeInfo` of a zip with `ppt/presentation.xml` and three slides is `{ kind: "pptx", sheets: 3, … }`; of one with `word/document.xml` is a docx
  - Review focus 1: `officeRefusal` gives the older-file sentence for OLE bytes; the can't-read sentence for `<html>` bytes, a PNG, an empty array, a zip of a text file, a zip cut off after 2 KB and a PPTX where a DOCX is wanted; the macros sentence for a deck with `ppt/vbaProject.bin` whatever its name ends in; the too-large sentence for a part whose directory says 4 GB, for a locked part and for 50,000 parts (`zipParts` is null past 2,000, which reads as can't-read; the test pins which sentence each case gets); null for an ordinary deck with one embedded spreadsheet, whose `embedded` is 1
  - `zipParts` is null for a name `../evil` and for a zip64 marker; `wanted` of a deck with notes, comments, an EMF picture, an SVG and `ppt/embeddings/sheet.xlsx` returns none of those
  - `isPdf` is true for `%PDF-1.7` after 10 bytes of junk and false for a zip
  - `docOf` of `"not json"` is null; a `pic` block naming an SVG labelled PNG becomes "Picture not shown" with `hidden: 1`; `docFacts` of a PDF with 5 pages and empty texts has `scanned: true`
  - `scene` of a deck subject returns the placeholder, and of a newsletter, a search ad and a social ad returns what it did before
- [ ] **Step 2:** Run `npx vitest run` in `packages/scenes`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Scenes suite passes.
- [ ] **Step 5:** Commit "Document rules: a zip's own directory is checked before anything is unpacked".

### Task 5: The slides and paper scenes

**Files:**
- Modify: `packages/scenes/src/slides.ts`, `packages/scenes/src/paper.ts` (fill)
- Create: `packages/scenes/src/sheet.ts` (a `DocSheet` as HTML), `packages/scenes/src/slides.test.ts`, `packages/scenes/src/paper.test.ts`

**Interfaces:**
- Consumes: Tasks 1 and 4; `shell`, `escape`.
- Produces:
  - `sheetHtml(sheet: DocSheet, path: (pic: string) => string): string`: headings as `h2` to `h4`, paragraphs, lists, tables with `th` in the first row, pictures as `<img>` with the block's `alt`. Every word is escaped. A word that looks like an address is shown as text and never as a link.
  - `slidesScene(subject, files, device): Scene`. One page per slide: `/` is slide 1, `/s/N` the others, `/all` the slide list, `/end` after the last slide. A PDF slide is its page picture with the page's text from `text.json` as the picture's `alt`, so a screen-reader person hears the words; a PowerPoint slide is `sheetHtml` on a 16:9 card. Each page's `<title>` is `Slide N of M: TITLE`, which is how the report learns a slide's title and how many there are. The page has a `<nav aria-label="Slides">` with "Previous", "Next", "Slide N of M" and "All slides" as links with those words, a `<main>` holding the slide, and nothing else. The slide list shows every slide's number and title as links. `/end` says "End of the deck" with "Back to the first slide". A deck shown as words and pictures has one line under the bar on every slide: "Shown without its design: words and pictures only."
  - `paperScene(subject, files, device): Scene`. The same with `/p/N`, pages in a narrow column, `<title>` `Page N of M: TITLE`, a contents list at `/contents` and on the side of every page on desktop, "Previous page" and "Next page", and no `/end`. Pasted text is `pagesOf(textDoc(subject.text).sheets…)`. An uploaded picture is one page. A one-pager of one page has no "Next page".
  - both: slides or pages past `MOST_SHEETS` aren't drawn, and the last one shown has the note "Slides 31 to 44 aren’t shown." A late page (the time ran out) shows "This page took too long to draw." A scene with no readable sheet at all throws `Error("unread")`, which the runner turns into its plain sentence (Task 8), so a document never plays blank.

- [ ] **Step 1: Write the failing tests:**
  - a 3-page PDF deck (three `page-N.png` files and a `text.json`) gives pages at `/`, `/s/2`, `/s/3`, `/all` and `/end`; slide 2's `<title>` is "Slide 2 of 3: " and its first text line; its `<img>` has that page's text as `alt`; "Next" on slide 3 goes to `/end`
  - Review focus 2: a `doc.json` slide with `<script>alert(1)</script>`, a table and the text `javascript:alert(1)` gives HTML with `&lt;script&gt;`, no `<script`, no `href="javascript`, and no `<a ` inside `<main>`; right-to-left text keeps `dir="auto"` on its block; on `phone` no element is wider than the viewport (the test checks the table's wrapper has `overflow-x:auto`)
  - a words-only deck has the "Shown without its design" line on every slide and a PDF deck has none
  - a 44-slide `doc.json` draws 30 and says "Slides 31 to 44 aren’t shown."
  - `paperScene` of 1,000 pasted words gives three pages and a contents list with three entries; of one picture gives one page with no "Next page"
  - a deck with a missing file throws "unread"
  - every page has exactly one `<main>`, one `<nav aria-label>`, and no `<img>` without `alt`
- [ ] **Step 2:** Run `npx vitest run src/slides.test.ts src/paper.test.ts` in `packages/scenes`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Scenes suite passes.
- [ ] **Step 5:** Commit "Document tests: the slide viewer and the paged document".

### Task 6: The job site, its other posts, the journalists and their inbox

**Files:**
- Modify: `packages/scenes/src/board.ts`, `packages/scenes/src/board-bank.ts` (fill), `packages/scenes/src/fillers.ts`, `packages/scenes/src/fillers.json` (a `press` bank), `packages/engine/shared/roles.json`
- Create: `packages/scenes/src/board-bank.json`, `packages/scenes/src/board.test.ts`, `packages/scenes/src/press.test.ts`, `apps/web/src/server/board.ts`, `apps/web/src/server/board.test.ts`

**Interfaces:**
- Consumes: `Job`, `OtherJob`, `readJob`, `BOARD`, `BOARD_OTHERS`, `words` (Task 1); `REAL_BRANDS`, `hash`, `mulberry32`; `gateway`, `act`; the pattern of `writeResults` and `writtenResults` in `apps/web/src/server/results.ts`.
- Produces:
  - `fitBoard(raw: unknown, job: Job, own: { company: string; host: string }): OtherJob[] | null`: reads an array of posts. A post is dropped when its title or company is empty, its company is the tested one or is in `REAL_BRANDS`, any field holds `<`, a field is over its limit (title 80, company 60, place 60, pay 60, summary 200, body 2,500), or its body is under 60 words. Each kept body is cut to within 30 percent of the tested post's word count. Posts are dropped one by one and the rest kept. Null only when fewer than 4 are left.
  - `bankBoard(job: Job, seed: string, n = BOARD_OTHERS): OtherJob[]`: built-in posts for any search term, from made-up companies in `board-bank.json`, with titles formed around the term ("TERM", "Senior TERM", "TERM, part-time") and plain bodies. About half show pay and about half a place, whatever the tested post shows.
  - `boardOf(subject): { jobs: OtherJob[]; written: boolean }`: `fitBoard` of `fields.board` filled up to `BOARD_OTHERS` from the bank, or the whole bank; `written` when at least 4 came from `fields.board`
  - `boardScene(subject, device, place: number): Scene`. `/` is a results list headed "Jobs for “TERM”" with 8 rows, the tested post at row `place` (1 to 5). Every row has the same parts in the same style: title, company, place or "Remote", pay when the post has one, and a two-line summary cut to the same length. `/job/own` is the post in full with "Apply", "Save" and the company's name as links, and `/job/N` the others in the same layout. `/job/own/apply` says "The study stops here. Count your application as started." `/job/own/save` says "Saved." Each has "Back to results". Pages are headed and labelled so a screen reader can move through them.
  - `fillers(seed, "press", …)` draws from a `press` bank of 16 made-up pitches (product launches, funding news, reports, events, opinion offers) from made-up companies on ordinary endings, none in `REAL_BRANDS`, each with a subject, preview and body as long as the other banks'. `TIMES.press` is its own list.
  - `roles.json`: one group `{ id: "journalists", name: "Journalists and editors", about: "Ten reporters, editors and newsletter writers at trade, local and national outlets in six countries.", people: [...] }` of 10 people with every `Persona` field, `work` and `media` set, `need: "none"`, and traits spread as `spreadTraits(10)` would. Ids `J01` to `J10`.
  - `writeBoard(brain: Brain, model: string, job: Job, own, signal: AbortSignal): Promise<OtherJob[] | null>`: one call, 27 seconds, `maxTokens` 6,000, a schema of 7 posts. The request gives the search term, the tested post's word count and which of pay and place it shows, and asks for 7 posts for similar jobs at made-up companies, about as long, some with pay and some without. It never includes the tested post's text. The answer goes through `fitBoard`. Never throws; null for a refusal, a cut-off answer or one outside the schema.
  - `writtenBoard(who: { token: string; team: string; chat?: string }, model: string, job: Job, own, signal): Promise<string | null>`: null at once for a chat-app test; else `writeBoard` through `gateway(who.token, who.team, act("results", "Wrote the other job posts"))`, as JSON

- [ ] **Step 1: Write the failing tests:**
  - fairness: `boardScene` at place 1 and at place 4 puts the tested post in those rows; every row has the same elements; when the tested post shows no pay, some other rows show pay and some don't; the tested row's summary is no longer than the longest other
  - one bad item: `fitBoard` of 7 posts where one names a company in `REAL_BRANDS` and one has `<b>` in its title keeps 5; of 7 with 4 bad is null; `boardOf` of the first is 5 written and 2 from the bank with `written: true`
  - Review focus 2: a tested title of `"><img src=x onerror=alert(1)>` is escaped on the list and on `/job/own`
  - nothing on any page says which post is tested: the tested row has no class, label or attribute the others lack besides its address
  - `bankBoard` is the same for the same seed and has no company in `REAL_BRANDS`
  - `fillers("ab12cd34", "press", 8)` gives 8 distinct pitches, none from a real brand, and the work and personal banks give what they gave before
  - `roles.json` parses with the web server's `people` schema; no two people share a name; `groupSpread` of the ten names nothing lopsided
  - `writeBoard` with a brain that answers 7 good posts returns 7; with one that answers `stop_reason: "max_tokens"` returns null; its request doesn't contain the tested post's body; `writtenBoard` with `chat` set calls nothing
- [ ] **Step 2:** Run `npx vitest run src/board.test.ts src/press.test.ts` in `packages/scenes` and `npx vitest run src/server/board.test.ts` in `apps/web`. Expected: FAIL.
- [ ] **Step 3:** Implement. The ten journalists and the sixteen pitches are written by hand; no name is a real person's or outlet's.
- [ ] **Step 4:** The scenes and engine suites and the web test pass.
- [ ] **Step 5:** Commit "Job posts and press releases: a fair job site, a journalist's inbox and ten journalists".

### Task 7: Cloud: the new types, document files and a group's traffic

**Files:**
- Create: `apps/cloud/convex/trafficRules.ts` (no Convex imports), `apps/cloud/test/traffic.test.ts`
- Modify: `apps/cloud/convex/uploads.ts`, `apps/cloud/convex/assets.ts` (`sources`), `apps/cloud/convex/runs.ts` (`startRuns`, `THREE_VERSIONS`, `saveSet`, `sets`, every list of the email types), `apps/cloud/convex/agreement.ts`, `apps/cloud/convex/schema.ts`, `apps/cloud/package.json` (export `./traffic` → `trafficRules.ts`), `apps/cloud/test/assets.test.ts`, `apps/cloud/test/runs.test.ts`

**Interfaces:**
- Produces:
  - `uploads.ts`: `MIMES` gains the two Office types; `DOCS = ["application/pdf", PPTX, DOCX]`; a file with no real type is read as PPTX from `.pptx` and DOCX from `.docx`. `.pptm`, `.docm`, `.ppt` and `.doc` stay refused.
  - `assets.sources` also hands out the team's own files of a `DOCS` type, so the web server can read one when a test starts.
  - `startRuns` refuses more than one file on a deck, proposal or one-pager ("A document test takes one file.") and an Office file on any other type ("Only a deck, proposal or one-pager can use a PowerPoint or Word file."), read from the assets' stored types.
  - wherever the cloud treats newsletter and cold email alike (the fetched-pictures gate, the signals, `SIM_OF`, `preferredSide`, `THREE_VERSIONS`), a press release counts as a cold email.
  - `fitsTraffic(json: string): boolean`: at most 1,500 characters, and JSON of exactly `{ v: 1, countries: [code, share][], devices: [number, number, number], returning: number | null, at: "YYYY-MM-DD" }` with at most 12 countries, each code two capital letters, every number from 0 to 1. Anything else, an extra key included, is false.
  - `visitorSets.traffic: v.optional(v.string())`; `runs.saveSet` takes `traffic: v.optional(v.string())` and refuses one that isn't `fitsTraffic` ("That traffic summary can’t be read."); `runs.sets` returns `traffic` ("" when missing)

- [ ] **Step 1: Write the failing tests:** a `.pptx` uploaded as `application/octet-stream` is kept as PPTX and a `.pptm` is refused; `sources` hands out a team's own PDF and leaves out another team's; two files on a deck are refused and a PPTX on a Page test is refused; three versions of a press release's subject line are accepted; Review focus 4: `fitsTraffic` is false for a shape with an `email` key, a country of "United States", a share of 1.2, 13 countries and 2,000 characters, and true for a good one; `saveSet` with a bad `traffic` fails and stores nothing; `sets` of an older row returns `traffic: ""`.
- [ ] **Step 2:** Run `npx vitest run` in `apps/cloud`. Expected: FAIL.
- [ ] **Step 3:** Implement, then `npx convex codegen`.
- [ ] **Step 4:** Cloud suite and typecheck pass.
- [ ] **Step 5:** Commit "Cloud: document files, press releases as email and a group's traffic shares".

### Task 8: The runner reads documents and plays their scenes

**Files:**
- Create: `apps/runner/src/office.ts`, `apps/runner/src/check-office.ts`, `apps/runner/test/office.test.ts`, `apps/runner/test/docs.test.ts`
- Modify: `apps/runner/src/subject.ts` (`subjectFiles`, `pdfPages`, `subjectAuditor`, `isEmail`, `scenes`), `apps/runner/src/mac.ts` (`--check`), `scripts/check.mjs`, `apps/runner/README.md`

`worker.ts` and `browser.ts` are not edited here.

**Interfaces:**
- Consumes: `zipParts`, `officeInfo`, `officeRefusal`, `wanted`, `isPdf`, `docOf`, `docFacts`, `zipOf` (Task 4); `docChecks`, `jobChecks`, `pressChecks` (Task 3); the scenes (Tasks 5 and 6); `boardPlace`, `fitDoc` (Task 1); `within` and the pattern of `pdfPages`.
- Produces:
  - `UNREAD_DOC = "The file couldn’t be read. Export it as a PDF and start a new test."`
  - `officeParts(file: Uint8Array, name: string, engine?: Engine, o?: { signal?: AbortSignal; until?: number }): Promise<{ doc: Doc; pictures: { name: string; mime: string; bytes: Uint8Array }[] }>`. It throws `UNREAD_DOC` before any browser opens unless `officeRefusal(file, name, "any")` is null. Then, as `pdfPages` does, it opens a context of its own (`acceptDownloads: false`, `serviceWorkers: "block"`, every web socket closed) whose one rule answers `https://office.climbos.invalid/` with an empty page and `/file` with the bytes, and aborts everything else. The list from `wanted(…)` is passed in, and the page, as text run by `evaluate`, unpacks only those parts: a stored part is sliced, a deflated one goes through `new DecompressionStream("deflate-raw")` read chunk by chunk and cancelled once it passes the part's declared size or `MOST_PART`; any other method is skipped. An XML part containing `<!DOCTYPE` or `<!ENTITY` is skipped. XML is read with `DOMParser`. For a deck: slide order from `presentation.xml` and its relationships, each slide's title from its title placeholder, text from `a:t` runs grouped by paragraph (a paragraph with a bullet or level is a list item), tables from `a:tbl`, pictures by relationship id. For a Word file: paragraphs from `w:p`, headings from `w:pStyle` values starting "Heading" or "Title", list items from `w:numPr`, tables from `w:tbl`, pictures by relationship id, then `pagesOf`. A relationship with `TargetMode="External"` is never read. Hyperlinks keep their text only. Limits: 60 seconds in all, 10 per part, `MOST_SHEETS`, `MOST_DOC_PICTURES`, `MOST_DOC_WORDS`. The answer goes through `fitDoc` and each picture through `pictureSize` before it is returned.
  - `pdfPages` also returns `texts: { text: string; smallest: number | null }[]`, one per drawn page, from pdf.js's `getTextContent` in the same page (4,000 characters; `smallest` the smallest item height over the page's height, null with no text). A Page test ignores it and plays as before.
  - `subjectFiles`: for a kind with `scene` of `slides` or `paper`, a PDF yields its pages and `text.json`; an Office file yields `doc.json` and its pictures; a file that can't be read, is missing or ran out of time throws `UNREAD_DOC` (a PDF with some pages drawn keeps them, as today). Other kinds are untouched.
  - `subjectAuditor` adds `docChecks(subject, docFacts(subject, files))` for those kinds, `jobChecks(subject)` for a job post and `pressChecks(email text, subject line)` for a press release. `isEmail` gains `"pressRelease"`.
  - `scenes(setup, files, email)`: for a kind with `scene: "board"` each reader's scene is drawn with `{ place: boardPlace(setup, reader) }`; a scene that throws "unread" becomes `UNREAD_DOC`.
  - `mac.ts --check` prints `office: N parts` after unpacking a three-part deflated zip made in memory, and `docs: slides paper board` after drawing the three scenes; `scripts/check.mjs` requires both lines. `check-office.ts` prints the `office:` line on its own, for the Fly image.

- [ ] **Step 1: Write the failing tests** (WebKit, fixtures from `zipOf` with real slide and document XML written in the test):
  - a three-slide deck with one PNG gives a `Doc` of three sheets with their titles, bullets as list items and one `pic`; a Word file with two headings, a table and a hyperlink gives headings, a table and the link's words with no address kept
  - Review focus 1: a part that says 1 KB and unpacks to 50 MB is cut off and the deck still reads its other slides; a slide XML with a `<!DOCTYPE` and entities is skipped; a deck with `vbaProject.bin` throws `UNREAD_DOC` and opens no browser (the test passes an engine that throws when used); an SVG in `ppt/media/` is never unpacked; the page makes no request besides `/` and `/file` (the test records the routes); a deck whose unpacking never answers ends within the time limit
  - `pdfPages` of the sample PDF returns texts with words and a `smallest` between 0 and 1, and the Page scene of that PDF is byte-identical to before
  - a deck test's audit holds the `look` and `slides` checks; a job post's holds `pay`; a press release's holds `quote` and the sending checks
  - `docs.test.ts` plays a deck, a one-pager, a job post and a press release with the fake brain against the real scenes: paths `/s/2`, `/p/1`, `/job/own`, `/email` appear in the steps, two job seekers see the post at different places, the one-pager ends on "time_up", and a deck whose file is missing fails with `UNREAD_DOC` and no visit is played
- [ ] **Step 2:** Run `npx vitest run test/office.test.ts test/docs.test.ts` in `apps/runner`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Those tests, `test/subject.test.ts` and `node apps/runner/helper.mjs --check` pass.
- [ ] **Step 5:** Commit "Runner: PowerPoint and Word files are unpacked inside the sealed browser, and document scenes play".

### Task 9: People who use a screen reader

**Files:**
- Modify: `packages/engine/src/heard.ts` (fill), `packages/engine/src/prompts.ts` (the `need` line), `packages/engine/src/visitor.ts`, `apps/runner/src/browser.ts`, `apps/web/src/screens/visitor-player.tsx`
- Create: `packages/engine/src/heard.test.ts`, `apps/runner/test/heard.test.ts`, `apps/web/src/screens/visitor-heard.test.tsx`

**Interfaces:**
- Consumes: `Need`, `Step.heard` (Task 1); the two analyst lines (Task 2).
- Produces:
  - `type HeardItem = { n: number; ref: string | null; role: string; name: string; level?: number; state?: string; acts: boolean }`
  - `heardOf(snapshot: string): HeardItem[]`: reads Playwright's `ariaSnapshot({ mode: "ai" })` text line by line (`- role "name" [level=2] [checked] [ref=e12]: text`), in order, 400 items at most, names cut to 200 characters. `acts` for link, button, checkbox, radio, switch, textbox, searchbox, combobox, listbox, menuitem, tab, slider and spinbutton. Structure lines with no name and no role worth saying (generic, group, list, listitem without text) are left out. Never throws.
  - `HEARD_WINDOW = 40`; `heardText(title: string, items: HeardItem[], from: number): string`:
    ```
    Page: “TITLE”. 132 items; you are hearing 1 to 40.
    Headings: 1 “Pricing”, 14 “Plans”, 37 “Questions”
    1 heading level 1 “Pricing”
    2 link “Sign in”
    3 button, no name
    4 picture, no description
    5 “Plain text that was read out”
    ```
    At most 12 headings are listed. An empty list reads `Page: “TITLE”. The screen reader finds nothing to read on this page.`
  - `heardAct(act: typeof text.act)`: the act tool with the same name, fields and choices and these descriptions: `count` "The number of the item to act on"; `x` and `y` "Not used. Put 0."; the action field "click presses the item whose number is in count, or starts reading from it when it isn't a control. type types text into that item. choose picks the option named in text from that item. scroll_down reads on, scroll_up reads back. hover and tab do nothing for you."
  - the `need` line of `person()`: `- Sight: you are blind and use a screen reader. You never see the page. You are told what the screen reader reads out, as a numbered list, and you act on those numbers. You can't know what a picture shows unless it has a description.`
  - `Browser.heard?(): Promise<string | null>` (the snapshot, 8 seconds at most, null when it can't be taken) and `Browser.focusOn?(ref: string): Promise<boolean>` (focuses the element `aria-ref=REF` names; false when it is gone). `Browser.press` also takes `"space"`.
  - `playVisit` for a persona with `need: "screenReader"` and a browser that has `heard`: the tools are `[heardAct(kind.act), kind.interview]`; no message carries a picture; the first message and every answer carry `heardText` in place of `describe`'s line on how far the page was seen, with load time and patience said as before. The reading place starts at 0 on every new page, moves by `HEARD_WINDOW` with `scroll_down` and `scroll_up`, and moves to an item when `click` names one that doesn't act. `click` on an item that acts is `focusOn(ref)` then `press("enter")`, or `press("space")` for a checkbox, radio or switch. `type` is `focusOn` then the existing keyboard typing. `choose` is `focusOn`, then the item's point through the existing `choose`. A number outside the list or a `ref` that is gone gives the note "That item isn't there any more. Here is the page as it reads now." and the fresh list. `hover` and `tab` give "A screen reader doesn't do that. Use an item's number." Each step saves `heard` (the text they were given, cut to 1,200) and still saves a screenshot for the replay; `nothingHappened` is judged as today, and also not set when the list changed. A browser without `heard` plays the person as a sighted one, as an old helper would; Task 12 keeps such a test away from old helpers.
  - `CloudBrowser.heard` is `this.tab.locator("body").ariaSnapshot({ mode: "ai", timeout: 8000 })`; `focusOn` is `this.tab.locator("aria-ref=" + ref).focus({ timeout: 5000 })`, and it refuses a `ref` that isn't `^e\d+$`.
  - the replay (`visitor-player.tsx`): a step with `heard` shows a panel "What the screen reader read" with the text in a monospaced block, under the screenshot, and the line "They didn't see this screen."

- [ ] **Step 1: Write the failing tests:**
  - `heardOf` of a snapshot with a heading, two links, an unnamed button, an image with no name and a nested list gives those items numbered in order with their refs; of 5,000 lines gives 400; of `""` and of garbage gives `[]` (Review focus 5)
  - `heardText` of 132 items from 0 says "hearing 1 to 40" and lists three headings; an unnamed button reads "button, no name"
  - `heardAct` keeps the tool's name, `required` and every `enum` of the act tool
  - engine, with a fake browser that has `heard`: a screen-reader person's requests contain no image block and contain "heading level 1"; a `click` with `count: 2` calls `focusOn` with that item's ref and `press("enter")`; a stale number gets the "isn't there any more" note and no key press; `hover` gets its note; the step has `heard`; a sighted person's requests in the same run are what they were (compared with `website-request.json`)
  - runner, on the local test site: `heard()` of the home page lists its heading and links; `focusOn` then Enter on a link moves to its page; a link that is off screen until focused can be pressed; a page with only a `<canvas>` reads as nothing to read; Enter on the test site's final button is stopped and reported as `stoppedAt`, exactly as a click is (Global constraints); `focusOn("e1; drop")` is false
  - web: the replay of a step with `heard` shows the panel and escapes `<b>` in it; a step without shows none
- [ ] **Step 2:** Run `npx vitest run src/heard.test.ts` in `packages/engine`, `npx vitest run test/heard.test.ts` in `apps/runner`, `npx vitest run src/screens/visitor-heard.test.tsx` in `apps/web`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The engine suite, those runner and web tests and the typechecks pass; `speaks.test.ts` and every pinned mark are unchanged.
- [ ] **Step 5:** Commit "People who use a screen reader hear the page and act by item number".

### Task 10: The accessibility report

**Files:**
- Modify: `packages/engine/src/access.ts` (fill), `packages/engine/src/extra.ts` (`Extra.rules` items gain `tags?: string[]` and `examples?: Place[]`; export `accessOf`), `apps/runner/src/browser.ts` (`rules`), `apps/runner/src/extra.ts` (keeps the tags and examples), `apps/runner/src/audit.ts` (the returned audit gains `access: accessOf(extra)` when there are rules), `apps/web/src/screens/report-technical-extra.tsx`
- Create: `packages/engine/src/access.test.ts`, `apps/web/src/screens/access-report.test.tsx`

**Interfaces:**
- Consumes: `AccessRule`, `Audit.access` (Task 1); `vars`, `figureCss`, `escapeHtml`; `apps/web/src/lib/download.ts`.
- Produces:
  - `rules()` in the runner also returns each broken rule's `tags` and up to 3 `examples` (`{ page, selector, snippet }`, the snippet 300 characters at most); `accessOf(x: Extra): AccessRule[]` turns them into rules with `criteria`, 60 rules at most and 40 KB in all (examples are dropped first)
  - `CRITERIA: Record<string, { name: string; level: "A" | "AA" }>`: every WCAG 2.2 success criterion at levels A and AA by number, with the W3C's short name ("1.1.1": "Non-text Content", level A). The implementer copies the list from the W3C's WCAG 2.2 recommendation and the test pins the count it has (expected 55: 2.2 has 86 criteria, 31 of them A and 24 AA after 4.1.1 was removed).
  - `criteriaOf(tags: string[]): string[]`: an axe tag `wcag143` is "1.4.3", `wcag1410` is "1.4.10", `wcag2411` is "2.4.11" (first digit, second digit, the rest); tags that aren't criteria are left out; only ids in `CRITERIA` are kept
  - `OWN: Record<string, string[]>`, climbOS's own measured checks by criterion: `contrast` 1.4.3; `alt` 1.1.1; `names` 4.1.2 and 2.4.4; `labels` 1.3.1 and 3.3.2; `lang` 3.1.1; `order` 1.3.1; `keys` 2.1.1, 2.1.2 and 2.4.7; `zoom` 1.4.10
  - `accessReport(run: Run): { tested: { pages: number; date: string }; criteria: { id: string; name: string; level: "A" | "AA"; result: "problem" | "warning"; items: { title: string; detail: string; examples: string[]; places: Place[] }[] }[]; passed: string[]; people: { finding: Finding; needs: string[] }[]; full: boolean } | null`: null without an audit or for anything but a website test. `criteria` hold only criteria with something found, in number order. `passed` are the criteria one of climbOS's own checks covers and passed. `people` are the findings in the `accessibility` area with the access needs of the people who hit them. `full` is false for an older report with no `audit.access`.
  - `accessHtml(run: Run, brand?: Brand | null): string`: one standalone page with the same content-security policy as `overviewPage`, headed "Accessibility report", then the address, the date and how many pages were checked; "Problems by WCAG rule" with each criterion's number, name and level; "What people with access needs ran into"; "Rules that passed"; and this text, always: "Automated checks and simulated people find some barriers, not all. This report is not a statement of conformance. A full audit by a person, with real assistive technology, is still needed for that." When `full` is false: "This test was made before climbOS kept the full list of rules. Run a new test for it."
  - the Technical tab's accessibility section gets a button "Accessibility report" that downloads `accessHtml(run)` as `accessibility-HOST-DATE.html`, made in the browser from the run already on the page. A report of something other than a website has no button.

- [ ] **Step 1: Write the failing tests:** `criteriaOf(["wcag2aa", "wcag143", "best-practice", "wcag1410"])` is `["1.4.3", "1.4.10"]`; `Object.keys(CRITERIA).length` is the pinned count and "4.1.1" isn't among them; `accessReport` of a run with a failed `contrast` check and an axe rule tagged `wcag412` puts items under 1.4.3 and 4.1.2 in that order; a passed `lang` check is in `passed`; an accessibility finding hit by a screen-reader person shows "Screen reader"; an older run gives `full: false`; a page-test run gives null; `accessHtml` contains "not a statement of conformance", escapes a snippet of `<script>`, and has no `<script` element; the examples run's main report hash is unchanged; `accessOf` of 200 rules with long snippets stays under 40 KB; the button shows on a website report's Technical tab and not on a deck's.
- [ ] **Step 2:** Run `npx vitest run src/access.test.ts` in `packages/engine` and the web test. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The engine suite, the runner tests that cover `rules` and the site audit, and the web test pass.
- [ ] **Step 5:** Commit "Accessibility report: problems grouped by WCAG rule, with what it can't prove said plainly".

### Task 11: Starting document tests on the server

**Files:**
- Create: `apps/web/src/server/doc-start.ts`, `apps/web/src/server/doc-start.test.ts`
- Modify: `apps/web/src/server/tests.ts` (`subjectOf`, `Who.macDocs`, `NO_DOCS`, `prepare`, `startTest`, `RetestBy.macDocs`, `retest`, and the email path taking a press release), `apps/web/src/server/rewrite.ts` and `subjectVersions` (a press release's subject line is rewritten as a cold email's is), `apps/web/src/server/actions.ts` (`tests.start`, `tests.startAudiences` and `tests.retest` take `macDocs`), `apps/web/src/server/chat-jobs.ts` and `apps/web/src/server/assistant.ts` (`macDocs` beside `macSocial`; the five types and their fields wherever types are listed), `apps/web/src/app/api/v1/[...path]/route.ts`, `apps/web/src/app/api/mcp/route.ts`

**Interfaces:**
- Consumes: Task 1 readers; `isPdf`, `officeRefusal`, `officeInfo`, `pictureSize` from `@climbos/scenes` (Task 4); `writtenBoard` (Task 6); `assets.info`, `assets.sources` (Task 7); the way `socialSubject` reads a team's file from storage.
- Produces:
  - `subjectOf` sends a deck, proposal, one-pager and job post to `docSubject(here: { token: string; team: string; chat?: string }, input: StartInput, shape, o: { mac: boolean; model?: string; seed?: string }): Promise<Subject>`. A press release goes down the email path unchanged. Every refusal comes before anything is paid for.
  - deck, proposal, one-pager. Fields a person may send: `sender`, `form`, `points`, `seed` (others refused). Refusals in this order: "Upload the deck as a PDF or a PowerPoint file." (a deck with no file); "Upload the file or paste the text, not both." and "Add a file or paste the text." (proposal, one-pager); "A document test takes one file."; a type the kind doesn't show → `notShown`'s sentence; "The text is over 100,000 characters."; `form` not in `FORMS` → "Choose what kind of document it is."; more than three `points` or one over 200 characters → "Give up to three things to remember, each in one line." Then the file's bytes are read from storage (30 seconds) and checked: a PDF must pass `isPdf` ("NAME isn’t a PDF climbOS can read."); an Office file gets `officeRefusal(bytes, name, "pptx")` for a deck and `"docx"` otherwise; a picture must pass `pictureSize`. It stores `fields.seed` and `fields.brand` (the website's host).
  - job post. Fields: `company`, `place`, `pay`, `where`, `hours`, `term`, `wanted`, `seed`, `boardOf` (the uuid of an earlier test of this team whose other posts are reused). Refusals: "Type the job’s title." , "Paste the job post’s text.", "The text is over 20,000 characters.", "Type the company’s name.", `where` or `hours` not a listed value → "Choose one of the listed options.", `wanted` over 300 → "Describe who should apply in 300 characters or fewer." No files. Only after all of these, and never for a chat-app test: `fields.board` from `writtenBoard(here, o.model, job, own, signal)` within 27 seconds, and `fields.boardBy` `"written"` when it came back with at least 4 posts, else `"bank"` and no `fields.board`. A failure or a timeout there never refuses the start.
  - `prepare`: these types are never task-driven ("A document test has no task. Choose blind or motivation."); a one-pager and a job post are played in motivation mode unless blind is asked; `NO_DOCS = "This Mac’s climbOS app can’t play document tests yet. Update it, or run the test on climbOS servers."` when `who.place === "mac"` and not `macDocs`; a group with a screen-reader person on a Mac without `macScreenReader` gets "This Mac’s climbOS app can’t play people who use a screen reader yet. Update it, or run the test on climbOS servers." (`Who.macScreenReader`, sent like `macDocs`).
  - the estimate shown before a job post test starts includes the one writing call (`mostCost`-style ceiling for 6,000 output tokens), as a search ad's does

- [ ] **Step 1: Write the failing tests** (cloud calls and `fetch` mocked):
  - each refusal above, in order, with its sentence
  - Review focus 1: a file named `deck.pptx` holding HTML, an OLE file, a deck with macros and a 4 GB-claiming part are refused with their sentences, and no run is created
  - paid-call order: a job post with no company never calls `writtenBoard`; a good one calls it once, after the checks; with `chat` set it is never called and `boardBy` is "bank"; `writtenBoard` rejecting or hanging still returns a subject with `boardBy: "bank"` within the time limit
  - a job post's `wanted` and a one-pager's `points` are in the stored subject's fields and nowhere in `setup.situations`
  - a press release pasted as text starts through the email path with `subject.type: "pressRelease"`; `subjectVersions` accepts it
  - `prepare` with `mode: "task"` on a deck refuses; a Mac without `macDocs` gets `NO_DOCS`; a set with a screen-reader person on a Mac without `macScreenReader` gets its sentence, and on climbOS servers starts
- [ ] **Step 2:** Run `npx vitest run src/server/doc-start.test.ts src/server/tests.test.ts` in `apps/web`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The web server tests and typecheck pass.
- [ ] **Step 5:** Commit "Document tests start on the server: every refusal before anything is paid for".

### Task 12: New test: the forms, the templates and the Mac keys

**Files:**
- Create: `apps/web/src/screens/new-test-docs.tsx` (`DeckForm`, `PaperForm`, `JobForm`), `apps/web/src/screens/new-test-docs.test.tsx`
- Modify: `apps/web/src/lib/test-types.ts` (`refuseFile`), `apps/web/src/screens/new-test-types.tsx` (`MacInfo.docs`, `MacInfo.screenReader`, `macPlays`, `subjectStart`, `againOf`), `apps/web/src/screens/new-test.tsx` (shows the form for the kind; sends `macDocs` and `macScreenReader`), `apps/web/src/screens/new-test-email.tsx` (a press release uses the email form with its own labels), `apps/web/src/screens/assistant.tsx` and `apps/web/src/screens/problems.tsx` (`macDocs` beside `macSocial`), `apps/web/src/lib/mac.ts`, `apps/web/src/lib/templates.ts`, `apps/web/src/lib/templates.test.ts`, `apps/mac/App/Shell.swift` (`info` gains `"docs": true, "screenReader": true`), `apps/mac/CHANGELOG.md` (unreleased: "Plays deck, proposal, one-pager, press release and job post tests, and people who use a screen reader.")

**Interfaces:**
- Consumes: Task 11's inputs and sentences; `FORMS`, `PPTX`, `DOCX` (Task 1); the kit's `Field`, `TextArea`, `FileDrop`, `Card`, `Row`, `Switch`, `Tiles`, `Segmented`, `LinesField`.
- Produces:
  - `refuseFile` for a deck, proposal or one-pager: one file ("A document test takes one file. Remove the other one first."); a name ending `.ppt`, `.doc`, `.pptm`, `.docm`, `.key`, `.pages` or `.odp` → `NAME can’t be read here. Save it as a PDF, or as .pptx or .docx.`; otherwise the kind's `shows` and the 25 MB limit as today
  - `docWhy(d: Draft): string | null`: Task 11's sentences that need no network, in the same order
  - `DeckForm`: "The deck" (`FileDrop`, "One PDF or PowerPoint file, up to 25 MB and 30 slides"); under a PowerPoint file the note "People will see its words and pictures without the design. For the real look, export a PDF."; "Name of this deck" (title); "Who sends it" (`Field`, note "As the reader would know them, such as your company’s name."); "Which website is this for?"; Quick check as in `PageForm`
  - `PaperForm` for a proposal and a one-pager: for a one-pager a `Segmented` of `FORMS` first; a `Segmented` "Upload a file" or "Paste the text"; the file (`FileDrop`) with the same note under a Word file, or the text (`TextArea`, note "Start a line with # for a heading."); Name; "Who sends it"; for a one-pager "What should people remember?" (`LinesField`, three lines, note "Readers are never told. The report shows who remembered what."); the website; Quick check. A one-pager shows the line "Each reader gets about half a minute."
  - `JobForm`: "Job title" (the title); Company; Place; Pay (`Field`, note "As the post shows it. Leave it empty if the post shows none."); `Segmented` "On site", "Hybrid", "Remote"; `Segmented` "Full-time", "Part-time", "Contract"; "The post" (`TextArea`, 20,000); "What people search for" (`Field`, filled with the title until typed in); "Who should apply?" (`TextArea`, 300, note "Job seekers are never told. The report’s writer uses it to say whether the right people would apply."); the website; Quick check. Under the form: "climbOS writes seven other posts for the same search so yours sits among them. That is one small charge when the test starts."
  - a press release in the email form: the labels read "Subject line", "The release" and "Sent from", the note under the file reads "The email as you would send it to a journalist: an .eml or .html file, or pasted text.", and the people step suggests the "Journalists and editors" group
  - `macPlays(type, info)` for the five types is `info.docs === true`; `tests.start` sends `macDocs: macPlays(type, info) || undefined` and `macScreenReader: info.screenReader === true || undefined`; running on this Mac is disabled, with the line "Update the climbOS app to play people who use a screen reader here.", when the chosen group has such a person and `info.screenReader` isn't true (Review focus 5); `againOf` keeps what the person typed and the file, and drops `brand`, `board` and `boardBy`
  - `Template.type` gains the five types. Ten more `TEMPLATES`, each with a group that exists: `deck-sales` "Sales deck to a buyer" (`us-professionals`, 10, desktop, confirm), `deck-pitch` "Pitch deck" (`us-professionals`, 10, desktop), `deck-quick` "Quick deck check" (`us-professionals`, 3, desktop, quick), `proposal-committee` "Proposal to a buying committee" (`us-professionals`, 10, desktop, confirm), `proposal-small` "Quote to a small business" (`us-small-business`, 10, mixed), `one-pager` "One-pager skim" (`us-professionals`, 10, mixed, `fields.form: "onePager"`), `case-study` "Case study" (`us-professionals`, 10, mixed, `fields.form: "caseStudy"`), `lead-magnet` "Lead magnet" (`built-in`, 10, mixed, `fields.form: "leadMagnet"`), `press-journalists` "Press release to journalists" (`journalists`, 10, desktop), `job-post` "Job post" (`us-professionals`, 10, mixed, note "Or write people for the role on the People page")

- [ ] **Step 1: Write the failing tests:** each form renders its sections and `docWhy` gives each sentence in order; a `.pptm` and a `.key` are refused before upload with their sentence; a second file is refused; the PowerPoint note shows only under a `.pptx`; `JobForm` fills the search term from the title until it is edited; the forms never send `points` or `wanted` anywhere but `subject.fields`; the Mac switch is disabled with its line for a group with a screen-reader person when `info.screenReader` is missing, and enabled when it is true; `templatesFor("deck")` has three and every template's `set` is a built-in group's id; no form has a `title=` attribute or a native `<select>`.
- [ ] **Step 2:** Run `npx vitest run src/screens/new-test-docs.test.tsx src/lib/templates.test.ts src/screens/new-test-types.test.tsx` in `apps/web`. Expected: FAIL.
- [ ] **Step 3:** Implement. Then `apps/mac/Scripts/xc.sh test`.
- [ ] **Step 4:** The web suite and typecheck pass.
- [ ] **Step 5 (coordinator):** In the preview, start each of the five from its form on web and at 1,180 px; check the window-button space and that nothing scrolls sideways.
- [ ] **Step 6:** Commit "New test: forms and templates for decks, proposals, one-pagers, press releases and job posts".

### Task 13: The reports for the five types

**Files:**
- Create: `apps/web/src/screens/doc-card.tsx`, `apps/web/src/screens/doc-card.test.tsx`
- Modify: `apps/web/src/screens/report.tsx` (Overview shows the card for a kind's `scene`, where `InboxCard`, `AdCard` and the social card sit; a press release gets `InboxCard`), `packages/engine/src/report.ts` (the export gets a section from `docPart`), `packages/engine/src/docActs.test.ts` (the export test), `apps/web/src/lib/measures.ts`, `apps/web/src/lib/measures.test.ts`

**Interfaces:**
- Consumes: `deckSummary`, `paperSummary`, `glanceSummary`, `committee`, `boardSummary`, `applicants`, `docPart`, `SEATS`, `Kind.caveat` (Tasks 1 and 2).
- Produces:
  - `DocCard({ run, open })`: the same content as `docFigures`, in the app's components. Deck and proposal: a row per slide or page with its title, "N of M saw it", "N left here" and mood marks; a row with people who left there is a button that calls `open(visitor, step)` with the summary's `step`, which opens the replay on that step (the Global constraint on evidence). A words-only document shows the line "People saw the words and pictures, not the design." A proposal adds "What each seat at the table worried about". A one-pager shows "What stuck after half a minute" with each reader's words, and when the test had points, who remembered each. A job post shows the counts, "Who would apply" and "Its place in the list varied from person to person."; when the built-in posts were used: "The other posts were climbOS’s plain built-in ones." Zero cases read "Nobody got past the first slide. That is the finding." and "Nobody opened it. That is the finding."
  - `measuresFor`: a press release gets the email measures (open rate, reply rate); a job post gets click rate, labelled "Opened the post"; a deck, proposal and one-pager get none, and their Real results card says "There is no number to enter for this type yet."
  - the export (`reportHtml`) gets `docPart(run)` as a section in the same place the inbox, ad and social parts go; a website report's HTML is byte-identical

- [ ] **Step 1: Write the failing tests:** the card for each of the four scenes with a 4-person run; the zero cases; clicking a slide row calls `open("V02", 2)` for a visit whose `steps[2]` is on that slide; a person's `worst` of `<i>x</i>` is shown as text; the words-only and built-in lines show only when true; no card shows gender or income; `measuresFor("jobPost")` is click rate; the export of a deck run contains "Slide by slide" and the caveat, and the examples run's hash is unchanged.
- [ ] **Step 2:** Run the web tests named and `npx vitest run src/docActs.test.ts` in `packages/engine`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The web and engine suites pass.
- [ ] **Step 5 (coordinator):** In the preview, open a finished test of each type on web and at 1,180 px, click a slide row and check the replay opens on that slide.
- [ ] **Step 6:** Commit "Reports for documents: how far people got, what stuck and who would apply".

### Task 14: A group matched to your traffic

**Files:**
- Modify: `packages/engine/src/traffic.ts` (fill), `apps/web/src/screens/visitors.tsx` (one button and the group's "Based on" line), `apps/web/src/server/actions.ts` (`people.save` takes `traffic`)
- Create: `packages/engine/src/traffic.test.ts`, `apps/web/src/screens/people-traffic.tsx`, `apps/web/src/screens/people-traffic.test.tsx`

**Interfaces:**
- Consumes: `fitsTraffic` from `@climbos/cloud/traffic`, `saveSet`'s `traffic` (Task 7); `groupSpread`, `SpreadCard`; the existing `people.write` and its estimate.
- Produces, in `traffic.ts` (pure, no dependency):
  - `type Shape = { v: 1; countries: [string, number][]; devices: [number, number, number]; returning: number | null; at: string }`: countries as two-letter codes with shares, the 8 largest and `"ZZ"` for the rest; devices as computer, phone, tablet
  - `countryCode(name: string): string | null`: from `Intl.DisplayNames(["en"], { type: "region" })` over every two-letter code, two-letter and common three-letter codes, and the aliases USA, US, UK, Great Britain, Türkiye, Czech Republic, South Korea, Russia, Viet Nam, UAE; case and accents ignored; `countryName(code)` the other way, "Other countries" for ZZ
  - `type Table = { kind: "country" | "device" | "returning"; rows: [string, number][] }`; `readTable(text: string): Table | { error: string }`. It reads at most 5,000 lines; drops a byte-order mark, blank lines and lines starting `#`; takes comma, semicolon or tab from the header; reads quoted cells. The header is the first line with a known dimension and a known number column. Dimensions, case ignored: country (`country`, `country/region`, `country id`, `country name`, `$geoip_country_name`, `$geoip_country_code`), device (`device category`, `device`, `device type`, `$device_type`), returning (`new / returning`, `new vs returning`, `new/established`, `user type`, `visitor type`). Number columns in this order: `active users`, `total users`, `users`, `sessions`, `visitors`, `unique visitors`, `unique users`, `count`, `views`, `event count`. Numbers lose thousands separators and a percent sign. Rows named total, grand total, (not set), unknown or empty are left out; a negative or unreadable number is left out. Errors: a header holding `e-?mail`, `user.?id`, `client.?id`, `distinct.?id`, `session.?id`, `\bip\b`, `phone` or `full name` → "This file lists individual people. Export a summary by country or by device instead. Nothing was kept."; no dimension → "This file has no country, device or new-versus-returning column."; no rows left → "This file has no numbers climbOS can use." Columns for gender, age, income and anything else are never read.
  - `shapeOf(tables: Table[], today: string): Shape | { error: string }`: shares from counts; device words are folded (desktop, computer, laptop; mobile, phone, smartphone; tablet; anything else dropped); a country `countryCode` doesn't know goes to ZZ; "Add countries or devices." with neither
  - `typedShape(rows: { code: string; percent: number }[], devices: [number, number, number], returning: number | null, today): Shape | { error: string }`: percentages are scaled to add to 1; "The percentages must be above zero." otherwise
  - `matchPeople(pool: Persona[], shape: Shape, count: number): { people: Persona[]; missing: { code: string; share: number }[] }`: country seats by largest remainder; within a country, people in the pool's order; a country nobody in the pool lives in gives its seats to the rest of the pool in order and is listed in `missing`; then devices by largest remainder (phone and tablet together as phone), changing as few people's `device` as it can; the pool's order is kept; people are copies
  - `shapeLine(shape): string`: one line of at most 200 characters, such as "Matched to your traffic on 22 Dec 2026: 64% phone; United States 41%, Germany 12%, India 9%"
  - `shapeAudience(shape, about: string): string`: the audience text for Create visitors: the person's own words, then "Where they live, by share: …" and "Devices: …". It holds country names and percentages only.
- Produces, in the app:
  - People page: a button "From your traffic" beside Create visitors opens `TrafficSheet`. Step 1, "Your numbers": a `FileDrop` for up to 3 CSV files of at most 2 MB, read with `File.text()` in the browser and never sent, and under it typed fields (up to 8 countries from the app's own menu, three device percentages, a returning percentage). Notes: "The file is read here in your browser and never uploaded. climbOS keeps percentages only." and "Export a table by country or by device from your analytics as CSV. In Google Analytics: a report under User attributes or Tech, then Share, Download file. In PostHog: a Trends insight broken down by country or device type, then Export." A read file shows what was found ("Countries: 9, from 48,210 users") or its plain error. Step 2, "The group": the group to draw from, how many people (5 to 50), then two `SpreadCard`-style columns "Your traffic" and "This group", the missing countries as "Nobody in this group lives in Brazil (12% of your traffic).", and two buttons: "Save this group" (free) and "Write people to match" (the existing `people.write` with `shapeAudience`, its estimate shown first, then `matchPeople`'s device step on what comes back).
  - both save through `people.save` with `basedOn: shapeLine(shape)` and `traffic: JSON.stringify(shape)`; the server refuses a `traffic` that isn't `fitsTraffic`
  - a saved group shows its "Based on" line as groups from customer notes do. When `returning` is 0.5 or more it adds "Most of your visitors have been before. Turn on Second visit when you test."

- [ ] **Step 1: Write the failing tests:**
  - `readTable` of a Google Analytics export (comment lines, `Country,Active users`, a "(not set)" row and a totals row) gives the countries without those rows; of a semicolon file with a byte-order mark and `Device category;Sessions` gives a device table; of `1.234` and `12%` reads 1234 and 12
  - Review focus 4: a file with an `Email` column gives the individual-people sentence; a file of gender by users gives the no-column sentence; 50,000 lines are read to 5,000 and it returns within the test's time; an empty file and a binary file give errors and never throw
  - `shapeOf` folds "mobile" and "tablet", sends "Atlantis" to ZZ and keeps 8 countries plus ZZ; its JSON passes `fitsTraffic`, and so does `typedShape`'s for 70/20/10
  - `countryCode("united states")`, `("USA")`, `("Türkiye")` and `("de")` are US, US, TR and DE; `("Atlantis")` is null
  - `matchPeople` of the built-in fifty for 50% US, 30% DE, 20% BR, 60% phone and count 10 gives 5, 3 and 2 by country when the pool has them, 6 on phones, and lists Brazil in `missing` when it doesn't; the same input gives the same people; nobody's gender or income is read (the function is given people with those fields removed and returns the same ids)
  - `shapeLine` is one line under 200 characters; `shapeAudience` contains no word from the file but country names
  - the sheet: dropping a file calls no upload function (`assets.uploadUrl` is never called); an error shows as a sentence; "Save this group" calls `people.save` with `traffic` and `basedOn`; the returning line shows at 0.6 and not at 0.3
- [ ] **Step 2:** Run `npx vitest run src/traffic.test.ts` in `packages/engine` and the web test. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The engine and web suites pass.
- [ ] **Step 5 (coordinator):** In the preview, make a group from a sample CSV and from typed numbers on web and at 1,180 px.
- [ ] **Step 6:** Commit "Groups from your traffic: read in the browser, only percentages kept".

### Task 15: Hand-off and deploy

- [ ] **Step 1:** Run `pnpm check` (it now expects the helper's `office:` and `docs:` lines). Expected: every step ✓. Run `apps/mac/Scripts/xc.sh test`. Expected: PASS.
- [ ] **Step 2 (coordinator):** Walk the local preview once more end to end on web and at 1,180 px: a PDF deck, a PowerPoint deck, a pasted proposal, a one-pager with things to remember, a press release, a job post, a website test with one screen-reader person and its replay, the accessibility report download, a group from a CSV. No real Claude: the preview's fake runner plays it.
- [ ] **Step 3:** Update `HANDOFF.md`: Features (the five types and their checks, how PowerPoint and Word files are shown, the job site and the journalists, templates, groups from traffic, screen-reader people, the accessibility report), Current state, Next steps (phase 6 plan; the owner steps below), the small issues this phase left open, Change log. Append this phase's rulings and open issues to `docs/plans/2026-12-22-build-rulings.md`. Commit "Test types phase 5: hand-off".
- [ ] **Step 4:** Deploy in order, as the owner's standing instruction allows. Convex first (`CONVEX_DEPLOYMENT=prod:dynamic-jellyfish-88 npx convex deploy`; the one schema change is an optional field). Then the Fly runner (`fly deploy -c apps/runner/fly.toml --ha=false` from the repository root). Then, before Vercel, run `fly ssh console -a climbos-runner -C "sh -c 'cd /app/apps/runner && npx tsx src/check-office.ts'"`. Expected: `office: 3 parts`. If it fails, the image's WebKit lacks `DecompressionStream("deflate-raw")`: change the page script in `apps/runner/src/office.ts` to send each wanted part's packed bytes out and unpack them in a `node:worker_threads` worker with `zlib.inflateRawSync(bytes, { maxOutputLength })` and a memory limit, deploy the runner again and repeat the check (until it passes, PowerPoint and Word uploads fail with the "couldn’t be read" sentence and PDFs are unaffected). Then Vercel by merging to `main` and pushing, then the Mac release (patch version, `info.docs` and `info.screenReader` true) once the three are healthy. After each step check its health before the next. Mark the phase live in `HANDOFF.md`.

> Controller note: the Font Awesome Pro metadata with sharp regular paths is at "/Users/faisalislam/Library/CloudStorage/Dropbox/Font Collection/Font Awesome/Font Awesome 7/fontawesome-pro-plus_v7.3.0_desktop 2/metadata/icon-families.json" (icons go into apps/web/src/ui/icons.ts as [viewBox, path]).

## Lanes

At most five agents at once, reviews included (one beside a Mac release). A task starts when everything in "Needs" is committed.

| Step | Lane A: engine | Lane B: scenes and runner | Lane C: cloud and server | Lane D: screen reader and access | Lane E: people and screens |
|---|---|---|---|---|---|
| 1 | 1 | | 7 | | |
| 2 | 2 | 4 | 3 | 9 | 14 |
| 3 | 13 | 5, then 8 | 11 | 10 | 6 |
| 4 | | 8 (its play test) | 12 | | |
| 5 | 15 (alone) | | | | |

| Task | Needs |
|---|---|
| 7 | nothing |
| 2, 3, 4, 9 | 1 |
| 14 | 1, 7 |
| 5, 6 | 1, 4 |
| 8 | 3, 4 to start; 5 and 6 before its `docs.test.ts` step |
| 10 | 1, 9 (for `browser.ts`) |
| 11 | 1, 4, 7, and 14's commit (for `actions.ts`); it mocks `writtenBoard` if Task 6 isn't in yet |
| 13 | 2 |
| 12 | 11 |
| 15 | everything |

Step 3 lists six tasks for five seats: Task 8 starts when Task 5 or another frees a seat, and its first four steps need only Tasks 3 and 4. The longest chain is 1, 4, 11, 12, 15.

Files more than one task edits, and the order that keeps them apart:

- `packages/engine/src/types.ts`, `index.ts`, `kinds/index.ts`, `shared/engine.json`: Task 1 only. It creates `docChecks.ts`, `docActs.ts`, `traffic.ts`, `heard.ts` and `access.ts` with their export lines, so Tasks 3, 2, 14, 9 and 10 each fill a file of their own.
- `packages/engine/src/analyst.ts`: Task 2 only (it carries Task 9's two lines). `visitor.ts`: 1, then 9. `prompts.ts`: 9 only. `extra.ts`: 10 only. `report.ts`: 13 only. `signals.ts`: 2 only. `docActs.test.ts`: 2, then 13.
- `packages/scenes/src/index.ts`: Task 4 only. `fillers.ts`: 1 (the type), then 6. `board-bank.ts`: 4 (the signatures), then 6.
- `packages/engine/shared/roles.json`: 1 (empty), then 6.
- `packages/email/src/checks.ts`, `auth.ts`: Task 3 only.
- `apps/runner/src/subject.ts`, `mac.ts`, `scripts/check.mjs`: Task 8 only. `browser.ts`: 9, then 10. `extra.ts` and `audit.ts`: 10 only. `worker.ts`: nobody.
- `apps/cloud/convex/*` and `_generated`: Task 7 only.
- `apps/web/src/server/tests.ts`: 1 (one word in the `need` enum), then 11. `actions.ts`: 14, then 11.
- `apps/web/src/screens/new-test*.tsx`, `lib/test-types.ts` (1, then 12), `lib/templates.ts`, `lib/mac.ts`, `apps/mac/App/Shell.swift`, `CHANGELOG.md`: Task 12 only after Task 1. `report.tsx`: 13 only. `report-technical-extra.tsx`: 10 only. `visitors.tsx`: 14 only. `visitor-player.tsx`: 9 only.

Lanes may slide forward when a task's needs are done, as long as these orders hold. Reviews that can be combined under the owner's speed ruling: 2 with 3 (pure engine code), 12 with 13 (screens), and 5 with the scene half of 6. Task 1 keeps its own review because it sets the prompts and their marks. Tasks 4, 7, 8, 9, 11 and 14, and the `board.ts` half of 6, touch untrusted input, money, the visitor loop or what is stored, and keep a review of their own. Minors go to the final fix wave; only Critical and Important findings trigger a fix round.

## Conflict scan of this plan

Done while writing, by reading the code on `test-types-3` at `e7a4fdbc`, the phase 3 ledger and the phase 4 plan. What it found is already fixed in the tasks above.

| Found | Fixed by |
|---|---|
| Tasks 2, 3, 9, 10 and 14 would each add an export to the engine's `index.ts`, and 5 and 6 to the scenes' `index.ts` (the phase 3 F4 mistake) | Tasks 1 and 4 create the files and the export lines; later tasks only fill them |
| `types.ts` wanted by the kinds, the screen reader (`Need`, `Step.heard`), the skim limit (`Leave`) and the accessibility report (`Audit.access`) | all of it is in Task 1 |
| `analyst.ts` wanted by Task 2 and by the screen reader | Task 2 writes both; Task 9 only tests that they are there |
| `visitor.ts` wanted by the skim limit and the screen reader | the limit is a three-line change in Task 1; Task 9 comes after |
| A press release kind with `inbox: "press"` breaks the scenes' typecheck and `fillers` until its bank exists | Task 1 widens `InboxType` and points "press" at the work bank; Task 6 gives it its own |
| The picker lists a kind as soon as it is in `KINDS`, and a web test checks each type's icon (F21) | Task 1 adds `LOOKS` and the icons and runs the web suite |
| `promptsMark` calls a kind's `closing` with a search ad | the job post's `closing` never throws, and Task 1 tests it |
| Adding a leave reason to the act tool would change the website prompts | `time_up` goes into the type and the titles only; the tool's choices stay |
| A new access need would be played as a sighted person by an old Mac helper, silently | `info.screenReader` on the bridge; the web disables This Mac and the server refuses (Tasks 11, 12) |
| The second look checks a finding against screenshots, which show nothing of what a blind person hit | `secondLook` is given what the screen reader read at that step (Task 2) |
| `runs.save` is typed, so a new field on a step might be refused (F5) | visits are stored as JSON text; `heard` is capped at 1,200 characters and dropped by `slimVisit`, well under the 700 KB body limit |
| The web server can't unpack a zip safely, and document checks need the words | the server only walks the directory; the runner reads the words and makes the checks, as it does for email |
| `assets.sources` hands out email files only | Task 7 adds the document types; Task 11 needs 7 |
| A missing or slow PDF shows "This file is missing" on a Page, which for a deck would be a blank test | document kinds throw `UNREAD_DOC`; the Page scene is unchanged |
| The report can't know a slide's title or how many slides there are | each scene page's `<title>` says "Slide N of M: TITLE", and steps already store `pageTitle` |
| `scenes()` in the runner gives a rotating kind the ad's `adShown` | Task 8 gives a board its place and leaves the ad branch alone |
| A paid call before a refusal (F10), and a paid answer thrown away for one bad row | Task 11 orders the checks first; `fitBoard` drops rows one by one |
| A field holds 2,000 characters; a job post is longer, and seven written posts longer still | the post is `subject.text`; `fields.board` is written by the server, which the input limit doesn't bind, as `fields.results` is |
| A test holds 10 files | a document test takes one |
| `actions.ts` wanted by 11 and 14, `browser.ts` by 9 and 10, `tests.ts` by 1 and 11 | the orders in "Lanes" |
| Spending needs an `Act` kind for the written posts | it reuses "results" with its own label, so the cloud's list doesn't change |
| Preview steps need a server (F25) | marked "(coordinator)" |
| The Linux runner's WebKit can't be tried on this Mac (no Docker) | `check-office.ts` in the deploy step, with the remedy named |
| The examples report's hash could move when titles are added to `engine.json` | titles are only added; Tasks 1, 10 and 13 each run the pin |

Accepted, so a reviewer needn't flag them: `Shape` is declared in the engine and checked again by `trafficRules.ts`, since the cloud doesn't import the engine. A click on a person's very last step leaves no step on the next page and isn't counted, as in the inbox. The `look` check is "Not checked" on purpose: it tells the reader why nothing is said about the design. A screen-reader person's `choose` still uses the item's point, because the list of options is drawn there.

## Rulings made while planning

- Ruling: PowerPoint and Word files are read as words and pictures, never with their design, and a PDF is the way to test the real look. The code has one safe way to draw a file, pdf.js inside the sealed WebKit that both Fly and the packed Mac helper carry. Nothing in it can lay out a slide, and the only tool that can (LibreOffice) is a large download that can't go into the Mac helper. Readers see "Shown without its design", the writer is told to say nothing about the look, and the Checks tab says "Not checked". Cost if wrong: owner step 1 adds a converter on climbOS servers later without changing the scenes.
- Ruling: the zip is unpacked inside the sealed browser with `DecompressionStream`, not in the runner's own process and not with a library. The server and the runner first walk the directory, which unpacks nothing. Cost if wrong: the fallback named in the deploy step, which uses Node's own zlib in a worker with an output limit.
- Ruling: speaker notes, comments, tracked changes, hidden slides' markers, embedded files and linked content are never read. A hidden slide is shown like any other, since the file doesn't change what the words say. Cost if wrong: a team sees a hidden slide in its test.
- Ruling: old `.ppt` and `.doc`, macro files, Keynote, Pages and OpenDocument files are refused with a sentence that says what to save instead. Google Slides and Docs are tested by downloading a PDF, `.pptx` or `.docx`; there is no link way in for documents. Cost if wrong: a link way in arrives with phase 7's connections.
- Ruling: one-pager, case study and lead magnet are one type with three forms, since the type list has no separate entries for them and they differ in two checks and a label. Cost if wrong: two more kinds later.
- Ruling: the skim limit is six actions, enforced in code, and the reader is told they have about half a minute, which a real reader knows. A visit ended by the clock is "Time was up", not impatience. Cost if wrong: a number.
- Ruling: a deck may take 45 actions where every other test takes 30, so a reader can get through 30 slides and still go back. Cost if wrong: a number.
- Ruling: a press release is an email kind. Journalists get releases by email, so it reuses the inbox, the email form, the sending checks, the open and reply counts and Fix and test again for the subject line. It gets no unsubscribe, postal address or spam-word check, because ordinary pitches would fail them. A release as a PDF or Word file isn't a way in. Cost if wrong: add a file reader to the email path.
- Ruling: a job post is typed and pasted, on a made-up job site, for one search term. The other seven posts are written by Claude once at start on the team's credit, as a search ad's results page is, with plain built-in posts for chat-app tests and failures. A built-in bank alone can't be fair across every line of work. Cost if wrong: one small paid call per job post test.
- Ruling: who the employer wants ("Who should apply?") and what a one-pager should leave behind go to the report's writer only. No simulated person is told. The split into right and wrong candidates is the writer's reading of occupations, not a count. Cost if wrong: a marked audience per group later.
- Ruling: the buying committee is read from the people's own work profiles (who decides, who holds the budget, who would use it, who advises). No new field on a person. Cost if wrong: thin seats in groups without work profiles; the template uses a group that has them.
- Ruling: ten made-up journalists are added as a built-in group, written by hand, because no existing group fits a press release. No existing built-in person changes. Cost if wrong: hide the group.
- Ruling: no document check can fail a test's Checks tab; they pass, warn or say "Not checked". Cost if wrong: a check too gentle, visible in reports.
- Ruling: decks, proposals and one-pagers get no version comparison and no Fix and test again in this phase. A press release gets both through the email path. Cost if wrong: one relation and a form section later.
- Ruling: real results: a press release uses the email measures and a job post uses click rate; decks, proposals and one-pagers have none. Cost if wrong: one literal each.
- Ruling: a traffic file is read in the browser and never uploaded, which is the surest way to store no personal data. Only country codes and shares are kept, checked again by the cloud. A file that lists people is refused, not summarised. Cost if wrong: very large exports must be summarised by the person first.
- Ruling: traffic shapes who is in a group (countries and devices). It doesn't re-weight results, because with 10 to 50 people that would show precision the test doesn't have. New versus returning is kept and shown, and a mostly-returning group suggests the existing Second visit condition; nobody is made a returning visitor one by one, since that would change website results. Tablets count as phones. Age, gender and income columns are never read. Cost if wrong: a per-person returning flag in a later phase.
- Ruling: a screen-reader person gets no picture at all. The improvement note says "instead of only a picture"; a blind reader sees nothing, and a model given the picture would use it. The screenshot is still kept for the people reading the replay. Cost if wrong: one flag to send the picture too.
- Ruling: what they hear is Playwright's accessibility snapshot, which uses the same naming rules as its role locators, so a "button, no name" is the page's fault and not ours. It is an approximation of a screen reader, not VoiceOver or NVDA, and the report and the accessibility report say so. Cost if wrong: findings that a real screen reader wouldn't hit; the caveat covers it.
- Ruling: no built-in person becomes a screen-reader user, so earlier tests stay comparable. A team sets the need on a person in the editor. Cost if wrong: add a small built-in group.
- Ruling: of the spec's "with phase 5 and 6" items, this phase takes groups from analytics, screen-reader people, templates for documents and the accessibility report (it shares the screen-reader work). Competitor watch and translated pages go to phase 6, with the schedules and the other small types. Cost if wrong: say so and they move up.
- Ruling: the accessibility report is a downloaded page made in the browser from the run, for website tests only, and it states that it is not a statement of conformance. It isn't part of shared links. Cost if wrong: a server export and a share part later.

## Owner steps

None of these blocks the build. This phase adds no dependency, download, account or paid service.

1. **Optional: the real look of PowerPoint and Word files.** Putting LibreOffice into the Fly runner's image would turn `.pptx` and `.docx` into PDFs so people see the design. It is free and needs no account, but adds about 600 MB to the image, slows its start, widens what an uploaded file can reach, and can't go into the Mac app. It needs your yes. The alternative is what gets built: words and pictures for those files, and "export a PDF" for the real look.
2. **Try your own files after deploy.** One real deck as PDF and as PowerPoint, one proposal as Word, one job post. No automated test uses real Claude or a file made by a real Office version.
3. **Analytics connections stay in phase 7.** Until you create the Google app, a group from traffic needs a CSV export or typed numbers. If your team uses a tool whose export the reader doesn't recognise, send one sample file and its columns get added.
4. **Screen-reader people are an approximation.** They find missing names, bad order and unlabelled fields. They don't replace a test with VoiceOver or NVDA, or with blind users, and the accessibility report says so. If you need a conformance statement, that is an outside audit.
5. **Read the ten journalists once.** They are made up and written by hand; hide the group if you'd rather write your own on the People page.
6. **A Mac release follows the deploy**, so the Mac app can play documents and screen-reader people (`docs` and `screenReader`). Until it is installed, those tests run on climbOS servers.
7. **Competitor watch and translated pages** are planned for phase 6. Say so if you want either sooner.
