# Test types, phase 1.5: improvements before email. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make climbOS safer to release and its reports easier to trust before phase 2 (email): one check before every release, a staging copy, error tracking, findings that need proof and get their severity from what happened, "Was this useful?" on findings, a spread card before a test, out-of-character visits flagged, "People" in the navigation, faster lists and Mac app comforts.

**Architecture:** Report changes are pure engine functions run once when a report is written (`settle.ts`, `character.ts`), so stored reports read as before. Votes live in a new Convex table and reach the report writer as counts per finding area through the runner's claim. Infrastructure pieces (check script, Sentry, staging) are switched on by files and env vars and do nothing until the owner creates the accounts.

**Tech stack:** TypeScript, Vitest, convex-test, Next.js 16, Playwright, Sentry (`@sentry/nextjs`, `@sentry/node`), Fly, Vercel CLI, SwiftUI/AppKit, Swift Testing.

**Spec:** [docs/superpowers/specs/2026-12-21-more-test-types-design.md](../specs/2026-12-21-more-test-types-design.md), section "Improvements", with [docs/plans/2026-12-21-improvements.md](../../plans/2026-12-21-improvements.md) as the detail.

## Global constraints

- A website test plays and asks exactly as before: `promptsMark()` is `1b556a5b8b6d6533` for a setup without `subject`, and every request in `packages/engine/src/kinds/website-request.json` is unchanged (`speaks.test.ts`).
- Deliberate report-engine changes, and only these: Task 4 (findings without proof move to "unsure"), Task 5 (a note in the analyst's records for an out-of-character visit, only when there is one), Task 6 (severity from what happened), Task 8 (a block in the analyst's records with the team's votes, only when there are enough). None changes a system prompt or a schema description. `ENGINE_VERSION` goes from 2 to 3 once, in Task 4.
- A report stored before this phase renders byte-identically: new rendering only reads the new optional field `Finding.measured`.
- "People" replaces "Visitors" only in navigation and on the people pages. Report text, report tabs, exports, shared pages, the engine and the public site keep their words. Task 10 changes no file under `packages/engine`, `apps/web/src/server/report.ts`, `apps/web/src/server/study-html.ts` or `apps/web/src/app/(site)`.
- Error tracking never sends customer notes, page text, report bodies, persona details, prompts, email addresses, phone numbers or URL query strings. With `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN` unset, nothing is initialised and nothing is sent.
- Staging never holds production data, never sends email (`MAIL=off`), has its own secrets, and no staging command can name a production deployment (`dynamic-jellyfish-88`, Fly app `climbos-runner`, the Vercel production target).
- Ask the owner first, every time: creating the Sentry account and project; creating the Convex staging project, the Fly staging app, the Vercel Preview env vars and the staging domain; any production deploy; publishing a Mac release.
- Votes reach a prompt only as finding areas and counts. Gender and income never appear in a prompt or on the spread card.
- UI: no native browser UI (custom menus, dialogs, file pickers), 12px radius at most, one-line subtitles, autosave, a progress bar for any wait over 0.5 s, centred content, the same on web and Mac. Copy is short and plain, as in DESIGN.md. Write "climbOS" in prose.
- The Mac bridge only grows: add keys and messages, never change what existing ones mean (`apps/mac/CLAUDE.md`).
- Convex code: object syntax, validators on args and returns, `withIndex` reads, every read bounded with `take` or `paginate`.
- Run from the repo root with `export PATH=$HOME/.nvm/versions/node/v24.22.2/bin:$PATH`. Never commit `apps/relay/` or `apps/cloud/test/preview.harness.test.ts`. Commit locally after each task; don't push.
- Tests never call real Claude, Sentry, mail servers, Fly, Vercel or a cloud Convex. The staging smoke test (Task 3) is run by hand and is not part of `pnpm check`.
- At most 3 agents at once. Order: Tasks 1 to 3 first; 4, 5, 6 in that order (same engine files); 7 before 8; 9, 10, 11 and 12 at any time.

## Review focus

1. **A report written before this phase** (no `measured`, findings without quotes) opens with the same findings, severities and "Why it ranks here" text. Pinned in Task 6 (hash of the examples run's report HTML, literal `why()` text).
2. **Every finding lacks proof** (all evidence steps clipped or silent): Findings shows the "No problems stood out" empty state with every item under "Check with people", and the grade doesn't move. Pinned in Task 4.
3. **The Mac window's saved frame is on a display that is no longer attached:** the window opens centred on the main screen at the usual size. Pinned in Task 12.
4. **A crash whose message carries an email, a URL with a query or a page's text** reaches Sentry scrubbed, through both the Node path and the browser tunnel. Pinned in Task 2.
5. **The title backfill meets a run whose body isn't valid JSON** or has no subject title: that row keeps no title, the backfill carries on to the end. Pinned in Task 11.

---

### Task 1: One check before every release

**Files:**
- Create: `scripts/check.mjs`
- Modify: `package.json` (root: `"check": "node scripts/check.mjs"`), `apps/web/package.json` (`"test": "vitest run"`, so web tests run with the rest), `apps/web/next.config.ts` (`distDir: process.env.NEXT_DIST_DIR || ".next"`), `.gitignore` (`.next-check/`), `apps/mac/Scripts/release.sh`

**Interfaces:**
- Produces: `pnpm check` (exit 0 when everything passed, 1 otherwise). Steps, in order, one at a time:
  1. `pnpm -r --if-present typecheck`
  2. `npx vitest run --exclude "**/preview.harness*"` in `packages/engine`, `packages/scenes`, `apps/cloud`, `apps/runner`, `apps/web`
  3. web build: `npx next build` in `apps/web` with `CLOUD_URL=http://127.0.0.1:9 WEB_SECRET=ci-placeholder NEXT_DIST_DIR=.next-check`
  4. Mac helper: `node apps/runner/helper.mjs <tmp>/player`, then the same `env -i … CLIMBOS_HELPER=1 PLAYWRIGHT_BROWSERS_PATH=<tmp>/player/browsers <tmp>/player/node <tmp>/player/helper.mjs --check` line `release.sh` uses; the temp folder is removed afterwards.
- Output: one line per step, `✓ engine tests  14.2 s` or `✗ web build`, and on failure the last 40 lines of that step's output and the step's name in the final line.

- [ ] **Step 1:** Write `scripts/check.mjs` (Node built-ins only; `spawn` with output captured to memory; `mkdtemp` under `os.tmpdir()` for the helper).
- [ ] **Step 2:** Add the root script, the web `test` script, `distDir` and the `.gitignore` line.
- [ ] **Step 3:** In `release.sh`, right after the CHANGELOG notes check and before `xcodegen generate`: `step "Checking everything"`, run `(cd ../.. && pnpm check) > "$OUT/check.log" 2>&1`, and on failure `tail -40 "$OUT/check.log"; fail "pnpm check failed. See $OUT/check.log"`. The later check of the signed helper stays.
- [ ] **Step 4:** Run `pnpm check`. Expected: every line ✓, exit 0, `apps/web/.next` untouched (a running `next dev` keeps working).
- [ ] **Step 5:** Prove it fails: add a scratch file `packages/engine/src/zz-check.test.ts` with `test("x", () => expect(1).toBe(2))`, run `pnpm check`, expect exit 1 and the last line naming "engine tests"; delete the file.
- [ ] **Step 6:** Run `zsh -n apps/mac/Scripts/release.sh`. Expected: no output. (A full release build waits for the next release.)
- [ ] **Step 7:** Commit `scripts/check.mjs package.json apps/web/package.json apps/web/next.config.ts .gitignore apps/mac/Scripts/release.sh`: "One check before every release: pnpm check".

### Task 2: Error tracking, off until there is a DSN

Recommendation: **Sentry, cloud (US region), free Developer plan, one project `climbos` with an `app` tag** (`web`, `runner`, `helper`). Error tracking is Sentry's core product: grouping, source maps for the minified Next client, releases and alerts, with official Next.js and Node SDKs that expose `beforeSend`, `beforeBreadcrumb` and a tunnel. PostHog's error tracking is newer and comes with product analytics nobody asked for. Self-hosting either is ruled out: Sentry self-hosted needs about 16 GB of RAM, Kafka and ClickHouse, which is more to run than climbOS itself. The free plan (5,000 errors a month, one user) fits one or two internal teams.

**Files:**
- Create: `packages/errors/package.json` (`@climbos/errors`, private, AGPL, `type: module`, exports `.` → `src/scrub.ts`, `./node` → `src/node.ts`; dependency `@sentry/node`, exact version), `packages/errors/tsconfig.json`, `packages/errors/src/scrub.ts`, `packages/errors/src/node.ts`, `packages/errors/src/scrub.test.ts`
- Create: `apps/web/src/instrumentation.ts`, `apps/web/src/instrumentation-client.ts`, `apps/web/src/app/api/errors/route.ts`, `apps/web/src/app/api/errors/route.test.ts`
- Modify: `apps/web/package.json` (`@sentry/nextjs`, `@climbos/errors`), `apps/web/next.config.ts` (`transpilePackages` gains `@climbos/errors`; wrap with `withSentryConfig` only when `SENTRY_AUTH_TOKEN` is set, for source maps), `apps/web/.env.example` (`SENTRY_DSN=`, `NEXT_PUBLIC_SENTRY_DSN=`, `SENTRY_AUTH_TOKEN=`, `CLIMBOS_ENV=`)
- Modify: `apps/runner/package.json` (`@climbos/errors`), `apps/runner/src/server.ts` (start at the top), `apps/runner/src/worker.ts` (the `console.error("run", …)` path also calls `reportError(e, { run: uuid })`), `apps/runner/src/mac.ts` (`main()` starts errors as `helper`), `apps/runner/fly.toml` (comment: `SENTRY_DSN` is a Fly secret)
- Modify: `apps/mac/App/Player.swift` (adds `SENTRY_DSN`, `CLIMBOS_ENV=production`, `CLIMBOS_RELEASE=<version>` to the helper's environment only when the Info.plist key `ClimbOSErrorsDSN` is non-empty), `apps/mac/App/Resources/Info.plist` (`ClimbOSErrorsDSN` = `$(CLIMBOS_ERRORS_DSN)`), `apps/mac/Config/Shared.xcconfig` (`CLIMBOS_ERRORS_DSN =`, empty)

**Interfaces:**
- Produces:
  - `scrubText(text: string): string`: emails → `[email]`, phone numbers (7 or more digits with spaces, dots, dashes or a leading +) → `[phone]`, every URL → its origin and path without query or fragment, then clipped to 300 characters.
  - `scrubEvent<E extends SentryLikeEvent>(event: E): E`: removes `request.data`, `request.cookies`, `request.headers`, `request.query_string`, `user`, `extra`, every `contexts` key but `os`, `runtime`, `browser`, `device`, `app`; frame `vars`; tags outside `app`, `env`, `release`, `run`, `route`. Runs `scrubText` on `message`, every exception `value` and every kept breadcrumb message. Keeps only breadcrumbs of category `navigation`, with `data.from`/`data.to` reduced to paths.
  - `startErrors(o: { app: "runner" | "helper"; release?: string }): boolean` in `node.ts`: `false` and nothing loaded when `SENTRY_DSN` is unset; otherwise `Sentry.init({ dsn, environment: CLIMBOS_ENV ?? "production", release, sendDefaultPii: false, tracesSampleRate: 0, defaultIntegrations: false, integrations: [onUncaughtExceptionIntegration(), onUnhandledRejectionIntegration()], beforeSend: scrubEvent, beforeBreadcrumb: () => null, initialScope: { tags: { app } } })`.
  - `reportError(e: unknown, tags?: { run?: string; route?: string }): void`: no-op before a successful `startErrors`.
  - Web: client init with `tunnel: "/api/errors"`, `sendDefaultPii: false`, `tracesSampleRate: 0`, no replay, `beforeSend: scrubEvent`, `beforeBreadcrumb` keeping only scrubbed navigation; server init and `onRequestError` in `instrumentation.ts` with the same options. The CSP in `proxy.ts` stays `connect-src 'self'`.
  - `POST /api/errors`: answers 204 and forwards nothing when `SENTRY_DSN` is unset or the envelope header's `dsn` isn't the configured one; 413 over 200 KB; otherwise re-scrubs each `event` item with `scrubEvent` and forwards the envelope to the DSN's ingest URL.

- [ ] **Step 1: Write the failing tests** in `scrub.test.ts`:
  - `scrubText("Write to ann@x.com or +1 415 555 0100 at https://shop.com/cart?id=42#x")` is `"Write to [email] or [phone] at https://shop.com/cart"`
  - a 2,000-character exception value comes back at most 300 characters
  - an event with `request.data`, `request.cookies`, `user.email`, `extra.pageText`, `contexts.run`, `tags.team` and breadcrumbs `console` + `navigation to /app/tests/abc?x=1` keeps none of the first six, keeps `tags.app`, and keeps one breadcrumb whose `to` is `/app/tests/abc`
  - `startErrors({ app: "runner" })` with no `SENTRY_DSN` returns `false`, and `reportError(new Error("x"))` doesn't throw

  and in `route.test.ts` (mock `fetch`): no DSN → 204, `fetch` not called; DSN set and an envelope whose event has `user.email` → forwarded body has no `@`; an envelope for another DSN → 204, not forwarded; 201 KB → 413.
- [ ] **Step 2:** Run `npx vitest run` in `packages/errors` and in `apps/web` (route test). Expected: FAIL, modules missing.
- [ ] **Step 3:** Implement the package, the web files, the runner and helper calls, and the Mac environment pass-through.
- [ ] **Step 4:** Run `pnpm check`. Expected: all ✓ (the helper `--check` runs with `env -i`, so no DSN, nothing sent).
- [ ] **Step 5:** Commit "Error tracking with Sentry, off until a DSN is set, scrubbed of personal data".
- [ ] **Step 6: Ask the owner** before creating anything: a Sentry account (free Developer plan, US region), organisation `climbos`, one project `climbos` (platform JavaScript). Once approved and created, the owner (or the agent with the owner's OK) sets `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN` and `CLIMBOS_ENV=production` on Vercel Production, `fly secrets set SENTRY_DSN=… -a climbos-runner`, and `CLIMBOS_ERRORS_DSN` in the Mac xcconfig for the next release. Record what was set in HANDOFF (names only).

### Task 3: A staging copy and a smoke test

Decisions: staging is a separate Convex project whose production deployment is staging, a second Fly app for its runner, and Vercel Preview deployments with their own env vars, reached at a stable alias `staging.climbos.app`. Staging uses real Claude (the smoke test is a quick check with 3 readers plus 3 written people, about $1 at most per run) because Vercel must reach a public runner and the fake Claude only exists in tests.

**Files:**
- Create: `apps/runner/fly.staging.toml` (app `climbos-runner-staging`, region `iad`, `shared-cpu-2x`, 2 GB, `RUNS_AT_ONCE = "1"`, `VISITORS_AT_ONCE = "3"`, same health check), `scripts/staging.sh`, `scripts/staging.env.example`, `apps/cloud/convex/smoke.ts`, `apps/cloud/test/smoke.test.ts`, `apps/runner/test/smoke.ts`
- Modify: `apps/runner/package.json` (`"smoke": "node --env-file=../../.env.staging --import tsx test/smoke.ts"`), `apps/cloud/table.ts` only if `smoke.prepare` must be reachable (it isn't: it runs through `npx convex run`)

**Interfaces:**
- `scripts/staging.env.example` lists names only: `STAGING_HOST` (`staging.climbos.app`), `CONVEX_DEPLOY_KEY` (the staging project's), `STAGING_CLOUD_URL`, `STAGING_RUNNER_URL`, `SMOKE_EMAIL`, `SMOKE_PASSWORD`, `SMOKE_TOTP`. Real values live in `.env.staging` at the repo root (git-ignored by `.env*`).
- `scripts/staging.sh deploy`: refuses with the missing names listed when `.env.staging` lacks one; refuses when the deploy key or any URL contains `dynamic-jellyfish-88` or `climbos-runner.fly.dev`; then `npx convex deploy` in `apps/cloud` with the staging key, `fly deploy -c apps/runner/fly.staging.toml --ha=false`, `vercel deploy` (Preview target) and `vercel alias set <deployment url> $STAGING_HOST`. Prints each step and the final address.
- `scripts/staging.sh prepare-smoke`: runs `npx convex run smoke:prepare` against staging and writes `SMOKE_EMAIL`, `SMOKE_PASSWORD`, `SMOKE_TOTP` into `.env.staging` without printing them.
- `smoke.prepare` (internalMutation, `args: {}`, returns `{ email: string; password: string; totp: string }`): fails with "Only on staging." unless `process.env.CLIMBOS_ENV === "staging"` and `process.env.MAIL === "off"`. Makes (or reuses) team "Smoke test" and user `smoke@staging.invalid` as its Owner, sets a new random password with the same hashing as `auth`, keeps one TOTP secret sealed as `auth.confirmTotp` stores it, and tops the team's credit up to $2 when it is under $1, through the same ledger helper `admin.grant` uses.
- `apps/runner/test/smoke.ts` (Playwright Chromium, headless, 15-minute limit, a progress line every 15 s, exit 1 naming the failed step):
  1. `STAGING_HOST/` answers 200 and `STAGING_RUNNER_URL/health` answers 200; otherwise "Start the staging runner: fly scale count 1 -a climbos-runner-staging".
  2. Signs in with `SMOKE_EMAIL`, `SMOKE_PASSWORD` and a code from `totpAt(SMOKE_TOTP, Math.floor(Date.now() / 30_000))` (imported from `apps/cloud/convex/lib.ts`), using the labels in `apps/web/src/screens/sign-in.tsx`.
  3. Makes two PDFs with `page.pdf()` from inline HTML: a two-page made-up newsletter, and customer notes (three made-up reviews, one containing `ann@example.com`).
  4. New test → Page → title "Smoke test <ISO date>" → drops the newsletter PDF → Quick check → Start; waits up to 10 minutes for the report; checks the tabs Overview, Findings, Readers and Checks exist and at least one reader has answers.
  5. People page → Create people → From your customers → drops the notes PDF → 3 people → Create; waits up to 3 minutes; checks the new group has 3 people and its "based on" line has no `@`.
  6. Deletes that group, prints the total time and "Smoke test passed".

- [ ] **Step 1: Write the failing tests** in `apps/cloud/test/smoke.test.ts` (patterns of `outcomes.test.ts`): `prepare` fails with "Only on staging." when `CLIMBOS_ENV` is unset, and when `MAIL` isn't `off`; with both set it returns an email, a password and a TOTP secret, and `auth` accepts that password and a code from `totpAt`; a second call returns the same `totp`, a different `password`, and makes no second team or user; credit is $2 after the first call and still $2 after the second.
- [ ] **Step 2:** Run `npx vitest run test/smoke.test.ts` in `apps/cloud`. Expected: FAIL, module missing.
- [ ] **Step 3:** Implement `smoke.ts`, the toml, both scripts and `test/smoke.ts`.
- [ ] **Step 4:** Run the cloud suite, `zsh -n scripts/staging.sh` (a zsh script, like `release.sh`), and `scripts/staging.sh deploy` with no `.env.staging`. Expected: tests pass; no syntax error; the script stops and lists every missing name.
- [ ] **Step 5:** Commit "Staging: deploy script, smoke account and smoke test, ready for the owner's projects".
- [ ] **Step 6: Ask the owner** to approve, then create (or let the agent create): the Convex project `climbos-staging` (env: `CLIMBOS_ENV=staging`, `MAIL=off`, new `SEAL_KEY`, `WEB_SECRET`, `RUNNER_SECRET`, `RENDER_SECRET`, `SITE_URL=https://staging.climbos.app`, `STAFF_EMAILS` = the owner's address); the Fly app `climbos-runner-staging` (about $15 a month while a machine runs; `fly scale count 0` between smoke runs); Vercel Preview env vars `CLOUD_URL`, `WEB_SECRET`, `RUNNER_URL`, `RENDER_SECRET`, `SITE_URL` for the staging names; the domain `staging.climbos.app` on the Vercel project; the Anthropic key saved in staging's Admin with a $5 month limit. Then `scripts/staging.sh deploy`, `scripts/staging.sh prepare-smoke`, `pnpm --filter @climbos/runner smoke`. Expected: "Smoke test passed".

### Task 4: Proof on every finding

**Files:**
- Create: `packages/engine/src/settle.ts`, `packages/engine/src/settle.test.ts`
- Modify: `packages/engine/src/run.ts` (`report()`), `packages/engine/src/prompts.ts` (`ENGINE_VERSION = 3`), `packages/engine/src/index.ts` (export settle), `packages/engine/src/kinds/speaks.test.ts` (one RunEngine case)

**Interfaces:**
- Produces:
  - `hasProof(run: Run, f: Finding): boolean`: some `f.evidence` entry points at an existing step whose `act.comment.trim()` and `screenshot` are both non-empty.
  - `needsProof(run: Run, a: Analysis): Analysis`: findings without proof move to `unsure` with `shownWhy: "No quote and screen back this up."`, numbered after any existing unsure (`U2`, `U3`…); kept findings are renumbered `F1…` in their order.
  - `settle(run: Run, a: Analysis): Analysis`: for now `needsProof`; Task 6 adds severity.
  - `RunEngine.report()` sets `run.analysis = settle(run, run.analysis)` after the second look (and after `analyse` when there is no second look), before problem ids are given.

- [ ] **Step 1: Write the failing tests** in `settle.test.ts`, on copies of the `shared/examples.json` run:
  - a finding whose only evidence step has `act.comment` `""` moves to `unsure` with that `shownWhy`
  - a finding with no evidence moves; a finding whose step has `screenshot: ""` moves
  - a finding with one good and one bad evidence entry stays
  - with an existing `U1`, moved findings become `U2`, `U3`; kept findings are `F1…Fn` in the same order
  - when every finding lacks proof, `findings` is `[]`, `unsure` holds them all, and `scorecard(run)` is the same before and after
  - in `speaks.test.ts` ("a run follows its kind"): a played run whose report draft has a finding without evidence ends with it under `analysis.unsure`, and `run.engine.version === 3`
- [ ] **Step 2:** Run `npx vitest run src/settle.test.ts src/kinds` in `packages/engine`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the engine suite. Expected: PASS, including "website prompts are unchanged" and "the analyst gets the same requests".
- [ ] **Step 5:** Commit "Reports: a finding needs a quote and a screen, or it moves to Check with people".

### Task 5: People who act out of character

**Files:**
- Create: `packages/engine/src/character.ts`, `packages/engine/src/character.test.ts`, `apps/web/src/screens/character-tag.tsx`, `apps/web/src/screens/character-tag.test.tsx`
- Modify: `packages/engine/src/analyst.ts` (`transcript`, `analyse`), `packages/engine/src/index.ts`, `apps/web/src/screens/report.tsx` (`Replay`: the tag beside the visitor's name in the list and the header)

**Interfaces:**
- Produces:
  - `type OutOfCharacter = { visit: string; why: string }`
  - `outOfCharacter(run: Run): OutOfCharacter[]` over `completed(run)`, `n = v.steps.length`, first matching rule only:
    1. `patience >= 75`, left `ran_out_of_patience` or `bored`, `n <= 2`: "Very patient, but left after {n} screens."
    2. `frustrationTolerance >= 75`, left `frustrated`, `n <= 3`: "Hard to frustrate, but left frustrated after {n} screens."
    3. `techSkill >= 80`, left `confused`, no step with `nothingHappened`: "Very good with technology, but left confused without a failed click."
    4. `priceSensitivity <= 20`, left `too_expensive`: "Doesn't mind prices, but left over the price."
    5. `trustThreshold <= 20`, left `lost_trust`: "Trusts easily, but left over trust."
  - `weightOf(run: Run): Map<string, number>`: 0.5 for flagged visits, 1 for the rest (Task 6 uses it).
  - `transcript(v: Visit, note?: string)`: with a note, one more line after `left:`: `  note: acted out of character (${note}) Trust this visit less.`; without one, the text is unchanged. `analyse` passes each flagged visit's `why`.
  - `CharacterTag({ why }: { why: string })`: a Tag "Out of character" (neutral tone) with a tooltip holding `why`.

- [ ] **Step 1: Write the failing tests:** each rule flags a visit built for it, with its exact sentence; a patient person who left `satisfied` after one screen isn't flagged; `outOfCharacter(examplesRun)` is `[]` (so the recorded analyst request stays valid; if a rule trips on it, tighten the rule, never re-record the fixture); the analyst request for a run with one flagged visit has the recorded website system text and its user text contains "acted out of character"; `weightOf` gives 0.5 and 1; `CharacterTag` renders "Out of character" and the reason.
- [ ] **Step 2:** Run engine and web tests for these files. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Engine and web suites pass; `promptsMark()` unchanged.
- [ ] **Step 5:** Commit "Reports: flag people who acted out of character and trust their visits less".

### Task 6: Severity from what happened

**Files:**
- Modify: `packages/engine/src/types.ts` (`Finding.measured?: { hit: number; stopped: number; writer: Severity }`), `packages/engine/src/settle.ts`, `packages/engine/src/insight.ts` (`why`), `packages/engine/src/settle.test.ts`

**Interfaces:**
- Consumes: `weightOf` (Task 5), `settle` (Task 4).
- Produces:
  - `stopped(run: Run, v: Visit): boolean`: `isFriction(v.leaveReason)`, or `v.interview?.task_outcome === "gave_up"`, or `run.setup.goal` is set and `v.reachedAt === undefined`.
  - `measuredSeverity(run: Run, f: Finding, weight = weightOf(run)): { severity: Severity; hit: number; stopped: number }` with `n` finished visits, `h` the summed weight of visits in `f.visitors`, `s` the summed weight of those that `stopped`: critical when `s >= max(1, 0.2n)`; high when `s > 0` or `h >= 0.4n`; medium when `h >= max(2, 0.15n)`; low otherwise. The writer's severity may raise the result by one step and never lowers it. `hit` and `stopped` are visit counts (not weights).
  - `settle` sets `severity` and `measured` on every kept finding, sorts by severity then number of visitors (the order `clean` uses) and renumbers `F1…`.
  - `why()`: when `f.measured` exists, one more point: "Severity comes from what happened: {hit} hit it and {stopped} couldn't go on." plus " The report's writer rated it {severity title}." when `writer` differs. Without `measured`, the text is exactly today's.

- [ ] **Step 1: Write the failing tests** (10 finished visits unless said):
  - 3 hit, 2 of them left `frustrated` → critical, `{ hit: 3, stopped: 2 }`
  - 5 hit, none stopped → high; 2 hit, none stopped, writer low → medium
  - 1 hit, none stopped, writer critical → medium (low raised one step); writer low and measured high → high
  - 2 hit and stopped, both out of character → high (s = 1)
  - 3 finished (a quick check), 1 hit and stopped → critical
  - a goal test: a hit visitor with no `reachedAt` counts as stopped
  - after `settle`, findings are critical first and numbered `F1…`
  - Review focus 1: before changing `why()`, record in the test the literal `why(run, f)` output for every finding of the examples run and the sha256 of the engine's report HTML for that run; both are the same after the change.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement.
- [ ] **Step 4:** Engine and web suites pass (`report.tsx`'s `Why` uses the engine's `why`).
- [ ] **Step 5:** Commit "Reports: severity comes from how many hit a problem and whether it stopped them".

### Task 7: "Was this useful?" on every finding

**Files:**
- Modify: `apps/cloud/convex/schema.ts` (table `findingVotes`), `apps/cloud/convex/teams.ts` (`eraseRun` deletes them), `apps/cloud/table.ts` (`votes.set`, `votes.mine` for web), `apps/web/src/server/actions.ts` (`direct` list), `apps/web/src/ui/icons.ts` (`thumbs-up`, `thumbs-down` from Font Awesome Pro 7 Sharp Regular, the pack the other icons come from; if the paths aren't at hand, ask the owner rather than use another set), `apps/web/src/screens/report.tsx` (`FindingCard` header row, beside `CommentButton`; each `Unsure` item), `apps/web/src/screens/study.tsx` (merged findings vote on their first audience's finding)
- Create: `apps/cloud/convex/votes.ts`, `apps/cloud/test/votes.test.ts`, `apps/web/src/screens/useful-vote.tsx`, `apps/web/src/screens/useful-vote.test.tsx`

**Interfaces:**
- Produces:
  - table `findingVotes: { team: Id<"teams">; run: Id<"runs">; finding: string /* "F1" or "U1" */; area: string; useful: boolean; by: Id<"users">; at: number }`, indexes `by_run: ["run", "by", "finding"]` and `by_team: ["team", "at"]`
  - `votes.set({ token, team, uuid, finding, useful: boolean | null }) => null`: anyone in the team, Viewers too; `null` removes the vote; one row per person and finding; `area` read from the stored finding; fails "not_found" for a finding id the report doesn't have, or a deleted report
  - `votes.mine({ token, team, uuid }) => Record<string, boolean>`
  - `nextVote(current: boolean | undefined, pressed: boolean): boolean | null` (pressing the same thumb again clears it)
  - `UsefulVote({ uuid, finding }: { uuid: string; finding: string })`: two ghost icon buttons, "Useful" and "Not useful", `aria-pressed`, optimistic, a one-line error on failure. Not on shared pages or exports.

- [ ] **Step 1: Write the failing tests:** a Viewer and a Member can vote; voting twice keeps one row with the latest value; `useful: null` removes it; an unknown finding id and a deleted report fail "not_found"; another team's token can't vote; `mine` returns only the caller's votes; erasing the report removes its votes; `nextVote(true, true) === null`, `nextVote(undefined, false) === false`, `nextVote(true, false) === false`.
- [ ] **Step 2:** Run cloud and web tests; FAIL. **Step 3:** Implement.
- [ ] **Step 4:** Suites pass; `pnpm -r --if-present typecheck` clean.
- [ ] **Step 5:** Check in the local preview (`.claude/launch.json` "climbos-preview", harness on 127.0.0.1:3299): vote on a finding, reload, the vote is kept; screenshot for the owner.
- [ ] **Step 6:** Commit "Reports: Was this useful? on every finding".

### Task 8: The report writer hears what the team found useful

**Files:**
- Modify: `apps/cloud/convex/votes.ts` (`leaningsOf`), `apps/cloud/convex/runs.ts` (`hand` returns `leanings`), `packages/engine/src/types.ts` (`Leaning`), `packages/engine/src/run.ts` (`tools.leanings`), `packages/engine/src/analyst.ts` (`analyse`), `apps/runner/src/worker.ts` (passes `c.leanings`)
- Test: `apps/cloud/test/votes.test.ts`, `packages/engine/src/kinds/speaks.test.ts`, `apps/runner/test/worker.test.ts`

**Interfaces:**
- Consumes: `findingVotes` (Task 7).
- Produces:
  - `type Leaning = { area: FindingArea; useful: number; notUseful: number }`
  - `leaningsOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">): Promise<Leaning[]>`: the newest 500 votes of the team from the last 180 days, grouped by area, areas with fewer than 5 votes left out, most votes first, at most 9
  - `hand()` result gains `leanings: Leaning[]` (the cloud runner and the Mac helper both get it)
  - `RunEngine` tools gain `leanings?: Leaning[]`; `report()` passes them on
  - `Analyst.analyse(run, site, audit, previous?, leanings: Leaning[] = [])`: when non-empty, the user text gets after EARLIER PROBLEMS:
    ```
    WHAT THIS TEAM FOUND USEFUL IN EARLIER REPORTS
    - navigation: 14 useful, 3 not useful
    Use this only to choose wording and order among findings of similar weight. Keep every serious problem.
    ```

- [ ] **Step 1: Write the failing tests:** 4 votes in an area give no leaning, 5 do; votes older than 180 days and another team's votes are ignored; each leaning's keys are exactly `area`, `notUseful`, `useful`; `runs.claim` returns `leanings`; `analyse` with `[]` asks exactly `recorded.analyse`; with one leaning its system text is unchanged and its user text has the block; a worker test whose fake claim carries a leaning sends an analyst request containing "WHAT THIS TEAM FOUND USEFUL".
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** Cloud, engine and runner suites pass.
- [ ] **Step 5:** Commit "Reports: the writer is told which kinds of finding the team found useful".

### Task 9: The group spread card before a test starts

**Files:**
- Modify: `packages/engine/src/spread.ts` (`testPeople`, `groupSpread`), `apps/web/src/server/tests.ts` (`prepare` uses `testPeople`), `apps/web/src/screens/new-test.tsx` (the card under the people choice, for the people the test will use; one card for all picked audiences together, subtitle "Across N audiences")
- Create: `packages/engine/src/group-spread.test.ts`, `apps/web/src/screens/spread-card.tsx`, `apps/web/src/screens/spread-card.test.tsx`

**Interfaces:**
- Produces:
  - `testPeople(all: Persona[], count: number, quick: boolean): Persona[]` (`quickPeople(all)` when quick, otherwise `all.slice(0, count)`)
  - `type Part = { name: string; count: number }`; `type GroupSpread = { total: number; ages: Part[]; countries: Part[]; devices: Part[]; skill: Part[]; lopsided: string[] }`
  - `groupSpread(people: Persona[], devices: Devices): GroupSpread`: ages by `ageBand`, countries the top 4 plus "Other countries", devices by the test's `devices` setting (a mixed test uses each person's own), skill by `skillBand`; with 5 or more people, any part holding 70% or more adds one line such as "8 of 10 are 60+.", "9 of 10 are on phones.", "All 10 live in Germany." or "8 of 10 have low technology skill."
  - `SpreadCard({ people, devices, audiences }: { people: Persona[]; devices: Devices; audiences?: number })`: four rows of thin bars with counts in Inter tabular figures, lopsided lines as an amber note. No gender, no income.

- [ ] **Step 1: Write the failing tests:** `testPeople` matches what `prepare` chose before (quick and full); 10 people with 8 aged 60+ give the "8 of 10 are 60+." line; 4 people give no lopsided lines; 6 countries show 4 plus "Other countries"; a desktop-only test counts everyone as desktop; `JSON.stringify(groupSpread(...))` contains neither the key `gender` nor `income` nor any person's gender value; the card renders the four row titles Ages, Countries, Devices, Skill.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** Engine and web suites pass.
- [ ] **Step 5:** Check in the local preview on web and in the Mac window width (1180 px): the card sits centred under the people choice, no wrapping subtitle. Screenshot.
- [ ] **Step 6:** Commit "New test: see the group's spread before it starts".

### Task 10: "People" instead of "Visitors"

**Files:**
- Modify: `apps/web/src/screens/shell.tsx` (the nav row; export `NAV` as the list of rows so it can be tested), `apps/web/src/app/(app)/app/visitors/page.tsx` (`metadata.title` "People"), `apps/web/src/screens/visitors.tsx` (title "People"; "Create people"; "Add a person"; select label "Group"; "Search people"; "No one matches “…”"; "Viewers can see people but can’t create or change them."; sheet titles "Add a person", "Create people", "New group"; "Start empty" note "Add people yourself, or with Create people later."; "See people"), `apps/web/src/screens/spending.tsx` (`TYPE_NAME.visitors` "People"), `apps/web/src/server/tests.ts` ("Add some on the People page.")
- Create: `apps/web/src/screens/people-words.test.tsx`

Kept as they are, and why: the route `/app/visitors` (links in emails, the assistant and the Mac app keep working); report tabs and report text ("Visitors" for websites, "Readers" for pages); `Settings > Visitors at once` and New test's "Number of visitors" (they describe a test); the public site, docs and API field names; the Mac app's Report menu.

- [ ] **Step 1: Write the failing tests:** `NAV` has a row for `/app/visitors` titled "People"; the people page header renders "People"; the existing `report-words.test.tsx` cases for a website report still show the "Visitors" tab (unchanged file).
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement.
- [ ] **Step 4:** Web suite passes; `git diff --stat` lists no file under `packages/engine`, `apps/web/src/app/(site)`, `server/report.ts` or `server/study-html.ts`.
- [ ] **Step 5:** Commit "People instead of Visitors in the navigation and on the people pages".

### Task 11: Faster lists

**Files:**
- Modify: `apps/cloud/convex/schema.ts` (`runs.title?: string`; `outcomes.pair?: string`), `apps/cloud/convex/runs.ts` (`startRuns` stores `title` from the body once; `summary` uses `r.title ?? null`; new `titles` migration), `apps/cloud/convex/projects.ts` (line 50: `title: r.title ?? null`), `apps/cloud/convex/outcomes.ts` (`add` stores `pair`; `score` reads `o.pair` and only gets the run when it's missing; new `pairs` migration)
- Create: `apps/cloud/test/lists.test.ts`

**Interfaces:**
- Produces:
  - `runs.titles({ cursor: string | null; size?: number })` (internalMutation, `size` 25 by default because run bodies are large): patches runs that have `subject` and no `title` with `subjectTitle(r)`; a body that doesn't parse leaves the row as it is; schedules the next page until done. Run on deploy: `npx convex run runs:titles '{"cursor":null}' --prod`.
  - `outcomes.pairs({ cursor: string | null; size?: number })` (internalMutation, `size` 100): fills `pair` on outcomes from their run. Run on deploy: `npx convex run outcomes:pairs '{"cursor":null}' --prod`.
  - `subjectTitle` is used only by `startRuns` and `titles`.

- [ ] **Step 1: Write the failing tests:** a new Page test's row has `title`; after its body is patched to `"not json"`, `runs.list` still shows the title (the list no longer reads the body); `titles` with `size: 1` over three old page runs (one with a broken body) and one website run gives titles to two, leaves the broken one and the website run without, and finishes (`t.finishAllScheduledFunctions`); a new winner outcome stores `pair`; `outcomes.score` gives the same result as before on the existing outcomes fixtures, before and after `pairs` runs.
- [ ] **Step 2:** Run `npx vitest run test/lists.test.ts test/outcomes.test.ts` in `apps/cloud`; FAIL. **Step 3:** Implement.
- [ ] **Step 4:** Cloud suite passes; typecheck clean.
- [ ] **Step 5:** Commit "Faster lists: a test's title in its own field, and a slimmer how-right-were-we score".

### Task 12: Mac app comforts

**Files:**
- Modify: `apps/mac/App/ClimbOSApp.swift` (`CommandMenu("Go")`: Back ⌘[, Forward ⌘], disabled when there's nowhere to go; `MainView` gets `.background(WindowFrame(name: "climbOS main window"))`), `apps/mac/App/Shell.swift` (`canGoBack`, `canGoForward` kept up to date by observing the web view; `back()`, `forward()`; `info` gains `"goMenu": true`), `apps/mac/AppTests/AppTests.swift`, `apps/mac/CHANGELOG.md` (the version not yet released)
- Create: `apps/mac/App/WindowFrame.swift`
- Modify: `apps/web/src/lib/mac.ts` (`info` answer gains `goMenu?: boolean`), `apps/web/src/screens/mac-nav.tsx` (binds ⌘[ ⌘] only when `wantsKeys(info)`), `apps/web/src/screens/shell.tsx` (aside width from the hook, `SidebarResizer` on its right edge)
- Create: `apps/web/src/lib/sidebar-width.ts`, `apps/web/src/lib/sidebar-width.test.ts`, `apps/web/src/screens/sidebar-resizer.tsx`, `apps/web/src/screens/mac-nav.test.ts`

**Interfaces:**
- Produces:
  - Swift: `struct WindowFrame: NSViewRepresentable` that, once the view has a window, calls `setFrameAutosaveName(name)` and then puts the window back with `WindowFrame.fitted`; `static func fitted(_ saved: NSRect, screens: [NSRect], usual: NSSize) -> NSRect` returns `saved` when it overlaps a screen's visible frame by at least 100×100 points, otherwise a rect of `usual` size (1180×780) centred on the first screen.
  - Web: `wantsKeys(info: { goMenu?: boolean } | null | undefined): boolean` (`true` unless `goMenu === true`, so older Mac apps keep their shortcuts); `SIDEBAR = { min: 200, max: 360, usual: 240 }`; `readWidth(stored: string | null): number`; `clampWidth(px: number): number`; `useSidebarWidth(): [number, (px: number) => void]` storing `climbos.sidebarWidth` in `localStorage`; `SidebarResizer({ width, onChange })` with `role="separator"`, `aria-orientation="vertical"`, `aria-valuemin/max/now`, pointer drag, ←/→ by 16 px, double-click back to 240.

- [ ] **Step 1: Write the failing tests:** Swift `@Test func aSavedFrameOnAMissingDisplayComesBackToTheMainScreen()` (saved at x 4000 with screens `[0,0,1512,982]` gives a 1180×780 rect centred there; a saved frame on screen comes back unchanged; one overlapping by 50×50 points counts as off screen); web: `readWidth(null) === 240`, `readWidth("999") === 360`, `readWidth("abc") === 240`, `readWidth("150") === 200`; `wantsKeys(null) === true`, `wantsKeys({ goMenu: true }) === false`.
- [ ] **Step 2:** Run `apps/mac/Scripts/xc.sh test` and the web tests; FAIL.
- [ ] **Step 3:** Implement. Run `xcodegen generate` (`xc.sh` does it) so the new Swift file is in the project.
- [ ] **Step 4:** Both suites pass.
- [ ] **Step 5:** Try it in a development build on the local servers (`apps/mac/README.md`): Go > Back and Forward follow the history and grey out at the ends; ⌘[ goes back once, not twice; resize the window and the sidebar, quit, open again: both are as left. Screenshot for the owner.
- [ ] **Step 6:** Add to the unreleased section of `apps/mac/CHANGELOG.md`: "Back and Forward are in the Go menu, with ⌘[ and ⌘].", "climbOS remembers the window's size and the sidebar's width." Don't bump the version (that happens at release).
- [ ] **Step 7:** Commit "Mac: Go menu with Back and Forward, and the window and sidebar keep their size".

### Task 13: Hand-off

- [ ] **Step 1:** Run `pnpm check`. Expected: every step ✓.
- [ ] **Step 2:** Update `HANDOFF.md`: Current state (what phase 1.5 added, what waits for the owner's accounts); Working on it (`pnpm check` before every release and before pushing `main`; `scripts/staging.sh deploy`, `prepare-smoke`, `pnpm --filter @climbos/runner smoke`); Next steps (owner OKs from Tasks 2 and 3; on the next production deploy run `runs:titles` and `outcomes:pairs`; phase 2 plan); Change log. Commit "Test types phase 1.5: hand-off".
- [ ] **Step 3:** Ask the owner before deploying (Convex first, then Fly runner, then Vercel) and before any Mac release.

> Controller note: the Font Awesome Pro metadata with sharp regular paths is at "/Users/faisalislam/Library/CloudStorage/Dropbox/Font Collection/Font Awesome/Font Awesome 7/fontawesome-pro-plus_v7.3.0_desktop 2/metadata/icon-families.json" (icons go into apps/web/src/ui/icons.ts as [viewBox, path]).
