import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { BLOCKED_COUNTRIES } from "@climbos/leads/directory";
import { suggestMapping } from "@climbos/leads/directory-fields";
import { lit, rows, type DuckDBConnection } from "./duck";
import { short } from "./import";
import { MERGE_FIELDS, PROV_TYPE } from "./model";
import type { DirectoryModel } from "./merged";
import { fillFieldLookups, LOOKUPS_SQL, planColumns } from "./normalise";

// Promoting kept columns (owner, 2026-12-02): files imported before the Job
// start date and Geo location targets existed could only keep those columns
// "as extra" (Apollo's job_start_date and person_location_geojson). This
// one-time background Directory job (kind directory_promote_extras) finds
// such kept columns among the source rows, reads their values exactly as an
// import would (directory-fields: the precision of a date, the rounding of a
// location, a missing city, region or country filled from the coordinates
// with the lower-trust "geo:" source), and adds them as supplementary source
// rows of the same dataset, row and source token. Source rows themselves
// never change. The people they belong to are marked changed and the rebuild
// re-merges them (incremental, or full past 30% of the directory), so "Which
// source wins" decides as for any other value. A flag file beside the
// directory keeps it to once (PROMOTE_VERSION).

export const PROMOTE_VERSION = 1;
const FLAG = "promote-extras.json";

export type PromoteResult = { keys: { job_start: string[]; geo: string[] }; rows: number; people: number; jobStart: number; geo: number; places: number; rejected: number };

/** Kept columns (extra keys) that are a job start date or a geo location, by the import's own suggestions. */
export function promotableKeys(keys: readonly string[]): { job_start: string[]; geo: string[] } {
  const { suggestions } = suggestMapping(keys, []);
  return {
    job_start: suggestions.filter((s) => s.target === "job_start").map((s) => s.header),
    geo: suggestions.filter((s) => s.target === "geo").map((s) => s.header),
  };
}

export function promoteDone(root: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(root, FLAG), "utf8")) as { version?: number }).version === PROMOTE_VERSION;
  } catch {
    return false;
  }
}

/** Queues the job once (when it hasn't run at this version and nothing like it waits). Returns its id, or null. */
export async function queuePromoteExtras(db: PGlite, root: string, opts: { dispatch?: boolean } = {}): Promise<string | null> {
  if (promoteDone(root)) return null;
  const waiting = await db.query<{ id: string }>("select id from public.directory_jobs where kind = 'directory_promote_extras' and status in ('queued', 'running')");
  if (waiting.rows[0]) return waiting.rows[0].id;
  const id = (
    await db.query<{ id: string }>(
      "insert into public.directory_jobs (kind, payload, progress) values ('directory_promote_extras', '{}'::jsonb, $1::jsonb) returning id",
      [JSON.stringify({ stage: "Waiting to start", detail: "Looking for job start dates and geo locations kept as extras", percent: 0 })],
    )
  ).rows[0]!.id;
  if (opts.dispatch !== false) await db.query("select public.dispatch_directory_job($1::uuid)", [id]).catch(() => undefined);
  return id;
}

const jsonPath = (k: string) => lit(`$."${k.replace(/"/g, '\\"')}"`);

/**
 * Finds kept job start and geo columns and writes their values as supplementary source rows. Returns what it
 * promoted; the caller re-merges the marked people.
 */
