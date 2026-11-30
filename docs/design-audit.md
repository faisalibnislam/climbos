# climbOS design audit (phase 1)

Date: 30 Nov 2026. Scope: the signed-in app (both workspaces, every page), the admin console, the public site, sign-in and onboarding, all on `main` at `f46c1aa`. The system this audit measures against is [DESIGN.md](../DESIGN.md). Phase 2 implements the fixes, and the plan is at the end.

**Method.** The design review ran in this context: every page at 1280 px, and the key pages at 1440, 1024 and 390 px, in the built-in browser against the dev server, alongside a reading of `globals.css`, `components/ui.tsx` and the page files. The deterministic detector ran separately in an isolated sub-agent: `impeccable detect` on `apps/web/src` (399 files) and URL scans of the public pages at 1280 and 390. Its source scan found nothing, because it only regex-matches source; its URL scans found the contrast problems listed under Foundations. Hover, key-press and popover states could not be driven because the pane was hidden for part of the run. For those (command palette, notification popover, tooltips) the findings come from the code.

**Screenshots** are in `/private/tmp/claude-501/design-audit/` (72 files). Names follow `app-<page>-<width>`, `admin-<page>-<width>` and `site-<page>-<width>-full`. App captures are 800 px wide renders of the stated viewport. Site captures are full-page at real size.

**Severity.** P0 means broken or embarrassing. P1 means clearly below the bar. P2 means polish.

**Already being fixed elsewhere.** Findings marked **[covered: ui-controls]**, **[covered: settings]**, **[covered: make-it-happen]** or **[covered: plan items]** are handled by the in-flight branches `feat/ui-controls` (custom controls, radius tokens, confirm, toast, tooltip, form validation), `feat/settings` (sidebar, account menu, Settings with autosave, workspace logos), `feat/make-it-happen` (run screen) and the plan-items fix. Phase 2 should verify those, not redo them. Where a covered finding still has an uncovered part, the uncovered part is spelled out.

---

## Audit health score

| # | Dimension | Score | Key finding |
|---|---|---|---|
| 1 | Accessibility | 2 | `fg-3` text at 2.7:1 and `fg-2` at 4.4:1 across the app. The focus ring is about 1.8:1. 26 `title=` tooltips |
| 2 | Performance | 3 | Fine for the UI layer. Full-shell skeleton on workspace switch; `animate-ping` and `animate-pulse` run indefinitely |
| 3 | Theming | 3 | Tokens are used almost everywhere (only 6 stray palette classes outside customer landing pages), but there is no type scale (575 arbitrary sizes) and radii run up to 20 px |
| 4 | Responsive | 2 | Companies table clipped at 1024. Insights field row clipped at 1024 and 1280. Pricing table hides 3 of 5 plans at 390. Sidebar items hidden at 800 px tall |
| 5 | Implementation integrity | 2 | Four tab styles, three toggle styles, cards in cards, pill tags, native controls on almost every form |
| **Total** | | **12/20** | **Acceptable: significant work needed** |

**Verdict.** The identity is sound and restrained: grey levels, hairlines, the lime action and sage success all work, and nothing is loud or off-brand. What lets it down is that each page invents its own toolbar, tabs, empty state and width. Type and secondary text are too small and too faint to feel finished, and the most important moment in the product, approving work, looks like a debug list. The fixes are mostly systemic. A real set of primitives (page header, toolbar, data table, tabs, segmented control, empty state, approval card) plus the token changes in DESIGN.md will lift every page at once.

Counts: **9 P0, 53 P1, 26 P2** (88 findings).

---

## Foundations (cross-cutting)

**F-1 [P0] Secondary and tertiary text fail contrast.** `--fg-2` (58%) is 4.4:1 on white and 4.2:1 on shell. `--fg-3` (42%) is 2.7:1 but carries real sentences: helper text, table sub-lines, empty-cell meta, stat labels, the home H1's grey phrase and the pricing table sub-labels. The detector flagged the same tokens on every public page (`site-home-1280-full.png`, `site-pricing-1280-full.png`).
*Why:* small, faint grey text makes the whole app read as unfinished and fails WCAG AA for most of its copy.
*Fix:* `--fg-2` goes to 64% and `--fg-3` to 54% (DESIGN.md Colors). Then move every readable `text-fg-3` to `text-fg-2` (The Readable Grey Rule). Re-check the dark values.
*Files:* `apps/web/src/app/globals.css`, then a sweep of `text-fg-3` in `apps/web/src/app/**`.

**F-2 [P0] The focus ring is nearly invisible.** `:focus-visible` is leaf at 70% alpha (about 1.8:1 against white) with a forced `border-radius: 8px` that mismatches round and small elements.
*Fix:* a 2 px solid `sage` outline, offset 2 px, that inherits the element's radius. Fields use the sage border plus a 20% sage ring.
*Files:* `globals.css`, `components/ui/styles.ts` (on `feat/ui-controls`, which already drops the forced radius).

**F-3 [P1] No type scale.** There are 575 arbitrary sizes (`text-[13px]` 444 times, plus 15, 11, 14, 10, 16, 17, 22, 26, 28, 34, 36, 40 and 52 px). The H1 is 20 px and card titles are 13 px medium, so hierarchy between page, section and row is flat (`app-strategist-1280.jpg`, `app-plan-item-1280.jpg`).
*Fix:* add the eleven type tokens as Tailwind `--text-*` theme values (DESIGN.md Typography) and replace the arbitrary sizes. The H1 becomes 22/600 and section titles 14/600.
*Files:* `globals.css`, `components/ui.tsx`, every page.

