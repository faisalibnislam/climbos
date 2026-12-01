import type { PGlite } from "@electric-sql/pglite";
import type { LocalPg } from "../local-supabase/pg";
import { lit, rows } from "./duck";
import type { ChangeInput, DirectoryModel } from "./merged";

// Bulk decisions on Admin › Directory › Possible duplicates: "Merge" or "Not the same" for many pairs at once.
//
// Each pair is decided exactly as the single buttons decide it (rpc.ts `decide`): the open pair is claimed
// (status 'open' -> 'merged' / 'separate') and a merge or separate change row is written in the same
// transaction, so the decision syncs to teammates like any other. Merges are then folded in by
// DirectoryModel.applyPending(), whose union-find joins chains (A~B and B~C become one person, keeping the
// smallest id), whatever order the pairs come in.
//
// Safe to run again: a pair that is no longer open is skipped ("already decided"). Before merging, both sides
// of each pair are looked up: a pair whose two records are already one person is closed without a new change
// row ("already one"), and a pair with a side no longer in the directory (erased, or its dataset deleted) is
// left open and skipped ("gone").
//
// Up to BULK_INLINE_MAX pairs run in the request; more run as a directory_bulk_decide job with a live bar. Pairs
// are claimed in chunks of BULK_CHUNK, and the merges are folded in by applyPending's own batches, inside the
// Directory's heavy-job memory cap.
//
// There is no undo: the merged records are rewritten in place (the merged-away record is deleted from the
// people Parquet, its workspace links are rewired to the survivor), and change rows have no "unmerge" kind.

export const BULK_INLINE_MAX = 300;
export const BULK_CHUNK = 500;
/** The most pairs one bulk decision takes (the review list holds at most a few thousand per import). */
export const BULK_MAX = 50_000;

export type Decision = "merge" | "separate";

export type CandidateFilter = {
  record_type?: "person" | "company" | null;
  /** Whole percents, as the list shows them ("92% alike"). */
  min_pct?: number | null;
  max_pct?: number | null;
  /** Any of these reasons. */
  reasons?: string[] | null;
};

export type BulkResult = {
  decision: Decision;
  requested: number;
  /** Pairs merged or marked "Not the same" now. */
  decided: number;
  already_decided: number;
  already_one: number;
  gone: number;
  /** Merged people (records folded into another) and companies, from applyPending. */
  records_merged: number;
  ms: number;
};

/** The similarity shown in the list, as SQL (whole percent). */
export const PCT_SQL = "round(score::numeric * 100)::int";

const pct = (v: unknown): number | null => {
  const n = Number(v);
  return v === null || v === undefined || v === "" || !Number.isFinite(n) ? null : Math.max(0, Math.min(100, Math.round(n)));
};

export function parseFilter(raw: unknown): CandidateFilter {
  const f = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const reasons = Array.isArray(f.reasons) ? f.reasons.map(String).filter((r) => r.length > 0 && r.length <= 200).slice(0, 20) : null;
  return {
    record_type: f.record_type === "person" || f.record_type === "company" ? f.record_type : null,
    min_pct: pct(f.min_pct),
    max_pct: pct(f.max_pct),
    reasons: reasons?.length ? reasons : null,
  };
}

/** Open pairs matching `f`, as a where clause; its values are appended to `params` ($n). `skip` leaves a dimension out (for facet counts). */
export function filterWhere(f: CandidateFilter, params: unknown[], skip: { pct?: boolean; reasons?: boolean } = {}): string {
  const out = ["status = 'open'"];
  const add = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (f.record_type) out.push(`record_type = ${add(f.record_type)}`);
  if (!skip.pct && f.min_pct !== null && f.min_pct !== undefined) out.push(`${PCT_SQL} >= ${add(f.min_pct)}`);
  if (!skip.pct && f.max_pct !== null && f.max_pct !== undefined) out.push(`${PCT_SQL} <= ${add(f.max_pct)}`);
  if (!skip.reasons && f.reasons?.length) out.push(`reasons ?| ${add(f.reasons)}::text[]`);
  return out.join(" and ");
}

