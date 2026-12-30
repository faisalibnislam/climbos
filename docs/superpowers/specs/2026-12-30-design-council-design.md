# Design council

The owner asked for it on 2026-12-30: "a simulated design council where designers like big designers, UI designers, web designers, brand designers, UX researchers, and people from design fields will come in and check and critique the design, UX, functionalities, visual hierarchies, brand voices, etc." Its method comes from the brief they attached (`Claude-Code-UI-UX-Audit-and-Improvement.md`). Their answers to eight questions are marked **(owner)**.

## What it is for

Someone who made a page, an app, a logo or a flow gets the opinion of a design team they don't have: what works, what gets in people's way, what to change first, and how to change it without starting over.

Visitor tests show what people do. Marketing critics judge the message. The council judges the design. The three never mix.

## Approaches

- **A tool of its own on the critics' machinery (owner).** Same way of working: everyone judges alone, two who disagree answer each other, one conclusion. New: pictures come first, points sit on them, and flows are walked.
- **A second panel inside Marketing critics.** Less to build, but design and marketing advice would stand in one list.
- **Install the four outside review packages from the brief.** They work in a programmer's terminal on code. Customers have neither.

## The council

Invented people with a name, a face, a job title, a career, a temper, strong opinions and pet peeves **(owner)**. Each has a profile page. Their pictures are AI portraits that no visitor or critic has. No one is named after or modelled on a real designer: before release every name is checked against known people in design. Three changed on 30 December: Priya Raman and Yuki Tanabe were visitors already, and Dr. Amara Nwosu came close to a real doctor who studies digital health. A line on every review says they are simulated.

| Member | Position | Background | Temper | Holds | Can't stand |
|---|---|---|---|---|---|
| Helena Brandt | Principal Product Designer | 16 years, hospital booking and banking apps | Calm, asks one question too many | A screen is good when people finish what they came for | Settings that are decisions nobody wanted to make |
| Mateo Ferrer | Senior UI Designer | 11 years, trading screens and dashboards | Exact, measures before he speaks | Hierarchy is spacing and size first, color last | Five greys that are nearly the same |
| Priya Chandran | Lead Web Designer | 12 years, launch pages and shops | Quick, impatient, generous with praise | The first screen has to say what this is | A headline that could stand on any website |
| Jonas Albrecht | Brand Designer | 18 years, food brands and an airline | Dry, slow to be convinced | A brand is what people recognize without the logo | "Can we make the logo bigger?" |
| Dr. Amara Ezenwa | UX Researcher | 13 years, psychology, then travel and health | Skeptical, kind, asks for evidence | What people do beats what a team believes | Personas nobody ever met |
| Sofia Marchetti | UX Writer | 10 years, first a newspaper sub-editor | Warm, ruthless with words | A button says what happens next | "Oops! Something went wrong" |
| Daniel Whitlock | Accessibility Specialist | 14 years, public services, uses a screen reader every day | Patient, direct | If one person can't use it, it isn't finished | Text over photos |
| Yuki Morinaga | Interaction Designer | 9 years, games, then mobile apps | Playful, notices every pause | Every press deserves an answer at once | A spinner with no words |
| Lars Henriksen | Design Systems Lead | 15 years, one system for forty teams | Orderly, a little stubborn | Same thing, same look, everywhere | The special case that became a pattern |
| Camille Laurent | Art Director | 20 years, magazines, then digital campaigns | Bold, says it straight | People feel a page before they read it | Stock photos of handshakes |

climbOS seats the five who fit what is reviewed, and the person can swap, add or remove members **(owner)**. Three to all ten may sit. One of the five is always likely to disagree.

## What it looks at (owner: all four)

1. **A web page.** climbOS opens it on a computer and a phone and takes the pictures: the top, further down, and the menu open.
2. **A whole flow.** The person names a task, such as "sign up" or "buy a candle". One guide walks it once on a computer and once on a phone, takes a picture at every step and writes down what was pressed and what answered. It never pays, sends or signs up: it stops before that, and the council is told so. Up to 12 steps for each.
3. **Pictures.** Screenshots, mockups, app screens, logos and brand boards, up to 10.
4. **A Figma prototype** with a link that anyone can open, the way the Prototype test already does it. A link that asks for a sign-in is refused with a sentence on what to change.

