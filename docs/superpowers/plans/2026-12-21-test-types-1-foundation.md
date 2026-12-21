# Test types, phase 1: shared pieces. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Better people, and any test can be about something other than a website. The engine, runner, cloud and web app carry a test type end to end, proven by one simple type, "Page" (pasted text or an uploaded PDF or image shown as a plain page).

**Architecture:** A test's setup gains an optional `subject`. A kind module in the engine supplies its wording and free checks. The runner draws the subject into a scene page on the private host `scene.climbos.invalid` and the unchanged visitor engine browses it. The report shows "Readers" and "Checks" for non-website kinds.

**Tech stack:** TypeScript, Vitest, Playwright WebKit (runner), Convex, Next.js (web), zod.

**Spec:** [docs/superpowers/specs/2026-12-21-more-test-types-design.md](../specs/2026-12-21-more-test-types-design.md)

## Global constraints

- A website test plays exactly as before: `promptsMark()` returns the same value for a setup without `subject`, and the study, opening, interview and analyst text are unchanged.
- No public route serves scene content or uploaded files. Files are read through lease-checked cloud calls only.
- Uploads: at most 25 MB per file, 10 files per test. Types: PDF, PNG, JPEG, WebP, GIF, MP4, MOV, .eml, .html, .txt.
- Gender and income never appear in a reader's prompt (the existing `person()` rule).
- UI: no native browser UI (custom file picker, menus, dialogs), 12px radius at most, one-line subtitles, autosave, progress bar for waits over 0.5 s, centred content, same on web and Mac.
- Write "climbOS" in prose. Never mention the Mac app on the website pages.
- Run from the repo root: `export PATH=$HOME/.nvm/versions/node/v24.22.2/bin:$PATH`. Never commit `apps/relay/` or `apps/cloud/test/preview.harness.test.ts`.
- Tests never call real Claude, real mail servers or real chat apps.

## Review focus

1. **An old stored test with no `subject`** opens, replays and retests as a website test. Covered in Task 1 and Task 7.
2. **A scene asks for a file the test doesn't have** (a missing or deleted upload): the scene shows a plain "This file is missing" block and the test goes on. Covered in Task 4.
3. **A 25 MB PDF or a 60-page PDF:** pages past 30 are left out and the report says so. Covered in Task 3.
4. **Pasted text with HTML or script in it** is shown as text, never run, in the scene and in the report. Covered in Task 3.
5. **A link to an item that needs a sign-in or returns an error** fails the start with a plain sentence, before any credit is held. Covered in Task 6.

---

### Task 1: Subject and kinds in the engine

**Files:**
- Modify: `packages/engine/src/types.ts`
- Create: `packages/engine/src/kinds/index.ts`, `packages/engine/src/kinds/website.ts`, `packages/engine/src/kinds/page.ts`
- Modify: `packages/engine/src/index.ts` (export kinds)
- Test: `packages/engine/src/kinds/kinds.test.ts`

**Interfaces:**
- Produces:
  - `type SubjectType = "website" | "page" | "newsletter" | "coldEmail" | "sequence" | "productEmail" | "searchAd" | "socialAd" | "banner" | "adToPage" | "socialPost" | "profile" | "deck" | "proposal" | "onePager" | "pressRelease" | "jobPost" | "appListing" | "youtube" | "aiAnswer" | "brandVoice" | "support" | "campaign"`
  - `type SubjectFile = { name: string; mime: string; size: number; asset: string }` (asset is the cloud asset id)
  - `type Subject = { type: Exclude<SubjectType, "website">; title: string; text?: string; files: SubjectFile[]; link?: string; fields: Record<string, string> }`
  - `Setup.subject?: Subject`
  - `type Kind = { type: SubjectType; noun: string; plural: string; reader: string; readers: string; study: string; opening(setup: Setup, situation: string): string; describe: string; checks(subject: Subject): Check[] }`
  - `kindOf(setup: Setup): Kind` (website kind when `subject` is missing)
  - `KINDS: Partial<Record<SubjectType, Kind>>` (phase 1 registers `website` and `page`)

