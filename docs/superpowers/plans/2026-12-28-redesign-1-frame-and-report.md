# Redesign 1: one frame and the result page

> Worked through in one session, task by task, with tests first. Spec: [docs/redesign-2026-12-28.md](../../redesign-2026-12-28.md), approved by the owner on 2026-12-28 ("Yes, build it").

**Goal:** every page of the app sits in one frame, and a report opens with one screen that says what to do.

**Architecture:** the engine already draws a report's charts as separate pieces and joins them. It now also hands them out by place (`reportPieces`), so the app sorts them into tabs and draws none of them again. Shared links, PDFs and exports keep `overview` and `reportHtml` as they are.

**Constraints:** the sidebar stays. Nothing a report shows is lost. Old addresses work: `?tab=groups` and `?tab=technical` open the new places, `#F1` opens that problem. Comments on words that moved to another tab are still found. Radius 12 at most, no native browser UI, waits over half a second show a bar, web and Mac alike, light and dark, 320 px to wide.

## Where everything goes

| Piece | Place |
| --- | --- |
| Verdict, grade, key numbers, first fixes, where people stopped, what works, ask real people, real results | Summary |
| Who stayed (`stayingFigure`), counts of looks, ideas and shelves, the kind's own card (inbox, ad, feed, document) | Summary |
| All problems, impact against effort, what couldn't be confirmed, what stops people buying | Problems |
| The hill, every visit, why they left, would they act, path to the goal, who it is for, replays, quotes, cards, groups | People |
| Clicks, mood by page, who noticed what, words and trust | Pages |
| Grades, what moved them, ratings, grade over time, other sites, every check | Grade |
| Compare | Compare |
| "In five lines" | gone: each of its lines stands in Summary already |

## Tasks

1. `reportPieces(run, from, picture)` in `packages/engine/src/figures.ts`. Test: joined, the pieces hold every section `overview` has, for every kind, quick checks and battles.
2. One width: `PageHeader` and `Scroll` 1120 px for every page; forms keep a narrower column inside it, from the same left edge.
3. Tabs: `reportTabs` gets `pages` and `grade`; `placeOfTab` turns `groups` and `technical` into their new places.
4. Summary, then Problems (list with the chosen problem beside it), People, Pages, Grade.
5. Every kind of test at 1440, 1024, 390 and 320, light and dark; Mac menu commands; the whole of `pnpm check`.

## Review focus

- A report of a kind without pages or without a grade must not offer an empty tab.
- A link to a problem, from Home, Problems, search or an email, must open that problem.
- A comment on words that moved must still be found.
- 50 problems, or a title of 120 characters, must not break the list.
- A quick check and a battle stay as short as they are.
