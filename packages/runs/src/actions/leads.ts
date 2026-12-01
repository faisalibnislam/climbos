// Leads actions: Find, keep the best fits as a list, enrich, add to the
// pipeline, import a CSV, merge duplicates, tag by relationship. They reuse
// the existing lead search, add_companies, lists, enrichment, scoring,
// import and merge code through RunServices.

import { priorityScore } from "@climbos/leads/intent";
import { z } from "zod";
import type { Company } from "@climbos/leads";
import { scoreLead, type ScoreProfile } from "@climbos/leads/score";
import { LIMITS, SECONDS } from "../limits";
import { count, flag, ids, line, oneOf, phrases, isUuid } from "../schemas";
import type { FileInputValue } from "../types";
import { defineAction, joined, outputOf, plural, quoted, type CompaniesOutput } from "./define";

// ---------------------------------------------------------------------------
// leads.find
// ---------------------------------------------------------------------------

export type Candidate = { company: Company; score: number };
export type FindOutput = { candidates: Candidate[]; searches: number; notices: string[] };

/** The same business found twice (two searches, two sources): one key. */
export function companyKey(c: { domain: string | null; name: string; city?: string | null }): string {
  if (c.domain) return `d:${c.domain.toLowerCase().replace(/^www\./, "")}`;
  return `n:${c.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}|${(c.city ?? "").toLowerCase().trim()}`;
}

/**
 * Fit before a company is saved: the workspace's scoring (the business profile's who-buys), with the run's
 * kinds and places as targets. -1 when the profile excludes it (never suggested).
 */
export function preScore(c: Company, profile: ScoreProfile, kinds: readonly string[], places: readonly string[]): number {
  const merged: ScoreProfile = { ...profile, categories: [...profile.categories, ...kinds], locations: [...profile.locations, ...places] };
  const s = scoreLead(
    { category: c.category, city: c.city, country: c.country, address: c.address, website: c.website, email: c.email, phone: c.phone, tech: [], peopleCount: 0, bestEmailStatus: null, name: c.name, domain: c.domain },
    merged,
  );
  return s.excluded ? -1 : s.score;
}

const findParams = z.object({
  kinds: phrases(LIMITS.kinds),
  places: phrases(LIMITS.places, 120),
  perSearch: count(5, LIMITS.perSearch, 30),
  max: count(1, LIMITS.found, 150),
  /** Skip companies already in leads (weekly repeats). */
  onlyNew: flag(false),
});

