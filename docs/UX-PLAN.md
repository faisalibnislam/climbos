# climbOS platform: UX and UI plan

December 20, 2026. Build from this together with `docs/PLATFORM-PLAN.md`, which sets the scope and the build order. Where the two differ on scope, the platform plan wins. Where they differ on how a screen looks or behaves, this plan wins.

**Who it's for.** One or two of the owner's own teams. They run their own sales and marketing and test their own and their clients' websites. Nobody is technical. There are no strangers to onboard, no plans and no upgrade screens. The only outsiders who see anything are the people who get our emails, on the unsubscribe and preferences pages.

**How to read it.** Section 3 specifies each shared pattern once. Section 4 names those patterns and gives only what is particular to a page. Section 8 says who builds what. Function names such as `people.list` are suggestions for the step 0 function list; if step 0 names one differently, its name wins and nothing else changes.

**Words used here.** "Kit" is `apps/web/src/ui/kit.tsx`. "The contract" is `packages/crm/src/index.ts` (`Kind`, `Field`, `FieldType`, `Filter`, `Rule`, `Sort`, `Query`, `Item`, `Ref`). Role names are Owner, Admin and Member. "Admins" below means Owner and Admin together.

---

## 1. Principles and jobs

### 1.1 Principles

| # | Principle | How to check it on a screen |
| --- | --- | --- |
| 1 | One record for each customer | Wherever a person, company or deal is named, the name is a link that opens the same Peek. No screen draws its own version of a person. |
| 2 | The list stays, the detail opens beside it | Clicking a row opens a Peek and the list keeps its scroll, filters and selection. ↑ and ↓ move to the next record while the Peek is open. |
| 3 | One way to do each thing | There is one table, one filter builder, one date picker and one approval sheet. A page that builds its own fails review. |
| 4 | A clear yes before anything leaves | Every send, spend, share and permanent delete passes through `ApprovalSheet` or the kit's `Confirm`. It shows what, to whom and the cost, and the button names the act and the count ("Send to 1,204 people"). |
| 5 | Always say what is happening | Any wait over 0.5 s shows a bar and a sentence. Every page has its waiting, empty, error, no-permission and offline states drawn. |
| 6 | Start from something ready | No page opens on a blank canvas. Automations start from a recipe, segments from a starting point, emails from a layout, and every empty page has one button that begins the work. |
| 7 | Undo for edits, a dialog only for what can't be undone | Editing a cell, moving a card, a bulk change and a delete to the bin all happen at once and show an undo toast. A dialog appears only when the act can't be reversed or reaches someone outside the team. |

### 1.2 The jobs people come to do

| Job | Starts on | How often |
| --- | --- | --- |
| See what needs me today | Home | Daily |
| Find a person or company and see everything about them | ⌘K, People | Many times a day |
| Write down what happened and what to do next | A person, company or deal | Many times a day |
| Move deals along | Deals board | Daily |
| Get a list of people into climbOS | Import | Weekly |
| Email a group of people | Campaigns | Weekly |
| Have follow-up happen by itself | Automations | Set up monthly, checked weekly |
| Find out why a website loses customers, fix it and prove it | Tests, Problems, Growth | Weekly |
| See whether the work paid off | Reports | Weekly |
| Bill for won work | A deal, Invoices | Monthly |

---

## 2. Information architecture

### 2.1 The sidebar

The tool dropdown goes away. It hid the parts from each other, and people move between People and Campaigns many times an hour. One sidebar holds everything in one level, with three labelled groups.

```
┌──────────────────────────┐
│ (Mac window buttons)     │  in-data-mac:pt-11, as today
│ climbOS                  │
│ [⌕ Search or jump to ⌘K][✦]│  ✦ opens Ask climbOS (⌘J)
│                          │
│ ⌂ Home                   │
│ ☑ Tasks                3 │  count: mine, due today or overdue
│ ★ Growth                 │
│ ▤ Reports                │
│                          │
│ CUSTOMERS              ⌄ │
│   People                 │
│   Companies              │
│   Deals                  │
│   Invoices               │
│ MARKETING              ⌄ │
│   Segments               │
│   Campaigns              │
│   Automations            │
│   Forms                  │
│   Meetings               │
│   Social                 │
│   Email checks           │  only while email verification is open
│ WEBSITE                ⌄ │
│   Tests                  │
│   Problems               │
│   Visits                 │
├──────────────────────────┤  pinned; the part above scrolls
│ ◔ Importing people  32%  │  only while a long job runs
│ Admin                    │  climbOS staff only
│ Credit            $41.20 │
│ Settings                 │
│ (FI) Team name         ⇅ │  team menu, unchanged
└──────────────────────────┘
```

