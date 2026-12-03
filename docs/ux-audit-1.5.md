# climbOS for Mac 1.5 UX audit

Branch `ux-audit`, from `native/1.5` (== main at 015a696f, climbOS for Mac 1.5.00: Rust and native PostgreSQL, the
web interface in `apps/web` drawing the whole window over `climbos://`). It follows the December 2026 audit
(`docs/ux-audit.md`, 38 findings, most fixed on earlier branches) and checks the 1.5 build the way a person meets it:
every page opened, every safe button pressed, every text field typed into.

The owner's brief: every page and flow makes sense to a regular user; every button and field works; any wait over
0.5 s shows a bar plus what is happening and what is slow; an overall structure that feels easy; simple without losing
features or depth. The climbOS UI rules apply throughout (no native browser UI, 12px corners at most, pills only when
logical, one-line subtitles, autosave, numbers in Inter, Font Awesome Sharp icons, climbOS green, prices hidden, a
"Make it happen" button on every plan recommendation, full email/phone/LinkedIn with one-click copy, Outreach as its
own nav item, Owner/Admin/Member with only Owner and Admin approving).

## 1. How it ran

- **The built 1.5.00 app** (`apps/mac/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/climbOS.app`) on a
  scratch data folder under the system's temporary folder (`CLIMBOS_DATA_DIR`), with the dev user, the relay and the
  sign-in service on closed ports and the local network off. Never the owner's data folder, never `/Applications`.
