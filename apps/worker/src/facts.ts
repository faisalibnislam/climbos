// The public facts store (docs/local-compute-plan.md, "1. Public facts store";
// migration 20261210100000_public_facts.sql): company-level facts kept once
// per subject (a normalised domain or a registry id) and reused by every
// workspace until they're stale. No workspace id and no personal data.
//
// Write: recordFact() stores a value only when its content hash changed (so
// sync carries a fact once per change); FactTouches batches the "checked
// again, nothing changed" stamps. Read: factsFor() and freshFact(); and
// factOrFetch(), the cache check a producer runs before any fetch (and before
// any paid call), so a second workspace reuses a fact without fetching again.
//
// Plain SQL through a Queryable, so both runtimes (the Node engine and the
// background window, docs/mac-architecture-plan.md stage 5) use it as is.

import type { DetectedTool } from "@climbos/leads/tools";
import type { Queryable } from "./db";

export const FACT_KINDS = [
  "tech",
  "versions",
  "dns",
  "tls",
  "infrastructure",
  "site_meta",
  "registry",
  "financials",
  "jobs",
  "news",
  "tenders",
  "mentions",
  "crux",
  "subdomains",
  "robots",
  "seo_metrics",
  "firmographics",
  // feat/ai-profiles (20261216100000_ai_profiles.sql): the company profile from its website, each job post's needs.
  "site_profile",
  "job_needs",
] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export type Verification = "verified" | "reported" | "estimated" | "inferred" | "unverified";

export type FactInput = {
  /** A domain or URL ("https://www.Example.com/about" → "example.com"), "scheme:ID" for a registry id, or "url:…" for a feed. */
  subject: string;
  kind: FactKind;
  value: unknown;
  /** Who said so ("website", "webappanalyzer", "gleif", "companies_house", "dataforseo"…). */
  source: string;
  evidenceUrl?: string | null;
  observedAt?: Date | string;
  confidence?: number | null;
  verification?: Verification;
  /** Several facts of one kind per subject (a news item's URL); "" when there is one. */
  key?: string;
};

export type RecordOutcome = "new" | "changed" | "same" | "older" | "skipped";

export type Fact = {
  subject: string;
  kind: FactKind;
  fact_key: string;
  value: unknown;
  content_hash: string;
  source: string;
  evidence_url: string | null;
  observed_at: string;
  last_checked: string;
  confidence: number | null;
  verification: Verification;
  stale: boolean;
};

/** The normalised subject, or null when it isn't one (the database's rule, public.fact_subject). */
export async function factSubject(q: Queryable, raw: string | null | undefined): Promise<string | null> {
  if (!raw) return null;
  return (await q.query<{ s: string | null }>("select public.fact_subject($1) as s", [raw])).rows[0]?.s ?? null;
}