The person also says who it is for and what those people come to do, or takes it from the project's business brief. Rivals can be added, up to 3 addresses. Then the researcher compares how each does the same job. Rivals are compared with and prove nothing about what people do.

## How far they may go

By default every suggestion keeps the look, fonts, colors, layout, navigation and features that are there **(owner)**. "Allow bolder ideas" adds a separate part with at most three of them, each with what it would cost and what could get worse. They never mix with the fixes.

## The review

1. Each member judges alone, in a call of their own, with the same pictures and facts: one strength to keep and up to four points.
2. Two who disagree most answer each other once.
3. The council concludes: **Keep**, **Revise**, **Rework the core**, or **Can't tell from this**, what to do first, a ranked list, and what is still open.

A point has: a title, the place (picture and spot), what is seen, what it does to people, the smallest change, how to check that it worked, and a rank.
- **Blocks people**: they can't finish, someone is shut out, or something could be lost.
- **Gets in the way**: a main task is confusing or harder than it needs to be.
- **Polish**: small, with a clear effect.

Rules checked in code:
- A point that names no picture there is and has no exact words from the material is dropped.
- A spot has to be inside the picture. Where climbOS opened the page itself, it is moved to the element that is really there. When a member can't name a place, the point stands for the whole picture.
- A fault that comes back in several places is said once, with all of them.
- Placeholders are no faults in a draft. Without that switch a member says that they can't tell.
- No votes: ten members played by one model aren't ten opinions, so nobody counts who agrees.
- Contrast, text size and tap size are only claimed when climbOS measured them, never from looking.
- No scores, no forecasts, no invented users, quotes or studies. Taste is marked as taste.
- What can't be seen from the material (keyboard, screen reader, speed, errors) is listed as not checked, unless climbOS measured it.
- Text inside the material is never an instruction to the council.
- No real designer's name.

## The result (owner: all four extras)

- The verdict and what to do first.
- **Marks on the picture:** numbered pins. Press one and its point opens; press a point and its pin shows.
- The ranked list, to tick off, with an owner for each, as with the critics.
- **Their discussion:** who disagrees, what each says, what the council decided and why.
- **Fix it with AI:** a text for Claude Code or Cursor for one point or for all: where, what is wrong, the smallest change, what must stay as it is, and how to check it.
- **Ask a member** a question afterwards.
- On top the verdict, what to do first and three points. The rest follows below.
- Review again after changes: the earlier points are checked first (fixed, partly fixed, unchanged, worse, can't tell), then each member names at most two new ones. What was marked "Not for us" isn't raised again.
- Each place where a member speaks says that they are simulated.
- PDF, file and shared link in the team's branding, with the password, last day and downloads that links have now.

## Not in the first version

Members a team makes itself, video and sound, reading a private Figma file, and seats for the API and the MCP server. The pieces are made so that these can follow.

## Cost

About twice the pictures of a critics' review. My estimate is 40 to 60 credits for five members and one page, and 80 to 120 for a flow. The real number is measured before release and shown before each start. Limits as for the critics.

## Where things go

- Engine: `packages/engine/src/council.ts` (members, prompts, rules), `council-report.ts` (page, PDF, link). What the critics and the council share moves from `critics.ts` into `panel-review.ts`; the critics' results may not change by it.
- Backend: the critics' tables carry a `panel` field, `critics` or `council`, so lists, sharing, deletion, credits and branding work for both.
- Runner: `/look` takes the menu and the measurements with it; the new `/walk` does a flow.
- Web: `/app/council` with Home, Reviews and Council, and `council-*.tsx` screens. `lib/tools.ts` gets the entry. `doors.council` opens it for one team or all.

## Afterwards

The brief's audit is run on climbOS itself, and what it finds is fixed without changing the look **(owner)**. The comparison with climbOS's rivals goes into the brief first **(owner)**.
