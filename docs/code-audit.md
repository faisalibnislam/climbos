# climbOS web app: code audit (phase 1)

Audit of `apps/web/src` on `main` at `f46c1aa` (2026-11-30). Nothing in the app was changed. Phase 2 agents implement from this document.

**Stack:** Next.js 16.4.6 (Turbopack, `cacheComponents`, `partialPrefetching`), React 19.3, Supabase (`@supabase/ssr`), server actions, Tailwind 4.

**Rules:** each finding names a rule from the Vercel skills.
- `vercel-react-best-practices` rules use the prefixes `async-`, `bundle-`, `server-`, `client-`, `rerender-`, `rendering-` and `js-`.
- `vercel-composition-patterns` rules use the prefixes `architecture-`, `state-`, `patterns-` and `react19-`.
- Where no skill rule fits, the label is `correctness`.

**Priorities:**
- **P0:** a bug or a big cost.
- **P1:** a clear win.
- **P2:** nice to have.

**Paths** are relative to `apps/web/src` unless they start with `supabase/` or `packages/`.

**In-flight branches.** Findings in files these branches edit are tagged:
- **[ui-controls]** (`feat/ui-controls`, uncommitted) edits `components/ui.tsx` and `globals.css`. It adds `components/ui/*`: choices, combobox, confirm, date-picker, disclosure, file-drop, menu, number-input, select, toast, tooltip, hidden-value and glyphs, built on `@base-ui/react` and `react-day-picker`.
- **[settings]** (`feat/settings`):
  - Rewrites the sidebar, sidebar-frame, workspace-switcher, nav-links, command-palette, notification-bell, time-zone-picker and `lib/workspaces.ts`.
  - Edits the overview `page.tsx`, `notifications/page.tsx`, `actions.ts`, `billing-actions.ts` and `outreach-actions.ts`.
  - Moves billing, team, connections and settings under `settings/`.
  - Adds `components/autosave.tsx`, `settings-controls.tsx` and `avatar.tsx`.
- **[make-it-happen]** (`feat/make-it-happen`) adds `packages/runs` and edits `lib/ai.ts` and `packages/plan/src/ai`.

---

## 1. Build numbers

**Method.**
1. `pnpm --filter @climbos/web build` succeeded: 116 static pages, every app route ◐ (partial prerender).
2. `next analyze --output --snapshot code-pass-before`, then `next analyze export`.
3. To get real sizes, I gzipped (level 6) the chunks on disk for each route: the root main files, plus every synchronous client-reference chunk in its `page_client-reference-manifest.js`. This is the JavaScript a modern browser needs for first render. It excludes the 38 KB `nomodule` polyfill, async chunks and CSS.
4. The analyzer's own `compressed_size` attribution runs about 25% higher (root 162 KB against 130 KB measured). I used it only to attribute bytes to sources.

**Shared floor:** 130.2 KB gz of Next.js and React runtime on every route.

### First-load JS per route (gzip KB, worst first)

| Route | First load | Over the floor | Main extra contributors (analyzer attribution) |
|---|---:|---:|---|
| `/app/[slug]/pages/[id]/edit` | **326.9** | 196.7 | `@puckeditor/core` 75.6, `@dnd-kit/*` 37, `@tanstack/virtual-core` 10.4, `object-hash` 10.1, `@floating-ui` 5.9 |
| `/app/[slug]/calendar/[id]` | **224.1** | 93.9 | Supabase browser client about 66 (`auth-js` 25.5, `realtime-js` 11.3, `phoenix` 7.4, storage, postgrest, ssr), editor 3.0, media-field 2.2, `packages/social/validate` 2.1 |
| `/app/[slug]/settings` [settings] | **222.8** | 92.6 | Supabase browser client about 66, time-zone-picker 1.6, profile-form 1.6, brand-fields 1.5 |
| `/app/[slug]/leads` | 156.6 | 26.4 | find-form 3.4, funding-search 2.8, tabs 0.9, form-d-options 0.9 |
| `/app/[slug]/ads/[id]` | 155.7 | 25.5 | campaign-builder 3.6, ads forms 1.6, `packages/ads` about 3.5 |
| `/app/[slug]/leads/companies/[id]` | 155.3 | 25.1 | company-forms |
| `/app/[slug]/leads/import` | 154.6 | 24.4 | import-form |
| `/app/[slug]/calendar` | 154.1 | 23.9 | calendar-grid |
| `/app/[slug]/ads/new` | 153.8 | 23.6 | campaign-builder |
| `/app/[slug]/leads/companies` | 153.4 | 23.2 | bulk-bar, enrich-button |
| `/app/[slug]/leads/outreach` | 153.1 | 22.9 | outreach-forms |
| `/app/[slug]/insights` | 152.7 | 22.5 | insights forms |
| `/app/[slug]/experiments/new` | 152.2 | 22.0 | new-experiment-form |
| `/app/[slug]/plan` | 151.7 | 21.5 | run-audit-form, use-job-request |
| `/app/[slug]/journeys/[id]`, `/pages`, `/leads/pipeline/[id]`, `/journeys`, `/leads/outreach/[id]` | 151.3–151.5 | about 21 | page forms |
| `/app/[slug]/money`, `/leads/pipeline` | 150.5–150.8 | about 20.5 | |
| `/app/[slug]` (overview) and 9 more workspace routes | 149.3–149.9 | 19.1–19.7 | **app shell**: command-palette 3.0, notification-bell 2.1, progress 1.7, sidebar-frame 1.4, ui 1.3, nav-links 1.2, workspace-switcher 1.0 |
| The other 14 workspace routes | 147.1–149.1 | 16.9–18.9 | app shell only |
| `/admin/directory` | 146.3 | 16.1 | upload-dataset 2.6, `packages/leads/directory` 2.1 |
| `/admin/*` (13 routes) | 140.3–141.7 | 10.1–11.5 | admin nav, action-form |
| `/p/[workspace]/[page]` (public landing pages) | 141.5 | 11.3 | landing blocks 2.5, lead-form 1.5 |
| `/demo`, `/onboarding` | 140.2–140.3 | about 10 | |
| `/sign-in` | 138.7 | 8.5 | |
| `/`, `/pricing`, `/privacy`, `/terms`, `/workspaces`, `/_not-found` | 137.0 | 6.8 | `next/link` only |

**Reading the table:**
- The public site is already lean.
- Every workspace route pays a shell of about 17–20 KB over the floor.
- Three routes are the outliers:
  - **Calendar post** and **Settings** carry about 66 KB of Supabase browser client. A static import there is used only for uploads (B1).
  - **Page editor** carries Puck. Puck is expected there and is already split to that one route.
- Async, not in first load:
  - Sentry (about 180 KB gz) loads after paint through `instrumentation-client.ts`.
  - The Supabase client used by the bell and job hooks is lazy too, already.

---

## 2. Top 15 findings