type Pair = { id: string; record_type: "person" | "company"; a_key: string; b_key: string; a_id: string | null; b_id: string | null; status: string };

/** Connected groups among these pairs (by record key): "N pairs join R records into G". */
export function groupsOf(pairs: readonly { record_type: string; a_key: string; b_key: string }[]): { records: number; groups: number } {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let k = x;
    while (parent.get(k) !== r) {
      const next = parent.get(k)!;
      parent.set(k, r);
      k = next;
    }
    return r;
  };
  for (const p of pairs) {
    const [a, b] = [`${p.record_type}|${p.a_key}`, `${p.record_type}|${p.b_key}`];
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
  }
  let groups = 0;
  for (const k of parent.keys()) if (find(k) === k) groups++;
  return { records: parent.size, groups };
}

export type BulkProgress = (stage: string, detail: string, percent: number) => void;

/**
 * Decides these pairs (ids of public.directory_match_candidates). Idempotent; see the top of the file.
 * `outcomes` receives each pair's outcome (merged, separate, already_decided, already_one, gone).
 */
export async function runBulkDecide(
  deps: { db: PGlite; model: DirectoryModel },
  opts: {
    ids: readonly string[];
    decision: Decision;
    me: string | null;
    batch: string;
    onProgress?: BulkProgress;
    shouldStop?: () => boolean;
    outcomes?: (list: { id: string; outcome: string }[]) => Promise<void>;
  },
): Promise<BulkResult> {
  const t0 = Date.now();
  const { db, model } = deps;
  const ids = [...new Set(opts.ids)].sort();
  const res: BulkResult = { decision: opts.decision, requested: ids.length, decided: 0, already_decided: 0, already_one: 0, gone: 0, records_merged: 0, ms: 0 };
  const merging = opts.decision === "merge";
  // Claiming and recording is quick; folding merges in (rewriting the records) is the slow part.
  const share = merging ? 40 : 100;
  const say = (stage: string, detail: string, percent: number) => opts.onProgress?.(stage, detail, percent);

  for (let i = 0; i < ids.length; i += BULK_CHUNK) {
    if (opts.shouldStop?.()) break;
    const chunk = ids.slice(i, i + BULK_CHUNK);
    say("Checking pairs", `${(i + chunk.length).toLocaleString("en-GB")} of ${ids.length.toLocaleString("en-GB")} pairs`, (i / ids.length) * share);
    const found = (
      await db.query<Pair>("select id::text, record_type, a_key, b_key, a_id::text, b_id::text, status from public.directory_match_candidates where id = any($1::uuid[])", [chunk])
    ).rows;
    const outcomes: { id: string; outcome: string }[] = [];
    const open = found.filter((p) => p.status === "open");
    const openIds = new Set(open.map((p) => p.id));
    for (const id of chunk) if (!openIds.has(id)) outcomes.push({ id, outcome: "already_decided" });
    res.already_decided += chunk.length - open.length;

    let todo = open;
    const alreadyOne: string[] = [];
    if (merging && open.length) {
      const live = await liveSides(model, open);
      todo = [];
      for (const p of open) {
        const s = live.get(p.id)!;
        if (s === "gone") {
          res.gone++;
          outcomes.push({ id: p.id, outcome: "gone" });
        } else if (s === "one") alreadyOne.push(p.id);
        else todo.push(p);
      }
    }

    say("Recording decisions", `${(i + chunk.length).toLocaleString("en-GB")} of ${ids.length.toLocaleString("en-GB")} pairs`, ((i + chunk.length * 0.5) / ids.length) * share);
    // Claim and record together: a pair is decided once, and never without its change row.
    const claimed = await db.transaction(async (tx) => {
      if (alreadyOne.length) {
        const r = await tx.query<{ id: string }>(
          "update public.directory_match_candidates set status = 'merged', decided_by = $2, decided_at = now() where id = any($1::uuid[]) and status = 'open' returning id::text",
          [alreadyOne, opts.me],
        );
        res.already_one += r.rows.length;
        for (const x of r.rows) outcomes.push({ id: x.id, outcome: "already_one" });
      }
      if (!todo.length) return [] as Pair[];
      const r = await tx.query<Pair>(
        `update public.directory_match_candidates set status = $2, decided_by = $3, decided_at = now()
          where id = any($1::uuid[]) and status = 'open'
          returning id::text, record_type, a_key, b_key, a_id::text, b_id::text, status`,
        [todo.map((p) => p.id), merging ? "merged" : "separate", opts.me],
      );
      const changes: ChangeInput[] = r.rows.map((p) => ({
        record_type: p.record_type,
        record_key: p.b_key,
        person_id: p.b_id ? Number(p.b_id) : null,
        kind: opts.decision,
        value: p.a_key,
        source: "edit",
        made_by: opts.me,
        detail: { bulk: opts.batch },
      }));
      await model.addChanges(changes, tx);
      return r.rows;
    });
    res.decided += claimed.length;
    for (const p of claimed) outcomes.push({ id: p.id, outcome: merging ? "merged" : "separate" });
    await opts.outcomes?.(outcomes);
  }

  // A rerun after a crash finds its pairs already claimed: their change rows may still wait to be folded in.
  if (merging && (res.decided > 0 || (await model.pendingCount()) > 0)) {
    say("Merging records", `Folding ${res.decided ? `${res.decided.toLocaleString("en-GB")} merges` : "the merges"} into the records (the slow part: each merged person and their company is rewritten)`, share);
    const applied = await model.applyPending({ onProgress: (detail) => say("Merging records", `${detail} (each merged person and their company is rewritten)`, share + 30) });
    res.records_merged = applied.merged;
  }
  res.ms = Date.now() - t0;
  return res;
}

