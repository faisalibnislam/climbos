import type { PGlite } from "@electric-sql/pglite";
import {
  checkEmail as defaultCheckEmail,
  findLinkedInProfile,
  nodeMxResolver,
  splitName,
  toDbStatus,
  type EmailCheck,
  type MxRecord,
  type ReacherVerdict,
  type WebSearch,
  type WebSearchService,
} from "@climbos/leads";
import { rows } from "./duck";
import { keysSql, type IndexName } from "./keys";
import { personKey, type ChangeInput, type DirectoryModel } from "./merged";
import { short, left } from "./import";

// The Mac app's directory_enrich job (docs/Plan.md 10.11, 10.17): the same
// directory_jobs row and payload as the web worker's (max_people,
// linkedin_budget, recheck, dataset_id), but it works on the merged Parquet
// records and runs the waterfall, stopping for each field as soon as it is
// found:
//   1. Already known? Every key the person has (phone, social profiles,
//      name + company, name + postcode) is looked up in the key indexes; other
//      records of the same person fill missing fields.
//   2. Free: email syntax, mail servers and throwaway domains (local checks).
//   3. Paid, only what is still missing: a mailbox check (Reacher) and a web
//      search for the LinkedIn profile, within the budget staff set.
// Every finding is written back automatically as a change row (source, date,
// confidence; earlier values stay in the history) and folded into the merged
// records, from where it reaches linked workspace contacts. Progress goes to
// directory_jobs.progress about every 0.5 s, with what is slow.

type MxCache = Map<string, Promise<MxRecord[] | null | false>>;

export type LocalEnrichDeps = {
  db: PGlite;
  model: DirectoryModel;
  checkEmail?: (email: string, mxCache: MxCache) => Promise<EmailCheck>;
  reacher?: ((email: string) => Promise<ReacherVerdict>) | null;
  /** The mailbox checker from Admin › API keys (else REACHER_*), read when a run starts; used when `reacher` isn't given. */
  loadReacher?: () => Promise<((email: string) => Promise<ReacherVerdict>) | null>;
  /** The shared web-search service (packages/leads web-search.ts: one cache, one meter), read when a run starts. */
  searchService?: () => Promise<WebSearchService | null>;
  batchSize?: number;
  concurrency?: number;
  progressEveryMs?: number;
  timeBudgetMs?: number;
  /** Mailbox checks at once, across all domains (the verifier's own limit). */
  verifierConcurrency?: number;
  /** At least this long between two mailbox checks on the same mail domain (default 5 s). */
  domainGapMs?: number;
};

/**
 * Polite mailbox checks, like bulk_enrich: one at a time per mail domain with
 * a gap between them, a global limit, and backing off when a server says
 * "too many" (429, or a temporary 4xx SMTP refusal): the wait doubles for
 * that domain each time, up to three tries.
 */
export class PoliteQueue {
  private chains = new Map<string, Promise<unknown>>();
  private last = new Map<string, number>();
  private gapFor = new Map<string, number>();
  private running = 0;
  private waiting: (() => void)[] = [];
  waitedMs = 0;

  constructor(
    private gapMs: number,
    private concurrency: number,
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private async slot(): Promise<() => void> {
    if (this.running >= this.concurrency) await new Promise<void>((r) => this.waiting.push(r));
    this.running++;
    return () => {
      this.running--;
      this.waiting.shift()?.();
    };
  }

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(async () => {
      for (let attempt = 1; ; attempt++) {
        const gap = this.gapFor.get(key) ?? this.gapMs;
        const wait = Math.max(0, (this.last.get(key) ?? 0) + gap - Date.now());
        if (wait > 0) {
          this.waitedMs += wait;
          await this.sleep(wait);
        }
        const release = await this.slot();
        try {
          return await fn();
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (attempt < 3 && /\b(429|421|450|451|452)\b|too many|rate limit|try again later|temporar/i.test(msg)) {
            this.gapFor.set(key, Math.max(gap, this.gapMs, 1000) * 2);
            continue;
          }
          throw e;
        } finally {
          this.last.set(key, Date.now());
          release();
        }
      }
    });
    this.chains.set(key, next.catch(() => {}));
    return next as Promise<T>;
  }
}


