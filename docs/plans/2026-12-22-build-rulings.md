# Decisions made during the test-types build (phases 1, 1.5, 2 and 3)

While phases 1, 1.5 and 2 were built without stopping, I made these calls myself instead of asking. Each line says what I decided, why, and what it costs if it was wrong. The small issues left open are listed after the rulings. The lines are copied from the build logs as written. Tell me any ruling you want changed and I'll redo that part.

## 2026-12-21-test-types-1-foundation

### Rulings

- Ruling: Task 2 also updates the runner's call to the auditor (worker.ts passes the setup; website path reads setup.url) — keeps typecheck green between tasks — cost if wrong: one extra small edit later.
- Ruling: execution order 1, 2, 3, 5, 4, 6, 7, 8, 9, 10, 11, 12, 13 — Task 4 needs Task 5's runs.asset — cost if wrong: none.
- Ruling: Task 2 records website-request.json from the unmodified engine before any edit — the guard is meaningless otherwise — cost if wrong: a false pass.
- Ruling: Task 9 migration moves every team on Haiku for `people` to Opus once — owner asked for Opus; Haiku was the default and nobody is known to have chosen it — cost if wrong: an admin sets it back in one click.
- Ruling: Kind.wants added in Task 8 with `[]` for website and page — cost if wrong: none.
- Ruling: leftover "website/site" wording in non-website runs (person()/thinking(), act and interview tool descriptions, analyst user text "home page") moves into Task 8, which already edits person(): Task 8 makes these kind-aware with website text unchanged and promptsMark unchanged — keeps Task 2 minimal as ruled — cost if wrong: page runs read slightly website-ish until Task 8.
- Ruling: T2 Important #1 (person()/thinking(), act/interview tool descriptions, page.study "site" leftovers) is done in Task 8 with website output unchanged — ledger ruling above — cost if wrong: none, Task 8 tests pin it.
- Ruling: Task 8 also makes promptsMark reflect a non-website kind's words (website mark unchanged), drops the `kind = website` default in Analyst.profile/situations, and fixes "The reader owns the page" and "Opening the site" for non-website kinds (T2 minors 1, 3, 5).
- Ruling: SceneFile gets `from?: string`; runner passes PDF pages with `from` and images under own names; scene walks subject.files in order — spec Goal says "uploaded PDF or image" — cost if wrong: small rework in Task 4.
- Ruling: runAssets join table replaces assets.run; eraseRun deletes an asset only when no other run references it; runs.create refuses >10 assets — spec privacy + pair correctness — cost if wrong: small schema change, nothing deployed.
- Ruling: Kind.shows(mime) in engine; runner uses it; text/plain link body folds into subject.text; others refused — one shared rule, no drift — cost if wrong: small.
- Ruling: the 6 built-in habits mentioning websites stay unchanged — rewording changes the website promptsMark — cost if wrong: page readers occasionally see "websites" in their own habit line.
- Ruling: sameness weights 45/35/20 (scales/intent/wording), flag below 50 — reviewer's analysis of realistic outputs — cost if wrong: retune numbers.
- Ruling: curly apostrophe kept (house style); pair = same people by construction, no extra check.
- Ruling: gate Page-on-Mac on an `info.pages === true` capability, not a version; fail closed — the 1.7.1 DMG from `fixes` lacks the helper — cost if wrong: Page tests can't run on Mac until the next Mac release (they still run in the cloud).
- Ruling: carry this small load-bearing fix (plus late-page marking, Start hold, Project page grade mixing) as one follow-up dispatch to the fix-wave implementer, then a scoped check — cost if wrong: one extra review round.
- Ruling: accept eb9d721c without another reviewer seat — small, fail-closed, tested, after two re-review rounds — cost if wrong: a Page retest on Mac refused with a plain message.

### Small issues left open