| # | P | Finding | Where |
|---|---|---|---|
| 1 | P0 | React 19 resets every `<form action>` after the action returns, including when it returns `{error}`. Typed input is lost on any validation or server error. This affects 80 `useActionState` forms in 44 files, including the public demo and lead forms. | E1 |
| 2 | P0 | Experiment results are read with `.limit(5000)` but PostgREST caps responses at 1,000 rows, so the oldest days drop out of the statistics. The ship / keep-control verdict can be wrong. | A20 |
| 3 | P0 | `enrollContacts` reads at most 1,000 contacts and 1,000 suppressions. It enrolls an arbitrary subset, which disagrees with the journey page. | A21 |
| 4 | P0 | Campaign builder: the special-category radios are never prefilled and are reset after a save. "Save draft" followed by "Ask the owner to approve" always fails. | E2 |
| 5 | P1 | Silent 1,000-row truncation on lists that grow: pipeline deals (no limit), partner money totals summed in JS, ads campaign facts, Measure daily facts (newest days lost, and revenue double counted), approvals (old pending hidden). | A10, A11, A22–A24 |
| 6 | P1 | The Supabase browser client is statically imported for uploads, adding about 66 KB gz to Calendar post and Settings. | B1 |
| 7 | P1 | The media upload loop works on a stale `items` array, so alt text, removals and reorders made during an upload are overwritten. | D1 |
| 8 | P1 | Company detail fetches the 500 **oldest** enrichment log rows for the 10 **newest** runs, so recent history goes missing. | A6 |
| 9 | P1 | `deleteCompany` erases people one RPC at a time (N sequential round trips), and isn't atomic. | A7 |
| 10 | P1 | `runAi` makes about 6 sequential round trips before every model call, including a network `auth.getUser()` that the request has already checked. [make-it-happen] | A27 |
| 11 | P1 | Platform-wide settings (active AI providers, Polar products, platform defaults, the managed-outreach flag) are re-read from the database on every request. They should use `use cache` with `cacheTag` and `updateTag`. | C2 |
| 12 | P1 | The Duplicates banner runs the full trigram duplicate scan on every Companies and People view, only to count groups. | A8 |
| 13 | P1 | Insights re-analyses up to 5,000 feedback rows on every render, and every feedback write blocks on `reanalyse()` instead of using `after()`. | A28, A29 |
| 14 | P1 | Waterfalls on hot pages: Outreach (2 extra round trips, plus an unsuspended `SenderDetailsPrompt`), Journey detail (3 rounds, every contact and suppression downloaded, sender defaults read twice), Team (2), Strategist, Plan and Plan item. | A1, A25, A26, A30–A33 |
| 15 | P1 | Errors are swallowed into empty states ("No deals yet") on most list pages, and there is no `error.tsx` anywhere. A timeout looks like data loss. | C5 |

Other P1s worth reaching quickly:
- The notification bell's N reloads after "Mark all read" (D3).
- Double polling in `useJobRequest` (D4).
- The command palette spinner that sticks (D5).
- `refresh()` used 114 times with no `revalidatePath` or tags, which re-renders the sidebar and its `after()` RPCs on every mutation (C1).
- The inline-audit timeout and stuck spinner (A34).
- A form primitive to replace 44 hand-rolled forms (F1).

---

## 3. Findings

Every finding lists:
- the priority and the rule;
- `file:line`, then the evidence;
- the fix;
- the effect;
- the risk.

### A. Data fetching (server)

#### A1–A9: Leads and partners

**A1.** P1 · `async-parallel`, `async-suspense-boundaries`
- **Where:** `app/app/[slug]/leads/outreach/page.tsx:68`, `:89`
- **Evidence:** a 5-query `Promise.all`, then `await managedOutreachEnabled()` (independent), then render. `<SenderDetailsPrompt>` then runs its own `business_profiles` read with no Suspense, so the page waits for it.
- **Fix:** move `managedOutreachEnabled()` and `senderDefaults()` into the first `Promise.all` and pass the result down, or wrap the prompt in `<Suspense fallback={null}>`.
- **Effect:** 2 fewer round trips, about 60–150 ms on every Outreach load.
- **Risk:** low.

**A2.** P1 · `async-parallel`
- **Where:** `app/app/[slug]/leads/directory/page.tsx:40,52`
- **Evidence:**
  ```ts
  const status = await directoryStatus(ws.id); if (!status?.enabled) notFound(); … result = await searchDirectory(ws.id, f, after);
  ```
- **Fix:** start both with `Promise.allSettled` and gate on `status` afterwards.
- **Effect:** 1 fewer round trip per search and per "Next" page.
- **Risk:** low. A search is wasted when staff have turned the directory off.

**A3.** P1 · `server-parallel-fetching`
- **Where:** `app/app/[slug]/leads/export/route.ts:21-24`, `:61-71`
- **Evidence:**
  - Up to 500k suppression rows are read through `selectAll` before the data read starts.
  - People exports then look up company names in sequential waves of 8×200 ids.
- **Fix:**
  - Run the suppression read and the data read in one `Promise.all`.
  - Embed `companies(name, domain)` on the `contacts_not_suppressed` RPC select and delete the chunk loop.
  - Later, do the domain suppression in SQL with a `companies_not_suppressed` RPC.
- **Effect:** seconds faster on big workspaces, and much less memory in Node.
- **Risk:** low. The SQL step is medium, because it needs a migration.

**A4.** P1 · `server-serialization`
- **Where:** `app/app/[slug]/leads/pipeline/[id]/page.tsx:47-48,144`
- **Evidence:** up to 500 companies and 1,000 contacts are serialized into a collapsed edit `<details>` on every deal view. Viewers get them too, though they can't edit. A link outside the limit can't be selected.
- **Fix:**
  - Fetch the options only when `canEdit`.
  - Better, use a typeahead backed by a server action, with the [ui-controls] combobox.
  - At minimum, always include the currently linked company and contact.
- **Effect:** about 50–120 KB less RSC payload per deal view, and 2 fewer queries for viewers.
- **Risk:** low.

**A5.** P1 · N+1
- **Where:** `app/app/[slug]/leads/lists/page.tsx:45-63`
- **Evidence:** one `count` request per static list, run as a second stage after the lists query.
- **Fix:** select `lead_list_members(count)` in the first query, the same embedded-count pattern Companies uses.
- **Effect:** 1 round trip and N requests removed.
- **Risk:** low.

**A6.** P1 · correctness
- **Where:** `app/app/[slug]/leads/companies/[id]/page.tsx:75-76`
- **Evidence:**
  ```ts
  enrichment_runs … .order("started_at", { ascending: false }).limit(10),
  enrichment_log  … .order("id").limit(500),
  ```
  The runs are the 10 newest; the log rows are the 500 oldest.
- **Fix:** embed `enrichment_log(...)` in the runs select, ordered with `referencedTable`, and drop the second query and the `logByRun` grouping.
- **Effect:** correct history, 1 query instead of 2.
- **Risk:** low.

**A7.** P1 · N+1, `async-parallel`
- **Where:** `app/crm-actions.ts:121-125`
- **Evidence:**
  ```ts
  for (const p of people ?? []) { const { error } = await supabase.rpc("erase_contact", …
  ```
- **Fix:** add an `erase_company_contacts(company, suppress)` RPC that runs in one transaction.
- **Effect:** 12–50 sequential round trips become 1, and the delete is atomic.
- **Risk:** medium (migration).

**A8.** P1 · `server-cache-lru` / `use cache`
- **Where:** `app/app/[slug]/leads/duplicates/banner.tsx:13`
- **Evidence:** `rpc("duplicate_companies"|"duplicate_contacts", { max_groups })` runs on every list view, only to take `.length`.
- **Fix:** a cheap `has_duplicates(ws)` or count RPC that stops at the first matches, or a stored count the worker refreshes.
- **Effect:** removes the heaviest query from the busiest pages.
- **Risk:** low with the RPC. A `use cache` version needs the admin client, which is an owner decision (O2).

**A9.** P1 · missing pagination
- **Where:** `companies/page.tsx:96`, `contacts/page.tsx:38`
- **Evidence:**
  ```ts
  return { filters, query: q.limit(500) };
  ```
  No page links and no "500 of N", and Select all stops at 500.
- **Fix:** keyset pagination on (`fit_score, created_at, id`), as the Directory's `after=` already does, with a page size of about 100.
- **Effect:** the whole list becomes reachable, and the render is about 5 times smaller.
- **Risk:** low (UX, O5).

#### A10–A19: Leads and partners, continued

**A10.** P1 · correctness, pagination
- **Where:** `app/app/[slug]/leads/pipeline/page.tsx:30`
- **Evidence:**
  ```ts
  supabase.from("deals").select("*, companies(name)").eq("workspace_id", ws.id).order("updated_at", { ascending: false }),
  ```
  There is no limit, so the 1,000-row cap drops the oldest **open** deals.
- **Fix:**
  - Select named columns.
  - Load all open stages, plus only won and lost deals from the last 90 days.
- **Risk:** low.

**A11.** P1 · correctness
- **Where:** `app/app/[slug]/partners/page.tsx:35-36`, `partners/[id]/page.tsx:34,39`
- **Evidence:** every `tracked_links` and `commissions` row is fetched to sum per partner in JS, so totals go wrong past 1,000 ledger rows.
- **Fix:**
  - Add a `partner_totals(ws)` RPC.
  - Paginate the ledger on the detail page.