/** Each person or company pair: both records still there and apart ("ok"), already one record ("one"), or a side gone. */
async function liveSides(model: DirectoryModel, pairs: readonly Pair[]): Promise<Map<string, "ok" | "one" | "gone">> {
  const out = new Map<string, "ok" | "one" | "gone">();
  const people = pairs.filter((p) => p.record_type === "person");
  const companies = pairs.filter((p) => p.record_type === "company");
  if (!model.store.manifest.people) {
    for (const p of pairs) out.set(p.id, "gone");
    return out;
  }
  const c = await model.connect();
  try {
    if (people.length) {
      const ids = await model.resolvePeople(c, [...new Set(people.flatMap((p) => [p.a_key, p.b_key]))]);
      for (const p of people) {
        const [a, b] = [ids.get(p.a_key), ids.get(p.b_key)];
        out.set(p.id, a === undefined || b === undefined ? "gone" : a === b ? "one" : "ok");
      }
    }
    if (companies.length) {
      const keys = [...new Set(companies.flatMap((p) => [p.a_key, p.b_key]))];
      // A company merged into another is folded under the survivor's key, so its own key is gone too.
      const have = new Set(
        model.companies.manifest.base ? (await rows<{ key: string }>(c, `select key from ${model.companies.sql()} where key in (${keys.map(lit).join(", ")})`)).map((r) => r.key) : [],
      );
      for (const p of companies) out.set(p.id, have.has(p.a_key) && have.has(p.b_key) ? (p.a_key === p.b_key ? "one" : "ok") : "gone");
    }
  } finally {
    c.closeSync();
  }
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const short = (n: number) => n.toLocaleString("en-GB");

/** One audit entry for a batch, as the person who asked for it. */
export async function auditBatch(pg: LocalPg, who: string | null, target: { type: string; id: string }, r: BulkResult, extra: Record<string, unknown> = {}): Promise<void> {
  await pg.as("service_role", { sub: who ?? "" }, (tx) =>
    tx.query("select public.write_platform_audit(null, $1, $2, $3, $4::jsonb)", [
      r.decision === "merge" ? "admin.directory_bulk_merge" : "admin.directory_bulk_separate",
      target.type,
      target.id,
      JSON.stringify({ ...r, ...extra }),
    ]),
  );
}

/** The summary line for a finished batch. */
export function bulkSummary(r: BulkResult): string {
  const skipped = [
    r.already_decided ? `${short(r.already_decided)} already decided` : null,
    r.already_one ? `${short(r.already_one)} already one record` : null,
    r.gone ? `${short(r.gone)} with a record no longer in the directory (left in the list)` : null,
  ].filter(Boolean);
  return `${short(r.decided)} of ${short(r.requested)} pairs ${r.decision === "merge" ? "merged" : "marked not the same"}${skipped.length ? `; skipped ${skipped.join(", ")}` : ""}`;
}

/** The directory_bulk_decide job: a big bulk decision, with a live bar (stage, pairs done, what's slow). */
export function makeLocalBulkDecide(deps: { pg: LocalPg; model: DirectoryModel; progressEveryMs?: number }) {
  return async (payload: unknown, helpers: { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal }): Promise<void> => {
    const id = (payload as { directory_job_id?: unknown } | null)?.directory_job_id;
    if (typeof id !== "string" || !UUID.test(id)) return;
    const db = deps.pg.db;
    const job = (
      await db.query<{ id: string; requested_by: string | null; payload: { decision?: string } | null }>(
        `update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_bulk_decide' and status in ('queued', 'running') returning id, requested_by::text, payload`,
        [id],
      )
    ).rows[0];
    if (!job) return;
    const decision: Decision = job.payload?.decision === "separate" ? "separate" : "merge";
    const items = (await db.query<{ id: string }>("select candidate_id::text as id from climbos_local.directory_bulk_items where job_id = $1", [job.id])).rows.map((r) => r.id);
    const p = { stage: "Checking pairs", detail: "Starting", percent: 0, history: [] as string[] };
    let stopped = false;
    let lastWrite = Promise.resolve();
    const save = async () => {
      const r = await db.query<{ status: string }>("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", [job.id, JSON.stringify(p)]);
      if (r.rows[0]?.status !== "running") stopped = true;
    };
    const tick = setInterval(() => (lastWrite = lastWrite.then(save).catch(() => {})), deps.progressEveryMs ?? 500);
    const t0 = Date.now();
    let result: BulkResult | null = null;
    try {
      result = await runBulkDecide(
        { db, model: deps.model },
        {
          ids: items,
          decision,
          me: job.requested_by,
          batch: job.id,
          shouldStop: () => stopped || !!helpers.abortSignal?.aborted,
          onProgress: (stage, detail, percent) => {
            if (p.stage !== stage && !p.history.includes(p.stage)) p.history.push(p.stage);
            const secs = Math.round((Date.now() - t0) / 1000);
            p.stage = stage;
            p.detail = `${detail}${secs >= 5 ? ` · ${secs} s so far` : ""}`;
            p.percent = Math.round(percent * 10) / 10;
          },
          outcomes: async (list) => {
            if (!list.length) return;
            await db.query(
              `update climbos_local.directory_bulk_items i set outcome = x.outcome from jsonb_to_recordset($2::jsonb) as x(id uuid, outcome text)
                where i.job_id = $1 and i.candidate_id = x.id`,
              [job.id, JSON.stringify(list)],
            );
          },
        },
      );
      clearInterval(tick);
      await lastWrite;
      const history = p.history.includes(p.stage) ? p.history : [...p.history, p.stage];
      const done = { ...p, history, stage: "Done", percent: 100, detail: bulkSummary(result), ...result };
      await db.query(
        "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, finished_at = now(), updated_at = now() where id = $1 and status = 'running'",
        [job.id, JSON.stringify(done)],
      );
      await auditBatch(deps.pg, job.requested_by, { type: "directory_job", id: job.id }, result).catch(() => {});
    } catch (e) {
      clearInterval(tick);
      await lastWrite;
      if (stopped) return;
      const final = helpers.job.attempts >= helpers.job.max_attempts || !helpers.abortSignal?.aborted;
      await db.query(
        "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb, finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
        [job.id, helpers.abortSignal?.aborted ? "queued" : final ? "failed" : "queued", e instanceof Error ? e.message : String(e), JSON.stringify(p)],
      );
      if (helpers.abortSignal?.aborted || !final) throw e;
    }
  };
}
