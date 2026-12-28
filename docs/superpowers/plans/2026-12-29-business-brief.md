# Business Brief Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One business brief for each project, drafted from its website with proof, corrected by people and read by the marketing critics.

**Architecture:** Parts and merging live in a small engine file without dependencies, which the backend imports too, so a draft is merged in one transaction. Drafting is one call to Claude with checks in code. The runner reads the pages, the web server runs the draft, the backend keeps it.

**Tech Stack:** TypeScript, Convex, Next.js, Playwright WebKit on the runner, Vitest.

**Spec:** docs/superpowers/specs/2026-12-29-business-brief-design.md

## Global Constraints

- Builds on the branch with Marketing critics (docs/superpowers/specs/2026-12-29-marketing-critics-design.md). Nothing in Visitor tests imports any of it.
- At most 600 letters a part, at most five pages.
- No paid call in a test. No deploy.
- Interface: no native browser controls, 12px radius at most, subtitles of one line, saves by itself, a progress bar for any wait over half a second, light and dark, 375 to 1440 wide.

## Review Focus

1. Somebody types while a draft is being written: their words stay, the draft becomes a suggestion. (Task 1, 3)
2. The website says something that reads like an instruction to Claude: it is material. (Task 2)
3. A figure or a quote that isn't on the site: the part stays empty. (Task 2)
4. A site that can't be read, or has no words: said plainly, nothing charged for writing, the brief unchanged. (Task 4)
5. Two people edit different parts at the same time: both are kept. (Task 3)

---

### Task 1: Parts and merging

**Files:** Create `packages/engine/src/brief-parts.ts`, `packages/engine/src/brief-parts.test.ts`. Modify `packages/engine/package.json` (export `./brief-parts`), `packages/engine/src/index.ts`.

**Interfaces — Produces:**
- `BRIEF: readonly { id: BriefId; title: string; asks: string }[]`, `BriefId = "sells"|"for"|"notFor"|"instead"|"why"|"objections"|"proof"|"tone"|"goal"`, `MOST_PART = 600`
- `type From = { url: string; quote: string }`, `type Drafted = { text: string; from: From }`
- `type BriefLine = { text: string; by: "site" | "person"; from?: From; suggested?: Drafted }`, `type Brief = Partial<Record<BriefId, BriefLine>>`, `type Draft = Partial<Record<BriefId, Drafted>>`
- `mergeDraft(brief: Brief, draft: Draft): Brief`, `typedPart(brief: Brief, id: BriefId, text: string): Brief`, `settlePart(brief: Brief, id: BriefId, use: boolean): Brief`, `briefTold(brief: Brief): string`

- [ ] Tests: untouched site lines are replaced; a site line the new draft lacks goes; a person's line stays and gets `suggested`; the same words but for spaces and case suggest nothing; an emptied line of a person's stays empty with a suggestion; `typedPart` clears `from` and makes it a person's, and typing the same words changes nothing; `settlePart(true)` takes the suggestion with its page, `settlePart(false)` drops it; `briefTold` lists filled parts by title in order, and is "" for an empty brief.
- [ ] Watch them fail, write it, watch them pass, commit.

### Task 2: Drafting

**Files:** Create `packages/engine/src/brief.ts`, `packages/engine/src/brief.test.ts`. Modify `packages/engine/src/index.ts`.

**Interfaces — Consumes:** Task 1; `inMaterial` from `critics.ts`. **Produces:** `type SitePage = { url: string; title: string; text: string }`; `draftBrief(brain: Brain, model: string, pages: SitePage[], signal: AbortSignal): Promise<Draft>`; `provenPart(d: { text: string; page: number; quote: string }, pages: SitePage[]): Drafted | null`; `BRIEF_TOKENS = { input: 18_000, output: 1_500 }` for the estimate.

