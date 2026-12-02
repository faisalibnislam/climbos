import type { PGlite } from "@electric-sql/pglite";
import type { LocalPg } from "../local-supabase/pg";
import { BULK_CHUNK, BULK_INLINE_MAX, groupsOf } from "./bulk";
import { lit, rows } from "./duck";
import type { DirectoryModel } from "./merged";

// The Directory's merge log and Undo (docs/ux-audit.md decision 7), Admin › Directory › Possible duplicates.
//
// The log is the change rows themselves: every merge staff made (single, or a bulk batch: detail.bulk), who and
// when, with what was merged into what. An entry is a batch (its id is the batch or job id) or a single merge (its
// change row's id). Undo writes an "unmerge" change row for each merge row of the entry, naming it (detail.merge),
// and reopens the pairs in Possible duplicates; DirectoryModel.applyPending() then splits the records again from
// their source rows, moves workspace links back and refreshes companies and the search table. Unmerge rows sync to
// the team like any change row, and every Mac splits the records the same way.
//
// For 30 days. After that the entry stays in the log without Undo; there's nothing kept for it to clean up (source
// rows are the snapshot), except a job's item list, which housekeeping clears with the job's other rows.
//
// Up to BULK_INLINE_MAX pairs are undone in the request; more run as a directory_unmerge job with a live bar.

export const UNDO_DAYS = 30;
const DAY = 86_400_000;

export type LogEntry = {
  id: string;
  kind: "single" | "bulk";
  record_type: "person" | "company" | "mixed";
  made_at: string;
  made_by: { id: string | null; name: string | null };
  pairs: number;
  records: number;
  undone_pairs: number;
  undone_at: string | null;
  undone_by: { id: string | null; name: string | null } | null;
  undo_until: string;
  can_undo: boolean;
  /** Why some or all of this entry can't be undone (people from a very large import whose source rows weren't kept). */
  undo_note?: string;
  examples: { record_type: string; a: { key: string; name: string | null }; b: { key: string; name: string | null } }[];
};

export type UnmergeResult = {
  entry: string;
  requested: number;
  /** Merges undone now. */
  undone: number;
  already_undone: number;
  /** Merges left as they are: people from a very large import whose source rows weren't kept. */
  not_kept: number;
  /** Records split off again (people, by applyPending). */
  records_back: number;
  /** Workspace contacts moved back to the record they were added from. */
  contacts: number;
  /** Pairs back in Possible duplicates. */
  reopened: number;
  ms: number;
};

