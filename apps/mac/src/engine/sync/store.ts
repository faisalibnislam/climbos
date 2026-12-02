import type { PGlite } from "@electric-sql/pglite";
import { COMPUTE_TEAM_SCHEMA } from "../compute/controls";
import { MODELS_TEAM_SCHEMA } from "../models/team-schema";

// Team sync, database side (docs/Plan.md 10.8). Every change to a synced
// table is captured by a trigger into climbos_sync.changes with a hybrid
// logical clock (HLC) value and the device that made it. Macs pull each
// other's changes and apply them row by row: the newest HLC wins, so any two
// Macs end up identical whatever order changes arrive in.

/** Tables that stay on each computer: per-computer job state and caches. */
const LOCAL_ONLY = new Set(["public.job_requests", "public.worker_cache"]);

export const SYNC_SCHEMA = `
  create schema if not exists climbos_sync;
  create table if not exists climbos_sync.state (
    id int primary key default 1 check (id = 1),
    device_id text not null,
    hlc_ms bigint not null default 0,
    hlc_counter int not null default 0,
    baseline_done boolean not null default false
  );
  create table if not exists climbos_sync.changes (
    seq bigserial primary key,
    hlc text not null,
    origin text not null,
    tbl text not null,
    pk jsonb not null,
    op text not null check (op in ('upsert', 'delete')),
    row jsonb,
    unique (origin, hlc)
  );
  create index if not exists changes_hlc on climbos_sync.changes (hlc);
  create table if not exists climbos_sync.versions (tbl text not null, pk jsonb not null, hlc text not null, primary key (tbl, pk));
  -- Highest HLC received from each origin: what to ask peers for next.
  create table if not exists climbos_sync.received (origin text primary key, hlc text not null);
  -- When each teammate's Mac last pulled from this one (per computer, not synced).
  create table if not exists climbos_sync.seen (device_id text primary key, at timestamptz not null default now());
  -- Changes from teammates that couldn't be applied here (shown as "Needs attention").
  create table if not exists climbos_sync.failed (origin text not null, hlc text not null, tbl text not null, pk jsonb not null, error text not null, at timestamptz not null default now(), primary key (origin, hlc));
  -- Highest HLC of this computer's own changes each peer has confirmed.
  create table if not exists climbos_sync.acks (peer text primary key, hlc text not null, at timestamptz not null default now());

  -- Synced team settings: the Macs in the team and which one sends.
  create schema if not exists climbos_team;
  create table if not exists climbos_team.devices (
    device_id text primary key,
    name text not null,
    is_sender boolean not null default false,
    added_at timestamptz not null default now()
  );
  -- Local compute (compute/controls.ts): each Mac's pause and caps, and what it can do.
  ${COMPUTE_TEAM_SCHEMA}
  -- The model manager (models/manager.ts): each Mac's model versions and features, for Admins.
  ${MODELS_TEAM_SCHEMA}

  -- The counter part of the clock: a sequence, so stamping a change takes no row lock. (Until 1.5.00 every captured
  -- write locked the state row until its transaction ended: harmless on PGlite, which ran one statement at a time, but on
  -- native PostgreSQL a long job's transaction would hold back every other synced write, and two such transactions
  -- could deadlock.) The state row now only keeps the latest clock seen from other computers (observe_hlc).
  create sequence if not exists climbos_sync.hlc_seq;
  create or replace function climbos_sync.next_hlc() returns text
  language plpgsql as $$
  declare
    s climbos_sync.state;
    now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
    n bigint := nextval('climbos_sync.hlc_seq');
  begin
    select * into s from climbos_sync.state where id = 1;
    return lpad(greatest(now_ms, s.hlc_ms)::text, 15, '0') || '-' || lpad((n % 1000000)::text, 6, '0') || '-' || s.device_id;
  end;
  $$;

  -- Keeps this computer's clock ahead of any change it has seen.
  create or replace function climbos_sync.observe_hlc(h text) returns void
  language sql as $$
    update climbos_sync.state set hlc_ms = greatest(hlc_ms, split_part(h, '-', 1)::bigint) where id = 1;
  $$;

  create or replace function climbos_sync.capture() returns trigger
  language plpgsql security definer set search_path = '' as $$
  declare
    r jsonb;
    k jsonb;
    h text;
    t text := tg_table_schema || '.' || tg_table_name;
  begin
    if tg_op = 'DELETE' then r := to_jsonb(old); else r := to_jsonb(new); end if;
    select jsonb_object_agg(c, r -> c) into k from unnest(tg_argv) as c;
    -- A changed primary key is a delete of the old row plus an insert of the new one.
    if tg_op = 'UPDATE' then
      declare ok jsonb;
      begin
        select jsonb_object_agg(c, to_jsonb(old) -> c) into ok from unnest(tg_argv) as c;
        if ok is distinct from k then
          h := climbos_sync.next_hlc();
          insert into climbos_sync.changes (hlc, origin, tbl, pk, op) select h, s.device_id, t, ok, 'delete' from climbos_sync.state s;
          insert into climbos_sync.versions values (t, ok, h) on conflict (tbl, pk) do update set hlc = excluded.hlc;
        end if;
      end;
    end if;
    h := climbos_sync.next_hlc();
    insert into climbos_sync.changes (hlc, origin, tbl, pk, op, row)
    select h, s.device_id, t, k, case when tg_op = 'DELETE' then 'delete' else 'upsert' end, case when tg_op = 'DELETE' then null else r end
    from climbos_sync.state s;
    insert into climbos_sync.versions values (t, k, h) on conflict (tbl, pk) do update set hlc = excluded.hlc;
    perform pg_notify('climbos_sync', '');
    return null;
  end;
  $$;
`;