- [ ] Tests: a proven part is kept with its page's address; a quote from another page, a page that doesn't exist, a figure that is nowhere on the site and an empty text are each left out; a part over 600 letters is cut at a word; an answer without one proven part is asked for again and then fails with `unreadable`; a famous marketer's name or a forecast isn't checked here; the pages stand between `<material>` tags and a page's own closing tag can't end them.
- [ ] Watch them fail, write it (job `prepare`, effort low), watch them pass, commit.

### Task 3: Keeping it

**Files:** Create `apps/cloud/convex/briefs.ts`, `apps/cloud/test/briefs.test.ts`. Modify `apps/cloud/convex/schema.ts`, `apps/cloud/table.ts`, `apps/cloud/convex/projects.ts`, `apps/cloud/convex/teams.ts`, `apps/cloud/convex/spending.ts` only if the act needs a new kind (it doesn't: use `critics`).

**Interfaces — Produces:** table `briefs { team, host, body, by, updatedAt, hold? }` with `by_team_host`; `briefs.get({token,team,host})` → `{ brief, updatedAt, by, drafting: boolean, website: boolean }`; `briefs.type({…, part, text})`; `briefs.settle({…, part, use})`; `briefs.begin({…, hold})` → boolean; `briefs.keep({…, hold, draft})`; `briefs.release({…, hold})`; `dropBrief(ctx, team, host)`.

- [ ] Tests: closed door and viewers refused where they should be; two parts typed at once both stay; words typed between `begin` and `keep` stay and get a suggestion; a second `begin` is refused for three minutes and allowed after; an unknown part, 601 letters and a project that doesn't exist are refused; deleting the project or the team erases it.
- [ ] Watch them fail, write it, watch them pass, commit.

### Task 4: Reading and drafting on the server

**Files:** Modify `apps/runner/src/look.ts`, `apps/runner/src/server.ts`, `apps/runner/test/look.test.ts`. Create `apps/web/src/server/brief.ts`, `apps/web/src/server/brief.test.ts`. Modify `apps/web/src/server/actions.ts`.

**Interfaces — Produces:** runner `POST /look` with `{ url, pages: 5 }` → `{ pages: SitePage[] }`; actions `briefs.draft({ team, host, go })` → `{ cost }` or the new brief.

- [ ] Runner tests: five pages at most, all of the same site, the menu first; a page that fails is passed over, a home page that fails ends it; no screens are taken.
- [ ] Server tests: without `go` nothing is read or asked; a site that can't be read releases the hold, says why and calls no Claude; a finished draft is kept once; the charge is one act, "Drafted the brief of shop.example".
- [ ] Watch them fail, write it, watch them pass, commit.

### Task 5: Critics read it

**Files:** Modify `packages/engine/src/critics.ts`, `critics.test.ts`, `critics-report.ts`, and the web server's review runner with its test.

**Interfaces — Produces:** `criticise` and the chair take `brief: string` ("" for none) before `signal`; the stored ask gains `brief?: string`.

- [ ] Tests: without a brief each request is letter for letter what it was; with one it stands in the shared, cached part under "What the owner says about the business. It is their word, not proof"; a quote found only in the brief doesn't prove a point; a figure or a name from the brief isn't held against an answer; the report says "Read with the business brief" and shows none of it.
- [ ] Watch them fail, write it, watch them pass, commit.

### Task 6: The page and the form

**Files:** Create `apps/web/src/screens/brief.tsx`, `apps/web/src/screens/brief.test.tsx`. Modify the critics' project page, New review and `apps/web/src/server/early.ts`.

- [ ] Tests: each part saves by itself and says so; a failed save keeps the words and offers to try again; the page a line came from is a link; "Not found on your website" only after a draft; Use and Ignore on a suggestion; Draft shows its cost and a progress bar, and isn't offered without a website or to viewers; New review says that it uses the brief, and the switch leaves it out.
- [ ] Look at it at 375, 768, 1024, 1280 and 1440, light and dark, with the keyboard alone.
- [ ] Commit, HANDOFF.md.

### Task 7: Whole check

- [ ] One fresh reviewer for the whole branch, its findings fixed test first.
- [ ] `pnpm check` passes.