**F-4 [P1] Figures and words set in JetBrains Mono.** `.figure` puts mono on stat values, and it also catches words: "Steady", "0 of 1 done", the experiment sample size and emails in People (`app-plan-1280.jpg`, `app-strategist-1280.jpg`, `app-leads-people-1280.jpg`). Mono digits look like code, not money or visits.
*Fix:* figures become Inter 600 with tabular figures. Mono only for code, URLs and CSV samples. This is an owner decision (see the end), with Inter recommended.
*Files:* `globals.css` (`.figure`), `measure/page.tsx`, `money/page.tsx`, `plan/page.tsx`, `strategist/page.tsx`, `workspaces`, `leads/contacts/page.tsx`.

**F-5 [P1] Four tab styles and three toggle styles.** Underline tabs (Leads), boxed tabs (Forecast, Demo requests), dark-filled toggles (Find sources, Import, Duplicates, "All companies") and light segmented controls (Month/Week, Insights, Money ranges) (`app-leads-find-1280.jpg`, `app-forecast-1280.jpg`, `app-leads-import-1280.jpg`, `admin-demo-requests-1280.jpg`).
*Fix:* one `Tabs` (navigation) and one `SegmentedControl` (view switch) as specified in DESIGN.md Components. Retire the dark fill.
*Files:* `components/ui.tsx` (new), `leads/tabs.tsx`, `leads/find-form.tsx`, `leads/import/import-form.tsx`, `leads/duplicates`, `leads/companies/page.tsx`, `forecast/page.tsx`, `admin/demo-requests`.

**F-6 [P1] Tags, suggestion chips and filter chips are pills.** `Pill` and the `ComingSoon` items are `rounded-full`, and so are Ask suggestions, Connections "Connect something else", the home features list, pricing top-ups and the company filter chips. **[covered: ui-controls]** for `Pill`, `ComingSoon` and the radius clamp. The page-level chips (Ask, Connections, site) are not covered.
*Fix:* chip radius per the Pill Restraint Rule. Suggestion chips become secondary buttons.
*Files:* `ask/ask-forms.tsx`, `connections/page.tsx`, `(site)/page.tsx`, `(site)/pricing/page.tsx`, `leads/companies/page.tsx`.

**F-7 [P0] Native browser UI everywhere.** 58 native selects (with the chevron pushed to the far right), 9 date and time inputs (the "mm/dd/yyyy" picker on Content, Insights and admin), 33 native checkboxes and radios, 2 native file inputs ("Choose File No file chosen" on Import and Insights), 11 `window.confirm` calls, 26 `title=` tooltips, `<details>` markers ("▶ Disconnect Google...") and textarea resize grips (`app-content-calendar-1280.jpg`, `app-insights-1280.jpg`, `app-leads-import-1280.jpg`, `app-measure-1280.jpg`). **[covered: ui-controls]**, including the native sweeps for leads, marketing and admin that are running now.
*Remaining:* `<details>` disclosures in Measure and Company detail, and textarea `resize` grips. Add `resize-none` or a custom grip, and use the Disclosure component.

**F-8 [P1] Radii up to 20 px, with nesting violated.** The app panel, command palette, sign-in and onboarding cards are `rounded-xl` (20 px). Cards are 14 px. **[covered: ui-controls]** (scale and clamp). *Remaining:* `components/landing/blocks.tsx` `rounded-2xl` is on customers' own pages, which is fine, but the climbOS chrome around it is not.

**F-9 [P1] Cards inside cards.** Find option tiles sit in a card in a card. The Outreach "Before your first email" sits in the page next to "Settings". Insights forms sit in a card with an inner divider. "Paid email lookups" is a fieldset inside the scoring form (`app-leads-find-1280.jpg`, `app-leads-scoring-1280.jpg`).
*Fix:* The No Card In Card Rule. Inner groups become a divider or a `surface-2` inset.

**F-10 [P1] Inconsistent content width.** Lists and Connections cap at about 530 px, Import at about 750 px, and other pages run to the full panel. At 1440 the Overview's "Do this next" body runs about 140 characters per line (`app-leads-lists-1280.jpg`, `app-connections-1280.jpg`, `app-overview-1440.jpg`).
*Fix:* the three widths in DESIGN.md Layout (full for data, 1200 for dashboards, 720 for forms, 72ch for text), applied through a `PageBody` wrapper.

**F-11 [P1] Page descriptions wrap to 2 or 3 lines and carry rules or legal copy.** This affects Ask, Lists, Directory, Duplicates, Outreach, Journeys, Content, Experiments, Onboarding and admin Demo requests (`app-ask-1280.jpg`, `app-leads-directory-1280.jpg`, `app-leads-outreach-1280.jpg`, `app-experiments-1280.jpg`).
*Fix:* rewrite to one line each (DESIGN.md Voice). Move caveats into field helpers or an info tooltip. Make `PageHeader` truncate with a tooltip as a safety net.

**F-12 [P1] Motion is a single ease with the wrong defaults.** Buttons press with `translate-y-px`. Interactive cards lift on hover. The command palette animates in on Cmd+K (`pop 140ms`). The notification popover has no enter or exit and no origin. `animate-ping` runs indefinitely on the progress dot. Reduced motion kills every transition to 0 ms, including the fades that show state.
*Fix:* the motion tokens and rules in DESIGN.md Motion. Concretely:

