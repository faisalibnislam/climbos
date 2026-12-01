// Company profiles and job-post needs on the worker (feat/ai-profiles;
// docs/intelligence-reference.md section 12).
//
//   runCompanyProfile  the company_profile job: read the site's profile pages,
//                      build the profile (rules, then the Mac's local models),
//                      save it on the company and as the public fact
//                      site_profile, and re-score the company's fit.
//   queueProfile       enrichment's hook: queue a profile run when it's stale.
//   prepareJobNeeds /
//   writeJobNeeds      the job watches' hook: each post's needs (reused when the
//                      public fact job_needs for that post is fresh), stored as
//                      facts, aggregated into hiring-need signals.
//
// The local models come from setProfileModels(): the Mac engine registers its
// models service (apps/mac/src/engine/models/service.ts profileModels and
// needsModels); servers have none and run the rules only. When the AI router
// (branch feat/local-ai) lands, register a provider built on it instead.

import {
  buildCompanyProfile,
  Cancelled,
  extractJobNeeds,
  needSignals,
  PROFILE_VERSION,
  profileFresh,
  readProfilePages,
  ruleNeeds,
  dedupePosts,
  type BuildProfileOptions,
  type CompanyProfile,
  type JobNeeds,
  type JobPostInput,
  type NeedsOptions,
  type TextModels,
} from "@climbos/leads/profile";
import { scoreStoredCompany, type BoardPosting, type HiringSummary, type Job, type StoredCompany } from "@climbos/leads";
import type { SignalKind } from "@climbos/leads/intent";
import { readLookalike } from "@climbos/leads/topics";
import type { Database, Queryable } from "./db";
import { factsFor, recordFactQuietly, type Fact } from "./facts";
import { insertSignals } from "./intent";
import { LOOKALIKE_SQL, loadProfile } from "./tasks/rescore";

export const PROFILE_MAX_AGE_DAYS = 30;
export const NEEDS_MAX_AGE_DAYS = 7;

// ---------------------------------------------------------------- models

export type ProfileModelProvider = {
  /** The models for a profile and which steps are on, or null when off, paused or not installed. */
  profile(): Promise<{ models: TextModels; steps: NonNullable<BuildProfileOptions["steps"]> } | null>;
  /** The models for job-post needs, or null. */
  needs(): Promise<{ models: TextModels; steps: NonNullable<NeedsOptions["steps"]> } | null>;
  /** Runs model work in the Mac's background slots (one or two companies at a time, one on battery). */
  slot?<T>(run: () => Promise<T>): Promise<T>;
};

let provider: ProfileModelProvider | null = null;

/** Set by the Mac engine at start (engine/main.ts); null turns the models off (rules only). */
export function setProfileModels(p: ProfileModelProvider | null): void {
  provider = p;
}

export function profileModels(): ProfileModelProvider | null {
  return provider;
}

// ---------------------------------------------------------------- cancelling

/** A check for "Cancel" on a job request (job_requests.cancel_requested_at), read at most every 2 seconds. */
export function cancelWatcher(db: Database, requestId: string, ws: string, signal?: AbortSignal): { signal: AbortSignal; check: () => Promise<boolean>; stop: () => void } {
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  signal?.addEventListener("abort", onAbort);
  let last = 0;
  const check = async () => {
    if (ac.signal.aborted) return true;
    if (Date.now() - last < 2000) return false;
    last = Date.now();
    try {
      const r = await db.asService((q) => q.query<{ c: string | null }>("select cancel_requested_at::text as c from public.job_requests where id = $1 and workspace_id = $2", [requestId, ws]));
      if (r.rows[0]?.c) ac.abort();
    } catch {
      // No column yet (an older database): only the worker's own stop signal counts.
    }
    return ac.signal.aborted;
  };
  const timer = setInterval(() => void check(), 2000);
  return { signal: ac.signal, check, stop: () => (clearInterval(timer), signal?.removeEventListener("abort", onAbort)) };
}

// ---------------------------------------------------------------- profiles

type CompanyRow = { id: string; name: string; website: string | null; domain: string | null; profile: CompanyProfile | null; profile_at: string | null };