export type LocalEnrichProgress = {
  processed: number;
  valid: number;
  risky: number;
  invalid: number;
  unverified: number;
  linkedin_found: number;
  searches_used: number;
  found_in_directory: number;
  findings: number;
  last_id: number;
  finished: boolean;
  stopped_early: boolean;
  note?: string;
  /** Where the note's keys are set up (Admin › API keys), when the note says something is missing. */
  setup_link?: string;
  stage: string;
  detail: string;
  percent: number;
  history: string[];
};

/** Admin › API keys, where the web search and Reacher keys are set on this Mac. */
export const SETUP_LINK = "/admin/keys";

/**
 * Why a run makes no LinkedIn lookups or mailbox checks, in plain words (null when it makes both). Shown in the job row
 * with a link to Admin › API keys, so "0 of 0 searches" says what to do.
 */
export function enrichSetupNote(o: { budget: number; search: boolean; reacher: boolean }): string | undefined {
  const parts: string[] = [];
  if (o.budget > 0 && !o.search) parts.push("No LinkedIn lookups: add a web search key (Serper, Brave Search or DataForSEO) in Admin › API keys.");
  else if (o.budget === 0) parts.push(o.search ? "No LinkedIn lookups: this run's search budget was 0." : "No LinkedIn lookups: this run's search budget was 0, and no web search key (Serper, Brave Search or DataForSEO) is set in Admin › API keys.");
  if (!o.reacher) parts.push("Mailbox checks are off: add the Reacher key in Admin › API keys; until then only the free checks (format, mail servers, throwaway domains) run.");
  return parts.length ? parts.join(" ") : undefined;
}

type Person = {
  id: number;
  email: string;
  linkedin_url: string | null;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  company_name: string | null;
  company_domain: string | null;
  phone: string | null;
  title: string | null;
  website: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
};

export const ENRICH_STAGES = ["Looking up the directory", "Checking emails", "Paid lookups", "Saving findings"] as const;

/** Fields another record of the same person can fill, and how sure each key makes us. */
const FILLABLE = ["phone", "linkedin_url", "title", "company_name", "company_domain", "website", "city", "state", "country"] as const;
const KEY_CONFIDENCE: Partial<Record<IndexName, number>> = { social: 0.95, phone: 0.9, name_company: 0.85, name_postcode: 0.8 };

const n0 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