- **Effect:** correct money figures.
- **Risk:** low–medium (migration).

**A12.** P2 · `async-defer-await` (start early)
- **Where:** `companies/[id]/page.tsx:185-188,323`
- **Evidence:** `companyMatches()` starts only after the 7-query `Promise.all`.
- **Fix:** create the promise first and pass it to `<DirectoryMatches>`, which reads it with `use()`.
- **Effect:** the Directory card appears about 50–150 ms sooner.
- **Risk:** low.

**A13.** P2 · `async-suspense-boundaries`, `server-serialization`
- **Where:** `companies/[id]/page.tsx:66-79`
- **Evidence:** one boundary waits for 7 queries. `select("*")` returns 7 unused columns. `workspaceCurrency` (2 queries) runs for viewers, though only the edit form uses it.
- **Fix:**
  - Stream Enrichment history and Activity behind their own Suspense boundaries.
  - Fetch the currency only when `canEdit`.
  - Name the columns.
- **Risk:** low.

**A14.** P2 · `async-parallel` [settings]
- **Where:** `app/outreach-actions.ts:130-150`
- **Evidence:** `requestBatchApproval` runs 4 sequential stages.
- **Fix:** fold `managedOutreachEnabled()` and `outreach_sending` into the first `Promise.all`.
- **Effect:** about 60–120 ms per click.
- **Risk:** low.

**A15.** P2 · `async-defer-await`
- **Where:** `leads/outreach/[id]/page.tsx:93`
- **Evidence:**
  ```ts
  sending.mode === "managed" && (await managedOutreachEnabled())
  ```
  This is sequential after the `Promise.all`.
- **Fix:** start the promise early and await it only in the managed branch. It is already wrapped in `cache()`.
- **Risk:** none.

**A16.** P2 · `async-parallel`, unchecked errors
- **Where:** `lib/leads-enrich.ts:122-165` (inline enrichment)
- **Evidence:** 7 sequential writes. None of the errors is checked, so the run is marked "done" even when the company patch failed.
- **Fix:**
  - Parallelise the independent writes.
  - Check each error and call `fail()` on failure.
- **Effect:** about 100–200 ms saved per enrich, and correct status.
- **Risk:** low.

**A17.** P2 · `server-auth-actions`
- **Where:** `app/leads-actions.ts:196-202` (`moveDeal`), `app/partner-actions.ts:44-50`
- **Evidence:**
  ```ts
  await supabase.from("deals").update({ stage }).eq("id", String(fd.get("id") ?? "")); refresh();
  ```
  No workspace scope, no role check, and the error is ignored. RLS does block the write.
- **Fix:**
  - Scope to the workspace and check the error.
  - Reuse `crm-actions.ts` `moveDealStage`.
- **Risk:** none.

**A18.** P2 · correctness
- **Where:** `app/leads-enrich-actions.ts:130-135`
- **Evidence:** `addSelectedToList` reports "Added N" without checking the upsert error.
- **Fix:** check the error and return the real count.
- **Risk:** none.

**A19.** P2 · over-fetching
- **Where:** `companies/page.tsx:80,226`
- **Evidence:** the whole `tech` jsonb array is fetched for 500 rows, but only `slice(0, 3)` of the names is shown.
- **Fix:** select `tech->0->>name` and the next two, or use a generated `top_tools` column.
- **Effect:** about 30–60% fewer bytes.
- **Risk:** low.

**Also in leads (P2):**
- `duplicates/page.tsx:117-135` makes a dependent second query for the display rows. Return the display columns from the RPC instead (migration).
- `lib/leads-enrich.ts:200-210` rescores in a strict read, score, write loop. Pipeline the next read, or move the rescore to `after()` or the worker.

#### A20–A34: Workspace pages

**A20.** P0 · correctness
- **Where:** `app/app/[slug]/experiments/[id]/page.tsx:67`
- **Evidence:**
  ```ts
  supabase.from("experiment_results").select("day, variation_key, units, conversions, sum, sum_squares, source")
    .eq("experiment_id", id).order("day", { ascending: false }).limit(5000),
  ```
  The response stops at 1,000 rows, so `analyseExperiment()` loses the oldest days. The list page has the same problem at `experiments/page.tsx:48` (`.limit(20000)`).
- **Fix:**
  - Add an `experiment_totals(exp)` RPC that groups by `variation_key`, with a per-experiment version for the list.
  - Use the last 90 days for the day table.
- **Effect:** correct verdicts and a smaller payload.
- **Risk:** low (one SQL function).

**A21.** P0 · correctness
- **Where:** `app/journey-actions.ts:209-217`
- **Evidence:**
  ```ts
  .from("contacts")…eq("workspace_id", ws.id).limit(5000),
  supabase.from("suppressions").select("value").eq("workspace_id", ws.id),
  ```
  Both stop at 1,000 rows. The page (`journeys/[id]/page.tsx:78-79`) reads everything with `selectAll`, so the two disagree. The send-time re-check (`packages/journeys/src/supabase-store.ts:77-89`) prevents emailing suppressed people, but enrollment and counts are wrong.
- **Fix:**
  - Reuse the page's `contactPage` builder with `selectAll`.
  - Better, an RPC that inserts the eligible contacts.
- **Risk:** low.

**A22.** P1 · correctness, `js-index-maps`
- **Where:** `measure/page.tsx:69`, `:118`
- **Evidence:** `daily_facts` covers all metrics and sources for 60 days, ascending, with no limit. Above 1,000 rows the **newest** days are cut. Revenue also sums GA and store revenue together, and `rows.filter` runs once per tile × date.
- **Fix:**
  - Use `loadFacts()` (the `fact_totals` RPC) or `.in("metric", TILES)`, then `preferCommerce()`.
  - Pre-group the rows into a Map.
- **Risk:** low.

**A23.** P1 · correctness
- **Where:** `ads/page.tsx:60-65`, `:58`
- **Evidence:** campaign facts for 28 days have no order and no limit. With more than about 7 campaigns they overflow 1,000 rows, so per-campaign spend is wrong. `ad_accounts.select("id")` fetches rows only to count them.
- **Fix:**
  - A grouped-sum RPC per campaign.
  - `{ count: "exact", head: true }` for the account count.
- **Risk:** low.

**A24.** P1 · correctness, `server-serialization`
- **Where:** `approvals/page.tsx:69-76`
- **Evidence:** the newest 100 approvals are fetched, then filtered to `pending`. An older pending item disappears. `payload` is also fetched for decided rows that never use it.
- **Fix:** two parallel queries: pending (with `payload`), and decided (`limit(50)`, without `payload`).
- **Risk:** low.

**A25.** P1 · `async-parallel`, `server-cache-react`
- **Where:** `journeys/[id]/page.tsx:57`, `:76-96`, `:98`; `components/sender-details-prompt.tsx:12`
- **Evidence:**
  - Three sequential rounds: the journey, then 7 queries, then `senderDefaults`.
  - Only the approval depends on the journey.
  - `SenderDetailsPrompt` reads `senderDefaults` again. `cache()` can't dedupe it because the signature takes a fresh client on every call.
- **Fix:**
  - Embed `approvals!activation_approval_id(id,status)` in the journey select and run everything in one round.
  - Change to `export const senderDefaults = cache(async (wsId) => …)` with the client created inside.
- **Effect:** 2 fewer round trips and 1 fewer query.
- **Risk:** low.

**A26.** P1 · `server-serialization`, `async-suspense-boundaries`
- **Where:** `journeys/[id]/page.tsx:78-79,106-109`
- **Evidence:** every contact (up to 50k, with embeds) and every suppression is downloaded on every view, just to show counts. The filters already pushed into SQL are applied again in JS.
- **Fix:**
  - Stream the audience block behind its own Suspense.
  - Then add an RPC that returns the eligible and blocked counts.
- **Effect:** steps and enrollments render without waiting for 50k rows.
- **Risk:** low.