type MergeRow = { id: string; record_type: "person" | "company"; record_key: string; value: string; made_at: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Why merges of people from a very large import can't be undone, in the log, the dialog and the job. */
export const NOT_KEPT_UNDO =
  "people from a very large import whose original rows climbOS didn't keep (Source rows not kept), so they can't be split again and stay merged";

/** The person merges among these that involve people from a dataset whose source rows weren't kept. */
async function notKeptMerges(model: DirectoryModel, merges: readonly MergeRow[]): Promise<Set<string>> {
  const people = merges.filter((m) => m.record_type === "person");
  if (!people.length || !model.notKeptDatasets().length) return new Set();
  const keys = await model.notKeptKeys(people.flatMap((m) => [m.record_key, m.value]));
  return new Set(people.filter((m) => keys.has(m.record_key) || keys.has(m.value)).map((m) => m.id));
}
const short = (n: number) => n.toLocaleString("en-GB");

/** The staff merges of an entry (a batch id or a single merge's change id), oldest first. */
export async function entryMerges(db: Pick<PGlite, "query">, entry: string): Promise<(MergeRow & { undone: boolean })[]> {
  if (!UUID.test(entry)) return [];
  return (
    await db.query<MergeRow & { undone: boolean }>(
      `select m.id::text, m.record_type, m.record_key, m.value, m.made_at::text,
         exists (select 1 from public.directory_changes u where u.kind = 'unmerge' and u.detail ->> 'merge' = m.id::text) as undone
       from public.directory_changes m
       where m.kind = 'merge' and m.source = 'edit' and m.value is not null and (m.detail ->> 'bulk' = $1 or (m.id = $1::uuid and not m.detail ? 'bulk'))
       order by m.made_at, m.id`,
      [entry],
    )
  ).rows;
}

/** Names for record keys: people by their current record, companies by their merged company. */
export async function namesOf(model: DirectoryModel, keys: readonly { record_type: string; key: string }[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const people = [...new Set(keys.filter((k) => k.record_type === "person").map((k) => k.key))];
  const companies = [...new Set(keys.filter((k) => k.record_type === "company").map((k) => k.key))];
  if (!model.store.manifest.people || (!people.length && !companies.length)) return out;
  const c = await model.connect();
  try {
    if (people.length) {
      const ids = await model.resolvePeople(c, people);
      const found = ids.size
        ? await rows<{ id: number; full_name: string | null }>(c, `select id, full_name from ${model.store.visibleSql()} where id in (${[...new Set(ids.values())].join(", ")})`)
        : [];
      const byId = new Map(found.map((p) => [Number(p.id), p.full_name]));
      for (const k of people) out.set(`person|${k}`, byId.get(ids.get(k) ?? -1) ?? null);
    }
    if (companies.length && model.companies.manifest.base) {
      const found = await rows<{ key: string; name: string | null }>(c, `select key, name from ${model.companies.sql()} where key in (${companies.map(lit).join(", ")})`);
      for (const f of found) out.set(`company|${f.key}`, f.name);
    }
  } finally {
    c.closeSync();
  }
  return out;
}

async function peopleNames(db: Pick<PGlite, "query">, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => !!x && UUID.test(x)))];
  if (!list.length) return new Map();
  const r = await db.query<{ id: string; name: string }>(
    "select id::text, coalesce(nullif(raw_user_meta_data ->> 'full_name', ''), nullif(raw_user_meta_data ->> 'name', ''), email) as name from auth.users where id = any($1::uuid[])",
    [list],
  );
  return new Map(r.rows.map((x) => [x.id, x.name]));
}