export function makeLocalDirectoryEnrich(deps: LocalEnrichDeps) {
  const check = deps.checkEmail ?? ((email: string, mxCache: MxCache) => defaultCheckEmail(email, { resolveMx: nodeMxResolver, mxCache }));
  const fixedBatch = deps.batchSize ? Math.min(Math.max(deps.batchSize, 1), 5000) : null;
  const concurrency = Math.min(Math.max(deps.concurrency ?? 16, 1), 64);
  const every = deps.progressEveryMs ?? 500;
  const polite = () => new PoliteQueue(deps.domainGapMs ?? 5000, Math.min(Math.max(deps.verifierConcurrency ?? 4, 1), 32));
  const budgetMs = deps.timeBudgetMs ?? 6 * 3600_000;
  const db = deps.db;
  const model = deps.model;

  return async (payload: unknown, helpers: { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal }): Promise<void> => {
    const id = (payload as { directory_job_id?: unknown } | null)?.directory_job_id;
    if (typeof id !== "string" || !UUID.test(id)) return;
    const job = (
      await db.query<{ id: string; dataset_id: string | null; payload: Record<string, unknown>; progress: Record<string, unknown> }>(
        `update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_enrich' and status in ('queued', 'running') returning id, dataset_id, payload, progress`,
        [id],
      )
    ).rows[0];
    if (!job) return;
    const maxPeople = Math.min(Math.max(n0(job.payload.max_people) || 2000, 1), 250_000);
    const budget = Math.min(n0(job.payload.linkedin_budget), 10_000);
    const recheck = job.payload.recheck === true;
    const pr = job.progress ?? {};
    const p: LocalEnrichProgress = {
      processed: n0(pr.processed),
      valid: n0(pr.valid),
      risky: n0(pr.risky),
      invalid: n0(pr.invalid),
      unverified: n0(pr.unverified),
      linkedin_found: n0(pr.linkedin_found),
      searches_used: n0(pr.searches_used),
      found_in_directory: n0(pr.found_in_directory),
      findings: n0(pr.findings),
      last_id: n0(pr.last_id),
      finished: false,
      stopped_early: false,
      stage: ENRICH_STAGES[0],
      detail: "Starting",
      percent: 0,
      history: Array.isArray(pr.history) ? (pr.history as string[]).slice(-8) : [],
    };
    let stopped = false;
    // People checked in the batch under way (the bar moves inside a batch; p.processed moves when it is saved).
    let inBatch = 0;
    const t0 = Date.now();
    const slow = { directory: 0, mx: 0, reacher: 0, search: 0, saving: 0 };
    const stage = (i: number, detail: string) => {
      const name = ENRICH_STAGES[i]!;
      if (p.stage !== name && !p.history.includes(p.stage)) p.history.push(p.stage);
      p.stage = name;
      const done = p.processed + inBatch;
      const rate = done / Math.max(0.001, (Date.now() - t0) / 1000);
      const worst = Object.entries(slow).sort((a, b) => b[1] - a[1])[0]!;
      const total = Object.values(slow).reduce((a, b) => a + b, 0);
      const why =
        total > 2000 && worst[1] / total > 0.5
          ? { directory: "looking up the indexes is the slow part", mx: "waiting on mail servers is the slow part", reacher: "the mailbox checks (Reacher) are the slow part", search: "the web searches are the slow part", saving: "saving findings is the slow part" }[worst[0] as keyof typeof slow]
          : "";
      p.detail = [`${short(done)} of ${short(maxPeople)} people`, detail, rate > 0 && done > 0 ? `${short(Math.round(rate))}/s` : "", left(((maxPeople - done) / Math.max(rate, 0.001)) * 1000), why]
        .filter(Boolean)
        .join(" · ");
      p.percent = Math.min(99, Math.round((done / maxPeople) * 1000) / 10);
    };
    let lastWrite = Promise.resolve();
    const save = async () => {
      const r = await db.query<{ status: string }>("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", [job.id, JSON.stringify(p)]);
      if (r.rows[0]?.status !== "running") stopped = true;
    };
    const tick = setInterval(() => {
      lastWrite = lastWrite.then(save).catch(() => {});
    }, every);
    const timed = async <T>(k: keyof typeof slow, fn: () => Promise<T>): Promise<T> => {
      const t = Date.now();
      try {
        return await fn();
      } finally {
        slow[k] += Date.now() - t;
      }
    };

    try {
      let search: WebSearch | null = null;
      if (budget > 0) {
        const svc = deps.searchService ? await deps.searchService().catch(() => null) : null;
        if (svc?.available) search = svc.forPurpose("profile");
      }
      const reacher = deps.reacher ?? (deps.loadReacher ? await deps.loadReacher().catch(() => null) : null);
      // Why a run makes no paid checks, said in the job row with a link to set them up, instead of silent zeros.
      p.note = enrichSetupNote({ budget, search: !!search, reacher: !!reacher });
      p.setup_link = p.note ? SETUP_LINK : undefined;
      // People per batch: 500 when mailbox checks or searches pace it (a batch then takes minutes), else 5,000. Each
      // batch saves its findings as one change batch (one delta file), and the next run carries on after the last
      // finished one; small batches with only free checks made hundreds of files and most of the time went on saving.
      const batchSize = fixedBatch ?? (reacher || search ? 500 : 5000);
      const mxCache: MxCache = new Map();
      const queue = polite();
      const ds = job.dataset_id && UUID.test(job.dataset_id) ? job.dataset_id : null;
      while (p.processed < maxPeople) {
        if (stopped) return;
        if (helpers.abortSignal?.aborted) throw new Error("Paused while climbOS closes; it carries on at the next launch.");
        if (Date.now() - t0 > budgetMs) {
          p.stopped_early = true;
          break;
        }
        const limit = Math.min(batchSize, maxPeople - p.processed);
        const c = await model.connect();
        let people: Person[];
        const findings: ChangeInput[] = [];
        try {
          // ------------------------------------------------ 1. the directory itself
          stage(0, "Reading the next people");
          // The next people's ids first, from the few columns that choose them; then their full records, by id. One
          // statement picking whole records (extras, emails, provenance) read every column of the directory on every
          // thread to keep a batch: a Parquet row group of every column per thread, out of memory under a small cap.
          const visible = model.store.visibleSql();
          const next = await rows<{ id: number }>(
            c,
            `select id from ${visible}
             where id > ${p.last_id} and email is not null and not region_blocked and email_status <> 'invalid'
               ${ds ? `and list_contains(dataset_ids, '${ds}')` : ""}
               ${recheck ? "" : "and coalesce(split_part(coalesce(prov.email_status, case when email_status <> 'unverified' then src_tok end), '|', 1), '') not in ('email_check', 'reacher')"}
             order by id limit ${limit}`,
          );
          if (!next.length) {
            p.finished = true;
            break;
          }
          const ids = next.map((r) => Number(r.id));
          await c.run(
            `create or replace temp table e_batch as select * from ${visible}
             where id between ${ids[0]} and ${ids[ids.length - 1]} and id in (${ids.join(", ")})`,
          );
          people = await rows<Person>(c, "select * from e_batch order by id");
          stage(0, `Looking up ${people.length.toLocaleString("en-GB")} people by every key they have`);
          const known = await timed("directory", () => directoryFindings(c, model));
          const byId = new Map(people.map((x) => [x.id, x]));
          for (const f of known) {
            const person = byId.get(f.id)!;
            (person as Record<string, unknown>)[f.field] = f.value;
            findings.push({ record_key: personKey(person)!, person_id: person.id, kind: "finding", field: f.field, value: f.value, source: "directory", confidence: f.confidence, detail: { from_id: f.from, key: f.ix } });
          }
          p.found_in_directory += known.length;
        } finally {
          await c.run("drop table if exists e_batch").catch(() => {});
          c.closeSync();
        }
        if (p.finished) break;

        // ------------------------------------------------ 2 and 3. free checks, then paid ones
        stage(1, `Checking ${people.length.toLocaleString("en-GB")} email addresses`);
        if (mxCache.size > 50_000) mxCache.clear();
        inBatch = 0;
        const results = await mapLimit(people, concurrency, async (person) => {
          const ch = await timed("mx", () => check(person.email, mxCache));
          if (++inBatch % 250 === 0) stage(1, `Checking ${people.length.toLocaleString("en-GB")} email addresses`);
          let status = toDbStatus(ch.status);
          let source = "email_check";
          let verified = false;
          if (reacher && (ch.status === "valid" || ch.status === "unknown")) {
            stage(2, "Checking mailboxes");
            try {
              // One check at a time per mail server, with a gap (the first MX host, else the domain).
              const host = (ch.checks.mxHosts[0] ?? person.email.split("@")[1] ?? "").toLowerCase();
              status = toDbStatus((await timed("reacher", () => queue.run(host, () => reacher(person.email)))).status);
              source = "reacher";
              verified = status === "valid";
            } catch {
              // The free checks stand.
            }
          }
          const out: ChangeInput[] = [
            {
              record_key: personKey(person)!,
              person_id: person.id,
              kind: "finding",
              field: "email_status",
              value: status,
              source,
              verified,
              confidence: status === "valid" ? (verified ? 0.98 : 0.7) : status === "invalid" ? 0.95 : 0.5,
              detail: { reason: ch.reason.slice(0, 120), mx: ch.checks.mx, disposable: ch.checks.disposable, role: ch.checks.role },
            },
          ];
          let linkedin = false;
          if (search && !person.linkedin_url && status !== "invalid" && p.searches_used < budget && (person.company_name || person.company_domain)) {
            const name = person.full_name ? splitName(person.full_name) : null;
            const first = person.first_name ?? name?.first ?? null;
            const last = person.last_name ?? name?.last ?? null;
            const fullName = person.full_name ?? [first, last].filter(Boolean).join(" ");
            if (first && fullName) {
              p.searches_used++;
              stage(2, "Searching the web for LinkedIn profiles");
              try {
                const match = await timed("search", () => findLinkedInProfile({ fullName, first, last }, { name: person.company_name, domain: person.company_domain }, search!));
                if (match) {
                  linkedin = true;
                  out.push({ record_key: personKey(person)!, person_id: person.id, kind: "finding", field: "linkedin_url", value: match.url, source: "web_search", confidence: match.confidence });
                }
              } catch {
                // A failed search still counts against the budget.
              }
            }
          }
          return { status, linkedin, out };
        });

        // ------------------------------------------------ 4. write back
        stage(3, `Saving ${(findings.length + results.reduce((a, r) => a + r.out.length, 0)).toLocaleString("en-GB")} findings`);
        await timed("saving", async () => {
          const all = [...findings, ...results.flatMap((r) => r.out)];
          await model.addChanges(all);
          await model.applyPending();
          p.findings += all.length;
        });
        for (const r of results) {
          p[r.status]++;
          if (r.linkedin) p.linkedin_found++;
        }
        p.processed += people.length;
        inBatch = 0;
        p.last_id = people[people.length - 1]!.id;
        lastWrite = lastWrite.then(save).catch(() => {});
        await lastWrite;
      }
      clearInterval(tick);
      await lastWrite;
      if (stopped) return;
      if (!p.history.includes(p.stage)) p.history.push(p.stage);
      p.stage = "Done";
      p.percent = 100;
      p.detail = `${short(p.processed)} people checked · ${short(p.findings)} findings saved (${short(p.found_in_directory)} from other records, ${short(p.linkedin_found)} LinkedIn profiles)`;
      await db.query(
        `update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null, finished_at = now(), updated_at = now()
          where id = $1 and status = 'running'`,
        [job.id, JSON.stringify(p)],
      );
    } catch (e) {
      clearInterval(tick);
      await lastWrite;
      const message = e instanceof Error ? e.message : String(e);
      if (helpers.abortSignal?.aborted) {
        p.stage = "Paused";
        p.detail = `climbOS closed. It carries on after ${short(p.processed)} people when climbOS opens again.`;
        await db.query("update public.directory_jobs set status = 'queued', progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", [job.id, JSON.stringify(p)]);
        throw e;
      }
      const final = helpers.job.attempts >= helpers.job.max_attempts;
      await db.query(
        `update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb, finished_at = case when $2 = 'failed' then now() end, updated_at = now()
          where id = $1 and status = 'running'`,
        [job.id, final ? "failed" : "queued", message, JSON.stringify(p)],
      );
      if (!final) throw e;
    } finally {
      clearInterval(tick);
    }
  };
}

