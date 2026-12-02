import type { LocalPg } from "../../local-supabase/pg";
import { RestError, type RpcCaller, type RpcOverride } from "../../local-supabase/rest";
import { CLEAN_FIELDS, JUNK_LABELS, JUNK_REASONS, type CleanField, type JunkReason } from "@climbos/leads/directory-clean";
import type { DuckDBConnection } from "../duck";
import { lit, rows } from "../duck";
import type { DirectoryModel } from "../merged";
import { parseJson } from "./cache";
import { effectiveSql, loadDecided, loadScopes, scopeCovers, type Scope } from "./effective";
import { cleanSwitches, queueAiClean, type CleanSwitches } from "./job";
import { AI_CLEAN_SETTING } from "./schema";

// Admin › Directory › AI clean-up, answered by the engine (Mac app only):
//   climbos_directory_ai_clean_status   switches, counts per field, junk counts, each dataset's last run
//   climbos_directory_ai_clean_review   the review list of one field (or junk), most-used values first
//   climbos_directory_ai_clean_decide   accept or reject: chosen values, or all of a field above a confidence
//   climbos_directory_ai_clean_undo     undo applied suggestions: a field, a dataset's, a run's batch or chosen values
//   climbos_directory_ai_clean_switch   a field (or junk, or Qwen) on or off
//   climbos_directory_ai_clean_start    a run for a dataset or the whole directory
// Every change queues one apply job (searches catch up in the background, with a bar). Platform staff only.
//
// The machine's results are in the value cache (Parquet, cache.ts); people's decisions in Postgres (effective.ts). A
// decision on chosen values is one Postgres row per value (copied from the cache when it isn't there yet); a bulk one
// (a field's, a dataset's or a run's fixes undone, everything above a confidence accepted) is one row of
// public.directory_clean_scopes however many values it covers. Lists and counts are read with DuckDB.

export type AiCleanRpcDeps = {
  pg: LocalPg;
  model: DirectoryModel;
  requireAdmin: (caller: RpcCaller, owner?: boolean) => Promise<string>;
  /** Which local models this Mac has (for the page's note), when known. */
  modelsInstalled?: () => Promise<{ embed: boolean; entities: boolean; llm: boolean } | null>;
};