/** The merge log, newest first, a page at a time. */
export async function mergeLog(deps: { db: PGlite; model: DirectoryModel }, opts: { lim: number; offset: number; now?: Date }): Promise<{ total: number; days: number; entries: LogEntry[] }> {
  const { db, model } = deps;
  const now = (opts.now ?? new Date()).getTime();
  const base = `select coalesce(m.detail ->> 'bulk', m.id::text) as entry, m.id, m.record_type, m.record_key, m.value, m.made_by, m.made_at, m.detail ? 'bulk' as bulk
    from public.directory_changes m where m.kind = 'merge' and m.source = 'edit' and m.value is not null`;
  const total = (await db.query<{ n: number }>(`select count(distinct coalesce(m.detail ->> 'bulk', m.id::text))::int as n from public.directory_changes m where m.kind = 'merge' and m.source = 'edit' and m.value is not null`)).rows[0]!.n;
  const list = (
    await db.query<{
      entry: string;
      pairs: number;
      records: number;
      made_at: string;
      made_by: string | null;
      bulk: boolean;
      types: string[];
      undone_pairs: number;
      undone_at: string | null;
      undone_by: string | null;
      examples: { record_type: string; a: string; b: string }[];
    }>(
      `with m as (${base}),
       u as (select distinct on (detail ->> 'merge') detail ->> 'merge' as merge_id, made_by, made_at from public.directory_changes where kind = 'unmerge' order by detail ->> 'merge', made_at)
       select m.entry, count(*)::int as pairs,
         (select count(*)::int from (select x.record_key from m x where x.entry = m.entry union select x.value from m x where x.entry = m.entry) k) as records,
         min(m.made_at)::text as made_at, (array_agg(m.made_by::text order by m.made_at))[1] as made_by, bool_or(m.bulk) as bulk,
         array_agg(distinct m.record_type) as types,
         count(u.merge_id)::int as undone_pairs, max(u.made_at)::text as undone_at, (array_agg(u.made_by::text order by u.made_at desc) filter (where u.merge_id is not null))[1] as undone_by,
         (array_agg(jsonb_build_object('record_type', m.record_type, 'a', m.value, 'b', m.record_key) order by m.made_at, m.id))[1:3] as examples
       from m left join u on u.merge_id = m.id::text
       group by m.entry order by min(m.made_at) desc, m.entry limit $1 offset $2`,
      [opts.lim, opts.offset],
    )
  ).rows;
  const who = await peopleNames(db, list.flatMap((e) => [e.made_by, e.undone_by]));
  const names = await namesOf(
    model,
    list.flatMap((e) => e.examples.flatMap((x) => [{ record_type: x.record_type, key: x.a }, { record_type: x.record_type, key: x.b }])),
  );
  // Entries with people from a very large import whose source rows weren't kept: they can't be split again.
  const blocked = new Map<string, { n: number; of: number }>();
  if (model.notKeptDatasets().length && list.length) {
    const rowsOf = (await db.query<MergeRow & { entry: string }>(`select * from (${base}) m where m.entry = any($1::text[])`, [list.map((e) => e.entry)])).rows;
    const hit = await notKeptMerges(model, rowsOf);
    for (const r of rowsOf) {
      const b = blocked.get(r.entry) ?? { n: 0, of: 0 };
      b.of++;
      if (hit.has(r.id)) b.n++;
      blocked.set(r.entry, b);
    }
  }
  const entries = list.map((e): LogEntry => {
    const until = Date.parse(e.made_at) + UNDO_DAYS * DAY;
    const b = blocked.get(e.entry);
    const allBlocked = !!b && b.n > 0 && b.n >= b.of;
    return {
      ...(b && b.n > 0 ? { undo_note: allBlocked ? `Can't be undone: ${NOT_KEPT_UNDO}.` : `${short(b.n)} of these merges involve ${NOT_KEPT_UNDO}.` } : {}),
      id: e.entry,
      kind: e.bulk ? "bulk" : "single",
      record_type: e.types.length > 1 ? "mixed" : (e.types[0] as "person" | "company"),
      made_at: e.made_at,
      made_by: { id: e.made_by, name: e.made_by ? (who.get(e.made_by) ?? null) : null },
      pairs: e.pairs,
      records: e.records,
      undone_pairs: e.undone_pairs,
      undone_at: e.undone_at,
      undone_by: e.undone_pairs ? { id: e.undone_by, name: e.undone_by ? (who.get(e.undone_by) ?? null) : null } : null,
      undo_until: new Date(until).toISOString(),
      can_undo: e.undone_pairs < e.pairs && until > now && !allBlocked,
      examples: e.examples.map((x) => ({
        record_type: x.record_type,
        a: { key: x.a, name: names.get(`${x.record_type}|${x.a}`) ?? null },
        b: { key: x.b, name: names.get(`${x.record_type}|${x.b}`) ?? null },
      })),
    };
  });
  return { total, days: UNDO_DAYS, entries };
}

/** What undoing an entry would do, for the confirmation; throws a plain message when it can't be undone. */
export async function unmergePreview(deps: { db: PGlite; model: DirectoryModel }, entry: string, now = new Date()) {
  const merges = await entryMerges(deps.db, entry);
  if (!merges.length) throw new Error("That merge isn't in the merge log.");
  const first = merges[0]!;
  if (Date.parse(first.made_at) + UNDO_DAYS * DAY <= now.getTime()) throw new Error(`Merges can be undone for ${UNDO_DAYS} days. This one is older.`);
  const standing = merges.filter((m) => !m.undone);
  if (!standing.length) throw new Error("That merge was already undone.");
  const stuck = await notKeptMerges(deps.model, standing);
  const left = standing.filter((m) => !stuck.has(m.id));
  if (!left.length) throw new Error(`This can't be undone: it merged ${NOT_KEPT_UNDO}.`);
  const pairs = left.map((m) => ({ record_type: m.record_type, a_key: m.value, b_key: m.record_key }));
  const names = await namesOf(deps.model, left.slice(0, 3).flatMap((m) => [{ record_type: m.record_type, key: m.value }, { record_type: m.record_type, key: m.record_key }]));
  return {
    entry,
    count: left.length,
    people: left.filter((m) => m.record_type === "person").length,
    companies: left.filter((m) => m.record_type === "company").length,
    ...groupsOf(pairs),
    inline: left.length <= BULK_INLINE_MAX,
    /** Merges that stay: people from a very large import whose source rows weren't kept. */
    not_kept: stuck.size,
    not_kept_note: stuck.size ? `${short(stuck.size)} of these merges involve ${NOT_KEPT_UNDO}.` : null,
    examples: left.slice(0, 3).map((m) => ({
      record_type: m.record_type,
      a: { key: m.value, name: names.get(`${m.record_type}|${m.value}`) ?? null },
      b: { key: m.record_key, name: names.get(`${m.record_type}|${m.record_key}`) ?? null },
    })),
  };
}