**A27.** P1 · `async-parallel` [make-it-happen]
- **Where:** `lib/ai.ts:134-157`, and `aiAccess` at `:30-48`
- **Evidence:**
  ```ts
  const { data: auth } = await supabase.auth.getUser();
  const { data: canEdit } = await supabase.rpc("can_edit_workspace", …);
  const access = await aiAccess(supabase, workspaceId); const key = await apiKeyFor(…);
  ```
- **Fix:**
  - Use the cached `currentUser()` (getClaims).
  - Run `can_edit_workspace` and `aiAccess` together with `Promise.all`.
  - Parallelise the two queries inside `aiAccess`.
- **Effect:** about 3 round trips saved on every AI action: explain, how-to, themes, brief, ask, refine.
- **Risk:** getClaims doesn't notice a session revoked elsewhere until the JWT expires (O4). Coordinate with `feat/make-it-happen`, which edits this file.

**A28.** P1 · `server-cache-*`, `async-parallel`
- **Where:** `insights/page.tsx:87-102`, `:131-134`, `:222`
- **Evidence:**
  - Up to 5,000 feedback texts are fetched and `analyseFeedback()` runs on every render.
  - `aiStatus` only starts after that.
  - `:222` calls `analysis.items.find` inside a loop.
- **Fix:**
  - Persist the analysis snapshot in `reanalyse()` (like `customer_snapshots`) and read that one row. Recompute daily.
  - Start `aiStatus` first.
  - Build a Map for the lookups.
- **Effect:** the page goes from about 5,000 rows plus a CPU-heavy analysis to 1 row, and loses 1–2 round trips.
- **Risk:** medium (schema, O9).

**A29.** P1 · `server-after-nonblocking`
- **Where:** `app/insights-actions.ts:85-89`, `:155-157`, `:178`
- **Evidence:**
  ```ts
  try { await reanalyse(supabase, ws.id); } catch (e) { … } refresh();
  ```
- **Fix:** `after(() => reanalyse(supabase, ws.id).catch(log))`, with the client created before `after()` (the pattern already in `sidebar.tsx:22-26`).
- **Effect:** adding, importing or deleting feedback answers right away.
- **Risk:** low. The page recomputes anyway until A28 lands.

**A30.** P1 · `async-parallel` [settings]
- **Where:** `team/page.tsx:28-47`
- **Evidence:** members, then profiles by id, then invites.
- **Fix:** `Promise.all([members, rpc("workspace_member_profiles"), invites])`. The RPC already exists (`supabase/migrations/20261129330000_performance.sql:471`).
- **Effect:** 2 fewer round trips.
- **Risk:** low.

**A31.** P1 · `async-parallel`
- **Where:** `strategist/page.tsx:36-38`
- **Evidence:**
  ```ts
  const input = await loadBriefInput(…); const brief = buildBrief(input); const [ai, written] = await Promise.all([aiStatus(…), latestRun(…, brief.weekOf)]);
  ```
- **Fix:** compute `weekOf(new Date())` (exported from `packages/plan`) up front and run all three together.
- **Effect:** 1–2 fewer round trips.
- **Risk:** low.

**A32.** P1 · `async-parallel`
- **Where:** `plan/page.tsx:52-68`, `plan/[itemId]/page.tsx:35-46`
- **Evidence:** `aiStatus`, `latestRun` and the latest-audit read wait on rows they don't need. Both pages use `plan_items.select("*")`.
- **Fix:**
  - Start these in the first round.
  - Embed `site_audits(...)`.
  - Name the columns.
- **Effect:** 1–2 fewer round trips each.
- **Risk:** low.

**A33.** P2 · `async-parallel` (one round trip each)
- `experiments/[id]/page.tsx:70-73`: embed the approval and plan item.
- `pages/[id]/page.tsx:34-44` and `pages/[id]/submissions/page.tsx:31-38`: start the counts with the page query.
- `plan/latest-items.ts:11-26` (used by Calendar and New experiment): make it one embed query.
- `ask/page.tsx:57-65`: gate `aiStatus` on `canEdit`, and start the recommendations query in parallel.
- `content-actions.ts:121,139`, `ai-actions.ts:41-46`.
- `measure-actions.ts:100-103`: Search Console and GA are fetched one after the other. Use `Promise.all`; that saves seconds per sync.
- `advisor-actions.ts:73-74`: start `loadInput` before `runAi`.
- `ads/[id]/page.tsx:65-70`.
- `ads-actions.ts:269-287`.
- `team/export/route.ts:25-34`: 29 tables strictly in sequence. Run about 4 at once. [settings]
- `lib/push.ts:103-106`: sequential sends. Use `Promise.all`.

**A34.** P1 · correctness
- **Where:** `app/audit-actions.ts:54-56` with `plan/page.tsx:19` (`maxDuration = 60`); `plan/refresh-while-running.tsx:38-40`
- **Evidence:**
  - `pageSpeed()` has a 90 s timeout (`packages/seo/src/pagespeed.ts:13`), longer than the 60 s function limit.
  - When the function is killed, `fail_site_audit` never runs. The audit stays "running" for 15 minutes.
  - Meanwhile the client calls `router.refresh()` every 5 s, re-rendering the layout and page (8+ queries each time).
- **Fix:**
  - Race `pageSpeed` against the remaining budget (about 15 s), or raise `maxDuration` (O7).
  - Have the poller read the job status through `useJobRequest`, then `refresh()` once when it changes.
- **Risk:** low.

**Also in workspace pages (P2):**
- `forecast/page.tsx:87` recomputes the backtested forecast on every view. Wrap it in `"use cache"; cacheLife("days")`, keyed on its serializable inputs.
- `calendar/[id]/page.tsx:44` lists plan items from every audit, so old audits show duplicates.
- `calendar/page.tsx:62` fetches 1,000 `plan_item_id` rows just to exclude them. Use `.in()` or an anti-join.
- `actions.ts:167-182` `decideApproval` ignores the RPC error [settings]. Return FormState.

#### A35–A37: Shell, onboarding, admin and API

**A35.** P2 · `async-parallel`
- **Where:** `app/workspaces/page.tsx:42-44`
- **Evidence:** `rpc("my_workspace_summaries")` starts after `myWorkspaces()`, which only gates a redirect.
- **Fix:** start both together.
- **Effect:** 1 round trip on agency mode.
- **Risk:** none.

**A36.** P2 · `async-parallel`
- **Where:** `app/app/route.ts:11-13`
- **Evidence:** the `profiles.last_workspace_id` read runs after workspaces load. It is the sign-in landing path.
- **Fix:** read `last_workspace_id` together with the profile in `myWorkspaces` [settings edits that file], or `Promise.all` it with `myWorkspaces()`.
- **Effect:** 1 round trip on every `/app` hit.
- **Risk:** low.

**A37.** P2 · `async-api-routes`
- **Where:** `lib/api/auth.ts:57-62`
- **Evidence:**
  ```ts
  await db.rpc("resolve_api_key", …) … await db.rpc("api_rate_limit_hit", { key: row.key_id })
  ```
  Two round trips before every `/api/v1` and MCP call.
- **Fix:** one `authenticate_api_key(hash)` RPC that resolves the key and counts the hit.
- **Effect:** 1 round trip per API request.
- **Risk:** low (migration).

**Admin console:** in good shape.
- `getWorkspace`, `getWorkspaceSetup` and `adminRole` are wrapped in `cache()`.
- The header and the page share one RPC.
- `isOwner()` reuses the cached role.
- The only nit: `AdminGate` (`admin/gate.tsx:12-16`) awaits `currentUser()` and then `adminRole()`. They can run together.

### B. Bundle

**B1.** P1 · `bundle-conditional`, `bundle-dynamic-imports`
- **Where:** `app/app/[slug]/calendar/[id]/media-field.tsx:7,83`; `app/app/[slug]/settings/brand-fields.tsx:8,36` [settings]
- **Evidence:**
  ```ts
  import { createClient } from "@/lib/supabase/client";
  ```
  Measured: 224.1 KB and 222.8 KB first load, against about 150 for their neighbours.
