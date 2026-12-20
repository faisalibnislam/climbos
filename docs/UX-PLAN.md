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

Settings stays at `/app/settings/[section]`. With ten sections the tab strip no longer fits, so Settings gets a section list on the left of the page (4.35). Sections:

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

---

## 3. Shared patterns

Each pattern is built once and used everywhere. Screens never restyle them.

| # | Pattern | File in `apps/web/src/ui/` | New or kit | Built on |
| --- | --- | --- | --- | --- |
| 3.1 | `DataTable` | `table.tsx` | New | `@tanstack/react-virtual` (MIT), kit `Menu`, `Check` look |
| 3.2 | `Board` | `board.tsx` | New | Pointer events, no library |
| 3.3 | `Peek` | `peek.tsx` | New | Base UI `Dialog` (not modal) |
| 3.4 | `RecordHeader`, `FieldList`, `CopyValue` | `record.tsx` | New | Kit `Tag`, `Menu`, `Tip` |
| 3.5 | `Timeline` | `timeline.tsx` | New | Kit `Tabs` look, `Tag` |
| 3.6 | `FilterBuilder`, `FilterChips` | `filters.tsx` | New | `Combobox`, kit `Select`, `DateField` |
| 3.7 | `Composer` | `composer.tsx` | New | Kit `TextArea`, `DateField`, `Combobox` |
| 3.8 | `Stepper` | `stepper.tsx` | New | Plain markup |
| 3.9 | `CommandMenu` | `command.tsx` | New | Base UI `Dialog`, `Combobox` |
| 3.10 | `ApprovalSheet` | `approval.tsx` | Extends kit `Sheet` | Kit `Sheet`, `Notice` |
| 3.11 | `ConnectionCard` | `connection.tsx` | Extends kit `Card` and `Row` | Kit `Card`, `Tag`, `Sheet` |
| 3.12 | `DateField`, `TimeField`, `DateRange` | `date.tsx` | New | Base UI `Popover` |
| 3.13 | `Combobox`, `MultiCombobox` | `combobox.tsx` | New | Base UI `Combobox` |
| 3.14 | `Toasts`, `toast()`, `undoable()` | `toast.tsx` | New | Base UI `Toast` |
| 3.15 | `Job`, `JobsRow` | `progress.tsx` | Extends kit `Meter` and `Waiting` | Kit |
| 3.16 | `Blocked`, `OfflineBar`, `Stale`, `Failed` | `states.tsx` | Extends kit `Empty` and `Notice` | Kit |
| 3.17 | `Workspace` | `workspace.tsx` | New | Plain markup |
| 3.18 | `Stat`, `Bars`, `Line`, `Funnel`, `Split` | `chart.tsx` | New (`Split` moves here from `screens/emails.tsx`) | Own SVG, no library |
| 3.19 | Kit additions and icons | `kit.tsx`, `icons.ts` | Kit | Base UI |

New packages, all MIT: `@tanstack/react-virtual`, `@xyflow/react` (automation canvas), `@tiptap/react` with `@tiptap/starter-kit` and `@tiptap/extension-link` (text inside email blocks). Nothing else is added.

### 3.0 Rules every pattern follows

- **Waiting.** Under 0.5 s nothing shows. After that, kit `Waiting` with a sentence that names the thing ("Loading people"). Work with a known size uses `Job` (3.15). No skeletons and no spinners.
- **Errors.** Kit `Notice` (red) with the server's sentence and a "Try again" button. The page keeps whatever it already showed.
- **Offline.** `OfflineBar` (3.16) sits at the top of the main panel. Pages keep showing what they loaded. Controls that change something are disabled, with the tooltip "You’re offline". Nothing is queued.
- **No permission.** Controls a Member can't use are disabled and say why in a `Tip`. A page a person can't open shows `Blocked`.
- **Focus.** Everything is reachable by Tab in reading order and shows the existing 2px sage focus ring. A popup returns focus to what opened it.
- **Touch.** Every target is at least 32px high on desktop and 44px on phone widths (`max-md:min-h-11`).
- **Corners.** `rounded-panel` 12, `rounded-card` 10, `rounded-control` 8, `rounded-chip` 6, `rounded-tiny` 4. Nothing above 12. `rounded-full` only for avatars, the switch, meters and status dots.
- **Mac window.** Anything that covers the top-left 84 × 44px of the window leaves that corner clear with `in-data-mac:pl-21` or `in-data-mac:pt-11`. That means `Workspace`, the phone drawer and the sidebar.

### 3.1 DataTable

```ts
type Column<R> = {
  key: string; title: string;
  type: FieldType | "custom";           // FieldType from the contract
  field?: Field;                         // choices, what a record points at
  width?: number;                        // px; default by type, below
  edit?: boolean;                        // default: true unless field.fixed or type is "custom"
  sum?: "sum" | "average" | "least" | "most" | null; // default "sum" for number and money
  cell?: (row: R) => ReactNode;          // "custom" only
};
type View = { id: string; name: string; shared: boolean; filter: Filter; sort: Sort | null;
              columns: string[]; widths: Record<string, number>; layout: "table" | "board" };

function DataTable<R extends { id: string }>(p: {
  label: string;                         // "People", for screen readers
  columns: Column<R>[]; view: View; onView: (part: Partial<View>) => void;
  rows: R[] | undefined; total: number | undefined; more: boolean; onMore: () => void;
  error?: string; stale?: number;        // stale: when the rows were last fresh
  valueOf: (row: R, key: string) => Value;
  onEdit: (changes: { id: string; key: string; value: Value }[]) => Promise<void>;
  onOpen: (row: R) => void;              // opens the Peek
  selected: string[] | "all"; onSelect: (ids: string[] | "all") => void;
  actions: (count: number) => ReactNode; // buttons for the selection bar
  totals?: Record<string, number>;       // for the whole match, from the server
  empty: ReactNode; readOnly?: boolean;
}): ReactNode
```

`Filter`, `Sort`, `Value`, `Field` and `FieldType` are the contract's own types, unchanged. For CRM kinds `R` is the contract's `Item` and `valueOf` is `(row, key) => row.values[key]`.

**Layout.** The table fills the main panel under the page header and scrolls inside itself, both ways.

```
┌ header 32 ────────────────────────────────────────────────┐
│ ☐ │ Name ▲         │ Email            │ Company │ … │ +  │  sticky top; first two columns sticky left
├───┼────────────────┼──────────────────┼─────────┼───┼────┤
│ ☐ │ Ann Lee        │ ann@acme.com  ⧉  │ Acme    │   │    │  rows 36
│ ☑ │ Bo Chen        │ bo@north.io   ⧉  │ North   │   │    │
├───┴────────────────┴──────────────────┴─────────┴───┴────┤
│ 2,134 people                      │ Sum $48,200 │        │  sticky bottom, 32
└───────────────────────────────────────────────────────────┘
```

| Part | Size |
| --- | --- |
| Header row | 32px, `text-meta font-medium text-fg-2`, `bg-surface-2`, bottom `border-line-2` |
| Row | 36px, `text-ui`, bottom `border-line`; hover `bg-hover`; selected `bg-lime-soft` |
| Cell padding | `px-3`; the active cell has a 2px sage inset ring |
| Checkbox column | 36px wide |
| Default widths | text 200, long 240, emails 240, phones 160, link 220, number 96, money 120, date 120, time 160, choice 140, choices 200, record 180, member 160, yes 72, rating 96, place 180 |
| Width limits | 72 to 480 |
| Footer | 32px, `bg-surface-2`, top `border-line-2`, numbers `tabular-nums` |

**How a cell shows its value.**

| Type | Shows |
| --- | --- |
| text, long | One line, cut with an ellipsis; the full text in a `Tip` |
| emails, phones | The first value in full, then `+2` when there are more. `CopyValue` copies the first. |
| link | Without `https://` and `www.`. A LinkedIn address shows as `linkedin.com/in/ann-lee`. `CopyValue` copies the full address. A small arrow opens it. |
| number, money, rating | Right-aligned, `tabular-nums`. Money through `Intl.NumberFormat` with its own currency. |
| date, time | `day()` and `when()` from `lib/format`. Within 7 days: "Today", "Tomorrow", "Mon". |
| choice, choices | A chip: 6px dot in the choice's `color`, its label, `rounded-chip bg-hover px-2 h-5.5`. Up to two, then `+n`. |
| record | The `Ref`'s title as a link that opens that record's Peek |
| member | 20px avatar and name |
| yes | A check icon, or nothing |
| place | City, country |

**Editing in place.** A click selects a cell. Typing, Enter or F2 starts the edit. A second click on a selected cell also starts it. Enter saves and moves down, Tab saves and moves right, Escape puts the old value back. The value changes at once, the save runs behind it, and `undoable()` shows "Changed {field} for {name}. Undo". A failed save puts the old value back and shows the reason in a red toast. Fields with `fixed: true` can't be edited.

| Type | Editor |
| --- | --- |
| text, number, money, rating | An input inside the cell, same height |
| long, place, emails, phones | A popover under the cell, 320px wide. Lists have Add, Remove and "Make first" (the contract keeps the main one first). |
| date, time | `DateField`, `TimeField` (3.12), opened |
| choice, record, member | `Combobox` (3.13), opened. Choice and record can create. |
| choices | `MultiCombobox` |
| yes | Space or a click flips it |

**Selecting many.** The header checkbox selects the loaded rows. A line then appears under the header: "All 100 on screen are selected. Select all 2,134 that match". Shift and click selects a range. With a selection, a bar rises from the bottom of the table, above the footer:

```
│ 37 selected   [Add to segment] [Change a field] [Assign] [Export]  [⋯]  [Clear] │   44px, bg-lime-ink text-white, rounded-control, 12px from the edges
```

`⋯` holds Merge (two or more of one kind), "Check emails" and "Move to bin". Bulk changes over 50 records open `ApprovalSheet` without a cost line. Smaller ones run and show an undo toast.

**Sorting.** One sort at a time, as in the contract's `Sort`. The header cell's menu (click, or Enter on a focused header) has: Sort A to Z, Sort Z to A, Filter by this field, Make wider, Make narrower, Hide. The sorted column shows a 10px arrow.

**Filters and views.** Above the table, in the page header's `tabs` slot, sits the view strip:

```
All people │ My people │ Agreed to email │ + │                [⌕ Find] [Filter 2] [Columns] [⋯]
```

- Each view is a tab. `+` saves the current filter, sort and columns as a new view after asking for a name and "Only me" or "The team" (kit `Radios` in a `Sheet`).
- A change to a view saves by itself after 600 ms. An edit to a shared view by a Member is kept for that person only, with a line "You changed this view. Save for the team · Put it back". Admins save for everyone.
- "Filter" opens `FilterBuilder` in a popover. Active rules show as `FilterChips` in a 36px row under the strip. Each chip opens its rule; `×` removes it.
- "Find" is kit `Search`, 220px. It fills `Query.search` after a 250 ms pause.
- View `⋯`: Rename, Duplicate, Share with the team or Only me, Delete, Export this view, Import.
- Two views are built in and can't be deleted: "All {things}" and "My {things}" (assigned to me).

**Columns.** "Columns" opens a 280px popover: a find field, then every field with a kit `Check`. Shown ones come first and can be reordered by dragging the grip or with ↑ and ↓ buttons that appear on focus. "New field" at the bottom opens the custom field sheet (4.35) for Admins. A column edge drags to resize. A double click fits the content.

**Paste.** With a cell selected, pasting rows and columns copied from a spreadsheet fills cells down and to the right. Values are checked against each column's type. Cells that don't fit are left alone and counted. Pasting over more than 50 filled cells asks first with kit `Confirm`: "Replace 120 values? You can undo this." Otherwise it applies and shows "Pasted 120 values. 3 didn’t fit. Undo". Paste never makes new rows; that is Import.

**Totals.** The footer always shows the count of the whole match (`Page.total`), not of the loaded rows. Number and money columns show their sum. A click on a footer cell opens a `Menu`: Sum, Average, Least, Most, None.

**Long lists.** Rows come 100 at a time through `Query.cursor`. The next page loads when the last 20 rows come into view. Only rows on screen are in the page (`@tanstack/react-virtual`, fixed 36px height, 10 rows of overscan). While a page takes over 0.5 s, the last row is a `Waiting` reading "Loading more people". Scroll position, selection and the open Peek survive a refresh of the data.

**Keyboard.**

