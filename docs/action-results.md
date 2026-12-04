# Action results: what an action stores shows everywhere at once

The owner's rule (2026-12-02, before 1.2.03): when an action says it worked, every view showing that record changes straight away, without a reload, and the action's message says exactly what was stored.

## The report that started it

1.2.02, Leads › Find, person sheet for Mark Harripersad, **Enrich**. The dialog said "Enrichment done: 1 updated. Paid: 1 Web search (Serper or DataForSEO) search" and listed "Email checked: unknown · LinkedIn profile found". After Done the sheet still said **No LinkedIn** and the email **Not checked**.

Causes, all fixed:

1. **The sheet and the results were never read again.** Find keeps its search results and the open person in its own state. The dialog's `router.refresh()` reloads page loaders only, so the sheet showed the person as first opened. The engine had folded the LinkedIn into the Directory record at once (`applyPending` runs in the job, and the search table is refreshed for the touched ids). Nothing was waiting on a rebuild.
2. **"unknown" looked like "never checked".** A check that can't say (a catch-all server, or one that won't answer) is stored as `unverified`, the same value as an email nobody checked, and Find labelled both "Not checked".
3. **"found" didn't say what was saved.** Every match from the web search was saved, including first-name-only matches (confidence 0.55), and the dialog said "found" whatever happened.
4. **The cost line counted the search even when the answer came from the cache.** It also didn't say what the payment bought.

## What happens now

- **LinkedIn** (`apps/mac/src/engine/directory/linkedin-review.ts`, `enrich-now.ts`):
  - A confident match (the full name in the profile title, plus the company or domain) is saved at once as a finding.
  - A weaker match (first name and company only) becomes a **Possible LinkedIn** on the person, with **Accept** and **Reject** on Find's sheet (`climbos_directory_linkedin_decide`, for anyone who can edit the workspace). Accept saves it as an edit. Either decision is kept, so that profile isn't suggested again.
  - The dialog says exactly one of: **LinkedIn saved**, **Possible LinkedIn: review**, or **No LinkedIn found**.
- **Email check "unknown"** is stored with its date and source (the `email_status` provenance) and its result in the change row (`detail.result = "unknown"`). Find shows **Can't verify · checked 2 Dec** on the row and the sheet (`email_checked_at` in the search results, `emailStatusText()`). The stored value stays `unverified`, so the database checks and workspace contacts don't change.
- **Paid lookups are never paid twice.** Every paid LinkedIn search is kept as a `linkedin_search` note row, found or not. Note rows sync to the team. A re-run within the part's 30-day window reuses it on any Mac, even with Force, and says "LinkedIn search from 2 Dec reused, no new charge". The estimate leaves those people out. Web search answers are also cached for 30 days (`web_search_cache`, `SEARCH_TTL_DAYS.profile`). The public facts store isn't used for this: it holds company facts only, never people. Hunter, PDL and the email waterfall belong to workspace manual runs: each provider is asked once a person within 30 days, and the company profile is a 90-day `firmographics` public fact. Reacher is self-hosted and free.
- **The cost line** (`paidLine()` in `packages/leads/src/manual-run.ts`) says what was paid and what it bought, for the run just started: "Paid: 1 web search: LinkedIn saved." It gives counts and units, never money, because prices are hidden in the Mac app (`lib/billing-hidden.ts`).
- **Every view showing the record updates.** The run's result carries `touched.directory_person_ids`. The dialog, or the Manual runs panel when the dialog is closed, refreshes the page and announces the change (`lib/data-changed.ts`). Find then reads again the rows already loaded, the total, the filter counts and the open sheet. If the person no longer matches the search, it reads them by id.

## How refresh works now