- Task 3: minor (deferred): 390px width test is weak; phone/desktop output identical (_device unused).
- Task 3: minor (deferred): uploaded image named page-N.png collides with a PDF page path; missing tests for 30-page cap across two PDFs, ordering, src escaping; "aren't shown" note at page end.
- Task 5: minor (deferred): sweep 500/day without reschedule; no per-team cap on unlinked uploads (rate limit); subjectType swallows non-string types.
- Task 5: minor (deferred): mime-mismatch refusal untested (convex-test has no contentType).
- Task 4: minor (deferred): slow/huge PDF shows "This file is missing" (wording "couldn't be shown" in scene, Task 3 contract); two PDFs with the same name mix pages; Docker image not built (verify at deploy).
- Task 4: minor (deferred): steady() retries on abort (~15s late stop); within() timers not cleared; LEASED test only reads worker.ts.
- Task 6: minor (deferred): no port restriction on links. Task 7 must use the run's stored host (not hostOf(setup.url)) in report-findings-extra.tsx:22 and report-technical-extra.tsx:22.
- Task 6: minor (deferred): single-address lookup answer when `all` not requested; stand-in subject in prepareAudiences unconfirmed for estimates.
- Task 7: minor (deferred): subjectTitle parses body JSON per row in lists (store a title column later).
- Task 7: minor (deferred): kind "quick" persists after flipping back to Website; Problems page Retest sheet says visitors for page problems; projects.tsx replaces draft without stopUploads.
- Task 8: minor (deferred): 6 built-in habits mention websites (kept by ruling); size/network label maps duplicated prompts.ts vs visitors.tsx.
- Task 9: minor (deferred): no returns validator (file convention); default-size reschedule untested.
- Task 11: minor (deferred): all-4s with 40% one intent flags (thin margin); "no/not" stopwords; truncation can cut a quote.
- Task 12: minor (deferred): _generated/api.d.ts hand-edited — regenerate with convex codegen before deploy.
- Task 12: minor (deferred): crowd-out test not a true regression test; Projects tile caveat wraps to ~3 lines.
- Task 10: minor (deferred): clip() regex quadratic on long whitespace runs (~1 s on 60k); `www.` repeat 237 ms; notes live up to ~3 h worst case.

## 2026-12-21-test-types-1b-improvements

### Rulings

- Ruling: parallel pairs only where files don't overlap (1‖9 now), each agent commits with `-- <paths>` — cost if wrong: an index race, caught by review.
- Ruling: Tasks 2 and 3 build everything behind env vars/off; nothing is created in the owner's accounts until the owner says yes — cost if wrong: none.
- Ruling: a failed measured check counts as proof (measured evidence is stronger than a quote); Task 6 computes the check before settle and keeps such findings — reviewer flag — cost if wrong: a few audit-only findings stay in the main list.
- Ruling: quick reports show "N more to check with people" when settle moved findings, and the "Check with people" subtitle gets new wording for new reports only (stored reports unchanged) — carried into Task 6.
- Ruling: for non-website kinds, out-of-character rules 1–3 (screen-count and failed-click rules) don't apply; the tag shows only on reports made with ENGINE_VERSION ≥ 3 — carried into Task 6 — cost if wrong: fewer flags on page tests.
- Ruling: quick note becomes "N more need a full test to confirm." (points to something the reader can do); combined-study Replay header uses odd(v, e.run ?? run) — carried into Task 7 — cost if wrong: copy tweak.
- Task 8: complete (commits 1193b28, 9089bea; review approved). Ruling: follow-up 9089bea accepted without another reviewer seat — the task was already approved, the follow-ups were improvements with tests, the no-leanings fixture still matches — cost if wrong: a wording issue in the leanings block, caught by the final review.
- Ruling: final fix wave (75ae104..041fd27) accepted without another reviewer seat — small copy/doc/version changes, engine 184 and web 152 pass, stored-report pins hold — cost if wrong: a wording issue on live reports, fixable next deploy.

### Small issues left open

- Task 9: minor (deferred): empty country renders blank label (use "Unknown"); py-3 inside Pad double padding; Mac 1180px width not separately checked.
- Task 4: minor (deferred): moved findings keep no problem id (same as second-look unsure).
- Task 5: minor (deferred): tag reasons say "screens" for page tests.
- Task 1: minor (deferred): no per-step timeout in check.mjs; no --bail; runner tests flake under load (run check on a quiet Mac); .next-preview entries in tsconfig.
- Task 6: minor (deferred): n=0 guard in measuredSeverity; literal 3 for the engine version gate.
- Task 10: minor (deferred): assistant prompt says "visitor groups".
- Task 7: minor (deferred): useful-vote `mine` override never clears; no rollback test; nested ul in Unsure item; votes.set parses run body per vote; no Replay header tag test.
- Task 12: minor (deferred): stacked doc comments in mac-nav.tsx; a silent (never-answering) old Mac app leaves page shortcuts unbound.
- Task 11: minor (deferred): resume at size 1 carries through the chain (slow but safe).
- Task 8: minor (deferred): no test for the 500-vote cap.
- Task 2: minor (deferred): @sentry/node adds ~38 MB to the runner image and bundles into helper.mjs — check sizes at next deploy.
- Task 3: minor (deferred): failed staging health check leaves the staging runner up; owner note on CLOUD_URL host form (.convex.site vs .convex.cloud).
- Task 2: minor (deferred): clamp exception type to ^\w{1,60}$; ISO-date exemption could keep a 4-2-2 phone; `needs` unvalidated.