export type UnmergeProgress = (stage: string, detail: string, percent: number) => void;

/**
 * Undoes these merges (change ids) of one entry: an unmerge row for each still standing, the pairs reopened, then
 * the records split by applyPending(). Idempotent: a merge already undone is skipped.
 */
export async function runUnmerge(
  deps: { db: PGlite; model: DirectoryModel },
  opts: { entry: string; ids?: readonly string[]; me: string | null; batch: string; onProgress?: UnmergeProgress; shouldStop?: () => boolean; outcomes?: (list: { id: string; outcome: string }[]) => Promise<void> },
): Promise<UnmergeResult> {
  const t0 = Date.now();
  const { db, model } = deps;
  const all = await entryMerges(db, opts.entry);
  const wanted = opts.ids ? new Set(opts.ids) : null;
  const asked = wanted ? all.filter((m) => wanted.has(m.id)) : all;
  // Merges of people from a very large import (no source rows to split them from) stay merged.
  const stuck = await notKeptMerges(model, asked.filter((m) => !m.undone));
  if (stuck.size) await opts.outcomes?.(asked.filter((m) => stuck.has(m.id)).map((m) => ({ id: m.id, outcome: "not_kept" })));
  const merges = asked.filter((m) => !stuck.has(m.id));
  const res: UnmergeResult = { entry: opts.entry, requested: asked.length, undone: 0, already_undone: 0, not_kept: stuck.size, records_back: 0, contacts: 0, reopened: 0, ms: 0 };
  const say = (stage: string, detail: string, percent: number) => opts.onProgress?.(stage, detail, percent);
  for (let i = 0; i < merges.length; i += BULK_CHUNK) {
    if (opts.shouldStop?.()) break;
    const chunk = merges.slice(i, i + BULK_CHUNK);
    say("Recording the undo", `${short(i + chunk.length)} of ${short(merges.length)} merges`, (i / Math.max(1, merges.length)) * 30);
    const done = await db.transaction(async (tx) => {
      // One unmerge row per merge still standing (a rerun skips those already undone).
      const r = await tx.query<{ merge_id: string; record_type: string; a: string; b: string }>(
        `insert into public.directory_changes (record_type, record_key, kind, value, source, made_by, detail)
         select m.record_type, m.record_key, 'unmerge', m.value, 'edit', $2, jsonb_build_object('merge', m.id::text, 'bulk', $3::text, 'entry', $4::text)
         from public.directory_changes m
         where m.id = any($1::uuid[]) and m.kind = 'merge'
           and not exists (select 1 from public.directory_changes u where u.kind = 'unmerge' and u.detail ->> 'merge' = m.id::text)
         returning detail ->> 'merge' as merge_id, record_type, value as a, record_key as b`,
        [chunk.map((m) => m.id), opts.me, opts.batch, opts.entry],
      );
      if (r.rows.length) {
        // The pairs go back to Possible duplicates, to decide again.
        const reopened = await tx.query(
          `update public.directory_match_candidates c set status = 'open', decided_by = null, decided_at = null
           from jsonb_to_recordset($1::jsonb) as x(record_type text, a text, b text)
           where c.status = 'merged' and c.record_type = x.record_type and ((c.a_key = x.a and c.b_key = x.b) or (c.a_key = x.b and c.b_key = x.a))`,
          [JSON.stringify(r.rows)],
        );
        res.reopened += reopened.affectedRows ?? 0;
      }
      return r.rows;
    });
    res.undone += done.length;
    res.already_undone += chunk.length - done.length;
    const now = new Set(done.map((d) => d.merge_id));
    await opts.outcomes?.(chunk.map((m) => ({ id: m.id, outcome: now.has(m.id) ? "undone" : "already_undone" })));
  }
  // A batch's pairs that were already one record were closed by it without a change row: they reopen too.
  const items = await db.query("update public.directory_match_candidates c set status = 'open', decided_by = null, decided_at = null from climbos_local.directory_bulk_items i where i.job_id::text = $1 and i.outcome = 'already_one' and c.id = i.candidate_id and c.status = 'merged'", [opts.entry]);
  res.reopened += items.affectedRows ?? 0;
  if (res.undone > 0 || (await model.pendingCount()) > 0) {
    say("Splitting records", `Splitting ${short(res.undone)} merges back into separate records (the slow part: each record is rebuilt from its source rows, with its company and linked contacts)`, 30);
    const applied = await model.applyPending({ onProgress: (detail) => say("Splitting records", `${detail} (each record is rebuilt from its source rows)`, 60) });
    res.records_back = applied.unmerged;
    res.contacts = applied.contacts;
  }
  res.ms = Date.now() - t0;
  return res;
}

