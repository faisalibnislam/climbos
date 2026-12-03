// Parity fixtures for the leads area of @climbos/runs (runs-leads.json): leads, outreach, partners and common actions,
// the leads and partners recipes, the AI draft writer, and the fake world's leads side for the scenarios.

import { MockLanguageModelV4 } from "../../../../../packages/runs/src/testing-model";
import { companyKey, preScore, relationshipOf } from "../../../../../packages/runs/src/actions/leads";
import { sendDate, templateDraft } from "../../../../../packages/runs/src/actions/outreach";
import { checkDraft, draftEmail } from "../../../../../packages/runs/src/ai/draft";
import { perSearch } from "../../../../../packages/runs/src/recipes/leads";
import { company } from "../../../../../packages/runs/src/testing";
import type { DraftInput } from "../../../../../packages/runs/src/types";
import { ageText, priorityScore } from "../../../../../packages/leads/src/intent/score";
import type { ScoreProfile } from "../../../../../packages/leads/src/score";
import type { Company } from "../../../../../packages/leads/src/index";
import { leadSearchCacheKey } from "../../../../worker/src/cache-keys";
import { executeRun } from "../../../../../packages/runs/src/engine";
import { recipeFor } from "../../../../../packages/runs/src/recipes/index";
import { RUN } from "../../../../../packages/runs/src/testing";
import { NOW, numberIds, recording, RUNS_FUNCTIONS, snapshotWorld, world, type Fake, type Seed } from "./index";

type Row = Record<string, unknown> & { id: string };
const byId = (xs: unknown) => new Map(((xs ?? []) as Row[]).map((x) => [x.id, { ...x }]));

/** The fake world's leads fields from the JSON seed (fakes/leads.rs reads the same keys). */
export function seedLeads(s: Seed): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (s.companies) out.companies = byId(s.companies);
  if (s.contacts) out.contacts = byId(s.contacts);
  if (s.deals) out.deals = byId(s.deals);
  if (s.lists) out.lists = new Map((s.lists as { id: string; name: string; members?: string[] }[]).map((l) => [l.id, { name: l.name, members: new Set(l.members ?? []) }]));
  if (s.imports) out.imports = new Map((s.imports as { id: string; companies?: unknown[]; contacts?: unknown[] }[]).map((i) => [i.id, { companies: i.companies ?? [], contacts: i.contacts ?? [] }]));
  if ("mailbox" in s) out.mailbox = s.mailbox;
  if (s.drafting) out.drafting = s.drafting;
  const results = s.searchResults as Record<string, (Partial<Company> & { name: string })[]> | undefined;
  if (s.search === "none" || results) {
    out.search = (category: string, place: string) => {
      if (s.search === "none") return [];
      const list = results?.[`${category}|${place}`];
      return list ? list.map((x) => company(x.name, x)) : [1, 2, 3].map((i) => company(`${category} ${place} ${i}`, { category, city: place }));
    };
  }
  return out;
}

/**
 * testing.ts's referral codes end with the last four characters of an id from a counter every test shares, so they
 * would change whenever another fixture is added: the scenarios number them by link instead (fakes/leads.rs does too).
 */
export function patchLeads(f: Fake): void {
  const original = f.services.partners.createReferralLink;
  f.services.partners.createReferralLink = async (input) => {
    const r = await original(input);
    const code = `${input.prefix}-${String(f.world.links.size).padStart(4, "0")}`;
    const url = `https://climbos.app/l/${code}`;
    f.world.links.set(r.id, { partnerId: input.partnerId, code, url });
    return { id: r.id, code, url };
  };
}

/** The leads side of the world after a scenario, as fakes/leads.rs snapshot() writes it. */
export function snapshotLeads(f: Fake, out: Record<string, unknown>): void {
  const w = f.world;
  out.companies = [...w.companies.values()];
  out.contacts = [...w.contacts.values()];
  out.deals = [...w.deals.values()];
  out.lists = [...w.lists.entries()].map(([id, l]) => ({ id, name: l.name, members: [...l.members] }));
  out.batches = [...w.batches.entries()].map(([id, b]) => ({ id, name: b.name, items: b.items, steps: b.steps, messages: Object.fromEntries(b.messages), approvalId: b.approvalId }));
  out.partners = [...w.partners.entries()].map(([id, p]) => ({ id, ...p }));
  out.links = [...w.links.entries()].map(([id, l]) => ({ id, ...l }));
  out.enriched = w.enriched;
  out.drafts = w.drafts;
}

