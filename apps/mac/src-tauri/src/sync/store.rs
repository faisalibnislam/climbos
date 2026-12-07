//! Team sync, database side: the Rust side of apps/mac/src/engine/sync/store.ts. Every change to a synced table is
//! captured by a trigger into `climbos_sync.changes` with a hybrid logical clock (HLC) value and the Mac that made it;
//! Macs pull each other's changes and apply them row by row, the newest HLC winning, so any two Macs end up identical
//! whatever order changes arrive in.
//!
//! The capture trigger and the clock are SQL (sql/sync_schema.sql, a copy of store.ts's SYNC_SCHEMA kept equal by
//! sync-sql.test.ts), so changes made under 1.2.x and 1.5 look exactly alike. This file holds what the TypeScript did
//! around them: installing the triggers and the baseline, reading what a peer hasn't seen, and applying a peer's
//! changes.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tokio_postgres::types::ToSql;
use tokio_postgres::Client;

use crate::db::values::{to_json, Raw, TextParam};
use crate::db::DbError;

pub const SYNC_SCHEMA: &str = include_str!("sql/sync_schema.sql");
/// Per-field merge, conflicts and pruning (G44, G45), on top of [`SYNC_SCHEMA`].
pub const SYNC_MERGE: &str = include_str!("sql/sync_merge.sql");

/// Tables that stay on each computer: per-computer job state and caches.
const LOCAL_ONLY: [&str; 2] = ["public.job_requests", "public.worker_cache"];

/// One change on the wire (LAN pulls, and the relay's sealed bodies with origin and HLC beside them).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Change {
    pub hlc: String,
    pub origin: String,
    pub tbl: String,
    pub pk: Value,
    pub op: String,
    pub row: Option<Value>,
    /// The columns an update changed (1.5.10 and later; None: the whole row, as earlier versions send every change).
    /// The row still carries every column, so a Mac on an earlier version applies it as before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cols: Option<Vec<String>>,
    /// The row's version on the writer's Mac before this change (1.5.10 and later): tells a teammate's edit made at
    /// the same time from one made after seeing it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prev: Option<String>,
}

// ---------------------------------------------------------------- small query helpers (text parameters, JSON rows)

pub type Row = Map<String, Value>;

/// A parameter as text (None is NULL), for whatever type Postgres infers: the same as the TypeScript's parameters.
pub fn p(v: impl Into<String>) -> Option<String> {
    Some(v.into())
}

fn params(ps: &[Option<String>]) -> Vec<TextParam> {
    ps.iter().cloned().map(TextParam).collect()
}

/// Runs a statement and returns its rows as JSON by the database service's rules (PGlite's).
pub async fn query(c: &Client, sql: &str, ps: &[Option<String>]) -> Result<Vec<Row>, DbError> {
    let owned = params(ps);
    let refs: Vec<&(dyn ToSql + Sync)> = owned.iter().map(|x| x as &(dyn ToSql + Sync)).collect();
    let rows = c.query(sql, &refs).await?;
    let mut out = Vec::with_capacity(rows.len());
    for r in &rows {
        let mut m = Map::new();
        for (i, col) in r.columns().iter().enumerate() {
            let raw: Option<Raw> = r.try_get(i)?;
            m.insert(col.name().to_string(), to_json(col.type_(), raw.map(|x| x.bytes)).map_err(|e| DbError::msg(e.to_string()))?);
        }
        out.push(m);
    }
    Ok(out)
}

/// The first row, if any.
pub async fn query_one(c: &Client, sql: &str, ps: &[Option<String>]) -> Result<Option<Row>, DbError> {
    Ok(query(c, sql, ps).await?.into_iter().next())
}

/// Runs a statement for its effect; returns the rows it touched.
pub async fn execute(c: &Client, sql: &str, ps: &[Option<String>]) -> Result<u64, DbError> {
    let owned = params(ps);
    let refs: Vec<&(dyn ToSql + Sync)> = owned.iter().map(|x| x as &(dyn ToSql + Sync)).collect();
    Ok(c.execute(sql, &refs).await?)
}

pub fn text(r: &Row, k: &str) -> Option<String> {
    match r.get(k)? {
        Value::String(s) => Some(s.clone()),
        Value::Null => None,
        v => Some(v.to_string()),
    }
}

pub fn int(r: &Row, k: &str) -> i64 {
    match r.get(k) {
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0),
        Some(Value::String(s)) => s.parse().unwrap_or(0),
        Some(Value::Object(o)) => o.get("$bigint").and_then(Value::as_str).and_then(|s| s.parse().ok()).unwrap_or(0),
        _ => 0,
    }
}

/// Runs `body` in a transaction on `c`: committed when it returns Ok, rolled back otherwise.
pub async fn in_tx<T>(c: &Client, body: impl std::future::Future<Output = Result<T, DbError>>) -> Result<T, DbError> {
    c.batch_execute("begin").await?;
    match body.await {
        Ok(v) => {
            if let Err(e) = c.batch_execute("commit").await {
                let _ = c.batch_execute("rollback").await;
                return Err(e.into());
            }
            Ok(v)
        }
        Err(e) => {
            let _ = c.batch_execute("rollback").await;
            Err(e)
        }
    }
}

// ---------------------------------------------------------------- the synced tables

