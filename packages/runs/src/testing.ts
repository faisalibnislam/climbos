// An in-memory workspace implementing RunServices, PlanData and RunStore, for
// tests of actions and recipes (here and in the worker). Not for production.

import type { Company } from "@climbos/leads";
import type { RunState } from "./state";
import type { BatchItem, CompanySummary, DealSummary, DraftInput, NewItem, PlanData, PlanFacts, RunInfo, RunServices } from "./types";
import type { RunStore } from "./engine";
import { fakePages } from "./testing-pages";

let counter = 0;
export const fakeId = () => `00000000-0000-4000-8000-${(++counter).toString(16).padStart(12, "0")}`;

export type FakeContact = { id: string; email: string | null; firstName: string | null; role: string | null; companyId: string | null };
export type FakeCompany = { id: string; name: string; domain: string | null; website: string | null; category: string | null; city: string | null; fitScore: number | null; enriched: boolean; createdByRun?: boolean };

export type FakeWorld = {
  companies: Map<string, FakeCompany>;
  contacts: Map<string, FakeContact>;
  lists: Map<string, { name: string; members: Set<string> }>;
  deals: Map<string, DealSummary>;
  batches: Map<string, { name: string; items: BatchItem[]; steps: { subject: string; body: string }[]; messages: Map<string, { subject: string; body: string; sendAfter: string | null }>; approvalId: string | null }>;
  partners: Map<string, { name: string }>;
  links: Map<string, { partnerId: string; code: string; url: string }>;
  imports: Map<string, { companies: { name: string; domain: string | null }[]; contacts: { email: string; company: string | null }[] }>;
  mailbox: { provider: "gmail" | "outlook"; status: string; address: string | null } | null;
  /** What each search returns. */
  search: (category: string, place: string) => Company[];
  /** ok: AI drafts; fail: AI drafts fail the checks; credits: the reservation ran out. */
  drafting: "ok" | "fail" | "credits";
  drafts: DraftInput[];
  enriched: string[];
  log: string[];
};

export function company(name: string, over: Partial<Company> = {}): Company {
  const domain = over.domain ?? `${name.toLowerCase().replace(/[^a-z0-9]+/g, "")}.example`;
  return {
    name,
    website: `https://${domain}`,
    domain,
    phone: "+1 512 555 0100",
    email: `info@${domain}`,
    address: null,
    city: "Austin",
    postcode: null,
    country: "US",
    lat: null,
    lon: null,
    category: "dentist",
    source: { kind: "openstreetmap", id: name, url: "https://www.openstreetmap.org/" },
    ...over,
  };
}