- **Fix:** `const { createClient } = await import("@/lib/supabase/client")` inside the upload handler, the way `notification-bell.tsx:47` and `use-job-request.ts:66` already do. Optionally preload it on `pointerenter` of the file input (`bundle-preload`).
- **Effect:** about 66–74 KB gz off each route, which takes them to about 155.
- **Risk:** low. The first upload waits for one chunk.
- **Note:** `feat/settings` adds a third static import in `settings/profile/profile-settings.tsx:12` (avatars). Apply the same fix there.

**B2.** P2 · `bundle-conditional`, `bundle-preload` [settings]
- **Where:** `app/app/[slug]/command-palette.tsx` (3.0 KB analyzer, in the shell on every workspace route)
- **Fix:** keep the ⌘K listener and the `PALETTE_EVENT` trigger in a tiny shell, and `import()` the dialog on first open. Preload it on hover or focus of the search button.
- **Effect:** about 3–4 KB gz off all 47 workspace routes.
- **Risk:** low. The first open waits on one chunk.

**B3.** P2 · `bundle-dynamic-imports`
- **Where:** `app/app/[slug]/pages/[id]/edit/editor.tsx`
- **Evidence:** 196.7 KB over the floor, 75.6 of it Puck.
- **Fix:**
  - Optionally load Puck with `next/dynamic(..., { ssr: false })` behind an editor-shaped skeleton, so the header and Save bar paint first.
  - Also, `:112` runs `JSON.stringify(d)` on every change for dirty tracking. Use a version counter instead.
- **Effect:** perceived speed only. The bytes still load.
- **Risk:** low.

**B4.** P2 · `bundle-conditional`
- **Where:** `leads/find-form.tsx`
- **Evidence:** `FundingSearch` (2.8 KB) is imported statically but shown only on `?find=funding`.
- **Fix:** lazy-load it, and turn `ModeSwitch` into `<Link replace scroll={false}>` (see D9).
- **Risk:** low.

**Checked and fine:**
- `@climbos/ads` is tree-shaken: no API client strings appear in client chunks.
- `@climbos/social/validate` is 2.1 KB and needed on Calendar post.
- `packages/leads/directory` reaches the admin client only.
- Icons are per-symbol exports, so there is no barrel cost.
- Sentry is async.
- The public `/p/...` route is 11 KB, because Puck renders on the server.
- No server-only module showed up in client output. The client-dependency scan found only the intentional shared constants listed above.

### C. Caching and Next.js 16

**C1.** P1 · `server-cache-*`, revalidation strategy
- **Where:** 114 `refresh()` calls in `app/*-actions.ts`; 0 `revalidatePath`; 1 `updateTag` (`lib/landing-cache.ts:15`). The layout effect is at `app/app/[slug]/sidebar.tsx:20-27`.
- **Evidence:** every mutation re-renders the current route, including the `[slug]` layout's `Sidebar`. That re-runs `shell_context` plus two `after()` RPCs (`touch_last_seen`, `remember_workspace`) on each save.
- **Fix:**
  - Call `remember_workspace` only when the slug differs from the last one remembered, for example from the `/app` route and the workspace switcher [settings], not from every layout render.
  - Keep `refresh()`, since it is the right tool for user-scoped dynamic data. Do not try to "tag" per-user data.
  - Expect most of the cost to fall away once C2 removes the platform reads.
- **Effect:** 2 RPCs fewer per mutation.
- **Risk:** low. Verify with Supabase logs.

**C2.** P1 · `server-cache-lru` → `"use cache"` + `cacheLife` + `cacheTag`
- **Where:**
  - `lib/ai.ts:45`: `admin.from("platform_secrets").select("provider").eq("active", true)`, on every `aiStatus()` (plan, plan item, ask, insights, settings, strategist) [make-it-happen].
  - `lib/polar.ts:74`: `productMap()`, read on billing and at checkout.
  - `app/journey-actions.ts:38`: `rpc("platform_defaults")`.
  - `lib/outreach-managed.ts:14`: the managed-outreach flag.
- **Fix:**
  - Wrap each admin-client read (it uses no cookies, so it is allowed inside a cache scope) in a function with `"use cache"; cacheLife("hours"); cacheTag("platform-settings")` (or `"platform-secrets"`).
  - Call `updateTag(...)` in the admin actions that write those tables (`admin-setup-actions.ts`, `admin-actions.ts`).
  - Copy the pattern of `app/p/[workspace]/[page]/page.tsx:26` with `lib/landing-cache.ts`.
- **Effect:** one database read per hour per region instead of per request, which removes 1 round trip from about 8 pages.
- **Risk:**
  - A key or setting change isn't seen until the tag is expired, so every write path must call `updateTag`.
  - Never cache secrets' **values**, only which providers are active.

**C3.** P2 · `use cache`, `server-serialization` [settings]
- **Where:** `settings/page.tsx:47`, `components/sender-details-prompt.tsx:24`
- **Evidence:** `timeZoneOptions()` runs about 420 `Intl.DateTimeFormat(...).formatToParts` per render and sends about 420 objects to a client form.
- **Fix:** `"use cache"; cacheLife("hours")`, because offsets change at DST. The [ui-controls] combobox could take the static `TIME_ZONES` and format the offsets lazily.
- **Risk:** low.

**C4.** P2 · `async-suspense-boundaries`, partial prerender [settings]
- **Where:** `app/app/[slug]/sidebar.tsx:20`
- **Evidence:** the whole sidebar (nav links included) waits for `currentUser` + `myWorkspaces` + `shell_context`. The static shell shows only `SidebarSkeleton`, though `NavLinks` needs only the slug.
- **Fix:** render the frame and `NavLinks` outside the data boundary, and suspend only the switcher, bell and account parts.
- **Effect:** the navigation is visible and clickable in the prefetched shell.
- **Risk:** low. `feat/settings` rewrites this file, so hand the finding to that branch.

**C5.** P1 · error handling (`async-suspense-boundaries`)
- **Where:** there is no `error.tsx` under `app/`. Unchecked `{ data }` reads appear at:
  - `leads/companies/page.tsx:106,110,115`
  - `contacts/page.tsx:33`
  - `pipeline/page.tsx:28`
  - `lists/page.tsx:45`
  - `partners/page.tsx:33`
  - and many workspace pages
- **Evidence:** a timeout or an RLS error renders "No companies yet".
- **Fix:**
  - Add `app/app/[slug]/error.tsx` and `app/admin/error.tsx` with a retry button.
  - Add a helper `must(res)` that throws on `error`. `duplicates/page.tsx` already renders `ErrorText`; copy that.
- **Risk:** none.

**Checked and fine:**
- `connection()` sits inside `createClient()`, so nothing user-scoped is prerendered.
- Every page puts its `params` await inside Suspense, so the PPR shells are real.
- The public site's auth holes (`components/site/auth-cta.tsx`) are tiny Suspense islands.
- `after()` is used correctly: the client is created before the callback in `sidebar.tsx` and `notification-actions.ts`.
- `loading.tsx` isn't needed, because each page provides its own skeleton inside Suspense.

### D. Client correctness and re-renders

**D1.** P1 · `rerender-functional-setstate`
- **Where:** `calendar/[id]/media-field.tsx:84,106-107`
- **Evidence:**
  ```ts
  let next = items; … await supabase.storage…upload(…); … next = [...next, {…}]; onChange(next);
  ```
- **Fix:**
  - Change `onChange` to accept an updater and use `setMedia(prev => [...prev, item])` (`editor.tsx:272`).
  - Revoke object URLs on remove and on unmount (`:95`).
  - Key the rows by `m.ref`, not `${m.ref}-${i}` (`:148`).
- **Effect:** no lost alt text, removals or reorders during an upload.
- **Risk:** low.

**D3.** P1 · race, `client-event-listeners` [settings]
- **Where:** `notification-bell.tsx:87`
- **Evidence:**
  ```ts
  } else if (payload.eventType === "UPDATE") { … void reload(); // the count may include rows not in the list
  ```
  "Mark all read" on 30 rows produces 30 UPDATE events. That is 30 reloads, or 60 queries, and the last response to arrive wins even if it is stale.
