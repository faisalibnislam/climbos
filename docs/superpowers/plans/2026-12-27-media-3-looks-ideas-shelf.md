# Quick looks, ideas and pricing, and the shelf: implementation plan (3 of 5)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Test a logo, name, slogan, poster or first screen in a glance; a business idea and its price; and a product, listing or local business among rivals.

**Architecture:** All of it is plan 1's `readTogether` with three small additions to a part: it can be shown once and then taken away, it can ask its own question, and it can differ by the visitor's place in the order. No browser, no Fly, no listening.

**Spec:** `docs/superpowers/specs/2026-12-27-media-writing-ideas-design.md`, Part 5.

## Global Constraints

Those of plan 1, and:
- A web address is never opened here. A first screen, a pricing page and a listing come as a picture, a PDF or text.
- Scenes imitate no real shop, marketplace or map. Rivals are made up, or are pictures the person uploads, at most 5.
- Prices are shown as ranges with the sentence that simulated people don't predict what real people pay.
- The report of a quick look says that it stands in for five seconds, since a model has no seconds.
- New types: `look` (logo, name, slogan, poster, screen), `idea` (idea, pricing), `shelf` (packaging, listing, local). All in `COMING` until the release.

## Review Focus

- A name that is a rude word in one visitor's language, or a slogan in a language the visitor doesn't read.
- A price without a currency, a free product, a price list with 12 plans.
- A tall narrow package, a transparent logo on a dark picture, a picture of 40 megapixels.
- Somebody picks nothing from the shelf, or a rival: the reason counts as much.
- An idea text that is one sentence, or 3,000 words.

---

### Task 1: Parts that go away and parts that ask

**Files:** Modify `packages/engine/src/material.ts`, `reading.ts`, `kinds/index.ts` with tests.

**Produces:** `Piece.once?: true` (its pictures and text are in the request of its own step only), `Piece.ask?: string` (a key of `Kind.reads.turns?: Record<string, typeof text.act>`), `Piece.byPlace?: { stills: string[]; note: string }[]` (what a visitor gets depends on `first`'s place rule: visitor number modulo its length).

- [ ] Tests: a later request never holds a `once` part; the shared start stays the same for everyone up to the first part that differs; materials without the new fields give the same requests as before.

### Task 2: Quick looks

**Files:** Create `packages/engine/src/kinds/look.ts`, `packages/engine/src/looks.ts` (three unrelated things to look at in between, made up, in `shared/neighbors.json`) with tests.

Steps: the picture or words once, at most 640 px; what was that, who is it for, what do you remember; three unrelated things; what do you still remember. For a name or slogan also: how they'd say it, what it reminds them of, and what it means or sounds like in their own language.

- [ ] Tests: the forms' questions; the report's `glance(run)`: how many understood it, how many remembered the name, the words used most (at least twice), and every warning about a meaning with the language and who said it.

### Task 3: Business idea and pricing

**Files:** Create `packages/engine/src/kinds/idea.ts`, `packages/engine/src/prices-said.ts` with tests.

Idea, in this order: their own life first (do they have this problem, when last, what do they use, what does it cost them), without the idea; the idea, in their own words; against what they use now; what is missing and what worries them; the four prices; would they switch. The part about their life names the problem's field only, never the product. Pricing alone: which plan, why not the others, what is unclear, the four prices for the plan they'd take.

- [ ] Tests: nobody hears of the idea before their life; `ranges(said: { cheap: number; good: number; dear: number; tooDear: number }[], currency): Range | null` puts mixed-up answers in order or leaves them out and says how many; null under 5 usable answers; a currency per country is not converted but shown apart.

### Task 4: The shelf

**Files:** Create `packages/engine/src/kinds/onShelf.ts`, `apps/web/src/lib/shelf-picture.ts` (draws a shop shelf, a results page and a list of local businesses on a canvas in six orders), more of `shared/neighbors.json`, with tests.

Steps: the whole shelf (what did you notice first, what would you pick up); each thing they picked up, closer, with its text; choose one or nothing, and why.

- [ ] Tests: rivals' prices and ratings are spread around the tested one's; the tested one isn't told apart in any way; the report counts noticed, picked up, chosen, nothing chosen, and reasons for and against; uploaded rivals keep their real names in the team's own report only.

### Task 5: Forms, report parts, estimate

**Files:** Create `apps/web/src/screens/new-test-ideas.tsx` with tests. Modify `lib/test-types.ts` (group "Ideas and names"), `lib/type-looks.ts`, `server/tests.ts`, `lib/more-cost.ts`, the report screens.

- [ ] Tests and a look at 375, 768 and 1280 px in both themes; up to three versions for looks, ideas and packaging; the whole way on localhost with the fake Claude for all nine forms. All suites pass. `HANDOFF.md`. Commit and push `launch`.