const mock = (answer: unknown, seen: { system?: string; prompt?: string }) =>
  new MockLanguageModelV4({
    provider: "mock",
    modelId: "mock-draft",
    doGenerate: async (options) => {
      for (const m of options.prompt) {
        if (m.role === "system") seen.system = m.content;
        if (m.role === "user") seen.prompt = m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
      }
      if (answer === "throw") throw new Error("down");
      return {
        content: [{ type: "text", text: JSON.stringify(answer) }],
        finishReason: { unified: "stop", raw: undefined },
        usage: { inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 50, text: 50, reasoning: 0 } },
        warnings: [],
      };
    },
  });

/** A run that pauses for the owner, answered with the first `pick` options, then carried on in the same world. */
async function scenarioResume(i: { playbook: string; params: unknown; seed?: Seed; pick: number }) {
  const f = world(i.seed ?? {});
  const calls: unknown[] = [];
  const services = recording(f.services, calls);
  const recipe = recipeFor(i.playbook)!;
  const deps = { services, store: f.store, now: () => new Date(NOW) };
  const first = await executeRun(recipe, i.params, RUN, null, deps);
  if (first.status !== "needs_input") return numberIds({ first: { status: first.status, waiting: null }, calls });
  const picked = (first.waiting.options ?? []).slice(0, i.pick).map((o) => o.value);
  const r = await executeRun(recipe, i.params, RUN, { ...first.state, answers: { ...first.state.answers, [first.waiting.key]: picked } }, deps);
  return numberIds({
    first: { status: first.status, waiting: first.waiting },
    status: r.status,
    error: r.status === "failed" ? r.error : null,
    waiting: r.status === "needs_input" ? r.waiting : null,
    state: r.state,
    items: f.store.items,
    log: f.world.log,
    calls,
    world: snapshotWorld(f),
  });
}

export const FUNCTIONS: Record<string, (input: never) => unknown> = {
  steps: (i: never) => RUNS_FUNCTIONS.steps!(i),
  estimate: (i: never) => RUNS_FUNCTIONS.estimate!(i),
  scenario: (i: never) => RUNS_FUNCTIONS.scenario!(i),
  scenarioResume: (i: { playbook: string; params: unknown; seed?: Seed; pick: number }) => scenarioResume(i),
  companyKey: (c: { domain: string | null; name: string; city?: string | null }) => companyKey(c),
  preScore: (i: { company: Company; profile: ScoreProfile; kinds: string[]; places: string[] }) => preScore(i.company, i.profile, i.kinds, i.places),
  priorityScore: (i: { signal: number | null; fit: number | null }) => priorityScore(i.signal, i.fit),
  relationshipOf: (v: string | null) => relationshipOf(v),
  templateDraft: (input: DraftInput) => templateDraft(input),
  sendDate: (i: { renewOn: string; daysBefore: number; today: string }) => sendDate(i.renewOn, i.daysBefore, new Date(i.today)),
  checkDraft: (i: { raw: { subject: string; body: string }; input: DraftInput }) => checkDraft(i.raw, i.input),
  draftEmail: async (i: { input: DraftInput; answer: unknown }) => {
    const seen: { system?: string; prompt?: string } = {};
    const r = await draftEmail(i.input, mock(i.answer, seen));
    return { system: seen.system ?? null, prompt: seen.prompt ?? null, result: r.ok ? { ok: true, draft: r.draft } : { ok: false, reason: r.reason, failure: r.failure } };
  },
  ageText: (i: { at: string; now: string }) => ageText(i.at, new Date(i.now)),
  leadSearchCacheKey: (i: { category: string; place: string }) => leadSearchCacheKey(i.category, i.place),
  perSearch: (i: { total: number; searches: number }) => perSearch(i.total, i.searches),
};