| Before | After | Why |
| --- | --- | --- |
| `active:translate-y-px` on buttons | `active:scale-[0.97]` with `transition: transform 120ms var(--ease-out)` | Press feedback should read as a press, not a nudge |
| `hover:-translate-y-px hover:shadow-sm` on `Card interactive` | `hover:border-line-3 hover:shadow-sm`, gated by `@media (hover:hover)` | Cards are hovered tens of times a day, and movement there is noise |
| Command palette `animate-[pop_140ms]` | No animation on open; scrim fade only, 100ms | It is keyboard-opened and used many times a day |
| Notification popover appears instantly with no origin | Opacity plus `scale(0.97)`, 160ms in and 120ms out, `transform-origin` at the bell | Popovers should grow from their trigger |
| `animate-ping` on the current-step dot | 2s opacity breath, off under reduced motion | Infinite pings pull the eye from the content |
| `animate-pulse` skeleton blocks | 1.6s gradient sweep, static under reduced motion | Pulse flashes the whole region |
| Global `transition-duration: 0ms !important` under reduced motion | Remove transforms, keep 120ms opacity | Reduced motion means gentler motion, not none |
| `transition` (bare) in `landing/blocks.tsx:39,215` | Name the properties | Avoid animating layout by accident |
| Progress bar `duration-700 ease-out` | `600ms var(--ease-out)` | Same feel, on the shared curve |

*Files:* `globals.css`, `components/ui.tsx`, `components/ui/styles.ts`, `command-palette.tsx`, `notification-bell.tsx`, `components/progress.tsx`, `page-header.tsx`.

**F-13 [P2] Scrims use raw black** (`bg-black/25` and `bg-black/30`), and one page uses `bg-white`. *Fix:* the `--scrim` token. *Files:* `command-palette.tsx`, `sidebar-frame.tsx`, `journeys/[id]/page.tsx`.

**F-14 [P1] Lime-tinted disabled buttons read as active.** "Get recommendations", "Enrich selected" and "Save key" show a pale lime that looks clickable (`app-ask-1280.jpg`, `app-leads-companies-1280.jpg`). *Fix:* disabled buttons use 45% opacity of their real variant, and a disabled primary only appears where the next step is obvious. Bulk actions only appear on selection (Data table).

---

## App shell

**SH-1 [P0] Sidebar items are hidden at 1280x800.** At 800 px tall the "Understand" group ends at Forecast. Customer insights, Experiments and Strategist sit under "Admin console" with no scroll cue (`app-plan-1280.jpg` compared with `app-overview-1440.jpg`). At 1024x768 even Forecast is cut. **[covered: settings]** (new sidebar). *Acceptance for that branch:* every nav item is reachable and visibly scrollable at 1280x800 and 1024x768, and the account block stays pinned.

**SH-2 [P1] Workspace switch blanks the whole app.** Switching shows a full-shell skeleton, including the sidebar (`app-loading-skeleton-switch-1280.jpg`). *Fix:* keep the sidebar mounted across workspace routes and skeleton only the panel (DESIGN.md Loading). *Files:* `app/app/[slug]/layout.tsx`, `sidebar.tsx`. Coordinate with `feat/settings`.

**SH-3 [P1] Workspace logos are missing from the switcher.** The menu lists names only, and the trigger shows a letter (`app-workspace-switcher-1280.jpg`). **[covered: settings]**.

**SH-4 [P1] The mobile panel wastes width.** At 390 the panel is inset with a 20 px radius and then padded again, leaving about 330 px for content (`app-overview-390.jpg`). *Fix:* full-bleed panel below 640 px and a 16 px gutter. *Files:* `app/app/[slug]/layout.tsx`, `page-header.tsx`.

**SH-5 [P2] The command palette is 20 px round and animates on Cmd+K.** See F-12. *Files:* `command-palette.tsx`.

**SH-6 [P2] Sign-out is an icon with `title=`.** **[covered: settings]** (account menu).

## Overview

**OV-1 [P1] A text fact sits in a stat tile.** "Website: livoform.com" shares the row with two numbers, so the row reads unevenly (`app-overview-livoform-1280.png`). *Fix:* stat tiles hold numbers only. Move the website into the header description or a details row.

**OV-2 [P1] The page goes empty below the fold, and the meta line is a middle-dot string.** "Livoform · Software or subscription · Goal: 200 new paying teams a month" (`app-overview-livoform-1280.png`). *Fix:* the header becomes "Good to see you, Faisal" with the goal as the one-line description. Below it, a two-column dashboard: "Waiting for you" (approval cards preview) and "This week" (plan items plus the strategist brief, see ST-1). Cap the width at 1200.

**OV-3 [P1] The first run shows zero tiles, and the CTA is a text link.** QA Second shows "0, 0, example.com" and "Open growth plan →" as the only action (`app-overview-empty-qa-second-1280.jpg`). *Fix:* a first-run empty state with one primary button, "Check my website", that starts the audit in place and hands over to the progress panel. Hide the zero tiles.

**OV-4 [P2] "Do this next" truncates the reason mid-sentence at 1024 and runs about 140 characters at 1440** (`app-overview-1024.jpg`, `app-overview-1440.jpg`). *Fix:* clamp to 2 lines with a 72ch max.

*Files:* `app/app/[slug]/page.tsx`.

## Ask climbOS

**AK-1 [P1] Technical, dead-end disabled state.** "AI isn't set up for this workspace yet" next to a pale lime "Get recommendations" (`app-ask-1280.jpg`). Customers must not see setup state. *Fix:* the copy "Recommendations aren't available yet. We're finishing this on our side." The button stays secondary-disabled and the form stays usable for drafting.

