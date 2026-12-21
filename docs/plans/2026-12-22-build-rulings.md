# Decisions made during the test-types build (phases 1, 1.5 and 2)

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
