# Audiences per website, and the report roadmap

Written 2026-12-21. Part 1 is the design for testing one website with several audiences, which is being built now. Part 2 lists every feature worth adding to the report and the rest of climbOS, for you to pick from.

---

## Part 1. One website, several audiences

### The problem today

- A test uses one visitor group. To hear from "IT buyers", "Students" and "Developers" about microsoft.com you run three tests and read three reports.
- A test doesn't record which group it used, so nothing can line the three up afterwards.
- Findings already say which visitors hit them, so a finding can be split by audience once we know each visitor's audience.

### The model

| Thing | What it is |
|---|---|
| **Project** | One website (built). |
| **Audience** | A visitor group attached to a project, such as "IT buyers". A project keeps its own list of audiences. |
| **Audience test** | One New test run with several audiences at once. It starts one test per audience, linked together, all with the same address, mode, task and devices. |
| **Combined report** | The merged view across the linked tests. Each audience's own report stays as it is. |

**Why one test per audience, not one test with everyone mixed:**

1. Each audience keeps a full report of its own, so "separate" comes free.
2. One audience can be rerun, retested or scheduled without paying for the others again.
3. A failure or a spending pause hits one audience, not all of them.
4. Mixing would make the report writer blur audiences together. Merging afterwards from the visits keeps every number traceable to a visitor.

### Starting an audience test (New test)

- "Who visits" becomes a multi-select: pick one group as today, or tick several. With two or more ticked, a line appears: "3 audiences · 10 visitors each · about $X in all".
- Visitors per audience is one number for all, with a per-audience override in a small "Adjust" sheet.
- A project remembers the audiences used last, so "Test again" and the project page's **Test all audiences** start the same set.
- The spending limit applies to the whole audience test, split evenly, and pauses ask once for all.

### The combined report

The page has an **audience bar** under the header: `All audiences | IT buyers | Students | Developers`. "All audiences" is the combined report. Each name opens that audience's own report, and the bar stays visible there, so moving between merged and separate is one click. Each audience gets a fixed colour in the order it was added, used everywhere for that audience.

Tabs on the combined report:

**Overview**
- Combined grade, with each audience's grade as a bar beside it.
- **Weighting** switch: "Each audience counts the same" (default) or "By number of visitors".
- **Where audiences agree:** problems every audience hit.
- **Where they differ:** the biggest gaps, for example "Students understood the pricing (8 of 10), IT buyers didn't (2 of 10)". A gap is shown only when both audiences have at least 5 visitors and the gap is more than 5 points, and each says "likely real" or "could be chance".
- A matrix of audiences against measures (understood, finished the task, clarity, ease, trust, would return, left over a problem), coloured by one sequential scale, with numbers in every cell.
- Leave reasons and journeys, split by audience.

**Findings**
- One merged list. The same problem found by several audiences appears once, matched by its problem key. When the reports finish, a short Claude Haiku pass (charged as credit, shown in Spending) matches findings that don't share a key yet.
- Each finding shows who it affects: `IT buyers 6/10 · Students 2/10 · Developers 0/10`.
- Severity is the highest any audience gave. The order is by reach, weighted the same way as the grade.
- Filters: everything, shared by all audiences, only one audience, a chosen audience.

**Visitors:** every visitor from every audience in one list, with audience filter chips. The replay is unchanged.

**Groups:** "Audience" is added to "Compare by", next to age, device and the rest.

**Technical:** shown once, because the site's checks don't depend on who visits.

**Compare:** compares with the previous audience test of the same site, audience by audience.

### On the project page

- An **Audiences** section lists the site's audiences, each with its latest grade and trend, plus Add audience, Remove and **Test all audiences**.
- A schedule can run one audience or all of them.
- The sidebar grade for the site is the latest combined grade when the latest test was an audience test.

### Spending, sharing and export

- Spending shows the audience test as one row ("Tested microsoft.com with 3 audiences"), with each audience as a step when you open it.
- Share links and PDF or web export work for the combined report, white-labelled the same way.
- Comments work on each audience's report today. The combined report's comments come in a later step.

### Data changes (all optional fields, safe to deploy)

- `runs.study` (links the tests) and `runs.audience` (`{ set, name }`, also kept in the setup), so every test records its group from now on.
- New `studies` table: team, uuid, host, audiences `[{ set, name, run }]`, weighting, matching result, created by, created at.
- `projects.audiences`: the site's saved audiences.

