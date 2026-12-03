// Parity between @climbos/runs (the window's playbook_run) and its Rust port (apps/mac/src-tauri/src/tasks/runs):
// fixtures runs*.json. Each area has its own file of functions (leads.ts, journeys.ts, pages.ts, site.ts, content.ts);
// `scenario` runs a whole playbook on testing.ts's fake world and gives a transcript the Rust fake world must match.

import { PLAYBOOKS } from "../../../../../packages/plan/src/advisor/index";
import { ACTIONS, actionFor } from "../../../../../packages/runs/src/actions/index";
import { executeRun, parseParams, stepsOf } from "../../../../../packages/runs/src/engine";
import { RECIPES, recipeFor } from "../../../../../packages/runs/src/recipes/index";
import { readState } from "../../../../../packages/runs/src/state";
import { fakeWorld, RUN } from "../../../../../packages/runs/src/testing";
import type { PlanFacts, RunServices } from "../../../../../packages/runs/src/types";
import { plural, joined, quoted } from "../../../../../packages/runs/src/actions/define";
import { cleanText } from "../../../../../packages/runs/src/schemas";
import { patchLeads, seedLeads, snapshotLeads } from "./leads";
import { seedJourneys, snapshotJourneys } from "./journeys";
import { seedPages, snapshotPages } from "./pages";
import { seedSite, snapshotSite } from "./site";
import { seedContent, snapshotContent } from "./content";

export type Seed = Record<string, unknown>;
export type Fake = ReturnType<typeof fakeWorld>;

/** The answer, or the error's message (the Rust port returns the same message). */
const orError = (fn: () => unknown) => {
  try {
    return fn();
  } catch (e) {
    return { error: (e as Error).message };
  }
};

/** engine.ts EMPTY_FACTS: the facts a run labels and weighs its steps with. */
export const EMPTY_FACTS: PlanFacts = {
  workspace: { id: "", name: "", slug: "" },
  profile: { website: null, businessModel: null, offerings: null, customers: null, locations: [], goal: null },
  leadTargets: { categories: [], locations: [] },
  connections: {},
  ownAiKey: false,
  recommendation: null,
  auditItems: [],
  counts: { companies: 0, contactsWithEmail: 0, openDeals: 0 },
};

/** The scenarios' clock: testing.ts's "now". */
export const NOW = Date.parse("2026-11-30T12:00:00Z");

/** Ids the fakes make, numbered by first appearance in key-sorted order; the RUN's own ids stay. */
export function numberIds(v: unknown): unknown {
  const seen = new Map<string, number>();
  const rw = (s: string) =>
    s.replace(/00000000-0000-4000-[89]000-[0-9a-f]{12}/g, (id) => {
      if (/00000000ff(ff|fe|fd)$/.test(id)) return id;
      if (!seen.has(id)) seen.set(id, seen.size + 1);
      return `#${seen.get(id)}`;
    });
  const walk = (x: unknown): unknown =>
    typeof x === "string"
      ? rw(x)
      : Array.isArray(x)
        ? x.map(walk)
        : x && typeof x === "object"
          ? Object.fromEntries(
              Object.keys(x)
                .sort()
                .map((k) => {
                  const key = rw(k);
                  return [key, walk((x as Record<string, unknown>)[k])];
                }),
            )
          : x;
  return walk(JSON.parse(JSON.stringify(v ?? null)));
}

/** Services that record each call as [method, args] (functions left out). */
export function recording(services: RunServices, calls: unknown[]): RunServices {
  const out: Record<string, unknown> = {};
  for (const [area, value] of Object.entries(services)) {
    if (typeof value === "function") {
      out[area] = (...args: unknown[]) => {
        calls.push([area, args.filter((a) => typeof a !== "function")]);
        return (value as (...a: unknown[]) => unknown)(...args);
      };
    } else if (value && typeof value === "object") {
      const group: Record<string, unknown> = {};
      for (const [name, fn] of Object.entries(value as unknown as Record<string, unknown>)) {
        group[name] =
          typeof fn === "function"
            ? (...args: unknown[]) => {
                calls.push([`${area}.${name}`, args.filter((a) => typeof a !== "function")]);
                return (fn as (...a: unknown[]) => unknown)(...args);
              }
            : fn;
      }
      out[area] = group;
    }
  }
  return out as RunServices;
}

/** fakeWorld(seed) from a JSON seed: each area turns its keys into the world's Maps, Sets and functions. */
export function world(seed: Seed): Fake {
  const s = { ...seed };
  const f = fakeWorld({ ...seedLeads(s), ...seedJourneys(s), ...seedContent(s) });
  patchLeads(f);
  seedPages(f, s);
  seedSite(f, s);
  return f;
}

/** Each area's view of the world after a run. */
export function snapshotWorld(f: Fake): Record<string, unknown> {
  const w: Record<string, unknown> = {};
  snapshotLeads(f, w);
  snapshotJourneys(f, w);
  snapshotPages(f, w);
  snapshotSite(f, w);
  snapshotContent(f, w);
  return w;
}

export type ScenarioInput = { playbook: string; params: unknown; seed?: Seed; stored?: unknown; run?: { scheduled?: boolean; recommendationId?: string } };

/** A whole playbook on the fake world: status, state, items, the service calls and each area's view of the world. */
export async function scenario(i: ScenarioInput) {
  const f = world(i.seed ?? {});
  const calls: unknown[] = [];
  const services = recording(f.services, calls);
  const recipe = recipeFor(i.playbook);
  if (!recipe) return { error: "no recipe" };
  const run = { ...RUN, ...(i.run?.scheduled !== undefined ? { scheduled: i.run.scheduled } : {}), ...(i.run?.recommendationId ? { recommendationId: i.run.recommendationId } : {}) };
  try {
    const r = await executeRun(recipe, i.params, run, i.stored ?? null, { services, store: f.store, now: () => new Date(NOW) });
    const w = snapshotWorld(f);
    return numberIds({
      status: r.status,
      error: r.status === "failed" ? r.error : null,
      waiting: r.status === "needs_input" ? r.waiting : null,
      state: r.state,
      items: f.store.items,
      log: f.world.log,
      calls,
      world: w,
    });
  } catch (e) {
    return numberIds({ error: (e as Error).message, calls });
  }
}

export const RUNS_FUNCTIONS: Record<string, (input: never) => unknown> = {
  playbookKeys: () => PLAYBOOKS.map((p) => p.key),
  recipeKeys: () => [...RECIPES.keys()],
  actionKeys: () => [...ACTIONS.keys()],
  steps: (i: { playbook: string; params: unknown }) =>
    orError(() => {
      const recipe = recipeFor(i.playbook);
      if (!recipe || recipe.checklist) return { error: "no recipe" };
      return stepsOf(recipe, parseParams(recipe, i.params)).map(({ spec, params }) => ({ id: spec.id, action: spec.action, params }));
    }),
  estimate: (i: { action: string; params: unknown }) =>
    orError(() => {
      const a = actionFor(i.action);
      const r = a.params.safeParse(i.params);
      if (!r.success) return { error: r.error.issues[0]?.message ?? "invalid" };
      return a.estimate(r.data, { facts: EMPTY_FACTS });
    }),
  readState: (i: { raw: unknown; ids: string[] }) => readState(i.raw, i.ids),
  cleanText: (i: { v: unknown; max: number }) => cleanText(i.v, i.max),
  plural: (i: { n: number; one: string; many: string }) => plural(i.n, i.one, i.many),
  joined: (xs: string[]) => joined(xs),
  quoted: (xs: string[]) => quoted(xs),
  scenario: (i: ScenarioInput) => scenario(i),
};