export type Change = { hlc: string; origin: string; tbl: string; pk: Record<string, unknown>; op: "upsert" | "delete"; row: Record<string, unknown> | null };

type TableInfo = { name: string; pk: string[]; cols: string[]; types: string[]; notnull: boolean[] };

/** Every table that syncs, with its primary key and writable (non-generated) columns. */
export async function syncedTables(db: PGlite): Promise<TableInfo[]> {
  const r = await db.query<{ name: string; pk: string[]; cols: string[]; types: string[]; notnull: boolean[] }>(`
    select n.nspname || '.' || c.relname as name,
           array(select a.attname from unnest(con.conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = c.oid and a.attnum = k.n order by k.i) as pk,
           array(select a.attname from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' order by a.attnum) as cols,
           array(select format_type(a.atttypid, a.atttypmod) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' order by a.attnum) as types,
           array(select a.attnotnull from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' order by a.attnum) as notnull
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_constraint con on con.conrelid = c.oid and con.contype = 'p'
     where c.relkind in ('r', 'p') and (n.nspname in ('public', 'climbos_team') or (n.nspname = 'auth' and c.relname = 'users'))
     order by 1`);
  return r.rows.filter((t) => !LOCAL_ONLY.has(t.name));
}

/**
 * Sets up capture on this computer: the state row, a trigger on every synced
 * table, and (once) a baseline change for every row that already exists, so
 * a new teammate receives data from before sync was switched on.
 */
export async function installSync(db: PGlite, deviceId: string): Promise<void> {
  await db.exec(SYNC_SCHEMA);
  await db.query("insert into climbos_sync.state (id, device_id) values (1, $1) on conflict (id) do nothing", [deviceId]);
  const tables = await syncedTables(db);
  for (const t of tables) {
    const [schema, name] = t.name.split(".");
    const trigger = "climbos_sync_capture";
    const exists = await db.query("select 1 from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace where g.tgname = $1 and n.nspname = $2 and c.relname = $3", [trigger, schema, name]);
    if (!exists.rows.length) {
      const args = t.pk.map((c) => `'${c.replace(/'/g, "''")}'`).join(", ");
      await db.exec(`create trigger ${trigger} after insert or update or delete on "${schema}"."${name}" for each row execute function climbos_sync.capture(${args})`);
    }
  }
  const state = await db.query<{ baseline_done: boolean }>("select baseline_done from climbos_sync.state where id = 1");
  if (!state.rows[0]!.baseline_done) {
    await db.transaction(async (tx) => {
      for (const t of tables) {
        const keyExpr = `jsonb_build_object(${t.pk.map((c) => `'${c}', r."${c}"`).join(", ")})`;
        const [schema, name] = t.name.split(".");
        await tx.query(
          `with rows as (select ${keyExpr} as pk, to_jsonb(r) as row from "${schema}"."${name}" r),
                stamped as (select pk, row, climbos_sync.next_hlc() as hlc from rows)
           , ins as (insert into climbos_sync.changes (hlc, origin, tbl, pk, op, row)
                     select hlc, $1, $2, pk, 'upsert', row from stamped returning hlc, pk)
           insert into climbos_sync.versions (tbl, pk, hlc) select $2, pk, hlc from ins
           on conflict (tbl, pk) do update set hlc = excluded.hlc`,
          [deviceId, t.name],
        );
      }
      await tx.query("update climbos_sync.state set baseline_done = true where id = 1");
    });
  }
}