export async function promoteExtras(model: DirectoryModel, c: DuckDBConnection, onProgress: (detail: string, percent: number) => void): Promise<PromoteResult> {
  const out: PromoteResult = { keys: { job_start: [], geo: [] }, rows: 0, people: 0, jobStart: 0, geo: 0, places: 0, rejected: 0 };
  const files = model.sourceFiles().filter((f) => !/\/promote-v\d+-/.test(f));
  if (!files.length) return out;
  onProgress("Looking for kept columns", 5);
  // Every extra key once (source rows keep each row's extra as JSON text).
  const keys = (await rows<{ k: string }>(c, `select distinct unnest(json_keys(extra)) as k from ${model.sourcesSql()} where extra is not null and extra <> '{}'`)).map((r) => r.k);
  out.keys = promotableKeys(keys);
  if (!out.keys.job_start.length && !out.keys.geo.length) return out;
  const js = out.keys.job_start.length ? `coalesce(${out.keys.job_start.map((k) => `json_extract_string(s.extra, ${jsonPath(k)})`).join(", ")})` : "null::varchar";
  const geo = out.keys.geo.length ? `coalesce(${out.keys.geo.map((k) => `json_extract_string(s.extra, ${jsonPath(k)})`).join(", ")})` : "null::varchar";
  onProgress(`Reading ${[...out.keys.job_start, ...out.keys.geo].join(" and ")}`, 15);
  // The rows that kept a value the field doesn't have yet.
  await c.run(`create or replace temp table pe_rows as
    select s.person_id, s.dataset_id, s.row, s.imported_at, s.city, s.state, s.country,
      coalesce(s.tok, s.tk.email, s.tk.linkedin_url, s.tk.full_name) as tok,
      case when s.job_start_date is null then nullif(trim(${js}), '') end as f_job_start,
      case when s.geo is null then nullif(trim(${geo}), '') end as geo_raw,
      s.country as f_country
    from ${model.sourcesSql()} s
    where s.person_id is not null and ((s.job_start_date is null and ${js} is not null) or (s.geo is null and ${geo} is not null))`);
  // Read them as an import does: the same lookups and parsers (normalise.ts fillFieldLookups).
  await c.run(LOOKUPS_SQL);
  await c.run("create or replace temp table chunk_keys as select f_job_start, geo_raw, f_country from pe_rows");
  const plan = planColumns({ "0": "job_start", "1": "geo" }, ["job_start", "geo"]);
  await fillFieldLookups(c, plan);
  onProgress("Working out places from coordinates", 35);
  const geoTok = "'geo:' || p.tok";
  const blocked = `[${[...BLOCKED_COUNTRIES].map(lit).join(", ")}]::varchar[]`;
  await c.run(`create or replace temp table pe_out as
    select p.person_id, p.dataset_id, p.row, p.imported_at, p.tok,
      lj.value as job_start_date, coalesce(lj.bad, false) as js_bad,
      lg.value as geo, coalesce(lg.bad, false) as geo_bad,
      case when p.city is null and p.state is null and gp.city is not null and gp.cc = coalesce(p.country, gp.cc) then gp.city end as city,
      case when p.city is null and p.state is null and gp.city is not null and gp.cc = coalesce(p.country, gp.cc) then gp.region end as state,
      case when p.country is null then gp.cc end as country
    from pe_rows p
    left join lk_jobstart lj on lj.raw = p.f_job_start
    left join lk_geo lg on lg.raw = p.geo_raw and lg.ctry = coalesce(p.f_country, '')
    left join lk_geoplace gp on gp.lat = lg.lat and gp.lng = lg.lng`);
  const [n] = await rows<{ rows: number; people: number; js: number; geo: number; places: number; bad: number }>(c,
    `select count(*) filter (where job_start_date is not null or geo is not null) as rows, count(distinct person_id) filter (where job_start_date is not null or geo is not null) as people,
       count(job_start_date) as js, count(geo) as geo, count(*) filter (where city is not null or country is not null) as places, count(*) filter (where js_bad or geo_bad) as bad from pe_out`);
  Object.assign(out, { rows: Number(n!.rows), people: Number(n!.people), jobStart: Number(n!.js), geo: Number(n!.geo), places: Number(n!.places), rejected: Number(n!.bad) });
  if (!out.rows) return out;
  onProgress(`Adding ${short(out.rows)} values as source rows`, 45);
  const tk = `{${MERGE_FIELDS.map((f) => `'${f}': ${["city", "state", "country"].includes(f) ? `case when ${f} is not null then ${geoTok} end` : "null::varchar"}`).join(", ")}}::${PROV_TYPE}`;
  const datasets = (await rows<{ d: string }>(c, "select distinct dataset_id as d from pe_out where job_start_date is not null or geo is not null")).map((r) => r.d);
  for (const ds of datasets) {
    const dir = join(model.sourceRoot, `ds=${ds}`);
    // A run stopped half way leaves its files: they go before the new ones are written.
    for (const f of existsSync(dir) ? readdirSync(dir) : []) if (f.startsWith(`promote-v${PROMOTE_VERSION}-`)) rmSync(join(dir, f), { force: true });
    const file = join(dir, `promote-v${PROMOTE_VERSION}-${Date.now()}.parquet`);
    await c.run(`copy (
        select p.person_id, p.dataset_id, p.row, p.imported_at,
          ${MERGE_FIELDS.map((f) => (["job_start_date", "geo", "city", "state", "country"].includes(f) ? `p.${f}` : `null::varchar as ${f}`)).join(", ")},
          p.tok, ${tk} as tk, coalesce(list_contains(${blocked}, p.country), false) as region_blocked, '{}' as extra
        from pe_out p where p.dataset_id = ${lit(ds)} and (p.job_start_date is not null or p.geo is not null)
      ) to ${lit(`${file}.tmp`)} (format parquet, compression zstd)`);
    renameSync(`${file}.tmp`, file);
  }
  await model.markDirty(c, "(select distinct person_id as id from pe_out where job_start_date is not null or geo is not null)");
  await c.run("drop table if exists pe_rows; drop table if exists pe_out; drop table if exists chunk_keys");
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The directory_promote_extras job: promote, then re-merge the people it touched, with a live bar. */
export function makeLocalPromoteExtras(deps: { db: PGlite; model: DirectoryModel; progressEveryMs?: number }) {
  return async (payload: unknown, helpers: { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal }): Promise<void> => {
    const id = (payload as { directory_job_id?: unknown } | null)?.directory_job_id;
    if (typeof id !== "string" || !UUID.test(id)) return;
    const db = deps.db;
    const job = (
      await db.query<{ id: string }>(
        `update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_promote_extras' and status in ('queued', 'running') returning id`,
        [id],
      )
    ).rows[0];
    if (!job) return;
    const root = deps.model.store.root;
    const p = { stage: "Looking for kept columns", detail: "Starting", percent: 0, history: [] as string[] };
    let stopped = false;
    let lastWrite = Promise.resolve();
    const save = async () => {
      const r = await db.query<{ status: string }>("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", [job.id, JSON.stringify(p)]);
      if (r.rows[0]?.status !== "running") stopped = true;
    };
    const tick = setInterval(() => (lastWrite = lastWrite.then(save).catch(() => {})), deps.progressEveryMs ?? 500);
    const t0 = Date.now();
    const stage = (s: string, detail: string, percent: number) => {
      if (p.stage !== s && !p.history.includes(p.stage)) p.history.push(p.stage);
      const secs = Math.round((Date.now() - t0) / 1000);
      p.stage = s;
      p.detail = `${detail}${secs >= 5 ? ` · ${secs} s so far` : ""}`;
      p.percent = Math.round(percent * 10) / 10;
    };
    try {
      const found = await deps.model.store.withLock(async () => {
        const c = await deps.model.connect();
        try {
          return await promoteExtras(deps.model, c, (detail, percent) => stage(percent < 45 ? "Looking for kept columns" : "Adding values", detail, percent * 0.4));
        } finally {
          c.closeSync();
        }
      });
      let detail = "No job start dates or geo locations were kept as extras: nothing to promote";
      if (found.rows) {
        const r = await deps.model.rebuild({
          mode: "auto",
          every: deps.progressEveryMs,
          shouldStop: () => stopped || !!helpers.abortSignal?.aborted,
          onProgress: (s, d, percent) => stage(`Updating people: ${s.toLowerCase()}`, d, 40 + percent * 0.6),
        });
        detail = [
          found.jobStart ? `${short(found.jobStart)} job start dates` : "",
          found.geo ? `${short(found.geo)} geo locations` : "",
          found.places ? `${short(found.places)} places filled from coordinates` : "",
        ].filter(Boolean).join(", ") + ` promoted for ${short(found.people)} people (${r.mode === "full" ? "full rebuild" : `${short(r.remerged)} re-merged`})` +
          (found.rejected ? `; ${short(found.rejected)} values left out (unreadable, in the future or before 1950)` : "");
      }
      clearInterval(tick);
      await lastWrite;
      writeFileSync(join(root, FLAG), JSON.stringify({ version: PROMOTE_VERSION, at: new Date().toISOString(), ...found }, null, 2));
      const done = { ...p, stage: "Done", percent: 100, detail, ...found };
      await db.query(
        "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, finished_at = now(), updated_at = now() where id = $1 and status = 'running'",
        [job.id, JSON.stringify(done)],
      );
    } catch (e) {
      clearInterval(tick);
      await lastWrite;
      if (stopped) return;
      const final = helpers.job.attempts >= helpers.job.max_attempts;
      await db.query(
        "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb, finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
        [job.id, helpers.abortSignal?.aborted ? "queued" : final ? "failed" : "queued", e instanceof Error ? e.message : String(e), JSON.stringify(p)],
      );
      if (helpers.abortSignal?.aborted || !final) throw e;
    }
  };
}