#[derive(Debug, Clone)]
pub struct TableInfo {
    pub name: String,
    pub pk: Vec<String>,
    pub cols: Vec<String>,
    pub types: Vec<String>,
    pub notnull: Vec<bool>,
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

/// Every table that syncs, with its primary key and writable (non-generated) columns.
pub async fn synced_tables(c: &Client) -> Result<Vec<TableInfo>, DbError> {
    let rows = query(
        c,
        "select n.nspname || '.' || c.relname as name,
                array(select a.attname::text from unnest(con.conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = c.oid and a.attnum = k.n order by k.i) as pk,
                array(select a.attname::text from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' order by a.attnum) as cols,
                array(select format_type(a.atttypid, a.atttypmod) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' order by a.attnum) as types,
                array(select a.attnotnull from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' order by a.attnum) as notnull
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
           join pg_constraint con on con.conrelid = c.oid and con.contype = 'p'
          where c.relkind in ('r', 'p') and (n.nspname in ('public', 'climbos_team') or (n.nspname = 'auth' and c.relname = 'users'))
          order by 1",
        &[],
    )
    .await?;
    Ok(rows
        .iter()
        .map(|r| TableInfo {
            name: text(r, "name").unwrap_or_default(),
            pk: strings(r.get("pk")),
            cols: strings(r.get("cols")),
            types: strings(r.get("types")),
            notnull: r.get("notnull").and_then(Value::as_array).map(|a| a.iter().map(|b| b.as_bool().unwrap_or(false)).collect()).unwrap_or_default(),
        })
        .filter(|t| !LOCAL_ONLY.contains(&t.name.as_str()))
        .collect())
}

fn quote_ident(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

fn quote_lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

fn split_name(name: &str) -> (&str, &str) {
    name.split_once('.').unwrap_or(("public", name))
}

/// Sets up capture on this computer: the state row, a trigger on every synced table, and (once) a baseline change for
/// every row that already exists, so a new teammate receives data from before sync was switched on.
pub async fn install(c: &Client, device_id: &str) -> Result<(), DbError> {
    // Launch runs this while the job runner is already writing (and so firing the capture trigger). Each step retries
    // on a deadlock or a lock wait that ran out, which Postgres resolves by cancelling one side.
    retry_locks(|| install_schema(c)).await?;
    execute(c, "insert into climbos_sync.state (id, device_id) values (1, $1) on conflict (id) do nothing", &[p(device_id)]).await?;
    let tables = synced_tables(c).await?;
    retry_locks(|| capture_triggers(c, &tables)).await?;
    retry_locks(|| baseline(c, device_id, &tables)).await
}

/// The text of the sync schema this build installs; stored after installing so later launches skip the DDL.
pub fn schema_hash() -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(SYNC_SCHEMA.as_bytes());
    h.update([0u8]);
    h.update(SYNC_MERGE.as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn lock_conflict(e: &DbError) -> bool {
    // 40P01 deadlock_detected, 55P03 lock_not_available (lock_timeout).
    matches!(e.code.as_deref(), Some("40P01") | Some("55P03"))
}

async fn retry_locks<F, Fut>(mut step: F) -> Result<(), DbError>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<(), DbError>>,
{
    let mut tries = 0u64;
    loop {
        match step().await {
            Err(e) if lock_conflict(&e) && tries < 40 => {
                tries += 1;
                tokio::time::sleep(std::time::Duration::from_millis((150 * tries).min(1000))).await;
            }
            other => return other,
        }
    }
}

/// Creates or upgrades the climbos_sync schema, unless this build's version is already installed. Running the DDL
/// takes exclusive locks on the change-log and team tables, so it does it only when needed and takes them all first. It gives
/// up any wait after 500 ms, shorter than Postgres's 1 s deadlock_timeout, so when it and a job's transaction wait on
/// each other it's always the set-up that backs off and retries, never the job that's cancelled.
async fn install_schema(c: &Client) -> Result<(), DbError> {
    let hash = schema_hash();
    let have = query_one(c, "select to_regclass('climbos_sync.meta') is not null as ok", &[]).await?;
    if have.and_then(|r| r.get("ok").and_then(Value::as_bool)) == Some(true) {
        let row = query_one(c, "select schema_hash from climbos_sync.meta where id = 1", &[]).await?;
        if row.as_ref().and_then(|r| text(r, "schema_hash")).as_deref() == Some(hash.as_str()) {
            return Ok(());
        }
    }
    in_tx(c, async {
        c.batch_execute("set local lock_timeout = '500ms'").await?;
        // In a lock cycle Postgres cancels whichever side's deadlock check runs first: checking sooner here (it's a
        // superuser setting; skipped if not allowed) makes the set-up the one cancelled and retried, never a job.
        if c.batch_execute("set local deadlock_timeout = '50ms'").await.is_err() {
            c.batch_execute("rollback; begin; set local lock_timeout = '500ms'").await?;
        }
        let existing = query(c, "select quote_ident(schemaname) || '.' || quote_ident(tablename) as t from pg_tables where schemaname in ('climbos_sync', 'climbos_team') order by schemaname, tablename", &[]).await?;
        let names: Vec<String> = existing.iter().filter_map(|r| text(r, "t")).collect();
        if !names.is_empty() {
            c.batch_execute(&format!("lock table {} in access exclusive mode", names.join(", "))).await?;
        }
        c.batch_execute(SYNC_SCHEMA).await?;
        c.batch_execute(SYNC_MERGE).await?;
        c.batch_execute("create table if not exists climbos_sync.meta (id int primary key check (id = 1), schema_hash text not null)").await?;
        execute(c, "insert into climbos_sync.meta (id, schema_hash) values (1, $1) on conflict (id) do update set schema_hash = excluded.schema_hash", &[p(&hash)]).await?;
        Ok(())
    })
    .await
}

/// A capture trigger on every synced table that doesn't have one yet (migrations add tables between launches).
async fn capture_triggers(c: &Client, tables: &[TableInfo]) -> Result<(), DbError> {
    for t in tables {
        let (schema, name) = split_name(&t.name);
        let exists = query(
            c,
            "select 1 from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace where g.tgname = $1 and n.nspname = $2 and c.relname = $3",
            &[p("climbos_sync_capture"), p(schema), p(name)],
        )
        .await?;
        if exists.is_empty() {
            let args = t.pk.iter().map(|k| quote_lit(k)).collect::<Vec<_>>().join(", ");
            c.batch_execute(&format!(
                "create trigger climbos_sync_capture after insert or update or delete on {}.{} for each row execute function climbos_sync.capture({args})",
                quote_ident(schema),
                quote_ident(name)
            ))
            .await?;
        }
    }
    Ok(())
}

/// Once per computer: a change for every row that already exists, so a new teammate receives data from before sync.
async fn baseline(c: &Client, device_id: &str, tables: &[TableInfo]) -> Result<(), DbError> {
    let done = query_one(c, "select baseline_done from climbos_sync.state where id = 1", &[]).await?;
    if done.and_then(|r| r.get("baseline_done").and_then(Value::as_bool)) != Some(true) {
        in_tx(c, async {
            for t in tables {
                let key_expr = format!("jsonb_build_object({})", t.pk.iter().map(|k| format!("{}, r.{}", quote_lit(k), quote_ident(k))).collect::<Vec<_>>().join(", "));
                let (schema, name) = split_name(&t.name);
                execute(
                    c,
                    &format!(
                        "with rows as (select {key_expr} as pk, to_jsonb(r) as row from {}.{} r),
                              stamped as (select pk, row, climbos_sync.next_hlc() as hlc from rows)
                         , ins as (insert into climbos_sync.changes (hlc, origin, tbl, pk, op, row)
                                   select hlc, $1, $2, pk, 'upsert', row from stamped returning hlc, pk)
                         insert into climbos_sync.versions (tbl, pk, hlc) select $2, pk, hlc from ins
                         on conflict (tbl, pk) do update set hlc = excluded.hlc",
                        quote_ident(schema),
                        quote_ident(name)
                    ),
                    &[p(device_id), p(&t.name)],
                )
                .await?;
            }
            execute(c, "update climbos_sync.state set baseline_done = true where id = 1", &[]).await?;
            Ok(())
        })
        .await?;
    }
    Ok(())
}

/// Starts this Mac's log afresh (a Mac joining a team): its own changes so far stay out of the team's log.
pub async fn reset_log(c: &Client) -> Result<(), DbError> {
    c.batch_execute("delete from climbos_sync.changes; delete from climbos_sync.versions; delete from climbos_sync.fields; delete from climbos_sync.conflicts; delete from climbos_sync.pruned; delete from climbos_sync.scrub; update climbos_sync.state set baseline_done = true").await?;
    Ok(())
}

fn change_of(r: &Row) -> Change {
    Change {
        hlc: text(r, "hlc").unwrap_or_default(),
        origin: text(r, "origin").unwrap_or_default(),
        tbl: text(r, "tbl").unwrap_or_default(),
        pk: r.get("pk").cloned().unwrap_or(Value::Null),
        op: text(r, "op").unwrap_or_default(),
        row: r.get("row").cloned().filter(|v| !v.is_null()),
        cols: r.get("cols").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()),
        prev: text(r, "prev"),
    }
}

/// Changes this computer has that a peer with `vector` (origin → highest HLC it has) hasn't seen.
pub async fn changes_since(c: &Client, vector: &Map<String, Value>, limit: usize) -> Result<(Vec<Change>, bool), DbError> {
    let rows = query(
        c,
        "select c.hlc, c.origin, c.tbl, c.pk, c.op, c.row, c.cols, c.prev
           from climbos_sync.changes c
           left join jsonb_each_text($1::jsonb) v(origin, hlc) on v.origin = c.origin
          where v.hlc is null or c.hlc > v.hlc
          order by c.hlc
          limit $2",
        &[p(Value::Object(vector.clone()).to_string()), p((limit + 1).to_string())],
    )
    .await?;
    let more = rows.len() > limit;
    Ok((rows.iter().take(limit).map(change_of).collect(), more))
}

/// What this computer has received from each origin (sent with a pull).
pub async fn my_vector(c: &Client) -> Result<Map<String, Value>, DbError> {
    let rows = query(
        c,
        "select origin, max(hlc) as hlc from (
           select origin, hlc from climbos_sync.received
           union all select origin, max(hlc) from climbos_sync.changes group by origin
         ) x group by origin",
        &[],
    )
    .await?;
    Ok(rows.iter().filter_map(|r| Some((text(r, "origin")?, Value::String(text(r, "hlc")?)))).collect())
}

/// The SQL for column `i` of `t` read from the row in `$1` (aliased `r`, a `jsonb_populate_record` of it). JSON columns
/// are copied as they are (a JSON string stays a string). A row's JSON null is an SQL NULL (the row can't tell them
/// apart, and check constraints such as "null or an object" refuse a JSON null), except in a column that can't be null.
fn value_sql(t: &TableInfo, i: usize) -> String {
    let x = &t.cols[i];
    let ty = t.types.get(i).map(String::as_str).unwrap_or("");
    if ty != "jsonb" && ty != "json" {
        return format!("r.{}", quote_ident(x));
    }
    let v = format!("($1::jsonb -> {})", quote_lit(x));
    if t.notnull.get(i).copied().unwrap_or(false) {
        format!("{v}::{ty}")
    } else {
        format!("nullif({v}, 'null'::jsonb)::{ty}")
    }
}

fn target_of(tbl: &str) -> String {
    let (schema, name) = split_name(tbl);
    format!("{}.{}", quote_ident(schema), quote_ident(name))
}

/// `where` for the row with the key in `$1` (`alias`: the table's alias, or empty).
fn key_where(t: &TableInfo, target: &str, alias: &str) -> String {
    let a = if alias.is_empty() { String::new() } else { format!("{alias}.") };
    t.pk.iter().map(|col| format!("{a}{0} = (jsonb_populate_record(null::{target}, $1::jsonb)).{0}", quote_ident(col))).collect::<Vec<_>>().join(" and ")
}

/// Writes one change into its table (a delete, or an insert that updates an existing row).
pub(crate) async fn write_row(c: &Client, t: &TableInfo, ch: &Change) -> Result<(), DbError> {
    let target = target_of(&ch.tbl);
    if ch.op == "delete" {
        execute(c, &format!("delete from {target} where {}", key_where(t, &target, "")), &[p(ch.pk.to_string())]).await?;
        return Ok(());
    }
    let cols = t.cols.iter().map(|x| quote_ident(x)).collect::<Vec<_>>().join(", ");
    let values = (0..t.cols.len()).map(|i| value_sql(t, i)).collect::<Vec<_>>().join(", ");
    let updates = t.cols.iter().filter(|x| !t.pk.contains(x)).map(|x| format!("{0} = excluded.{0}", quote_ident(x))).collect::<Vec<_>>();
    let conflict = t.pk.iter().map(|x| quote_ident(x)).collect::<Vec<_>>().join(", ");
    let action = if updates.is_empty() { "nothing".to_string() } else { format!("update set {}", updates.join(", ")) };
    let row = ch.row.clone().unwrap_or(Value::Null).to_string();
    execute(c, &format!("insert into {target} ({cols}) select {values} from jsonb_populate_record(null::{target}, $1::jsonb) as r on conflict ({conflict}) do {action}"), &[p(row)]).await?;
    Ok(())
}

/// Writes only `cols` of the change's row into the existing row (a per-field merge).
async fn write_cols(c: &Client, t: &TableInfo, ch: &Change, cols: &[String]) -> Result<(), DbError> {
    if cols.is_empty() {
        return Ok(());
    }
    let target = target_of(&ch.tbl);
    let sets = cols
        .iter()
        .filter_map(|x| t.cols.iter().position(|y| y == x).map(|i| format!("{} = {}", quote_ident(x), value_sql(t, i))))
        .collect::<Vec<_>>()
        .join(", ");
    let wh = t.pk.iter().map(|k| format!("d.{0} = r.{0}", quote_ident(k))).collect::<Vec<_>>().join(" and ");
    let row = ch.row.clone().unwrap_or(Value::Null).to_string();
    execute(c, &format!("update {target} as d set {sets} from jsonb_populate_record(null::{target}, $1::jsonb) as r where {wh}"), &[p(row)]).await?;
    Ok(())
}

pub(crate) async fn version_of(c: &Client, tbl: &str, pk: &Value) -> Result<Option<String>, DbError> {
    Ok(query_one(c, "select hlc from climbos_sync.versions where tbl = $1 and pk = $2::jsonb", &[p(tbl), p(pk.to_string())]).await?.and_then(|r| text(&r, "hlc")))
}

pub(crate) async fn set_version(c: &Client, ch: &Change) -> Result<(), DbError> {
    execute(c, "insert into climbos_sync.versions (tbl, pk, hlc) values ($1, $2::jsonb, $3) on conflict (tbl, pk) do update set hlc = excluded.hlc", &[p(&ch.tbl), p(ch.pk.to_string()), p(&ch.hlc)]).await?;
    Ok(())
}

/// The Mac that made a change, from its HLC (`<ms>-<counter>-<device>`).
pub fn origin_of(hlc: &str) -> &str {
    hlc.splitn(3, '-').nth(2).unwrap_or("")
}

/// Columns whose edits never count as a conflict: they change with every edit (still merged, newest wins).
const BOOKKEEPING: [&str; 4] = ["updated_at", "updated_by", "modified_at", "last_synced_at"];

fn conflict_worthy(tbl: &str, col: &str) -> bool {
    !BOOKKEEPING.contains(&col) && !tbl.starts_with("climbos_team.") && tbl != "auth.users"
}

/// Equal JSON values (numbers by value: 1.0 and 1 are the same).
fn same(a: Option<&Value>, b: Option<&Value>) -> bool {
    let n = Value::Null;
    match (a.unwrap_or(&n), b.unwrap_or(&n)) {
        (Value::Number(x), Value::Number(y)) => x == y || x.as_f64() == y.as_f64(),
        (x, y) => x == y,
    }
}

/// A row's version and per-column clocks here.
struct Clocks {
    version: Option<String>,
    base: Option<String>,
    clocks: Map<String, Value>,
}

impl Clocks {
    fn of(&self, col: &str) -> &str {
        self.clocks.get(col).and_then(Value::as_str).or(self.base.as_deref()).or(self.version.as_deref()).unwrap_or("")
    }
    fn max(&self) -> &str {
        self.version.as_deref().unwrap_or("")
    }
}

async fn clocks_of(c: &Client, tbl: &str, pk: &Value) -> Result<Clocks, DbError> {
    let r = query_one(
        c,
        "select v.hlc, f.base, f.clocks from climbos_sync.versions v left join climbos_sync.fields f on f.tbl = v.tbl and f.pk = v.pk where v.tbl = $1 and v.pk = $2::jsonb",
        &[p(tbl), p(pk.to_string())],
    )
    .await?;
    Ok(match r {
        Some(r) => Clocks { version: text(&r, "hlc"), base: text(&r, "base"), clocks: r.get("clocks").and_then(Value::as_object).cloned().unwrap_or_default() },
        None => Clocks { version: None, base: None, clocks: Map::new() },
    })
}

async fn local_row(c: &Client, t: &TableInfo, pk: &Value) -> Result<Option<Map<String, Value>>, DbError> {
    let target = target_of(&t.name);
    Ok(query_one(c, &format!("select to_jsonb(d) as row from {target} d where {}", key_where(t, &target, "d")), &[p(pk.to_string())]).await?.and_then(|r| r.get("row").and_then(Value::as_object).cloned()))
}

#[allow(clippy::too_many_arguments)] // one row of climbos_sync.conflicts, column by column
async fn note_conflict(c: &Client, ch: &Change, col: &str, kept: Option<&Value>, lost: Option<&Value>, kept_hlc: &str, lost_hlc: &str, side: &str) -> Result<(), DbError> {
    execute(
        c,
        "insert into climbos_sync.conflicts (tbl, pk, col, kept, lost, kept_hlc, lost_hlc, side) values ($1, $2::jsonb, $3, $4::jsonb, $5::jsonb, $6, $7, $8)
         on conflict (tbl, pk, col) do update set kept = excluded.kept, lost = excluded.lost, kept_hlc = excluded.kept_hlc, lost_hlc = excluded.lost_hlc, side = excluded.side, at = now(), resolved_at = null",
        &[p(&ch.tbl), p(ch.pk.to_string()), p(col), p(kept.cloned().unwrap_or(Value::Null).to_string()), p(lost.cloned().unwrap_or(Value::Null).to_string()), p(kept_hlc), p(lost_hlc), p(side)],
    )
    .await?;
    Ok(())
}

/// The value `col` had before the change at `clock` set it (from the newest earlier change that set it), if the
/// log still has it.
async fn value_before(c: &Client, tbl: &str, pk: &Value, col: &str, clock: &str) -> Result<Option<Value>, DbError> {
    Ok(query_one(
        c,
        "select row -> $3 as v from climbos_sync.changes where tbl = $1 and pk = $2::jsonb and hlc < $4 and row ? $3 and (cols is null or $3 = any (cols)) order by hlc desc limit 1",
        &[p(tbl), p(pk.to_string()), p(col), p(clock)],
    )
    .await?
    .and_then(|r| r.get("v").cloned()))
}

/// The version a logged change's writer had before it (None: unknown, or no longer in the log).
async fn prev_of(c: &Client, hlc: &str) -> Result<Option<String>, DbError> {
    Ok(query_one(c, "select prev from climbos_sync.changes where hlc = $1 and origin = $2", &[p(hlc), p(origin_of(hlc))]).await?.and_then(|r| text(&r, "prev")))
}

/// What applying one upsert to an existing row did.
#[derive(Debug, Default)]
struct Merged {
    took: Vec<String>,
    /// Columns where the incoming row (as a Mac on an earlier version writes it whole) is older than this Mac's value.
    stale: Vec<String>,
    conflicts: usize,
}

/// Per-field merge of an upsert into a row this Mac has: each column takes the newest value by its own clock, so two
/// people editing different fields at the same time both keep their edits. Two edits of the same field at the same
/// time: the newer stays and the other is kept in `climbos_sync.conflicts` for the sync center.
async fn merge_upsert(c: &Client, t: &TableInfo, ch: &Change, k: &Clocks, row: &Map<String, Value>) -> Result<Merged, DbError> {
    let mut m = Merged::default();
    let incoming = ch.row.as_ref().and_then(Value::as_object);
    let writable = t.cols.iter().filter(|x| !t.pk.contains(x));
    let considered: Vec<&String> = match &ch.cols {
        Some(cs) => writable.filter(|x| cs.contains(x)).collect(),
        None => writable.collect(),
    };
    for col in considered {
        let clock = k.of(col);
        let (mine, theirs) = (row.get(col.as_str()), incoming.and_then(|r| r.get(col.as_str())));
        let differs = !same(mine, theirs);
        let worthy = differs && !clock.is_empty() && origin_of(clock) != ch.origin && conflict_worthy(&ch.tbl, col);
        if ch.hlc.as_str() > clock {
            m.took.push(col.clone());
            // Theirs replaces mine: a conflict when their writer hadn't seen mine (its version then was older than
            // mine). An earlier version doesn't say, and sends every field: a conflict when theirs is the value this
            // field had before mine (their row simply didn't have my edit yet).
            let unseen = match ch.prev.as_deref() {
                Some(pv) => pv < clock,
                None => worthy && value_before(c, &ch.tbl, &ch.pk, col, clock).await?.is_some_and(|v| same(Some(&v), theirs)),
            };
            if worthy && unseen {
                note_conflict(c, ch, col, theirs, mine, &ch.hlc, clock, "theirs").await?;
                m.conflicts += 1;
            }
        } else if differs && !clock.is_empty() && origin_of(clock) != ch.origin && prev_of(c, clock).await?.is_none_or(|pv| pv < ch.hlc) {
            // Mine stays, made without seeing theirs: their row is out of date in this field. From an earlier
            // version (no `cols`), whose rows carry every field, that is usually a field they didn't touch: no
            // conflict then, only the merged row sent after it.
            if worthy && ch.cols.is_some() {
                note_conflict(c, ch, col, mine, theirs, clock, &ch.hlc, "mine").await?;
                m.conflicts += 1;
            }
            m.stale.push(col.clone());
        }
    }
    // Columns the change didn't touch whose value in its row is older than this Mac's (made at the same time).
    if let (Some(cs), Some(prev), Some(inc)) = (&ch.cols, &ch.prev, incoming) {
        for col in t.cols.iter().filter(|x| !t.pk.contains(x) && !cs.contains(x)) {
            let clock = k.of(col);
            if clock > prev.as_str() && origin_of(clock) != ch.origin && !same(row.get(col.as_str()), inc.get(col.as_str())) {
                m.stale.push(col.clone());
            }
        }
    }
    write_cols(c, t, ch, &m.took).await?;
    let all = t.cols.iter().filter(|x| !t.pk.contains(x)).count();
    if m.took.len() == all {
        execute(c, "delete from climbos_sync.fields where tbl = $1 and pk = $2::jsonb", &[p(&ch.tbl), p(ch.pk.to_string())]).await?;
    } else if !m.took.is_empty() {
        let clocks: Map<String, Value> = m.took.iter().map(|x| (x.clone(), Value::String(ch.hlc.clone()))).collect();
        let base = k.base.clone().or(k.version.clone()).unwrap_or_else(|| ch.hlc.clone());
        execute(
            c,
            "insert into climbos_sync.fields (tbl, pk, base, clocks) values ($1, $2::jsonb, $3, $4::jsonb) on conflict (tbl, pk) do update set clocks = climbos_sync.fields.clocks || excluded.clocks",
            &[p(&ch.tbl), p(ch.pk.to_string()), p(base), p(Value::Object(clocks).to_string())],
        )
        .await?;
    }
    if ch.hlc.as_str() > k.max() {
        set_version(c, ch).await?;
    }
    Ok(m)
}

/// Moves a row's version without moving any column's clock (an update that changed nothing, or a merged row sent
/// again): the columns keep the clock they had, in a `fields` row.
async fn bump_version(c: &Client, tbl: &str, pk: &Value, k: &Clocks, hlc: &str) -> Result<(), DbError> {
    if k.version.as_deref().is_some_and(|v| v >= hlc) {
        return Ok(());
    }
    if let Some(v) = &k.version {
        execute(c, "insert into climbos_sync.fields (tbl, pk, base, clocks) values ($1, $2::jsonb, $3, '{}') on conflict (tbl, pk) do nothing", &[p(tbl), p(pk.to_string()), p(v)]).await?;
    }
    execute(c, "insert into climbos_sync.versions (tbl, pk, hlc) values ($1, $2::jsonb, $3) on conflict (tbl, pk) do update set hlc = excluded.hlc", &[p(tbl), p(pk.to_string()), p(hlc)]).await?;
    Ok(())
}

/// After a merge left this row different from a change's row: a new change from this Mac with the merged row and no
/// columns (`cols` empty), so a Mac on an earlier version, which writes rows whole and newest last, ends up with the
/// same row as everyone else, while 1.5.10 Macs treat it as an update that changed nothing (no clock moves, so it is
/// never mistaken for an edit, and never sent again).
async fn echo(c: &Client, t: &TableInfo, ch: &Change) -> Result<(), DbError> {
    let Some(row) = local_row(c, t, &ch.pk).await? else { return Ok(()) };
    let k = clocks_of(c, &ch.tbl, &ch.pk).await?;
    let r = query_one(
        c,
        "with h as (select climbos_sync.next_hlc() as hlc)
         insert into climbos_sync.changes (hlc, origin, tbl, pk, op, row, cols, prev)
         select h.hlc, s.device_id, $1, $2::jsonb, 'upsert', $3::jsonb, '{}', $4 from h, climbos_sync.state s returning hlc",
        &[p(&ch.tbl), p(ch.pk.to_string()), p(Value::Object(row).to_string()), k.version.clone()],
    )
    .await?;
    if let Some(h) = r.and_then(|r| text(&r, "hlc")) {
        bump_version(c, &ch.tbl, &ch.pk, &k, &h).await?;
        execute(c, "select pg_notify('climbos_sync', '')", &[]).await?;
    }
    Ok(())
}

/// Sets one field of a synced record as an ordinary edit on this Mac (captured and synced, so it wins everywhere):
/// the sync center's "Use overwritten" on a conflict. Returns whether the record was there.
pub async fn set_field(c: &Client, tbl: &str, pk: &Value, col: &str, value: &Value) -> Result<bool, DbError> {
    let tables = synced_tables(c).await?;
    let Some(t) = tables.iter().find(|t| t.name == tbl) else { return Ok(false) };
    let Some(i) = t.cols.iter().position(|x| x == col).filter(|_| !t.pk.iter().any(|k| k == col)) else { return Ok(false) };
    let mut row = pk.as_object().cloned().unwrap_or_default();
    row.insert(col.to_string(), value.clone());
    let target = target_of(tbl);
    let wh = t.pk.iter().map(|k| format!("d.{0} = r.{0}", quote_ident(k))).collect::<Vec<_>>().join(" and ");
    let n = execute(c, &format!("update {target} as d set {} = {} from jsonb_populate_record(null::{target}, $1::jsonb) as r where {wh}", quote_ident(col), value_sql(t, i)), &[p(Value::Object(row).to_string())]).await?;
    Ok(n > 0)
}

/// What one apply did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Applied {
    pub written: usize,
    pub conflicts: usize,
}

/// Applies changes from a peer: deletes and new rows by the newest HLC (last writer wins), updates field by field
/// (each column keeps its newest value; two edits of one field at the same time are kept as a conflict), triggers and
/// foreign key checks off while applying (rows can arrive in any order), and every change kept in the log so it can be
/// passed on to other Macs. Returns how many rows were written.
pub async fn apply_changes(c: &Client, changes: &[Change]) -> Result<usize, DbError> {
    Ok(apply_changes_counted(c, changes).await?.written)
}

/// [`apply_changes`], also counting the conflicts kept.
pub async fn apply_changes_counted(c: &Client, changes: &[Change]) -> Result<Applied, DbError> {
    if changes.is_empty() {
        return Ok(Applied::default());
    }
    let tables: std::collections::HashMap<String, TableInfo> = synced_tables(c).await?.into_iter().map(|t| (t.name.clone(), t)).collect();
    let mut sorted: Vec<&Change> = changes.iter().collect();
    sorted.sort_by(|a, b| a.hlc.cmp(&b.hlc));
    in_tx(c, async {
        c.batch_execute("set local session_replication_role = replica").await?;
        let mut out = Applied::default();
        for ch in sorted {
            let cols = ch.cols.as_ref().map(|cs| format!("{{{}}}", cs.iter().map(|x| format!("\"{}\"", x.replace('\\', "\\\\").replace('"', "\\\""))).collect::<Vec<_>>().join(",")));
            let logged = query(
                c,
                "insert into climbos_sync.changes (hlc, origin, tbl, pk, op, row, cols, prev) values ($1, $2, $3, $4::jsonb, $5, $6::jsonb, $7::text[], $8) on conflict (origin, hlc) do nothing returning seq",
                &[p(&ch.hlc), p(&ch.origin), p(&ch.tbl), p(ch.pk.to_string()), p(&ch.op), ch.row.as_ref().map(Value::to_string), cols, ch.prev.clone()],
            )
            .await?;
            execute(c, "insert into climbos_sync.received (origin, hlc) values ($1, $2) on conflict (origin) do update set hlc = greatest(climbos_sync.received.hlc, excluded.hlc)", &[p(&ch.origin), p(&ch.hlc)]).await?;
            execute(c, "select climbos_sync.observe_hlc($1)", &[p(&ch.hlc)]).await?;
            let Some(t) = tables.get(&ch.tbl) else { continue };
            if logged.is_empty() {
                continue;
            }
            let k = clocks_of(c, &ch.tbl, &ch.pk).await?;
            // One bad row mustn't stop the rest: each row is applied in its own savepoint.
            c.batch_execute("savepoint climbos_row").await?;
            let step: Result<Option<Merged>, DbError> = async {
                if ch.op == "delete" || k.version.is_none() {
                    if k.version.as_deref().is_some_and(|v| v >= ch.hlc.as_str()) {
                        return Ok(None);
                    }
                    write_row(c, t, ch).await?;
                    execute(c, "delete from climbos_sync.fields where tbl = $1 and pk = $2::jsonb", &[p(&ch.tbl), p(ch.pk.to_string())]).await?;
                    if ch.op == "delete" {
                        execute(c, "delete from climbos_sync.conflicts where tbl = $1 and pk = $2::jsonb", &[p(&ch.tbl), p(ch.pk.to_string())]).await?;
                    }
                    set_version(c, ch).await?;
                    return Ok(Some(Merged { took: vec![String::new()], ..Default::default() }));
                }
                // An update that changed nothing (or a merged row sent again for earlier versions): only the version moves.
                if ch.cols.as_ref().is_some_and(Vec::is_empty) {
                    bump_version(c, &ch.tbl, &ch.pk, &k, &ch.hlc).await?;
                    return Ok(None);
                }
                let Some(row) = local_row(c, t, &ch.pk).await? else {
                    // Deleted here (by an older change, or never arrived): the row as the change has it.
                    if k.version.as_deref().is_some_and(|v| v >= ch.hlc.as_str()) {
                        return Ok(None);
                    }
                    write_row(c, t, ch).await?;
                    execute(c, "delete from climbos_sync.fields where tbl = $1 and pk = $2::jsonb", &[p(&ch.tbl), p(ch.pk.to_string())]).await?;
                    set_version(c, ch).await?;
                    return Ok(Some(Merged { took: vec![String::new()], ..Default::default() }));
                };
                let m = merge_upsert(c, t, ch, &k, &row).await?;
                // A Mac on an earlier version writes this change's row whole: send the merged row after it.
                if !m.stale.is_empty() {
                    echo(c, t, ch).await?;
                }
                Ok(Some(m))
            }
            .await;
            match step {
                Err(e) => {
                    c.batch_execute("rollback to savepoint climbos_row").await?;
                    execute(
                        c,
                        "insert into climbos_sync.failed (origin, hlc, tbl, pk, error) values ($1, $2, $3, $4::jsonb, $5) on conflict do nothing",
                        &[p(&ch.origin), p(&ch.hlc), p(&ch.tbl), p(ch.pk.to_string()), p(e.message)],
                    )
                    .await?;
                }
                Ok(m) => {
                    c.batch_execute("release savepoint climbos_row").await?;
                    if let Some(m) = m {
                        if !m.took.is_empty() {
                            out.written += 1;
                        }
                        out.conflicts += m.conflicts;
                    }
                }
            }
        }
        Ok(out)
    })
    .await
}

/// This computer's own changes that no peer has confirmed yet.
pub async fn pending_count(c: &Client) -> Result<i64, DbError> {
    let r = query_one(
        c,
        "select count(*)::int as n from climbos_sync.changes c, climbos_sync.state s
          where c.origin = s.device_id and c.hlc > coalesce((select max(hlc) from climbos_sync.acks), '')",
        &[],
    )
    .await?;
    Ok(r.map(|r| int(&r, "n")).unwrap_or(0))
}

/// What a retry of teammates' changes that couldn't be saved here did.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryOutcome {
    pub saved: usize,
    pub cleared: usize,
    pub still_failing: usize,
}

/// Tries again to save teammates' changes that couldn't be saved here (`climbos_sync.failed`), all of them or the ones
/// named by origin and HLC. A change since overtaken by a newer one, or whose log entry is gone, is cleared; one that
/// still fails keeps its row with the new error.
pub async fn retry_failed(c: &Client, keys: Option<&[(String, String)]>) -> Result<RetryOutcome, DbError> {
    let tables: std::collections::HashMap<String, TableInfo> = synced_tables(c).await?.into_iter().map(|t| (t.name.clone(), t)).collect();
    let keys_json = keys.map(|k| Value::Array(k.iter().map(|(o, h)| json!({ "origin": o, "hlc": h })).collect()).to_string());
    in_tx(c, async {
        c.batch_execute("set local session_replication_role = replica").await?;
        let mut out = RetryOutcome::default();
        let rows = query(
            c,
            "select f.origin, f.hlc, f.tbl, f.pk, c.op, c.row
               from climbos_sync.failed f
               left join climbos_sync.changes c on c.origin = f.origin and c.hlc = f.hlc
              where $1::jsonb is null or exists (select 1 from jsonb_to_recordset($1::jsonb) k(origin text, hlc text) where k.origin = f.origin and k.hlc = f.hlc)
              order by f.hlc",
            &[keys_json],
        )
        .await?;
        for r in &rows {
            let ch = change_of(r);
            let t = tables.get(&ch.tbl);
            let newer = version_of(c, &ch.tbl, &ch.pk).await?.is_some_and(|v| v >= ch.hlc);
            // Nothing left to save: the table no longer syncs, the log entry is gone, or a newer change already won.
            let Some(t) = t.filter(|_| !ch.op.is_empty() && !newer) else {
                clear_failed(c, &ch).await?;
                out.cleared += 1;
                continue;
            };
            c.batch_execute("savepoint climbos_row").await?;
            if let Err(e) = write_row(c, t, &ch).await {
                c.batch_execute("rollback to savepoint climbos_row").await?;
                execute(c, "update climbos_sync.failed set error = $3, at = now() where origin = $1 and hlc = $2", &[p(&ch.origin), p(&ch.hlc), p(e.message)]).await?;
                out.still_failing += 1;
                continue;
            }
            c.batch_execute("release savepoint climbos_row").await?;
            set_version(c, &ch).await?;
            clear_failed(c, &ch).await?;
            out.saved += 1;
        }
        Ok(out)
    })
    .await
}

async fn clear_failed(c: &Client, ch: &Change) -> Result<(), DbError> {
    execute(c, "delete from climbos_sync.failed where origin = $1 and hlc = $2", &[p(&ch.origin), p(&ch.hlc)]).await?;
    Ok(())
}

/// Notes that a teammate pulled from this Mac (LAN): what it has of this Mac's changes, and when.
pub async fn note_peer(c: &Client, peer: &str, my_hlc_they_have: Option<&str>) -> Result<(), DbError> {
    if let Some(h) = my_hlc_they_have {
        execute(c, "insert into climbos_sync.acks (peer, hlc) values ($1, $2) on conflict (peer) do update set hlc = greatest(climbos_sync.acks.hlc, excluded.hlc), at = now()", &[p(peer), p(h)]).await?;
    }
    execute(c, "insert into climbos_sync.seen (device_id) values ($1) on conflict (device_id) do update set at = now()", &[p(peer)]).await?;
    Ok(())
}

// ---------------------------------------------------------------- pruning the change log (G45)

/// What a prune did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pruned {
    /// Changes taken out because newer ones replace them.
    pub dropped: usize,
    /// Records an erasure touched whose old versions were taken out.
    pub scrubbed: usize,
}

/// Changes per prune statement (by `seq`), so a prune never holds the log for long.
const PRUNE_WINDOW: i64 = 20_000;

/// Takes out of the log what no Mac needs any more, and what an erasure must not leave behind:
/// - a change is dropped once a newer change of the same record replaces everything it set (a deletion, a whole-row
///   write, or an update of the same columns or more). Whichever change a teammate still lacks, the newest value of
///   every column stays in the log, so a Mac that joins later still receives every record whole, and acknowledgements
///   aren't needed: what is dropped would lose to what stays wherever it arrived;
/// - records an erasure touched (`climbos_sync.scrub`) keep one fresh version (or their deletion): every older
///   version, with the erased values in it, goes;
/// - each dropped change is queued (`climbos_sync.pruned`) to be dropped from the relay's copy too (cloud.rs), once
///   the change that replaces it is there.
///
/// Changes a teammate couldn't save here (`climbos_sync.failed`) stay for their retry.
pub async fn prune(c: &Client) -> Result<Pruned, DbError> {
    let mut out = Pruned { scrubbed: scrub(c).await?, ..Default::default() };
    let range = query_one(c, "select coalesce(min(seq), 0)::text as lo, coalesce(max(seq), 0)::text as hi from climbos_sync.changes", &[]).await?;
    let (lo, hi) = range.map(|r| (int(&r, "lo"), int(&r, "hi"))).unwrap_or((0, 0));
    let mut from = lo - 1;
    while from < hi {
        let to = from + PRUNE_WINDOW;
        let n = execute(
            c,
            "with doomed as (
               select x.seq, x.origin, x.hlc, y.seq as by_seq
                 from climbos_sync.changes x
                 cross join lateral (
                   select y.seq from climbos_sync.changes y
                    where y.tbl = x.tbl and y.pk = x.pk and y.hlc > x.hlc
                      and (y.op = 'delete' or y.cols is null or (x.op = 'upsert' and x.cols is not null and x.cols <@ y.cols))
                    order by y.hlc desc limit 1) y
                where x.seq > $1::bigint and x.seq <= $2::bigint
                  and not exists (select 1 from climbos_sync.failed f where f.origin = x.origin and f.hlc = x.hlc)
             ),
             heard as (
               insert into climbos_sync.received (origin, hlc) select origin, max(hlc) from doomed group by origin
               on conflict (origin) do update set hlc = greatest(climbos_sync.received.hlc, excluded.hlc)
             ),
             queued as (insert into climbos_sync.pruned (origin, hlc, by_seq) select origin, hlc, by_seq from doomed on conflict do nothing)
             delete from climbos_sync.changes c using doomed d where c.seq = d.seq",
            &[p(from.to_string()), p(to.to_string())],
        )
        .await?;
        out.dropped += n as usize;
        from = to;
    }
    // Conflicts settled a month ago, or left alone for three, and relay deletions that never found a relay that takes them.
    c.batch_execute(
        "delete from climbos_sync.conflicts where (resolved_at is not null and resolved_at < now() - interval '30 days') or at < now() - interval '90 days';
         delete from climbos_sync.pruned where at < now() - interval '30 days';",
    )
    .await?;
    Ok(out)
}

/// Only the erasure part of [`prune`] (cheap: nothing to do unless an erasure ran).
pub async fn scrub_only(c: &Client) -> Result<Pruned, DbError> {
    Ok(Pruned { scrubbed: scrub(c).await?, ..Default::default() })
}

/// The erasure part of [`prune`]: each queued record gets one fresh change (its row now, or its deletion) and loses
/// every older one, with any conflict or failed save kept for it. Returns how many records.
async fn scrub(c: &Client) -> Result<usize, DbError> {
    let keys = query(c, "select tbl, pk from climbos_sync.scrub order by at limit 500", &[]).await?;
    if keys.is_empty() {
        return Ok(0);
    }
    let tables: std::collections::HashMap<String, TableInfo> = synced_tables(c).await?.into_iter().map(|t| (t.name.clone(), t)).collect();
    let mut n = 0;
    for k in &keys {
        let tbl = text(k, "tbl").unwrap_or_default();
        let pk = k.get("pk").cloned().unwrap_or(Value::Null);
        in_tx(c, async {
            let row = match tables.get(&tbl) {
                Some(t) => local_row(c, t, &pk).await?,
                None => None,
            };
            execute(
                c,
                "insert into climbos_sync.received (origin, hlc) select origin, max(hlc) from climbos_sync.changes where tbl = $1 and pk = $2::jsonb group by origin
                 on conflict (origin) do update set hlc = greatest(climbos_sync.received.hlc, excluded.hlc)",
                &[p(&tbl), p(pk.to_string())],
            )
            .await?;
            let old = query(c, "delete from climbos_sync.changes where tbl = $1 and pk = $2::jsonb returning origin, hlc", &[p(&tbl), p(pk.to_string())]).await?;
            for q in ["delete from climbos_sync.failed where tbl = $1 and pk = $2::jsonb", "delete from climbos_sync.conflicts where tbl = $1 and pk = $2::jsonb", "delete from climbos_sync.fields where tbl = $1 and pk = $2::jsonb", "delete from climbos_sync.scrub where tbl = $1 and pk = $2::jsonb"] {
                execute(c, q, &[p(&tbl), p(pk.to_string())]).await?;
            }
            if tables.contains_key(&tbl) {
                let fresh = query_one(
                    c,
                    "with h as (select climbos_sync.next_hlc() as hlc)
                     insert into climbos_sync.changes (hlc, origin, tbl, pk, op, row, prev)
                     select h.hlc, s.device_id, $1, $2::jsonb, case when $3::jsonb is null then 'delete' else 'upsert' end, $3::jsonb,
                            (select hlc from climbos_sync.versions where tbl = $1 and pk = $2::jsonb)
                       from h, climbos_sync.state s returning seq::text, hlc",
                    &[p(&tbl), p(pk.to_string()), row.map(|r| Value::Object(r).to_string())],
                )
                .await?;
                if let Some(f) = fresh {
                    let (seq, hlc) = (text(&f, "seq").unwrap_or_default(), text(&f, "hlc").unwrap_or_default());
                    execute(c, "insert into climbos_sync.versions (tbl, pk, hlc) values ($1, $2::jsonb, $3) on conflict (tbl, pk) do update set hlc = excluded.hlc", &[p(&tbl), p(pk.to_string()), p(hlc)]).await?;
                    let pairs = Value::Array(old.iter().map(|r| json!({ "origin": text(r, "origin"), "hlc": text(r, "hlc") })).collect()).to_string();
                    execute(
                        c,
                        "insert into climbos_sync.pruned (origin, hlc, by_seq) select origin, hlc, $2::bigint from jsonb_to_recordset($1::jsonb) k(origin text, hlc text)
                         on conflict (origin, hlc) do update set by_seq = excluded.by_seq",
                        &[p(pairs), p(seq)],
                    )
                    .await?;
                }
            }
            Ok(())
        })
        .await?;
        n += 1;
    }
    execute(c, "select pg_notify('climbos_sync', '')", &[]).await?;
    Ok(n)
}

/// Dropped changes the relay can drop too: the change that replaced each is already on the relay (`by_seq` at or
/// below `cloud_seq`). Up to `limit`.
pub async fn relay_prunable(c: &Client, limit: usize) -> Result<Vec<(String, String)>, DbError> {
    let rows = query(
        c,
        "select origin, hlc from climbos_sync.pruned where by_seq <= (select cloud_seq from climbos_sync.state where id = 1) order by by_seq limit $1",
        &[p(limit.to_string())],
    )
    .await?;
    Ok(rows.iter().map(|r| (text(r, "origin").unwrap_or_default(), text(r, "hlc").unwrap_or_default())).collect())
}

/// Forgets queued relay deletions (sent, or the relay doesn't take them).
pub async fn relay_pruned(c: &Client, keys: &[(String, String)]) -> Result<(), DbError> {
    let pairs = Value::Array(keys.iter().map(|(o, h)| json!({ "origin": o, "hlc": h })).collect()).to_string();
    execute(c, "delete from climbos_sync.pruned p using jsonb_to_recordset($1::jsonb) k(origin text, hlc text) where p.origin = k.origin and p.hlc = k.hlc", &[p(pairs)]).await?;
    Ok(())
}