/** One audit entry for an undo, as the person who asked for it. */
export async function auditUnmerge(pg: LocalPg, who: string | null, r: UnmergeResult, kind: "single" | "bulk"): Promise<void> {
  await pg.as("service_role", { sub: who ?? "" }, (tx) =>
    tx.query("select public.write_platform_audit(null, $1, 'directory_merge', $2, $3::jsonb)", [kind === "bulk" ? "admin.directory_bulk_unmerge" : "admin.directory_unmerge", r.entry, JSON.stringify(r)]),
  );
}

export function unmergeSummary(r: UnmergeResult): string {
  const parts = [
    `${short(r.undone)} ${r.undone === 1 ? "merge" : "merges"} undone`,
    r.records_back ? `${short(r.records_back)} ${r.records_back === 1 ? "record" : "records"} back` : null,
    r.contacts ? `${short(r.contacts)} linked ${r.contacts === 1 ? "contact" : "contacts"} moved back` : null,
    r.reopened ? `${short(r.reopened)} ${r.reopened === 1 ? "pair" : "pairs"} back in Possible duplicates` : null,
    r.already_undone ? `${short(r.already_undone)} already undone` : null,
    r.not_kept ? `${short(r.not_kept)} left merged (people from a very large import whose source rows weren't kept)` : null,
  ].filter(Boolean);
  return parts.join(", ");
}

/** The directory_unmerge job: a big undo, with a live bar (stage, merges done, what's slow). */
export function makeLocalBulkUnmerge(deps: { pg: LocalPg; model: DirectoryModel; progressEveryMs?: number }) {
  return async (payload: unknown, helpers: { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal }): Promise<void> => {
    const id = (payload as { directory_job_id?: unknown } | null)?.directory_job_id;
    if (typeof id !== "string" || !UUID.test(id)) return;
    const db = deps.pg.db;
    const job = (
      await db.query<{ id: string; requested_by: string | null; payload: { entry?: string } | null }>(
        `update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_unmerge' and status in ('queued', 'running') returning id, requested_by::text, payload`,
        [id],
      )
    ).rows[0];
    if (!job) return;
    const entry = String(job.payload?.entry ?? "");
    const items = (await db.query<{ id: string }>("select candidate_id::text as id from climbos_local.directory_bulk_items where job_id = $1", [job.id])).rows.map((r) => r.id);
    const p = { stage: "Recording the undo", detail: "Starting", percent: 0, history: [] as string[] };
    let stopped = false;
    let lastWrite = Promise.resolve();
    const save = async () => {
      const r = await db.query<{ status: string }>("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", [job.id, JSON.stringify(p)]);
      if (r.rows[0]?.status !== "running") stopped = true;
    };
    const tick = setInterval(() => (lastWrite = lastWrite.then(save).catch(() => {})), deps.progressEveryMs ?? 500);
    const t0 = Date.now();
    try {
      const result = await runUnmerge(
        { db, model: deps.model },
        {
          entry,
          ids: items,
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
      const done = { ...p, history, stage: "Done", percent: 100, detail: unmergeSummary(result), ...result };
      await db.query(
        "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, finished_at = now(), updated_at = now() where id = $1 and status = 'running'",
        [job.id, JSON.stringify(done)],
      );
      await auditUnmerge(deps.pg, job.requested_by, result, "bulk").catch(() => {});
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