export const find = defineAction({
  key: "leads.find",
  title: "Search Find (maps and the web) for kinds of business in places",
  params: findParams,
  estimate(p) {
    const searches = p.kinds.length * p.places.length;
    const about = Math.min(p.max, searches * p.perSearch);
    return {
      credits: 0,
      aiCredits: 0,
      seconds: Math.max(1, searches) * SECONDS.search,
      text: searches
        ? `Search Find for ${quoted(p.kinds)} in ${joined(p.places)} (about ${about} businesses${p.onlyNew ? " not already in your leads" : ""})`
        : "Search Find for the kinds of business you serve",
      counts: { searches, found: about },
    };
  },
  async run(p, ctx) {
    if (!p.kinds.length || !p.places.length) throw new Error("Pick at least one kind of business and one place.");
    const profile = await ctx.services.leads.scoreProfile();
    const seen = new Map<string, Candidate>();
    const notices: string[] = [];
    const total = p.kinds.length * p.places.length;
    let n = 0;
    for (const place of p.places) {
      for (const category of p.kinds) {
        if (ctx.signal?.aborted) break;
        ctx.progress(`${category} in ${place}`, (n / total) * 100);
        const found = await ctx.services.leads.search({ category, place, limit: p.perSearch }, (d) => ctx.progress(`${category} in ${place}: ${d}`, (n / total) * 100));
        if (found.notice) notices.push(found.notice);
        for (const company of found.companies) {
          const key = companyKey(company);
          if (!seen.has(key)) seen.set(key, { company, score: preScore(company, profile, p.kinds, p.places) });
        }
        n++;
      }
    }
    let candidates = [...seen.values()];
    if (p.onlyNew && candidates.length) {
      const known = await ctx.services.leads.existing(candidates.map((c) => ({ domain: c.company.domain, name: c.company.name })));
      candidates = candidates.filter((_, i) => !known[i]);
    }
    // A big chain's branch or a public body (a post office, a council) isn't a
    // prospect for a shortlist: decisions are made elsewhere. Find tags them.
    const skipped = candidates.filter((c) => c.company.prospectFlag).length;
    candidates = candidates.filter((c) => !c.company.prospectFlag);
    // The business profile's exclusions are a hard filter (preScore gives them -1).
    const excluded = candidates.filter((c) => c.score < 0).length;
    candidates = candidates.filter((c) => c.score >= 0);
    // Best fit first; with equal scores, the ones with more ways to reach them.
    const reach = (c: Company) => (c.website ? 1 : 0) + (c.email ? 1 : 0) + (c.phone ? 1 : 0);
    candidates.sort((a, b) => b.score - a.score || reach(b.company) - reach(a.company) || a.company.name.localeCompare(b.company.name));
    candidates = candidates.slice(0, p.max);
    return {
      output: { candidates, searches: n, notices: [...new Set(notices)].slice(0, 3) },
      summary:
        `Found ${plural(candidates.length, "business", "businesses")}${p.onlyNew ? " not already in your leads" : ""} in ${plural(n, "search", "searches")}.` +
        (skipped ? ` Left out ${plural(skipped, "chain branch or public body", "chain branches and public bodies")}.` : "") +
        (excluded ? ` Left out ${plural(excluded, "business", "businesses")} your business profile excludes.` : ""),
    };
  },
});

// ---------------------------------------------------------------------------
// leads.save: keep the best fits as a list
// ---------------------------------------------------------------------------

export type SaveOutput = CompaniesOutput & { listId: string | null; listName: string; added: number };

export const save = defineAction({
  key: "leads.save",
  title: "Keep the best fits and save them as a list",
  params: z.object({ from: line(40, "find"), keep: count(1, LIMITS.keep, 50), listName: line(LIMITS.name, "Prospects") }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write, text: `Keep the ${p.keep} best fits as list “${p.listName}”` }),
  async run(p, ctx) {
    const { candidates } = outputOf<FindOutput>(ctx, p.from);
    const kept = candidates.slice(0, p.keep);
    if (!kept.length) return { output: { companyIds: [], listId: null, listName: p.listName, added: 0 } as SaveOutput, summary: "Nothing to keep: the searches found no businesses." };
    ctx.progress(`saving ${kept.length} companies`, 20);
    const saved = await ctx.services.leads.addCompanies(kept.map((c) => c.company));
    let created = 0;
    for (const [i, s] of saved.entries()) {
      if (!s?.created) continue;
      created++;
      await ctx.record({ kind: "company", ref: s.id, label: kept[i]!.company.name, link: `leads/companies/${s.id}` });
    }
    const ids = [...new Set(saved.flatMap((s) => (s ? [s.id] : [])))];
    const list = await ctx.services.leads.list(p.listName);
    if (list.created) await ctx.record({ kind: "list", ref: list.id, label: p.listName, link: `leads/companies?list=${list.id}` });
    const added = await ctx.services.leads.addToList(list.id, ids);
    if (!list.created) for (const id of added) await ctx.record({ kind: "list_member", ref: `${list.id}:${id}`, label: `Added to “${p.listName}”` });
    return {
      output: { companyIds: ids, listId: list.id, listName: p.listName, added: created },
      summary: `Saved ${plural(ids.length, "company", "companies")} as “${p.listName}” (${created} new to your leads).`,
    };
  },
});

// ---------------------------------------------------------------------------
// leads.enrich
// ---------------------------------------------------------------------------