export function fakeWorld(seed: Partial<FakeWorld> = {}) {
  const w: FakeWorld = {
    companies: new Map(),
    contacts: new Map(),
    lists: new Map(),
    deals: new Map(),
    batches: new Map(),
    partners: new Map(),
    links: new Map(),
    imports: new Map(),
    mailbox: { provider: "gmail", status: "connected", address: "owner@clinic.example" },
    search: (category, place) => [1, 2, 3].map((i) => company(`${category} ${place} ${i}`, { category, city: place })),
    drafting: "ok",
    drafts: [],
    enriched: [],
    log: [],
    ...seed,
  };

  const summary = (c: FakeCompany): CompanySummary => ({
    id: c.id,
    name: c.name,
    website: c.website,
    domain: c.domain,
    category: c.category,
    city: c.city,
    fitScore: c.fitScore,
    enriched: c.enriched,
    hasDetails: !!c.website,
    contactsWithEmail: [...w.contacts.values()].filter((p) => p.companyId === c.id && p.email).length,
  });
  const findCompany = (domain: string | null, name: string) =>
    [...w.companies.values()].find((c) => (domain && c.domain === domain) || c.name.toLowerCase() === name.toLowerCase());

  // Landing pages, website, feedback and store (pages and money recipes).
  const pm = fakePages();
  const services: RunServices = {
    leads: {
      scoreProfile: async () => ({ categories: [], locations: [], tech: [] }),
      search: async (q) => {
        w.log.push(`search:${q.category}@${q.place}`);
        return { companies: w.search(q.category, q.place).slice(0, q.limit) };
      },
      existing: async (cands) => cands.map((c) => !!findCompany(c.domain, c.name)),
      addCompanies: async (rows) =>
        rows.map((r) => {
          const found = findCompany(r.domain, r.name);
          if (found) return { id: found.id, created: false };
          const id = fakeId();
          w.companies.set(id, { id, name: r.name, domain: r.domain, website: r.website, category: r.category, city: r.city, fitScore: null, enriched: false, createdByRun: true });
          return { id, created: true };
        }),
      list: async (name) => {
        const found = [...w.lists.entries()].find(([, l]) => l.name === name);
        if (found) return { id: found[0], created: false };
        const id = fakeId();
        w.lists.set(id, { name, members: new Set() });
        return { id, created: true };
      },
      addToList: async (listId, ids) => {
        const l = w.lists.get(listId)!;
        const added = ids.filter((id) => !l.members.has(id));
        added.forEach((id) => l.members.add(id));
        return added;
      },
      enrich: async (ids, onProgress) => {
        ids.forEach((id, i) => {
          const c = w.companies.get(id);
          if (c) {
            c.enriched = true;
            if (![...w.contacts.values()].some((p) => p.companyId === id)) {
              const pid = fakeId();
              w.contacts.set(pid, { id: pid, email: `ann@${c.domain ?? "example.com"}`, firstName: "Ann", role: "Owner", companyId: id });
            }
          }
          w.enriched.push(id);
          onProgress?.(i + 1, ids.length);
        });
        return { done: ids.length, failed: 0, skipped: 0 };
      },
      rescore: async (ids) => {
        for (const id of ids) {
          const c = w.companies.get(id);
          if (c) c.fitScore = 50 + (c.name.length % 40);
        }
      },
      companies: async (ids) => ids.map((id) => w.companies.get(id)).filter((c): c is FakeCompany => !!c).map(summary),
      importBatch: async (batchId) => {
        const b = w.imports.get(batchId);
        if (!b) throw new Error("This import has already run or was removed.");
        w.imports.delete(batchId);
        const companyIds: string[] = [];
        const byName = new Map<string, string>();
        for (const c of b.companies) {
          const id = fakeId();
          w.companies.set(id, { id, name: c.name, domain: c.domain, website: c.domain ? `https://${c.domain}` : null, category: null, city: null, fitScore: null, enriched: false });
          companyIds.push(id);
          byName.set(c.name, id);
        }
        const contacts = b.contacts.map((p) => {
          const id = fakeId();
          const companyId = p.company ? (byName.get(p.company) ?? null) : null;
          w.contacts.set(id, { id, email: p.email, firstName: p.email.split("@")[0]!, role: null, companyId });
          return { id, email: p.email, companyId };
        });
        return { importId: fakeId(), added: contacts.length, skipped: 0, companyIds, contacts };
      },
      mergeDuplicates: async ({ companyIds }) => {
        const out: { keep: string; merged: string[]; kind: "company" | "contact"; label: string }[] = [];
        for (const id of companyIds) {
          const c = w.companies.get(id);
          if (!c?.domain) continue;
          const older = [...w.companies.values()].find((o) => o.id !== id && o.domain === c.domain && !companyIds.includes(o.id));
          if (!older) continue;
          for (const p of w.contacts.values()) if (p.companyId === id) p.companyId = older.id;
          w.companies.delete(id);
          out.push({ keep: older.id, merged: [id], kind: "company", label: `Merged ${c.name} into ${older.name}` });
        }
        return out;
      },
    },
    pipeline: {
      openDeals: async (ids) => new Set([...w.deals.values()].filter((d) => d.companyId && ids.includes(d.companyId) && d.stage !== "won" && d.stage !== "lost").map((d) => d.companyId!)),
      createDeals: async (rows) =>
        rows.map((r) => {
          const id = fakeId();
          w.deals.set(id, { id, title: r.title, stage: "lead", companyId: r.companyId, companyName: r.title, contactId: r.contactId ?? null, contactName: null, email: null, idleDays: 0, closeOn: null });
          return { id, companyId: r.companyId, title: r.title };
        }),
      deals: async (ids) => ids.map((id) => w.deals.get(id)).filter((d): d is DealSummary => !!d),
      setStage: async (id, stage) => {
        const d = w.deals.get(id);
        if (!d) return null;
        const previous = d.stage;
        d.stage = stage;
        return { previous };
      },
    },
    outreach: {
      sendingProblem: async () => (w.mailbox?.status === "connected" ? null : "Connect your Gmail or Outlook first, then try again."),
      createBatch: async ({ name, companies }) => {
        const items: BatchItem[] = [];
        for (const t of companies) {
          const p = t.contactId ? w.contacts.get(t.contactId) : [...w.contacts.values()].find((c) => c.companyId === t.companyId && c.email);
          if (!p?.email) continue;
          items.push({ itemId: fakeId(), contactId: p.id, companyId: t.companyId, email: p.email, name: p.firstName, firstName: p.firstName, role: p.role });
        }
        if (!items.length) return null;
        const batchId = fakeId();
        const listId = fakeId();
        w.lists.set(listId, { name: `People for ${name}`, members: new Set(companies.map((c) => c.companyId)) });
        w.batches.set(batchId, { name, items, steps: [], messages: new Map(), approvalId: null });
        return { batchId, listId, items };
      },
      setSteps: async (batchId, steps) => {
        w.batches.get(batchId)!.steps = steps;
      },
      setMessage: async (itemId, m, sendAfter) => {
        for (const b of w.batches.values()) if (b.items.some((i) => i.itemId === itemId)) b.messages.set(itemId, { ...m, sendAfter: sendAfter ?? null });
      },
      requestApproval: async (batchId) => {
        const approvalId = fakeId();
        w.batches.get(batchId)!.approvalId = approvalId;
        return { approvalId };
      },
      companyFacts: async (ids) =>
        ids.map((id) => {
          const c = w.companies.get(id)!;
          return { companyId: id, name: c.name, website: c.website, category: c.category, city: c.city, facts: [`${c.name} offers emergency appointments`] };
        }),
    },
    partners: {
      createPartner: async (input) => {
        const id = fakeId();
        w.partners.set(id, { name: input.name });
        return { id };
      },
      createReferralLink: async ({ partnerId, prefix }) => {
        const id = fakeId();
        const code = `${prefix}-${id.slice(-4)}`;
        const url = `https://climbos.app/l/${code}`;
        w.links.set(id, { partnerId, code, url });
        return { id, code, url };
      },
    },
    drafts: {
      draft: async (input) => {
        w.drafts.push(input);
        if (w.drafting === "credits") return { ok: false, reason: "Not enough credits reserved.", credits: true };
        if (w.drafting === "fail") return { ok: false, reason: "nothing specific" };
        return { ok: true, draft: { subject: `About ${input.recipient.company.name}`, body: `Hi ${input.recipient.firstName ?? "there"}, I saw ${input.recipient.company.facts[0]}.`, ai: true } };
      },
    },
    pages: pm.pages,
    commerce: pm.commerce,
    sender: async () => ({ business: "Bright Smile Agency", offerings: "patient booking websites", customers: "dental clinics", website: "https://brightsmile.example" }),
  };

  const items: NewItem[] = [];
  const states: RunState[] = [];
  const store: RunStore & { items: NewItem[]; states: RunState[] } = {
    items,
    states,
    save: async (s) => {
      states.push(structuredClone(s));
    },
    record: async (i) => {
      items.push(i);
    },
  };

  const data: PlanData = {
    stalledDeals: async (idle, limit) => [...w.deals.values()].filter((d) => d.stage !== "won" && d.stage !== "lost" && d.idleDays >= idle).sort((a, b) => b.idleDays - a.idleDays).slice(0, limit),
    prospects: async (limit) =>
      [...w.companies.values()].slice(0, limit).map((c) => ({
        companyId: c.id,
        name: c.name,
        website: c.website,
        fitScore: c.fitScore,
        stage: [...w.deals.values()].find((d) => d.companyId === c.id)?.stage ?? null,
        enriched: c.enriched,
        contactsWithEmail: [...w.contacts.values()].filter((p) => p.companyId === c.id && p.email).length,
      })),
    clients: async (limit) => [...w.deals.values()].filter((d) => d.stage === "won").slice(0, limit),
    pages: pm.planPages,
    money: pm.planMoney,
  };

  return { world: w, services, store, data, pm: pm.world, undoDraft: pm.undoDraft };
}

export const RUN: RunInfo = { id: "00000000-0000-4000-8000-00000000ffff", workspaceId: "00000000-0000-4000-8000-00000000fffe", slug: "clinic", startedBy: "00000000-0000-4000-8000-00000000fffd", recommendationId: null, scheduled: false };

export function planFacts(over: Partial<PlanFacts> = {}): PlanFacts {
  return {
    workspace: { id: RUN.workspaceId, name: "Bright Smile Agency", slug: "clinic" },
    profile: { website: "https://brightsmile.example", businessModel: "agency", offerings: "patient booking websites", customers: "dental clinics, law firms", locations: ["Austin, TX"], goal: "more clients" },
    leadTargets: { categories: [], locations: [] },
    connections: { gmail: "connected" },
    ownAiKey: false,
    recommendation: null,
    auditItems: [],
    counts: { companies: 0, contactsWithEmail: 0, openDeals: 0 },
    ...over,
  };
}