**AK-2 [P1] Duplicate empty state and an empty right column.** An "Ask your first question" card sits below the form while "Your questions" says the same thing in faint text. *Fix:* remove the lower card. The right rail shows example outcomes or is hidden until there is history.

**AK-3 [P2] Suggestion chips are pills** (F-6). The description is 2 lines (F-11).

*Files:* `ask/page.tsx`, `ask/ask-forms.tsx`.

## Growth plan

**GP-1 [P1] A domain input and "Run audit" sit in the page header.** That is a form in the header, and it is ambiguous whether it re-audits or changes the site (`app-plan-1280.jpg`). *Fix:* the header action becomes "Check again" (secondary). Changing the website lives in Settings.

**GP-2 [P1] The item metadata string is jargon.** "visits from search: +0.2%–0.8% · Quick · medium confidence" (`app-plan-1280.jpg`, `app-plan-item-1280.jpg`). *Fix:* tags for effort ("Quick") and confidence ("Fairly sure"), and impact as "Up to 0.8% more visits from search". On the item page, use the details list with sentence-case values.

**GP-3 [P2] "AI help is coming soon." repeats** on the plan, the plan item and the strategist. *Fix:* show it once per page, as a neutral banner, or not at all.

**GP-4 [P1] Duplicated plan items.** **[covered: plan items]**.

*Files:* `plan/page.tsx`, `plan/plan-item-parts.tsx`, `plan/[itemId]/page.tsx`, `plan/run-audit-form.tsx`.

## Leads (all tabs)

**LD-1 [P0] The Companies table overflows at 1024.** The Tools column and the "Enrich" row buttons are clipped off the right edge (`app-leads-companies-1024.jpg`). *Fix:* Data table pattern, with row actions in a "..." menu, column priorities, and Tools as P3.

**LD-2 [P0] The Companies toolbar is a pile of controls.** An inline add-company form, Import CSV, two text-link exports, Scoring, an "All companies" dark chip, seven filter inputs on two jagged rows, a separate "Filter" submit, and a permanent bulk bar with disabled buttons (`app-leads-companies-1280.jpg`). At 390 it is a full screen of controls before the first row (`app-leads-companies-390.jpg`).
*Fix:* Data table toolbar: search, then a Filters popover with a count badge, then the saved-list segmented control or menu, then a sort menu and the primary "Add companies" (menu: type one, import CSV, find). Export goes in a "..." menu. The bulk bar appears on selection.

**LD-3 [P1] Ten destinations across eight visible tabs, and two are hidden.** Scoring and Duplicates have no tab, so you lose your place there (`app-leads-scoring-1280.jpg`, `app-leads-duplicates-1280.jpg`). This is an owner decision (see the end). Recommended: Find (with Directory and Import as sources), Companies, People, Lists, Pipeline. Duplicates and Scoring become Companies actions, and Outreach moves out to the new Outreach area.

**LD-4 [P1] Directory shows "Nobody matches" before any search.** It also carries legal copy in the description, and the narrow filter inputs truncate their placeholders ("Company or dor") (`app-leads-directory-1280.jpg`). *Fix:* a pre-search prompt state, a one-line description, and filter fields at 160 px or more.

**LD-5 [P1] The Find page stacks a card of option tiles in a card, then a source toggle, then an empty state** (`app-leads-find-1280.jpg`). Titles in the option tiles wrap to 2 lines at 1280. *Fix:* option tiles become the choice tiles pattern (one row, short titles). The search form follows the chosen tile, and the empty state lives where the results will appear.

**LD-6 [P1] Lists has duplicate CTAs and a floating footnote.** "Go to companies" and "Pick companies" do the same thing, and "Deleting a list keeps its companies." floats under the card (`app-leads-lists-1280.jpg`). *Fix:* one primary in the empty state, and the footnote moves into the delete confirmation.

**LD-7 [P1] The Pipeline board is cut off at 1280.** The "Lost" column clips with no scroll cue. Empty columns are tall grey wells, and the deal cards carry no value or company (`app-leads-pipeline-1280.jpg`). *Fix:* columns at a 240 px minimum with a horizontal scroll fade. Cards show the name, company, value (tnum) and age. An empty column shows "Drop a deal here" only while dragging.

**LD-8 [P1] Company detail puts destructive actions at the same weight as Create deal.** "Edit details", "Create deal", "Erase a person" and "Delete company" are stacked `<details>` accordions with "+" glyphs (`app-leads-company-detail-1280.jpg`). *Fix:* the header carries the actions "Find people and emails" (primary), "Create deal" (secondary) and "..." (Edit, Erase a person, Delete company with confirmations). Empty sections (Signals, Enrichment history) collapse into one-line notes. **[covered: ui-controls]** for the confirm dialogs only.

**LD-9 [P1] Outreach repeats the sender-details form** that also appears on Journey detail. It shows a red inline legal warning and has two Save buttons (`app-leads-outreach-1280.jpg`, `app-journey-detail-1280.jpg`). *Fix:* sender details live once, in Settings › Business, and pages that need them show a banner "Add your postal address to start sending" with a link. Outreach settings autosave (DESIGN.md Settings and autosave). **[covered: settings]** for where autosave lands. Removing the duplicate form here is not covered.

**LD-10 [P1] The Import page has a native file input and a reference table as dense as the form.** *Fix:* a FileDrop **[covered: ui-controls]**. The column guide collapses into a "What columns can I use?" disclosure, and the sample CSV links become secondary buttons.