- **Fix:**
  - Debounce `reload` (about 300 ms).
  - Drop stale responses with a counter.
  - Skip UPDATEs whose `read_at` is already applied locally.
  - Separately, `markNotificationsRead` (`notification-actions.ts:25`) calls `refresh()` though the bell already updated its state optimistically. Make it accept `{ refresh: false }` from the bell.
- **Effect:** 60 queries become 2, and one full RSC refresh is avoided per click.
- **Risk:** low.

**D4.** P1 · race
- **Where:** `lib/use-job-request.ts:74-76`, `:102-104`
- **Evidence:** `poll()` sets `timer = undefined` and then awaits `read()`. A `CHANNEL_ERROR` or `CLOSED` arriving meanwhile sees `!timer` and starts a second polling chain, and `stop()` can't clear the first one's timer.
- **Fix:** add a `polling` guard flag, or a single re-armed timer.
- **Effect:** no doubled polling in the no-Realtime fallback that every job UI uses.
- **Risk:** low.

**D5.** P1 · race [settings]
- **Where:** `command-palette.tsx:109`, `:83`
- **Evidence:**
  ```ts
  if (!ctl.signal.aborted) setLoading(false);
  ```
  An aborted request (keep typing to a term that is cached, or close the palette) never clears `loading`. The keydown listener is also re-added on every open and close.
- **Fix:**
  - Clear `loading` in the effect cleanup, or derive it.
  - Register the global listener once, with a functional `setOpen`.
- **Risk:** low.

**D6.** P1 · a11y
- **Where:** `components/progress.tsx:176`, `:257`
- **Evidence:** `aria-live="polite"` wraps a clock that ticks every 1 s and every 250 ms, so screen readers announce it constantly.
- **Fix:** put `aria-live` on the stage text only, and mark the clock `aria-hidden`.
- **Risk:** none.

**D7.** P1 · `rendering-hydration-no-flicker`, `rendering-conditional-render`
- **Where:** `calendar/calendar-grid.tsx:45-55,63,77`
- **Evidence:** the grid shows "Loading…" until hydration. The Agenda and Grid views are both rendered and one is hidden with CSS, and `groupByDay` copies the arrays on every insert.
- **Fix:** bucket the days on the server in the user's zone, using `user_settings.time_zone` from [settings] `lib/me.ts`. Render only one view, and push into arrays instead of copying.
- **Effect:** the calendar paints on first load with no flicker.
- **Risk:** low once `feat/settings` lands.

**D8.** P2 · `rerender-use-deferred-value`
- **Where:** `ads/campaign-builder.tsx:98-132`, `calendar/[id]/editor.tsx:91-95,269`
- **Evidence:** every keystroke rebuilds the checks, the UTM URL and the `JSON.stringify` across 20 `useState`s.
- **Fix:** run `useDeferredValue(input)` for the summary and validation panes, and consider `useReducer`.
- **Risk:** low.

**D9.** P2 · `"use client"` too high, `js-cache-function-results`
- **Where:** `leads/find-form.tsx:97,123,213`; `leads/funding-search.tsx:75,174`; `leads/page.tsx:27`
- **Evidence:**
  - `ModeSwitch` navigates with `router.replace` where a Link would do.
  - `value={JSON.stringify(c)}` runs on every row on every toggle.
  - `useMemo` never hits, because `shown()` returns a new object each render.
  - An unused `params` Promise is passed to a client component.
- **Fix:**
  - Use `Link`.
  - Build the JSON once at submit.
  - Memoize on `[state, job]`.
  - Drop the prop.
- **Risk:** low.

**D10.** P2 · cleanup
- `admin/directory/upload-dataset.tsx:62-80`: the XHR is never aborted on unmount.
- `admin/setup-form.tsx:16`: the `setTimeout` is never cleared.
- `import-form` and `upload-dataset` `choose()`: picking two files quickly causes an async race.

**D11.** P2 · `rerender-derived-state-no-effect`
- **Evidence:** "browser time zone after hydration" is written as an effect three times: `onboarding/form.tsx:22`, `time-zone-picker.tsx:37` [settings], `journeys/create-journey-form.tsx:15`. `useIsClient` is copied three times: `calendar-grid.tsx:31`, `calendar/[id]/editor.tsx:40`, `pages/[id]/edit/editor.tsx:108`.
- **Fix:** a `lib/use-client-value.ts` with `useBrowserTimeZone()` and `useIsClient()`, built on `useSyncExternalStore`.
- **Risk:** none.

### E. React 19 forms

**E1.** P0 · form semantics, the React 19 auto-reset
- **Where:** 80 `useActionState` calls in 44 files. Worst cases:
  - `leads/outreach/outreach-forms.tsx:135-167`: five email bodies.
  - `journeys/[id]/forms.tsx:92-116`.
  - `(site)/demo/demo-form.tsx` with `app/demo-actions.ts:27`.
  - `components/landing/lead-form.tsx:59`: public visitors.
  - `experiments/new/new-experiment-form.tsx`.
- **Evidence:**
  ```ts
  if (!EMAIL.test(email)) return { error: "Enter a valid email address." };
  ```
  React resets an uncontrolled `<form action>` after any action that doesn't throw, so the visitor's name, email and message are wiped. The team already works around this in `leads/companies/bulk-bar.tsx:124` ("Submitted by hand … so React doesn't reset the form") and `measure/source-picker.tsx:20`.
- **Fix:** do it inside the shared form primitive (F1), choosing one approach (O1):
  - **(a)** Echo the submitted values in `FormState` (`values`) and render `defaultValue={state?.values?.x}`, with the form keyed per submit. This keeps progressive enhancement.
  - **(b)** Submit through `onSubmit` + `startTransition(() => formAction(new FormData(form, submitter)))`, and reset only when `ok`.
- **Effect:** no lost input on validation, rate-limit or database errors.
- **Risk:** medium. It touches every form, so the change should go through F1.

**E2.** P0 · correctness, the same reset
- **Where:** `ads/campaign-builder.tsx:177`, `app/ads-actions.ts:396-398`
- **Evidence:**
  ```tsx
  <input type="radio" name={`special_${key}`} value={v} required />
  ```
  The radios have no `defaultChecked`. When editing, the action returns `{ ok: "Saved." }`, so the form resets and the answers clear. The next "Ask the owner to approve" then fails with "Answer the special ad category questions first."
- **Fix:** pass `initial.specialCategories` and make the radios controlled.
- **Risk:** low.

**E3.** P1 · `useOptimistic` (instant UI)
- **Where:**
  - `approvals/page.tsx:100-109` (approve or reject)
  - `plan/plan-item-parts.tsx:28-41` (Add to my list, Mark done, Not now)
  - `leads/directory/directory-results.tsx:36-43`: one global `pending` disables every row
  - `leads/outreach/outreach-forms.tsx:196` (stop recipient)
  - `leads/duplicates/duplicate-group.tsx` (dismiss)
  - `notifications/list.tsx:13` [settings]
- **Fix:** a small client island per control holding `useOptimistic(status)`. `leads/pipeline/board.tsx:22` is already the reference implementation.
- **Effect:** these actions feel instant instead of waiting 300–800 ms for action plus refresh.
- **Risk:** low. Roll back on `{error}`.

**E4.** P1 · `useFormStatus` (`rendering-usetransition-loading`)
- **Where:** about 37 server-component forms in about 24 files have no pending state, so they can be submitted twice. Examples: `approvals/page.tsx:100-109`, `plan/plan-item-parts.tsx:28-37`, `ask/page.tsx:221`, `journeys/[id]/page.tsx` (5 forms), `calendar/[id]/page.tsx` (4), `leads/outreach/[id]/page.tsx` (3).
- **Fix:** a client `<SubmitButton pending="…">` that wraps `Button` with `useFormStatus` (the model is `sign-in/google-button-client.tsx`). It drops into server forms unchanged.
- **Risk:** none.

**E5.** P2 · `react19-no-forwardref`
- **Where:** `pages/[id]/edit/editor.tsx:33`
- **Fix:** `useContext(SaveContext)` → `use(SaveContext)`. No `forwardRef` exists anywhere in the code.
- **Risk:** none.

### F. Composition and duplication

