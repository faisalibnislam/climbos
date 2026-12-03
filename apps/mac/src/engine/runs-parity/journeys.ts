// Parity fixtures for the journeys area of @climbos/runs (runs-journeys.json) and its part of the scenario world.

import { checkJourneyDraft } from "../../../../../packages/runs/src/ai/journey-draft";
import { audienceCountOf, audienceJson, emailText } from "../../../../../packages/runs/src/actions/journeys";
import type { JourneyDraftInput } from "../../../../../packages/runs/src/types";
import { RUNS_FUNCTIONS, scenario, type Fake, type Seed, type ScenarioInput } from "./index";

const byId = (xs: unknown) => new Map((Array.isArray(xs) ? xs : []).map((x: { id: string }) => [x.id, x]));

/**
 * The fake world's journeys fields from the JSON seed. contacts, deals, imports and drafting are leads fields
 * (seedLeads converts them too); they are converted here as well so the journeys scenarios run on their own.
 */
export function seedJourneys(s: Seed): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (s.journeys)
    out.journeys = new Map(
      (s.journeys as { id: string; people?: { contactId: string; startsOn: string | null; runId: string }[] }[]).map(({ id, people, ...j }) => [
        id,
        { ...j, people: new Map((people ?? []).map(({ contactId, ...v }) => [contactId, v])) },
      ]),
    );
  for (const k of ["suppressions", "complaints", "lapsed"]) if (s[k]) out[k] = new Set(s[k] as string[]);
  for (const k of ["storeAt", "postalAddress", "drafting"]) if (k in s) out[k] = s[k];
  if (s.contacts) out.contacts = byId(s.contacts);
  if (s.deals) out.deals = byId(s.deals);
  if (s.imports) out.imports = new Map((s.imports as { id: string; companies: unknown[]; contacts: unknown[] }[]).map(({ id, ...b }) => [id, b]));
  return out;
}

/** This area's view of the world after a scenario. */
export function snapshotJourneys(f: Fake, out: Record<string, unknown>): void {
  out.journeys = [...f.world.journeys.entries()].map(([id, j]) => ({ id, ...j, people: [...j.people.entries()].map(([contactId, v]) => ({ contactId, ...v })) }));
  out.journeyDrafts = f.world.journeyDrafts;
}

export const FUNCTIONS: Record<string, (input: never) => unknown> = {
  steps: (i: never) => RUNS_FUNCTIONS.steps!(i),
  estimate: (i: never) => RUNS_FUNCTIONS.estimate!(i),
  scenario: (i: ScenarioInput) => scenario(i),
  checkJourneyDraft: (i: { subject: string; body: string; input: JourneyDraftInput }) => checkJourneyDraft({ subject: i.subject, body: i.body }, i.input),
  emailText: (i: { v: unknown; max: number }) => emailText(i.v, i.max),
  audienceJson: (spec: never) => audienceJson(spec),
  audienceCountOf: (v: unknown) => audienceCountOf(v),
};