- [ ] **Step 1: Write the failing tests** in `kinds.test.ts`:
  - `kindOf({...setup without subject}).type === "website"`
  - website kind: `study === text.study`, `opening(setup, s) === opening(setup, s)` from prompts.ts for all three modes, `noun === "website"`, `readers === "visitors"`
  - `promptsMark()` equals the value it has on `cloud` HEAD (copy the literal from a run of the current code into the test)
  - page kind: `noun === "page"`, `readers === "readers"`, `study` contains no "website", `checks()` returns `[]` for a subject with only text
- [ ] **Step 2:** Run `cd packages/engine && npx vitest run src/kinds` and see it fail on missing module.
- [ ] **Step 3:** Implement. The website kind wraps the existing `text.study` and `opening()`. The page kind's study is the website study with "a website" replaced by "a page someone sent you", and "How real people use websites" by "How real people read". `describe` is the analyst's first line ("You describe a page for a reading study").
- [ ] **Step 4:** Run the tests; all pass. Run `pnpm -r --if-present typecheck`; clean.
- [ ] **Step 5:** Commit `packages/engine/src/types.ts packages/engine/src/kinds packages/engine/src/index.ts` with "Test types: subject and kinds in the engine".

### Task 2: The engine speaks through the kind

**Files:**
- Modify: `packages/engine/src/visitor.ts` (study text and opening from `kindOf(setup)`), `packages/engine/src/analyst.ts` (`profile`, `situations`, `analyse`, `secondLook`: "website"/"site" words come from the kind), `packages/engine/src/run.ts` (`Auditor` gets the setup)
- Test: `packages/engine/src/kinds/speaks.test.ts`

**Interfaces:**
- Consumes: `kindOf`, `Kind` from Task 1.
- Produces: `type Auditor = (setup: Setup, progress: (text: string) => void, signal: AbortSignal) => Promise<{ audit: Audit; homeDesktop: Uint8Array; homePhone: Uint8Array }>` (was `url` first; the runner passes `setup` and website code reads `setup.url`).

- [ ] **Step 1: Write the failing tests** with a fake `Brain` that records requests (the pattern in the existing engine tests):
  - a website run's first visitor request has the same system text as before this change (compare with a request recorded from `cloud` HEAD, stored as a fixture file `packages/engine/src/kinds/website-request.json`)
  - a page run's visitor system text contains "reading study" and not "website"
  - a page run's analyst `profile` system text starts with the page kind's `describe`
- [ ] **Step 2:** Run; fail.
- [ ] **Step 3:** Thread `kindOf(run.setup)` through. Keep every website string byte for byte.
- [ ] **Step 4:** Run the engine's full suite (`npx vitest run` in `packages/engine`); all pass, including the old tests.
- [ ] **Step 5:** Commit "Test types: visitors and analyst use the kind's words".

### Task 3: Scenes package with the Page scene

**Files:**
- Create: `packages/scenes/package.json` (`@climbos/scenes`, private, AGPL, type module), `packages/scenes/src/index.ts`, `packages/scenes/src/html.ts`, `packages/scenes/src/page.ts`, `packages/scenes/src/shell.ts`
- Test: `packages/scenes/src/page.test.ts`

**Interfaces:**
- Consumes: `Subject` from `@climbos/engine`.
- Produces:
  - `SCENE_HOST = "scene.climbos.invalid"`
  - `type SceneFile = { name: string; mime: string; bytes: Uint8Array }`
  - `type Scene = { html: string; files: Map<string, SceneFile> }` (paths under `/f/`)
  - `scene(subject: Subject, files: SceneFile[], device: Device): Scene`
  - `escape(text: string): string` in html.ts
  - PDF pages arrive as images: the runner renders them (Task 4), so `scene` receives `page-1.png` and onwards.