### Not in the first version

- Comments on the combined report.
- Statistical tests beyond the "at least 5 visitors and more than 5 points" rule.
- Mixing audiences inside one visitor group.

---

## Part 2. Report and product roadmap

S, M and L are rough sizes. **Now** items are the ones I'd build next.

### Overview

| Feature | What it does | Size | When |
|---|---|---|---|
| Executive summary card | Five lines a manager can read: grade, the top 3 problems, the best thing, what to do first | S | Now |
| Grade breakdown | What moved the grade, part by part, with a link to each cause | M | Now |
| Goal funnel | For task tests: arrived, found it, started, finished, as a funnel with drop-off reasons | M | Now |
| Attention map per page | Where clicks and pauses cluster on each page, laid over its screenshot | M | Next |
| Grade history | The site's grade over time on the Overview, with each test as a point | S | Next |
| Benchmarks | How this grade compares with the team's other sites | M | Later |

### Findings

| Feature | What it does | Size | When |
|---|---|---|---|
| Group by page or area | View findings by page, by area or by severity | S | Now |
| Impact vs effort board | A 2×2 of reach against effort, so quick wins stand out | M | Now |
| Owner and due date | Assign a finding to a teammate with a date; it shows on the Problems page | S | Now |
| Before and after | After a fix and retest, show the old and new screenshots side by side | M | Next |
| Status across tests | Each finding shows when it was first seen, how often, and whether it came back | S | Next |
| Export to CSV | Every finding with its reach, severity, fix and links | S | Next |

### Visitors

| Feature | What it does | Size | When |
|---|---|---|---|
| Filters | Filter visitors by device, leave reason, mood, audience, need or finished task | S | Now |
| Session video | Play a visitor's steps as a short video with the pointer moving | M | Next |
| Highlight reel | Two-minute reel of the hardest moments across all visitors | M | Next |
| Quote wall | Every strong quote on one page, filterable, for slides | S | Now |
| Ask the whole group | Ask one question to every visitor at once and see the answers together | M | Next |
| Persona cards | A printable card per visitor: who they are, what they did, what they said | S | Later |

### Groups

| Feature | What it does | Size | When |
|---|---|---|---|
| Audience as a dimension | Compare by audience (part of Part 1) | S | Now |
| Two-way breakdown | Cross two traits, such as device × age, with small-sample warnings | M | Next |
| Trait sliders | Compare people with high vs low patience, tech skill or price sensitivity | M | Next |
| Who struggled most | A ranked list of the traits most linked to problem exits | M | Later |

### Technical

| Feature | What it does | Size | When |
|---|---|---|---|
| Fix list with code hints | For each failed check, the exact element and a suggested fix | M | Now |
| Core speed numbers | Load, largest paint and layout shift per page, phone and desktop | M | Next |
| More pages | Crawl beyond the pages visitors saw, up to a set number | L | Later |
| Check history | Each check's pass or fail over time | S | Next |

### Compare

| Feature | What it does | Size | When |
|---|---|---|---|
| Pick any two tests | Compare any two tests of the same site, not only the last two | S | Now |
| Three or more competitors | Compare your site with up to three others at once | L | Later |
| Change annotations | Mark what changed on the site between tests ("new pricing page"), shown on the trend | S | Next |
| Version tests from a link | Compare a staging link with live in one click | S | Next |

### Projects, search and collaboration

| Feature | What it does | Size | When |
|---|---|---|---|
| Weekly digest email | Each Monday: grades that moved, new problems, problems fixed | M | Next |
| Saved searches | Keep a smart search and get told when new results appear | M | Later |
| Comment on the combined report | Comments across audiences (follows Part 1) | M | Next |
| Slack and Teams alerts | Grade drops and mentions sent to a channel | M | Later |
| Team dashboard | Every site's grade, open problems and next test on one screen | M | Next |

### Reporting and sharing

| Feature | What it does | Size | When |
|---|---|---|---|
| Slide deck export | The report as slides, ready to present | M | Next |
| Custom report sections | Choose which sections a shared report shows | S | Next |
| Client portal | A branded page per client with all their reports | L | Later |

### Suggested order

1. Audiences (Part 1).
2. The **Now** items: executive summary, grade breakdown, goal funnel, findings grouping, impact vs effort, finding owners, visitor filters, quote wall, technical fix list, pick any two tests.
3. **Next** and **Later** items, in the order you choose.