export const enrich = defineAction({
  key: "leads.enrich",
  title: "Enrich companies (website, people, emails) and re-score them",
  params: z.object({
    from: line(40, "save"),
    top: count(0, LIMITS.enrich, 50),
    /** Only companies not enriched yet that have a website (imports). */
    onlyMissing: flag(false),
  }),
  estimate: (p) => ({
    credits: 0,
    aiCredits: 0,
    seconds: Math.ceil(p.top / SECONDS.enrichParallel) * SECONDS.enrichEach,
    text: p.top ? (p.onlyMissing ? `Enrich up to ${p.top} companies that are missing details` : `Enrich the top ${p.top}`) : "Skip enrichment",
    counts: { companies: p.top },
  }),
  async run(p, ctx) {
    const { companyIds } = outputOf<CompaniesOutput>(ctx, p.from);
    if (!p.top || !companyIds.length) return { output: { companyIds }, summary: "No companies to enrich." };
    let pick = companyIds;
    if (p.onlyMissing) {
      const rows = await ctx.services.leads.companies(companyIds);
      const want = new Set(rows.filter((c) => !c.enriched && (c.website || c.domain)).map((c) => c.id));
      pick = companyIds.filter((id) => want.has(id));
    }
    pick = pick.slice(0, p.top);
    if (!pick.length) return { output: { companyIds }, summary: "Every company already has its details." };
    const r = await ctx.services.leads.enrich(pick, (done, total) => ctx.progress(`${done} of ${total} done`, (done / Math.max(1, total)) * 90));
    ctx.progress("re-scoring", 95);
    await ctx.services.leads.rescore(pick);
    // Rank again by fit x intent with the new fit scores (buying signals count, see
    // @climbos/leads/intent), keeping companies that weren't enriched in their place after.
    const rows = await ctx.services.leads.companies(companyIds);
    const score = new Map(rows.map((c) => [c.id, c.fitScore === null && (c.intentScore ?? null) === null ? -1 : priorityScore((c.intentScore ?? null) === null ? null : c.intentScore! / 100, c.fitScore)]));
    const ranked = [...companyIds].sort((a, b) => (score.get(b) ?? -1) - (score.get(a) ?? -1));
    return {
      output: { companyIds: ranked },
      summary: `Enriched ${plural(r.done, "company", "companies")}${r.failed ? `; ${r.failed} couldn't be read` : ""}${r.skipped ? `; ${r.skipped} left for later` : ""}.`,
    };
  },
});

// ---------------------------------------------------------------------------
// leads.pipeline: add the top companies to the pipeline board
// ---------------------------------------------------------------------------

export type PipelineOutput = CompaniesOutput & { dealIds: string[] };

export const pipeline = defineAction({
  key: "leads.pipeline",
  title: "Add the top companies to the pipeline board",
  params: z.object({ from: line(40, "enrich"), top: count(0, LIMITS.pipeline, 20) }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write, text: p.top ? `Add the top ${p.top} to the pipeline` : "Don't add anything to the pipeline" }),
  async run(p, ctx) {
    const { companyIds } = outputOf<CompaniesOutput>(ctx, p.from);
    if (!p.top || !companyIds.length) return { output: { companyIds: [], dealIds: [] }, summary: "Nothing added to the pipeline." };
    const open = await ctx.services.pipeline.openDeals(companyIds);
    const rows = await ctx.services.leads.companies(companyIds);
    const byId = new Map(rows.map((c) => [c.id, c]));
    const pick = companyIds.filter((id) => !open.has(id) && byId.has(id)).slice(0, p.top);
    const deals = pick.length ? await ctx.services.pipeline.createDeals(pick.map((id) => ({ companyId: id, title: byId.get(id)!.name }))) : [];
    for (const d of deals) await ctx.record({ kind: "deal", ref: d.id, label: d.title, link: `leads/pipeline/${d.id}` });
    const already = companyIds.slice(0, p.top).filter((id) => open.has(id)).length;
    return {
      output: { companyIds: deals.map((d) => d.companyId), dealIds: deals.map((d) => d.id) },
      summary: `Added ${plural(deals.length, "company", "companies")} to the pipeline${already ? ` (${already} were already on it)` : ""}.`,
    };
  },
});

// ---------------------------------------------------------------------------
// leads.import: a CSV the owner uploaded
// ---------------------------------------------------------------------------