/** Changes this computer has that a peer with `vector` (origin → highest HLC it has) hasn't seen. */
export async function changesSince(db: PGlite, vector: Record<string, string>, limit = 2000): Promise<{ changes: Change[]; more: boolean }> {
  const r = await db.query<Change>(
    `select c.hlc, c.origin, c.tbl, c.pk, c.op, c.row
       from climbos_sync.changes c
       left join jsonb_each_text($1::jsonb) v(origin, hlc) on v.origin = c.origin
      where v.hlc is null or c.hlc > v.hlc
      order by c.hlc
      limit $2`,
    [JSON.stringify(vector), limit + 1],
  );
  return { changes: r.rows.slice(0, limit), more: r.rows.length > limit };
}

/** What this computer has received from each origin (sent with a pull). */
export async function myVector(db: PGlite): Promise<Record<string, string>> {
  const r = await db.query<{ origin: string; hlc: string }>(
    `select origin, max(hlc) as hlc from (
       select origin, hlc from climbos_sync.received
       union all select origin, max(hlc) from climbos_sync.changes group by origin
     ) x group by origin`,
  );
  return Object.fromEntries(r.rows.map((x) => [x.origin, x.hlc]));
}

type Tx = Parameters<Parameters<PGlite["transaction"]>[0]>[0];

/** Writes one change into its table (a delete, or an insert that updates an existing row). */
async function writeRow(tx: Tx, t: TableInfo, c: Change): Promise<void> {
  const [schema, name] = c.tbl.split(".");
  const target = `"${schema}"."${name}"`;
  const where = t.pk.map((col) => `"${col}" = (jsonb_populate_record(null::${target}, $1::jsonb))."${col}"`).join(" and ");
  if (c.op === "delete") {
    await tx.query(`delete from ${target} where ${where}`, [JSON.stringify(c.pk)]);
    return;
  }
  const cols = t.cols.map((x) => `"${x}"`).join(", ");
  // JSON columns are copied as they are (a JSON string stays a string). A row's JSON null is an SQL NULL (the row
  // can't tell them apart, and check constraints such as "null or an object" refuse a JSON null), except in a column
  // that can't be null.
  const values = t.cols
    .map((x, i) => {
      if (t.types[i] !== "jsonb" && t.types[i] !== "json") return `r."${x}"`;
      const v = `($1::jsonb -> '${x.replace(/'/g, "''")}')`;
      return t.notnull[i] ? `${v}::${t.types[i]}` : `nullif(${v}, 'null'::jsonb)::${t.types[i]}`;
    })
    .join(", ");
  const updates = t.cols.filter((x) => !t.pk.includes(x)).map((x) => `"${x}" = excluded."${x}"`);
  await tx.query(
    `insert into ${target} (${cols}) select ${values} from jsonb_populate_record(null::${target}, $1::jsonb) as r
     on conflict (${t.pk.map((x) => `"${x}"`).join(", ")}) do ${updates.length ? `update set ${updates.join(", ")}` : "nothing"}`,
    [JSON.stringify(c.row)],
  );
}

/**
 * Applies changes from a peer: each row is written only if its HLC is newer
 * than the version this computer has (last writer wins), triggers and foreign
 * key checks are off while applying (rows can arrive in any order), and every
 * change is kept in the log so it can be passed on to other Macs.
 */
