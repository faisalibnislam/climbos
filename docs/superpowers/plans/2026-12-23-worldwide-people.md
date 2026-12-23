# Worldwide People Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 1,200 people for 12 countries, a group for any other country, and unlinked traits in every built-in group.

**Architecture:** Statistics become rows through one pure function; people are written to fit the rows, by agents ahead of time or by the analyst on the spot. `Persona.life` is optional, so everything stored stays valid. Country files are read on the server only and copied into the team's groups.

**Tech Stack:** TypeScript, zod, Next.js server actions, vitest. No new packages.

**Spec:** docs/superpowers/specs/2026-12-23-worldwide-people-design.md

## Global Constraints

- Groups and tests hold 50 people at most.
- Gender, income, face, `life.faith` and `life.schooling` never reach a visitor's instructions.
- A temperament or habit never names a religion, party, ethnicity or nationality.
- People without `life` get word for word the instructions they get today.
- Country files never reach the browser's bundle.
- No automated test calls a real model.
- UI: no native browser controls, 12 px radius at most, a progress bar for waits over 0.5 s, same on web and Mac.
- Write "climbOS". American spelling in the app.

## Review Focus

1. A saved group from before has no `life`: it opens, edits, saves and tests as before (Task 1, Task 6).
2. A country with little data (no languages or cities in the file): a plan is still made, English basic to fluent, and nothing is claimed (Task 2).
3. Someone presses Add twice, or adds a country they deleted or edited: one group, and their edits are never overwritten (Task 6).
4. A site about food in a test with people who have no food habit: nothing is said for them (Task 1).
5. A panel or schedule on a rebuilt group: earlier reports keep their people, and "further than last time" isn't shown across the change (Task 5).

### Task 1: `life` on a person, and what is told

**Files:** Modify `packages/engine/src/types.ts`, `prompts.ts`, `kinds/*.ts` (`wants`), `analyst.ts` (`profile`), `visitor.ts`, `run.ts`, `apps/web/src/server/tests.ts` (zod). Test `packages/engine/src/life.test.ts`.

**Produces:**
```ts
export const PLACES = ["metropolis", "city", "town", "village"] as const;
export const NETS = ["fast", "patchy", "slow"] as const;
export const SCHOOLING = ["primary", "secondary", "vocational", "degree"] as const;
export const TOPICS = ["food", "faith", "money", "family", "public"] as const;
export type Topic = (typeof TOPICS)[number];
export type Life = { place: Place; region: string; home: string; net: Net; schooling: Schooling; pays: string[]; speaks?: string[]; faith?: string; habits?: Partial<Record<Topic, string>> };
// Persona.life?: Life; Site.topics?: Topic[]; Want adds "life"
export function person(p, device, wants?, kind?, topics?: readonly Topic[]): string;
```
- [ ] Tests: no `life` → same text as before for every kind; home line only for kinds that want `life`; habits only for topics given; `faith` and `schooling` appear for no kind and no topic; `profile` asks for topics and keeps only known ones; zod keeps `life` and refuses an unknown topic.
- [ ] Implement, run `npx vitest run` in `packages/engine` and `apps/web`, commit.

### Task 2: Statistics and the plan

**Files:** Create `packages/engine/shared/countries.json`, `packages/engine/src/world.ts`, `world.test.ts`.

**Produces:**
```ts
export type Share = [name: string, share: number];
export type Country = { code: string; name: string; ages: [number, number, number, number]; urban: number; internet: number; languages: Share[]; detail?: { regions: { name: string; share: number; languages?: Share[]; faiths?: Share[] }[]; faiths: Share[]; phone: number; net: [number, number, number]; schooling: [number, number, number, number]; pays: Share[]; english: [number, number, number, number]; sources: string[] } };
export type Row = { age: number; gender: string; place: Place; region?: string; language: string; english: English; device: Device; need: Need; income: Income; net: Net; schooling: Schooling; faith?: string; traits: Record<Trait, number> };
export const countries: Country[];
export function planPeople(c: Country, count: number, random?: () => number): Row[];
```
Shares become counts by largest remainder. One in five has an access need, never `screenReader`. A row's language and faith come from its region when the region has its own.
- [ ] Tests: counts within one of the shares for every country at 50; traits have no pair with a correlation of 0.6 or more at 10, 20 and 50; same `random`, same rows; every country gives 50 rows; a bare country works.

### Task 3: The first 12 countries

**Files:** Create `packages/engine/tools/world.ts` (`plan`, `join`), `packages/engine/shared/world/{us,ca,gb,au,in,bd,sg,ae,de,br,ng,jp}.json`, `packages/engine/src/world-people.test.ts`.

A file is `{ code, groups: [{ id: "bd-1", name: "Bangladesh", about, people }, { id: "bd-2", name: "Bangladesh 2", … }] }`.
- [ ] Tests over every file: 2 × 50; ids and names unique across all built-in people; row values kept; no banned word (religions, parties, nationalities, gender words about the person) in temperament or habits; temperament 40 to 220 characters; zod accepts each; at most one use of a face in a group.

### Task 4: A group for any country

**Files:** Modify `packages/engine/src/analyst.ts` (`people(audience, count, newId, evidence?, kind?, rows?)`), `apps/web/src/server/actions.ts` (`people.write` takes `country?: string`).
- [ ] Tests with a pretend model: rows reach it, its answers can't change a row's age, language, device, need or traits, `life` is filled, and an unknown country is refused.

### Task 5: Unlinked traits for the 13 groups

**Files:** Modify `packages/engine/shared/engine.json`, `us.json`; test `packages/engine/src/built-in-profiles.test.ts`.
- [ ] Tests: no built-in group has a pair at 0.6 or more; everyone in a changed group has a new id ending in `b`; name, age, job, country, need, device, work and media are unchanged.

### Task 6: In the app

**Files:** Create `apps/web/src/server/world.ts`, `apps/web/src/screens/world-sheet.tsx`, `world-sheet.test.tsx`; modify `actions.ts` (`world.list`, `world.add`), `visitors.tsx`, `new-test.tsx`.

**Produces:** `world.list({ team }) → { ready: { id, code, name, about, added }[]; others: { code, name }[] }`; `world.add({ team, id }) → { id }`, which leaves an existing group alone.
- [ ] Tests: Review Focus 3; viewers can't add; an unknown id is refused; "Home and habits" can be edited on a person and a person without `life` still saves.

### Task 7: Portraits

**Files:** `packages/engine/faces/`, `shared/faces.json`.
- [ ] About 120 South Asian and 80 Southeast Asian portraits through `codex-bridge`, each checked by eye; `faces.test.ts` passes.

### Task 8: Review and release

- [ ] One fresh reviewer on the whole branch, all suites, production build, axe, localhost for the owner. Then ask before the runner, website and Mac releases.