**F1.** P1 · `architecture-compound-components`, `architecture-avoid-boolean-props`
- **Where:** the form scaffold is hand-rolled in 44 files:
  - 7 local `function Status` copies: `ads/forms.tsx:9`, `insights/forms.tsx:12`, `experiments/[id]/forms.tsx:9`, `outreach-forms.tsx:10`, `company-forms.tsx:22`, `journeys/[id]/forms.tsx:10`, `pages/[id]/forms.tsx:9`.
  - About 45 hand-written `pending ? "…"` labels, and 42 files rendering `state?.error` by hand.
  - `app/admin/action-form.tsx` (used 28 times, all in admin; 9 of them pass the `inline` mode flag).
  - `admin/setup-form.tsx:33-78`, a near copy of `ActionForm` with a `secret` prop added.
  - Four redundant reset-on-ok effects: `pipeline/add-deal-form.tsx:14`, `pipeline/[id]/note-form.tsx:11`, `companies/add-company-form.tsx:14`, `company-forms.tsx:29`.
- **Fix:** move the primitive to `components/action-form.tsx`:
  ```tsx
  <ActionForm action={fn} resetOn="ok" confirm={…} layout="stack" | "row">
    …fields…
    <ActionForm.Submit pending="Saving…">Save</ActionForm.Submit>
    <ActionForm.Message />
  </ActionForm>
  ```
  - A context carries `{ state, pending }`.
  - E1 is fixed inside it.
  - `useActionForm()` gives custom layouts the same behaviour.
  - `ActionForm.Secret` replaces `SetupForm`.
  - `confirm` uses [ui-controls] `useConfirmSubmit`, which also replaces the 11 `window.confirm` sites.
- **Effect:** one place to fix reset, pending and errors, and about 300 fewer lines.
- **Risk:** medium (wide adoption). Land the primitive first.

**F2.** P1 · `rerender-move-effect-to-event`
- **Where:** job follow-up is duplicated five times as `useJobRequest` + `useEffect(() => { if (finished) router.refresh() })`:
  - `lib/use-job-form.ts:20`
  - `plan/run-audit-form.tsx:16`
  - `plan/refresh-while-running.tsx:26`
  - `leads/import/import-job.tsx:16`
  - `leads/companies/bulk-bar.tsx:57`

  The panel switch `waiting ? <JobProgressPanel/> : submitting ? <PendingProgress/> : hint` is copied three times: `find-form.tsx:167`, `funding-search.tsx:128`, `enrich-button.tsx:61`.
- **Fix:**
  - `useJobRequest(id, { onSettled })`, called from `apply()` through `useEffectEvent`.
  - A `<JobOrPending job submitting …/>` component for the panel switch.
- **Risk:** low.

**F3.** P1 · `patterns-explicit-variants`
- **Where:** `leads/companies/page.tsx:233` with `enrich-button.tsx:23,40,52,61`
- **Evidence:** `<EnrichButton … size="sm" compact />` hydrates `useActionState`, `useJobForm`, `useRouter` and `useJobRequest` once per row, on up to 500 rows. `compact` is a mode flag that changes layout and hides the message and progress.
- **Fix:**
  - Split into `<EnrichRowButton>` (a server form with `<SubmitButton>`, followed by one page-level job follower) and `<EnrichPanel>`.
  - Add `content-visibility:auto` to the rows.
- **Effect:** far fewer hooks to hydrate on the busiest table.
- **Risk:** low.

**F4.** P2 · `patterns-explicit-variants`
- **Where:** tabs and segmented controls exist in 4+ styles:
  - Path tab bars: `leads/tabs.tsx`, `admin/workspaces/[id]/tabs.tsx`, `admin/nav.tsx` (two renderers), `nav-links.tsx` [settings], `settings-nav.tsx` [settings, new]. Each has its own active-match rule.
  - Link segmented controls in server pages: `calendar/page.tsx:110`, `money/page.tsx:117`, `insights/page.tsx:57`, `forecast/page.tsx:122,134`, `leads/duplicates/page.tsx:142`.
  - Client segmented controls: `find-form.tsx:82`, `import-form.tsx`.
- **Fix:**
  - `<NavTabs items match="exact|prefix" variant="underline|pill|sidebar">` (client).
  - `<SegmentedLinks>` (server).
  - One `<Segmented>`. Pick between the one in [settings] `settings-controls.tsx` and the [ui-controls] `RadioGroup` (O6).
- **Risk:** low.

**F5.** P2 · `state-lift-state`
- **Where:** pick-and-add result lists are copied three times: `find-form.tsx:122-132,189-226`, `funding-search.tsx:74-83,148-197`, `directory-results.tsx:27-69`.
- **Fix:** a `useSelection<K>()` hook and a `<PickList>` compound component (`Header`, `Row`, `Banner`).
- **Risk:** low.

**F6.** P2 · duplication
- **Stat cards:** about 11 copies in 10 files. Examples: `insights/page.tsx:254` `Stat`, `plan/page.tsx:211` `Metric`, and `admin/shell.tsx:32` `Stat`.
- **Page headers:** `PageHeader` and `PageSkeleton` exist twice (`app/app/[slug]/page-header.tsx`, `app/admin/shell.tsx`).
- **Inline empty states:** about 19 hand-rolled ones in 14 files, beside 42 uses of `EmptyState`.
- **Cards:** 21 hand-rolled `rounded-lg border border-line bg-surface` blocks.
- **Panel:** the disclosure `Panel` in `company-forms.tsx:38-50`. Replace it with [ui-controls] `Disclosure`.
- **Outside-click and Escape dismissal:** hand-rolled five times (`workspace-switcher`, `notification-bell`, `time-zone-picker`, `command-palette`, `sidebar-frame`). Replace with [ui-controls] `Menu`/`Popover`.
- **Fix:** add `<Stat>`, `<EmptyState.Inline>` and one `PageHeader` to `components/`.
- **Risk:** none.

**F7.** P2 · `architecture-avoid-boolean-props` [ui-controls]
- **Where:** `Card interactive` (`ui.tsx:65`, 6 uses)
- **Fix:** split into `<Card>` and `<Card.Link>`.
- **Also:** `admin/settings/limits-form.tsx:1` has `"use client"` with no client API. Drop the directive.

---

## 4. Phase 2 plan

Five packages. Each owns a disjoint file set. If a file needs work from two packages, it belongs to the package listed first, and the other package leaves it alone.

**Order:**
- WP1 lands its primitives (`components/action-form.tsx`, `components/submit-button.tsx`) on day 1, so WP2–WP5 can adopt them in their own files.
- WP1 and WP5 start after `feat/ui-controls` merges.
- WP4's sidebar items go to `feat/settings` or wait for it to merge.

### WP1: Forms and shared primitives
- **Owns:**
  - New files: `components/action-form.tsx`, `components/submit-button.tsx`, `components/stat.tsx`, `lib/use-client-value.ts`.
  - `app/admin/action-form.tsx` and `admin/setup-form.tsx` (both become re-exports of the new primitive).
  - Every `*-form.tsx` and `*forms.tsx` client file **not** listed in WP5.
  - `lib/use-job-form.ts`, `components/progress.tsx`, `app/(site)/demo/*`, `components/landing/lead-form.tsx`.
- **Does:** E1, F1, E4 (the primitive), F2, D6, D11, F6, and the 4 redundant reset effects.
- **Acceptance:**
  - 0 forms lose input when the action returns `{error}`. Test: a vitest + Testing Library test per pattern, plus a manual check of the demo form, Outreach steps and Journey step.
  - Hand-rolled `useActionState` call sites outside `components/` drop from 80 to ≤ 10.
  - Local `Status` copies drop from 7 to 0.
  - `window.confirm` drops from 11 to 0, replaced by [ui-controls] `useConfirmSubmit`.
  - Server forms get `<SubmitButton>`: at least 30 of the 37.
  - The progress clock is no longer inside `aria-live`.