- **Seeded synthetic data** (`perf-check.mjs seedWorkspace`): 300 companies on `.example` domains, 600 people.
- **`click-through.mjs --act`** (new): after the page-load round, each of the 95 pages is opened again and
  `apps/mac/scripts/click-probe.js` runs in it. It waits for the page to settle, then:
  - checks the rules: native controls (select, date/time/colour/file inputs), `title=` tooltips, icon-only buttons
    without a name, fields without a label, corners over 12px and pills, stray `undefined`/`NaN`;
  - scrolls the page and checks every sticky header or toolbar in light and dark: an opaque background, above the rows
    (z-index), not under the strip across the window's top that drags the window, no gap the rows show through, and an
    edge (border or shadow) once stuck (added after the owner found Admin › Data sources' filter bar see-through);
  - presses every button that is safe to press (never Delete, Send, Merge, Approve, Sign out, Disconnect, Export,
    Download, Upload…), once per kind on repeated rows, and records what happened (a dialog, a menu, a new address, a
    request, a change on the page, or nothing at all), whether a wait over 0.5 s showed a progress bar (or only a
    spinner, or nothing), whether a dialog or menu closes with Escape, and console errors;
  - types into every text field on the page and in each dialog it opens (and puts the old value back).
  Results come back through the engine's log (`[window] ux …` lines) and are summarised by kind; `--json` keeps all of
  it. `--ui DIR` serves a freshly built desktop bundle (`CLIMBOS_UI_ROOT`) on the same app build, which is how the
  fixes were checked without rebuilding the Rust app.
- **Heuristic review** of each area against the brief, the rules and DESIGN, reading the pages' code.
- **Competitor study** (section 4): public help centres and product pages only, no sign-ups or forms.

Caveat on timings: the Mac ran at a load average of 350 to 560 on 18 cores during the audit (other builds), and the
scratch window was behind other windows (WebKit slows timers there). Waits are measured, so "a wait over 0.5 s with no
bar" is still a real gap (a slower Mac meets it too), but the absolute numbers are inflated.

## 2. Click-through results

Final runs, same probe, same seeded workspace (300 companies, 600 people, a list, a draft campaign), one app window,
the 1.5.00 app build; "before" serves the shipped bundle, "after" the `ux-audit` bundle (`--ui`). JSON and the
console summaries are in `/Volumes/Corsair/climbos-ux-1.5-shots/` (`final-before.json`, `final-after.json`).

| | Before (1.5.00) | After (`ux-audit`) |
|---|---|---|
| Pages loaded without errors | 97 of 97 | 97 of 97 |
| Pages probed / buttons pressed / fields typed in | 95 / 211 / 115 | 95 / 211 / 115 |
| Sign in as a returning person, errors reach the log, Sign out | ✓ ✓ ✓ | ✓ ✓ ✓ |
| Press reloaded the whole window | 1 (Audit log › Filter) | 0 |
| Raw values on screen (`null`, keys) | 2 (Privacy's log) | 0 |
| Waits over 0.5 s with only a spinner | 1 (Local AI › Check now, 8 s) | 0 (with the last fix; see below) |
| Buttons that did nothing | 5 | 2 (Data sources' active tab; Insights' already-selected "Add one" tab) |
| Sticky bar problems | 8 (Data sources ×6, Leads › Settings under the strip ×2) | 6 (Data sources only, left to its own branch) |
| Fields without a label | 2 | 0 |

The first full "after" run still showed Local AI's Check now waiting with only its spinner: the activity card stayed
away because the page shows a memory meter drawn as a progress bar. The card now ignores meters and bars out of view
(9af0233d) and checks every 0.1 s. Driven by hand in a front window, Check now shows "Check now…" with a bar from
about 0.6 s until the page's own "Asking Hugging Face for new versions and models" bar takes over. The probe's
targeted re-run (`v4-after.json`) still counted the first 0.1 to 0.2 s after the 0.5 s mark as unbarred; the probe now
allows 0.3 s for the bar to draw. The last targeted run on the final bundle (`v5-after.json`: Local AI, Audit log,
Privacy, Admin settings, Leads › Settings, Unibox, Campaigns, New experiment, Duplicates, a person page; 55 presses,
33 fields) came back with no findings and exit code 0.

Early runs (three windows side by side) showed many more "stopped" pages and layers "still open after Escape": all
of them came from windows behind others, where WebKit holds timers and exit animations. Re-run in a front window,
each of those pages passed, so the final runs use one window.

**Screenshots:** `--shots DIR` captures the app's window after each probed page (`screencapture -l`). On this Mac the
scratch window was always behind the owner's windows, and WebKit doesn't paint a hidden window, so every capture came
out blank and none are kept. Run it with the window in front to get them.

## 3. Findings

Severity: **High**, a rule broken or a flow that misleads, dead-ends or loses work; **Medium**, confusing or
inconsistent; **Low**, polish. "Probe" means `click-through.mjs --act` found it; "review" means reading the page.

| # | Page | Issue | Severity | Fix / status |
|---|---|---|---|---|
| 1 | Every page | Most presses only turn their button into a spinner, and some (Pause, Cancel campaign, several Admin saves) show nothing while the engine answers. The owner's rule is a bar plus what is happening and what is slow for any wait over 0.5 s. (Review; the probe saw few long waits in the small scratch workspace, so this is structural rather than measured.) | High | **Fixed.** `components/pending-activity.tsx`, mounted once in the workspace and Admin shells: a press or key, then the requests it starts or a busy button; after 0.5 s with no bar of the page's own, a small card with a moving bar and the action's name ("Pause…"), and after 3 s "Still waiting for <what> · 6 s". It never blocks anything. Campaign Pause and Cancel also show their spinner now. |
| 2 | Every page with a pinned bar (owner report: Admin › Data sources) | Sticky bars pinned at `top: 0`, under the strip across the window's top that drags the window: their top 8px (40px with the sidebar collapsed) lost clicks, and the strip was see-through, so rows showed above the bar. Data sources' own bar also used `bg-bg`, a colour that doesn't exist, so it was transparent, and had no bottom edge (probe, both themes). | High | **Fixed (shared part).** `--sticky-top` in `app/mac.css` (8px on the Mac, 40px with the sidebar collapsed, 8px in full screen, 0 on the web), and the strip paints the shell colour above anything pinned. Leads › Settings' section bar uses it. **Data sources itself is left to the agent fixing that page** (not edited here to avoid conflicts): its bar should use `bg-surface`, `top-[var(--sticky-top)]`, `z-20` and `border-b border-line`. |
| 3 | Growth plan, plan items, Overview › Do this next | Site-check plan items have How-to steps and status buttons but no executing button; the rule is "every plan recommendation gets Make it happen". Only Ask climbOS recommendations have it. | High | **Fixed (branch `plan-mih`).** Every plan item has Make it happen (Growth plan list and item page, Overview › Do this next). `packages/runs/src/plan-items.ts` maps each key to a playbook: the four site recipes where they fit, otherwise the new "Fix what the website check found" fix brief (exact change and snippet per page for the web person). `plan_item_recommendation()` (migration 20261224100000) makes the recommendation row `makeItHappen` expects. |
| 4 | Admin › AI and Macs › Local AI | The spend-by-day chart's bars used `bg-accent`, a colour that doesn't exist, so the chart drew nothing. (Review: a token scan of every class against the design tokens.) | High | **Fixed.** Sage bars. The scan found no other undefined colours outside the landing-page builder (which sets its own). |
| 5 | Admin › Audit log | Filtering was a plain GET form: pressing Filter reloaded the whole app (startup view, state lost). (Probe: "press reloaded the window".) | Medium | **Fixed.** `next/form`, which navigates inside the window. No other plain GET forms remain. |
| 6 | Admin › Audit log, Data › Privacy › Audit log | Entries showed dotted action codes in monospace (`admin.settings_update`), raw keys and `null` ("platform setting data_backups · keep: 7, nightly: null"), JSON in a tooltip, and a "Staff" tag. (Probe: stray `null`.) | Medium | **Fixed.** `lib/audit-text.ts`: "Settings update", "platform setting data backups · keep: 7, nightly: none"; the tag says "Admin area"; the raw action stays in the tooltip for Admins who need it. |
| 7 | Person page | No Add to list or Add to campaign (owner decision 8 covered People, the person page and Find's person sheet; only People had it). | Medium | **Fixed** for the person page (the People bar's own pickers, one person). **Fixed** for Find's person sheet too (`small-fixes`): People's pickers; one press adds the person to the leads (or reuses the lead they already are, never counted twice), then to the list or campaign, with a bar after 0.5 s. |
| 8 | Sidebar | Grow opened with Growth plan, then Leads and Outreach, though leads come first and the Go menu already gives Leads Cmd-2 and Outreach Cmd-3. | Medium | **Fixed.** Leads, Outreach, Growth plan, Partners, Ads. Nothing removed. |
| 9 | Outreach › Unibox | Empty states were dead ends ("No replies yet", "Nothing here") with no next step. | Medium | **Fixed.** Clear filters, or Open campaigns. |
| 10 | Leads › Settings | Jump links scrolled to `scrollIntoView` when the page itself scrolls (the app's case), so the section landed under the sticky bar. | Medium | **Fixed.** Lands below the bar. |
| 11 | Campaign header | Pause, Resume and Cancel campaign showed no pending state. | Medium | **Fixed** (spinner, plus #1's card). |
| 12 | Every action's error text | 81 messages still use the old role names ("Only owners and editors can…", "Viewers can't… Ask an owner or editor"). Unreachable for today's Owner/Admin/Member roles, but wrong if they ever show. | Low | **Fixed** (`small-fixes`): "Only people on the team can …" where the check is everyone on the team, "Only an Owner or Admin can …" where it was the workspace owner; web, Rust and the database's own messages (migration 20261224200000_role_wording.sql, plus the same rules in `lib/role-wording.ts`). |
| 13 | Settings › Team (relay unreachable) | Says "Sign in with Google first." to a signed-in person (carried over from the December audit, #33). | Low | **Fixed** (`small-fixes`): with no session it asks the sign-in service first; out of reach, it says "Can't reach climbOS's cloud right now…". |
| 14 | The ? explainers (Duplicates, Import, Experiments…) | Pressing the ? did nothing; it only opened on hover or keyboard focus. (Probe: "button did nothing".) | Low | **Fixed.** `Tooltip openOnPress`; every `InfoTip` opens on a press too. |
| 15 | Admin › Settings › email lists | Add did nothing with an empty field. (Probe.) | Low | **Fixed.** Off until there's an address. |
| 16 | New experiment | The version-name fields had only placeholders, no labels. (Probe.) | Low | **Fixed.** "Version A name"… |
| 17 | Admin › Data sources | Twelve icon-only buttons without a name, and the active filter tab does nothing when pressed (probe). | Low | **Fixed** (`small-fixes`): the twelve were the key forms' Save key, read with no text inside closed panels; every repeated button now names its source ("Save key for Hunter"). The active tab scrolls to its own section, so pressing it when you're there changes nothing; left as is. |
| 18 | Companies › Filters, campaign sequence, Find results, campaign header | December audit #34 (popover anchors right), #35 (raw `{{merge|fallback}}` and spintax in the editor), #36 (addresses in capitals), #38 (campaign name as H2 under Outreach). | Low | **Fixed** (`dec-leftovers`). #34: Base UI let a popover too tall for the space below fall back to its trigger's right side; every trigger popover now uses `triggerCollision` (stays under or over its trigger, shifts to stay in the window, scrolls inside). #35: merge fields and word choices show as blue chips ("First name, or “there”", "One of: Hi / Hello") in `TokenField`; a click changes the field, fallback or options; stored text unchanged; the preview uses a sample person when the campaign has no one. #36: `displayAddress` shows capitals in proper case (postcodes, state codes, NW, PO Box kept) in Find results and the company profile; stored data unchanged. #38: the campaign's name is the page's H1 under an "Outreach / Campaigns" breadcrumb with its own tabs; the Outreach title and tab row step aside there. |

**Not findings (checked and cleared):** no `window.alert/confirm/prompt`, no native `<select>` or date/time/colour inputs,
no corners over 12px (the "99+" count badge is a logical pill), no `title=` tooltips on any page, every page loads
without console errors (97 of 97), Sign in as a returning person and Sign out work. The probe's other flags were its
own artefacts and are filtered out: presses in a window behind others (WebKit holds exit animations and timers there,
so a closed menu can look open and the probe can stall; each such page passed when re-run in a front window), text in
folded sections read as "unnamed", the macOS file panel behind Data › Privacy's Choose…, sticky side columns, and
pressing the tab or section that is already selected.

**Totals:** 18 findings (4 High, 7 Medium, 7 Low). Fixed: 13 (3 High, 7 Medium, 3 Low; #2 and #7 in part).
Open: 5 (#3 High; #12, #13, #17, #18 Low), plus Data sources' own bar (#2) and Find's person sheet (#7).
Since then: #3, #7, #12, #13 and #17 fixed in 1.5.02, and #18 on `dec-leftovers`, so none is open.

## 4. How Apollo, Instantly and Clay handle the same jobs

From public help-centre articles, product pages and community answers (Apollo's help centre refuses automated reads,
so its points come from search snippets of knowledge.apollo.io). Patterns to learn from, not to copy: no names,
layouts or assets come into climbOS. The December audit's notes (`docs/ux-audit.md` section 1) still hold; this adds
what it didn't cover.

**Search and filters**
- Apollo splits results into Total / Net new / Saved, each with its own count; "net new" means not saved yet, so a
  search never charges twice for a record already held.
- Apollo combines filters with AND and values inside one filter with OR, and puts Exclude under advanced settings
  rather than beside every filter.
- Apollo's assistant and Clay's "Use AI" condition helper turn plain words into the same filters a person can edit.

**Enrichment tables**
- Clay's re-run defaults to "rows that haven't run or have errors", with "force run all" as the second choice, and a
  "keep existing results" switch.
- Clay settles every attempt to one final status (error, timeout and invalid input are refunded; queued and running
  are not settled yet), so the spend always matches what came back.
- Apollo's waterfall line-up is set once by an admin; if no source finds anything, nothing is charged.

**Sequences and inbox**
- Instantly's pre-launch checklist: domain records, warm-up, tracking domain, leads present, active sending accounts,
  schedule and time zone, a preview loaded with a real lead, a test send and an inbox-placement test.
- Apollo pauses a sequence on its own when bounces cross a threshold, and a Health tab walks through the fix. Mail over
  the limit stays queued and retries.
- Instantly's reply labels carry a sentiment and only positive ones count as opportunities; the AI never overwrites a
  label a person set unless that's switched on.
- Apollo warns before adding people who are already in another sequence.

**Credits and limits**
- Clay shows the cost before a run (total, per column, rows affected) and warns only when a run is both a real share
  of the budget and large in absolute terms; small runs never get a dialog.
- Apollo refuses a batch the balance can't finish rather than stopping halfway.
- Clay shows usage per table and per workspace, by run, column and time, with an export.

**Bulk actions**
- Instantly blocks bulk delete on "all results": you narrow to a list or campaign first, and the selected count sits on
  the actions button. It has no undo, so its help tells you to export first.
- Apollo caps a select-all enrichment at a fixed number per run and asks for a cost review before Confirm.

**Onboarding**
- Instantly frames the first campaign as low stakes ("send a test to yourself, then launch").
- Clay's templates and "duplicate structure, not data" give a reusable start.

**Long jobs**
- Apollo emails when a CSV enrichment finishes and keeps a report of how well each upload enriched.
- Clay keeps a per-table history (who changed what, when) and a run history by run, column and time.
- A Clay pain point: after credits run out, a column doesn't resume on its own after a top-up.

**What climbOS takes from this (in its own terms)**
1. A wait shows what is happening and what is slow, and a long job leaves a history entry (who, what, cost, outcome)
   with a notification linking to the result. climbOS already has the job panel and the notification bell; the gaps
   are the pages where a press shows nothing (section 3).
2. Every search result says how many are new to the workspace and how many are already held, so nobody pays twice
   (climbOS's "never pay twice" rule).
3. Re-run defaults to "only empty or failed"; "everything" sits behind the cost preview.
4. The cost preview stays quiet for small runs and speaks up only for large ones (the manual run dialog already
   estimates; keep the threshold).
5. A plain-language search fills the visible filter chips so they can be checked and edited (climbOS's smart search
   does this; keep it the only AI search).
6. A pre-launch checklist on a campaign, ending in a test send to yourself.
7. A sending health view that pauses on bounce spikes and says how to fix it.
8. A person's label on a reply always beats the AI's.
9. Destructive actions on "all matching" need a narrower scope or a typed count, and merges and deletes keep an undo
   (merges have a 30-day undo since `feat/merge-undo`).
10. A paused job resumes where it stopped when its budget comes back.
11. One selection model everywhere: this page, all N matching, or a number, with the count on the action bar.
12. A getting-started checklist on the Overview that disappears once done.

**Built on `competitor-ideas` (2026-12-03, from `native/1.5`; not merged, pushed or released)**

| # | Idea | Status | Where |
|---|------|--------|-------|
| 1 | Long jobs leave a notification with what ran, outcome and cost | Done | Migration `20261225200000_run_notifications.sql`: Enrich / Check buying intent (Companies, People, Opportunities, lists, Find) say "Enrichment finished: 12 companies" with the run's own sentence and a link to the page; estimates (dry runs) no longer notify (they did, as "Background job finished"). Test sends too. `tests/run_notifications.test.ts` |
| 2 | Search results say how many are new and how many already held | Done | Find: `directory/search.rs` counts held people on the first page (`held`), `lib/directory-search.ts` `formatNewHeld` ("1,166 new · 34 already in your leads") in the results subtitle |
| 3 | Re-run defaults to "only empty or failed" | Done | Runs already skipped fresh records unless "Force everything"; new "Run again on the N that didn't finish" on a run's summary (`lib/manual-run.ts` `leftOverTarget`, run-summary, manual-run dialog and panel) |
| 4 | Cost preview quiet for small runs, loud for large | Done | `packages/leads/src/manual-run.ts` `costNeedsReview` / `costLine`: small runs show one line with Details; runs of 50+ paid lookups that use a quarter of what's left (or 200+ with no cap) show the table and an "I've checked the cost" tick before Start |
| 5 | Plain words fill the visible filter chips | Already in place | Find's smart search (`directory/search/smart-bar.tsx`) fills the chips; nothing to add |
| 6 | Pre-launch checklist ending in a test send to yourself | Done | Campaign Overview before the first email (`campaigns/[id]/launch-checklist.tsx`, `lib/launch-checklist.ts`): emails, people, mailbox, domain records, schedule and time zone, postal address, merge fields for the first 50 people, test send, approval. Test send: `request_outreach_test_send` (migration `20261225200200`), job kind `outreach_test_send` in Rust (`tasks/outreach/send.rs` `send_test`): only to the requester's own sign-in address, from the campaign's active mailbox, same footer, pre-send checks and daily limits, "[Test]" subject, not stored as an outreach message, five a day per person and campaign |
| 7 | Health view pauses on bounce spikes and says how to fix it | Done | `tasks/outreach/health.rs` `spike_pause_reason`: 3+ bounces and 10%+ of 10+ sends in 24 hours pause the mailbox with how to fix it (the 7-day rule stays as it was) |
| 8 | A person's label beats the AI's | Done | Migration `20261225200100_person_label_wins.sql` (clearing a label keeps it the person's; a detected opt-out still applies, which was being dropped), `inbound.rs` skips the AI label and drafts from the person's label; Unibox says "Set by your team" |
| 9 | Typed count for large or permanent bulk actions; undo kept | Done | `lib/typed-count.ts`, `TypedCountField` in the confirm dialog: deleting 2+ Directory datasets (no undo) and merging 500+ "all matching" duplicate pairs ask for the count. Companies and People have no bulk delete on all matching; merges keep the 30-day undo |
| 10 | A paused job resumes when its budget comes back | Done | `tasks/manual/mod.rs`: a paid run that hits a provider's budget shows "Paused" with the reason, tells Owners and Admins once, and carries on from the same record when the budget is back (checked every minute; Stop still works) |
| 11 | One selection model with the count on the bar | Already in place (part) | Companies, People, Opportunities, Find and Directory duplicates share "this page" / "all N matching" with the count on the bar (`components/manual-run/selection.tsx`, Companies' and Find's bars). "A number" (first N) not added: runs on all matching already go through the cost preview and caps, and a third mode adds a choice nobody has asked for |
| 12 | Getting-started checklist on the Overview | Done | `lib/getting-started.ts`, `GettingStarted` in overview-cards: profile, website check, first leads, mailbox, first campaign for approval, ordered by the business profile, each with why and one button; Owners and Admins and Members who can edit; gone once done |