| Key | Does |
| --- | --- |
| ↑ ↓ ← → | Move the active cell |
| Enter, F2, or typing | Edit |
| Escape | Leave the edit; again, clear the selection |
| Tab, Shift+Tab | While editing: save and move. Otherwise: leave the table. |
| Space | Open the row's Peek |
| X | Select or unselect the row |
| Shift+↑ ↓ | Extend the selection |
| ⌘A | Select all on screen |
| ⌘C, ⌘V | Copy the cell, paste |
| ⌘Z | Undo the last change (3.14) |
| Delete | Empty the cell (with undo) |
| / | Focus Find |
| F | Open Filter |

The table is `role="grid"` with `aria-rowcount` set to the total, and each cell announces its column title and value.

**States.**

| State | Shows |
| --- | --- |
| First load | Header row, then `Waiting` "Loading {things}" 24px under it |
| No records at all | The page's `empty` (kit `Empty`) in place of the rows; header and footer hidden |
| No match | Rows area: "Nothing matches these filters." and a "Clear filters" button |
| Error | Kit `Notice` above the header row; rows stay |
| Stale | `Stale` bar above the header row (3.16) |
| Read only | No cell editor; the tooltip says why |
| Offline | Editing off; selection, sort and filter still work on loaded rows |

**Phone.** Under 640px the table becomes a list. Each row is 60px: the first column in `font-medium`, and under it the next two shown columns joined by " · ". A tap opens the Peek, where editing happens. "Select" in the header turns on checkboxes. The view strip scrolls sideways. Filter, Columns and `⋯` fold into one `⋯` menu. The footer shows only the count.

### 3.2 Board

```ts
function Board<C extends { id: string }>(p: {
  label: string;
  columns: { id: string; title: string; color: string; count: number; sum?: string; folded?: boolean }[];
  cards: Record<string, C[] | undefined>;         // by column id; undefined = loading
  more: Record<string, boolean>; onMore: (column: string) => void;
  card: (c: C) => ReactNode;                      // content only; the Board draws the frame
  onMove: (card: string, to: string, before: string | null) => Promise<void>;
  onOpen: (c: C) => void; onAdd?: (column: string) => void;
  canMove?: (card: C, to: string) => boolean; readOnly?: boolean;
}): ReactNode
```

Columns are the choices of a `choice` field. `count` and `sum` come from the contract's `totals(kind, by, sum, filter)`.

| Part | Size |
| --- | --- |
| Column | 272px wide, 12px apart, fills the height, scrolls by itself |
| Column header | 36px: 8px colour dot, title `text-section-title`, count `text-fg-2 tabular-nums`, sum right-aligned, `+` icon button |
| Card | `rounded-control border border-line-2 bg-surface shadow-xs p-3`, 8px apart, at least 64px high |
| Folded column | 40px wide, title turned 90°, count under it. A click or Enter unfolds it. |
| Drop place | A 2px leaf line between cards, or a dashed `border-line-3` box in an empty column |

**Dragging.** Press and move 4px to pick a card up. It lifts (`shadow-md`, 2° tilt, 120 ms). Its place keeps a `bg-hover` gap. Columns scroll when the pointer is within 48px of an edge. Dropping moves the card at once and runs `onMove`. The toast reads "Moved {name} to {column}. Undo". A failed move puts the card back with a red toast. Order within a column is kept.

**Keyboard path.** Cards are in the tab order. ↑ and ↓ move between cards, ← and → between columns. Enter opens the Peek. Space picks the card up: the screen reader hears "Picked up {name}. Use the arrow keys to move it, Space to drop, Escape to cancel." Arrows then move it, Space drops and Escape cancels. `M` on a focused card opens a `Menu` of columns, "Move to", which is also in the card's `⋯` menu and is the path on touch screens.

**States.** A loading column shows `Waiting` "Loading deals". An empty column shows "Nothing here" in `text-fg-3` and the `+` button. Read only: no drag; the tooltip on a card says why. Offline: no drag.

**Phone.** Columns are full width and snap one at a time when swiped sideways. A strip of column names with counts sits on top and scrolls with them. Cards don't drag on touch. "Move to" does it.

### 3.3 Peek, and when a full page is used instead

```ts
function Peek(p: { open: boolean; onClose: () => void; title: string;
  href: string;                 // the full page, for "Open"
  onPrev?: () => void; onNext?: () => void;
  children: ReactNode; footer?: ReactNode }): ReactNode
```

A Peek is a panel on the right of the main panel. The page behind it stays usable.

```
┌ list (still scrolls, still clickable) ──────────┬ Peek 480 ───────────────┐
│                                                 │ ‹ › 3 of 37   [Open] [×]│ 44px bar
│                                                 │ RecordHeader            │
│                                                 │ FieldList               │
│                                                 │ Composer                │
│                                                 │ Timeline                │
└─────────────────────────────────────────────────┴─────────────────────────┘
```

- Width 480px, from 400 to 640 by dragging its left edge (kept per person). `bg-surface`, left `border-line-2`, `shadow-lg`. No scrim.
- It slides in from the right in 280 ms (`--dur-sheet`, `--ease-drawer-curve`) and out in 220 ms. With reduced motion it fades.
- It is in the URL as `?peek={kind}:{id}`, so it can be linked, and Back closes it.
- Opening another row swaps the content without the slide.
- Keys: Escape closes it. ↑ and ↓ in the list move to the next record. ⌘Enter opens the full page. Focus moves into the Peek only on Tab or a click, so arrow keys keep working in the list.
- It is a Base UI `Dialog` with `modal={false}`, labelled by the record's name.
- Phone: full screen, with a back arrow in place of `×`. Swiping right from the left edge closes it.

**Peek or page.**

| Use the Peek | Use the full page |
| --- | --- |
| From any list, board or search inside a list | From ⌘K, a link in the history, a notification, an email, or "Open" in the Peek |
| To read, edit fields, add a note or a task | To work on one record for a while, with its related lists beside the history |
| Tasks, notes, invoices, bookings, automation runs, form answers: always a Peek | People, companies, deals, segments, campaigns, automations, forms |

Both draw the same parts (`RecordHeader`, `FieldList`, `Composer`, `Timeline`). The page adds the related lists.

### 3.4 Record header, field list and copy

```ts
function RecordHeader(p: { kind: Kind; item: Item; fields: Field[];
  primary?: { title: string; icon?: IconName; onClick: () => void };
  menu: Choice[];                                    // kit Choice
  onRename: (title: string) => Promise<void>; compact?: boolean }): ReactNode
function FieldList(p: { item: Item; fields: Field[]; shown: string[];
  onEdit: (key: string, value: Value) => Promise<void>; readOnly?: boolean }): ReactNode
function CopyValue(p: { text: string; label: string; children?: ReactNode }): ReactNode
```

```
(AL)  Ann Lee                                   [New deal] [⋯]
      Head of Growth at Acme · Dhaka
      ● Agreed    Assigned to (FI) Faisal
      ann@acme.com ⧉   +880 1711 000000 ⧉   linkedin.com/in/ann-lee ⧉ ↗
```

- Avatar 40px (32 when `compact`, in a Peek): initials on `bg-lime-soft text-sage` for people, the site's icon or initials on `bg-hover` with `rounded-control` for companies, a stage-coloured square for deals.
- The name is `text-page-title` (`text-title` when compact). A click turns it into a field. Enter saves, Escape cancels.
- Line two is one line, cut with an ellipsis: job title, company (a link), city.
- Line three: the consent `Tag` (people only), "Assigned to" with a `Combobox` of team members, and for deals the amount and close date.
- Line four: every email, phone and LinkedIn address in full. Each is a `CopyValue`: the text, then a 24px copy button that is always visible. After a click it shows a check for 1.6 s and the screen reader hears "Copied". More than two of one kind wrap to further lines; nothing is hidden behind "+2" here.
- `primary` and `menu` are fixed for each kind in 4.3, 4.5 and 4.7.

**FieldList.** Two columns: label 132px in `text-fg-2`, value beside it. Rows are 32px. A click on a value edits it with the same editors as the table. Empty values read "Add" in `text-fg-3`. "Show all fields" at the bottom unfolds the ones not in `shown`. Admins also see "Edit fields", which goes to Settings, Custom fields.

### 3.5 History timeline

```ts
type Happening = { id: string; at: number; kind: HappeningKind; part: Part;   // Part: see 7.6
  text: string;                       // "Filled in “Book a demo”", written by the server
  by?: { name: string }; about: Ref[]; detail?: { label: string; value: string }[];
  href?: string; changes?: number };  // changes: field changes folded into this line
function Timeline(p: { about: Ref; kinds?: HappeningKind[]; compact?: boolean }): ReactNode
```

```
[All] [Notes] [Email] [Forms] [Meetings] [Deals] [Website]      ☐ Field changes
Today
 ◉ 14:02  Clicked “See pricing” in December news                ›
 ◉ 11:40  Faisal added a note
          “Asked for a quote for 3 sites.”
Mon 14 Dec
 ◉ 16:15  Filled in “Book a demo”                               ›
 ◉ 16:15  3 fields changed                                      ›
          Show earlier
```

- The filter row is a set of toggle chips (`rounded-chip`, 28px). "Field changes" is off at first, and runs of them fold into one line.
- Each line: a 24px circle in the part's soft colour with its 12px icon (7.6), the time in `text-meta tabular-nums text-fg-2` (56px column), then one sentence. Notes and email replies show their text under it, up to 4 lines, then "Show all".
- `›` unfolds `detail` as a two-column list, and links to `href` when there is one ("Open the campaign").
- Days are grouped under `text-meta font-medium text-fg-2` headings: Today, Yesterday, then "Mon 14 Dec".
- It loads 30 lines. "Show earlier" loads 30 more. New lines appear at the top without moving what is being read; a "2 new" button appears instead when the top is out of view.
- A note or task made by the reader can be edited or moved to the bin from its `⋯`.
- States: `Waiting` "Loading history". Empty: "Nothing has happened yet. Notes, emails, form answers and meetings will show here." Error: `Failed`.
- A company's timeline includes its people's happenings, each with the person's name first.

### 3.6 Filter builder

One builder serves saved views, segments and the "Check" step of automations. Field rules are the contract's `Rule` and `Filter`, untouched: the operators offered for a field are `OPS[field.type]`, and they are worded by `OP_WORDS`. Segments and automations add one more kind of rule, about what a person did, which climbOS answers from `happenings`.

```ts
type Did = { did: boolean; what: HappeningKind; detail?: string;       // detail: which form, campaign, page
             times?: number; within?: { days: number } | { from: string; to: string } };
type AnyRule = Rule | Did | AnyFilter;
type AnyFilter = { match: "all" | "any"; rules: AnyRule[] };            // groups nest one level only
function FilterBuilder(p: { kind: Kind; fields: Field[]; value: AnyFilter; onChange: (f: AnyFilter) => void;
  happenings?: boolean;                    // off for views, so their filter stays a plain contract Filter
  count?: { n: number | undefined; noun: string }; inline?: boolean }): ReactNode
function FilterChips(p: { kind: Kind; fields: Field[]; value: AnyFilter; onChange: (f: AnyFilter) => void }): ReactNode
```

```
People who match [all ▾] of these                          1,204 people match
┌────────────────────────────────────────────────────────────────────────┐
│ [Country        ▾] [is any of ▾] [Bangladesh ×][India ×]           [×] │
│ [Consent        ▾] [is any of ▾] [Agreed ×]                        [×] │
│ [Did            ▾] [filled in a form ▾] [Book a demo ▾]                │
│                    [at least 1 time ▾] [in the last 30 days ▾]     [×] │
│ ┌ [any ▾] of these ──────────────────────────────────────────────┐ [×] │
│ │ [Job title ▾] [contains ▾] [founder       ]                [×] │     │
│ │ [Job title ▾] [contains ▾] [owner         ]                [×] │     │
│ └ + Add filter ──────────────────────────────────────────────────┘     │
│ + Add filter    + Add group                                            │
└────────────────────────────────────────────────────────────────────────┘
```

- In a popover it is 560px wide. `inline` (segments, automations) fills its card.
- The first control of a row is a `Combobox` of fields, grouped: the kind's own fields, then "Company" fields for people, then "Did" and "Didn’t" when `happenings` is on.
- The operator is kit `Select` over `OPS[field.type]`, titled by `OP_WORDS`. A new row starts on the first operator of its type.

