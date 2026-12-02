import type { PGlite } from "@electric-sql/pglite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { INDUSTRIES, PLACEHOLDER_NAMES } from "@climbos/leads/clean";
import {
  CLEAN_FIELDS,
  JUNK_REASONS,
  RULES_VERSION,
  hasStreet,
  JUNK_GLINER_RESCUE,
  junkSql,
  junkStatus,
  modelPhase,
  qwenPhase,
  readsAsPerson,
  rulesPhase,
  statusFor,
  THRESHOLDS,
  type CleanField,
  type CleanItem,
  type CleanModels,
  type JunkReason,
  type ModelCache,
  type PartialAnswers,
  type Verdict,
} from "@climbos/leads/directory-clean";
import { lit, rows, runWithProgress, type DuckDBConnection } from "../duck";
import { left, short, type ImportLog } from "../import";
import type { DirectoryModel } from "../merged";
import { jsonText, parseJson, type CacheRow } from "./cache";
import { effectiveSql, loadDecided, loadScopes } from "./effective";
import { freshMove, machineRowsLeft, moveToCache, type MoveProgress } from "./move";
import { AI_CLEAN_SETTING } from "./schema";

// The directory_ai_clean job (docs/mac-architecture-plan.md, stage 2, "AI clean-up").
//
// Queued after every import (for that dataset) and on demand. The import has
// already cleaned every row with the rules at full speed; this pass improves
// what they couldn't, in the background, one phase at a time:
//   0. move     machine results still in Postgres (an older install, or a teammate's older climbOS) into the cache (move.ts)
//   1. collect  the distinct values the rules left unresolved (DuckDB, never per row), and the junk candidates
//   2. rules    more rules on what isn't in the cache yet; results written to the value cache (Parquet, cache.ts)
//   3. apply    the applied suggestions written for searches (overlay.ts) and the touched search rows refreshed
//   4. models   e5 / GLiNER on the rules' residue, most-used values first, in batches
//   5. apply
//   6. qwen     the few values still without an answer (16 GB Macs and up)
//   7. apply
// Searches work at once and improve after each apply. Each value's row is its
// own checkpoint (its stage), so a stopped or interrupted run carries on where
// it was, and a later import reuses every value already worked out. Results go
// to the cache in files of up to 50,000 values (5,000 in the models phase, and
// at least every minute), so the pass never holds the window's database: the
// only Postgres reads are people's decisions (effective.ts), and it writes none. Model work
// waits while the Mac is in use, on battery below 20% and under memory
// pressure (CleanThrottle), and never runs two values' model calls at once.
//
// mode "apply" (after a review decision, an undo or a switch change) only does
// the apply step.

export type CleanSwitches = Record<CleanField | "junk" | "qwen", boolean>;
/** Every field on; Qwen off (the gate: it placed 2 of 60 unsure titles and nothing better than e5 elsewhere). */
export const DEFAULT_CLEAN_SWITCHES: CleanSwitches = { title: true, company: true, industry: true, place: true, junk: true, qwen: false };

export async function cleanSwitches(db: PGlite): Promise<CleanSwitches> {
  const v = (await db.query<{ value: Record<string, unknown> }>("select value from public.platform_settings where key = $1", [AI_CLEAN_SETTING]).catch(() => ({ rows: [] }))).rows[0]?.value ?? {};
  const out = { ...DEFAULT_CLEAN_SWITCHES };
  for (const k of Object.keys(out) as (keyof CleanSwitches)[]) if (typeof v[k] === "boolean") out[k] = v[k] as boolean;
  return out;
}

/** Why model work should wait right now (in use, battery, memory), or null. */
export type CleanThrottle = { pausedBecause(): Promise<string | null> };

export type AiCleanDeps = {
  db: PGlite;
  model: DirectoryModel;
  /** The local models (the shell's models.* commands for now); null when they can't run here. */
  models?: () => Promise<CleanModels | null>;
  throttle?: CleanThrottle;
  log?: ImportLog;
  progressEveryMs?: number;
  /** Values Qwen looks at per field and run (the most-used ones). */
  qwenMax?: number;
  /** Values per chunk read from the collected files. */
  chunk?: number;
  /** How long to wait between throttle checks while paused. */
  pauseMs?: number;
  /** Values per model batch (default 256 for e5, 16 for GLiNER). */
  modelBatch?: number;
  /**
   * Values per model batch for a field, asked before every batch; undefined keeps the default. The seam for a
   * "plugged in and idle" profile that lets the models take bigger batches (their thread counts are the model
   * service's own setting, not this job's).
   */
  batchFor?: (field: CleanField) => number | undefined;
  /** Values per cache file in the rules phase (default 50,000) and in the models phase (default 5,000). */
  flushRows?: { rules?: number; models?: number };
  /**
   * Hands on the e5 title vectors the pass works out ("query: <title>"), for smart search's title store
   * (search/values.ts addEmbedded), so a title is embedded once for both. Errors are ignored.
   */
  shareTitleVectors?: (titles: string[], vectors: number[][]) => Promise<unknown>;
};

type Counts = { found: number; cached: number; rules: number; models: number; qwen: number; auto: number; review: number; rows_auto: number };
const zero = (): Counts => ({ found: 0, cached: 0, rules: 0, models: 0, qwen: 0, auto: 0, review: 0, rows_auto: 0 });

type Phase = "collect" | "rules" | "apply1" | "models" | "apply2" | "qwen" | "final";
const PHASES: Phase[] = ["collect", "rules", "apply1", "models", "apply2", "qwen", "final"];
export const AI_CLEAN_STAGES = ["Finding values to clean", "Rules", "Local models", "Qwen", "Updating searches"];