/**
 * Step 1 of the waterfall for the people in e_batch: other records sharing a
 * key with them (not the email: that would be the same record) fill the
 * fields they lack. A key shared by many records says little, so those are
 * skipped. The best key wins per field.
 */
export async function directoryFindings(c: import("./duck").DuckDBConnection, model: DirectoryModel): Promise<{ id: number; field: string; value: string; confidence: number; from: number; ix: string }[]> {
  if (!model.indexes.ready) return [];
  await c.run(`create or replace temp table e_keys as select * from ${keysSql("e_batch")} where ix in ('social', 'phone', 'name_company', 'name_postcode') and k is not null`);
  await c.run("create or replace temp table e_hits (id bigint, other bigint, ix varchar)");
  for (const ix of ["social", "phone", "name_company", "name_postcode"] as const) {
    await c.run(`create or replace temp table e_k as select k, id from e_keys where ix = '${ix}'`);
    const rel = await model.indexes.relationFor(c, ix, "e_k");
    if (!rel) continue;
    await c.run(`insert into e_hits
      with hits as (select i.k, i.id from ${rel} i semi join e_k q on q.k = i.k),
           few as (select k from hits group by k having count(distinct id) between 2 and 20)
      select distinct q.id, h.id, '${ix}' from e_k q join hits h on h.k = q.k and h.id <> q.id semi join few f on f.k = q.k`);
  }
  // The other records: only the fields they can fill, within the range of their ids. Reading whole records of the
  // directory to keep a few hundred held a row group of every column per thread: out of memory under a small cap.
  const [range] = await rows<{ lo: number | null; hi: number | null }>(c, "select min(other) as lo, max(other) as hi from e_hits");
  if (range?.lo == null || range.hi == null) {
    await c.run("drop table if exists e_keys; drop table if exists e_hits; drop table if exists e_k");
    return [];
  }
  await c.run(
    `create or replace temp table e_other as select id, ${FILLABLE.join(", ")}, prov, src_tok from ${model.store.visibleSql()}
     where id between ${range.lo} and ${range.hi} and id in (select other from e_hits)`,
  );
  const out = await rows<{ id: number; field: string; value: string; confidence: number; from: number; ix: string }>(
    c,
    `with o as (select * from e_other),
     conf as (select id, other, ix, case ix ${Object.entries(KEY_CONFIDENCE).map(([k, v]) => `when '${k}' then ${v}`).join(" ")} end as confidence from e_hits),
     cand as (
       ${FILLABLE.map((f) => `select b.id, '${f}' as field, o.${f} as value, c.confidence, o.id as "from", c.ix from conf c join e_batch b on b.id = c.id join o on o.id = c.other where b.${f} is null and o.${f} is not null${f === "company_domain" ? " and not starts_with(coalesce(o.prov.company_domain, o.src_tok, ''), 'email:')" : ""}`).join("\n       union all ")})
     select id, field, value, confidence, "from", ix from cand qualify row_number() over (partition by id, field order by confidence desc, "from") = 1`,
  );
  await c.run("drop table if exists e_keys; drop table if exists e_hits; drop table if exists e_k; drop table if exists e_other");
  return out;
}