| Operator (`Op`) | Words | Value control |
| --- | --- | --- |
| `has`, `hasnt`, `starts` | contains, doesn’t contain, starts with | kit `Field` |
| `is`, `isnt` | is, isn’t | `Field` for text and emails, `NumberField` for number and rating, a Yes or No `Select` for `yes` |
| `more`, `less` | is more than, is less than | `NumberField` |
| `before`, `after` | is before, is after | `DateField` |
| `past`, `next` | was in the last, is in the next | `NumberField` followed by the word "days" |
| `any`, `none` | is any of, is none of | `MultiCombobox` of the field's choices, of records for `record`, of team members for `member` |
| `empty`, `filled` | is empty, is filled in | none |

- A "Did" row reads as a sentence. The happening list uses the words in 6.1. `detail` is a `Combobox` of the forms, campaigns, meeting types or pages that fit. "times" offers at least 1, 2, 3, 5, 10. "within" offers ever, the last 7, 30, 90 days, or between two dates.
- The count updates 300 ms after the last change. While it loads over 0.5 s it reads "Counting…". At zero it reads "Nobody matches yet" in amber.
- A half-filled row doesn't filter and has a `border-amber` edge. It is dropped when the builder closes.
- Keys: Tab through the controls in order. ⌘Enter adds a row. Backspace in an empty value removes the row and moves focus up.
- Phone: each row stacks its controls, full width, with `×` at the top right.

`FilterChips` shows one chip for each top-level rule ("Country: Bangladesh, India", "Filled in Book a demo, last 30 days") and one chip for each group ("2 of any").

### 3.7 Activity composer

```ts
function Composer(p: { about: Ref[]; onDone: () => void; start?: "note" | "task" }): ReactNode
```

```
[Note] [Task]
┌──────────────────────────────────────────────────────┐
│ Write a note…                                        │
└──────────────────────────────────────────────────────┘
                                    ⌘Enter  [Save note]
```

- It sits above the timeline on every person, company and deal, folded to one 36px line until focused.
- **Note:** kit `TextArea` that grows from 2 to 12 lines. `@` opens a `Combobox` of team members, and the person named gets it on their Home. ⌘Enter saves. The note appears at the top of the timeline at once.
- **Task:** a title `Field`, "Due" `DateField` with quick picks, "For" `Combobox` of team members (starts as me), and the record it is about, already filled in. Enter in the title saves.
- Notes and tasks are the contract's `note` and `task` kinds, with `about` set to the record.
- A draft is kept for each record in `sessionStorage` and comes back if the Peek was closed by mistake.
- States: saving disables the button and reads "Saving…". Failure keeps the text and shows a kit `Notice`. Offline: the button is off with "You’re offline".
- There is no email tab. One-to-one email isn't in this build (see "Choices I made").

### 3.8 Stepper

```ts
function Stepper(p: { steps: { id: string; title: string; note?: string }[]; at: string;
  done: string[]; onGo?: (id: string) => void }): ReactNode
```

```
① Add ─── ② Match columns ─── ③ Already here ─── ④ Check ─── ⑤ Import
```

A row of numbered steps, 40px high, under the page header. A finished step shows a check in `bg-leaf` and can be clicked to go back. The current step is `font-medium`. Later steps are `text-fg-3` and can't be clicked. Under 640px it shows only "Step 2 of 5: Match columns" and a `Meter`. The steps of the import flow are in 4.9. Leaving a flow part-way keeps it as a draft; nothing is lost and nothing has happened.

### 3.9 Command menu

```ts
type Command = { id: string; title: string; icon: IconName; group: "Go to" | "New" | "Do";
  keys?: string; words?: string;            // extra words to match
  run: (app: { router; team; role }) => void; show?: (app) => boolean };
function CommandMenu(): ReactNode           // mounted once in the shell
```

Each part exports its commands from its own file (`screens/{part}.commands.ts`), and `screens/commands.ts` joins them. No part edits another's list. The shell already sends two window events: `climbos:search` (⌘K, the sidebar's search button, the Mac menu's Find) and `climbos:ask` (⌘J, the sparkles button). `CommandMenu` opens on the first and the assistant on the second.

```
┌───────────────────────────────────────────────┐
│ ⌕ Search people, companies, deals, or type a  │  48px
│   command                                     │
├───────────────────────────────────────────────┤
│ RECENT                                        │
│ (AL) Ann Lee · Acme                           │  rows 36
│ ▤ December news · Campaign                    │
│ NEW                                           │
│ + New person                                C │
│ + New deal                                    │
│ GO TO                                         │
│ → People                                 G P  │
├───────────────────────────────────────────────┤
│ ↑↓ to move   ↵ to open   ⌘↵ full page   esc   │  32px
└───────────────────────────────────────────────┘
```

- ⌘K, or Ctrl+K, opens it from anywhere. So do the sidebar's search field and `/` when no table is on the page. It is 640px wide, 15% from the top, at most 60% of the window high, `rounded-panel shadow-lg`, over a scrim.
- Empty: the last 5 records opened, then New, then Go to.
- Typing filters commands at once. From the second letter it also searches records (`search.all`, 150 ms pause): people, companies, deals, segments, campaigns, automations, forms and test reports, up to 5 of each, grouped by kind, each row showing a second fact (company, amount, date).
- The last row is always "Ask climbOS: “{what was typed}”". It opens the assistant with that message.
- Enter runs the row. On a record, Enter opens its Peek on the current list when the kind matches, otherwise its page. ⌘Enter always opens the page.
- States: searching over 0.5 s shows a 2px moving bar under the field and "Searching". Nothing found: "Nothing called “{text}”." with the Ask row under it. Error: "Search isn’t answering. Commands still work."
- Phone: full screen, with the field at the top.

**Keys outside the menu** (off while typing in a field):

| Key | Does |
| --- | --- |
| ⌘K | Command menu |
| ⌘J | Ask climbOS |
| C | New record of the kind on screen |
| G then H, T, P, C, D, S, M, A, R | Go to Home, Tasks, People, Companies, Deals, Segments, Campaigns (M for mail), Automations, Reports |
| ? | A sheet listing these keys |
| ⌘Z | Undo |

### 3.10 Approval sheet

```ts
function ApprovalSheet(p: { open: boolean; onClose: () => void;
  title: string;                                   // "Send this campaign?"
  what: ReactNode;                                 // one or two lines
  to?: { count: number; noun: string; who: string; // "1,204 people in Newsletter readers"
         left?: { count: number; why: string }[];  // "38 haven’t agreed to email"
         onSee?: () => void };
  cost?: { amount: number | null; note?: string }; // micro-dollars; null means free
  when?: string;                                   // "Now" or "Tue 23 Dec at 09:00, Dhaka time"
  checks?: { state: "pass" | "warn" | "stop"; text: string;
             fix?: { title: string; onClick: () => void } }[];
  act: { title: string; danger?: boolean; hold?: number; run: () => Promise<void> };
  kind: "send" | "spend" | "share" | "delete" | "change" }): ReactNode
```

```
┌ Send this campaign? ───────────────────────────────────┐
│ What     December news                                 │
│          “Three fixes that raised sign-ups”            │
│ To       1,204 people in Newsletter readers   See them │
│          38 left out: haven’t agreed to email          │
│          12 left out: unsubscribed                     │
│ From     Faisal at climbOS <news@mail.climbos.app>     │
│ When     Tue 23 Dec at 09:00, Dhaka time               │
│ Cost     Free                                          │
│ ─────────────────────────────────────────────────────  │
│ ✓ Sending domain is verified                           │
│ ✓ Unsubscribe link is in the email                     │
│ ! 214 addresses haven’t been checked      Check them   │
├────────────────────────────────────────────────────────┤
│                         [Cancel] [Schedule for 1,204]  │
└────────────────────────────────────────────────────────┘
```

- Kit `Sheet`, `max-w-[520px]`. Rows are a two-column list: label 72px in `text-fg-2`, value beside it. Numbers are `tabular-nums`.
- A `stop` check is red and turns the button off. A `warn` check is amber and doesn't. `fix` is a text button at the right of its line.
- The button names the act and the count. It is never "OK", "Confirm" or "Yes".
- **Admins** see the button as written. **Members** see "Ask for approval" in its place when `kind` is `send`, with a `Combobox` "Ask" listing the team's admins and an optional note. That makes a request, which shows on the admin's Home (4.1) and marks the thing "Waiting for approval". For every other `kind` a Member acts directly.
- `hold` (seconds) delays the act after the yes. A toast counts down: "Sending in 30 s. Stop". It is used for "Send now" (30 s).
- While `run` works, the button reads its "-ing" form ("Scheduling…") and the sheet can't be closed. Failure shows a kit `Notice` above the checks and nothing has happened.
- Offline: the button is off and a line reads "You’re offline. Nothing was sent."
- Plain deletes that reach nobody outside use kit `Confirm`. `ApprovalSheet` is for anything with recipients, a cost, or more than 50 records.

### 3.11 Connection card

```ts
type Link = { id: string; name: string; icon: IconName; does: string;   // "Form answers arrive on the right person"
  state: "off" | "checking" | "on" | "trouble" | "paused" | "closed";
  account?: string; since?: number; last?: number; counts?: string;     // "4 forms followed · 312 answers"
  trouble?: string };
function ConnectionCard(p: { link: Link; canChange: boolean;
  onConnect: () => void; onDisconnect: () => void; onPause?: (on: boolean) => void;
  children?: ReactNode }): ReactNode      // children: rows for "what to follow", "match fields"
```

```
┌──────────────────────────────────────────────────────────────┐
│ ▣ Livoform                              ● Connected  [⋯]     │
│   Form answers arrive on the right person                    │
│   faisal@airlystudio.com · 4 forms followed · last answer 14:02 │
├──────────────────────────────────────────────────────────────┤
│   Forms to follow                               [Choose]     │
│   Fields                          3 of 5 matched [Match]     │
└──────────────────────────────────────────────────────────────┘
```

| State | Tag | Line | Button |
| --- | --- | --- | --- |
| `off` | none | `does` | "Connect" (primary) |
| `checking` | none | kit `Waiting` "Checking the key with {name}" | off |
| `on` | green "Connected" | account, counts, last | `⋯`: Pause, Disconnect… |
| `trouble` | amber "Needs a look" | `trouble`, such as "The key stopped working on 14 Dec." | "Connect again" |
| `paused` | gray "Paused" | "Nothing arrives while it’s paused." | "Resume" |
| `closed` | gray "Not ready yet" | "climbOS is still setting this up." | none |

"Connect" opens a kit `Sheet` with one `Field` for the key, one sentence on where to find it, and "Check and connect". This is the pattern `NewTracker` uses today. The key is checked before it is saved and is never shown again. "Disconnect…" asks with kit `Confirm`: "Disconnect {name}? New {things} stop arriving. What already arrived stays." Members see the card without buttons, and the notice at the top of the page says why.

### 3.12 Date and time

```ts
function DateField(p: { label: string; value: string | null;            // "2026-12-20", the contract's date
  onChange: (v: string | null) => void; min?: string; max?: string;
  quick?: "future" | "past" | "none"; className?: string; open?: boolean }): ReactNode
function TimeField(p: { label: string; value: string | null; onChange: (v: string | null) => void; step?: 15 | 30 }): ReactNode  // "09:30"
function DateRange(p: { label: string; value: { from: string; to: string; preset?: string };
  onChange: (v) => void; compare?: boolean; onCompare?: (on: boolean) => void }): ReactNode
```

```
┌ quick picks ──┬ December 2026            ‹  › ┐
│ Today         │ Mo Tu We Th Fr Sa Su          │
│ Tomorrow      │     1  2  3  4  5  6          │
│ Next Monday   │  7  8  9 10 11 12 13          │
│ In a week     │ 14 15 16 17 18 19 [20]        │
│ In a month    │ 21 22 23 24 25 26 27          │
│ No date       │ 28 29 30 31                   │
└───────────────┴───────────────────────────────┘
```