/** The subject a company's public facts are filed under: its domain, else its website. */
const subjectOf = (c: { domain: string | null; website: string | null }) => c.domain ?? c.website ?? null;

/** Companies one background profile run takes (its payload stays far under job_requests' 8 KB). */
export const PROFILE_BATCH = 100;

/**
 * Queues a profile run for a company unless its profile is fresh or it is already waiting. Background runs
 * are batched: the company joins the workspace's waiting background run (up to PROFILE_BATCH companies), so a
 * bulk enrichment of 500 companies makes five requests, not 500, and leaves the hourly job allowance to people.
 * Returns the request id, or null when nothing was queued. Enrichment and the weekly watch call it.
 */
export async function queueProfile(q: Queryable, ws: string, companyId: string, opts: { force?: boolean; now?: Date } = {}): Promise<string | null> {
  const c = (await q.query<{ profile: CompanyProfile | null; website: string | null }>("select profile, website from public.companies where id = $1 and workspace_id = $2", [companyId, ws])).rows[0];
  if (!c?.website) return null;
  if (!opts.force && profileFresh(c.profile, opts.now ?? new Date(), PROFILE_MAX_AGE_DAYS)) return null;
  const waiting = await q.query(
    `select 1 from public.job_requests where workspace_id = $1 and kind = 'company_profile' and status in ('queued', 'running')
       and (payload ->> 'company_id' = $2 or coalesce(payload -> 'company_ids', '[]'::jsonb) ? $2) limit 1`,
    [ws, companyId],
  );
  if (waiting.rows.length) return null;
  const joined = await q.query<{ id: string }>(
    `update public.job_requests set payload = jsonb_set(payload, '{company_ids}', payload -> 'company_ids' || to_jsonb($2::text)), updated_at = now()
     where id = (select id from public.job_requests where workspace_id = $1 and kind = 'company_profile' and status = 'queued' and requested_by is null
                   and jsonb_typeof(payload -> 'company_ids') = 'array' and jsonb_array_length(payload -> 'company_ids') < $3
                 order by created_at desc limit 1 for update skip locked)
     returning id`,
    [ws, companyId, PROFILE_BATCH],
  );
  if (joined.rows[0]) return joined.rows[0].id;
  const r = await q.query<{ id: string }>("insert into public.job_requests (workspace_id, kind, payload, requested_by) values ($1, 'company_profile', $2::jsonb, null) returning id", [
    ws,
    JSON.stringify({ company_ids: [companyId], trigger: "background" }),
  ]);
  const id = r.rows[0]!.id;
  await q.query("select public.dispatch_job_request($1)", [id]);
  return id;
}

export type ProfileRunResult = { skipped?: "fresh" | "shared"; fields: number; held: number; pages: number; ms: number; tier: string; message: string };

const fieldCount = (p: CompanyProfile) => Object.keys(p.fields).length;