Rules:

- Width stays `w-60`. Rows are the existing `NavRow` (`h-8`, 14px icon). Group labels are `text-caption text-fg-3`, 28px high, and are buttons: a click folds the group, and the choice is kept per person in `localStorage` (`climbos.nav`). A folded group that holds the current page shows that one row.
- The sidebar never gets a second level, a flyout or a tool switcher. A new part gets one row in a group, or lives inside an existing page as a tab.
- The search field is a button that opens the command menu (3.9). It replaces "Find a report".
- The list of test reports leaves the sidebar and becomes the Tests page. Reports are also found by ⌘K and on Home.
- Tests has four tabs, each keeping its existing URL: Reports (`/app/tests`), Schedules (`/app/schedules`), Test visitors (`/app/visitors`), Folders (`/app/folders`). The sidebar marks Tests as current on all four, on `/app/tests/*` and on `/app/compare/*`.
- Automations has three tabs: Automations, Recipes, Standing instructions (`/app/assistant`, unchanged). The sidebar marks Automations as current on `/app/assistant`.
- "Email checks" is hidden while `emails.lists` answers `open: false`. Its URLs still work and still show the existing notice.
- Phone (under 768px): the sidebar is the existing drawer. The top bar gains two icon buttons on the right: search (opens the command menu) and sparkles (opens Ask climbOS).

`screens/tools.ts` is retired. `useTool().home` becomes `/app` everywhere it is used.

### 2.2 Teams and client companies