## 2026-12-22-test-types-2-email

### Rulings

- Ruling: run lanes in parallel only across different packages (engine ‖ email package), each agent commits `-- <paths>` — cost if wrong: an index race caught by review.
- Ruling: website mark 1b556a5b8b6d6533 and page mark 7136afd0365bde2c pinned throughout.
- Ruling: mime from extension (.eml/.html/.htm/.txt → message/rfc822, text/html, text/plain) at upload (web) and in the runner, and cloud allowlist tolerance for octet-stream .eml → carried into Tasks 10 and 11.
- Ruling: analyst.ts:72/118 and summary.ts "website" wording for non-website kinds → carried into Task 3.
- Task 1: fix round 1/5 (2 addressed; commit 2774462). Ruling: accepted without another reviewer seat — two small, tested changes, all pins pass — cost if wrong: wording, caught by phase final review.
- Ruling: "among 8 other emails" becomes a shared constant exported with the inbox scene (Task 8) and used by inboxFigures; a "Left it unopened" row is added in Task 13 — cost if wrong: copy only.
- Task 6: complete (commits e38858f, 60d22ca). Ruling: follow-up accepted without another reviewer seat — approved task, tested precision fixes — cost if wrong: a check too lenient, visible in reports.
- Ruling (Task 8 requirement): the scene wraps .mail in a scene-owned element the email can't select — `position:relative; overflow:clip; contain:strict` (or contain:paint with explicit size) — proven in WebKit by the reviewer; Task 9's hostile test checks document.elementFromPoint over the inbox bar and reply controls — cost if wrong: an email could overlay inbox chrome.
- Task 7: implementer DONE at 4e8df7f; review dispatched. Ruling: brief's 15 s budget / 5 s per lookup stands over my suggested numbers.
- Task 3: implementer DONE at 34de453; review dispatched. Ruling: apps/web people()/describe() kind argument → Task 11/12 (email start flow).
- Ruling: stored Page reports now render "readers"/"page" wording — accepted (it's the correct wording; Page prompts and mark unchanged; few Page reports exist) — cost if wrong: a wording change on old Page reports.
- Ruling: Task 13 must make the whole report body use the kind's words (figures.ts "of N visitors", "What the site offers", "Left the site", report.ts Visitors sections, insight click-map note, "Ask real people", method()) — website strings unchanged.
- Ruling: apps/web people()/describe() pass the kind (server people.ts, chat-jobs.ts) → Task 12.
- Task 10: implementer DONE at 11ed9fb; review dispatched. Ruling: startRuns refusing non-image/oversize "fetched" files accepted (closes a cap bypass). Ruling: Task 11 uses mimeOf, MOST_FETCHED, FETCHED_MIMES, FETCHED_SIZE from @climbos/cloud/uploads for web upload/refuseFile checks (no file.type trust).
- Ruling: Task 9 (runner/scene) serves fetched pictures only as <img> with the stored image mime and checks magic bytes (png/jpeg/gif/webp) before serving — cost if wrong: SVG/HTML bytes labelled image/png shown in the scene.
- Task 8: implementer DONE at 7451471; review dispatched. Ruling: `.box` uses overflow:auto (scrolls a long email) with contain:strict instead of overflow:clip — a scroll container still clips painting; WebKit elementFromPoint test proves containment — cost if wrong: overlay of inbox chrome (test would catch). Ruling: INBOX_OTHERS lives in engine/inbox.ts, re-exported by scenes (avoids a cycle).
- Task 14: implementer DONE at d5e046a; review dispatched. Ruling: Task 15 must carry Run.confirm through Convex validators and the Swift ClimbOSKit Run decoder (unknown field must not break decoding).
- Ruling: Task 9 resolves relative picture srcs against subject.link before matching fetched `source` (else "Image not shown").
- Ruling: Task 12 passes `macEmails` through apps/web chat-jobs.ts (assistant/chat-app starts) alongside macPages, plus the people()/describe() kind.
- Ruling: three-side subject-line comparisons set one shared `fields.seed` for all sides (same fillers and row position) → Task 12 (or final wave if 12 can't reach cloud runs.create) — cost if wrong: open counts skewed between sides.
- Ruling: Task 9 checks fetched/attached picture pixel dimensions from headers (IHDR/SOF/VP8) and blocks absurd sizes; Task 9 reads From from the stored file (fields.fromAddress may be absent).
- Task 12: implementer DONE at d2e8da5; review dispatched; controller checks UI in preview. Ruling: shared seed for three-side comparisons moves to Task 16 (subjectVersions copies the seed) — verify there.
- Ruling (process): implementers staging part of a shared file must diff against real HEAD first (b0bcc68 silently reverted 81c7541's analyst line; restored in c7e30af).
- Task 12: fix round 1 at b9155c3 (3 addressed); scoped re-review dispatched. Ruling: People page always writes website groups; email wording reaches the engine through the test's own people()/describe() calls (chat-jobs, server) — no draft-driven kind on People page.
- Ruling: groups of people are kind-neutral; per-test email wording reaches the model through situations()/analyst (Task 3) and built-in people's work/media profiles (Task 18). The kind plumbing in people.write/describe and chat-jobs stays for callers that name a type (assistant/API); no People-page UI passes one — "not wired in UI" by design — cost if wrong: groups written on the People page read website-flavoured; rework is one prop on the New test flow.
- Ruling: Task 15 raised the cloud visitor cap 50 → 53 (50 + 3 confirm) — reviewer to check it applies only with confirm.
- Ruling: page.ts uploaded page images keep mime-only serving (ruling 2 covered email pictures; page tests must play as before) — add pictureSize to page images in a later phase's hardening — cost if wrong: a huge uploaded page image uses runner memory (team's own upload).
- Ruling: Task 17 also fixes Task 16's N1 (compare against the preview actually shown; non-empty preview when previewOnly), N2 (subjectOptions flags a split below MIN_LIMIT and the UI says so), N3 (bidi/zero-width chars rejected in wrong() and oneLine), N4 (move CONTROL/same/charCount/splitLimit to a leaf module). Task 17 waits for Task 13 (both edit report.tsx).
- Ruling: Task 17 also makes versus.ts "Pressed a final button" kind-aware (it edits versus.ts sideNames).
- Ruling: Page part picker says "Readers and their steps" — accepted, consistent with the earlier page "readers" ruling.
- Ruling (amends N3): allow U+200C/U+200D (ZWNJ/ZWJ are needed for emoji sequences and Persian/Indic text); keep rejecting U+200B, U+200E, U+200F, U+FEFF and bidi overrides/isolates — cost if wrong: an invisible joiner in a subject line.
- Ruling: Task 20 Step 2 (a real paid test with the owner's own .eml) is skipped — it needs the owner's file and a real Claude spend; checked instead with the fake-runner local preview; the owner can try one after deploy — cost if wrong: first real email run happens in production.
- Ruling: Task 20 Step 4 (ask before deploying) is superseded by the owner's standing instruction to auto-deploy phases 1–7; deploy order Convex → Fly → Vercel → Mac (emails: true).
- Ruling: "Fix and test again" gives each side limit = max(split share, that side's estimate × 1.25); the dialog shows the total before start (the person agrees to the total) — cost if wrong: total may exceed the original test's limit, but only with the person's visible OK.
- Ruling: Mac bridge gains `confirm: true` beside `emails: true`; the web offers Confirm findings on This Mac only when the Mac reports it.

### Small issues left open

- Task 4: minor (deferred): opacity of inherit/var() counts as hidden; styleOf splits inside url(data:…;…).
- Task 2: minor (deferred): pathOf trailing-slash edge; no inboxSummary failed-visit test.
- Task 6: minor (deferred): cold "Re:"/"Fwd:" always fails (no In-Reply-To); address scan only first/last 4000 chars.
- Task 7: minor (deferred, revisit at phase final review): a failed/timed-out SPF include can hide a >10-lookup overflow and show "pass" (say "couldn't fully check" instead); no void-lookup limit; DMARC sp= ignored; DKIM one rejected lookup → notChecked; registrable heuristic misses or.jp/ne.jp.
- Task 5: minor (deferred): <style> inside an HTML comment applies (still scoped); width="100%" → 160px; image-only link with no alt gets "".
- Task 3: minor (deferred): inboxLine step index fallback comment.
- Task 10: minor (deferred, fix in final wave): fetched files allowed on non-email subject types (gate on newsletter/coldEmail); emailVersions should require every side to share side 0's type; no test for cross-team id under `source`.
- Task 8: minor (deferred): IDN link shows punycode host on the link page.
- Task 14: minor (deferred): C visits saved only at end (no live progress); Swift ClimbOSKit Run lacks `confirm` (Task 15/Mac); Finish-now during C situations.
- Task 11: minor (deferred, fix in final wave): one deadline for a link start (pictures get min(25, 30 − elapsed)); cancel response.body / agent.destroy on refusals; dns.Resolver with cancel instead of dns.lookup; pass the HTTP charset of a link into emailOf.
- Task 8: minor (deferred): tighten unsubscribe href pattern to word/path boundaries ("adopt-outdoor"); "Opt out of cookies" link text counts; no header-only unsubscribe button.
- Task 12: minor (deferred): 10 MB .eml parse on main thread with no indicator; Segmented thumb width assumes equal columns.
- Task 18: minor (deferred): pin page mark in built-in-profiles.test.ts too; tidy the gender regex (man\b redundant, would match "human").
- Task 15: minor (deferred): prepare doesn't refuse confirm with who.chat (parity only); an old Mac helper ignores setup.confirm (harmless).
- Task 9: minor (deferred): isEmail checked twice vs kind.inbox; pictures.fixture.ts lives in src/.
- Task 16: minor (deferred): emailOfTest loads the whole asset before TOO_BIG (uploads already capped).
- Task 17: minor (deferred to a later phase): subject-line comparison h1 verdict still comes from grades; pair.tsx title= tooltip (consistent with codebase).
- Task 17: minor (deferred, fix in final wave): clear kept options once a comparison starts (reopen could start an identical second comparison); locked sheet has no escape if navigation stalls.

## 2026-12-22-test-types-3-ads

### Rulings

- Ruling (planner): ad to page = pair with relation adToPage (search ad test, then unchanged website test of the landing page for clickers); cloud-only this phase; nobody clicked → page side fails with a plain message, no credit, no runner.
- Ruling (planner): Claude writes competitor ads/organic results once at start on team credit; built-in bank fallback, always for chat-app tests.
- Ruling (planner): invented competitor domains use ordinary endings (.com); ~80 well-known brands refused; scenes can't reach the network.
- Ruling (planner): one search term per test; 3 headlines + 2 descriptions desktop, 2 + 1 phone, balanced seeded rotation; <3 viewers → "Too few saw it to say"; ad-blockers still see the ad, report says how many block ads; readers called "searchers".
- Ruling (planner): ad vs ad only via Fix and test again; real results compare a team's tests of one type pairwise; agreement from 5 results; no backfill; CTR reuses clickRate; no CPC; "model that agreed best" staff-only in Admin.
- Ruling (planner): panels, prototypes and post templates move to phase 4; no new runtime dependency; fetched files gated to email types (T7); subject-line verdict from opens (T15); mixed-kinds message → "Each version must be the same kind of test."; Spending "Subject lines" → "Subject lines and headlines".
- Ruling (preflight): every proposed ruling F1–F26 in preflight.md is adopted as written and binds the task it names (scenes get adShown from the runner; journey on every claim; reasons() skipped for adToPage; clickers need an interview; free checks before the paid results call; old email pairs fall back to grades; adToPage kept out of winners and baselines; coordinator does preview steps one at a time) — cost if wrong: rework in the named task.
- Owner 2026-12-22: "speed up the development if possible". Ruling (process), within the owner's max-3-agents limit: (1) plan the next phase while this one builds; (2) start the next lane's independent tasks while a finished task is in review, unless they consume the reviewed interface in a way a fix would break; (3) small low-risk tasks that finish together get one combined review; security, money and live-data tasks (5, 6, 7, 8, 9, 13, 14, 17) keep their own opus review; (4) minors go to the final fix wave, only Critical/Important trigger a fix round; (5) per-task tests are the touched files' suites, full runner suite and pnpm check only once before deploy — cost if wrong: a cross-task break is found at the final review instead of earlier.
- Ruling: Kind gains optional `closing?(subject)` and `place`; the brief's leaking wording is overridden, because a searcher who knows the ad is tested makes the click count worthless. Cost if wrong: closing questions read slightly differently from the plan.
- Ruling: capitals warns on unknown acronyms and fails only for three or more capital words in a row or a whole headline of ordinary words in capitals, instead of growing a list forever (still add the named acronyms). Cost if wrong: one shouted word only gets a warning.
- Ruling: "miracle"/"cure" match claim phrases only. All minors in that review are taken too (accent folding, "may not allow" wording, landingText gate, no action-word warning for ads that aren't in English).
- Ruling: the page side of an ad-to-page pair is left out of "website" agreement and winners (its people are only the clickers, so its rate isn't comparable). Goes into Task 17's fix round, or the final wave if the review is clean. Cost if wrong: those real numbers show on the test but don't count.
- Ruling: 3 and 4-sided winners now counting is accepted (the brief asks for it); mention it to the owner at deploy.
- Ruling: Shown gains `position`; the ad's place varies per person instead of per test. Cost if wrong: a click count can't be read as "when shown first".
- Ruling: the results-page call's cap goes from 2,000 to 4,000 tokens, because a cut-off answer is paid for and thrown away. Cost if wrong: about twice the ceiling on one small call. Done by Task 8's fix round, or the final wave.
- Ruling: minor (3) is taken: skip a comparison whose winner isn't among the sides. Cost if wrong: an existing score moves slightly; tell the owner at deploy.
- Ruling: a bad row in a written page is removed or swapped, never a reason to discard the paid page unless fewer than 6 results are left. Cost if wrong: a page with 6 or 7 results instead of 8.
- Ruling: never pay for the results call before a landing-page refusal is ruled out, even if the start takes longer.
- Ruling (proposed, reviewer confirms the shape): people who never noticed the ad must not lower its grade. The searchAd interview gains an optional "noticed" answer; those who didn't are counted and shown, and left out of clarity and trust. Cost if wrong: grades rest on fewer people.
- Ruling: no gender or income word filter on written results pages. The owner's rule is about the person in a prompt, not product wording on a page, and real tested sites show such words. Cost if wrong: a rival's result may say "women's shoes".
- Ruling: landing pages answering 401/403/429 are "not opened", not "failed". Cost if wrong: a page truly behind a login isn't flagged.
- Ruling: signals.acted for ads keeps counting everyone who finished, because a real rate also includes people who missed the ad. Cost if wrong: agreement for ads leans on noticing.
- Ruling: in Admin, a model is marked as agreeing best only with at least 5 pairs; otherwise show its count without the mark. Goes into Task 18's fix round or the final wave.
- Ruling: a shared landing-page report that came from an ad must say its visitors came from the ad; the browser tab says the journey's name. Both go to Task 15.
- Ruling: "too close to call" under 3 people or under a fifth of them is accepted; honest for small groups. Cost if wrong: some comparisons end without a winner.
- Ruling: the deploy-order guard (runs.claim takes the kinds a runner plays; a runner that sends none gets website, page, newsletter, coldEmail and searchAd) goes into phase 4 before its deploy. Phase 3 is safe by order: every Fly machine on the new release before Vercel.

### Small issues left open

The final fix wave took most of these; what was done is in the change log of HANDOFF.md.

- Task 7: minor (deferred, final fix wave), runs.ts: (1) :422 held pages can fill claim's oldest-100 window while ads are paused → read past them in bounded steps, test 100 held + 1 ordinary; (2) :191 the 20-waiting refusal misleads when the waiters are held pages; (3) :430 end pages whose ad failed/stopped/deleted before the team limit check; (4) :449 partly played page side ends interrupted with no reason; (5) :426 page lost four times ends with no sentence; (6) :458 previousReport reads 100 bodies for nothing on a page side; (7) tests for the limit check order and Finish now on a held page.
- Task 17: minor (deferred, final wave), outcomes.ts: (1) :125,136 deleted tests keep counting for 30 days → mark outcomes on delete, unmark on restore, skip in counted, don't load runs; (2) :154 models minimum counts rates not runs and can return pairs 0; (3) :99 a deleted or ungraded winner counts as a disagreement; (4) :95 score loads whole bodies, may pass the read limit; (5) :71 forRun counts deleted sides; (6) :136 comment on take(400).
- Task 5: minor (deferred, final wave): strip a closing ?!. from the term as a label and skip related searches when the term is a question; the bank is English only, so Task 11 or 9 says so when the ad isn't in English and the built-in page was used.
- Minor (final wave): study-summary.tsx:11-15 and study-html.ts:26-30 mix "of the 4" with "of all 10" and suggest "Do first" when most missed the ad; tests.ts summaryOf adds a no_grade text for API and MCP; api.ts:40 keeps the "of" numbers; body.ts:32 has no test for logging unsound counts.
- Task 10: minor (deferred): leaving the ad address field fills the shared website address, which shows on the Website form if empty; "Test again" on an ad that had a landing test starts with the switch off.
- Minor (final wave): afterStart keeps the other types' drafts (drop stopUploads there); new-test-email.tsx:92 fills subject and sender even if the type was switched while the .eml was read; the landing note names the menu option as it is called ("climbOS").
- Minor (final wave): runs.release matches a random mark in the row, so a hung start can't free a second one; someone who clicked a sitelink is told so; rewrite-ad's claim list adds "no call-out", "within the hour", "Gas Safe" and "free" in German, French, Spanish, Italian and Dutch; closing the dialog while options are written keeps what was paid for.
- Final review (fable, a595): no Critical; With fixes. The list is final-fixes.md (17 items, one implementer). Left for later as the reviewer lists, except:

## Phase 4: social, panels

- Ruling: photo hashtags: over 30 fails, over 5 only warns ("Fewer usually works better, and some accounts may be limited to 5"), since sources disagree. Cost if wrong: one mild warning. Goes to Task 3.
- Ruling for Task 5: the feed also shows at least two made-up sponsored posts from other businesses, as rich as the tested one, or a lone "Sponsored" post gives itself away. Cost if wrong: slightly more filler to write.
- Ruling for Task 3: a short post over 280 characters only warns until the limit is confirmed on the network's own page.
- Ruling: page tests are live, and long full-page screenshots and 48 MP photos are ordinary there. Their limit is 30,000 px a side and 64 million pixels, not 8,000 and 40. Social and banner pictures keep the plan's limit. Cost if wrong: more memory per page picture on the runner.
- Ruling: the row says "Opened a message", not "Sent a message", because the scene never sends one. Task 3's agent changes it in passing.
- Ruling: a picture under 600 px warns, and only fails under 200 px, because 600 is climbOS's own line. Goes to Task 3's fix round.
- Ruling: every scene serves a picture under the type its bytes show, never SVG or HTML. This overrides "first bytes are the type it claims". Cost if wrong: a mislabelled picture is shown.
- Ruling: pages cap all pictures together at 128 million pixels. Cost if wrong: a very heavy page loses its last pictures.
- Ruling: memories copied into a later test stay with that test and go when it is deleted. Cost if wrong: one sentence from a deleted test survives in a later one.
- Ruling: deleting a website removes its panel. Own review after this.
- Ruling: "Did something with it" and "Did nothing with it" replace "Stopped on it" and "Scrolled past"; honest about what is known. Cost if wrong: plainer words than the plan's.
- Ruling: made-up posts answer every tap like the tested one. Cost if wrong: more scene pages.
- Ruling: the runner shrinks Page pictures wider than 2,560 px with sharp, instead of refusing or dropping them. Replaces the 128-million start check. Cost if wrong: a very detailed picture loses fine detail nobody sees at page width.
- Ruling: run runs:apart right after the Convex deploy, once claims are checked and a rehearsal on the local backend passed. Cost if wrong: `"back": true` undoes it; it must run before any rollback to older Convex code.
- Ruling: put live alone, ahead of phase 4: a broken live feature, a tested 37-line change. Cost if wrong: revert one commit.
- Ruling: when a page's pictures don't fit at 2,560 px, shrink to 1,920, then 1,440, and only then refuse. Cost if wrong: softer screenshots on very heavy pages.
- Ruling: for ads, posts and banners a returning panel's noticing is left out of the before-and-after figures, with one sentence why. Cost if wrong: one figure fewer.
- Ruling: people who left before the post was on screen are named as such and say nothing about the post; on screen means about 40 px. Cost if wrong: a softer headline on feeds many leave early.
- Ruling: price opinions ("can't afford", "too expensive", "my budget") stay in memories; statements of income go. Cost if wrong: a hint of means in a memory.
- Ruling: the same-people rule decides everywhere for social kinds; older rows keep today's rule.
- Ruling: the hold in runs.ready gets an optional length, longer than the writing can take and released when it ends; writing goes back to 240 s; email rewrites use the same hold and keep their options (live fault: two presses pay twice). Cost if wrong: after a crash a person waits up to 5 minutes to ask again. Fix round 2: abcaa.
- Ruling: projects.tests returns the audience set, so the Compare tab doesn't mix a new panel with an old one (a4bd).
- Ruling: Mac 1.7.4 ships once, with phase 3 and 4 — the changelog already combines them; cost: search ad tests can't play on This Mac until then (the cloud plays them).

## Phase 6: more types, campaigns, watch

- Ruling: phase 6 starts before phase 5 is released. owner asked for speed, the shared files left in phase 5 are browser.ts, reader code and the report writer's screen reader lines. cost if wrong: merges.
- Ruling: separate checkouts per lane instead of one branch for all. avoids staging clashes. cost if wrong: merges.
- Ruling: brand voice's `could_do` and `worst` are asked in the closing message, not on the first screen. a person gets no hint of what is tested before the visit ends. cost if wrong: one mark. a214 changes it in fix round 1.
- Ruling: a sequence that reaches its step limit (56 then, 63 since Task 8's fix round) ends as `time_up`, not lost patience (as in phase 5); Task 8's brief is out of date there.
- Ruling: brand voice's study text says nothing about tone, voice or pieces made by different hands. readers must not know what is compared. cost if wrong: fewer remarks on voice; the closing questions ask for them.
- Ruling: a brand name with a capital only matches with that capital (or all capitals); a lowercase name matches any case. A sentence that starts with an ordinary word like "Go" can still be counted, and the report says so for one-word names. cost if wrong: a miscount of ordinary-word brands.
- Ruling: readers in more.ts keep limits, and return how many were given, so starts can refuse "too many".
- Ruling: sequences and product emails keep two versions at most; three stay for newsletters, cold emails, videos and listings. cost if wrong: one line.
- Ruling: patience running out in the middle of a sequence means that person stops opening the rest, not that the test ends early for lack of steps; they count as "stopped opening", shown in the report - a real reader ignores later emails Cost if wrong: a wording change.
- Ruling: a sequence's cost estimate must follow the steps it can take (Task 9): estimate from days x opened emails, and the spending limit stays the hard stop - the review put a full visit at about $1.68 against $0.25 shown.
- Ruling: a watched site's problems stay out of Problems, digest, count and API; projects show a "Competitor" tag - it isn't the team's site to fix Cost if wrong: one guard to remove.
- Ruling: the tested icon or thumbnail stays the only real picture among drawings (no stock pictures until the owner allows made ones, question 3); the report says under "Opened it" and in the caveat that this makes opening look better than in a real app Cost if wrong: one sentence.
- Ruling: deleting a site turns its watch off - it would keep spending - and ordinary schedules are checked for the same, in a commit of its own (a4bd). Then a3f9: ebef9a0e..HEAD.
- Ruling: deleting a website turns its schedules off; the live dialog says 'Schedules stay', so no hotfix, goes with phase 5 (take e5bea78e).
- Ruling: a failed answer is asked once more with twice the tokens, then that person is left out and the report says so; the test fails only when under half have an answer - one bad answer mustn't lose nine paid ones Cost if wrong: a report on fewer people. Fix round: a214 (Task 6 r1, Task 3 r2). The scrub takes the company's name: Tasks 9 and 10 must pass it.
- Ruling: `.html` emails in a sequence are accepted with a typed subject (Task 10). Task 10: a4bd, same checkout. Task 14: testCost per side; call gate.ready before a sequence stores its pictures.
- Ruling: a Mac test without a chat app pays for its shelf (credit). Release order for phase 6: Convex, Fly (Task 8), then web - never the web first. Task 8's runner must also say `translated` in its kinds.
- Ruling: campaignSteps for 3 emails has 8 rows (the brief's titles add up to 8, not 7).

## Phase 7

- Ruling: a team may use 800 of the 2,500 Google Ads requests a day, counted over a rolling 24 hours, so one team can't use up everyone's. Cost if wrong: one number.
- Ruling: closing the sign-in window on the Mac says nothing; a no, a fault or a missing permission says the same sentence as the browser.
- Ruling: connecting an account again replaces it and never counts against the three allowed. Ended accounts are listed for 30 days without their tokens; removed ones are gone within the hour.
- Ruling: a fetched result replaces the last one of the same measure from the same kind of account. A typed result is never replaced. Any Member may replace a fetched one.
- Ruling: a campaign remembers only where its ad came from, not its emails.
- Ruling: words that also cancel a paid plan count as leaving a newsletter only beside a word for newsletter, email or list.
- Ruling: the Settings tab is called Connections, not Accounts, because it stood beside Account.