/** One company's profile, end to end. Throws Cancelled when cancelled; nothing is written then. */
export async function runCompanyProfile(
  db: Database,
  ws: string,
  companyId: string,
  opts: { force?: boolean; signal?: AbortSignal; onProgress?: (u: { stage: string; detail?: string; percent?: number }) => void; now?: () => Date; fetch?: typeof fetch } = {},
): Promise<ProfileRunResult> {
  const now = opts.now ?? (() => new Date());
  const t0 = Date.now();
  const c = await db.asService(
    async (q) => (await q.query<CompanyRow>("select id, name, website, domain, profile, profile_at::text from public.companies where id = $1 and workspace_id = $2", [companyId, ws])).rows[0],
  );
  if (!c) throw new Error("That company isn't in this workspace.");
  if (!c.website) throw new Error("Add the company's website first.");
  if (!opts.force && profileFresh(c.profile, now(), PROFILE_MAX_AGE_DAYS)) {
    return { skipped: "fresh", fields: fieldCount(c.profile!), held: c.profile!.held.length, pages: c.profile!.pages.length, ms: 0, tier: c.profile!.tier, message: "The profile is up to date." };
  }
  // Another workspace (or Mac) may have read this site lately: the public fact is reused.
  const subject = subjectOf(c);
  if (!opts.force && subject) {
    const shared = await db.asService(async (q) => (await factsFor(q, subject, ["site_profile"]).catch(() => [] as Fact[])).find((f) => !f.stale && f.fact_key === ""));
    const p = shared?.value as CompanyProfile | undefined;
    if (p && profileFresh(p, now(), PROFILE_MAX_AGE_DAYS)) {
      await db.asService((q) => saveProfile(q, ws, c, p, { fact: false }));
      return { skipped: "shared", fields: fieldCount(p), held: p.held.length, pages: p.pages.length, ms: Date.now() - t0, tier: p.tier, message: "Used the profile climbOS read recently." };
    }
  }
  opts.onProgress?.({ stage: "Reading their website", detail: "home page", percent: 5 });
  const read = await readProfilePages(c.website, {
    signal: opts.signal,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    onPage: (i) => opts.onProgress?.({ stage: "Reading their website", detail: `page ${i.done + 1} of ${i.total + 1}`, percent: 5 + 40 * (i.done / Math.max(1, i.total)) }),
  });
  if (opts.signal?.aborted) throw new Cancelled();
  if (!read.pages.length) {
    const why = read.unreachable === "robots" ? "Their robots.txt asks climbOS not to read the site." : read.unreachable === "blocked" ? "Their website turned climbOS away." : "Their website didn't answer.";
    throw new Error(why);
  }
  const m = provider ? await provider.profile().catch(() => null) : null;
  const build = () =>
    buildCompanyProfile(read, {
      models: m?.models ?? null,
      ...(m ? { steps: m.steps } : {}),
      name: c.name,
      signal: opts.signal,
      now: now(),
      onStep: (stage) => opts.onProgress?.({ stage, percent: 60 }),
    });
  const profile = m && provider?.slot ? await provider.slot(build) : await build();
  if (opts.signal?.aborted) throw new Cancelled();
  opts.onProgress?.({ stage: "Saving the profile", percent: 92 });
  await db.asService((q) => saveProfile(q, ws, c, profile, { fact: true }));
  const n = fieldCount(profile);
  return {
    fields: n,
    held: profile.held.length,
    pages: read.pages.length,
    ms: Date.now() - t0,
    tier: profile.tier,
    message: `${n} profile field${n === 1 ? "" : "s"} from ${read.pages.length} page${read.pages.length === 1 ? "" : "s"}${profile.held.length ? `; ${profile.held.length} held back below the quality bar` : ""}.`,
  };
}

/** Saves a profile on the company (and as the public fact), then re-scores the company's fit with it. */
export async function saveProfile(q: Queryable, ws: string, c: Pick<CompanyRow, "id" | "domain" | "website">, profile: CompanyProfile, opts: { fact: boolean }): Promise<void> {
  await q.query("update public.companies set profile = $3::jsonb, profile_at = $4, updated_at = now() where id = $1 and workspace_id = $2", [c.id, ws, JSON.stringify(profile), profile.at]);
  const subject = subjectOf(c);
  if (opts.fact && subject) {
    const inferred = Object.values(profile.fields).some((f) => f && !f.stated);
    await recordFactQuietly(q, { subject, kind: "site_profile", value: profile, source: "website", evidenceUrl: profile.url, observedAt: profile.at, confidence: 0.8, verification: inferred ? "inferred" : "verified" });
  }
  await rescoreOne(q, ws, c.id);
}

/** The company's fit score again, now with its profile (the same rules as rescore_companies). */
export async function rescoreOne(q: Queryable, ws: string, companyId: string): Promise<void> {
  const targets = await loadProfile(q, ws);
  const row = (
    await q.query<Record<string, unknown>>(
      `select c.id, c.category, c.city, c.country, c.address, c.website, c.email, c.phone, c.tech, c.facts, c.hiring, c.profile,
         coalesce((select jsonb_agg(jsonb_build_object('email_status', p.email_status))
                   from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id), '[]') as contacts,
         ${LOOKALIKE_SQL}
       from public.companies c where c.id = $1 and c.workspace_id = $2`,
      [companyId, ws],
    )
  ).rows[0];
  if (!row) return;
  const s = scoreStoredCompany({ ...(row as unknown as StoredCompany), lookalike: readLookalike(row.lookalike_row) }, targets);
  await q.query("update public.companies set fit_score = $3, score_reasons = $4::jsonb, scored_at = now() where id = $1 and workspace_id = $2", [companyId, ws, s.score, JSON.stringify(s.reasons)]);
}

