# climbOS UX audit (December 2026)

Branch `feat/ux-audit`, from main at c9fe4d20. The owner asked for a deep pass over every part of the UI: everything should make sense and stay simple, with no features lost. Every button and field has to work, every wait needs progress, and the structure has to hold together. This page has the research, the method, every finding with its fix or status, a proposed structure and the decisions that belong to the owner.

## 1. What Apollo, Instantly and Clay do well

From their public product pages and help centres (Apollo's help centre refused automated reads, so its notes come from search snippets and apollo.io pages). These are patterns to learn from, not to copy.

- **Tables.** Clay is a grid. Each column has a show/hide toggle, and clicking a cell opens a side panel with the full value and "add as column". Apollo puts its filters in a left rail beside the table and keeps column order in a view menu. Instantly lets you sort or filter from any column header.
- **Saved views.** Apollo groups saved searches as All / Yours / Favourites / Shared, and can send alerts when new matches appear. A Clay view saves filters, sort and columns together.
- **Filters.** Apollo has a left rail with a live match count and exclude filters. Instantly turns a plain-language AI search into filter chips you can edit (climbOS's smart search already does this).
- **Bulk actions.** Apollo has one "Bulk selection" control: a number, this page, all results or a maximum per company. Instantly's Unibox shows an action bar only once something is ticked.
- **Enrichment status.** Clay shows three states per cell (done, working, failed with a reason), a progress bar per column and one for the whole table. Before a run it shows the estimated credits, rows affected and a per-column breakdown, and it warns only when a run is large. Instantly shows which provider found an email ("show providers") and charges only when one is found.
- **Sequences.** Instantly builds a linear step, wait, step list with versions inside each step, a preview as a real lead and account, test sends, and a short checklist before launch. Apollo adds manual tasks (call, LinkedIn) as steps.
- **Inbox.** Instantly's Unibox has a filter rail (status, campaign, inbox) and AI labels you correct with a thumbs up or down.
- **Onboarding.** Apollo has a role-based "Get started" checklist on Home. Clay's sandbox runs on 10 to 50 sample rows and never sends.
- **Credits.** Clay and Instantly show the estimate on the action itself. Apollo breaks spend down by feature and person.

**Worth learning for climbOS:** cost and row estimates before a run (the manual run dialog already does this); quiet below a threshold; per-record enrichment status with reasons; "try on 10" next to "run all"; one selection model with "select all N matching" (Companies has it); an action bar that appears only on selection (done); saved views of filters, sort and columns; smart search chips (done); a linear sequence editor previewed as a real lead (done); a pre-launch checklist; a getting-started checklist on the Overview.

**Avoid:** Apollo's sprawl (dozens of filters, several credit types), status icons without words, previews you can't act on, and credit numbers that disagree between screens.

## 2. How the audit ran

- A scratch engine (Node runtime, `CLIMBOS_DATA_DIR` on `/Volumes/Corsair/climbos-ux-scratch/data`, dev user, relay unreachable, LAN off), serving the Vite desktop bundle. The workspace was seeded through the app's own REST and RPCs as the signed-in person: 160 companies, 320 people (with email states and phones) and 40 hiring signals. A real map-listings search for dentists in Leeds (free OpenStreetMap and Overture) ran from Find. No paid lookups, no AI calls, no sends.
- **Automated pass:** a Playwright script loads all 96 bundle pages at 1280, 1024 and 390 px and checks `title=` attributes, native controls, corners over 12px, pills with text, horizontal overflow, unnamed buttons, the number of H1s, stray `undefined`/`NaN`, error views, prices, truncated subtitles and console errors. It screenshots every page at 1280 px, and the key pages at 390, 1024, 1280 and 1440 in light plus 1280 and 1440 in dark. Before and after JSON and screenshots are in `/Volumes/Corsair/climbos-ux-scratch/` (`audit-before.json`, `audit-after.json`, `shots/before`, `shots/after`).
- **By hand,** in the browser pane: Find (map search), Companies (selection, bulk bar, Enrich dialog, Filters, row menu), the company page and its Contacts tab, People, the person page, Lists, Opportunities, Signals, Outreach (new campaign, sequence, header actions), the business profile, Admin › Directory at 390 px and every Admin page's screenshot.
- **Static scans** of `apps/web/src` for `title=`, native `<select>`/`<details>`/date/file inputs, `window.confirm`, inline icon SVGs, pills, arbitrary `text-[Npx]` sizes and long page descriptions.

What came back clean: no native browser controls (the hits were Base UI's hidden 1px inputs), no `window.confirm`, no corners over 12px, no inline icon SVGs (the rest are charts, rings and sync glyphs, which are allowed), every page description within one line, no error views, and progress on every long wait checked (map search, the Enrich estimate after 0.5 s, campaign creation).

Not verified (each needs live accounts, AI or a send): Make it happen buttons on the Growth plan after a real site audit, Unibox with real replies, connected mailboxes and warm-up, and the assistant's answers.

## 3. Findings

Severity: **High** means a rule broken or a flow that misleads or loses work; **Medium**, confusing or inconsistent; **Low**, polish. **Status** says whether the item is fixed on this branch or left open.

| # | Page | Issue | Severity | Fix / status |
|---|---|---|---|---|
| 1 | Leads › Companies | The old "Find people and emails" was the primary button in the bulk bar, beside Enrich, and the row menu's only action. Both ran the same website pipeline, but the old one had no estimate, no paid-lookup choice and no buying-intent check. | High | **Fixed.** Removed. The bulk bar has Enrich, Check buying intent and Add to list. Each row's ⋯ menu has Open, Enrich (Re-enrich once enriched) and Check buying intent, all opening the manual run dialog. The import guide's wording points at Enrich. |
| 2 | Leads › People | Emails cut off at 56 characters. No phone, no LinkedIn, no copy. | High | **Fixed.** Full email (breaks only at the @) with the phone under it in one "Email and phone" column, a LinkedIn link under the name, and one-click copy on each. Phone and LinkedIn are read for the page's rows. |
| 3 | Company › Contacts | No phone, and no copy on email or LinkedIn. | High | **Fixed.** Email, phone and LinkedIn are shown in full, each with copy. |
| 4 | Person page | Email cut off in the details rail, LinkedIn hidden behind "Profile", no copy. | High | **Fixed.** Full email (wraps inside the rail), phone and LinkedIn address, each with copy. |
| 5 | Leads › Companies | The Contact column showed only one of email, phone or domain, truncated. | High | **Fixed.** Email and phone in full, each with copy, and the domain under them. |
| 6 | Leads › Find (Map listings, Raised money) | Pressing Find cleared both fields, so what you searched for was gone while the results loaded. | High | **Fixed.** `resetOnSuccess: false` on both search forms. |
| 7 | Every table | Tags wrapped inside their 20px box ("No consent yet" ran to three lines over the row below). | High | **Fixed.** Tags never wrap (`Pill`). |
| 8 | Every table | The frame clipped any cell wider than the panel, so full values were cut off with no way to reach them. | High | **Fixed.** The frame scrolls sideways. |
| 9 | Every page, Leads, Admin | Six `title=` tooltips: the assistant launcher, the "Why suggested" line, tender links, website-activity paths, Local AI model lines and spend bars, model versions. | Medium | **Fixed.** All use the climbOS `Tooltip`. |
| 10 | Business profile, Find, smart search | Toggle chips, Find's "Your buyers" suggestions and profile chips were pills. | Medium | **Fixed.** Chip radius (6px). |
| 11 | 47 files (Outreach, Settings, dialogs, toasts, calendar, controls) | Arbitrary `text-[13px]`, `[15px]`, `[11px]`, `[14px]`, `[16px]` and `[28px]` sizes broke the Named Sizes Rule. | Medium | **Fixed.** Named type tokens (ui, title, caption, body, figure, code). The two 10px glyphs in the 14px sync badge and the "?" tip stay. |
| 12 | Overview › Intelligence | Figure labels cut off ("Open opport…", "Signals this …"), and the weekly chart's twelve date labels overlapped ("14 Sep21 Sep…", "23 Nov30 Nov"). | Medium | **Fixed.** Labels wrap, two figures across, and at most six date labels. |
| 13 | Company page | "Add their website (Edit details)…" showed even when the domain was known; enrichment finds the website from the domain anyway. | Medium | **Fixed.** Shows only without a website or a domain, and says where Edit details is. |
| 14 | Campaign header | "Cancel" read like closing a form, not cancelling the campaign. Send for approval said "Sending…" while it ran and gave no reason when it was off. | Medium | **Fixed.** "Cancel campaign" (danger, same confirmation). The button keeps its label with a spinner. A draft without an email says "Write the first email to send it for approval." |
| 15 | Leads › Settings (390 px) | The alert rows ("Jump of N points", level, switch) overflowed the phone width. | Medium | **Fixed.** The controls wrap. |
| 16 | Admin nav | Seven items shared three icons: Directory, Data and Data sources (database); Platform status, Local AI models and Websites (chart); Settings and Devices (gear); Outreach engine and Managed sending (envelope). | Medium | **Fixed.** Five new Font Awesome Sharp Regular icons (laptop, microchip, plug, server, box-archive) plus globe and paper plane. The map and `icons.tsx` were regenerated from the pack. |
| 17 | Directory empty state, command palette, Admin badge, Audit log | "Staff" (SaaS wording) in the team's own app. | Medium | **Fixed.** "An Owner or Admin…", "Owner and Admin", an "Admin" badge, and "your team and the assistant". |
| 18 | Find results | Map categories showed as raw tags ("dental_clinic"). | Low | **Fixed.** Shown as words ("Dental clinic"). |
| 19 | Tables, details lists | Empty cells mixed hyphens and en dashes. | Low | **Fixed.** One en dash everywhere. |
| 20 | Opportunities | First-run state stacked two secondary buttons. | Low | **Fixed.** Set your offers (primary) and Refresh now in one row. |
| 21 | Business profile | Two "who buys" fields (the plan's sentence and Who buys) with a confusing hint. | Low | **Fixed.** The first is "Your customers, in a sentence", and its hint says what each one is for. |
| 22 | Company page header | The ⋯ menu sat between Create deal and Enrich. | Low | **Fixed.** Enrich, Check buying intent, Create deal, then ⋯. |
| 23 | Manual run dialog | Off-scale title and subtitle sizes. | Low | **Fixed** (part of #11). |
| 24 | Admin › Settings | Per-field Save buttons (Save, Save credits, Save emails, Save limits, Save setting) instead of autosave; raw setting keys; a JSON value editor; plan credit tiers. | High | **Fixed** (`feat/admin-polish`, decision 6). Every field autosaves with Saving / Saved / Couldn't save · Retry (numbers after a pause or on blur, switches and email tags at once, Sending limits as one card); no Save buttons, here or in Data sources. Raw keys, settings without a typed editor (as autosaving JSON) and Add a setting are under "Advanced (raw settings)" (the app's `Disclosure`). Monthly credits per plan is hidden on the Mac. Replacing an existing key and turning on managed sending ask in the app's dialog. |
| 25 | Leads › Duplicates, Admin › Directory duplicates | Merges can't be undone. | High | **Open** (known). Needs a merge log and undo in the engine. See Decisions 7. |
| 26 | Leads › Settings | One page about 7,000 px tall at 1280: scoring, signal weights, watches, opportunity weights, monitoring, alerts, topics. | Medium | **Fixed on `feat/leads-structure`.** A sticky bar with search and jump links to its six sections. |
| 27 | Leads | Nine tabs, with Signals, Intent, Tenders and Opportunities overlapping. Signals has its own Signals / Mentions / Alerts switch, and People sits after Tenders. | Medium | **Fixed on `feat/leads-structure`.** Seven tabs; Intent and Tenders are Signals views; the old addresses redirect. |
| 28 | Company page | Eleven tabs. | Medium | **Fixed on `feat/leads-structure`.** Six tabs; old `?tab=` links open in the right group. |
| 24 | Admin › Settings | Per-field Save buttons (Save, Save credits, Save emails, Save limits, Save setting) instead of autosave; raw setting keys; a JSON value editor; plan credit tiers. | High | **Open.** Needs autosave fields and an "Advanced" disclosure for the raw list. See Decisions 6. |
| 25 | Leads › Duplicates, Admin › Directory duplicates | Merges can't be undone. | High | **Fixed** on `feat/merge-undo`: a merge log with Undo for 30 days on both screens. See Decisions 7. |
| 26 | Leads › Settings | One page about 7,000 px tall at 1280: scoring, signal weights, watches, opportunity weights, monitoring, alerts, topics. | Medium | **Open.** Proposed section nav, see Decisions 4. |
| 27 | Leads | Nine tabs, with Signals, Intent, Tenders and Opportunities overlapping. Signals has its own Signals / Mentions / Alerts switch, and People sits after Tenders. | Medium | **Open.** See Decisions 1. |
| 28 | Company page | Eleven tabs. | Medium | **Open.** See Decisions 3. |
| 29 | Admin | Web-era SaaS pages in the Mac app: Demo requests, Users, Workspaces with plans, credit grants and Change plan, "Workspaces by plan", and a climbos.app URL on each workspace. | Medium | **Open.** See Decisions 5. |
| 30 | All row menus | The icon-only ⋯ buttons have an aria-label but no Tooltip. | Medium | **Open.** Needs the Tooltip to wrap Base UI's menu trigger without breaking it; one shared change in `toolbar.tsx`'s MoreGlyph trigger. |
| 31 | App start | A cold load shows the sidebar skeleton and an empty panel for about 1 s, with no progress or words. | Medium | **Open.** Only on launch or a full reload (in-app navigation keeps the shell). Suggest a panel skeleton with "Opening climbOS…" after 0.5 s. |
| 32 | People, person page | No Add to list or Add to campaign for people (only Enrich and Check buying intent). Apollo and Instantly lead with these. | Medium | **Fixed on `feat/leads-structure`** for People (selection bar). The person page and Find's person sheet are still open. |
| 26 | Leads › Settings | One page about 7,000 px tall at 1280: scoring, signal weights, watches, opportunity weights, monitoring, alerts, topics. | Medium | **Open.** Proposed section nav, see Decisions 4. |
| 27 | Leads | Nine tabs, with Signals, Intent, Tenders and Opportunities overlapping. Signals has its own Signals / Mentions / Alerts switch, and People sits after Tenders. | Medium | **Open.** See Decisions 1. |
| 28 | Company page | Eleven tabs. | Medium | **Open.** See Decisions 3. |
| 29 | Admin | Web-era SaaS pages in the Mac app: Demo requests, Users, Workspaces with plans, credit grants and Change plan, "Workspaces by plan", and a climbos.app URL on each workspace. | Medium | **Fixed** (`feat/admin-polish`, decision 5). The Mac Admin has Overview plus five sections (Team and access, Data, Sending, AI and Macs, System). Demo requests and Users are gone from it, and their old addresses redirect (Users to Team, Demo requests to Overview) through their `page.desktop.tsx`; plans, credits, "Workspaces by plan" and the climbos.app address are hidden on Overview and the workspace pages. The web console keeps all of them. |
| 30 | All row menus | The icon-only ⋯ buttons have an aria-label but no Tooltip. | Medium | **Fixed** (`feat/admin-polish`). `DropdownMenu` gives any icon-only trigger its aria-label as a `Tooltip` (every ⋯ menu, `LinkMenu` included); 18 other icon-only buttons across the app were wrapped (calendar arrows, sheet and dialog close, chip and file remove buttons, the phone top bar, sync center back, Admin workspace arrows). Left for the Leads branch, whose files it owns: Take out of list (company page), Remove technology (Companies filters), the directory search chips and close. |
| 31 | App start | A cold load shows the sidebar skeleton and an empty panel for about 1 s, with no progress or words. | Medium | **Fixed** (`feat/admin-polish`). A startup view in the desktop bundle's `index.html` (shell colour at once, words and bar after 0.5 s): "Loading climbOS" while the code loads, then "Opening your data", then "Opening this page" until the first page's skeletons are gone, or the engine's own step while it is still starting (`GET /__climbos/startup`: "Starting background work", "Starting sync", "Checking your sign-in"), with a slow note per step after 3 s. Step times go to the engine log (`[window] info …: startup 870 ms: code 223 ms, data 339 ms, page 308 ms`). The workspace shell skeleton's panel also shows "Opening your workspace" with a bar instead of a blank panel. |
| 32 | People, person page | No Add to list or Add to campaign for people (only Enrich and Check buying intent). Apollo and Instantly lead with these. | Medium | **Open** (a new action, so not added here). |
| 33 | Settings › Team (scratch only) | With the relay unreachable it says "Sign in with Google first." to a signed-in person. | Low | **Open.** Wording for the offline case: "Can't reach the climbOS cloud right now. Try again in a minute." |
| 34 | Companies › Filters | The popover anchors to the right edge instead of under the Filters button, and scrolls a long way. | Low | **Fixed** (`dec-leftovers`, see docs/ux-audit-1.5.md finding 18). |
| 35 | Campaign sequence | The editor shows raw `{{company\|your team}}` and suggests `{a\|b}`; DESIGN asks for merge-field tags and no spintax. | Low | **Fixed** (`dec-leftovers`, see docs/ux-audit-1.5.md finding 18). |
| 36 | Find results | Addresses arrive in capitals from the source ("455 STREET LANE, LEEDS"). | Low | **Fixed** (`dec-leftovers`, see docs/ux-audit-1.5.md finding 18). |
| 37 | Overview | For a team whose top priority is leads, the first block is "Start with your website" (site audit). | Low | **Fixed on `feat/leads-structure`.** B2B, software and agency workspaces open with leads. |
| 38 | Campaign pages | The campaign name is an H2 under the Outreach H1, and there are two tab rows (Outreach, then campaign). | Low | **Fixed** (`dec-leftovers`, see docs/ux-audit-1.5.md finding 18). |

**Totals:** 38 findings (10 High, 16 Medium, 12 Low). Fixed: 27 (9 High, 12 Medium, 6 Low). Open: 11 (1 High, 4 Medium, 6 Low). Findings 24, 29, 30 and 31 were fixed on `feat/admin-polish` after the audit.

## 4. Proposed structure

Built so far: the Admin nav groups and hiding the web-only pages on the Mac (`feat/admin-polish`). The rest is the shape the open items point to.

**Sidebar (workspace)**
- Overview, Ask climbOS
- **Leads** (first, since finding and enriching leads comes first), **Outreach**, then Growth plan, Partners, Ads
- Engage: Journeys, Content, Landing pages
- Understand: Measure, Money, Forecast, Customer insights, Experiments
- Approvals and Notifications at the bottom, as now

**Leads tabs** (7 instead of 9): Find · Companies · People · Lists · Opportunities · Signals · Pipeline. Signals gets a view switch: All signals · Intent · Tenders · Mentions · Alerts. Intent is a scored view of the same evidence, and tenders are a signal kind with deadlines. Duplicates and Settings stay as page actions.

**Company page tabs** (6 instead of 11): Overview · People · Signals and intent (Intent, Signals, Opportunities) · Company data (Company data, Technologies, Infrastructure, Financials, Digital presence, as sections) · Deals · History.

**Leads › Settings:** a left section nav like Settings has: Scoring · Buying signals · Watches · Opportunities · Monitoring and alerts · Topics.

**Admin nav, grouped:**
- Team and access: Team, Audit log
- Data: Directory, Data, Data sources, Websites
- Sending: Outreach engine, Managed sending
- AI and Macs: Local AI models, Devices, API keys
- System: Settings, Platform status

In the Mac app, hide the web-only pages (Demo requests, Users, Workspaces' plans and credits).

**Naming:** "People" everywhere (not Contacts in the URL and headings), "Enrich" for the one enrichment action, and "Owner or Admin" rather than staff.

## 5. Decisions for the owner

**The owner approved all nine (2026-12-02).** 1–4, 8 (People) and 9 are built on `feat/leads-structure` (see 5a). 5 and 6 (Admin) and 7 (undo merges) are with other branches.

Each item changes the navigation, merges pages or removes something. Nothing here was built. My recommendation is first.
Each item changes the navigation, merges pages or removes something. The owner approved 5 and 6, now built; the rest is not. My recommendation is first.

1. **Fold Intent and Tenders into Signals (Leads tabs 9 → 7) and put People next to Companies.** *Recommend yes.* The three show the same evidence in different cuts. A view switch inside Signals keeps every feature and halves the tab row.
2. **Lead the Overview with leads for B2B workspaces.** *Recommend yes:* hot companies and top opportunities first, then the website check. Keep the website hero first for local and online-store businesses.
3. **Group the company page's 11 tabs into 6.** *Recommend yes.* Same content, fewer places to look; company data becomes sections on one tab.
4. **Give Leads › Settings a section nav.** *Recommend yes.* No setting is removed; a 7,000 px page becomes six short ones.
5. **Built** (`feat/admin-polish`). **Hide the web-era SaaS pages in the Mac Admin** (Demo requests, Users, workspace plans and credit grants, "Workspaces by plan") **and group the Admin nav into five sections.** *Recommend yes.* They describe climbos.app customers, not the team's own app, and plan tiers bring prices back into view. Keep them in the web build.
6. **Built** (`feat/admin-polish`). **Rework Admin › Settings:** autosave every field, move the raw key list and JSON editor behind "Advanced (raw settings)", and drop "Monthly credits per plan" from the Mac. *Recommend yes.* The autosave rule then holds everywhere and the page stays simple for Admins.
7. **Undo for merges** (Leads › Duplicates and Admin › Directory). *Recommend building it next:* a merge log with the pre-merge records and a 30-day Undo. Until then, the confirmation should say plainly that a merge can't be undone.
5. **Hide the web-era SaaS pages in the Mac Admin** (Demo requests, Users, workspace plans and credit grants, "Workspaces by plan") **and group the Admin nav into five sections.** *Recommend yes.* They describe climbos.app customers, not the team's own app, and plan tiers bring prices back into view. Keep them in the web build.
6. **Rework Admin › Settings:** autosave every field, move the raw key list and JSON editor behind "Advanced (raw settings)", and drop "Monthly credits per plan" from the Mac. *Recommend yes.* The autosave rule then holds everywhere and the page stays simple for Admins.
7. **Undo for merges** (Leads › Duplicates and Admin › Directory). *Recommend building it next:* a merge log with the pre-merge records and a 30-day Undo. Until then, the confirmation should say plainly that a merge can't be undone. **Done** (owner approved; branch `feat/merge-undo`, 2026-12-02): a merge log under both duplicates screens with Undo for 30 days, single merges and whole bulk batches, synced to the team's Macs, in the audit log, and the assistant's `undo_merge`. Every merge confirmation says "You can undo this for 30 days in the merge log". See HANDOFF.
8. **Add "Add to list" and "Add to campaign" for people** (People bulk bar, person page, Find's person sheet). *Recommend yes.* It is the step every comparable product puts next to Enrich, and it saves a trip through Companies.
9. **Remove the now-unused enrichment code** (`EnrichButton`, `enrichSelected`, `enrichCompany`). *Recommend yes, after checking that the assistant's tools no longer call them.* They are left in place on this branch.

### 5a. Built on `feat/leads-structure`

- **Leads tabs (decision 1):** Find, Companies, People, Lists, Opportunities, Signals, Pipeline. Signals has five views: Signals, Intent, Tenders, Mentions, Alerts (`?view=`). Each view keeps its own filters, sort, smart search, profile chips, Re-check and assistant rows. `/leads/intent` and `/leads/tenders` redirect to their view with the same filters. Links from the Overview, the command palette and the assistant point at the views. The view switch has five options, one more than DESIGN's segmented-control limit; it scrolls sideways on a phone.
- **Overview (decision 2):** B2B, software and agency workspaces (from the business profile's kind of business, otherwise its who-buys models) open with Hot this week and Intelligence, which hold the hot companies and top opportunities with their "why suggested". Shops and local businesses keep the website check first (`lib/overview-order.ts`).
- **Company page (decision 3):** six tabs: Overview, People, Signals and intent (Intent, Signals, Opportunities), Company data (Details, Technologies, Infrastructure, Financials, Digital presence), Deals (new: the company's deals) and History. A group with several sections has a switch. Every old `?tab=` address opens its section in the right group, and `?tab=people` and `?tab=intel` work too.
- **Leads › Settings (decision 4):** a sticky bar with a search box (matches titles, labels and help) and jump links to Lead scoring, Similar customers, Buying signals, Opportunities, Monitoring and alerts, and Topics. No setting moved.
- **People (decision 8):** Add to list (lists hold companies, so the people's companies go on it) and Add to campaign (a draft, or a new one; nothing is sent before approval) in the selection bar beside Enrich and Check buying intent.
- **Old enrich code removed (decision 9):** `EnrichButton`, `enrichSelected` and `enrichCompany` (server actions and desktop twins), the inline enrichment helper and its limit. Neither the assistant's tools nor any twin used them.
- **Assistant:** the page context carries Signals' view and a company's tab. `smart_search` reads and opens Intent and Tenders under Signals. `navigate` sends the old addresses to the views and lists the new structure. `open_record` takes a company section.

## 6. Screenshots

Before, then after, at 1280 × 860 (light):
- Companies with a row ticked: `/Volumes/Corsair/climbos-ux-scratch/shots/before/key-companies-bulk-bar.jpg` → `/Volumes/Corsair/climbos-ux-scratch/shots/after/key-companies-bulk-bar.png`; row menu `/Volumes/Corsair/climbos-ux-scratch/shots/after/key-companies-row-menu.png`
- People: `/Volumes/Corsair/climbos-ux-scratch/shots/before/key-people.jpg` → `/Volumes/Corsair/climbos-ux-scratch/shots/after/key-people.png`
- Company › Contacts: `/Volumes/Corsair/climbos-ux-scratch/shots/before/key-company-contacts-tab.jpg` → `/Volumes/Corsair/climbos-ux-scratch/shots/after/key-company-contacts-tab.png`
- Person: `/Volumes/Corsair/climbos-ux-scratch/shots/before/key-person.jpg` → `/Volumes/Corsair/climbos-ux-scratch/shots/after/key-person.png`
- Overview: `/Volumes/Corsair/climbos-ux-scratch/shots/before/app_ws@1280.png` → `/Volumes/Corsair/climbos-ux-scratch/shots/after/key-overview.png`

Every page, before and after: `/Volumes/Corsair/climbos-ux-scratch/shots/{before,after}/` (`<route>@<width>[-dark].png`).

Admin polish (`feat/admin-polish`), before and after, in `/Volumes/Corsair/climbos-admin-scratch/shots/{before,after}/`: `admin@<width>`, `admin_settings@<width>` (390, 1024, 1280, 1440; 1280 dark, and 1440 dark after), `admin_workspaces@1280`; after only: `settings-advanced-open.png`, `settings-replace-confirm.png`, `settings-autosave-saved.png`. Cold start frames every 150 ms at 4-6× CPU throttling: `before/cold/` (blank panel at 468 ms) and `after/cold/` (the startup view at 773 ms).