export type ImportOutput = CompaniesOutput & { importId: string; contacts: { id: string; email: string | null; companyId: string | null }[] };

const fileValue = z.unknown().optional().transform((v): FileInputValue | null => {
  const f = (v ?? {}) as Partial<FileInputValue>;
  return isUuid(f.batchId) ? { batchId: f.batchId, filename: String(f.filename ?? "contacts.csv").slice(0, 200), rows: Math.max(0, Math.floor(Number(f.rows) || 0)), columns: (Array.isArray(f.columns) ? f.columns : []).map((c) => String(c).slice(0, 80)).slice(0, 60) } : null;
});

export const importCsv = defineAction({
  key: "leads.import",
  title: "Import the owner's CSV of contacts",
  params: z.object({ file: fileValue }),
  estimate: (p) => ({
    credits: 0,
    aiCredits: 0,
    seconds: 5 + Math.ceil((p.file?.rows ?? 0) / 500),
    text: p.file ? `Import ${plural(p.file.rows, "row", "rows")} from ${p.file.filename}` : "Import your contacts file",
  }),
  async run(p, ctx) {
    if (!p.file) throw new Error("Upload your contacts file first.");
    ctx.progress("checking each row, skipping duplicates and do-not-contact addresses", 30);
    const r = await ctx.services.leads.importBatch(p.file.batchId);
    for (const id of r.companyIds) await ctx.record({ kind: "company", ref: id, label: "Imported company", link: `leads/companies/${id}` });
    for (const c of r.contacts) await ctx.record({ kind: "contact", ref: c.id, label: c.email ?? "Imported person", link: `leads/contacts/${c.id}` });
    return {
      output: { importId: r.importId, companyIds: r.companyIds, contacts: r.contacts },
      summary: `Imported ${plural(r.added, "person", "people")}${r.skipped ? `; skipped ${r.skipped} rows` : ""}.`,
    };
  },
});

// ---------------------------------------------------------------------------
// leads.merge: fold sure duplicates into the older row
// ---------------------------------------------------------------------------

export const merge = defineAction({
  key: "leads.merge",
  title: "Merge sure duplicates (same domain or email) into the older row",
  params: z.object({ from: line(40, "import") }),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write * 2, text: "Merge duplicates with the contacts you already have" }),
  async run(p, ctx) {
    const prev = outputOf<ImportOutput>(ctx, p.from);
    const merges = await ctx.services.leads.mergeDuplicates({ companyIds: prev.companyIds, contactIds: prev.contacts.map((c) => c.id) });
    const into = new Map<string, string>();
    for (const m of merges) {
      for (const id of m.merged) into.set(id, m.keep);
      await ctx.record({ kind: "merge", ref: m.keep, label: m.label, link: m.kind === "company" ? `leads/companies/${m.keep}` : `leads/contacts/${m.keep}`, reversible: false });
    }
    const follow = (id: string | null) => (id ? (into.get(id) ?? id) : null);
    const out: ImportOutput = {
      importId: prev.importId,
      companyIds: [...new Set(prev.companyIds.map((id) => follow(id)!))],
      contacts: [...new Map(prev.contacts.map((c) => [follow(c.id)!, { ...c, id: follow(c.id)!, companyId: follow(c.companyId) }])).values()],
    };
    return { output: out, summary: merges.length ? `Merged ${plural(merges.length, "duplicate", "duplicates")}.` : "No duplicates to merge." };
  },
});

// ---------------------------------------------------------------------------
// leads.tag: past customers, warm contacts, cold prospects
// ---------------------------------------------------------------------------

export type Relationship = "past_customer" | "warm" | "cold";
export const RELATIONSHIPS: readonly Relationship[] = ["past_customer", "warm", "cold"];
export const RELATIONSHIP_LISTS: Record<Relationship, string> = { past_customer: "Past customers", warm: "Warm contacts", cold: "Cold prospects" };