- [ ] **Step 1: Write the failing tests:**
  - text with `<script>alert(1)</script>` appears escaped in `html` and no `<script` from the subject is present
  - a subject with 3 page images gives 3 `<img src="/f/page-N.png">` in order
  - 40 page images give 30 images and the sentence "Pages 31 to 40 aren't shown." in the html
  - a file named in `subject.files` but missing from `files` renders "This file is missing"
  - the phone scene has `<meta name="viewport" content="width=device-width">` and no element wider than the viewport (check for no fixed widths over 390)
- [ ] **Step 2:** Run `npx vitest run` in `packages/scenes`; fail.
- [ ] **Step 3:** Implement. `shell.ts` holds the shared page frame (system font stack, neutral colours, no brand). `page.ts` draws title, text as paragraphs and images. Add the package to the root `tsconfig` paths if the repo uses them.
- [ ] **Step 4:** Tests pass; typecheck clean.
- [ ] **Step 5:** Commit "Test types: scenes package with the Page scene".

### Task 4: The runner plays scenes

**Files:**
- Modify: `apps/runner/src/browser.ts` (`CloudBrowser.open` takes an optional `scene: Scene` and routes `https://scene.climbos.invalid/**` to it before the proxy rule), `apps/runner/src/worker.ts` (fetch assets, build the scene, choose the auditor by kind)
- Create: `apps/runner/src/subject.ts` (`subjectAuditor`, `pdfPages`), `apps/runner/test/subject.test.ts`
- Modify: `apps/runner/package.json` (add `@climbos/scenes`, `pdfjs-dist` pinned)

**Interfaces:**
- Consumes: `scene`, `SCENE_HOST` (Task 3); `Auditor` (Task 2); cloud call `runs.asset({ uuid, lease, asset }) => string | null` (Task 5).
- Produces:
  - `pdfPages(pdf: Uint8Array, most = 30): Promise<{ pages: Uint8Array[]; total: number }>` (PNG at 1280 px wide)
  - `subjectAuditor(engine: Engine, scene: Scene, kind: Kind, subject: Subject): Auditor` returns `audit.pages` = one page with the scene's text, `audit.checks` = `kind.checks(subject)`, and screenshots of the scene on desktop and phone.
  - `setup.url` for a subject test is `https://scene.climbos.invalid/`.

- [ ] **Step 1: Write the failing tests** (WebKit is already a runner test dependency):
  - a page subject with text plays one visitor against a fake brain to its interview, and every step's `url` starts with `https://scene.climbos.invalid/`
  - no request leaves the browser for any other host during that visit (count requests through the route handler)
  - a 2-page PDF fixture gives 2 PNGs; a 35-page fixture gives 30 and `total === 35`
  - a missing asset (cloud returns null) still plays, with "This file is missing" on the screen text
- [ ] **Step 2:** Run `npx vitest run test/subject.test.ts` in `apps/runner`; fail.
- [ ] **Step 3:** Implement. In `worker.play`, when `run.setup.subject` is set: download each asset with `runs.asset`, turn PDFs into pages, build the scene per device, pass it to `CloudBrowser.open` and use `subjectAuditor`. Website tests take the existing path unchanged.
- [ ] **Step 4:** Tests pass; the runner's existing tests pass.
- [ ] **Step 5:** Commit "Test types: the runner draws and plays scenes".

### Task 5: Assets in the cloud

**Files:**
- Modify: `apps/cloud/convex/schema.ts` (table `assets`; optional `subject` string on `runs` for lists)
- Create: `apps/cloud/convex/assets.ts`
- Modify: `apps/cloud/convex/runs.ts` (`runs.asset` for the runner, `subject` kept on create)
- Test: `apps/cloud/test/assets.test.ts`