**LD-11 [P2] People: mono emails, no count, no search.** These are inconsistent with Companies (`app-leads-people-1280.jpg`). *Fix:* Data table pattern, with Inter for emails.

**LD-12 [P2] Lead scoring: the breadcrumb "Companies /" and the title sit inside the tab area.** The rubric is good. *Fix:* use the page header detail pattern, and autosave.

**LD-13 [P1] Leads tabs at 390 scroll with no fade, cutting "P..."** (`app-leads-companies-390.jpg`). *Fix:* Tabs overflow fade (DESIGN.md Tabs).

*Files:* `leads/tabs.tsx`, `leads/layout.tsx`, `leads/companies/*`, `leads/find-form.tsx`, `leads/funding-search.tsx`, `leads/directory/*`, `leads/lists/*`, `leads/pipeline/*`, `leads/companies/[id]/*`, `leads/outreach/*`, `leads/import/*`, `leads/contacts/*`, `leads/settings/*`, `components/sender-details-form.tsx`.

## Partners

**PA-1 [P1] An inline add-form row of native selects sits above the table, and Stage is a native select inside each row** (`app-partners-1280.jpg`). *Fix:* "Add partner" opens a dialog. Stage becomes a Select in the row **[covered: ui-controls]** for the control.

**PA-2 [P2] The page title "Creators and partners" differs from the nav "Partners".** The columns are unbalanced: Stage is left-heavy and the money is far right. *Fix:* align the names, and use Data table column widths.

*Files:* `partners/page.tsx`, `partners/add-partner-form.tsx`.

## Ads

**AD-1 [P1] It speaks about "the owner" to the owner, and shows two competing CTAs.** "Nothing can launch until the owner sets one" with "Set the cap", then an empty state with "Add an ad account" (`app-ads-1280.jpg`). *Fix:* "You set a monthly limit; nothing spends past it." One first-run flow: a 2-step checklist (1. Set your monthly limit, 2. Connect an ad account).

**AD-2 [P2] Ad accounts: the native currency select, and helper text that repeats the card description** (`app-ads-accounts-1280.jpg`). **[covered: ui-controls]** for the select. The cap should autosave.

*Files:* `ads/page.tsx`, `ads/accounts/*`, `ads/spend.tsx`, `ads/forms.tsx`, `ads/campaign-builder.tsx`.

## Journeys

**JO-1 [P1] The edge-to-edge amber banner duplicates on the list and detail pages,** and the detail page opens with the sender form instead of the journey (`app-journeys-1280.jpg`, `app-journey-detail-1280.jpg`). *Fix:* the journey steps come first. Use the in-column banner pattern, once. Sender details as in LD-9.

**JO-2 [P2] "Start from" uses a native select plus a separate name field and button.** *Fix:* choice tiles for templates, as on Landing pages.

*Files:* `journeys/page.tsx`, `journeys/[id]/*`, `journeys/create-journey-form.tsx`, `journeys/sending-status.tsx`.

## Content

**CO-1 [P0] Quick-add uses native date and time pickers and native channel checkboxes** (`app-content-calendar-1280.jpg`). **[covered: ui-controls]**.

**CO-2 [P1] The quick-add row crams 5 controls and 6 checkboxes above the calendar.** *Fix:* a single "What's it about?" input with "Add" opens a small composer popover (type, channels as toggle tags, date) anchored to the button. Clicking a day opens the same composer with the date set.

**CO-3 [P2] The calendar's out-of-month days are shaded but empty days look identical to past days.** *Fix:* past days in `surface-2`, today ringed in sage.

*Files:* `calendar/page.tsx`, `calendar/quick-add.tsx`, `calendar/calendar-grid.tsx`, `calendar/[id]/editor.tsx`.

## Landing pages and editor

**LP-1 [P1] Template tiles use off-palette colour dots** (blue, orange, purple, black) (`app-landing-pages-1280.jpg`). *Fix:* choice tiles with a small template thumbnail or an icon in `fg-2`.

**LP-2 [P1] The Puck editor is off-brand.** It has the default Puck blue, all-caps "SECTIONS" labels, square block buttons and a floating hint over the canvas (`app-page-editor-1280.jpg`). *Fix:* theme Puck through its CSS variables with climbOS tokens (Inter `ui`, chip radius, lime selection, sage focus) and sentence case. The empty canvas gets a centred empty state with "Add a hero" as a primary.

**LP-3 [P2] The "Livoform: Coming soon" card on the list page** competes with the table. *Fix:* at most one coming-soon notice per page, placed below the content.

*Files:* `pages/page.tsx`, `pages/create-page-form.tsx`, `pages/[id]/edit/*`, `components/landing/puck-config.tsx`.

## Measure

**ME-1 [P1] The connection card mixes setup and data.** It has two native selects, a separate Save, a primary "Sync last 90 days" and a `<details>` "Disconnect Google..." (`app-measure-1280.jpg`). *Fix:* a connected-source row ("Google Search Console and Analytics, synced 13:09", with a "Sync now" ghost button and a "..." menu for site, property and disconnect, autosaved). The data comes first.

**ME-2 [P1] 4 stat tiles in a 3-column grid leave an orphan, and the delta labels are inconsistent.** "+521%" sits next to "Down 27.2". A lower average position is good but shows in red (`app-measure-1440.jpg`). *Fix:* a 4-up or 2-up grid, deltas as "+521%" and "-27.2 places" coloured by meaning (The Meaning Colour Rule).

*Files:* `measure/page.tsx`, `measure/source-picker.tsx`, `components/charts.tsx`.

## Money