const evidence = (url: string | null | undefined) => (url && /^https?:\/\//.test(url) ? url.slice(0, 2000) : null);

/** Upsert-if-changed. 'skipped' when the subject isn't one. Needs the service role. */
export async function recordFact(q: Queryable, f: FactInput): Promise<RecordOutcome> {
  const r = await q.query<{ outcome: RecordOutcome | null }>(
    `select case when public.fact_subject($1) is null then 'skipped'
            else public.fact_record($1, $2, $3::jsonb, $4, $5, coalesce($6::timestamptz, now()), $7::real, $8, $9) end as outcome`,
    [
      f.subject,
      f.kind,
      JSON.stringify(f.value ?? null),
      f.source,
      evidence(f.evidenceUrl),
      f.observedAt ? new Date(f.observedAt).toISOString() : null,
      f.confidence ?? null,
      f.verification ?? "verified",
      f.key ?? "",
    ],
  );
  return r.rows[0]?.outcome ?? "skipped";
}

/**
 * recordFact inside a producer's own transaction, without risking it: any error (a value too big,
 * a database without the store yet) is rolled back to a savepoint and reported as 'skipped', so the
 * producer's own writes still land. For transactions only (the worker's asService always is one).
 */
export async function recordFactQuietly(q: Queryable, f: FactInput): Promise<RecordOutcome> {
  await q.query("savepoint climbos_fact");
  try {
    const out = await recordFact(q, f);
    await q.query("release savepoint climbos_fact");
    return out;
  } catch {
    await q.query("rollback to savepoint climbos_fact");
    await q.query("release savepoint climbos_fact");
    return "skipped";
  }
}

export type Touch = { subject: string; kind: FactKind; outcome?: "ok" | "not_found" | "failed" | "blocked" };

/** One batched last-checked touch; returns the stamps written (most re-checks write none). */
export async function touchFacts(q: Queryable, items: readonly Touch[], at?: Date): Promise<number> {
  if (!items.length) return 0;
  const r = await q.query<{ n: number }>("select public.fact_touch($1::text[], $2::text[], $3::text[], coalesce($4::timestamptz, now())) as n", [
    items.map((t) => t.subject),
    items.map((t) => t.kind),
    items.map((t) => t.outcome ?? "ok"),
    at ? at.toISOString() : null,
  ]);
  return r.rows[0]?.n ?? 0;
}

/**
 * Collects touches and writes them in batches of `size` (one statement each). A producer adds a
 * touch per subject it re-checked and flushes once at the end.
 */
export class FactTouches {
  private pending: Touch[] = [];
  written = 0;

  constructor(
    private readonly write: (items: Touch[]) => Promise<number>,
    private readonly size = 500,
  ) {}

  async add(t: Touch): Promise<void> {
    this.pending.push(t);
    if (this.pending.length >= this.size) await this.flush();
  }

  async flush(): Promise<number> {
    if (!this.pending.length) return 0;
    const batch = this.pending;
    this.pending = [];
    const n = await this.write(batch);
    this.written += n;
    return n;
  }
}

/** Every current fact about a subject (optionally only some kinds), with its last check and staleness. */
export async function factsFor(q: Queryable, subject: string, kinds?: readonly FactKind[]): Promise<Fact[]> {
  return (await q.query<Fact>("select * from public.facts_for($1, $2::text[])", [subject, kinds ? [...kinds] : null])).rows;
}

/** The fact when it's there and not stale, else null. */
export async function freshFact(q: Queryable, subject: string, kind: FactKind, key = ""): Promise<Fact | null> {
  const f = (await factsFor(q, subject, [kind])).find((x) => x.fact_key === key);
  return f && !f.stale ? f : null;
}

/** Which of `subjects` need fetching for `kind` (never checked, or stale). On-demand-only kinds answer none unless `onDemand`. */
export async function factsDue(q: Queryable, kind: FactKind, subjects: readonly string[], opts: { onDemand?: boolean } = {}): Promise<string[]> {
  if (!subjects.length) return [];
  return (await q.query<{ subject: string }>("select subject from public.fact_due($1, $2::text[], $3)", [kind, [...subjects], opts.onDemand ?? false])).rows.map((r) => r.subject);
}

export type Fetched = Omit<FactInput, "subject" | "kind"> | null;

/**
 * The cache check before a fetch: a fresh fact is reused (any workspace, any Mac, once synced);
 * otherwise `fetch` runs and its value is stored (null: checked, nothing found). `run` is the
 * database access (the service role), called once to read and once to write.
 */
export async function factOrFetch(
  run: <T>(fn: (q: Queryable) => Promise<T>) => Promise<T>,
  subject: string,
  kind: FactKind,
  fetch: () => Promise<Fetched>,
  opts: { key?: string } = {},
): Promise<{ fact: Fact | null; fetched: boolean }> {
  const key = opts.key ?? "";
  const cached = await run((q) => freshFact(q, subject, kind, key));
  if (cached) return { fact: cached, fetched: false };
  const got = await fetch();
  const fact = await run(async (q) => {
    if (!got) {
      await touchFacts(q, [{ subject, kind, outcome: "not_found" }]);
      return null;
    }
    await recordFact(q, { ...got, subject, kind, key });
    return (await factsFor(q, subject, [kind])).find((x) => x.fact_key === key) ?? null;
  });
  return { fact, fetched: true };
}

// ---------------------------------------------------------------------------------------------
// Producers (phase 1: tech detection only; the others move in phase 2)

/**
 * The tech fact's value: the tools a site's home page shows, sorted, without per-scan evidence
 * strings (script URLs carry cache-busting query strings and would change the hash every scan).
 */
export function techFactValue(tools: readonly DetectedTool[]): { tools: { name: string; group: string; category: string | null; vendor: string | null }[] } {
  const seen = new Map<string, { name: string; group: string; category: string | null; vendor: string | null }>();
  for (const t of tools) {
    const k = t.name.toLowerCase();
    if (!seen.has(k)) seen.set(k, { name: t.name, group: t.group, category: t.category ?? null, vendor: t.vendor ?? null });
  }
  return { tools: [...seen.values()].sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0)) };
}

/** The tech scan's result as a public fact (alongside company_tools). Quiet: never breaks the producer. */
export function recordTechFact(q: Queryable, site: string | null | undefined, tools: readonly DetectedTool[], url: string | null): Promise<RecordOutcome> {
  if (!site) return Promise.resolve("skipped");
  const confidences = tools.map((t) => t.confidence).filter((c): c is number => typeof c === "number");
  return recordFactQuietly(q, {
    subject: site,
    kind: "tech",
    value: techFactValue(tools),
    source: "website",
    evidenceUrl: url,
    confidence: confidences.length ? Math.min(...confidences) : null,
    verification: "verified",
  });
}