- `lib/data-changed.ts`: `announceDataChanged()`, `useDataChanged()`, `refreshEverything(router, change)` and `requestRefresh(change)` (for code with no router).
- In the Mac window `refreshData()` (behind `revalidatePath`, `refresh` and `router.refresh`) also announces a change. Views with their own state (Find, the bell) listen.
- In the window an action ends only when its refreshed data is on screen (`refreshSettled()`, awaited by `desktopAction()`, at most 5 s). Optimistic values no longer snap back to the old value in between.
- Autosaved fields take a stored value that changed elsewhere when nothing waits to be saved (`Autosaver.reset`, `useAutosave({ onExternalChange })`).
- Sync rounds and Directory auto-apply record when data arrived (`apps/mac/src/engine/sync/arrivals.ts` → the sync status's `receive.lastAppliedAt`). The window's sync icon asks for a refresh when that time moves.
- The assistant session calls `ctx.refresh()` after every tool that changes data, after Confirm and after Undo. Jobs it hands back while still running reload the page when they end.

## The sweep

Every action that changes data, checked in the Mac window. "OK" means it already refreshed loader-based views, checked in the code. The test column names the test that fails before the fix and passes after.

| # | Action | Where | Status | Fix | Test |
|---|---|---|---|---|---|
| 1 | Enrich one Directory person | Find › person sheet | Broken: sheet and rows not re-read; "unknown" shown as "Not checked"; "found" for unsaved or weak matches; cache hits counted as paid | Engine: LinkedIn saved / possible / none, kept searches, dated email check, cost line, touched ids. Find reloads rows and the sheet | `enrich-now.test.ts`, `people-search.action-results.test.tsx` |
| 2 | Enrich Directory people in bulk or all matching | Find bulk bar | Broken: Find not re-read, and nothing reloaded when the background run ended | Panel reloads when a run ends; Find reloads touched people | `manual-runs-panel.test.tsx` |
| 3 | Enrich / Re-enrich a company or person, dialog open to the end | Company and person page headers | OK | Refresh now also announces the change | |
| 4 | Enrich / Check buying intent, dialog closed or hidden, and every background run | Companies bulk bar, People, Opportunities, Lists, Signals, Tenders and Intent rows | Broken: only the dialog refreshed, and only while open | Manual runs panel refreshes when a run it follows ends | `manual-runs-panel.test.tsx` |
| 5 | A run that fails after saving some records | Any manual run | Broken: no refresh on failed | Dialog and panel refresh on failed too | `manual-runs-panel.test.tsx` |
| 6 | Check buying intent, dialog open | Company page, rows | OK | | |
| 7 | Enrich the whole Directory | Admin › Directory | OK (`applyPending` per batch, AutoRefresh, LiveDirectoryJob) | | |
| 8 | Merge / dismiss workspace duplicates | Leads › Duplicates | OK | | |
| 9 | Undo a workspace merge | Merge log | OK | | |
| 10 | Directory merge (one pair, bulk, Not the same) | Admin › Directory › Duplicates | OK (`applyPending` at once; lists re-fetched) | Find also reloads on the refresh | |
| 11 | Undo a Directory merge | Admin › Directory › Merge log | OK | | |
| 12 | Import leads from CSV | Leads › Import | OK | | |
| 13 | Directory import (file, database, PDL) | Admin › Directory | OK | | |
| 14 | AI clean-up accept / reject / accept above | Admin › Directory › AI clean-up | OK | | |
| 15 | Edit company details | Company page | OK | | |
| 16 | Add a person | Company page | OK | | |
| 17 | Company note | Company page, History | OK | | |
| 18 | Person edits, person notes, tags | | N/A: no such controls (the person page has Erase only; there are no tags) | | |
| 19 | Directory record edit | Engine `climbos_directory_edit` | OK (applied at once) | | |
| 20 | Accept or reject a Possible LinkedIn | Find › person sheet | New | Saved at once; the sheet re-reads | `enrich-now.test.ts`, `people-search.action-results.test.tsx` |
| 21 | Business profile field autosave | Settings › Business profile | OK | | |
| 22 | Accept / Edit / Accept all profile suggestions | Settings › Business profile | Broken: the list updated but the fields kept their old values, and the next edit saved the old list back | Fields take the stored value when nothing waits to save | `profile-v2.test.tsx`, `autosave.test.ts` |
| 23 | Add companies to a list | Leads › Companies bulk bar | OK | | |
| 24 | Add people to a list | Leads › People | OK | | |
| 25 | Add to campaign › New campaign | Leads › People | Broken: the new draft was missing from the pickers when adding people failed | `createCampaignDraft` refreshes | `outreach-campaign-actions.test.ts` |
| 26 | Add to my leads / Add to list | Find | OK ("In your leads" badges, Lists page) | | |
| 27 | Take out of list / add to list | Company page chips | Broken on the Mac: the chip snapped back until the reload landed | The action ends when the refreshed data is on screen | `refresh-settled.test.tsx` |
| 28 | Delete a list | Leads › Lists | OK | | |
| 29 | Create a deal | Pipeline, company header | OK | | |
| 30 | Update a deal | Deal page | OK | | |
| 31 | Move a deal's stage | Pipeline board, deal page | Broken on the Mac: the card snapped back to its old column | As 27 | `refresh-settled.test.tsx` |
| 32 | Deal note | Deal page | OK | | |
| 33 | Suggest from my website (profile refresh) | Settings › Business profile | OK | | |
| 34 | Refresh a company profile | Company page | OK | | |
| 35 | Re-rank after a profile change | Settings › Business profile | OK on the page. A list opened elsewhere during the re-rank updates on its next refresh or visit | | |
| 36 | Approve / reject | Approvals, home | OK | | |
| 37 | The bell after approvals, mark read and other actions | Sidebar | Broken: up to 60 s late in the Mac window (Realtime is off) | The bell re-reads on every data change | `notification-bell.test.tsx` |
| 38 | Sync arriving from another Mac | Every open page | Broken: the window was never told | Sync rounds report what they applied; the sync icon asks for a refresh | `center.test.ts`, `sync-center.test.tsx` |
| 39 | Directory changes arriving by sync | Find, Admin › Directory | Broken: folded in by auto-apply, then nothing refreshed | Auto-apply reports arrivals (same path as 38) | `enrich-now.test.ts` (sync case), `center.test.ts` |
| 40 | Assistant act tools that revalidate (add_to_leads, add_to_list, create_list, merge_duplicates, undo_merge workspace, create_campaign_draft, request_campaign_approval, send_reply) | Assistant | OK | The session now refreshes after every act tool anyway | `loop.test.ts` |
| 41 | Assistant enrich, check_intent | Assistant | Broken: no refresh, and "The page updates when it's done" wasn't true | Refresh after the tool; a job handed back reloads when it ends | `loop.test.ts`, `tools.test.ts` |
| 42 | Assistant bulk_merge_directory, undo_merge (Directory) | Assistant | Broken: direct RPCs, no refresh | As 41 | `loop.test.ts` |
| 43 | Assistant draft_reply, ask_advisor | Assistant | Broken (minor): no refresh | Session refresh | `loop.test.ts` |
| 44 | Assistant update_business_field, update_monitoring_rules, toggle_data_source, set_limits, set_my_alerts | Assistant | Broken: no refresh for some, and every editor kept its old value | Session refresh plus editors that take the stored value | `loop.test.ts`, `setting-fields.test.tsx`, `profile-v2.test.tsx`, `autosave.test.ts` |
| 45 | Assistant Confirm and Undo | Assistant | Broken: no refresh | `ctx.refresh()` after Confirm and Undo | `loop.test.ts` |

44 actions checked (row 20 is new). 16 were broken (rows 1, 2, 4, 5, 22, 25, 27, 31, 37, 38, 39 and 41-45), 26 were already right, 1 doesn't exist (18), and 1 was OK on its page with a later refresh noted (35). All the broken ones are fixed.

## Not changed

- The Directory enrich job's batching, memory and resume (`fix/directory-enrich-memory`), Admin › Directory's design (`feat/directory-admin-ui`), right-click menus and the copy and open-link component (`feat/app-feel`), and Admin › Local AI models (`fix/model-downloads`). This work touched only how results are applied, stored and shown, and the single-person path.
- The web (Next.js) build gets the same fixes where the code is shared. Sync, the window's settle wait and the sync icon are Mac only.

## People basics (2026-12-04)

- **Edit a person** (`savePersonField`): the field's "Saved" shows after the database stored it; `refresh()` updates the person page, People and the company's People tab at once. A refused value shows the database's reason ("Ben Ode already has that email.").
- **Notes** (`addNote`, `editNote`, `deleteNote`): the list on the person page and the company History tab refresh at once; editing or deleting someone else's note says why it can't.
- **Never contact** (`setNeverContact`): the card shows the stored state returned by `set_person_never_contact()`, not a guess.
- **Add person** (`createPerson`): opens the new person's page; a duplicate is offered instead of being added twice.