**Interfaces:**
- Produces:
  - table `assets: { team: Id<"teams">; file: Id<"_storage">; name: string; mime: string; size: number; by: Id<"users">; at: number; run?: Id<"runs"> }` with indexes `by_team` and `by_run`
  - `assets.uploadUrl({ token, team }) => string` (members who may start tests)
  - `assets.add({ token, team, file, name, mime, size }) => Id<"assets">` (rejects size over 25 MB and mimes outside the list)
  - `runs.asset({ uuid, lease, asset }) => string | null` (only the runner holding the lease, only assets named in that run's subject)
  - `runs.create` stores `subject: setup.subject?.type`
  - a daily cron removes assets not linked to a run after 24 hours
- [ ] **Step 1: Write the failing tests** (convex-test, as in the existing cloud tests): upload and add works for a member; a viewer is refused; 26 MB is refused; `runs.asset` with a wrong lease returns an error; an asset from another team returns null; the cron removes an unlinked asset after 24 hours and keeps a linked one.
- [ ] **Step 2:** Run `npx vitest run test/assets.test.ts --exclude "**/preview.harness*"` in `apps/cloud`; fail.
- [ ] **Step 3:** Implement following the convex-expert rules: object syntax, validators on args and returns, `withIndex` reads, internal functions for the cron.
- [ ] **Step 4:** Cloud suite passes (`npx vitest run --exclude "**/preview.harness*"`).
- [ ] **Step 5:** Commit "Test types: uploaded files in the cloud".

### Task 6: Starting a typed test on the server

**Files:**
- Modify: `apps/web/src/server/tests.ts` (`startInput` gains `subject`; `prepare` builds the setup), `apps/web/src/server/actions.ts` (direct calls `assets.uploadUrl`, `assets.add`), `apps/web/src/app/api/v1/[...path]/route.ts` and `apps/web/src/app/api/mcp/route.ts` (accept `subject`)
- Test: `apps/web/src/server/tests.test.ts`

**Interfaces:**
- Consumes: `Subject` (Task 1), asset functions (Task 5).
- Produces: `startInput.subject: { type, title, text?, files: string[] /* asset ids */, link?, fields }` and `startInput.url` meaning the brand's website for subject tests. A link subject is fetched once on the server (through the same private-address rule as websites) and stored as an asset.

- [ ] **Step 1: Write the failing tests:** a page subject with text prepares a setup whose `subject.type === "page"` and whose `url` is the scene address while the run's `host` is the brand host; a link that returns 401 fails with "That link needs a sign-in. Upload the file instead."; a link that returns 500 fails with "That link didn't open. Try again or upload the file."; neither failure holds credit; an asset id from another team is refused.
- [ ] **Step 2:** Run the web tests; fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Web tests pass; typecheck clean.
- [ ] **Step 5:** Commit "Test types: the server starts typed tests".

### Task 7: New test, report and lists in the app

**Files:**
- Create: `apps/web/src/screens/new-test-types.tsx` (type picker and the Page form), `apps/web/src/ui/file-drop.tsx` (custom file picker with drag and drop, progress bar, remove)
- Modify: `apps/web/src/screens/new-test.tsx` (type picker first; Website keeps today's form), `apps/web/src/screens/app.ts` (`Draft.subject`), `apps/web/src/screens/report.tsx` (tab and copy words from `kindOf`: "Readers" and "Checks" for non-website kinds; header shows the subject title), `apps/web/src/screens/projects.tsx` and `apps/web/src/screens/sidebar-projects.tsx` (type icon and title in test rows), `apps/web/src/screens/test.tsx` (retest keeps the subject), `apps/web/src/server/assistant.ts` (start_test tool accepts `subject`)
- Test: `apps/web/src/screens/new-test-types.test.tsx`

**Interfaces:**
- Consumes: Task 6 inputs; `kindOf`.
- Produces: `TypePicker({ value, onChange })` with the phase 1 entries Website and Page; later phases add entries through `KINDS`.

- [ ] **Step 1: Write the failing tests:** the picker lists Website and Page; choosing Page shows paste and upload; Start is disabled until there is text or a file; a report for a page run shows the tabs Overview, Findings, Readers, Groups, Checks, Compare; an old run without `subject` shows Visitors and Technical; the Quick check switch is offered for Page and a quick Page test prepares 3 readers.
- [ ] **Step 2:** Run; fail.
- [ ] **Step 3:** Implement with the existing UI pieces (Card, Menu, Sheet). Uploads show a progress bar per file.
- [ ] **Step 4:** Tests pass. Build: `CLOUD_URL=http://127.0.0.1:9 WEB_SECRET=ci-placeholder NEXT_DIST_DIR=.next-check npx next build` in `apps/web` compiles.
- [ ] **Step 5:** Check in the local preview (harness on 127.0.0.1:3299, preview server "climbos-preview"): start a Page test with pasted text and a 2-page PDF, watch it finish, open Readers and Checks. Screenshot for the owner.
- [ ] **Step 6:** Commit "Test types: type picker, uploads and report words".

### Task 8: Work and media profile for people

**Files:**
- Modify: `packages/engine/src/types.ts` (`Persona.work?: { level: "individual" | "manager" | "director" | "executive" | "owner"; industry: string; companySize: "1-10" | "11-50" | "51-200" | "201-1000" | "1000+"; buys: "decides" | "influences" | "uses" | "none" }`, `Persona.media?: { networks: ("linkedin" | "x" | "instagram" | "facebook" | "tiktok" | "youtube" | "threads")[]; inbox: "light" | "busy" | "overflowing"; adBlocker: boolean }`), `packages/engine/src/prompts.ts` (`person()` adds a Work and a Media line only when the kind asks for them), `packages/engine/src/analyst.ts` (Create visitors fills them when the audience description is about work), `apps/web/src/server/tests.ts` (zod `persona` accepts them), `apps/web/src/screens/` visitor editor (shows them)
- Test: `packages/engine/src/kinds/people.test.ts`

**Interfaces:**
- Produces: `Kind.wants: ("work" | "media")[]` (website and page: `[]`).

- [ ] **Step 1: Write the failing tests:** `person(p, device)` for a persona with `work` and a kind with `wants: []` equals today's text; with `wants: ["work"]` it contains "You work as a director in" and no word about gender or income; zod accepts a persona with and without the new fields.
- [ ] **Step 2:** Run; fail.
- [ ] **Step 3:** Implement. `person()` gets an optional third argument `wants`.
- [ ] **Step 4:** Engine and web tests pass; `promptsMark()` unchanged.
- [ ] **Step 5:** Commit "People: optional work and media profile".

### Task 9: Opus writes people

**Files:** Modify `apps/cloud/convex/models.ts` (`START.people` becomes opus), `packages/engine/shared/engine.json` (jobs entry `people`: suits "Opus writes the most believable people"); a one-off internal migration in `apps/cloud/convex/models.ts` moves teams whose stored `people` model is still the old default Haiku to Opus and leaves any other choice alone. Test: `apps/cloud/test/models.test.ts`.

- [ ] **Step 1: Failing tests:** a new team's `people` model is `claude-opus-5-5`; the migration moves a team on Haiku to Opus and leaves a team on Sonnet on Sonnet.
- [ ] **Step 2:** Run; fail. **Step 3:** Implement. **Step 4:** Cloud suite passes.
- [ ] **Step 5:** Commit "People: Opus writes new people".

### Task 10: People from your customers

**Files:** Modify `packages/engine/src/analyst.ts` (`people(audience, count, newId, evidence?: string)`), create `packages/engine/src/evidence.ts` (`cleanEvidence(text: string): { text: string; removed: number }`), modify `apps/web/src/server/people.ts` (`writePeople` accepts `evidence` and asset ids for .txt, .csv, .pdf text), the visitor-set editor in `apps/web/src/screens/` ("From your customers": paste box and file drop), and the visitor set record (`basedOn?: string`, a one-line summary, never the pasted text). Test: `packages/engine/src/evidence.test.ts`.

**Interfaces:** `cleanEvidence` removes email addresses, phone numbers and URLs with query strings, and clips to 60,000 characters. The prompt tells the writer to draw patterns (jobs, worries, words customers use, what made them buy or leave), never to copy a name or a quote that could identify someone.

- [ ] **Step 1: Failing tests:** `cleanEvidence("Write to ann@x.com or +1 415 555 0100")` keeps neither and reports `removed === 2`; text over 60,000 characters is clipped at a word; the people request built from evidence contains the cleaned text and the "never copy a name" rule; the stored set has `basedOn` and no evidence text.
- [ ] **Step 2:** Run; fail. **Step 3:** Implement. **Step 4:** Engine and web tests pass.
- [ ] **Step 5:** Commit "People: write an audience from your customers".

### Task 11: Sameness check

**Files:** Create `packages/engine/src/sameness.ts`, modify `packages/engine/src/report.ts` (or wherever the scorecard is built) and the report Overview in `apps/web/src/screens/report.tsx` (a notice when flagged). Test: `packages/engine/src/sameness.test.ts`.

**Interfaces:** `sameness(run: Run): { score: number /* 0 agree completely to 100 spread like people */; flagged: boolean; why: string } | null` from finished interviews only: the spread of clarity, ease, trust and would_return, the share giving the most common intent, and how often `best`, `worst` and `one_change` repeat each other (word overlap over 0.6). Null under 5 finished readers. No AI call.

- [ ] **Step 1: Failing tests:** 10 interviews with identical scales and near-identical words are flagged with a `why` naming the repeated answer; 10 varied interviews from an existing fixture run are not flagged; 4 interviews give null.
- [ ] **Step 2:** Run; fail. **Step 3:** Implement; the Overview notice reads "These readers agreed more than real people usually do. Treat the findings as a first look and test again with a broader audience." (visitors for website tests).
- [ ] **Step 4:** Tests pass. **Step 5:** Commit "Reports: flag tests where everyone agreed".

### Task 12: Real results and "how right were we"

**Files:** Modify `apps/cloud/convex/schema.ts` (table `outcomes: { team; run: Id<"runs">; measure: "openRate" | "clickRate" | "replyRate" | "conversionRate" | "winner" | "other"; value?: number; winnerSide?: number; note: string; by: Id<"users">; at: number }`, indexes `by_run`, `by_team`), create `apps/cloud/convex/outcomes.ts` (`add`, `remove`, `forRun`, `score`), modify the report (a "Real results" card on Overview, members and up can add) and Projects (the score). Test: `apps/cloud/test/outcomes.test.ts`.

**Interfaces:** `outcomes.score({ token, team }) => { pairs: number; agreed: number } | null`. A pair counts when a compared test (two sides with the same readers) has a `winner` result: it agrees when the side readers preferred (higher grade) is the side that really won. Null under 5 pairs. Rates are kept and listed next to the readers' intent, never turned into a forecast.

- [ ] **Step 1: Failing tests:** a viewer can't add; a member can; 4 pairs give null; 5 pairs with 4 matches give `{ pairs: 5, agreed: 4 }`; removing a result changes the score.
- [ ] **Step 2:** Run; fail. **Step 3:** Implement; the card says "Simulated readers don't predict real results. This shows how often they pointed the same way."
- [ ] **Step 4:** Cloud and web tests pass. **Step 5:** Commit "Reports: real results and how right we were".

### Task 13: Hand-off

- [ ] **Step 1:** Run every check: `pnpm -r --if-present typecheck`; `npx vitest run --exclude "**/preview.harness*"` in each package; the Next build.
- [ ] **Step 2:** Update `HANDOFF.md` (Current state, Next steps: phase 2 plan, Change log) and commit "Test types phase 1: hand-off".
- [ ] **Step 3:** Ask the owner before deploying (Convex, Fly runner, Vercel).