Nothing new. The team menu at the bottom of the sidebar stays as it is and switches between the one or two teams. A client is a **company** record. Its page gathers its people, deals, invoices and the tests of its website (matched by the company's domain). Folders stay as they are, for grouping test reports and emailing them.

### 2.3 Home

Home is `/app`. It answers "what needs me today" and nothing else. It has no charts; those are in Reports. Its sections, in order, each hidden when empty:

1. **Waiting for a yes.** Campaigns and automations that need approval, growth ideas that need a decision. Admins get the approve button. Members see who was asked.
2. **Today.** My tasks due today or overdue, and my meetings today.
3. **New since yesterday.** Form answers, bookings, replies, unsubscribes over the usual, deals that moved, tests that finished.
4. **This week.** Four numbers: new people, open deals (count and value), emails clicked, latest website grade.
5. **Finish setting up.** A short list of connections not yet made. It disappears when all are done or when an admin hides it.

### 2.4 Settings and connections

Settings stays at `/app/settings/[section]`. With ten sections the tab strip no longer fits, so Settings gets a section list on the left of the page (4.31). Sections:

| Group | Section (id) | Holds | Who can change it |
| --- | --- | --- | --- |
| You | Account (`account`) | Name, sign-in, devices, appearance | Yourself |
| Team | Team (`team`) | People, roles, history | Admins |
| Team | Credit (`credits`) | What was used, what is left | Admins |
| Team | Branding (`branding`) | Logo, name, own address for shared and public pages | Admins |
| Customers | Custom fields (`fields`) | Fields and choices for people, companies and deals, deal stages | Admins |
| Email | Sending (`sending`) | Sending domain, from name, reply address, limits | Admins |
| Email | Consent (`consent`) | Email topics, postal address, how agreement is recorded, visitor consent | Admins |
| Website | Testing (`testing`) | What new tests start with | Admins |
| Connect | Connections (`connections`) | CRM, Livoform, Meetrao, Influaincer, Involets, Google Sheets, issue trackers, connected chat apps | Admins |
| Connect | API (`api`) | Chat app address, API keys, webhooks | Admins |

Members can open every section and read it. Controls they can't use are disabled, and the existing amber notice sits at the top: "Only the team’s owner and admins can change {what}."

A connection is also reachable where it is needed. An empty Forms page shows the Livoform connection card itself, so nobody is sent to Settings to begin.

### 2.5 Routes

"All" is any member of the team. "Admins" is Owner and Admin. Every `/app` page requires sign-in, as today.

| Path | Page | Who can see it |
| --- | --- | --- |
| `/app` | Home | All |
| `/app/tasks` | Tasks | All |
| `/app/growth` | Growth | All |
| `/app/reports` | Reports (`?tab=overview\|marketing\|sales\|website`) | All |
| `/app/people` | People (`?view=`, `?peek=`) | All |
| `/app/people/[id]` | A person | All |
| `/app/companies` | Companies | All |
| `/app/companies/[id]` | A company | All |
| `/app/deals` | Deals (`?layout=board\|table`) | All |
| `/app/deals/[id]` | A deal | All |
| `/app/import` | Import (new import, earlier imports) | All |
| `/app/import/[id]` | One import: progress, result, undo | All |
| `/app/duplicates` | Merge duplicates (`?kind=person\|company`) | All |
| `/app/bin` | Bin: deleted records, kept 30 days | All; erase for good is Admins |
| `/app/invoices` | Invoices | All |
| `/app/segments` | Segments | All |
| `/app/segments/[id]` | A segment | All |
| `/app/campaigns` | Campaigns | All |
| `/app/campaigns/[id]` | A campaign: checklist while a draft, results after sending | All |
| `/app/campaigns/[id]/edit` | Email editor | All |
| `/app/campaigns/[id]/review` | Review and send | All; the final yes is Admins |
| `/app/automations` | Automations | All |
| `/app/automations/recipes` | Recipes | All |
| `/app/automations/[id]` | Canvas (`?tab=build\|runs`, `?run=`) | All; turning on is Admins |
| `/app/assistant` | Standing instructions (unchanged) | All |
| `/app/forms` | Forms | All |
| `/app/forms/[id]` | A form (`?tab=answers\|fields\|settings`) | All |
| `/app/meetings` | Meetings (`?tab=bookings\|types`) | All |
| `/app/social` | Social | All |
| `/app/tests` | Tests: the list of reports | All |
| `/app/tests/new` | New test (the page that was `/app`) | All |
| `/app/tests/[id]` | A test report (unchanged) | All |
| `/app/compare/[pair]` | Comparison (unchanged) | All |
| `/app/schedules`, `/app/visitors`, `/app/folders` | Tabs of Tests (unchanged pages) | All |
| `/app/problems` | Problems (unchanged) | All |
| `/app/visits` | Visits | All |
| `/app/email`, `/app/email/lists`, `/app/email/lists/[id]`, `/app/email/history` | Email checks (unchanged) | All |
| `/app/settings/[section]` | Settings | All read; see 2.4 for who changes what |
| `/app/admin` | Admin (unchanged) | climbOS staff |
| `/u/[token]` | Unsubscribe | Public, by link in an email |
| `/u/[token]/preferences` | Email preferences | Public, by link in an email |
| `/sign-in`, `/connect`, `/r/[share]`, `/stop/[client]` | Unchanged | As today |

There is no page for one task, one note, one invoice, one booking or one automation run. Each opens in a Peek on its list (`?peek=task:ID`, `?run=ID`).

### 2.6 Existing URLs

| Old URL | What happens |
| --- | --- |
| `/app` | Now Home. The test form moved to `/app/tests/new`. Home has a "New test" button, and the Mac menu command `new` goes to `/app/tests/new`. |
| `/app?repeat=week` (and any `/app?…`) | Redirects to `/app/tests/new` with the same query. The "New schedule" buttons link there directly. |
| `/app/settings/connections` | Still opens. It now shows Connections. API keys, webhooks and the chat app address moved one section down, to `/app/settings/api`. |
| `/app/assistant`, `/app/problems`, `/app/growth`, `/app/visitors`, `/app/schedules`, `/app/folders`, `/app/tests/[id]`, `/app/compare/[pair]`, `/app/email/*`, `/app/admin`, other `/app/settings/*` | Unchanged. |
| `/stop/[client]` | Unchanged. It stops folder report emails. Campaign email uses `/u/[token]`. |

`proxy.ts` must let `/u/…` through on a team's own address, the way it lets `/stop/…` through, and leave it out of the app's content security policy the same way.