- `DateField` is a text field, 32px high and 140px wide, with a calendar icon. It accepts typing: "20 Dec", "12/20", "tomorrow", "next fri", "+3d". What it understood shows under the field while typing ("Sat 20 Dec 2026"). What it can't read gets a red edge and "Type a date such as 20 Dec".
- The popover is a Base UI `Popover`: quick picks (132px) and a month grid of 32px cells. Today has a `border-line-3` ring. The chosen day is `bg-leaf text-white`. Days outside `min` and `max` are `text-fg-3` and can't be chosen.
- `quick="future"`: Today, Tomorrow, Next Monday, In a week, In a month, No date. `quick="past"`: Today, Yesterday, A week ago, A month ago.
- Keys in the grid: arrows move by a day or a week, PageUp and PageDown by a month, Home and End to the ends of the week, Enter chooses, Escape closes. The grid is `role="grid"`, and each day's label is the full date.
- The week starts on Monday unless the browser's region starts it on Sunday.
- A `time` field (an ISO moment in the contract) is edited with a `DateField` and a `TimeField` side by side.
- `TimeField` is a `Combobox` of times every `step` minutes (default 30) that also accepts typing ("9", "9:30", "2pm"). It shows 12 or 24 hours as the browser does.
- Times are shown in the reader's own zone. Anything that will happen later (a schedule, a wait) names the zone beside it: "09:00, Dhaka time".
- `DateRange` is a button showing the range ("Last 30 days"). Its popover has presets on the left (Today, Last 7 days, Last 30 days, This month, Last month, This quarter, This year, Custom) and two month grids for Custom. With `compare`, a kit `Check` "Compare with the period before" sits under the presets.
- Phone: the popover becomes a sheet at the bottom of the screen, with 44px cells.

### 3.13 Combobox with create

```ts
type Option = { id: string; title: string; note?: string; icon?: IconName; color?: string; avatar?: string };
function Combobox(p: { label: string; value: string | null; options: Option[] | undefined;   // undefined = loading
  onChange: (id: string | null) => void; onSearch?: (text: string) => void;                  // set: the server filters
  onCreate?: (text: string) => Promise<string>;                                              // answers the new id
  createWord?: string;                                                                       // "company"
  placeholder?: string; clearable?: boolean; className?: string; open?: boolean }): ReactNode
function MultiCombobox(p: /* the same, with */ { value: string[]; onChange: (ids: string[]) => void }): ReactNode
```

- Closed, it looks like kit `Select` (32px, `rounded-control`, chevron). Open, the trigger becomes a text field and a list drops under it in the kit's popup style: rows 32px, at most 8 visible, then it scrolls.
- Typing filters. With `onSearch`, the filter runs on the server after 200 ms, and a 2px moving bar shows under the field if that takes over 0.5 s.
- With `onCreate`, when the text matches no option exactly the last row reads `+ Create {createWord} “{text}”`. Enter on it creates, chooses and closes. While creating, the row reads "Creating…". Failure keeps the list open and shows the reason in red under the field.
- `MultiCombobox` shows chosen options as chips inside the field (label and `×`). Backspace in an empty field removes the last chip. The list stays open while choosing, and chosen rows show a check.
- Keys: ↓ opens, ↑ and ↓ move, Enter chooses, Escape closes and keeps the old value, Tab chooses the highlighted row and moves on.
- States: loading "Loading…" row; no options "Nothing to choose yet"; no match without create "No match for “{text}”".
- Kit `Select` stays for short fixed lists (up to 8 choices that never grow). Everything longer or creatable uses `Combobox`.

### 3.14 Toasts and undo

```ts
function toast(t: { text: string; tone?: "plain" | "red"; action?: { title: string; onClick: () => void }; seconds?: number }): void
function undoable(t: { text: string; undo: () => Promise<void> }): void   // also bound to ⌘Z
```

