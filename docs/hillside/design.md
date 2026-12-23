# Hillside: the app on the landing page's hill

Chosen by the owner on 2026-12-23 from six proposals, with one condition: it must be very easy to use.
Mockups: the "Hillside" page of the artifact "climbOS app redesign proposals".

## Rules every screen is checked against

1. **One next step.** Each screen has one dark or lime main button. It names what happens: "Send them", "See what to fix".
2. **The hill explains, a list does the work.** Whatever stands on the hill is also in a plain list under it. The hill shows at most five websites and nine people; the list shows everything, with search, sorting and the keyboard.
3. **Good defaults.** An address is enough to start a test. Everything else is filled in and can be changed.
4. **Nothing is lost.** Every feature, address and link of the old app still works. Rare options sit one press further in and say when they were changed.
5. **Say it in words.** Color, height and faces always come with text. Every person on a hill is a button with a name.
6. **Same place, every time.** The sidebar never changes between pages. Back returns where you were.
7. **Phone, dark, keyboard, reduced motion** work on every screen, on the web and in the Mac app alike.
8. **Fast.** Hills are drawn by the page from a few shapes, and their grain once per size and theme. No large pictures, no moving background.

## The frame

The sidebar stays: the owner tried a bar across the top on 2026-12-23 and asked for the sidebar back.
From top to bottom it has the logo, search (⌘K from any page), New test, Problems with the open count, People, Schedules, and the list of websites with pinning, sorting and dragging. Below are notifications, credit, Settings and the team menu.
Its width can be dragged. On a phone it is in a menu, and New test stays in the bar at the top.
Pages sit in a rounded panel beside it. Everything in a page measures that panel, never the window (`@min-[768px]/page:`), so a wide sidebar can't squeeze a hill.

## Screens

| Screen | Address | What it is |
|---|---|---|
| Home | `/app` | “What needs you” on a slim hill strip: up to five things, worst first, each with the button that deals with it. Then a table of up to eight websites. Before the first test, the full hill. |
| Websites | `/app/projects` | The plain list, with Archived and Dashboard. Search, filters and selecting several appear above six websites. |
| New test | `/app/new` | A slim row with three steps: What to test, Who goes, Check and send. One button leads through them: Next on the first two steps, Start test only on the last (the owner's choice, 2026-12-24). The row at the top still jumps to any step. Old `/app?…` links go here. |
| While it runs | `/app/tests/…` | People climb as they get further. Under it, today's live view. |
| Result | `/app/tests/…` | Grade, headline and the first three fixes, each with Copy the fix. Then “Where people stopped”: a hill with three steps by how the visit ended (left early, looked and left, got what they came for). Picking someone shows what they said, why they left, and leads to the visit. The rest of the report follows. |
| One group | `/app/tests/…?at=0` to `2` | Everyone whose visit ended the same way, what they saw last, the problems they met, and Copy the fix. |
| After a fix | `/app/tests/…` | When the same people went before, rings mark where they stood then. |
| One website | `/app/projects/…` | Grade, change and a small line of past grades in one row, then the first three problems with their fixes, tests, audiences and panel. |
| People | `/app/visitors` | The group and its people, without a picture. |
| Schedules, Problems, Settings, Search, Admin | unchanged | The same work in the new frame. Admin keeps its own dark layout. |

The picture takes at most a quarter of the first screen, except while a test runs and before the first test (`function-first.md`).
A hill is only drawn when it says something true: fewer than two visits, or tests without steps to climb, keep their plain opening.
Tests of emails, ads, posts and documents use the same hill, because every visit has steps and an ending.