// ---------------------------------------------------------------- job-post needs

export type NeedsTarget = { workspace_id: string; company_id: string; website: string | null; domain: string | null; name?: string | null };

/** The fact key for a post (fact keys are at most 200 characters). */
const factKey = (key: string) => key.slice(0, 200);

/**
 * Each post's needs: a post whose job_needs fact is fresh (same post, read within 7 days) is reused without
 * reading it again; the rest go through the rules and the Mac's models. Run outside a transaction (models
 * take seconds). Stops early, keeping what it finished, when `signal` aborts.
 */
export async function prepareJobNeeds(db: Database, t: NeedsTarget, posts: readonly JobPostInput[], opts: { signal?: AbortSignal; now?: Date } = {}): Promise<{ needs: JobNeeds[]; reused: number; read: number }> {
  const unique = dedupePosts(posts);
  if (!unique.length) return { needs: [], reused: 0, read: 0 };
  const subject = subjectOf(t);
  const known = new Map<string, JobNeeds>();
  if (subject) {
    const facts = await db.asService((q) => factsFor(q, subject, ["job_needs"])).catch(() => [] as Fact[]);
    const now = (opts.now ?? new Date()).getTime();
    for (const f of facts) {
      const at = Date.parse(String(f.observed_at ?? ""));
      if (Number.isFinite(at) && now - at < NEEDS_MAX_AGE_DAYS * 86_400_000) known.set(f.fact_key, f.value as JobNeeds);
    }
  }
  const fresh: JobNeeds[] = [];
  const todo: typeof unique = [];
  for (const p of unique) {
    const k = known.get(factKey(p.key));
    if (k) fresh.push({ ...k, sources: [...new Set([...k.sources, ...p.sources])] });
    else todo.push(p);
  }
  let read: JobNeeds[] = [];
  if (todo.length) {
    const m = provider ? await provider.needs().catch(() => null) : null;
    const run = () => extractJobNeeds(todo, { models: m?.models ?? null, ...(m ? { steps: m.steps } : {}), signal: opts.signal, employer: t.name ?? null });
    read = m && provider?.slot ? await provider.slot(run) : await run();
  }
  return { needs: [...fresh, ...read], reused: fresh.length, read: read.length };
}

/** A careers board's roles as posts: each with its own page when the feed gives one, else the board's. */
export function jobPosts(jobs: readonly Job[], board: Pick<HiringSummary, "provider" | "board_url">): JobPostInput[] {
  return jobs.map((j) => ({ title: j.title, department: j.department, location: j.location, text: j.text ?? null, url: j.url ?? board.board_url, source: board.provider }));
}

/** Job-board postings (Remote OK, USAJOBS) as posts: title, tags and place only (the boards give no text). */
export function boardPosts(postings: readonly BoardPosting[]): JobPostInput[] {
  return postings.map((p) => ({ title: p.title, location: p.location, url: p.url, source: p.board, tags: p.tags ?? [], posted: p.posted }));
}

/** Rules only, no reads (for callers already inside a transaction). */
export function ruleJobNeeds(posts: readonly JobPostInput[], employer?: string | null): JobNeeds[] {
  return dedupePosts(posts).map((p) => ruleNeeds(p, employer));
}

/** Stores each post's needs as a public fact and adds the company's hiring-need signals (each once). Returns the signals added. */
export async function writeJobNeeds(q: Queryable, t: NeedsTarget, needs: readonly JobNeeds[], opts: { off?: ReadonlySet<SignalKind>; at?: string } = {}) {
  if (!needs.length) return [];
  const at = opts.at ?? new Date().toISOString();
  const subject = subjectOf(t);
  if (subject) {
    for (const n of needs) {
      await recordFactQuietly(q, { subject, kind: "job_needs", key: factKey(n.key), value: n, source: n.sources[0] ?? "job_post", evidenceUrl: n.url, observedAt: at, confidence: 0.7, verification: "inferred" });
    }
  }
  return insertSignals(q, { workspaceId: t.workspace_id, companyId: t.company_id }, needSignals(needs, { at }), opts.off);
}