export async function applyChanges(db: PGlite, changes: Change[]): Promise<number> {
  if (!changes.length) return 0;
  const tables = new Map((await syncedTables(db)).map((t) => [t.name, t]));
  let applied = 0;
  await db.transaction(async (tx) => {
    await tx.exec("set local session_replication_role = replica");
    for (const c of [...changes].sort((a, b) => (a.hlc < b.hlc ? -1 : 1))) {
      const t = tables.get(c.tbl);
      const logged = await tx.query("insert into climbos_sync.changes (hlc, origin, tbl, pk, op, row) values ($1, $2, $3, $4, $5, $6) on conflict (origin, hlc) do nothing returning seq", [
        c.hlc,
        c.origin,
        c.tbl,
        JSON.stringify(c.pk),
        c.op,
        c.row === null ? null : JSON.stringify(c.row),
      ]);
      await tx.query("insert into climbos_sync.received (origin, hlc) values ($1, $2) on conflict (origin) do update set hlc = greatest(climbos_sync.received.hlc, excluded.hlc)", [c.origin, c.hlc]);
      await tx.query("select climbos_sync.observe_hlc($1)", [c.hlc]);
      if (!logged.rows.length || !t) continue;
      const v = await tx.query<{ hlc: string }>("select hlc from climbos_sync.versions where tbl = $1 and pk = $2::jsonb", [c.tbl, JSON.stringify(c.pk)]);
      if (v.rows[0] && v.rows[0].hlc >= c.hlc) continue;
      // One bad row mustn't stop the rest: each row is applied in its own savepoint.
      await tx.exec("savepoint climbos_row");
      try {
        await writeRow(tx, t, c);
      } catch (e) {
        await tx.exec("rollback to savepoint climbos_row");
        await tx.query("insert into climbos_sync.failed (origin, hlc, tbl, pk, error) values ($1, $2, $3, $4, $5) on conflict do nothing", [
          c.origin,
          c.hlc,
          c.tbl,
          JSON.stringify(c.pk),
          e instanceof Error ? e.message : String(e),
        ]);
        continue;
      }
      await tx.exec("release savepoint climbos_row");
      await tx.query("insert into climbos_sync.versions (tbl, pk, hlc) values ($1, $2, $3) on conflict (tbl, pk) do update set hlc = excluded.hlc", [c.tbl, JSON.stringify(c.pk), c.hlc]);
      applied++;
    }
  });
  return applied;
}

/** This computer's own changes that no peer has confirmed yet. */
export async function pendingCount(db: PGlite): Promise<number> {
  const r = await db.query<{ n: number }>(
    `select count(*)::int as n from climbos_sync.changes c, climbos_sync.state s
      where c.origin = s.device_id and c.hlc > coalesce((select max(hlc) from climbos_sync.acks), '')`,
  );
  return r.rows[0]!.n;
}

/**
 * Tries again to save teammates' changes that couldn't be saved here (climbos_sync.failed), all of them or the
 * ones named by origin and HLC. A change that has since been overtaken by a newer one, or whose log entry is
 * gone, is cleared; one that still fails keeps its row with the new error.
 */
export async function retryFailed(db: PGlite, keys: { origin: string; hlc: string }[] | null): Promise<{ saved: number; cleared: number; stillFailing: number }> {
  const tables = new Map((await syncedTables(db)).map((t) => [t.name, t]));
  const out = { saved: 0, cleared: 0, stillFailing: 0 };
  await db.transaction(async (tx) => {
    await tx.exec("set local session_replication_role = replica");
    const rows = await tx.query<{ origin: string; hlc: string; tbl: string; pk: Record<string, unknown>; op: Change["op"] | null; row: Record<string, unknown> | null }>(
      `select f.origin, f.hlc, f.tbl, f.pk, c.op, c.row
         from climbos_sync.failed f
         left join climbos_sync.changes c on c.origin = f.origin and c.hlc = f.hlc
        where $1::jsonb is null or exists (select 1 from jsonb_to_recordset($1::jsonb) k(origin text, hlc text) where k.origin = f.origin and k.hlc = f.hlc)
        order by f.hlc`,
      [keys ? JSON.stringify(keys) : null],
    );
    const clear = (c: { origin: string; hlc: string }) => tx.query("delete from climbos_sync.failed where origin = $1 and hlc = $2", [c.origin, c.hlc]);
    for (const c of rows.rows) {
      const t = tables.get(c.tbl);
      const v = await tx.query<{ hlc: string }>("select hlc from climbos_sync.versions where tbl = $1 and pk = $2::jsonb", [c.tbl, JSON.stringify(c.pk)]);
      // Nothing left to save: the table no longer syncs, the log entry is gone, or a newer change already won.
      if (!t || !c.op || (v.rows[0] && v.rows[0].hlc >= c.hlc)) {
        await clear(c);
        out.cleared++;
        continue;
      }
      await tx.exec("savepoint climbos_row");
      try {
        await writeRow(tx, t, { hlc: c.hlc, origin: c.origin, tbl: c.tbl, pk: c.pk, op: c.op, row: c.row });
      } catch (e) {
        await tx.exec("rollback to savepoint climbos_row");
        await tx.query("update climbos_sync.failed set error = $3, at = now() where origin = $1 and hlc = $2", [c.origin, c.hlc, e instanceof Error ? e.message : String(e)]);
        out.stillFailing++;
        continue;
      }
      await tx.exec("release savepoint climbos_row");
      await tx.query("insert into climbos_sync.versions (tbl, pk, hlc) values ($1, $2, $3) on conflict (tbl, pk) do update set hlc = excluded.hlc", [c.tbl, JSON.stringify(c.pk), c.hlc]);
      await clear(c);
      out.saved++;
    }
  });
  return out;
}