const FIELDS = [...CLEAN_FIELDS, "junk"] as const;
type Field = (typeof FIELDS)[number];
const isField = (v: unknown): v is Field => typeof v === "string" && (FIELDS as readonly string[]).includes(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const keysOf = (v: unknown): string[] | null =>
  Array.isArray(v) ? [...new Set(v.map((x) => String(x ?? "")).filter((x) => x && x.length <= 800))].slice(0, 5000) : null;
const conf = (v: unknown): number | null => (typeof v === "number" && v >= 0 && v <= 1 ? v : typeof v === "string" && v.trim() && Number(v) >= 0 && Number(v) <= 1 ? Number(v) : null);

export function aiCleanRpc(deps: AiCleanRpcDeps): [string, RpcOverride][] {
  const db = deps.pg.db;
  const apply = (me: string) => queueAiClean(db, { mode: "apply", requested_by: me });

  const withConn = async <T>(fn: (c: DuckDBConnection) => Promise<T>): Promise<T> => {
    const c = await deps.model.connect();
    try {
      return await fn(c);
    } finally {
      c.closeSync();
    }
  };
  const cache = () => deps.model.clean.cache;
  const workRoot = () => deps.model.clean.workRoot;
  /** Every value of `field` (or all) with its status once decisions count, on `c` (decisions loaded into aic_dec). */
  const effective = async (c: DuckDBConnection, field: CleanField | null) => {
    await loadDecided(db, c, workRoot(), { field });
    return effectiveSql(cache(), await loadScopes(db), "aic_dec", field);
  };

  // The counts per field and status: one DuckDB pass, kept until the cache or a decision changes (or 15 s, for
  // decisions that came from a teammate).
  let counted: { version: number; at: number; rows: { field: CleanField; status: string; n: number; rows: number }[] } | null = null;
  const forget = () => (counted = null);
  const valueCounts = async () => {
    if (counted && counted.version === cache().version && Date.now() - counted.at < 15_000) return counted.rows;
    const version = cache().version;
    const out = await withConn(async (c) =>
      rows<{ field: CleanField; status: string; n: number; rows: number }>(c, `select field, status, count(*)::bigint as n, coalesce(sum(rows_seen), 0)::bigint as rows from ${await effective(c, null)} group by all`),
    );
    counted = { version, at: Date.now(), rows: out };
    return out;
  };

  const status: RpcOverride = async (_a, caller) => {
    await deps.requireAdmin(caller);
    const sw = await cleanSwitches(db);
    const vals = await valueCounts();
    const junk = (await db.query<{ status: string; n: number; rows: number }>("select status, count(*)::integer as n, coalesce(sum(rows_seen), 0)::bigint as rows from climbos_local.directory_clean_junk group by 1")).rows;
    const tally = (list: { status: string; n: number; rows: number }[]) => {
      const by = (s: string) => list.find((x) => x.status === s);
      return {
        auto: Number(by("auto")?.n ?? 0),
        accepted: Number(by("accepted")?.n ?? 0),
        review: Number(by("review")?.n ?? 0),
        rejected: Number(by("rejected")?.n ?? 0),
        undone: Number(by("undone")?.n ?? 0),
        unsure: Number(by("none")?.n ?? 0),
        rows_fixed: Number(by("auto")?.rows ?? 0) + Number(by("accepted")?.rows ?? 0),
      };
    };
    const fields = Object.fromEntries(CLEAN_FIELDS.map((f) => [f, tally(vals.filter((v) => v.field === f))]));
    const flagged = deps.model.clean.flagsFile() ? await countFlags(deps.model) : 0;
    const datasets = (
      await db.query<{ id: string; name: string; status: string; job_id: string | null; job_status: string | null; progress: Record<string, unknown> | null; finished_at: string | null; error: string | null }>(
        `select d.id, d.name, d.status, j.id as job_id, j.status as job_status, j.progress, j.finished_at, j.error
           from public.directory_datasets d
           left join lateral (select id, status, progress, finished_at, error from public.directory_jobs
             where kind = 'directory_ai_clean' and dataset_id = d.id order by created_at desc limit 1) j on true
          order by d.created_at desc limit 200`,
      )
    ).rows;
    const jobs = (
      await db.query("select id, dataset_id, status, progress, started_at, payload from public.directory_jobs where kind = 'directory_ai_clean' and status in ('queued', 'running') order by created_at")
    ).rows;
    return {
      switches: sw,
      models: (await deps.modelsInstalled?.().catch(() => null)) ?? null,
      fields,
      junk: { ...tally(junk), flagged_rows: flagged },
      datasets,
      jobs,
    };
  };

  const review: RpcOverride = async (a, caller) => {
    await deps.requireAdmin(caller);
    const field = a.field;
    if (!isField(field)) throw new RestError(400, "22023", "Choose a field.");
    const lim = Math.min(Math.max(Math.floor(Number(a.lim) || 50), 1), 200);
    const offset = Math.max(Math.floor(Number(a.offset) || 0), 0);
    // "applied": applied on their own or accepted (what undo takes back).
    const st = typeof a.status === "string" && ["review", "applied", "auto", "accepted", "rejected", "undone"].includes(a.status) ? a.status : "review";
    const sts = st === "applied" ? ["auto", "accepted"] : [st];
    if (field === "junk") {
      const total = (await db.query<{ n: number }>("select count(*)::integer as n from climbos_local.directory_clean_junk where status = any($1::text[])", [sts])).rows[0]!.n;
      const items = (
        await db.query<{ reason: JunkReason; value_key: string; confidence: number; rows_seen: number; cleaned_by: string; person_score: number | null }>(
          "select reason, value_key, confidence, rows_seen, cleaned_by, person_score from climbos_local.directory_clean_junk where status = any($1::text[]) order by rows_seen desc, value_key limit $2 offset $3",
          [sts, lim, offset],
        )
      ).rows.map((r) => ({
        key: `${r.reason}|${r.value_key}`,
        value: r.reason === "role_only" || r.reason === "role_named" ? `${r.value_key}@…` : r.value_key,
        suggestion: { flag: JUNK_LABELS[r.reason] ?? r.reason },
        confidence: r.confidence,
        cleaned_by: r.cleaned_by,
        model: "rules",
        reason: JUNK_LABELS[r.reason] ?? r.reason,
        rows: r.rows_seen,
        examples: [],
      }));
      return { total, items };
    }
    return withConn(async (c) => {
      const eff = await effective(c, field);
      const where = `status in (${sts.map(lit).join(", ")})`;
      const total = Number((await rows<{ n: number }>(c, `select count(*) as n from ${eff} e where ${where}`))[0]!.n);
      const items = (
        await rows<{ value_key: string; value: string; suggestion: string | null; confidence: number; cleaned_by: string; model: string; reason: string | null; rows_seen: number; context: string | null; first_dataset: string | null }>(
          c,
          `select value_key, value, suggestion, confidence, cleaned_by, model, reason, rows_seen, context, first_dataset from ${eff} e
            where ${where} order by rows_seen desc, confidence desc, value_key limit ${lim} offset ${offset}`,
        )
      ).map((r) => ({
        key: r.value_key,
        value: r.value,
        suggestion: parseJson(r.suggestion),
        confidence: Number(r.confidence),
        cleaned_by: r.cleaned_by,
        model: r.model,
        reason: r.reason,
        rows: Number(r.rows_seen),
        examples: parseJson<{ examples?: string[] }>(r.context)?.examples ?? [],
        first_dataset: r.first_dataset,
      }));
      return { total, items };
    });
  };

  /**
   * Values the cache has (with their status once decisions count) that aren't a Postgres row yet, written as `status`
   * decisions. `where` narrows them (on alias e). Returns how many.
   */
  const decideFromCache = async (field: CleanField | null, keys: string[], where: string, to: string, me: string): Promise<number> => {
    if (!keys.length) return 0;
    const found = await withConn(async (c) => {
      const eff = await effective(c, field);
      return rows<Record<string, unknown>>(
        c,
        `select field, value_key, value, suggestion, context, cleaned_by, confidence, model, pipeline, stage, reason, rows_seen, first_dataset, run_id, batch
           from ${eff} e where e.value_key in (${keys.map(lit).join(", ")}) and ${where}`,
      );
    });
    let n = 0;
    for (let i = 0; i < found.length; i += 1000) {
      const part = found.slice(i, i + 1000).map((r) => ({ ...r, suggestion: parseJson(r.suggestion), context: parseJson(r.context) ?? {}, rows_seen: Math.min(2 ** 31 - 1, Number(r.rows_seen)) }));
      const r = await db.query(
        `insert into public.directory_clean_values (field, value_key, value, suggestion, context, cleaned_by, confidence, model, pipeline, stage, status, reason, rows_seen, first_dataset, run_id, batch, decided_by, decided_at, updated_at)
         select field, value_key, value, suggestion, coalesce(context, '{}'::jsonb), cleaned_by, confidence, model, pipeline, stage, $2, reason, rows_seen, first_dataset, run_id, batch, $3::uuid, now(), now()
           from jsonb_to_recordset($1::jsonb) as x(field text, value_key text, value text, suggestion jsonb, context jsonb, cleaned_by text, confidence real, model text, pipeline text,
             stage smallint, reason text, rows_seen integer, first_dataset uuid, run_id uuid, batch smallint)
         on conflict (field, value_key) do update set status = excluded.status, decided_by = excluded.decided_by, decided_at = excluded.decided_at, updated_at = now()`,
        [JSON.stringify(part), to, me],
      );
      n += r.affectedRows ?? 0;
    }
    return n;
  };

  /** Records a bulk decision when it covers anything here; returns how many values it covers. */
  const addScope = async (s: Omit<Scope, "id" | "at" | "decided_by">, me: string): Promise<number> => {
    const scope: Scope = { ...s, id: "", decided_by: me, at: Date.now() };
    const matched = await withConn(async (c) => Number((await rows<{ n: number }>(c, `select count(*) as n from ${await effective(c, s.field)} e where ${scopeCovers(scope, "e")}`))[0]!.n));
    if (!matched) return 0;
    await db.query(
      `insert into public.directory_clean_scopes (kind, field, dataset_id, run_id, batch, min_confidence, matched, decided_by, decided_at)
       values ($1, $2, $3::uuid, $4::uuid, $5, $6, $7, $8::uuid, to_timestamp($9::double precision / 1000))`,
      [s.kind, s.field, s.dataset_id, s.run_id, s.batch, s.min_confidence, matched, me, scope.at],
    );
    return matched;
  };

  const decide: RpcOverride = async (a, caller) => {
    const me = await deps.requireAdmin(caller);
    const field = a.field;
    if (!isField(field)) throw new RestError(400, "22023", "Choose a field.");
    if (a.decision !== "accept" && a.decision !== "reject") throw new RestError(400, "22023", "Accept or reject.");
    const to = a.decision === "accept" ? "accepted" : "rejected";
    const keys = keysOf(a.keys);
    const min = conf(a.min_confidence);
    if (!keys?.length && min === null) throw new RestError(400, "22023", "Choose values, or a confidence to accept above.");
    let changed = 0;
    if (field === "junk") {
      const pairs = (keys ?? []).map((k) => k.split("|")).filter((x) => (JUNK_REASONS as readonly string[]).includes(x[0]!));
      const r = keys?.length
        ? await db.query(
            `update climbos_local.directory_clean_junk set status = $1, decided_by = $2, decided_at = now(), updated_at = now()
              where (reason, value_key) in (select x->>0, x->>1 from jsonb_array_elements($3::jsonb) x)`,
            [to, me, JSON.stringify(pairs.map((x) => [x[0], x.slice(1).join("|")]))],
          )
        : await db.query("update climbos_local.directory_clean_junk set status = $1, decided_by = $2, decided_at = now(), updated_at = now() where status = 'review' and confidence >= $3", [to, me, min]);
      changed = r.affectedRows ?? 0;
    } else if (keys?.length) {
      // Values already in Postgres (decided before, or not moved to the cache yet) change in place; the rest are copied
      // from the cache as decisions.
      const r = await db.query<{ value_key: string }>(
        "update public.directory_clean_values set status = $1, decided_by = $2, decided_at = now(), updated_at = now() where field = $3 and value_key = any($4::text[]) and suggestion is not null returning value_key",
        [to, me, field, keys],
      );
      const done = new Set(r.rows.map((x) => x.value_key));
      changed = done.size + (await decideFromCache(field, keys.filter((k) => !done.has(k)), "e.suggestion is not null", to, me));
    } else {
      // Everything waiting above a confidence: one bulk decision (it covers what waits now, here and on teammates' Macs).
      changed = await addScope({ kind: a.decision, field, dataset_id: null, run_id: null, batch: null, min_confidence: min }, me);
    }
    forget();
    const job_id = changed ? await apply(me) : null;
    return { changed, job_id };
  };

  const undo: RpcOverride = async (a, caller) => {
    const me = await deps.requireAdmin(caller);
    const field = a.field === undefined || a.field === null ? null : a.field;
    if (field !== null && !isField(field)) throw new RestError(400, "22023", "Unknown field.");
    const dataset = typeof a.dataset_id === "string" && UUID.test(a.dataset_id) ? a.dataset_id : null;
    const run = typeof a.run_id === "string" && UUID.test(a.run_id) ? a.run_id : null;
    const batch = Number.isInteger(Number(a.batch)) && Number(a.batch) >= 1 && Number(a.batch) <= 3 ? Number(a.batch) : null;
    const keys = keysOf(a.keys);
    if (!field && !dataset && !run && !keys?.length) throw new RestError(400, "22023", "Choose what to undo.");
    let changed = 0;
    if (field !== "junk") {
      const valueField = field as CleanField | null;
      // People's earlier decisions (and, with chosen values, rows not moved to the cache yet) change in place.
      const conds = [keys?.length ? "status in ('auto', 'accepted')" : "status = 'accepted'"];
      const params: unknown[] = [me];
      const add = (sql: string, v: unknown) => {
        params.push(v);
        conds.push(sql.replace("$?", `$${params.length}`));
      };
      if (valueField) add("field = $?", valueField);
      if (dataset) add("first_dataset = $?::uuid", dataset);
      if (run) add("run_id = $?::uuid", run);
      if (batch) add("batch = $?", batch);
      if (keys?.length) add("value_key = any($?::text[])", keys);
      const r = await db.query<{ value_key: string }>(
        `update public.directory_clean_values set status = 'undone', decided_by = $1, decided_at = now(), updated_at = now() where ${conds.join(" and ")} returning value_key`,
        params,
      );
      changed += r.rows.length;
      const filters = [
        "e.status in ('auto', 'accepted')",
        ...(dataset ? [`e.first_dataset = ${lit(dataset)}`] : []),
        ...(run ? [`e.run_id = ${lit(run)}`] : []),
        ...(batch ? [`e.batch = ${batch}`] : []),
      ];
      if (keys?.length) {
        const done = new Set(r.rows.map((x) => x.value_key));
        changed += await decideFromCache(valueField, keys.filter((k) => !done.has(k)), filters.join(" and "), "undone", me);
      } else {
        // A field's, a dataset's or a run's fixes: one bulk decision.
        changed += await addScope({ kind: "undo", field: valueField, dataset_id: dataset, run_id: run, batch, min_confidence: null }, me);
      }
    }
    if (field === "junk" || (!field && (dataset || run))) {
      const conds = ["status in ('auto', 'accepted')"];
      const params: unknown[] = [me];
      if (dataset) params.push(dataset), conds.push(`first_dataset = $${params.length}::uuid`);
      if (run) params.push(run), conds.push(`run_id = $${params.length}::uuid`);
      if (field === "junk" && keys?.length) {
        params.push(JSON.stringify(keys.map((k) => k.split("|")).map((x) => [x[0], x.slice(1).join("|")])));
        conds.push(`(reason, value_key) in (select x->>0, x->>1 from jsonb_array_elements($${params.length}::jsonb) x)`);
      }
      const r = await db.query(`update climbos_local.directory_clean_junk set status = 'undone', decided_by = $1, decided_at = now(), updated_at = now() where ${conds.join(" and ")}`, params);
      changed += r.affectedRows ?? 0;
    }
    forget();
    const job_id = changed ? await apply(me) : null;
    return { changed, job_id };
  };

  const toggle: RpcOverride = async (a, caller) => {
    const me = await deps.requireAdmin(caller);
    const key = a.field;
    if (typeof key !== "string" || !([...CLEAN_FIELDS, "junk", "qwen"] as string[]).includes(key) || typeof a.on !== "boolean") throw new RestError(400, "22023", "Choose a field and on or off.");
    const next: CleanSwitches = { ...(await cleanSwitches(db)), [key]: a.on };
    await db.query(
      "insert into public.platform_settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value, updated_at = now()",
      [AI_CLEAN_SETTING, JSON.stringify(next)],
    );
    // Qwen only changes later runs; a field changes what searches show now.
    const job_id = key === "qwen" ? null : await apply(me);
    return { switches: next, job_id };
  };

  const start: RpcOverride = async (a, caller) => {
    const me = await deps.requireAdmin(caller);
    const dataset = typeof a.dataset_id === "string" && UUID.test(a.dataset_id) ? a.dataset_id : null;
    if (a.dataset_id && !dataset) throw new RestError(400, "22023", "Choose a dataset.");
    if (dataset && !(await db.query("select 1 from public.directory_datasets where id = $1 and status = 'ready'", [dataset])).rows.length) throw new RestError(400, "22023", "That dataset isn't imported yet.");
    return { job_id: await queueAiClean(db, { dataset_id: dataset, mode: "run", requested_by: me }) };
  };

  return [
    ["climbos_directory_ai_clean_status", status],
    ["climbos_directory_ai_clean_review", review],
    ["climbos_directory_ai_clean_decide", decide],
    ["climbos_directory_ai_clean_undo", undo],
    ["climbos_directory_ai_clean_switch", toggle],
    ["climbos_directory_ai_clean_start", start],
  ];
}

async function countFlags(model: DirectoryModel): Promise<number> {
  const f = model.clean.flagsSql();
  if (!f) return 0;
  const c = await model.connect();
  try {
    const r = await c.runAndReadAll(`select count(*) as n from ${f}`);
    return Number(r.getRowObjectsJS()[0]?.n ?? 0);
  } finally {
    c.closeSync();
  }
}
