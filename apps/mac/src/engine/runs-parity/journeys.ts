// Parity fixtures for the journeys area of @climbos/runs (runs-journeys.json) and its part of the scenario world.

import { checkJourneyDraft } from "../../../../../packages/runs/src/ai/journey-draft";
import { audienceCountOf, audienceJson, emailText } from "../../../../../packages/runs/src/actions/journeys";
import type { JourneyDraftInput } from "../../../../../packages/runs/src/types";
import { RUNS_FUNCTIONS, scenario, type Fake, type Seed, type ScenarioInput } from "./index";

/** The fake world's journeys fields from the JSON seed (contacts, deals, imports and drafting are seedLeads's). */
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
  for (const k of ["storeAt", "postalAddress"]) if (k in s) out[k] = s[k];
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