- Toasts stack at the bottom left of the main panel, 16px in, at most three, newest lowest. Each is 320 to 420px wide and at least 40px high: `bg-lime-ink text-white rounded-control shadow-md px-3`, the action as an underlined text button on the right.
- They enter by rising 8px and fading in over 200 ms, and leave by fading over 150 ms. With reduced motion they only fade.
- A plain toast stays 4 s. One with an action stays 8 s. A red one stays until closed. Hover or focus stops the clock. Escape closes the newest.
- They are announced politely (`role="status"`), and red ones as alerts.
- `undoable` shows "{text}. Undo". ⌘Z runs the newest undo while its toast is on screen and focus isn't in a field. After the undo: "Put back." for 2 s. If the undo fails: "That couldn’t be undone. {reason}".
- What gets an undo: a cell edit, a paste, a card move, a bulk field change, adding to or removing from a segment, a task marked done, a move to the bin (the contract's `restore`), a dismissed duplicate, a closed setup item.
- What never gets a toast: a result the person is already looking at. A row appearing in a list needs no "Saved".
- Phone: toasts span the width, above the bottom safe area.

### 3.15 Progress

```ts
function Job(p: { text: string; done: number; total: number | null;       // null: size not known yet
  slow?: string;                          // what is slow and why
  canLeave?: boolean; onStop?: () => void; className?: string }): ReactNode
function JobsRow(): ReactNode             // sidebar row; lists jobs.running for the team
```

```
Importing people                                         640 of 2,000
▓▓▓▓▓▓▓▓▓▓░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░
Checking each one against the people already here. You can close this page.   [Stop]
```

- The bar is kit `Meter` (6px, `bg-leaf`). The count is `tabular-nums` and right-aligned. With `total` null it is the moving bar of kit `Waiting`.
- `text` names the work in the "-ing" form. `slow` is one sentence on what takes the time. `canLeave` adds "You can close this page."
- Every job over 10 s runs on the server and is listed by `jobs.running`. `JobsRow` shows the newest in the sidebar: a 14px ring, its name, its percent. A click opens a popover with all running jobs and those finished in the last hour, each linking to its page.
- When a job finishes while the person is elsewhere, a toast says so with an "Open" action: "Imported 1,962 people. Open".
- Kit `Waiting` stays for waits of unknown length under about 10 s.

### 3.16 Empty and blocked states

| Part | Looks like | Used when |
| --- | --- | --- |
| Kit `Empty` | 24px icon, title, one sentence, one primary button and at most one plain button | A page or list has nothing yet. The words for each are in section 4. |
| `Blocked` | Kit `Empty` with the lock icon. Title "This isn’t yours to open". Text names why. Button "Back to Home". | A record of another team, or a staff page. If the record is in another of the person's teams, the button is "Switch to {team}". |
| `OfflineBar` | A 36px amber bar at the top of the main panel: "You’re offline. What you see may be old, and changes are off until you’re back." It goes away by itself and the page reloads its data. | `call` throws `offline` and the browser reports no connection. Checked again every 5 s. |
| `Stale` | A 36px `bg-surface-2` bar: "The customer list isn’t answering. This is what climbOS last saw, at 14:02. Trying again…" with a "Try now" button. | The contract throws `CrmError` with code `offline` or `server`. Reading continues from the last copy. Editing is off. |
| `Failed` | Kit `Notice` (red) with the reason and "Try again" | A load or an action failed |
| Read only | Controls disabled; `Tip` on each: "Only the owner and admins can do this." | A Member on something for Admins |

Rules for empty states: the title says what will be here, the sentence says what it is for, and the button starts it. An empty page never shows a table header, a chart frame or a zero.

### 3.17 Workspace

```ts
function Workspace(p: { title: ReactNode; back: string; state?: string;    // "Saved", "Saving…", "Draft"
  actions: ReactNode; left?: ReactNode; right?: ReactNode; children: ReactNode }): ReactNode
```

The frame for the email editor and the automation canvas. It covers the whole window (`fixed inset-0 z-30 bg-shell`) and hides the sidebar.

```
┌ ‹ Back │ December news · Saved        [Phone|Desktop] [Send a test] [Done] ┐ 48px, in-data-mac:pl-21
├ left 240 ─┬────────────── children ─────────────────────┬ right 320 ──────┤
```

`left` and `right` are optional panels with `bg-surface` and a hairline. Escape goes back when nothing else is open. The Ask climbOS panel still opens over it. Under 900px, `left` and `right` become sheets that rise from the bottom, opened by buttons in the bar.

### 3.18 Charts

Specified in 7.5. Every chart is one of `Stat`, `Bars`, `Line`, `Funnel` or `Split`.

### 3.19 Kit additions and icons

Added to `kit.tsx` in step 0:

| Addition | What |
| --- | --- |
| `Avatar({ name, src?, size = 24, square? })` | Initials or picture. `square` uses `rounded-control`, for companies. |
| `Box({ on, mixed?, onChange, label })` | The 16px checkbox alone, for tables. Same look as `Check`. |
| `Segmented({ label, value, options, onChange })` | Two to four choices in one 32px control (`rounded-control bg-press p-0.5`, the chosen one `bg-surface shadow-xs`). Board or Table, Phone or Desktop. Arrow keys move. |
| `Popover({ trigger, children, width, align })` | Base UI `Popover` in the kit's popup style |
| `Kbd({ keys })` | Key hints: `text-caption text-fg-3 border border-line-2 rounded-tiny px-1` |
| `Tabs` | Gains `href` (a tab can be a link) and `count` (a `tabular-nums text-fg-3` number after the title) |
| `PageHeader` | Gains `back?: { href: string; title: string }`, a small link above the title on record pages |
| `Tag` | Gains `tone: "blue"` (`bg-blue-soft text-blue`), for neutral states such as "Scheduled" |
| `Field` | Gains `error?: string`: red edge and the sentence under it in `text-meta text-red` |

`icons.ts` already holds the icons this plan needs, added in step 0. The icon for each part is in 7.6. If a page needs one that isn't there, step 0 adds it; nobody else edits `icons.ts`.

---

## 4. Every page

**States that are the same everywhere,** unless a page says otherwise:

| State | What shows |
| --- | --- |
| Waiting | Kit `Waiting`, with the sentence given on the page |
| Error | `Failed`: the server's sentence and "Try again" |
| Offline | `OfflineBar`; what was loaded stays; changing is off |
| Customer list not answering | `Stale` on pages that read people, companies, deals, tasks or notes |
| No permission | Read only, with the reason in a `Tip`; `Blocked` for a record of another team |
| Not found | Kit `Empty`, lock icon swapped for the part's icon: "This {thing} isn’t here", "It may have been deleted, or it belongs to another team.", button "Back to {list}" |

**Data** names the server functions a page needs, in the `area.verb` form `lib/call.ts` already uses. All take `team`.

**Phone** means under 640px unless a width is given. Every page header wraps its buttons under the title, and more than two buttons fold into one `⋯` menu.

### 4.1 Home — `/app`

**Purpose.** Shows what needs me today.

```
Home                                                        [New ▾]
Saturday 20 December
┌ Waiting for a yes · 2 ─────────────────────────────────────────────┐
│ ✉ December news · to 1,204 people · asked by Rima         [Review] │
│ ⚙ Follow up after a form · automation · asked by Rima     [Review] │
└────────────────────────────────────────────────────────────────────┘
┌ Today · 3 ───────────────────────┐ ┌ New since yesterday ─────────┐
│ ○ Call Ann Lee about the quote   │ │ ◉ 3 answers to Book a demo   │
│   Ann Lee · Overdue 2 days       │ │ ◉ Bo Chen booked Intro call  │
│ ○ Send proposal · North · Today  │ │ ◉ North moved to Proposal    │
│ ▣ 15:00 Demo · Acme              │ │ ◉ acme.com test finished · B │
└──────────────────────────────────┘ └──────────────────────────────┘
┌ This week ─────────────────────────────────────────────────────────┐
│ New people 42 ▲8 │ Open deals 17 · $48,200 │ Clicked 312 │ Grade B │
└────────────────────────────────────────────────────────────────────┘
┌ Finish setting up · 2 of 5 done ──────────────────────────── Hide ┐
```

- **Content, in order.** Waiting for a yes; Today; New since yesterday; This week; Finish setting up. Each is a kit `Card`. An empty section is left out. The subtitle is today's date.
- **Main action.** The button on the first waiting item. In the header, "New" (primary, kit `Menu`): Person, Company, Deal, Task, Campaign, Website test.
- **Other actions.** "Review" opens the campaign's review page or the automation's canvas with the approval sheet open. A task's circle marks it done (undo toast). A task or meeting row opens its Peek. A news row opens the record or list it names. Each number in This week links to the report behind it. A setup row's button goes to that connection or page. "Hide" (Admins) closes setup for the team, with an undo toast.
- **Waiting for a yes.** Admins see requests addressed to any admin, with "Review". Members see their own requests with "Waiting for {admin}" and a "Take it back" text button. Growth ideas in the Suggested state also show here, with "See the idea".
- **Finish setting up** rows: "Bring in your people" (Import), "Set up sending" (Settings, Sending), "Connect your forms", "Connect your meetings", "Put the visits script on your website", "Test your website". A done row shows a check and no button.
- **States.** Waiting: "Loading today". Everything empty and setup done: kit `Empty`, house icon, "Nothing needs you right now", "What needs a yes, what is due today and what is new shows up here.", button "New test". Setup not done and nothing else: the setup card alone, opened.
- **Phone.** One column in the same order. This week becomes a 2 × 2 grid.
- **Data.** `home.get` every 30 s: `asks`, `tasks`, `meetings`, `news`, `week`, `setup`. `tasks.done`, `approvals.withdraw`, `teams.hideSetup`.

### 4.2 People — `/app/people`

**Purpose.** Find, sort and change the people you know.

```
People                                   [⋯] [Import] [+ New person]
Everyone you know, and what they did
All people │ My people │ Agreed to email │ +     [⌕ Find] [Filter] [Columns] [⋯]
┌──┬──────────────┬───────────────────┬─────────┬───────────┬─────────┬─────────┐
│☐ │ Name         │ Email             │ Company │ Phone     │ Consent │ Last    │
│☐ │ (AL) Ann Lee │ ann@acme.com   ⧉  │ Acme    │ +880 17…⧉ │ ● Agreed│ Today   │
│☐ │ (BC) Bo Chen │ bo@north.io    ⧉  │ North   │           │ ○ Not a…│ Mon     │
├──┴──────────────┴───────────────────┴─────────┴───────────┴─────────┴─────────┤
│ 2,134 people                                                                  │
└───────────────────────────────────────────────────────────────────────────────┘
```

- **Content.** `PageHeader` with the view strip in `tabs`, then `DataTable` (3.1) filling the rest. Starting columns: Name, Email, Company, Job title, Phone, LinkedIn, Consent, Assigned to, Last happened, Added. With email checks open, an "Email check" column (the existing `VerdictTag`) is offered in Columns.
- **Main action.** "New person" (primary). A kit `Sheet`: First name, Last name, Email, Company (`Combobox` with create), Phone. Button "Add person". If the email is already known, a line under the field reads "Ann Lee already has this address." with "Open Ann Lee", and the button is off.
- **Other actions.** "Import" goes to `/app/import`. Header `⋯`: Merge duplicates (with the count), Bin, Export all people. A click on a name opens the Peek. Selection bar: Add to segment (`Combobox` with create, in a popover), Change a field, Assign, Export, and under `⋯` Merge, Check emails, Move to bin.
- **Built-in views.** All people; My people (Assigned to is me); Agreed to email (Consent is any of Agreed).
- **Consent column.** A kit `Tag`: green "Agreed", gray "Not agreed", red "Stopped". It can't be edited in the cell. It changes only on the person (4.3).
- **States.** Waiting: "Loading people". Empty: users icon, "No people yet", "Bring in a sheet of contacts, or add the first person by hand.", buttons "Import people" (primary) and "New person". No match: as 3.1.
- **Confirmations.** Move to bin, up to 50: no dialog, toast "Moved 12 people to the bin. Undo". Over 50: `ApprovalSheet`, title "Move 240 people to the bin?", what "They leave lists, segments and campaigns. You can put them back for 30 days.", button "Move 240 to the bin".
- **Phone.** List rows: name, then email · company. The header keeps "New person"; Import moves under `⋯`.
- **Data.** `people.fields`, `people.list` (a contract `Query`), `people.create`, `people.change`, `people.remove`, `people.totals`, `people.export`, `views.list`, `views.save`, `views.remove`, `segments.add`.

### 4.3 A person — `/app/people/[id]`

**Purpose.** Everything about one person, and the place to write what happened.

```
‹ People
(AL) Ann Lee                                         [New deal] [⋯]
     Head of Growth at Acme · Dhaka
     ● Agreed   Assigned to (FI) Faisal
     ann@acme.com ⧉   +880 1711 000000 ⧉   linkedin.com/in/ann-lee ⧉ ↗
┌ Details 320 ───────┬ History ─────────────────────┬ Related 320 ───────┐
│ First name  Ann    │ [Note] [Task]                │ Company            │
│ Last name   Lee    │ ┌ Write a note… ───────────┐ │  ▣ Acme            │
│ Job title   Head…  │ └──────────────────────────┘ │ Deals · 1    [+]   │
│ City        Dhaka  │ [All][Notes][Email][Forms]…  │  Website care $4k  │
│ Show all fields    │ Today                        │ Tasks · 2    [+]   │
│ ─────────────────  │  ◉ 14:02 Clicked “See pric…” │  ○ Call about quote│
│ Email              │  ◉ 11:40 Faisal added a note │ Meetings · 1       │
│  ● Agreed 14 Dec,  │ Mon 14 Dec                   │  15:00 Demo        │
│  by Book a demo    │  ◉ 16:15 Filled in “Book a…” │ Segments · 3       │
│  ☑ Newsletter      │                              │  Newsletter readers│
│  ☐ Offers          │                              │ On the website     │
│  [Stop emails]     │                              │  6 visits, last Mon│
└────────────────────┴──────────────────────────────┴────────────────────┘
```

- **Content.** `RecordHeader` (3.4). Left: `FieldList`, then the Email card. Middle: `Composer` and `Timeline`. Right: Company, Deals, Tasks, Meetings, Segments, On the website. Each right-hand block is a kit `Card` with up to 5 rows and "See all" when there are more.
- **Main action.** "New deal" (primary): the deal sheet (4.6) with this person and their company filled in.
- **Other actions.** Header `⋯`: New task, Add to segment…, Merge with… (a `Combobox` of people, then the compare of 4.10 in a `Sheet`), Export what we hold (downloads one file), Move to bin, Erase for good… (Admins). `+` on Deals and Tasks. Every row on the right opens its Peek. The company name opens the company.
- **The Email card.** The state `Tag`, then how and when it came about: "Agreed on 14 Dec, by filling in Book a demo", or "Not agreed. Added by import on 20 Dec.", or "Stopped on 2 Dec, from an email link." Under it, one kit `Check` for each topic (4.35). The buttons depend on the state:

| State | Button | Who | What it does |
| --- | --- | --- | --- |
| Not agreed | "Record that they agreed…" | Admins | A `Sheet`: "How did they agree?" (kit `Select`: In person or by phone, By email, On a paper or event form, Another way), a required note, the topics. Button "Record agreement". It is written into the history with the admin's name. |
| Agreed | "Stop emails" | Anyone | Kit `Confirm`: "Stop emails to Ann Lee? Campaigns and automations won’t email this person again. Only Ann Lee can start them again, from the link in an old email." Button "Stop emails". |
| Stopped | none | | A line: "Only Ann Lee can start emails again, from the preferences link in an old email." |

- **Email check.** With checks open, each address in the header carries its `VerdictTag` after the copy button. "Check" appears on unchecked ones and opens the cost sheet of 4.34.
- **States.** Waiting: "Loading Ann Lee" (the name from the list when known, else "Loading this person"). Not found: "This person isn’t here", "They may have been merged or deleted.", buttons "Look in the bin" and "Back to People". A merged person's old address goes straight to the kept record.
- **Confirmations.** Move to bin: no dialog, toast "Moved Ann Lee to the bin. Undo", then back to People. Erase: kit `Confirm`, "Erase Ann Lee for good?", "This person’s record, history, form answers and email results are erased from climbOS and the customer list. The address stays on the stop list so it isn’t emailed again. This can’t be undone.", red button "Erase for good".
- **Narrower.** Under 1280px the Related column moves under Details. Under 1024px the three become tabs under the header: History, Details, Related.
- **Phone.** The header stacks, each contact value on its own line with its copy button. Tabs as above. The composer sticks to the bottom as a one-line field.
- **Data.** `people.get`, `people.change`, `happenings.list`, `notes.create`, `tasks.create`, `consent.get`, `consent.record`, `consent.stop`, `people.related`, `people.exportOne`, `people.remove`, `people.erase`, `people.merge`.

### 4.4 Companies — `/app/companies`

**Purpose.** The organisations your people work for, including clients.

- **Layout.** The same as People (4.2): view strip and `DataTable`.
- **Content.** Starting columns: Name, Website, People (count), Open deals (count and value), Assigned to, City, Last happened, Added. Built-in views: All companies, My companies.
- **Main action.** "New company" (primary). A `Sheet`: Name, Website. A known domain shows "Acme already uses acme.com." with "Open Acme".
- **Other actions.** Header `⋯`: Merge duplicates, Bin, Export all companies, Import. Selection bar: Change a field, Assign, Export, and under `⋯` Merge, Move to bin.
- **States.** Waiting: "Loading companies". Empty: building icon, "No companies yet", "Companies are added when you import people who have one, or by hand.", buttons "New company" (primary) and "Import".
- **Phone.** List rows: name, then website · people count.
- **Data.** `companies.fields`, `companies.list`, `companies.create`, `companies.change`, `companies.remove`, `companies.totals`, `companies.export`, `views.*`.

### 4.5 A company — `/app/companies/[id]`

**Purpose.** One client or prospect: its people, its deals, its invoices and its website.

```
‹ Companies
▣ Acme                                               [New deal] [⋯]
  acme.com ⧉ ↗ · Dhaka · 12 people
  Assigned to (FI) Faisal
┌ Details 320 ───────┬ History ─────────────────────┬ Related 320 ───────┐
│ Website  acme.com  │ [Note] [Task]                │ People · 12   [+]  │
│ Industry Retail    │ …                            │  (AL) Ann Lee ●    │
│ Size     50 to 200 │ Today                        │ Deals · 2     [+]  │
│ Show all fields    │  ◉ Ann Lee clicked “See…”    │ Invoices · 3       │
│                    │                              │ Website            │
│                    │                              │  [B] acme.com 14Dec│
│                    │                              │  4 open problems   │
│                    │                              │  [Test this website]│
└────────────────────┴──────────────────────────────┴────────────────────┘
```

- **Content.** As a person, without the Email card. The history also holds the company's people's happenings, each starting with the person's name. Right: People (each with their consent dot), Deals, Invoices, Website.
- **Website block.** The latest test of the company's domain (kit `Grade`, date), the count of open problems (a link to Problems for that site), and "Test this website", which opens `/app/tests/new?address={domain}`. With no test yet: "No test of acme.com yet." and the same button. New test must read `address` from the query.
- **Main action.** "New deal".
- **Other actions.** `⋯`: New person, New task, Merge with…, Move to bin. `+` on People opens the person sheet with the company filled in.
- **States.** Waiting: "Loading this company". Not found: "This company isn’t here", buttons as 4.3.
- **Confirmations.** Move to bin: toast "Moved Acme to the bin. Its 12 people stay. Undo".
- **Narrower and phone.** As 4.3.
- **Data.** `companies.get`, `companies.change`, `happenings.list`, `companies.related`, `runs.list` (by host), `problems.list` (by host).

### 4.6 Deals — `/app/deals`

**Purpose.** See all work you're trying to win, and move it along.

```
Deals                                   [Board|Table] [+ New deal]
Work you’re trying to win
All deals │ My deals │ +                     [⌕ Find] [Filter] [⋯]
┌ ● New 4 · $9,000 ─┐ ┌ ● Talking 6 · $21k ┐ ┌ ● Proposal 3 · $18k┐ ┌W┐┌L┐
│ Website care      │ │ Redesign          │ │ Audit and fixes   │ │o││o│
│ Acme       $4,000 │ │ North      $8,000 │ │ Sky Co     $6,000 │ │n││s│
│ (FI) ○ Tue · 12 d │ │ (RK) No next step │ │ (FI) ○ Overdue    │ │ ││t│
│                   │ │                   │ │                   │ │9││5│
│ + New deal        │ │                   │ │                   │ │ ││ │
└───────────────────┘ └───────────────────┘ └───────────────────┘ └─┘└─┘
```

- **Content.** `Segmented` Board or Table (kept per person; the address carries `?layout=`). Board is the start. Both read the same view, so a filter applies to both.
- **Board.** `Board` (3.2). Columns are the choices of the deal's Stage field, in their order. The starting stages are New, Talking, Proposal, Won, Lost. Won and Lost start folded. Each header shows the count and the sum of Amount.
- **Card.** Line one: the deal's name in `font-medium`. Line two: company on the left, amount on the right (`tabular-nums`). Line three: the assigned person's 20px avatar, the next task and its due day (amber when overdue; "No next step" in `text-fg-3` when there is none), and days in this stage on the right ("12 d").
- **Table.** `DataTable` with Name, Company, Amount, Stage, Close date, Assigned to, Next step, Last happened. The footer sums Amount.
- **Main action.** "New deal" (primary). A `Sheet`: Name, Company (`Combobox` with create), People (`MultiCombobox`), Amount with its currency, Close date, Stage. Button "Add deal". `+` in a column opens it with that stage.
- **Other actions.** A card opens the deal's Peek. A drag moves it. A drop on **Won** shows the toast "Website care is won. Make an invoice", whose action opens the invoice sheet (4.30). A drop on **Lost** opens a small `Sheet`, "Why was it lost?", with a `Combobox` that can create and the buttons "Skip" and "Save reason". View `⋯` as 3.1, plus "Edit stages" for Admins (Settings, Custom fields).
- **States.** Waiting: "Loading deals". Empty: handshake icon, "No deals yet", "A deal is a piece of work you hope to win. Add one here, or from a person or company.", button "New deal". A filter with no match: "Nothing matches these filters." across the board.
- **Phone.** Board, one column at a time (3.2). The `Segmented` control moves into the `⋯` menu.
- **Data.** `deals.fields`, `deals.list` (one call for each column on the board, 50 a time), `deals.totals` (by stage, sum of amount), `deals.create`, `deals.change`, `deals.move`, `deals.remove`, `views.*`.

### 4.7 A deal — `/app/deals/[id]`

**Purpose.** One piece of work, from first talk to invoice.

```
‹ Deals
■ Website care                                   [Mark as won] [⋯]
  Acme · $4,000 · Closes 15 Jan · Assigned to (FI) Faisal
  [ New ][ Talking ][▓ Proposal ▓][ Won ][ Lost ]
┌ Details 320 ───────┬ History ─────────────────────┬ Related 320 ───────┐
│ Amount     $4,000  │ [Note] [Task]                │ People · 2    [+]  │
│ Close date 15 Jan  │ …                            │ Company            │
│ Stage      Proposal│                              │ Tasks · 1     [+]  │
│ Show all fields    │                              │ Invoices · 0  [+]  │
└────────────────────┴──────────────────────────────┴────────────────────┘
```

- **Content.** `RecordHeader`, then the stage bar: one 32px segment for each stage, the current one filled with its colour, earlier ones in `bg-press`. A click on a segment moves the deal there (undo toast). Arrow keys move along the bar and Enter chooses.
- **Main action.** "Mark as won" (primary). Once won, it becomes "Make an invoice". Once lost, "Open again".
- **Other actions.** `⋯`: Mark as lost… (the reason sheet of 4.6), New task, Move to bin. `+` on Invoices opens the invoice sheet (4.30).
- **States.** Waiting: "Loading this deal". Not found as 4.3, with "Back to Deals".
- **Narrower and phone.** As 4.3. The stage bar scrolls sideways and keeps the current stage in view.
- **Data.** `deals.get`, `deals.change`, `deals.move`, `happenings.list`, `deals.related`, `invoices.forDeal`.

### 4.8 Tasks — `/app/tasks`

**Purpose.** What to do next, for me and for the team.

```
Tasks                                                  [+ New task]
What to do next
Mine 7 │ Everyone 19 │ Done
┌ Add a task…                                   [Due ▾]          ┐
Overdue · 2
 ○ Call Ann Lee about the quote    (AL) Ann Lee     2 days late  (FI)
 ○ Send the contract               ■ Website care   Yesterday    (FI)
Today · 1
 ○ Send proposal                   ▣ North          Today        (FI)
This week · 3
Later · 1
No date · 0
```

- **Content.** Kit `Tabs` with counts. A quick-add row. Then groups by due day: Overdue, Today, This week, Later, No date. Rows are 40px: a round check, the title, what it is about (a chip that opens that record's Peek), the due day (amber when late), the avatar of who it is for. The Done tab lists the last 30 days, newest first, with the check filled.
- **Main action.** The quick-add row: type a title, pick a due day, Enter. "New task" in the header focuses it. `C` does too.
- **Other actions.** The check marks it done: the row strikes through, leaves after 2 s, and a toast reads "Done. Undo". A click on the row opens the task's Peek: title, Due, For, About, and a note area. All of them save by themselves. The Peek's `⋯` has "Move to bin".
- **Keys.** ↑ and ↓ move, Space checks, Enter opens.
- **States.** Waiting: "Loading tasks". Empty (Mine): square-check icon, "Nothing to do", "Tasks you add here or on a person, company or deal show up in this list.", button "New task". Empty (Done): "Nothing done in the last 30 days."
- **Phone.** Rows become two lines: title, then what it is about · due day.
- **Data.** `tasks.list` (mine, everyone, done), `tasks.create`, `tasks.change`, `tasks.done`, `tasks.remove`.

### 4.9 Import — `/app/import` and `/app/import/[id]`

**Purpose.** Bring a sheet of people, companies or deals into climbOS without making duplicates.

```
Import                                                       [Cancel]
New import │ Earlier imports
① Add ─── ② Match columns ─── ③ Already here ─── ④ Check ─── ⑤ Import

② Match columns                         7 of 9 matched · 2 to check
┌ In your sheet ───────────────┬ Goes to ───────────────┬────────────┐
│ Full Name                    │ [Name            ▾]    │ ✓ Matched  │
│ Ann Lee, Bo Chen, Cy Diaz    │                        │            │
│ E-mail                       │ [Email           ▾]    │ ✓ Matched  │
│ ann@acme.com, bo@north.io    │                        │            │
│ Org                          │ [Company         ▾]    │ ! Check    │
│ Acme, North, Sky Co          │                        │            │
│ Fav colour                   │ [Don’t import    ▾]    │            │
└──────────────────────────────┴────────────────────────┴────────────┘
                                                  [Back] [Continue]
```

`Stepper` (3.8) under the tabs. The page is 760px wide at most. "Continue" is the primary button on every step and is off until the step is complete. A reason sits beside it when it is off.

| Step | What is on it |
| --- | --- |
| ① Add | "What is in the sheet?" `Segmented`: People, Companies, Deals. Then one card with three ways in: drop a file or "Choose a file" (CSV or Excel, up to 10 MB and 10,000 rows, read by `lib/sheet.ts`); paste rows into a kit `TextArea`; or paste a link to a Google Sheet that anyone with the link can view. A kit `Check`, "The first row has column names", starts ticked. |
| ② Match columns | One row for each column: its name and three sample values on the left, a `Combobox` of fields on the right ("Don’t import" is the first choice; Admins also get "New field…"). climbOS matches what it can. A sure match shows a green "Matched". A guess shows an amber "Check" until someone touches it. To continue, people need Email or Name, companies need Name or Website, and deals need Name. |
| ③ Already here | A sentence: "214 of these people are already in climbOS, by their email address." Kit `Radios`, "What should happen to them?": "Fill in what is empty" (start), "Replace with the sheet", "Skip them". Then "Add everyone to a segment" (`Combobox` with create; starts as a new one named "Import 20 Dec") and "Assign to" (`Combobox`; starts empty). Then **Email**, kit `Radios`: "They haven’t agreed to email yet" (start) or "They agreed to get email from us". The second is for Admins only and unfolds "How did they agree?" (the `Select` of 4.3) and a required note. |
| ④ Check | Three numbers: 1,786 new, 198 to update, 16 left out. Under "left out", the reasons with counts ("9 have no email or name", "7 emails are written wrong") and "Download these rows". Then the first 20 rows as they will be saved, in a read-only `DataTable`. Then the email check step (4.34) when checks are open. The button names the act: "Import 1,984 people". |
| ⑤ Import | `Job`: "Importing people", "640 of 2,000", "Each one is compared with the people already here. You can close this page." with "Stop". Then the result. |

**The result** (`/app/import/[id]`):

```
✓ 1,786 people added, 198 updated, 16 left out
  From contacts-dec.xlsx by Faisal, 20 Dec at 14:02
  [See them]  [Download the rows left out]  [Undo this import…]
```

- **Main action.** "See them": People, filtered to the import's segment.
- **Other actions.** "Undo this import…" for 30 days: kit `Confirm`, "Undo this import?", "1,786 people go to the bin and 198 get their old values back. Notes, tasks and deals made since then stay.", button "Undo import". "Stop" during the import keeps what was already brought in and says so: "Stopped. 640 were imported. Undo this import to take them out."
- **Earlier imports.** A list in a kit `Card`: the file's name, the date, who, the counts, and a `Tag` (blue "Importing", green "Done", gray "Undone", amber "Stopped"). A row opens its result.
- **States.** Reading a file over 0.5 s: `Waiting` "Reading contacts-dec.xlsx". A file that can't be read: the existing sentences from `lib/sheet.ts`. An empty sheet: "No rows in that sheet." A link that isn't shared: "climbOS can’t open that sheet. Share it so anyone with the link can view, then paste the link again." No earlier imports: upload icon, "No imports yet", "Each import is kept here for 30 days so it can be undone.", button "New import".
- **Phone.** Each column to match becomes a card: name and samples, then the `Combobox` under them. The preview in step ④ shows as list rows.
- **Data.** `imports.read` (rows and guessed matches), `imports.preview`, `imports.start`, `imports.get` (every 1.5 s while running), `imports.stop`, `imports.undo`, `imports.list`, `imports.skipped`.

### 4.10 Merge duplicates — `/app/duplicates`

**Purpose.** Join records that are the same person or company.

```
Merge duplicates                    [Merge all sure matches · 21…]
Records that look like the same person or company
People 34 │ Companies 6
┌ Ann Lee · 2 records ─────────────────── ● Same email ─────────────┐
│             ◉ Keep this one             ○ Keep this one           │
│ Name        ◉ Ann Lee                   ○ Ann L.                  │
│ Email         ann@acme.com                ann.lee@gmail.com       │
│               both are kept; the first leads                      │
│ Job title   ◉ Head of Growth            ○ empty                   │
│ Phone         +880 1711 000000            empty                   │
│ History       14 happenings               3 happenings   joined   │
│                              [Not the same] [Merge into Ann Lee]  │
└───────────────────────────────────────────────────────────────────┘
```

- **Content.** One kit `Card` for each group, the surest first. The card names why they matched in a `Tag`: green "Same email" or "Same phone" (sure), amber "Same name and company" or "Same website" (likely). Each field that differs is a row of radios (kit `Radios` look, laid across). Fields that agree are hidden behind "Show the fields that agree". Every email and phone is kept. History, deals, tasks and segments are joined.
- **How the start is chosen.** The record with the most history is kept. For each field, the filled value wins, then the newest.
- **Main action.** "Merge into {name}" on each card: kit `Confirm`, "Merge these 2 people?", "Their history, deals and tasks are joined under Ann Lee. This can’t be undone.", button "Merge".
- **Other actions.** "Not the same" takes the group off the list for good (undo toast). "Merge all sure matches · 21…" (Admins): `ApprovalSheet`, kind `change`, what "Merge 21 groups that share an email address or phone number. In each, the record with the most history is kept, and every email and phone is kept.", button "Merge 21 groups". It runs as a `Job`.
- **What never matches.** A name that is empty or a placeholder. A company's website that is a mail provider. Two people at a company of more than 50 people who share only a name.
- **Also reached from** People or Companies: select two or more, then Merge. The same compare opens in a `Sheet`.
- **States.** Looking: `Job` "Looking for duplicates", "1,200 of 2,134". Empty: circle-check icon, "No duplicates", "climbOS looks for the same email, phone, or name at one company each time people are added." Members see "Merge all" disabled with the usual `Tip`.
- **Phone.** The two records stack. Each field shows both values with a radio beside each.
- **Data.** `duplicates.list` (by kind), `duplicates.merge`, `duplicates.dismiss`, `duplicates.mergeSure`, `duplicates.scan`.

### 4.11 Bin — `/app/bin`

**Purpose.** Put back what was deleted by mistake.

- **Layout.** `PageHeader` ("Bin", "Deleted records wait here for 30 days"), then a read-only `DataTable`: Name, Kind, Deleted by, Deleted on, Erased on.
- **Main action.** "Put back" in the selection bar. Toast: "Put back 3 records."
- **Other actions.** "Erase for good…" in the selection bar (Admins): kit `Confirm`, "Erase 3 records for good?", "They can’t be brought back.", red button "Erase for good". A filter chip row for Kind.
- **States.** Waiting: "Loading the bin". Empty: trash icon, "The bin is empty", "Deleted people, companies, deals, tasks and notes wait here for 30 days."
- **Phone.** List rows: name, then kind · deleted on.
- **Data.** `bin.list` (a `Query` with `deleted: true`), `bin.restore`, `bin.erase`.

### 4.12 Forms — `/app/forms` and `/app/forms/[id]`

**Purpose.** Choose which Livoform forms matter, and see each answer land on the right person.

```
Forms                                                  [Connection]
Answers from your forms, on the right person
┌──────────────────────────────────────────────────────────────────┐
│ Book a demo             312 answers · last today 14:02    [on ●] │
│   ✓ 5 of 5 fields matched                                        │
│ Newsletter sign-up       88 answers · last Mon            [on ●] │
│   ! 2 fields to match                                   [Match]  │
│ Old contact form         Not followed                     [○ off]│
└──────────────────────────────────────────────────────────────────┘
```

- **Content (list).** One kit `Card`. Each form is a row: its name, answers and last answer, a kit `Switch` "Follow", and under the name how many fields are matched. Followed forms come first.
- **Main action (list).** The "Follow" switch. Turning one on opens the form's Fields tab if anything is unmatched.
- **Other actions (list).** A row opens the form. "Connection" opens the Livoform `ConnectionCard` in a `Sheet`.
- **A form** has three tabs:

| Tab | Holds |
| --- | --- |
| Answers | A read-only `DataTable`: When, Person, then one column for each question. A row opens a Peek with every answer in full and "Open {person}". An answer that hasn't reached the customer list yet carries a gray `Tag` "Waiting to be filed"; it is never dropped. |
| Fields | The match table of import step ② (4.9): each question with three sample answers, and a `Combobox` of fields. Choices: a field, "New field…" (Admins), "Keep with the answer only". Each change saves by itself. |
| Settings | Kit `Card` rows, each saving by itself: "Assign new people to" (`Combobox`); "Add to segment" (`Combobox` with create); "Make a task for each answer" (`Switch`, then who and "due in" days); "Counts as agreeing to email" (kit `Select`: Never, Every answer, or one of the form's tick boxes) with its topics (`MultiCombobox`); "Check each new address" (`Switch`, only when email checks are open, with the price line of 4.34). |

- **Main action (a form).** "Follow up by itself" (primary): opens the recipe "Follow up after a form" (4.23) with this form chosen.
- **States.** Not connected: the page is the Livoform `ConnectionCard` under one sentence, "Connect Livoform and choose the forms that matter." Waiting: "Loading your forms". No forms there yet: rectangle-list icon, "No forms in Livoform yet", "Make a form in Livoform and it shows up here.", button "Open Livoform". No answers: "No answers yet", "New answers arrive within seconds." Connection in trouble: the card in its `trouble` state above the list, and the list stays.
- **Phone.** Rows wrap: name and switch on line one, counts on line two. The Fields tab uses the card form of 4.9.
- **Data.** `forms.connection`, `forms.connect`, `forms.disconnect`, `forms.list`, `forms.follow`, `forms.get`, `forms.answers`, `forms.fields`, `forms.match`, `forms.settings`, `forms.save`.

### 4.13 Meetings — `/app/meetings`

**Purpose.** See who booked time with the team, and what to do before and after.

```
Meetings                                               [Connection]
Bookings from Meetrao, on the right person
Bookings │ Meeting types
[Upcoming] [Past] [Cancelled]
┌──────────────┬──────────────┬─────────────┬────────────┬──────────┐
│ When         │ Person       │ Type        │ With       │ State    │
│ Today 15:00  │ (AL) Ann Lee │ Demo        │ (FI) Faisal│ ● Booked │
│ Tue 09:30    │ (BC) Bo Chen │ Intro call  │ (RK) Rima  │ ● Moved  │
└──────────────┴──────────────┴─────────────┴────────────┴──────────┘
```

- **Content.** Kit `Tabs`. **Bookings:** three toggle chips and a read-only `DataTable`: When, Person, Type, With, State, Deal. States are kit `Tag`s: blue "Booked", amber "Moved", red "Cancelled", gray "Happened". **Meeting types:** a kit `Card` of rows like Forms, each with a "Follow" `Switch`.
- **Main action.** A booking row opens its Peek: the person's compact `RecordHeader`, the time in both people's zones, the answers to the booking questions, the join link with kit `Copy`, and the buttons "New task" and "New deal".
- **Other actions.** A meeting type opens a Peek with its settings, each saving by itself: "Assign the person to the host" (`Switch`), "Add to segment" (`Combobox`), "Make a deal when booked" (`Switch`, then the stage), and the questions matched to fields as in Forms. "Open in Meetrao" in a booking's `⋯` (moving and cancelling happen there).
- **States.** Not connected: the Meetrao `ConnectionCard` under "Connect Meetrao and choose the meeting types that matter." Waiting: "Loading bookings". Empty: calendar icon, "No bookings yet", "When someone books a meeting type you follow, it shows here and on that person." Nothing upcoming: "Nothing booked ahead."
- **Phone.** List rows: when · type, then person · with.
- **Data.** `meetings.connection`, `meetings.connect`, `meetings.types`, `meetings.follow`, `meetings.bookings`, `meetings.settings`, `meetings.save`.

### 4.14 Segments — `/app/segments`

**Purpose.** Keep groups of people that campaigns and automations can use.

- **Layout.** `PageHeader` ("Segments", "Groups of people for campaigns and automations") with "New segment" (primary), then a `DataTable` in which only Name can be edited: Name, Kind, People, Agreed to email, Used in, Changed. Kind is a kit `Tag`: green "Live" or gray "Fixed".
- **Main action.** "New segment": a `Sheet`, 560px. Name. Kit `Radios`: "Live. People join and leave as they change." or "Fixed. Only the people you put in." Then, for Live, "Start from" as a list of radio rows: People who filled in a form; People who clicked an email; People who booked a meeting; People who visited the website; People at companies with an open deal; People added in the last 30 days; Start empty. Button "Make segment". It opens the segment with the builder unfolded and the starting rules filled in.
- **Other actions.** A row opens the segment. Selection bar: Duplicate, Export, Delete.
- **States.** Waiting: "Loading segments". Empty: filter icon, "No segments yet", "A segment is a group of people, such as everyone who asked for a demo.", button "New segment".
- **Phone.** List rows: name, then kind · people.
- **Data.** `segments.list`, `segments.create`, `segments.rename`, `segments.remove`.

### 4.15 A segment — `/app/segments/[id]`

**Purpose.** Say who is in a group, and see them.

```
‹ Segments
Newsletter readers  ● Live                 [Email these people] [⋯]
1,204 people · 1,166 agreed to email · changed today by Faisal
┌ Who is in it ─────────────────────────────────────────── [Edit] ┐
│ [Consent: Agreed] [Filled in Newsletter sign-up, ever]          │
└─────────────────────────────────────────────────────────────────┘
People │ Used in 3 │ Size
[DataTable of the people, as on People]
```

- **Content.** Title with the kind `Tag`. A one-line subtitle of counts. The "Who is in it" card: `FilterChips`, and "Edit" unfolds `FilterBuilder` inline (3.6, with happenings on). Then three tabs.
- **Editing who is in it.** This doesn't save by itself, because a live segment may be feeding an automation. While the builder is open, the card's foot reads "1,204 now, 1,310 after" with "Cancel" and "Save changes". If the segment is used by something scheduled or on, saving asks with kit `Confirm`: "Change who is in Newsletter readers?", "1 scheduled campaign and 2 automations use it. 106 more people will be in it.", button "Change segment".
- **Fixed segments** have no builder. The card reads "Only the people you put in." with "Add people" (a `MultiCombobox` that searches people). The People tab's selection bar has "Remove from segment" (undo toast).
- **Tabs.** People: the `DataTable` of 4.2, limited to the segment. Used in: campaigns and automations that use it, with their state. Size: a `Line` of the count over the last 90 days.
- **Main action.** "Email these people" (primary): makes a draft campaign with this segment and opens it.
- **Other actions.** `⋯`: Rename, Duplicate, Make a fixed copy, Export, Delete…. Delete uses kit `Confirm`: "Delete Newsletter readers?", "The people stay. Only the group goes.", red "Delete". If it is in use the button is off and the text reads "2 automations and 1 campaign use it. Take it out of those first."
- **States.** Waiting: "Loading this segment". Counting over 0.5 s: "Counting…" in place of the numbers. Nobody matches: the People tab shows "Nobody matches yet. Loosen a filter, or wait for people to do what it asks."
- **Phone.** The card's chips wrap. The builder stacks (3.6).
- **Data.** `segments.get`, `segments.count`, `segments.save`, `segments.people`, `segments.uses`, `segments.size`, `segments.addPeople`, `segments.removePeople`, `segments.copy`.

### 4.16 Campaigns — `/app/campaigns`

**Purpose.** Every email sent to a group, and how each did.

- **Layout.** `PageHeader` ("Campaigns", "Emails to people who agreed to hear from you") with "New campaign" (primary). Kit `Tabs` with counts: All, Drafts, Scheduled, Sent. A read-only `DataTable`: Name, State, To, Sent, Clicked, Unsubscribed, When.
- **State tags.** Gray "Draft". Amber "Waiting for approval". Blue "Scheduled". Blue "Sending". Green "Sent". Gray "Stopped".
- **Main action.** "New campaign" makes a draft called "Untitled campaign" and opens it (4.17). No dialog.
- **Other actions.** A row opens the campaign. Selection bar: Duplicate, Delete (drafts only).
- **States.** Waiting: "Loading campaigns". Empty: paper-plane icon, "No campaigns yet", "A campaign is one email to a segment of people who agreed to hear from you.", button "New campaign". Sending not set up: an amber kit `Notice` above the table, "Email can’t be sent yet. Set up your sending domain first.", with "Set up sending". Drafts can still be written.
- **Phone.** List rows: name and state, then segment · when.
- **Data.** `campaigns.list`, `campaigns.create`, `campaigns.copy`, `campaigns.remove`, `sending.state`.

### 4.17 A campaign, before it is sent — `/app/campaigns/[id]`

**Purpose.** Five things to settle before an email can go.

```
‹ Campaigns
December news  ○ Draft               [⋯] [Send a test] [Review and send]
Saved at 14:02
┌──────────────────────────────────────────────────────────────────────┐
│ ✓ To       Newsletter readers · 1,166 of 1,204 can be emailed [Change]│
│ ✓ From     Faisal at climbOS <news@mail.climbos.app>         [Change] │
│ ✓ Subject  Three fixes that raised sign-ups                  [Change] │
│            Then: What we changed on three sites, and what it did     │
│ ○ Email    Not written yet                         [Write the email] │
│ ○ When     Not chosen                                        [Choose] │
└──────────────────────────────────────────────────────────────────────┘
```

- **Content.** The name (a click edits it), the state `Tag`, and "Saved at 14:02" as the subtitle. One kit `Card` of five rows. A settled row has a green check, an open one a hollow circle. "Change" unfolds the row in place:

| Row | Controls when unfolded |
| --- | --- |
| To | `Combobox` of segments, with "New segment…". Under it: "1,166 of 1,204 can be emailed. 38 haven’t agreed or have stopped." Then "Topic" (kit `Select` of the email topics in 4.35). People who turned that topic off are left out. |
| From | Name (`Field`), address (kit `Select` of addresses on the verified domain), "Replies go to" (`Field`). |
| Subject | `Field`, 150 characters at most. A counter appears from 60: "Long subjects get cut off on phones." Then "Preview text" (`Field`) and "Insert a field". |
| Email | A 160px picture of the email once written, with "Edit the email". |
| When | Kit `Radios`: "As soon as it is approved" or "At a time", which unfolds `DateField` and `TimeField` with the zone named. |

- Everything saves by itself (600 ms). The subtitle reads "Saving…" and then "Saved at {time}".
- **Main action.** "Review and send" (primary). It is off, with the `Tip` "Finish the 2 open rows first", until all five are settled.
- **Other actions.** "Send a test" (4.18). `⋯`: Duplicate, Delete draft (kit `Confirm`: "Delete this draft?", "It can’t be brought back.", red "Delete").
- **Other states of the page.** Waiting for approval: an amber `Notice`, "Rima asked Faisal to approve this on 20 Dec.", with "Review" for Admins and "Take it back" for the asker; rows are read only. Scheduled: a blue line, "Goes out Tue 23 Dec at 09:00, Dhaka time, to 1,166 people.", with "Cancel the schedule" (it returns to Draft; undo toast). Sending and Sent: the results page (4.20).
- **States.** Waiting: "Loading this campaign". No segments yet: the To row reads "You need a segment first." with "New segment".
- **Phone.** Rows stack: label, value, then the button under them.
- **Data.** `campaigns.get`, `campaigns.save`, `segments.list`, `segments.count`, `sending.addresses`, `consent.topics`, `campaigns.unschedule`, `approvals.withdraw`.

### 4.18 The email editor — `/app/campaigns/[id]/edit`

**Purpose.** Write and lay out one email.

```
┌ ‹ December news · Saved          [Desktop|Phone] [Send a test] [Done] ┐
├ Add 240 ────┬─────────── the email, 600 wide ──────────┬ Block 320 ───┤
│ ¶ Text      │ ┌──────────────────────────────────────┐ │ Button       │
│ H Heading   │ │ [logo]                               │ │ Words        │
│ ▣ Picture   │ │ Three fixes that raised sign-ups     │ │ [See how   ] │
│ ▭ Button    │ │ Hi {First name},                     │ │ Goes to      │
│ ─ Line      │ │ …                                 ⋮⋮ │ │ [https://… ] │
│ ␣ Space     │ │          [  See how  ]               │ │ Side  L C R  │
│ ▥ Two cols  │ │ ──────────────────────────────────── │ │              │
│ ─────────── │ │ Acme Studio, 12 Lake Rd, Dhaka       │ │ [Move up]    │
│ Look        │ │ Unsubscribe · Choose what you get    │ │ [Move down]  │
│ Layouts     │ └──────────────────────────────────────┘ │ [Delete]     │
└─────────────┴──────────────────────────────────────────┴──────────────┘
```

- **Frame.** `Workspace` (3.17). The email sits on `bg-shell`, 600px wide, or 360px with "Phone" chosen.
- **First open.** In place of an empty email, four layouts to start from, as 200px cards: Plain letter, News with a picture, Announcement, Start empty. Choosing one fills the blocks.
- **Blocks.** Text (bold, italic, link, bullets, numbers); Heading (large or small); Picture (JPG, PNG or GIF up to 2 MB, a description for people who can't see it, an optional link); Button; Line; Space (small, medium, large); Two columns (each holds text, a picture or a button). The **footer** is always last and can't be moved or deleted. It holds the postal address from Settings, Consent, and the Unsubscribe and "Choose what you get" links. Only the sentence above them can be changed.
- **Working with blocks.** A click selects a block: a 2px sage outline, a grip at its left edge, and its settings on the right. A `+` shows between blocks on hover or focus and opens a `Menu` of block types. Dragging the grip reorders. A click on a block type on the left adds it under the selected block.
- **Fields.** "Insert a field" in the text bar opens a `Combobox` of person and company fields and puts a chip in the text, such as `{First name}`. A click on the chip sets "If it’s empty, use" (starts as "there" for First name, empty for others).
- **Look** (left, under the blocks): logo (from Branding), button colour, link colour, and Sans or Serif type. Four controls, no more.
- **Main action.** "Done" returns to the campaign.
- **Other actions.** "Send a test": a popover with a `MultiCombobox` of team members (yourself first, up to 5) and "Send test". Tests go only to people in the team, so any Member can send one. Toast: "Test sent to 2 people."
- **Keys.** Tab moves through blocks. Enter edits the text. Alt+↑ and Alt+↓ move the block. Delete removes it (undo toast). ⌘Z and ⇧⌘Z step through the editor's own last 50 changes. Escape leaves a block, then the editor.
- **States.** Opening: "Opening the editor". A picture uploading: a `Job` inside the block, "Uploading team.jpg". A picture that is too large: "That picture is over 2 MB. Make it smaller and try again." Saving: the bar reads "Saving…", then "Saved". A failed save: "Not saved. Trying again…" in amber, and the work stays on screen. Offline: "Not saved. You’re offline." Editing goes on and is saved when the connection returns; this is the one place where changes wait.
- **Phone and narrow (under 900px).** The email fills the width. "Add" and the block's settings are sheets that rise from the bottom. Blocks reorder with "Move up" and "Move down".
- **Data.** `campaigns.get`, `campaigns.saveEmail`, `campaigns.upload`, `campaigns.test`, `people.fields`, `teams.get` (branding, people).

### 4.19 Review and send — `/app/campaigns/[id]/review`

**Purpose.** See exactly who gets what, then give the yes.

```
‹ December news
Review and send                   [Send a test] [Schedule for 1,166 people…]
┌ Who gets it ─────────────────────────┐ ┌ How it looks ── [Desktop|Phone] ┐
│ Newsletter readers            1,204  │ │ From     Faisal at climbOS      │
│ Haven’t agreed to email         −26  │ │ Subject  Three fixes that…      │
│ Unsubscribed                     −8  │ │ Shown as [Ann Lee ▾]            │
│ Turned off “Newsletter”          −4  │ │ ┌─────────────────────────────┐ │
│ Bounced before                   −0  │ │ │                             │ │
│ Will be emailed               1,166  │ │ │   the email, as Ann Lee     │ │
│ See who is left out                  │ │ │   will get it               │ │
├ Checks ──────────────────────────────┤ │ │                             │ │
│ ✓ Your sending domain is verified    │ │ └─────────────────────────────┘ │
│ ✓ The unsubscribe link and your      │ │                                 │
│   address are in the email           │ │                                 │
│ ✓ Every picture has a description    │ │                                 │
│ ! 3 people have no first name.       │ │                                 │
│   “there” is used.                   │ │                                 │
│ ! 214 addresses haven’t been checked │ │                                 │
│                        [Check them]  │ │                                 │
│ ✓ Within today’s limit: 1,166 of 2,000│ │                                 │
├ When ────────────────────────────────┤ │                                 │
│ Tue 23 Dec at 09:00, Dhaka time [Change]│                                │
└──────────────────────────────────────┘ └─────────────────────────────────┘
```

- **Content.** Left, 400px: Who gets it (a sum, `tabular-nums`, ending in the number that will be emailed), Checks, When. Right: the email, with "Shown as", a `Combobox` of people in the segment that fills the fields with that person's values.
- **Main action.** The button names the act: "Schedule for 1,166 people…" or "Send to 1,166 people…". It opens `ApprovalSheet` (3.10), kind `send`, with the same numbers. Admins approve there. Members get "Ask for approval". "Send now" holds for 30 s with a "Stop" toast.
- **Other actions.** "See who is left out" opens People filtered to them, with the reason as a column. "Check them" opens the email check sheet (4.34). "Change" under When edits it in place. "Send a test" as in 4.18.
- **Checks that stop the send** (red, button off): no verified sending domain ("Set up sending"); nobody to email; over today's limit ("166 over today’s limit. Schedule it for tomorrow, or use a smaller segment."); a broken link in the email ("A button goes nowhere. Edit the email").
- **After the yes.** Scheduled: back to the campaign with the blue line of 4.17. Sent now: the results page, sending.
- **States.** Working out who gets it: "Counting who gets this", then the numbers. Offline: the button is off, "You’re offline. Nothing was sent."
- **Phone.** One column: Who gets it, Checks, When, then the email. The main button is fixed to the bottom of the screen.
- **Data.** `campaigns.review` (counts, reasons, checks), `campaigns.preview`, `campaigns.approve`, `approvals.ask`, `campaigns.test`, `campaigns.leftOut`.

### 4.20 Campaign results — `/app/campaigns/[id]` once sending starts

**Purpose.** Did people get it, did they act, and who.

```
‹ Campaigns
December news  ● Sent                                  [⋯] [Duplicate]
Sent Tue 23 Dec at 09:00 to 1,166 people in Newsletter readers
Results │ People │ Links │ The email
┌ Sent ────┐ ┌ Delivered ─┐ ┌ Clicked ───┐ ┌ Unsubscribed ┐ ┌ Bounced ──┐
│ 1,166    │ │ 1,151      │ │ 312        │ │ 4            │ │ 15        │
│          │ │ 98.7%      │ │ 27.1%      │ │ 0.3%         │ │ 1.3%      │
└──────────┘ └────────────┘ └────────────┘ └──────────────┘ └───────────┘
Opened: at least 610. Mail apps hide many opens, so go by clicks.
┌ Clicks in the first 3 days ─────────┐ ┌ What happened next ───────────┐
│ line                                │ │ Clicked            312        │
│                                     │ │ Filled in a form    41        │
│                                     │ │ Booked a meeting     9        │
│                                     │ │ New deals            3 · $11k │
└─────────────────────────────────────┘ └───────────────────────────────┘
```

- **Content.** Five `Stat` tiles. One line about opens, in `text-meta text-fg-2`. A `Line` of clicks by hour for 72 hours. A `Funnel`, "What happened next", counting what the people who clicked did within 14 days. Tabs: People (a read-only `DataTable`: Person, What happened, When; toggle chips for Delivered, Clicked, Bounced, Unsubscribed, Left out), Links (`Bars`: each link and its clicks), The email (as sent).
- **Main action.** On the People tab, select and "Add to segment". Each tile and each funnel row is also a link that opens the People tab with that chip on.
- **Other actions.** "Duplicate". `⋯`: Export results.
- **While sending.** A `Job` above the tiles: "Sending December news", "640 of 1,166", "Sent in small batches so mail services accept it. You can close this page." Admins get "Stop sending": kit `Confirm`, "Stop sending December news?", "640 people already have it. The other 526 won’t get it.", red "Stop sending". The tiles fill in as it goes (every 5 s).
- **Warnings.** Bounced over 5%: an amber `Notice`, "More bounced than usual (6.2%). Check your addresses before the next campaign.", with "Check addresses" when email checks are open. Marked as spam over 0.1%: a red `Notice`, "3 people marked this as spam. Sending is paused for the team until an admin looks.", with "See them".
- **States.** Waiting: "Loading results". Under an hour since sending: "Results are still coming in." beside the title.
- **Phone.** Tiles in a 2-column grid. Charts stack.
- **Data.** `campaigns.results`, `campaigns.people`, `campaigns.links`, `campaigns.stop`, `campaigns.export`.

### 4.21 The pages people outside see — `/u/[token]` and `/u/[token]/preferences`

**Purpose.** Let anyone who gets our email stop it, or choose what they get, without signing in.

```
              [logo]  Acme Studio

        Stop emails from Acme Studio?
   ann@acme.com won’t get any more of them.

              [   Unsubscribe   ]

         Choose which emails you get

   ─────────────────────────────────────────
   Acme Studio, 12 Lake Road, Dhaka
```

```
              [logo]  Acme Studio

            Emails from Acme Studio
                for ann@acme.com

   ☑ Newsletter       Tips once a month
   ☑ Product news     When something new ships
   ☐ Offers           Now and then

              [   Save choices   ]
            Unsubscribe from everything
```

- **Rules.** These are the only pages strangers see. They carry the team's logo and name from Branding and nothing of climbOS: no sidebar, no assistant, no sign-in link. They follow the device's light or dark setting. They are served from the team's own address when one is set. They work without JavaScript, as plain forms. They show no information about the person other than the address the link was sent to. They set no cookies and record no visit.
- **Layout.** One column, 440px at most, centred, 48px from the top. Title in `text-title`, text in `text-body`. Buttons are kit `Button`, large, at least 44px high and 200px wide.
- **Unsubscribe.** The link in an email opens the first page. One press of "Unsubscribe" stops everything. The page doesn't act on being opened, because mail scanners open links. The mail app's own unsubscribe button works too, with no page at all (`List-Unsubscribe-Post`).
- **After unsubscribing.** "You’re unsubscribed", "ann@acme.com won’t get emails from Acme Studio again." Under it, a text button "That was a mistake. Subscribe again", and an optional question, "Why did you leave?", as four radios (Too many emails; Not useful any more; I never signed up; Something else) with "Send". Sending it reads "Thanks. That helps."
- **Preferences.** One tick box for each topic, with its one-line description. "Save choices" is a real button here: the page must work without scripts. After saving: "Saved. You’ll get Newsletter and Product news." Unticking everything is the same as unsubscribing and says so.
- **States.** A link that is old or wrong: "This link no longer works", "Open the newest email from us and use the link at the bottom." Already unsubscribed: "You’re already unsubscribed", with "Subscribe again". A failure: "That didn’t work. Try again in a minute." While sending the form with scripts on: the button reads "Working…" and is off.
- **Phone.** The column fills the width with 16px margins. Buttons span the width.
- **Access.** One `h1`. The address is plain text. Tick boxes are real inputs styled like kit `Check`. Contrast is AA in both themes.
- **Data.** Server-rendered from the signed token: `public.subscription` (address, team branding, topics, state), `public.unsubscribe`, `public.resubscribe`, `public.savePreferences`, `public.reason`. All are limited per address and per network.