type Progress = {
  stage: string;
  detail: string;
  percent: number;
  history: string[];
  mode: "run" | "apply";
  fields: Partial<Record<CleanField | "junk", Counts>>;
  paused: string | null;
  slow: string | null;
  phase: Phase;
  pipeline: string;
  applied?: { changed: number; refreshed: number; flags: number };
  /** Moving machine results out of Postgres (move.ts), when there were any. */
  move?: MoveProgress;
  /** How long each phase took, in seconds (also in climbOS's log). */
  took?: Partial<Record<Phase | "move", number>>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STANDARD_INDUSTRIES = `[${INDUSTRIES.map((i) => lit(i.name)).join(", ")}]`;

/** The rules' version and the installed models' versions; a cached value is reused when it was worked out with at least these. */
export function pipelineOf(m: CleanModels | null, qwen: boolean): string {
  const v = (x: string | null | undefined) => (x ? x.replace(/^[^@]*@/, "") : "-");
  return `r${RULES_VERSION}|e5:${v(m?.has.embed ? m.versions.embed : null)}|gl:${v(m?.has.entities ? m.versions.entities : null)}|qw:${v(qwen && m?.has.llm ? m.versions.llm : null)}`;
}

/** True when a value worked out under `had` needs no new work under `now`: same rules, and every model now installed was used then. */
export function covers(had: string, now: string): boolean {
  const parse = (s: string) => Object.fromEntries(s.split("|").map((p, i) => (i === 0 ? ["r", p] : (p.split(":") as [string, string]))));
  const a = parse(had);
  const b = parse(now);
  if (a.r !== b.r) return false;
  return ["e5", "gl", "qw"].every((k) => b[k] === "-" || a[k] === b[k]);
}

/** A value on its way through the pass: a cache row with its suggestion and context read. */
type Row = Omit<CacheRow, "suggestion" | "context"> & { suggestion: unknown; context: Record<string, unknown> };

/** The key a place with a street is kept by: a hash, so the address itself is never stored or shared. */
export const streetKey = (key: string) => `h:${createHash("sha256").update(key, "utf8").digest("hex")}`;

/** The SQL condition "worked out with at least today's models" (covers()) on a pipeline column. */
export function coversSql(col: string, now: string): string {
  const parts = now.split("|");
  const conds = [`split_part(${col}, '|', 1) = ${lit(parts[0] ?? "")}`];
  parts.slice(1).forEach((x, i) => {
    if (!x.endsWith(":-")) conds.push(`split_part(${col}, '|', ${i + 2}) = ${lit(x)}`);
  });
  return `(${conds.join(" and ")})`;
}

const toCache = (r: Row): CacheRow => ({ ...r, suggestion: jsonText(r.suggestion), context: JSON.stringify(r.context ?? {}) });
const fromCache = (r: Record<string, unknown>): Row =>
  ({
    ...(r as unknown as CacheRow),
    confidence: Number(r.confidence),
    stage: Number(r.stage),
    rows_seen: Number(r.rows_seen),
    batch: Number(r.batch),
    first_at: Number(r.first_at),
    status_at: Number(r.status_at),
    updated_at: Number(r.updated_at),
    suggestion: parseJson(r.suggestion),
    context: parseJson(r.context) ?? {},
  }) as Row;

const itemOf = (r: Pick<Row, "value_key" | "value" | "rows_seen" | "context">): CleanItem => ({
  key: r.value_key,
  value: r.value,
  rows: r.rows_seen,
  ...(r.context.place ? { place: r.context.place as CleanItem["place"] } : {}),
  ...(r.context.canonical ? { canonical: String(r.context.canonical) } : {}),
});

/** Queues a run for a dataset (or the whole directory), or an apply; an apply isn't queued twice. Returns the job id or null. */
export async function queueAiClean(
  db: PGlite,
  o: { dataset_id?: string | null; mode?: "run" | "apply"; requested_by?: string | null; dispatch?: boolean },
): Promise<string | null> {
  const mode = o.mode ?? "run";
  const waiting = (
    await db.query<{ id: string; payload: { mode?: string } }>(
      "select id, payload from public.directory_jobs where kind = 'directory_ai_clean' and status = 'queued' and dataset_id is not distinct from $1",
      [mode === "apply" ? null : (o.dataset_id ?? null)],
    )
  ).rows;
  // A waiting run applies at its end; a waiting apply covers every decision made before it starts.
  if (mode === "apply" && (await db.query("select 1 from public.directory_jobs where kind = 'directory_ai_clean' and status = 'queued'")).rows.length) return null;
  if (mode === "run" && waiting.some((w) => (w.payload?.mode ?? "run") === "run")) return waiting[0]!.id;
  const id = (
    await db.query<{ id: string }>(
      "insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress) values ('directory_ai_clean', $1, $2, $3::jsonb, $4::jsonb) returning id",
      [
        o.dataset_id ?? null,
        o.requested_by ?? null,
        JSON.stringify({ mode }),
        JSON.stringify({ stage: "Waiting to start", detail: mode === "apply" ? "Updating searches with the clean-up's decisions" : "Waiting for the import to finish", percent: 0 }),
      ],
    )
  ).rows[0]!.id;
  if (o.dispatch !== false) await db.query("select public.dispatch_directory_job($1::uuid)", [id]).catch(() => undefined);
  return id;
}

export function makeLocalDirectoryAiClean(deps: AiCleanDeps) {
  const db = deps.db;
  const dm = deps.model;
  const layer = dm.clean;
  const chunk = deps.chunk ?? 1_000;
  return async (payload: unknown, helpers: { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal }): Promise<void> => {
    const id = (payload as { directory_job_id?: unknown } | null)?.directory_job_id;
    if (typeof id !== "string" || !UUID.test(id)) return;
    const job = (
      await db.query<{ id: string; dataset_id: string | null; payload: { mode?: string }; progress: Partial<Progress> | null }>(
        `update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_ai_clean' and status in ('queued', 'running') returning id, dataset_id, payload, progress`,
        [id],
      )
    ).rows[0];
    if (!job) return;
    const mode: "run" | "apply" = job.payload?.mode === "apply" ? "apply" : "run";
    const sw = await cleanSwitches(db);
    const prior = job.progress?.phase ? (job.progress as Progress) : null;
    const p: Progress = prior
      ? { ...prior, paused: null, slow: null }
      : { stage: AI_CLEAN_STAGES[0]!, detail: "Starting", percent: 0, history: [], mode, fields: {}, paused: null, slow: null, phase: mode === "apply" ? "final" : "collect", pipeline: "" };
    let stopped = false;
    let lastWrite = Promise.resolve();
    // Only when the progress changed (every row version is a write to the database and a change for team sync; a
    // 10-hour run saved ~72,000 identical ones on 2026-12-02), and at least every 30 s so a Stop is still seen.
    let savedJson = "";
    let savedAt = 0;
    const save = async (force = false) => {
      const json = JSON.stringify(p);
      if (!force && json === savedJson && Date.now() - savedAt < 30_000) return;
      const r = await db.query<{ status: string }>("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", [job.id, json]);
      savedJson = json;
      savedAt = Date.now();
      if (r.rows[0]?.status !== "running") stopped = true;
    };
    const tick = setInterval(() => (lastWrite = lastWrite.then(() => save()).catch(() => {})), deps.progressEveryMs ?? 2000);
    const stop = () => stopped || !!helpers.abortSignal?.aborted;
    // Stage changes go to climbOS's log too (<data>/logs/climbos.log), at most one line a minute within a stage.
    let loggedStage = "";
    let loggedAt = 0;
    const stage = (name: string, detail: string, percent: number) => {
      if (name !== loggedStage || Date.now() - loggedAt > 60_000) {
        deps.log?.info("directory ai clean-up", { job: job.id, stage: name, detail, secs: Math.round((Date.now() - t0) / 1000) });
        loggedStage = name;
        loggedAt = Date.now();
      }
      if (p.stage !== name && !p.history.includes(p.stage) && p.stage !== "Waiting to start") p.history.push(p.stage);
      p.stage = name;
      p.detail = detail;
      p.percent = Math.round(Math.min(99, percent) * 10) / 10;
    };
    const fieldsOn = CLEAN_FIELDS.filter((f) => sw[f]);
    const work = join(layer.workRoot, job.id);
    const counts = (f: CleanField | "junk") => (p.fields[f] ??= zero());
    const t0 = Date.now();
    const vc = layer.cache;

    const models = mode === "run" && deps.models ? await deps.models().catch(() => null) : null;
    const pipeline = pipelineOf(models, sw.qwen);
    p.pipeline = pipeline;
    const cache: ModelCache = {};
    const scope = () => {
      const people = dm.store.visibleSql();
      return job.dataset_id ? `(select * from ${people} where list_contains(dataset_ids, ${lit(job.dataset_id)}))` : people;
    };

    /** Waits while the Mac is busy or short of power or memory, showing why. */
    const gate = async () => {
      if (!deps.throttle) return;
      for (;;) {
        if (stop()) return;
        const why = await deps.throttle.pausedBecause().catch(() => null);
        if (!why) {
          if (p.paused) p.paused = null;
          return;
        }
        p.paused = why;
        await new Promise((r) => setTimeout(r, deps.pauseMs ?? 2000));
      }
    };

    /** Lets the engine answer what's waiting (pages, searches) between chunks of work on its thread. */
    const breathe = () => new Promise<void>((r) => setImmediate(r));

    const withConn = async <T>(fn: (c: DuckDBConnection) => Promise<T>): Promise<T> => {
      const c = await dm.connect();
      try {
        return await fn(c);
      } finally {
        c.closeSync();
      }
    };

    // ------------------------------------------------------------------ 1. collect
    const collect = async () => {
      mkdirSync(work, { recursive: true });
      await withConn(async (c) => {
        const run = (label: string, sql: string, from: number, span: number) =>
          runWithProgress(c, sql, (q) => stage(AI_CLEAN_STAGES[0]!, `${label}${q.percent !== null ? ` · ${Math.round(q.percent)}%` : ""}`, from + ((q.percent ?? 0) / 100) * span), { shouldStop: stop });
        const s = scope();
        if (sw.title)
          await run(
            "Job titles the rules couldn't place",
            `copy (select aic_key(title) as key, any_value(title) as value, count(*)::integer as n, min(company_name) as ex1, max(company_name) as ex2
               from ${s} where title is not null and (department_of(title) = 'other' or regexp_matches(title, '[(\\[]|\\s[-–—|/]\\s')
                 or regexp_matches(lower(title), '(^|[^a-z])(emea|apac|apj|latam|dach|benelux|anz|mena|nordics)([^a-z]|$)'))
               group by 1 having key is not null order by n desc, key) to ${lit(join(work, "title.parquet"))} (format parquet)`,
            0,
            3,
          );
        if (sw.place)
          await run(
            "Places that need reading",
            `copy (select aic_place_key(city, state, country) as key, any_value(city) as city, any_value(state) as state, any_value(country) as country, count(*)::integer as n
               from ${s} where (city is not null or state is not null or country is not null)
                 and (country is null or regexp_matches(coalesce(city, ''), '[,;|0-9]') or regexp_matches(lower(coalesce(city, '')), '(^| )(greater|area|metro|metropolitan|region|remote|anywhere|großraum|grossraum)( |$)'))
               group by 1 having key is not null order by n desc, key) to ${lit(join(work, "place.parquet"))} (format parquet)`,
            3,
            3,
          );
        if (sw.industry && dm.companies.manifest.base)
          await run(
            "Industries not on the standard list",
            `copy (select aic_key(c.industry) as key, any_value(c.industry) as value, count(*)::integer as n, min(c.name) as ex1, max(c.name) as ex2
               from ${dm.companies.sql()} c
               where c.industry is not null and not list_contains(${STANDARD_INDUSTRIES}, industry_std(c.industry))
                 and c.key in (select distinct 'd:' || company_domain from ${s} where company_domain is not null)
               group by 1 having key is not null order by n desc, key) to ${lit(join(work, "industry.parquet"))} (format parquet)`,
            6,
            3,
          );
        if (sw.company) {
          const people = dm.store.visibleSql();
          // Names per domain across the whole directory, for the domains in this dataset; and names per place (no domain)
          // whose matching key is the same. Only groups with two names or more.
          await run(
            "Company names written more than one way",
            `copy (
               select * from (
                 select 'domain' as evidence, company_domain as grp, aic_key(company_domain || '|' || company_name) as key, any_value(company_name) as value, count(*)::integer as n
                   from ${people} where company_name is not null and company_domain in (select distinct company_domain from ${s} where company_domain is not null) group by 2, 3
                 union all
                 select 'place', '@' || city || '|' || country || '|' || co_key(company_name), aic_key('@' || city || '|' || country || '|' || company_name), any_value(company_name), count(*)::integer
                   from ${people} p semi join (select distinct city as qc, country as qn from ${s} where company_domain is null and city is not null and country is not null) q
                     on q.qc = p.city and q.qn = p.country
                   where company_name is not null and company_domain is null and co_key(company_name) is not null
                   group by 2, 3
               ) where key is not null qualify count(*) over (partition by evidence, grp) >= 2
             ) to ${lit(join(work, "company-names.parquet"))} (format parquet)`,
            9,
            3,
          );
          // Each group numbered (gi), so the rules can read whole groups a few thousand at a time.
          await c.run(`copy (select *, dense_rank() over (order by evidence, grp)::integer as gi from read_parquet(${lit(join(work, "company-names.parquet"))}) order by gi, n desc)
            to ${lit(join(work, "company.parquet"))} (format parquet)`);
          rmSync(join(work, "company-names.parquet"), { force: true });
        }
        if (sw.junk) {
          await run(
            "Junk and team-inbox rows",
            `copy (${junkSql(dm.store.visibleSql(), [...PLACEHOLDER_NAMES])}) to ${lit(layer.candidatesFile + ".tmp")} (format parquet)`,
            12,
            3,
          );
          await c.run(`copy (select * from read_parquet(${lit(layer.candidatesFile + ".tmp")})) to ${lit(layer.candidatesFile)} (format parquet)`);
          rmSync(layer.candidatesFile + ".tmp", { force: true });
        }
        // (Company names are counted by the rules: only names they have something to say about are values to work on.)
        for (const f of fieldsOn.filter((x) => x !== "company")) {
          const file = join(work, `${f}.parquet`);
          counts(f).found = existsSync(file) ? Number((await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(file)})`))[0]!.n) : 0;
        }
      });
    };

    // ------------------------------------------------------------------ writing to the cache
    const flushRules = deps.flushRows?.rules ?? 50_000;
    const flushModels = deps.flushRows?.models ?? 5_000;
    let lastFlush = Date.now();
    /** Writes what's buffered as one cache file (and folds the files together when they pile up). */
    const flushCache = async (c?: DuckDBConnection) => {
      lastFlush = Date.now();
      if (!vc.pending) return;
      const go = async (cc: DuckDBConnection) => {
        await vc.flush(cc);
        await vc.compactIfMany(cc);
      };
      if (c) await go(c);
      else await withConn(go);
    };
    /** Results into the cache's buffer; written once `every` are waiting (and at least every minute in the models phase). */
    const put = async (list: Row[], c: DuckDBConnection | undefined, every: number) => {
      const now = Date.now();
      // (The cache keeps the first time and the time the status last changed: these are "now" for a write.)
      vc.add(list.map((r) => toCache({ ...r, first_at: now, status_at: now, updated_at: now })));
      if (vc.pending >= every || (every === flushModels && now - lastFlush > 60_000)) await flushCache(c);
    };

    // ------------------------------------------------------------------ 2. rules
    const toRow = (v: Verdict, it: CleanItem, stageNo: number, batch: number, context: Record<string, unknown> = {}): Row => {
      const status = v.suggestion ? statusFor(v.field, v.method, v.confidence) : "none";
      const now = Date.now();
      return {
        field: v.field,
        value_key: v.key,
        value: it.value.slice(0, 700),
        suggestion: v.suggestion,
        context,
        cleaned_by: v.method,
        confidence: v.confidence,
        model: v.model,
        pipeline,
        stage: stageNo,
        status,
        reason: v.reason.slice(0, 300),
        rows_seen: it.rows,
        first_dataset: job.dataset_id,
        run_id: job.id,
        batch,
        first_at: now,
        status_at: now,
        updated_at: now,
      };
    };
    const contextOf = (f: CleanField, it: CleanItem, ex: (string | null)[]): Record<string, unknown> => {
      const examples = [...new Set(ex.filter((x): x is string => !!x))].slice(0, 2);
      if (f === "place") return { place: it.place };
      if (f === "company") return { ...(it.canonical ? { canonical: it.canonical } : {}), group: it.company?.group ?? null, evidence: it.company?.evidence ?? null };
      return examples.length ? { examples } : {};
    };
    const tally = (f: CleanField, list: Row[], phase: "rules" | "models" | "qwen") => {
      const k = counts(f);
      for (const r of list) {
        if (r.status === "none") continue;
        k[phase]++;
        if (r.status === "auto") {
          k.auto++;
          k.rows_auto += r.rows_seen;
        } else if (r.status === "review") k.review++;
      }
    };

    /**
     * The cache, as temp table aic_hit (key): the keys of `f` that need no work (decided by a person, still on their
     * way through the pass, or worked out with at least today's models). One DuckDB statement for the whole field.
     */
    const hitsFor = async (c: DuckDBConnection, f: CleanField) => {
      await loadDecided(db, c, layer.workRoot, { field: f, table: "aic_dec_f" });
      await c.run(`create or replace temp table aic_hit as
        select value_key as key from ${vc.sql()} where field = ${lit(f)} and (stage < 3 or ${coversSql("pipeline", pipeline)})
        union select value_key from aic_dec_f`);
    };

    const rules = async () => {
      let done = 0;
      const total = fieldsOn.reduce((n, f) => n + (f === "company" ? 0 : counts(f).found), 0) || 1;
      for (const f of fieldsOn) {
        const file = join(work, `${f}.parquet`);
        if (!existsSync(file)) continue;
        await withConn(async (c) => {
          await hitsFor(c, f);
          if (f === "company") return companyRules(c, file);
          // What's left to work on, most-used first (a place with a street is in the cache by the hash of its key).
          const todo = join(work, `${f}-todo.parquet`);
          await c.run(`copy (select w.*, row_number() over (order by w.n desc, w.key) as rn from read_parquet(${lit(file)}) w anti join aic_hit h on h.key = w.key
              ${f === "place" ? "anti join aic_hit h2 on h2.key = 'h:' || sha256(w.key)" : ""} order by rn) to ${lit(todo)} (format parquet)`);
          const left = Number((await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(todo)})`))[0]!.n);
          counts(f).cached += Math.max(0, counts(f).found - left);
          done += Math.max(0, counts(f).found - left);
          for (let off = 0; off < left; off += chunk) {
            if (stop()) return;
            const got = await rows<Record<string, unknown>>(c, `select * from read_parquet(${lit(todo)}) where rn > ${off} and rn <= ${off + chunk} order by rn`);
            if (!got.length) break;
            const items: (CleanItem & { ex: (string | null)[] })[] = got.map((r) =>
              f === "place"
                ? { key: String(r.key), value: [r.city, r.state, r.country].filter(Boolean).join(", "), rows: Number(r.n), place: { city: (r.city as string) ?? null, state: (r.state as string) ?? null, country: (r.country as string) ?? null }, ex: [] }
                : { key: String(r.key), value: String(r.value), rows: Number(r.n), ex: [r.ex1 as string | null, r.ex2 as string | null] },
            );
            // A place with a street or house number is kept by a hash of its key, never its text (streetKey()).
            for (const it of items) if (f === "place" && hasStreet(it.value)) it.key = streetKey(it.key);
            const partial: PartialAnswers = new Map();
            const r = rulesPhase(f, items, partial);
            const byKey = new Map(items.map((i) => [i.key, i]));
            const out: Row[] = r.verdicts.map((v) => {
              const it = byKey.get(v.key)!;
              if (!v.key.startsWith("h:")) return toRow(v, it, 3, 1, contextOf(f, it, it.ex));
              // Only the cleaned place goes into the cache: no street, no postcode, no original text.
              const s = v.suggestion as { city: string | null; state: string | null; country: string | null };
              const clean = [s.city, s.state, s.country].filter(Boolean).join(", ") || "(no place)";
              return toRow(v, { ...it, value: clean }, 3, 1, { place: s, street: true });
            });
            tally(f, out, "rules");
            // A street address the rules couldn't settle stays as it is (it would need its text kept for the models).
            r.rest = r.rest.filter((it) => !it.key.startsWith("h:"));
            for (const [k] of partial) if (k.startsWith("h:")) partial.delete(k);
            // What the rules left goes on to the models (stage 1), with any partial answer.
            for (const it of r.rest) {
              const pv = partial.get(it.key);
              out.push(
                pv
                  ? { ...toRow(pv, it, 1, 1, contextOf(f, it, byKey.get(it.key)!.ex)) }
                  : { ...toRow({ key: it.key, field: f, suggestion: null, method: "rule", confidence: 0, model: "", reason: "" } as Verdict, it, 1, 1, contextOf(f, it, byKey.get(it.key)!.ex)), cleaned_by: "none" },
              );
            }
            await put(out, c, flushRules);
            done += got.length;
            stage(AI_CLEAN_STAGES[1]!, `${short(done)} of ${short(total)} values through the rules (${f})`, 15 + (done / total) * 15);
            await breathe();
          }
          await flushCache(c);
        });
      }
      await flushCache();
    };

    const companyRules = async (c: DuckDBConnection, file: string) => {
      // Whole groups at a time (a group's names are next to each other in the file), a few thousand groups per chunk, so
      // the engine stays responsive and memory stays flat on a large directory.
      type G = { evidence: "domain" | "place"; grp: string };
      const total = Number((await rows<{ n: number | null }>(c, `select max(gi) as n from read_parquet(${lit(file)})`))[0]?.n ?? 0) || 1;
      const k = counts("company");
      for (let i = 1; i <= total; i += 1000) {
        if (stop()) return;
        const got = await rows<G & { key: string; value: string; n: number; hit: boolean }>(
          c,
          `select w.evidence, w.grp, w.key, w.value, w.n, h.key is not null as hit from read_parquet(${lit(file)}) w left join aic_hit h on h.key = w.key where w.gi between ${i} and ${i + 999}`,
        );
        const groups = new Map<string, CleanItem>();
        for (const r of got) {
          const id = `${r.evidence}\n${r.grp}`;
          const g = groups.get(id) ?? { key: r.grp, value: r.grp, rows: 0, company: { group: r.grp, evidence: r.evidence, names: [] } };
          g.rows += Number(r.n);
          g.company!.names.push({ key: r.key, value: r.value, rows: Number(r.n) });
          groups.set(id, g);
        }
        const r = rulesPhase("company", [...groups.values()]);
        // Only names the rules have something to say about are values to work on (the group's own name, written as it
        // should be, and names that don't agree with it need nothing; e5 on those was worse than chance at the gate).
        const hit = new Set(got.filter((x) => x.hit).map((x) => x.key));
        k.found += r.verdicts.length;
        k.cached += r.verdicts.filter((v) => hit.has(v.key)).length;
        const nameOf = new Map(got.map((x) => [x.key, x]));
        const out: Row[] = [];
        for (const v of r.verdicts) {
          if (hit.has(v.key)) continue;
          const it = nameOf.get(v.key)!;
          out.push(toRow(v, { key: it.key, value: it.value, rows: Number(it.n) }, 3, 1, { group: it.grp, evidence: it.evidence }));
        }
        tally("company", out, "rules");
        if (THRESHOLDS.company.e5)
          for (const it of r.rest) if (!hit.has(it.key)) out.push({ ...toRow({ key: it.key, field: "company", suggestion: null, method: "rule", confidence: 0, model: "", reason: "" } as Verdict, it, 1, 1, contextOf("company", it, [])), cleaned_by: "none" });
        await put(out, c, flushRules);
        stage(AI_CLEAN_STAGES[1]!, `${short(Math.min(i + 999, total))} of ${short(total)} company name groups through the rules`, 15 + (Math.min(i + 999, total) / total) * 15);
        await breathe();
      }
      await flushCache(c);
    };

    // ------------------------------------------------------------------ 4. models, 6. qwen
    /** Moves every cached value at stage `from` on to stage `to` (one rewrite of the cache, only when there are any). */
    const bumpStage = (from: number, to: number) =>
      withConn(async (c) => {
        await flushCache(c);
        const n = Number((await rows<{ n: number }>(c, `select count(*) as n from ${vc.sql()} where stage = ${from}`))[0]!.n);
        if (n) await vc.compact(c, { stage: `case when stage = ${from} then ${to} else stage end` });
      });

    const modelStep = async () => {
      if (!models) {
        p.slow = "The local models aren't installed or can't run here: the rules' answers stand.";
        await bumpStage(1, 2);
        return;
      }
      // Title embeddings also go to smart search's title store (one e5 pass for both).
      const share = deps.shareTitleVectors;
      const titleModels: CleanModels = share
        ? {
            ...models,
            embed: async (texts) => {
              const v = await models.embed(texts);
              const q = texts.map((x, i) => [x, i] as const).filter(([x]) => x.startsWith("query: "));
              if (q.length) await share(q.map(([x]) => x.slice(7)), q.map(([, i]) => v[i]!)).catch(() => undefined);
              return v;
            },
          }
        : models;
      // What's left per field, most-used first, as files (the cache changes under them as results are written; a value
      // done in an earlier attempt is at stage 2 and isn't listed again).
      const lists = await withConn(async (c) => {
        await flushCache(c);
        const out = {} as Record<CleanField, number>;
        for (const f of fieldsOn) {
          const file = join(work, `models-${f}.parquet`);
          await c.run(`copy (select *, row_number() over (order by rows_seen desc, value_key) as rn from ${vc.sql()} where field = ${lit(f)} and stage = 1 order by rn) to ${lit(file)} (format parquet)`);
          out[f] = Number((await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(file)})`))[0]!.n);
        }
        return out;
      });
      const total = Math.max(1, fieldsOn.reduce((n, f) => n + lists[f], 0));
      let done = 0;
      const tStart = Date.now();
      for (const f of fieldsOn) {
        const file = join(work, `models-${f}.parquet`);
        const what = f === "title" ? "titles by e5" : f === "industry" ? "industries by e5" : f === "place" ? "places by GLiNER" : "company names by e5";
        let off = 0;
        while (off < lists[f]) {
          if (stop()) return;
          await gate();
          if (stop()) return;
          const batch = Math.max(1, Math.floor(deps.batchFor?.(f) ?? deps.modelBatch ?? (f === "place" ? 16 : 256)));
          const got = (await withConn((c) => rows<Record<string, unknown>>(c, `select * exclude (rn, seq) from read_parquet(${lit(file)}) where rn > ${off} and rn <= ${off + batch} order by rn`))).map(fromCache);
          off += batch;
          if (!got.length) break;
          const items = got.map(itemOf);
          const partial: PartialAnswers = new Map(
            got.filter((r) => r.cleaned_by === "rule" && r.suggestion).map((r) => [r.value_key, { key: r.value_key, field: f, suggestion: r.suggestion, method: "rule", confidence: r.confidence, model: r.model, reason: r.reason ?? "" } as Verdict]),
          );
          const t = Date.now();
          const m = await modelPhase(f, items, f === "title" ? titleModels : models, partial, cache, { batch });
          const settled = new Map(m.verdicts.map((v) => [v.key, v]));
          const out: Row[] = [];
          for (const r of got) {
            const v = settled.get(r.value_key);
            if (v) out.push(toRow(v, itemOf(r), 2, 2, r.context));
            else out.push({ ...r, stage: 2, pipeline, run_id: job.id, batch: 2 });
          }
          tally(f, out.filter((o) => settled.has(o.value_key)), "models");
          await put(out, undefined, flushModels);
          done += got.length;
          const rate = done / Math.max(1, Date.now() - tStart);
          p.slow = Date.now() - t > 5000 * (batch / 16) ? `${what} is slow right now (${Math.round((Date.now() - t) / got.length)} ms a value)` : null;
          stage(AI_CLEAN_STAGES[2]!, `${short(done)} of ${short(total)} values · ${what}${rate > 0 ? ` · ${left((total - done) / rate)}` : ""}`, 35 + (done / total) * 40);
        }
      }
      await flushCache();
    };

    const qwenStep = async () => {
      const max = deps.qwenMax ?? 50;
      if (models?.has.llm && sw.qwen) {
        for (const f of fieldsOn.filter((x) => x !== "company")) {
          const got = (
            await withConn(async (c) => {
              await flushCache(c);
              return rows<Record<string, unknown>>(c, `select * exclude (seq) from ${vc.sql()} where field = ${lit(f)} and stage = 2 and status = 'none' order by rows_seen desc, value_key limit ${Math.max(0, Math.floor(max))}`);
            })
          ).map(fromCache);
          let done = 0;
          for (const r of got) {
            if (stop()) return;
            await gate();
            if (stop()) return;
            const q = await qwenPhase(f, [itemOf(r)], models, 1, cache);
            const v = q.verdicts[0];
            const out = v ? toRow(v, itemOf(r), 3, 3, r.context) : { ...r, stage: 3, pipeline, run_id: job.id, batch: 3 };
            if (v) tally(f, [out], "qwen");
            await put([out], undefined, flushModels);
            done++;
            stage(AI_CLEAN_STAGES[3]!, `Qwen on the ${short(got.length)} most-used ${f === "title" ? "titles" : f === "industry" ? "industries" : "places"} still unsure (${done} done)`, 80 + (done / Math.max(1, got.length)) * 15);
          }
        }
      }
      await bumpStage(2, 3);
    };

    // ------------------------------------------------------------------ junk patterns
    const junk = async () => {
      if (!sw.junk || !existsSync(layer.candidatesFile)) return;
      const pats = await withConn((c) =>
        rows<{ reason: JunkReason; key: string; n: number; confidence: number; mine: number }>(
          c,
          `select reason, key, count(*)::integer as n, any_value(confidence) as confidence,
             count(*) filter (where id in (select id from ${scope()}))::integer as mine
           from read_parquet(${lit(layer.candidatesFile)}) group by 1, 2 order by n desc`,
        ),
      );
      const k = counts("junk");
      k.found = pats.filter((x) => x.mine > 0).length;
      for (let i = 0; i < pats.length; i += 2000) {
        const part = pats.slice(i, i + 2000).map((x) => ({
          reason: x.reason,
          value_key: x.key.slice(0, 400),
          rows_seen: x.n,
          confidence: x.confidence,
          status: junkStatus(x.reason, x.confidence),
          first_dataset: job.dataset_id,
          run_id: job.id,
        }));
        await db.query(
          `insert into climbos_local.directory_clean_junk (reason, value_key, rows_seen, confidence, status, first_dataset, run_id)
           select reason, value_key, rows_seen, confidence, status, first_dataset, run_id
             from jsonb_to_recordset($1::jsonb) as x(reason text, value_key text, rows_seen integer, confidence real, status text, first_dataset uuid, run_id uuid)
           on conflict (reason, value_key) do update set rows_seen = excluded.rows_seen, updated_at = now(),
             status = case when directory_clean_junk.status in ('accepted', 'rejected', 'undone') or directory_clean_junk.person_score is not null then directory_clean_junk.status else excluded.status end
           -- Nothing new: no write.
           where directory_clean_junk.rows_seen is distinct from excluded.rows_seen
              or (directory_clean_junk.status not in ('accepted', 'rejected', 'undone') and directory_clean_junk.person_score is null and directory_clean_junk.status is distinct from excluded.status)`,
          [JSON.stringify(part)],
        );
      }
      // GLiNER lets go of names the rules call garbage that read as a person's name (most-seen first, capped). Off since
      // the gate (it let go of junk); JUNK_GLINER_RESCUE turns it back on.
      if (models?.has.entities && JUNK_GLINER_RESCUE) {
        const look = (
          await db.query<{ reason: JunkReason; value_key: string }>(
            "select reason, value_key from climbos_local.directory_clean_junk where person_score is null and reason in ('no_vowels', 'repeated', 'digits') and status in ('auto', 'review') order by rows_seen desc limit 500",
          )
        ).rows;
        for (const x of look) {
          if (stop()) return;
          await gate();
          const score = await readsAsPerson(models, x.value_key);
          await db.query(
            "update climbos_local.directory_clean_junk set person_score = $3::real, cleaned_by = case when $3::real >= 0.5 then 'gliner' else cleaned_by end, status = case when $3::real >= 0.5 and status in ('auto', 'review') then 'none' else status end, updated_at = now() where reason = $1 and value_key = $2",
            [x.reason, x.value_key, score],
          );
        }
      }
      const st = (await db.query<{ status: string; n: number; rows: number }>("select status, count(*)::integer as n, coalesce(sum(rows_seen), 0)::integer as rows from climbos_local.directory_clean_junk group by 1")).rows;
      k.auto = st.find((x) => x.status === "auto")?.n ?? 0;
      k.review = st.find((x) => x.status === "review")?.n ?? 0;
      k.rows_auto = st.find((x) => x.status === "auto")?.rows ?? 0;
    };

    // ------------------------------------------------------------------ 3, 5, 7. apply
    const apply = async (from: number, span: number) => {
      await flushCache();
      stage(AI_CLEAN_STAGES[4]!, "Writing the applied suggestions", from);
      const scopes = await loadScopes(db);
      const res = await dm.store.withLock(() =>
        withConn(async (c) => {
          const on = Object.fromEntries(CLEAN_FIELDS.map((f) => [f, sw[f]])) as Record<CleanField, boolean>;
          // The machine's results from the cache with people's decisions counted in (effective.ts): DuckDB, no paging.
          await loadDecided(db, c, layer.workRoot);
          const changed = await layer.write(c, effectiveSql(vc, scopes), on);
          const flags = await layer.writeFlags(c, db, sw.junk);
          const n = Object.values(changed).reduce((a, b) => a + b, 0);
          let refreshed = 0;
          if (n && dm.search.ready) {
            const companies = dm.companies.manifest.base ? dm.companies.sql() : null;
            const ids = await layer.affectedIds(c, dm.store.visibleSql(), companies);
            const total = dm.search.manifest.rows || 1;
            if (ids > total * 0.3 || dm.search.manifest.delta.length >= 50) {
              stage(AI_CLEAN_STAGES[4]!, `Rebuilding the search table with ${short(n)} cleaned values (${short(ids)} people)`, from + span / 3);
              await dm.search.build(c, dm.store.visibleSql(), companies, (sql) =>
                runWithProgress(c, sql, (q) => stage(AI_CLEAN_STAGES[4]!, `Rebuilding the search table${q.percent !== null ? ` · ${Math.round(q.percent)}%` : ""}`, from + (span / 3) * (1 + (q.percent ?? 0) / 50)), { shouldStop: stop }),
              );
            } else if (ids) {
              stage(AI_CLEAN_STAGES[4]!, `Updating ${short(ids)} people in the search table`, from + span / 2);
              await dm.search.refresh(c, "aic_ids", dm.store.visibleSql(), companies);
            }
            refreshed = ids;
          }
          await c.run("drop table if exists aic_ids");
          return { changed: n, refreshed, flags };
        }),
      );
      p.applied = res;
      return res;
    };

    // ------------------------------------------------------------------ the run
    // Each phase's length goes to climbOS's log (and the job's progress), so a slow one shows which.
    const took = (p.took ??= {});
    let phaseAt = Date.now();
    const timed = (ph: Phase | "move") => {
      const secs = Math.round((Date.now() - phaseAt) / 100) / 10;
      took[ph] = Math.round(((took[ph] ?? 0) + secs) * 10) / 10;
      deps.log?.info("directory ai clean-up: phase done", { job: job.id, phase: ph, secs, total_secs: took[ph] });
      phaseAt = Date.now();
    };
    try {
      const at = (ph: Phase) => PHASES.indexOf(p.phase) <= PHASES.indexOf(ph);
      const next = async (ph: Phase) => {
        timed(p.phase);
        p.phase = ph;
        await save();
      };
      // 0. Machine results still in Postgres go to the cache first (the one-time move for an older install, or rows a
      // teammate's older climbOS synced in), so every step after reads one place.
      if (p.move ? p.move.step !== "done" : await machineRowsLeft(db)) {
        p.move ??= freshMove();
        const done = await moveToCache({
          db,
          cache: vc,
          connect: () => dm.connect(),
          progress: p.move,
          save: () => save(true),
          onStage: (detail, fraction) => stage(mode === "apply" ? AI_CLEAN_STAGES[4]! : AI_CLEAN_STAGES[0]!, detail, fraction * (mode === "apply" ? 90 : 5)),
          stop,
          log: deps.log,
        });
        timed("move");
        if (!done) throw new Error("stopped");
      }
      if (mode === "run") {
        if (at("collect")) {
          await collect();
          if (stop()) throw new Error("stopped");
          await next("rules");
        }
        if (at("rules")) {
          await rules();
          await junk();
          if (stop()) throw new Error("stopped");
          await next("apply1");
        }
        if (at("apply1")) {
          await apply(30, 5);
          await next("models");
        }
        if (at("models")) {
          await modelStep();
          if (stop()) throw new Error("stopped");
          await next("apply2");
        }
        if (at("apply2")) {
          await apply(75, 5);
          await next("qwen");
        }
        if (at("qwen")) {
          await qwenStep();
          if (stop()) throw new Error("stopped");
          await next("final");
        }
      }
      await apply(95, 5);
      timed("final");
      clearInterval(tick);
      await lastWrite;
      if (!p.history.includes(p.stage)) p.history.push(p.stage);
      const secs = Math.round((Date.now() - t0) / 1000);
      const fixed = fieldsOn.reduce((n, f) => n + (p.fields[f]?.auto ?? 0), 0);
      const review = fieldsOn.reduce((n, f) => n + (p.fields[f]?.review ?? 0), 0);
      p.stage = "Done";
      p.percent = 100;
      p.paused = null;
      p.detail =
        mode === "apply"
          ? `Searches updated: ${short(p.applied?.changed ?? 0)} values changed, ${short(p.applied?.flags ?? 0)} rows flagged`
          : `${short(fixed)} values fixed automatically, ${short(review)} to review, ${short(p.applied?.flags ?? 0)} rows flagged · ${secs} s`;
      await db.query("update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null, finished_at = now(), updated_at = now() where id = $1 and status = 'running'", [
        job.id,
        JSON.stringify(p),
      ]);
      rmSync(work, { recursive: true, force: true });
      deps.log?.info("directory ai clean-up done", { job: job.id, mode, secs, took: p.took, fields: p.fields });
    } catch (e) {
      clearInterval(tick);
      await lastWrite;
      // What's worked out and still in memory goes to the cache (a stop or a quit carries on from it).
      await flushCache().catch((err: unknown) => deps.log?.warn("directory ai clean-up: couldn't save the last results", { job: job.id, error: String(err) }));
      const message = e instanceof Error ? e.message : String(e);
      if (stopped) {
        // Staff stopped it: what's done stays (every value saved is reused), the work files go.
        rmSync(work, { recursive: true, force: true });
        return;
      }
      if (helpers.abortSignal?.aborted) {
        p.stage = "Paused";
        p.detail = "climbOS closed. The clean-up carries on from here when climbOS opens again.";
        await db.query("update public.directory_jobs set status = 'queued', progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", [job.id, JSON.stringify(p)]);
        throw new Error("Paused while climbOS closes; it carries on at the next launch.");
      }
      const final = helpers.job.attempts >= helpers.job.max_attempts;
      deps.log?.warn("directory ai clean-up failed", { job: job.id, final, error: message });
      await db.query(
        "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb, finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
        [job.id, final ? "failed" : "queued", message, JSON.stringify(p)],
      );
      if (!final) throw e;
    }
  };
}

export { JUNK_REASONS };