### WP2: Leads and partners data
- **Owns:**
  - Server files under `app/app/[slug]/leads/**`: `page.tsx`, `banner.tsx`, `export/route.ts`, `layout.tsx`.
  - Server files under `app/app/[slug]/partners/**`.
  - `app/leads-actions.ts`, `leads-enrich-actions.ts`, `crm-actions.ts`, `deal-actions.ts`, `duplicates-actions.ts`, `directory-actions.ts`, `partner-actions.ts`.
  - `lib/leads-*.ts`, `lib/lead-import.ts`, `lib/directory.ts`.
  - New migrations for `erase_company_contacts`, `partner_totals`, `has_duplicates` (or a count), and the duplicates display columns.
  - `app/outreach-actions.ts` only after `feat/settings` merges [settings].
- **Does:** A1–A19 and C5 for these pages (error states).
- **Acceptance:**
  - Remove **≥ 8 sequential round trips**: Outreach 2, Directory 1, Lists 1, Company detail 1, Outreach detail 1, Export 1+, `requestBatchApproval` 2.
  - Pipeline, partner totals and the enrichment log are correct with 1,500 seeded rows. Add a pglite test in `tests/`.
  - Companies and People are paginated, with every row reachable.
  - `deleteCompany` makes 1 RPC.
  - The Duplicates banner no longer calls `duplicate_*`.
  - No list page shows an empty state on a query error.

### WP3: Growth pages data
- **Owns:**
  - Server files under `app/app/[slug]/{experiments,journeys,measure,ads,approvals,insights,strategist,plan,ask,calendar,pages,forecast,money}/**`.
  - `app/{journey,insights,experiment,ads,content,ai,advisor,measure,audit,page,social,hold,money}-actions.ts`.
  - `lib/insights.ts`, `lib/strategist.ts`, `lib/journeys.ts`, `lib/push.ts`, `lib/business-profile.ts` (`senderDefaults` → `cache`), `components/sender-details-prompt.tsx`.
  - New migrations: `experiment_totals`, ad campaign totals, the insights snapshot.
  - `lib/ai.ts` `runAi` (A27) only after coordinating with `feat/make-it-happen`.
- **Does:** A20–A34, and C5 for these pages.
- **Acceptance:**
  - Remove **≥ 15 sequential round trips**: journeys/[id] 2, strategist 1–2, insights 1–2, plan 1–2, plan item 1–2, ask 1, experiments/[id] 1, pages/[id] 1, submissions 1, calendar and new experiment 1 each, plus the A33 actions.
  - Remove about 3 round trips per AI action.
  - Experiment verdict, Measure tiles, ads campaign totals, approvals and journey enrollment are correct with more than 1,000 seeded rows. Add tests.
  - Feedback writes return without `reanalyse` (it moves to `after()`).
  - An inline audit can't outlive `maxDuration`.

### WP4: Shell, caching, admin and API
- **Owns:**
  - New files: `app/app/[slug]/error.tsx`, `app/admin/error.tsx`.
  - `lib/supabase/*`, `lib/polar.ts`, `lib/outreach-managed.ts`, the platform-secret read in `lib/ai.ts` (coordinate with [make-it-happen]).
  - The platform-default read in `journey-actions.ts`; WP3 leaves those lines alone.
  - `app/admin-*.ts` (the `updateTag` calls), `app/admin/**` server files.
  - `app/workspaces/page.tsx`, `app/app/route.ts`, `lib/api/*`, `app/notification-actions.ts`.
  - After `feat/settings` merges: `sidebar.tsx` (C1 and C4).
- **Does:** C1–C5 (the helper and the error boundaries), A35–A37, the admin `AdminGate` nit, and the `markNotificationsRead({ refresh: false })` option.
- **Acceptance:**
  - `platform_secrets`, `polar_products`, `platform_defaults` and the managed flag read through `"use cache"` with tags. Every admin write path calls `updateTag`. Add a test that a write invalidates the cache.
  - 0 platform reads per workspace page request, checked in Supabase logs.
  - `remember_workspace` no longer runs on `refresh()`.
  - `/workspaces`, `/app` and the API each lose 1 round trip.
  - `error.tsx` exists for the app and the admin console.

### WP5: Client bundle and interaction fixes
- **Owns:**
  - `calendar/[id]/media-field.tsx`, `calendar/[id]/editor.tsx`, `calendar/calendar-grid.tsx`.
  - `settings/brand-fields.tsx` (or its [settings] successor, plus `settings/profile/profile-settings.tsx`).
  - `ads/campaign-builder.tsx`, `pages/[id]/edit/editor.tsx`.
  - `leads/find-form.tsx`, `leads/funding-search.tsx`, `leads/directory/directory-results.tsx`, `leads/companies/enrich-button.tsx`, `leads/companies/bulk-bar.tsx`.
  - `plan/plan-item-parts.tsx` (the client island), `lib/use-job-request.ts`, `admin/directory/upload-dataset.tsx`.
  - After `feat/settings` merges: `command-palette.tsx`, `notification-bell.tsx`.
- **Does:** B1–B4, D1, D3–D5, D7–D10, E2, E3, E5, F3, F5.
- **Acceptance (measured with `apps/web/.next` after `pnpm --filter @climbos/web build`, using the method in §1):**
  - `calendar/[id]` first load goes from **224.1 to ≤ 160 KB gz**.
  - Settings (and the new `settings/business` and `settings/profile`) go from **222.8 to ≤ 160 KB gz**.
  - The workspace shell delta goes from **about 19.7 to ≤ 16.5 KB** (lazy palette).
  - `pages/[id]/edit` stays ≤ 330 KB gz, and its header paints before Puck.
  - No route regresses by more than 1 KB.
  - Tests:
    - Media upload keeps alt text typed during an upload.
    - Saving a campaign twice keeps its special-category answers, and "Request approval" after "Save" succeeds.
    - "Mark all read" causes ≤ 2 reloads.
    - `useJobRequest` never runs two polling chains (fake timers).
    - Approve, Mark done and Dismiss render optimistically.

**Totals to report at the end of phase 2:**
- **≥ 25 sequential round trips removed** across pages, plus about 3 per AI action.
- **0 silent 1,000-row truncations** on the 9 lists named in A6, A9–A11, A20–A24.
- **About 140 KB gz off the two worst non-editor routes.**
- **0 forms that lose input on error.**

---

## 5. Decisions for the owner

| | Decision | Why it matters |
|---|---|---|
| O1 | How to stop the React 19 form reset: (a) echo values through `FormState`, which keeps no-JS submits, or (b) submit through `onSubmit` with a manual reset on `ok`, which is simpler but needs JS. | Touches all 44 form files. Recommendation: (a). |
| O2 | May workspace-scoped data (the duplicates count) be cached across requests with the service-role client inside `use cache`? | That client bypasses RLS, so membership is checked only by `workspaceBySlug`. Recommendation: no. Use the cheap RPC instead, and keep `use cache` for platform-wide data. |
| O3 | Approve the new migrations: `erase_company_contacts`, `partner_totals`, `has_duplicates`, `experiment_totals`, ad campaign totals, `authenticate_api_key`, the insights snapshot, `companies_not_suppressed`. | Schema changes on production. |
| O4 | Use `getClaims` (local JWT check) instead of `getUser` (network) in `runAi`. | A session revoked elsewhere stays valid until the JWT expires, about 1 hour. RLS still applies. |
| O5 | Pagination UX for Companies and People (a page size of 100 with keyset "Next"), and what "Select all" means past one page. | Visible behaviour change. |
| O6 | Which control set wins: [ui-controls] `Switch`, `Select` and `RadioGroup`, or [settings] `settings-controls.tsx` `Switch`, `Segmented` and `Select`. | Both branches add them. Settle it before merge to avoid two sets. |
| O7 | Raise `maxDuration` for inline audits (cost), or cap PageSpeed at about 15 s (a less complete audit when the worker is off). | A34 |
| O8 | Tell `feat/settings` about B1 (a third static Supabase client import in `profile-settings.tsx`) and C4 (stream `NavLinks` outside the sidebar's data boundary). | That branch owns those files. |
| O9 | Store the insights analysis as a snapshot row, recomputed on write and daily. | A new table and staleness semantics (it lags by up to a day for the "rising" window). |
