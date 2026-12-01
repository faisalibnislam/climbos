import type { LocalPg } from "../../local-supabase/pg";
import { RestError, type RpcCaller, type RpcOverride } from "../../local-supabase/rest";
import { CLEAN_FIELDS, JUNK_LABELS, JUNK_REASONS, type CleanField, type JunkReason } from "@climbos/leads/directory-clean";
import type { DirectoryModel } from "../merged";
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

  const status: RpcOverride = async (_a, caller) => {
    await deps.requireAdmin(caller);
    const sw = await cleanSwitches(db);
    const vals = (
      await db.query<{ field: CleanField; status: string; n: number; rows: number }>(
        "select field, status, count(*)::integer as n, coalesce(sum(rows_seen), 0)::bigint as rows from public.directory_clean_values group by 1, 2",
      )
    ).rows;
    const junk = (await db.query<{ status: string; n: number; rows: number }>("select status, count(*)::integer as n, coalesce(sum(rows_seen), 0)::bigint as rows from climbos_local.directory_clean_junk group by 1")).rows;
    const tally = (list: { status: string; n: number; rows: number }[]) => {
      const by = (s: string) => list.find((x) => x.status === s);
      return {
        auto: by("auto")?.n ?? 0,
        accepted: by("accepted")?.n ?? 0,
        review: by("review")?.n ?? 0,
        rejected: by("rejected")?.n ?? 0,
        undone: by("undone")?.n ?? 0,
        unsure: by("none")?.n ?? 0,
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
    const total = (await db.query<{ n: number }>("select count(*)::integer as n from public.directory_clean_values where field = $1 and status = any($2::text[])", [field, sts])).rows[0]!.n;
    const items = (
      await db.query<{ value_key: string; value: string; suggestion: unknown; confidence: number; cleaned_by: string; model: string; reason: string | null; rows_seen: number; context: { examples?: string[] }; first_dataset: string | null }>(
        `select value_key, value, suggestion, confidence, cleaned_by, model, reason, rows_seen, context, first_dataset from public.directory_clean_values
          where field = $1 and status = any($2::text[]) order by rows_seen desc, confidence desc, value_key limit $3 offset $4`,
        [field, sts, lim, offset],
      )
    ).rows.map((r) => ({ key: r.value_key, value: r.value, suggestion: r.suggestion, confidence: r.confidence, cleaned_by: r.cleaned_by, model: r.model, reason: r.reason, rows: r.rows_seen, examples: r.context?.examples ?? [], first_dataset: r.first_dataset }));
    return { total, items };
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
    } else {
      const r = keys?.length
        ? await db.query("update public.directory_clean_values set status = $1, decided_by = $2, decided_at = now(), updated_at = now() where field = $3 and value_key = any($4::text[]) and suggestion is not null", [to, me, field, keys])
        : await db.query("update public.directory_clean_values set status = $1, decided_by = $2, decided_at = now(), updated_at = now() where field = $3 and status = 'review' and confidence >= $4 and suggestion is not null", [to, me, field, min]);
      changed = r.affectedRows ?? 0;
    }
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
      const conds = ["status in ('auto', 'accepted')"];
      const params: unknown[] = [me];
      const add = (sql: string, v: unknown) => {
        params.push(v);
        conds.push(sql.replace("$?", `$${params.length}`));
      };
      if (field) add("field = $?", field);
      if (dataset) add("first_dataset = $?::uuid", dataset);
      if (run) add("run_id = $?::uuid", run);
      if (batch) add("batch = $?", batch);
      if (keys?.length) add("value_key = any($?::text[])", keys);
      const r = await db.query(`update public.directory_clean_values set status = 'undone', decided_by = $1, decided_at = now(), updated_at = now() where ${conds.join(" and ")}`, params);
      changed += r.affectedRows ?? 0;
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