**MO-1 [P0] The revenue chart shows "1" on two y-axis ticks** with an empty plot (`app-money-1280.jpg`). *Fix:* with zero or flat data, show a chart empty state ("No sales yet in this period") instead of an axis. Otherwise generate distinct nice ticks.

**MO-2 [P1] Seven metric tiles, five of them dashes with "Needs..." helper text.** *Fix:* show only the metrics that have data. The rest collapse into one "Connect your store to see revenue, churn and margins" banner, since store connections are coming soon.

*Files:* `money/page.tsx`, `money/plain-words.ts`, `components/charts.tsx`.

## Forecast

**FC-1 [P1] Boxed tab style plus a separate range segmented control** (F-5). *Fix:* the metric choice uses Tabs and the range uses SegmentedControl.

**FC-2 [P2] "What if..." is a full card that only says it's coming soon.** *Fix:* fold it into the coming-soon notice.

*Files:* `forecast/page.tsx`, `forecast/scenario-panel.tsx`.

## Customer insights

**CI-1 [P0] The field row overflows its column.** Source, Rating, Date and Customer are four controls in a half-width card. At 1280 the date reads "11/30/202". At 1024 Source reads "Revie" and the file input "N...sen" (`app-insights-1280.jpg`, `app-insights-1024.jpg`). This is the owner's complaint. *Fix:* two fields per row at most in a half-width card, or stack the two cards into one column below 1280. Use the DatePicker **[covered: ui-controls]**. The layout fix is not covered.

**CI-2 [P1] Native file input and a mono CSV textarea crowd the import card.** *Fix:* FileDrop **[covered: ui-controls]**. The paste box goes behind a "Paste rows instead" disclosure.

**CI-3 [P2] The empty state floats below both forms.** *Fix:* the results area holds the empty state.

*Files:* `insights/page.tsx`, `insights/forms.tsx`, `insights/charts.tsx`.

## Experiments

**EX-1 [P1] Two CTAs for one action** ("New experiment" and "Plan an experiment") and a 2-line description (`app-experiments-1280.jpg`). *Fix:* the empty state's primary only, with no header button until one experiment exists.

**EX-2 [P2] The new-experiment form is solid,** with a good sample-size panel, but the figure is mono and the fields use native selects (`app-experiment-new-1280.jpg`). **[covered: ui-controls]** for the selects. F-4 for the figure.

*Files:* `experiments/page.tsx`, `experiments/new/*`.

## Strategist

**ST-1 [P1] It overlaps with Overview and Ask.** All three tell you what to do next. The "Recommended next actions" list repeats the Overview and Approvals (`app-strategist-1280.jpg`). This is an owner decision (see the end). Recommended: the weekly brief moves onto Overview as "This week", and the Strategist nav item goes.

**ST-2 [P2] Route chips ("Approvals →") and counts as tags ("Waiting for approval: 1")** add noise. *Fix:* each row is a link row with a trailing chevron, and the count sits in the text.

*Files:* `strategist/page.tsx`, `app/app/[slug]/page.tsx`.

## Approvals

**AP-1 [P1] The product's key moment looks like a debug list.** It shows raw merge fields ("[First name]", "[Business name]"), previews cut mid-word, an em-dash joining subject and body, a full-bleed "Waiting 1" bar, and no statement of reach ("to 14 people") (`app-approvals-1280.jpg`, `app-approvals-390.jpg`). *Fix:* the approval card (DESIGN.md Components): a verb-first title with the reach, a real email preview with merge fields as tags, "Approve and turn on" as primary, and Edit and Reject. Use the "All done" empty state when the queue is clear.

**AP-2 [P1] No approved or rejected history.** *Fix:* a segmented "Waiting / Done" view, with done cards collapsed and showing who approved and when.

*Files:* `approvals/page.tsx` (also touched by `feat/settings`, so rebase).

## Notifications

**NO-1 [P2] The page is fine.** Row timestamps are relative ("17h") while the rest of the app uses absolute dates, which is acceptable here. The popover needs an enter animation, an origin and a "See all" footer (F-12). *Files:* `notification-bell.tsx`, `notifications/list.tsx`.

## Settings and connections

**SE-1 [P1] Settings save with buttons and are scattered.** Business profile, outreach and scoring each have their own Save. **[covered: settings]** (autosave, tabs). *Remaining:* LD-9 and ME-1 above.

**SE-2 [P2] Connections is capped at about 530 px, and the "Connect something else" chips are pills** (`app-connections-1280.jpg`). *Fix:* F-10 widths. Each provider becomes a row with its logo, what it is for and "Connect". **[covered: settings]** if the branch moves Connections under Settings, which its diff suggests.

## Admin

**AM-1 [P1] Raw JSON and setting keys edited in textareas.** `monthly_credits` and `bootstrap_admin_emails` are JSON blobs with per-card Save, and the titles are raw keys (`outreach_managed_enabled`) (`admin-settings-1280.jpg`). Staff-only is no excuse for error-prone forms. *Fix:* typed fields per known setting (number inputs per plan, an email tag input, a switch with a plain label and the key in `meta`). Keep the raw "Add a setting" form at the bottom for unknown keys.