/**
 * The directory_rebuild job: the merged records rebuilt from source and change rows (after the owner changes the
 * trust ranking), with a live bar. Only the people whose rows changed since the last rebuild, plus after a trust
 * change those with more than one source or with changes, unless the payload says {"full": true}.
 */
export function makeLocalDirectoryRebuild(deps: { db: PGlite; model: DirectoryModel; progressEveryMs?: number }) {
  return async (payload: unknown, helpers: { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal }): Promise<void> => {
    const id = (payload as { directory_job_id?: unknown } | null)?.directory_job_id;
    if (typeof id !== "string" || !UUID.test(id)) return;
    const db = deps.db;
    const job = (
      await db.query<{ id: string; payload: { full?: boolean } | null }>(
        `update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_rebuild' and status in ('queued', 'running') returning id, payload`,
        [id],
      )
    ).rows[0];
    if (!job) return;
    const p = { stage: "Reading source rows", detail: "Starting", percent: 0, history: [] as string[] };
    let stopped = false;
    let lastWrite = Promise.resolve();
    const save = async () => {
      const r = await db.query<{ status: string }>("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", [job.id, JSON.stringify(p)]);
      if (r.rows[0]?.status !== "running") stopped = true;
    };
    const tick = setInterval(() => (lastWrite = lastWrite.then(save).catch(() => {})), deps.progressEveryMs ?? 500);
    const t0 = Date.now();
    try {
      const r = await deps.model.rebuild({
        mode: job.payload?.full ? "full" : "auto",
        every: deps.progressEveryMs,
        shouldStop: () => stopped || !!helpers.abortSignal?.aborted,
        onProgress: (stage, detail, percent) => {
          if (p.stage !== stage && !p.history.includes(p.stage)) p.history.push(p.stage);
          const secs = Math.round((Date.now() - t0) / 1000);
          p.stage = stage;
          p.detail = `${detail}${secs >= 5 ? ` · ${secs} s so far` : ""}`;
          p.percent = Math.round(percent * 10) / 10;
        },
      });
      clearInterval(tick);
      await lastWrite;
      const done = { ...p, stage: "Done", percent: 100, detail:
          r.mode === "full"
            ? `${short(r.people)} merged people rebuilt with the new trust ranking`
            : `${short(r.remerged)} changed people rebuilt with the new trust ranking (the other ${short(Math.max(0, r.people - r.remerged))} couldn't change)`,
        people: r.people,
        mode: r.mode,
        remerged: r.remerged,
      };
      await db.query(
        "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, finished_at = now(), updated_at = now() where id = $1 and status = 'running'",
        [job.id, JSON.stringify(done)],
      );
    } catch (e) {
      clearInterval(tick);
      await lastWrite;
      if (stopped) return;
      const final = helpers.job.attempts >= helpers.job.max_attempts || !!helpers.abortSignal?.aborted === false;
      await db.query(
        "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb, finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
        [job.id, helpers.abortSignal?.aborted ? "queued" : final ? "failed" : "queued", e instanceof Error ? e.message : String(e), JSON.stringify(p)],
      );
      if (helpers.abortSignal?.aborted || !final) throw e;
    }
  };
}
