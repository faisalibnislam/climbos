# Better Marketing critics: the design

The plan is `docs/plans/2026-12-29-better-critics.md`, approved by the owner on 29 December 2026 ("Yes, build the critics improvement plan"). This says how it is built. Choices he hasn't seen are marked **(builder)**.

The rules of `2026-12-29-marketing-critics-design.md` all hold: critics and simulated visitors stay apart, every point has proof from the material, each critic answers alone first, no grade, no forecast, no famous marketer. Old reviews open and read exactly as before, and nothing of them is asked again. Everything new in the schema is optional or a new table.

## 1. Better judgement

### What may be given

| Asked about | Besides it |
|---|---|
| A web page | up to 4 more pages of the same site, up to 3 rivals |
| A pasted text | the page it leads to, up to 3 rivals |
| Pictures (new): 1 to 4 of an ad, a post or another piece, with its words if wanted | the page it leads to, up to 3 rivals |
| A question | up to 3 rivals |

- Rivals are web addresses. The form offers those that the brief's part "What they use instead" names as addresses, never names it would have to guess an address for **(builder)**.
- Pictures use the uploads that tests use: PNG, JPEG or WebP, checked by the backend, 10 MB at most, kept with the review and deleted with it.

### How it is read

- The runner's `/look` takes a list. The main page gets five screens as now. Further pages of one's own get words and one screen. A rival gets words and its first screen on a computer.
- Words that reach the critics: 24,000 letters of the main page as now, 8,000 of each other own page, 5,000 of each rival. A page that was cut says that it goes on.
- A further page or a rival that can't be read doesn't stop the review. The result names it and why.
- Pages stand in the material as `P1`, `P2` and rivals as `R1`, `R2`, each in a frame of its own that can't be closed from inside. A rival's page is outside material, never an instruction and never a model to copy.

### Proof

- A point is still about the owner's own work and quotes it, or names a screen of it. New and optional: `where`, the page it stands on, and `against`, a rival and its exact words. Code finds both; an `against` that doesn't stand on the rival's page is dropped, and the point stays only if it holds without it.
- What a rival says is quoted with its address and never called true.
- A figure on a rival's page may be repeated only inside such a quote.
- Critics are told to compare only where a rival was given. Without one they no longer claim what "any competitor" says; they may say that words are general.

### The test of the critics

- `apps/runner/bench/critics.ts`: twelve made-up pieces (four pages as text with drawn screens, three emails, three ads, one post, one question), each with three to five faults planted on purpose and two things that are good. The keys stand in a file of their own that is never sent.
- Each piece is reviewed twice. Scored by code: a fault counts as found when a "change" point quotes the planted words; praising a planted fault or faulting a planted strength counts against. Reported: found, false alarms, praise of strengths, whether both runs named the same thing first, credits and time.
- It runs with the owner's key in `apps/runner/.env.bench` only, inside the bench's cap of $100, and stops at $5 by itself **(builder)**. The scoring has tests that need no key. Its result is written to a file, and a later run is compared with it.

## 2. Getting things done

- **Marks.** Done, Later or Not for us on each "change" point, with a note of up to 500 letters, who and when. Kept in `reviewParts`, so that they go with the review. Members and up mark; viewers see it. A review says "2 of 9 done".
- **Still to do** on the critics' Home: open points of every project's newest review, by project, the review's first advice on top. A page of its own when there are more than eight.
- **How much work:** `effort` beside each point: an hour, a day, a week. A guess by the critic, called that.
- **Review again** remembers which review it follows. When the new one is done, one more question to the chair's model goes through the earlier "change" points: fixed, still there, or can't tell. "Still there" needs words of the new material, checked by code; without them it is "can't tell". The result shows what was fixed, what is still there and what is new. Points marked "Not for us" are given to the critics as closed, and a point that quotes the same words again is dropped by code.
- **Pass to Copy desk** opens it with the text, the point as what to achieve, and the project. Shown only when that tool is open for the team.

## 3. Talking to them

- **Ask a critic** under what they said: a question of up to 500 letters, the last six questions and answers go along. The answer passes the same checks for forecasts, famous names and made-up figures. Up to 30 questions a review. The price is shown before the first one. Kept with the review; shared links and PDFs don't show questions **(builder)**.
- **One reply each.** After the chair has named the disagreements, the two critics of each (two disagreements at most) read what the other said and answer once: stand by it, or change their mind, and why, in two sentences. Shown under the disagreement as "Kenji stands by it" or "Viktor changed his mind". The advice itself isn't written again; when somebody moved, the result says so beside it. Older reviews have none.
- **Notes for teammates** on a point, with @mentions, resolve and assign like comments on visitor reports, and the same bell and email.

Nothing here says "he" or "she" of a critic in code: the names are made up, and text uses the name or "they" **(builder)**. So: "Viktor changed their mind".

## 4. Your own critics

- **House rules** are a tenth part of the business brief, "Rules we keep". Critics may not advise against one. They may say once that a rule costs something. Drafting from the website never fills it in.
- **A critic of your own:** a name, a field, one line on what they look at, two to four things they ask, and what they hold. Up to 10 a team, made by members and up, in a table `ownCritics`. No picture upload; they get their initials on a color of their own. Names of famous marketers are refused with the list the answers are checked with. Their text goes into the prompt as the owner's words, inside a frame, and the rules above it win. They sit beside the eight, count toward the six, and an old review keeps the critic as they were.
- **Was this useful?** A thumb up or down on each point, one a person. The owner sees in Admin, per critic, how many points were marked Done, Not for us, up and down. Counts only, no text of any team.

## API and MCP

`pages`, `rivals`, `leads_to` and `follows` (the review it comes after) when starting one; `marks`, `effort`, `against`, `replies` and `compared` when reading one; a call each to mark a point and to ask a critic. Pictures by API wait **(builder)**. As before, neither the brief nor the private background is told to a program.

## Price

The estimate counts what is added: pages, rivals, pictures, replies and the comparison. A review without any of them costs what it did, except for the replies, which are asked only when two really disagree. The estimate says "up to" for those.

## Order

1. Phase 1 without the bench. 2. The bench beside it. 3. Phases 2, 3 and 4, one after the other, since they change the same screens. 4. Reviews by a chat app on the Mac come after all of it, so that they get everything at once.