/** A value in the file's relationship column, read as one of the three. */
export function relationshipOf(value: string | null | undefined): Relationship | null {
  const v = (value ?? "").toLowerCase().trim();
  if (!v) return null;
  if (/\b(past|former|ex|previous|old)\b.*\b(customer|client)s?\b|\bcustomer\b|\bclient\b|\bbought\b|\bpurchased\b/.test(v)) return "past_customer";
  if (/\bcold\b|\bunknown\b|\bnever\b|\bstranger\b/.test(v)) return "cold";
  if (/\bwarm\b|\bhot\b|\blead\b|\bprospect\b|\bintro\b|\breferr|\bmet\b|\bfriend\b|\bcontact\b|\binterested\b/.test(v)) return "warm";
  return null;
}

/** Tags by email from the file, as single letters to keep the run small. */
const tagsByEmail = z.unknown().optional().transform((v) => {
  const out: Record<string, "p" | "w" | "c"> = {};
  if (!v || typeof v !== "object") return out;
  for (const [k, t] of Object.entries(v as Record<string, unknown>).slice(0, 5000)) {
    if (k.includes("@") && k.length <= 254 && (t === "p" || t === "w" || t === "c")) out[k.toLowerCase()] = t;
  }
  return out;
});
const LETTER: Record<"p" | "w" | "c", Relationship> = { p: "past_customer", w: "warm", c: "cold" };

export type TagOutput = CompaniesOutput & { byTag: Record<Relationship, string[]> };

export const tag = defineAction({
  key: "leads.tag",
  title: "Tag contacts as past customers, warm or cold (one list each)",
  params: z.object({
    from: line(40, "merge"),
    mode: oneOf(["column", "past_customer", "warm", "cold"] as const, "warm"),
    tags: tagsByEmail,
    /** Untagged rows when reading a column. */
    otherwise: oneOf(RELATIONSHIPS, "cold"),
  }),
  estimate: (p) => ({
    credits: 0,
    aiCredits: 0,
    seconds: SECONDS.write,
    text: p.mode === "column" ? "Tag past customers, warm contacts and cold prospects from your file, one list each" : `Tag everyone as ${RELATIONSHIP_LISTS[p.mode].toLowerCase()}`,
  }),
  async run(p, ctx) {
    const prev = outputOf<ImportOutput>(ctx, p.from);
    const byTag: Record<Relationship, string[]> = { past_customer: [], warm: [], cold: [] };
    for (const c of prev.contacts) {
      if (!c.companyId) continue;
      const t: Relationship = p.mode === "column" ? (c.email && p.tags[c.email.toLowerCase()] ? LETTER[p.tags[c.email.toLowerCase()]!] : p.otherwise) : p.mode;
      if (!byTag[t].includes(c.companyId)) byTag[t].push(c.companyId);
    }
    const parts: string[] = [];
    for (const t of RELATIONSHIPS) {
      if (!byTag[t].length) continue;
      const name = RELATIONSHIP_LISTS[t];
      const list = await ctx.services.leads.list(name);
      if (list.created) await ctx.record({ kind: "list", ref: list.id, label: name, link: `leads/companies?list=${list.id}` });
      const added = await ctx.services.leads.addToList(list.id, byTag[t]);
      if (!list.created) for (const id of added) await ctx.record({ kind: "list_member", ref: `${list.id}:${id}`, label: `Added to “${name}”` });
      parts.push(`${byTag[t].length} ${name.toLowerCase()}`);
    }
    return { output: { companyIds: byTag.warm, byTag }, summary: parts.length ? `Tagged ${parts.join(", ")}.` : "No one to tag." };
  },
});

// ---------------------------------------------------------------------------
// leads.pick: companies the owner chose while planning
// ---------------------------------------------------------------------------

export const pick = defineAction({
  key: "leads.pick",
  title: "Start from companies the owner picked while planning",
  params: z.object({ companyIds: ids(LIMITS.keep), label: line(120, "") }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: 0, text: p.label || `Pick ${plural(p.companyIds.length, "company", "companies")}` }),
  run: async (p) => ({ output: { companyIds: p.companyIds }, summary: `Picked ${plural(p.companyIds.length, "company", "companies")}.` }),
});

export const leadsActions = [find, save, enrich, pipeline, importCsv, merge, tag, pick];