**AM-2 [P1] Stat tiles use a different typography from the app** (sans 20 px compared with the app's mono 28 px) (`admin-overview-1280.jpg`). *Fix:* use the shared StatTile.

**AM-3 [P2] The search inputs have a separate "Search" button** (Workspaces, Users). *Fix:* search as you type, debounced at 250ms.

**AM-4 [P2] Demo requests uses the boxed tab style** (F-5). The date picker and selects on workspace detail are native **[covered: ui-controls]**.

**AM-5 [P2] Dense admin tables could use the 36 px dense row and a `surface-2` header** to match the Data table.

*Files:* `admin/settings/*`, `admin/page.tsx`, `admin/workspaces/*`, `admin/users/*`, `admin/demo-requests/*`, `admin/shell.tsx`, `admin/nav.tsx`.

## Public site

**PS-1 [P1] The hero uses a two-tone headline with a 2.7:1 grey phrase** ("with you"), a template eyebrow pill and an "Open source · built for small businesses" middle-dot label (`site-home-1280-full.png`). *Fix:* a single-colour H1 at `site-display`, no eyebrow, and a plain one-line subhead.

**PS-2 [P1] The page body is the generic SaaS kit.** Three identical icon-tile cards (the detector flagged `icon-tile-stack`), a cloud of pill chips, and a dashed "On the way" box. *Fix:* spend the page's boldness on one moment, the approval. Show an animated approval card (an email draft, then "Approve and send", then "Sent to 14 people") as the hero's right side, replacing the static checklist. The 3-step "How it works" is a genuine sequence, so number it 1-2-3 as a row with a product crop per step, not icon tiles. Turn the features chip cloud into a 2-column list grouped by job (Find customers / Keep them / See what works).

**PS-3 [P1] Mobile has no navigation.** At 390 the header shows only "Sign in" and "Request a demo", so Pricing and How it works are unreachable (`site-home-390-full.png`). *Fix:* a menu button with a sheet.

**PS-4 [P1] Pricing: every plan says "Request a demo"** (five identical CTAs), and the comparison table is ticks in every cell except credits. A footnote says the prices are placeholders (`site-pricing-1280-full.png`). At 390 the table shows only 2 of 5 plans with no scroll cue (`site-pricing-390-full.png`). *Fix:* the CTA lives on the Popular plan, with secondary buttons elsewhere. Replace the comparison table with "Every plan includes" plus a credits row, which also fixes mobile. The placeholder note is an owner decision (see the end).

**PS-5 [P2] Eyebrow labels above H1s** ("Pricing", "Request a demo"). *Fix:* remove them.

**PS-6 [P2] The mock frame and cards use 20 px radii.** **[covered: ui-controls]** clamp.

*Files:* `(site)/page.tsx`, `(site)/pricing/page.tsx`, `(site)/demo/*`, `(site)/layout.tsx`, `components/site/auth-cta.tsx`.

## Sign-in and onboarding

**SI-1 [P2] Sign-in is a small, plain card on an empty shell.** "Request a demo" wraps, leaving "demo" alone on its line (`site-sign-in-1280-full.png`). *Fix:* a `panel` radius card, `lg` buttons, `text-wrap: pretty` on the footnote, and the logo and a one-line promise above the card. Keep it calm.

**SI-2 [P1] Onboarding is one long card that runs below the fold at 800 px.** The description is 2 lines and the CTA is hidden until you scroll (`onboarding-1280.jpg`). *Fix:* two short steps (1. Your business: name, website, kind; 2. Your goal) with a progress indicator. Alternatively, keep one step but drop the card frame, use 720 px width and make the button sticky. The choice tiles are good; keep them.

**SI-3 [P2] All workspaces: dark letter avatars and mono figures** (`workspaces-all-1280.jpg`). *Fix:* workspace logos **[covered: settings]**, and F-4 for the figures.

*Files:* `sign-in/page.tsx`, `onboarding/page.tsx`, `onboarding/form.tsx`, `workspaces/*`.

---

## Positive findings to keep

- The token discipline is real: colours come from tokens almost everywhere, there is a working dark theme, and hairline borders are used consistently.
- The lime and sage pairing is distinctive and calm, and the copy is mostly plain and friendly already.
- The job progress system (`JobProgressPanel`) is a strong base for the run screen.
- The choice tiles (onboarding), the lead-scoring rubric and the experiment sample-size panel are good patterns to reuse.
- `feat/ui-controls` sets up exactly the right foundation (origin-aware popups, radius scale, confirm, validation).

---

## Phase 2 plan

Five work packages. **WP1 lands first** and is kept small, about one day. WP2 to WP5 then run in parallel on top of it. Each touches its own files only. All of them rebase on `feat/ui-controls` and `feat/settings` once those merge. Ordered by impact.

### WP1 · Foundations: tokens, primitives, motion
*Files:* `apps/web/src/app/globals.css`, `apps/web/src/components/ui.tsx`, new `apps/web/src/components/ui/page.tsx` (PageHeader, PageBody, Section, StatTile, DetailsList, EmptyState, Skeleton, Banner), new `components/ui/data-table.tsx` (Table, Toolbar, FiltersPopover, BulkBar, RowMenu), new `components/ui/tabs.tsx` and `segmented.tsx`, `components/ui/styles.ts` (button press), `components/progress.tsx`, `app/app/[slug]/page-header.tsx` (re-export), `app/app/[slug]/layout.tsx` (full-bleed panel, keep the sidebar mounted), `command-palette.tsx`, `notification-bell.tsx`, and the `/dev/ui` gallery.
*Findings:* F-1, F-2, F-3, F-4, F-5 (components), F-10 (PageBody), F-12, F-13, F-14, SH-2, SH-4, SH-5.
*Acceptance:*
- `globals.css` matches DESIGN.md: `--fg-2` 0.64 and `--fg-3` 0.54 with dark values re-checked, the type tokens, motion tokens, `--scrim`, the sage focus ring, and reduced motion that keeps fades.
- Every primitive in DESIGN.md Components that is not on `feat/ui-controls` exists, appears in `/dev/ui` in both themes, and has no arbitrary `text-[Npx]`.
- Buttons press with `scale(0.97)`. Cards don't lift. The palette opens without animation. Popovers scale from the trigger.
- Switching workspace keeps the sidebar on screen.
- The detector's URL scan of `/`, `/pricing` and `/demo` reports no low-contrast warnings.

### WP2 · Leads and the outreach suite shell
*Files:* `apps/web/src/app/app/[slug]/leads/**`, `components/sender-details-form.tsx`, `components/sender-details-prompt.tsx`.
*Findings:* LD-1 to LD-13, plus the Outreach area skeleton (Campaigns, Unibox, Mailboxes, Deliverability) following DESIGN.md Outreach suite. The skeleton covers navigation and empty states; the features come in the outreach build.
*Acceptance:*
- Companies and People use the Data table, with no clipping at 1024, stacked row cards at 390, and a bulk bar only on selection.
- The tab structure follows the owner's decision. Scoring and Duplicates keep a visible parent.
- Directory shows a pre-search state. Pipeline shows every column with a scroll fade.
- The sender form exists only in Settings. Outreach settings autosave.
- Each Leads page description fits one line at 1280.

### WP3 · Workspace home, Grow and Engage
*Files:* `app/app/[slug]/page.tsx`, `ask/**`, `plan/**`, `strategist/**`, `approvals/**`, `notifications/**`, `partners/**`, `ads/**`, `journeys/**`, `calendar/**`, `pages/**`, `components/landing/puck-config.tsx` (editor theme only).
*Findings:* OV-1 to OV-4, AK-1 to AK-3, GP-1 to GP-3, ST-1 and ST-2, AP-1 and AP-2, NO-1, PA-1 and PA-2, AD-1 and AD-2, JO-1 and JO-2, CO-2 and CO-3, LP-1 to LP-3, F-6 (Ask chips).
*Acceptance:*
- The approval card is used on Approvals, on the run screen (shared with `feat/make-it-happen`) and on the Overview "Waiting for you" section. It has no raw `[Merge]` fields.
- First-run Overview has one primary button and no zero tiles.
- The Puck editor uses climbOS tokens with no default blue and no all-caps.
- One coming-soon notice per page at most.
- Every page holds at 390, 1024, 1280 and 1440.

### WP4 · Understand: Measure, Money, Forecast, Insights, Experiments
*Files:* `measure/**`, `money/**`, `forecast/**`, `insights/**`, `experiments/**`, `components/charts.tsx`.
*Findings:* ME-1 and ME-2, MO-1 and MO-2, FC-1 and FC-2, CI-1 to CI-3, EX-1 and EX-2.
*Acceptance:*
- No chart renders duplicate ticks, and empty data shows a chart empty state.
- Stat grids follow the No Orphan Rule. Deltas are coloured by meaning.
- The Insights forms show no clipped control at 1024 and 1280.
- The source connection is a row with a menu, and the data comes first.
- Figures use the new `figure` token.

### WP5 · Admin console, public site, sign-in, onboarding
*Files:* `app/admin/**`, `app/(site)/**`, `components/site/**`, `app/sign-in/**`, `app/onboarding/**`, `app/workspaces/**`, `app/not-found.tsx`.
*Findings:* AM-1 to AM-5, PS-1 to PS-6, SI-1 to SI-3, and F-6 (site chips).
*Acceptance:*
- Admin settings use typed fields, with no JSON textareas for known keys. Admin uses the shared StatTile and Data table.
- The home page has a single-colour H1, the approval-card hero moment, a mobile menu, and no icon-tile triplet or pill chips. Pricing has one primary CTA and holds at 390.
- Onboarding's primary action is visible without scrolling at 1280x800.
- The detector reports no warnings on `/`, `/pricing`, `/demo` and `/sign-in` at 1280 and 390.

### Order and hand-offs
1. Merge `feat/ui-controls` and `feat/settings`, then WP1. WP1 then publishes the primitive API in `/dev/ui`.
2. Run WP2, WP3, WP4 and WP5 in parallel. Shared touch points: Approvals with `feat/make-it-happen` (WP3 owns the approval card component in `components/ui/approval-card.tsx`), and the Settings sender form (WP2 deletes the duplicates, and `feat/settings` owns the destination).
3. Finish with a cross-app check at 390, 1024, 1280 and 1440 in light and dark, plus a detector URL pass.

---

## Owner decisions needed

1. **Figures font.** Use Inter semibold with tabular figures for numbers, and keep mono for code only. *Recommended*: it reads as money and visits, not code. The alternative is to keep JetBrains Mono for figures only, never for words.
2. **Leads structure and the outreach suite.** Make Outreach its own sidebar item under Grow (Campaigns, Unibox, Mailboxes, Deliverability), and cut Leads to Find, Companies, People, Lists and Pipeline. *Recommended*: the suite is too big to be a Leads tab. The alternative is to keep Outreach as a Leads tab with its own sub-tabs.
3. **Strategist.** Fold the weekly brief into Overview as "This week" and drop the separate page. *Recommended*: three places say "what to do next" today. The alternative is to keep Strategist and remove "Do this next" from Overview.
4. **Pricing placeholder note.** Show the prices without the "placeholders" footnote, and say "Prices confirmed on your demo call" under the CTA. *Recommended.* The alternative is to hide prices until they are final.
