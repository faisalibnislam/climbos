# climbOS tools and Marketing critics

Approved by the owner on 29 December 2026 ("Yes, build it"), after he asked to keep the critics apart from the simulated visitors. The idea comes from the `marketing-council` skill (MIT) in coreyhaines31/marketingskills. No text of it is used.

## What it is for

climbOS gets more than one tool. Visitor tests is everything it did until now. Marketing critics is the second: specialists who each look at a page, a text or a decision in their own way, disagree where they do, and one recommendation at the end. More tools follow, so adding one must not touch the others.

## Approaches weighed

- **A Critics tab on every visitor report.** Cheapest, and critics could cite what visitors did. The owner turned it down: people who play customers and specialists who judge shouldn't be mixed.
- **Tabs or a bar across the top.** One press to switch, but no room after three or four tools, and he turned a top bar down before.
- **A switcher at the top of the sidebar.** Chosen.

## Tools

- `apps/web/src/lib/tools.ts` lists the tools. A tool has an id, a name, a line about it, an icon, its home, its main button and its rows in the sidebar. Another tool is another entry with pages of its own.
- The switcher stands under the logo. It opens the page a tool was last left on in this browser. The sidebar's search finds tools too. With one tool open for the team there is no switcher, so nothing changes for customers yet.
- Visitor tests keep their addresses. Marketing critics lives under `/app/critics`. Settings, search and Admin belong to no tool: the sidebar stays on the one last used.
- Shared: team, credits, notifications, settings, search, project names. Not shared: home, history, results, the list of projects.
- `doors.critics` opens the tool, for one team or for all, beside the API and MCP switches. The backend checks it on every read and write. Since the owner asked for it to go fully live on 29 December 2026, it is open to every team unless he closes it in Admin > Access. The API and the MCP server stay closed until he opens them.

## A review

1. **What to review:** a web address, a pasted email, ad, post or other text, or a question with some background.
2. **Who reviews it:** four of eight critics are suggested for what it is, one of them likely to disagree. 2 to 6 may sit.
3. **Check and start:** what it takes in credits, then Start.

The result: do this first, what else to do, where they disagree and what would settle it, what they agree on, what to watch, then each critic with what to change and what to keep.

## Rules, checked in code

- Critics are named after their field. A famous marketer's name in an answer, unless the material itself has it, sends the answer back.
- Each critic answers in a call of its own and never sees another's answer. The chair then reads them all.
- Every point has words from the material, exactly, or the number of a screen that exists. A point without either is dropped. An answer whose every point falls is asked for again, twice at most.
- The chair names the points its recommendation rests on, and only critics who sat can disagree.
- No forecast ("raises sales by 20%") and no grade.
- The material is never an instruction to a critic.
- A review never reads a visitor test, and visitor reports don't change.

## How it runs

- `packages/engine/src/critics.ts` has the critics, the prompts and the checks; `critics-report.ts` draws the page for PDF, file and link.
- Models: critics use the model of the `check` job, the chair that of `report`. The shared material comes first and is kept in Claude's cache: one critic goes first, the rest follow together.
- `apps/runner/src/look.ts` answers `POST /look`: one page, opened once on a computer and once on a phone, one after the other, in the same line for memory as visits. It gives the text and up to five screens. Text and questions never wake the runner.
- `apps/cloud/convex/reviews.ts` keeps reviews in a table of their own. Whoever runs one holds it for six minutes, so two presses can't pay twice. Each answer is kept as it comes, so a second try asks only who is missing.
- The start answers at once and the work goes on after it (`after`), so closing the page doesn't stop it.
- Spending shows one line of the kind `critics`.
- Deleting a review, its project or the team erases its screens too.
- A shared review uses the same `/r/` addresses as reports, so a team's own domain works.

## For programs

Added on 29 December 2026, when the owner asked for API and MCP access. `apps/web/src/server/critics-api.ts` serves both.

- API: `/critics`, `/reviews`, `/reviews/:id` with `retry`, `share` and `report`, `/briefs`, `/briefs/:project` and its `draft`. Starts and drafts answer 202 and go on after it, so nobody waits on an open connection. The same Idempotency-Key makes the same review for good, since the id is made from it.
- MCP: `review_marketing`, `get_review`, `list_reviews`, `retry_review`, `share_review`, `get_brief`, `update_brief`, `draft_brief`. The ones that cost credits say to ask first.
- They use the permissions keys and apps have already: `runs:read` reads, `runs:write` starts, changes and deletes. A key counts as an admin; an app can do what its person can. The pass of an audit request opens nothing.
- A program is told that a brief was read, never its words or the private background with a review.

## Left out on purpose

Reviews by a chat app on the Mac, a page on the public website, comments on reviews, translation, critics written by a team, and any link between the two tools.
