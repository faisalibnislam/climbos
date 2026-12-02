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
    c.batch_execute(SYNC_SCHEMA).await?;
    execute(c, "insert into climbos_sync.state (id, device_id) values (1, $1) on conflict (id) do nothing", &[p(device_id)]).await?;
    let tables = synced_tables(c).await?;
    for t in &tables {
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
    let done = query_one(c, "select baseline_done from climbos_sync.state where id = 1", &[]).await?;
    if done.and_then(|r| r.get("baseline_done").and_then(Value::as_bool)) != Some(true) {
        in_tx(c, async {
            for t in &tables {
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
    c.batch_execute("delete from climbos_sync.changes; delete from climbos_sync.versions; update climbos_sync.state set baseline_done = true").await?;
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
    }
}

/// Changes this computer has that a peer with `vector` (origin → highest HLC it has) hasn't seen.
pub async fn changes_since(c: &Client, vector: &Map<String, Value>, limit: usize) -> Result<(Vec<Change>, bool), DbError> {
    let rows = query(
        c,
        "select c.hlc, c.origin, c.tbl, c.pk, c.op, c.row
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

/// Writes one change into its table (a delete, or an insert that updates an existing row).
async fn write_row(c: &Client, t: &TableInfo, ch: &Change) -> Result<(), DbError> {
    let (schema, name) = split_name(&ch.tbl);
    let target = format!("{}.{}", quote_ident(schema), quote_ident(name));
    if ch.op == "delete" {
        let wh = t.pk.iter().map(|col| format!("{0} = (jsonb_populate_record(null::{target}, $1::jsonb)).{0}", quote_ident(col))).collect::<Vec<_>>().join(" and ");
        execute(c, &format!("delete from {target} where {wh}"), &[p(ch.pk.to_string())]).await?;
        return Ok(());
    }
    let cols = t.cols.iter().map(|x| quote_ident(x)).collect::<Vec<_>>().join(", ");
    // JSON columns are copied as they are (a JSON string stays a string). A row's JSON null is an SQL NULL (the row
    // can't tell them apart, and check constraints such as "null or an object" refuse a JSON null), except in a column
    // that can't be null.
    let values = t
        .cols
        .iter()
        .enumerate()
        .map(|(i, x)| {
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
        })
        .collect::<Vec<_>>()
        .join(", ");
    let updates = t.cols.iter().filter(|x| !t.pk.contains(x)).map(|x| format!("{0} = excluded.{0}", quote_ident(x))).collect::<Vec<_>>();
    let conflict = t.pk.iter().map(|x| quote_ident(x)).collect::<Vec<_>>().join(", ");
    let action = if updates.is_empty() { "nothing".to_string() } else { format!("update set {}", updates.join(", ")) };
    let row = ch.row.clone().unwrap_or(Value::Null).to_string();
    execute(c, &format!("insert into {target} ({cols}) select {values} from jsonb_populate_record(null::{target}, $1::jsonb) as r on conflict ({conflict}) do {action}"), &[p(row)]).await?;
    Ok(())
}

async fn version_of(c: &Client, tbl: &str, pk: &Value) -> Result<Option<String>, DbError> {
    Ok(query_one(c, "select hlc from climbos_sync.versions where tbl = $1 and pk = $2::jsonb", &[p(tbl), p(pk.to_string())]).await?.and_then(|r| text(&r, "hlc")))
}

async fn set_version(c: &Client, ch: &Change) -> Result<(), DbError> {
    execute(c, "insert into climbos_sync.versions (tbl, pk, hlc) values ($1, $2::jsonb, $3) on conflict (tbl, pk) do update set hlc = excluded.hlc", &[p(&ch.tbl), p(ch.pk.to_string()), p(&ch.hlc)]).await?;
    Ok(())
}

/// Applies changes from a peer: each row is written only if its HLC is newer than the version this computer has
/// (last writer wins), triggers and foreign key checks are off while applying (rows can arrive in any order), and
/// every change is kept in the log so it can be passed on to other Macs. Returns how many rows were written.
pub async fn apply_changes(c: &Client, changes: &[Change]) -> Result<usize, DbError> {
    if changes.is_empty() {
        return Ok(0);
    }
    let tables: std::collections::HashMap<String, TableInfo> = synced_tables(c).await?.into_iter().map(|t| (t.name.clone(), t)).collect();
    let mut sorted: Vec<&Change> = changes.iter().collect();
    sorted.sort_by(|a, b| a.hlc.cmp(&b.hlc));
    in_tx(c, async {
        c.batch_execute("set local session_replication_role = replica").await?;
        let mut applied = 0;
        for ch in sorted {
            let logged = query(
                c,
                "insert into climbos_sync.changes (hlc, origin, tbl, pk, op, row) values ($1, $2, $3, $4::jsonb, $5, $6::jsonb) on conflict (origin, hlc) do nothing returning seq",
                &[p(&ch.hlc), p(&ch.origin), p(&ch.tbl), p(ch.pk.to_string()), p(&ch.op), ch.row.as_ref().map(Value::to_string)],
            )
            .await?;
            execute(c, "insert into climbos_sync.received (origin, hlc) values ($1, $2) on conflict (origin) do update set hlc = greatest(climbos_sync.received.hlc, excluded.hlc)", &[p(&ch.origin), p(&ch.hlc)]).await?;
            execute(c, "select climbos_sync.observe_hlc($1)", &[p(&ch.hlc)]).await?;
            let Some(t) = tables.get(&ch.tbl) else { continue };
            if logged.is_empty() {
                continue;
            }
            if version_of(c, &ch.tbl, &ch.pk).await?.is_some_and(|v| v >= ch.hlc) {
                continue;
            }
            // One bad row mustn't stop the rest: each row is applied in its own savepoint.
            c.batch_execute("savepoint climbos_row").await?;
            if let Err(e) = write_row(c, t, ch).await {
                c.batch_execute("rollback to savepoint climbos_row").await?;
                execute(
                    c,
                    "insert into climbos_sync.failed (origin, hlc, tbl, pk, error) values ($1, $2, $3, $4::jsonb, $5) on conflict do nothing",
                    &[p(&ch.origin), p(&ch.hlc), p(&ch.tbl), p(ch.pk.to_string()), p(e.message)],
                )
                .await?;
                continue;
            }
            c.batch_execute("release savepoint climbos_row").await?;
            set_version(c, ch).await?;
            applied += 1;
        }
        Ok(applied)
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
