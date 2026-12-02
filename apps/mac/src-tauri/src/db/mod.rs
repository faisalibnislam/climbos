//! The database service: climbOS's one way into native PostgreSQL from Rust and from the background window
//! (docs/native-rust-plan.md section 2). postgres.rs starts the server; this module holds the connections.
//!
//! For Rust code (and the next agents porting the Node engine):
//! - [`service()`] → the [`Service`] once Postgres is ready.
//! - [`Service::query`] runs one statement, optionally as a role with request claims (`as(role, claims)` in
//!   TypeScript: `set local role` plus `request.jwt.claims` in its own transaction). Values come back as JSON by
//!   values.rs's rules (PGlite's), parameters go in as JSON the same way.
//! - [`Service::exec`] runs a script of statements (no parameters).
//! - [`Service::begin`] / [`Service::tx_query`] / [`Service::tx_exec`] / [`Service::commit`] / [`Service::rollback`]:
//!   an interactive transaction on one connection, rolled back if left idle for [`TX_IDLE`].
//! - [`Service::client`]: a pooled tokio-postgres client (deadpool's `Object`, derefs to `tokio_postgres::Client`), for
//!   code that wants typed rows directly; [`as_role`] makes its open transaction act for a request under RLS.
//! - [`Service::subscribe`]: `climbos_jobs` and `climbos_sync` notifications (also sent to the background window as
//!   the `climbos://db-notify` event).
//!
//! For the background window, the same as Tauri commands (each checks it's called by that window):
//! `db_status`, `db_query_as`, `db_exec`, `db_tx_begin`, `db_tx_query`, `db_tx_exec`, `db_tx_commit`,
//! `db_tx_rollback`, `db_listen` (src/window/db-native.ts is the TypeScript client).

pub mod values;
#[cfg(test)]
pub mod testing;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use deadpool_postgres::{Manager, ManagerConfig, Object, Pool, RecyclingMethod};
use futures_util::{pin_mut, TryStreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Webview};
use tokio::sync::{broadcast, Mutex};
use tokio_postgres::types::ToSql;
use tokio_postgres::{NoTls, SimpleQueryMessage, Statement};

use values::{param_text, to_json, Raw, TextParam};

/// A transaction nobody touches for this long is rolled back, so it can't hold rows or a connection forever.
pub const TX_IDLE: Duration = Duration::from_secs(60);
/// A pooled connection unused this long is closed (each is a Postgres process of its own, ~20-30 MB).
pub const POOL_IDLE: Duration = Duration::from_secs(30);
/// The channels the service listens on from the start.
pub const CHANNELS: [&str; 2] = ["climbos_jobs", "climbos_sync"];
/// Prepared statements kept per connection before the cache is emptied (the interface builds many distinct ones).
const STATEMENT_CACHE_MAX: usize = 400;

/// The roles a request may run as (Supabase's).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Anon,
    Authenticated,
    ServiceRole,
}

impl Role {
    pub fn name(self) -> &'static str {
        match self {
            Role::Anon => "anon",
            Role::Authenticated => "authenticated",
            Role::ServiceRole => "service_role",
        }
    }
}

/// A database error with Postgres's fields, as PGlite's errors carry them (`code`, `detail`, `hint`, …).
#[derive(Debug, Clone, Serialize)]
pub struct DbError {
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    pub more: Option<Box<DbErrorMore>>,
}

/// The rest of Postgres's fields (boxed: most errors don't need them carried around).
#[derive(Debug, Clone, Default, Serialize)]
pub struct DbErrorMore {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub constraint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<String>,
}

impl DbError {
    pub fn msg(m: impl Into<String>) -> Self {
        DbError { message: m.into(), code: None, more: None }
    }
}

impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<tokio_postgres::Error> for DbError {
    fn from(e: tokio_postgres::Error) -> Self {
        match e.as_db_error() {
            Some(d) => DbError {
                message: d.message().to_string(),
                code: Some(d.code().code().to_string()),
                more: Some(Box::new(DbErrorMore {
                    detail: d.detail().map(str::to_string),
                    hint: d.hint().map(str::to_string),
                    constraint: d.constraint().map(str::to_string),
                    table: d.table().map(str::to_string),
                    column: d.column().map(str::to_string),
                    schema: d.schema().map(str::to_string),
                    position: d.position().map(|p| match p {
                        tokio_postgres::error::ErrorPosition::Original(n) => n.to_string(),
                        tokio_postgres::error::ErrorPosition::Internal { position, .. } => position.to_string(),
                    }),
                })),
            },
            None => DbError::msg(e.to_string()),
        }
    }
}

impl From<deadpool_postgres::PoolError> for DbError {
    fn from(e: deadpool_postgres::PoolError) -> Self {
        DbError::msg(format!("No database connection: {e}"))
    }
}

/// A column: its name and type (PGlite's `fields`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub name: String,
    #[serde(rename = "dataTypeID")]
    pub data_type_id: u32,
}

/// One statement's result, PGlite's shape: rows (objects, or arrays with `row_mode_array`), fields, and the rows an
/// INSERT/UPDATE/DELETE/MERGE/COPY changed (0 for other statements, as PGlite counts).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub rows: Vec<Value>,
    pub fields: Vec<Field>,
    pub affected_rows: u64,
    /// The transaction a `begin` request opened (commit or roll it back with its id).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tx: Option<String>,
}

/// What `query` runs.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryRequest {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<Value>,
    /// Run as this role, with `claims` as the request's JWT claims (in a transaction of its own).
    #[serde(default)]
    pub role: Option<Role>,
    #[serde(default)]
    pub claims: Option<Value>,
    /// "array" returns each row as an array of values.
    #[serde(default)]
    pub row_mode: Option<String>,
    /// An open transaction (from `begin`) to run in.
    #[serde(default)]
    pub tx: Option<String>,
    /// Open a transaction (as `role` with `claims`), run the statement in it and leave it open: the result's `tx`.
    /// A request's first statement and its transaction in one call.
    #[serde(default)]
    pub begin: bool,
}

struct OpenTx {
    client: Object,
    touched: Instant,
}

pub struct Service {
    pool: Pool,
    txs: Mutex<HashMap<String, Arc<Mutex<Option<OpenTx>>>>>,
    next_tx: AtomicU64,
    notify: broadcast::Sender<(String, String)>,
    listen_extra: Mutex<Vec<String>>,
    listen_conn: Mutex<Option<tokio_postgres::Client>>,
}

static SERVICE: OnceLock<Arc<Service>> = OnceLock::new();

/// The service, once postgres.rs has started the server and connected it.
pub fn service() -> Result<Arc<Service>, DbError> {
    SERVICE.get().cloned().ok_or_else(|| DbError::msg(crate::postgres::not_ready_message()))
}

/// How to reach the server: its socket folder, database and login role.
#[derive(Debug, Clone)]
pub struct Target {
    pub socket_dir: std::path::PathBuf,
    pub port: u16,
    pub database: String,
    pub user: String,
}

impl Target {
    pub fn config(&self, application: &str) -> tokio_postgres::Config {
        let mut c = tokio_postgres::Config::new();
        c.host_path(&self.socket_dir).port(self.port).dbname(&self.database).user(&self.user).application_name(application);
        c
    }
}

/// Opens the pool and the notification listener (postgres.rs calls this once the server is ready and migrated) and
/// makes it the app's service ([`service()`]).
pub async fn open(app: Option<AppHandle>, target: Target, max: usize) -> Result<Arc<Service>, DbError> {
    let svc = open_standalone(app, target, max).await?;
    let _ = SERVICE.set(svc.clone());
    Ok(svc)
}

/// A service of its own on `target` (tests, tools), not registered as the app's.
pub async fn open_standalone(app: Option<AppHandle>, target: Target, max: usize) -> Result<Arc<Service>, DbError> {
    let mgr = Manager::from_config(target.config("climbos"), NoTls, ManagerConfig { recycling_method: RecyclingMethod::Fast });
    // Last in, first out: steady work reuses the same warm connection and the rest go idle and are closed (POOL_IDLE).
    let pool = Pool::builder(mgr).max_size(max).queue_mode(deadpool_postgres::QueueMode::Lifo).build().map_err(|e| DbError::msg(format!("Couldn't set up database connections: {e}")))?;
    // A first connection now, so a wrong setup shows at launch rather than on the first page.
    drop(pool.get().await?);
    let (notify, _) = broadcast::channel(256);
    let svc = Arc::new(Service {
        pool,
        txs: Mutex::new(HashMap::new()),
        next_tx: AtomicU64::new(1),
        notify,
        listen_extra: Mutex::new(Vec::new()),
        listen_conn: Mutex::new(None),
    });
    svc.clone().start_listener(app, target).await?;
    svc.clone().start_idle_reaper();
    Ok(svc)
}

/// Whether a statement is one whose row count PGlite reports (INSERT, UPDATE, DELETE, MERGE, COPY), looking past
/// comments, parentheses and a WITH clause.
pub fn counts_rows(sql: &str) -> bool {
    let words = leading_words(sql);
    let Some(first) = words.first() else { return false };
    match first.as_str() {
        "insert" | "update" | "delete" | "merge" | "copy" => true,
        "with" => words.iter().skip(1).any(|w| matches!(w.as_str(), "insert" | "update" | "delete" | "merge")) && !main_after_with_is_select(sql),
        _ => false,
    }
}

/// Lowercase words at nesting depth 0 (comments and quoted text skipped).
fn leading_words(sql: &str) -> Vec<String> {
    let b = sql.as_bytes();
    let (mut i, mut depth, mut out, mut cur) = (0usize, 0i32, Vec::new(), String::new());
    let flush = |cur: &mut String, out: &mut Vec<String>| {
        if !cur.is_empty() {
            out.push(cur.to_ascii_lowercase());
            cur.clear();
        }
    };
    while i < b.len() {
        let c = b[i];
        if c == b'-' && b.get(i + 1) == Some(&b'-') {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if c == b'/' && b.get(i + 1) == Some(&b'*') {
            i += 2;
            while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') {
                i += 1;
            }
            i += 2;
            continue;
        }
        if c == b'\'' || c == b'"' {
            flush(&mut cur, &mut out);
            i += 1;
            while i < b.len() && b[i] != c {
                i += 1;
            }
            i += 1;
            continue;
        }
        match c {
            b'(' => {
                flush(&mut cur, &mut out);
                depth += 1;
            }
            b')' => {
                flush(&mut cur, &mut out);
                depth -= 1;
            }
            _ if c.is_ascii_alphanumeric() || c == b'_' => {
                if depth == 0 {
                    cur.push(c as char);
                }
            }
            _ => flush(&mut cur, &mut out),
        }
        i += 1;
        if out.len() > 400 {
            break;
        }
    }
    flush(&mut cur, &mut out);
    out
}

/// After `with name as (...) [, ...]`, the statement at depth 0 is a SELECT.
fn main_after_with_is_select(sql: &str) -> bool {
    let words = leading_words(sql);
    words.iter().skip(1).find(|w| matches!(w.as_str(), "select" | "insert" | "update" | "delete" | "merge" | "values" | "table")).is_some_and(|w| w == "select" || w == "values" || w == "table")
}

fn row_json(row: &tokio_postgres::Row, array: bool) -> Result<Value, DbError> {
    let cols = row.columns();
    if array {
        let mut out = Vec::with_capacity(cols.len());
        for (i, c) in cols.iter().enumerate() {
            let raw: Option<Raw> = row.try_get(i).map_err(DbError::from)?;
            out.push(to_json(c.type_(), raw.map(|r| r.bytes)).map_err(|e| DbError::msg(format!("Couldn't read column {}: {e}", c.name())))?);
        }
        return Ok(Value::Array(out));
    }
    let mut out = Map::with_capacity(cols.len());
    for (i, c) in cols.iter().enumerate() {
        let raw: Option<Raw> = row.try_get(i).map_err(DbError::from)?;
        out.insert(c.name().to_string(), to_json(c.type_(), raw.map(|r| r.bytes)).map_err(|e| DbError::msg(format!("Couldn't read column {}: {e}", c.name())))?);
    }
    Ok(Value::Object(out))
}

async fn prepare(client: &Object, sql: &str) -> Result<Statement, DbError> {
    if client.statement_cache.size() > STATEMENT_CACHE_MAX {
        client.statement_cache.clear();
    }
    Ok(client.prepare_cached(sql).await?)
}

/// Runs one statement on `client` (in whatever transaction it's in).
async fn run(client: &Object, sql: &str, params: &[Value], array: bool) -> Result<QueryResult, DbError> {
    let stmt = match prepare(client, sql).await {
        Ok(s) => s,
        Err(e) => return Err(e),
    };
    match run_prepared(client, &stmt, sql, params, array).await {
        // A cached statement whose result type changed under it (a function replaced by an update): prepare again once.
        Err(e) if e.code.as_deref() == Some("0A000") && e.message.contains("cached plan") => {
            client.statement_cache.remove(sql, &[]);
            let stmt = client.prepare(sql).await?;
            run_prepared(client, &stmt, sql, params, array).await
        }
        other => other,
    }
}

async fn run_prepared(client: &Object, stmt: &Statement, sql: &str, params: &[Value], array: bool) -> Result<QueryResult, DbError> {
    let types = stmt.params();
    if types.len() != params.len() {
        return Err(DbError::msg(format!("The statement takes {} values; {} were given.", types.len(), params.len())));
    }
    let texts: Vec<TextParam> = params.iter().zip(types).map(|(v, t)| TextParam(param_text(v, t))).collect();
    let refs: Vec<&(dyn ToSql + Sync)> = texts.iter().map(|t| t as &(dyn ToSql + Sync)).collect();
    let stream = client.query_raw(stmt, refs).await?;
    pin_mut!(stream);
    let mut rows = Vec::new();
    while let Some(row) = stream.try_next().await? {
        rows.push(row_json(&row, array)?);
    }
    let affected = if counts_rows(sql) { stream.rows_affected().unwrap_or(0) } else { 0 };
    let fields = stmt.columns().iter().map(|c| Field { name: c.name().to_string(), data_type_id: c.type_().oid() }).collect();
    Ok(QueryResult { rows, fields, affected_rows: affected, tx: None })
}

/// A script of statements (no parameters): one result per statement, values as text (PGlite's `exec`; nothing in
/// climbOS reads its rows). affectedRows adds up as PGlite's does.
async fn run_script(client: &Object, sql: &str) -> Result<Vec<QueryResult>, DbError> {
    let msgs = client.simple_query(sql).await?;
    let mut out = Vec::new();
    let mut cur = QueryResult { rows: vec![], fields: vec![], affected_rows: 0, tx: None };
    let mut running = 0u64;
    let mut statements = split_counted(sql).into_iter();
    for m in msgs {
        match m {
            SimpleQueryMessage::RowDescription(cols) => {
                cur.fields = cols.iter().map(|c| Field { name: c.name().to_string(), data_type_id: values::oid::TEXT }).collect();
            }
            SimpleQueryMessage::Row(r) => {
                let mut o = Map::new();
                for (i, c) in r.columns().iter().enumerate() {
                    o.insert(c.name().to_string(), r.get(i).map(|s| Value::String(s.to_string())).unwrap_or(Value::Null));
                }
                cur.rows.push(Value::Object(o));
            }
            SimpleQueryMessage::CommandComplete(n) => {
                if statements.next().unwrap_or(false) {
                    running += n;
                }
                cur.affected_rows = running;
                out.push(std::mem::replace(&mut cur, QueryResult { rows: vec![], fields: vec![], affected_rows: 0, tx: None }));
            }
            _ => {}
        }
    }
    if out.is_empty() {
        out.push(QueryResult { rows: vec![], fields: vec![], affected_rows: 0, tx: None });
    }
    Ok(out)
}

/// For each statement in a script, whether its count is added up (a rough split on top-level semicolons; a miss only
/// changes affectedRows, which nothing reads after exec).
fn split_counted(sql: &str) -> Vec<bool> {
    let mut parts = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut dollar: Option<String> = None;
    let chars: Vec<char> = sql.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if let Some(tag) = &dollar {
            if c == '$' && chars[i..].iter().collect::<String>().starts_with(tag.as_str()) {
                cur.push_str(tag);
                i += tag.chars().count();
                dollar = None;
                continue;
            }
        } else if let Some(q) = quote {
            if c == q {
                quote = None;
            }
        } else if c == '\'' || c == '"' {
            quote = Some(c);
        } else if c == '$' {
            let rest: String = chars[i + 1..].iter().take_while(|x| x.is_ascii_alphanumeric() || **x == '_').collect();
            if chars.get(i + 1 + rest.chars().count()) == Some(&'$') {
                let tag = format!("${rest}$");
                cur.push_str(&tag);
                i += tag.chars().count();
                dollar = Some(tag);
                continue;
            }
        } else if c == ';' {
            if !cur.trim().is_empty() {
                parts.push(counts_rows(&cur));
            }
            cur.clear();
            i += 1;
            continue;
        }
        cur.push(c);
        i += 1;
    }
    if !cur.trim().is_empty() {
        parts.push(counts_rows(&cur));
    }
    parts
}

/// Acts for a request inside the client's open transaction, as TypeScript's `as(role, claims)` does: `set local role`
/// plus the request's JWT claims (`request.jwt.claim.sub` for `auth.uid()`, `request.jwt.claims` with `role` added).
/// Row-level security then applies until the transaction ends. Call it right after `begin` (or on a
/// `tokio_postgres::Transaction`, which derefs to a client).
pub async fn as_role(client: &tokio_postgres::Client, role: Role, claims: Option<&Value>) -> Result<(), DbError> {
    client.batch_execute(&format!("set local role {}", role.name())).await?;
    let mut c = claims.and_then(Value::as_object).cloned().unwrap_or_default();
    let sub = c.get("sub").and_then(Value::as_str).unwrap_or("").to_string();
    c.insert("role".into(), json!(role.name()));
    client.query("select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)", &[&sub, &Value::Object(c).to_string()]).await?;
    Ok(())
}

async fn set_role(client: &Object, role: Role, claims: Option<&Value>) -> Result<(), DbError> {
    as_role(client, role, claims).await
}

impl Service {
    /// A pooled client for typed tokio-postgres work. It's the app's login role (climbos_app); call `set local role`
    /// inside a transaction to act for a request.
    pub async fn client(&self) -> Result<Object, DbError> {
        Ok(self.pool.get().await?)
    }

    /// Runs one statement: in `req.tx` if given, else as `req.role` with `req.claims` in a transaction of its own,
    /// else on its own.
    pub async fn query(&self, req: &QueryRequest) -> Result<QueryResult, DbError> {
        let array = req.row_mode.as_deref() == Some("array");
        if let Some(id) = &req.tx {
            return self.in_tx(id, &req.sql, &req.params, array).await;
        }
        if req.begin {
            let id = self.begin(req.role, req.claims.as_ref()).await?;
            return match self.in_tx(&id, &req.sql, &req.params, array).await {
                Ok(mut r) => {
                    r.tx = Some(id);
                    Ok(r)
                }
                Err(e) => {
                    let _ = self.rollback(&id).await;
                    Err(e)
                }
            };
        }
        let client = self.pool.get().await?;
        match req.role {
            None => run(&client, &req.sql, &req.params, array).await,
            Some(role) => {
                client.batch_execute("begin").await?;
                let out = async {
                    set_role(&client, role, req.claims.as_ref()).await?;
                    run(&client, &req.sql, &req.params, array).await
                }
                .await;
                match out {
                    Ok(r) => {
                        client.batch_execute("commit").await?;
                        Ok(r)
                    }
                    Err(e) => {
                        let _ = client.batch_execute("rollback").await;
                        Err(e)
                    }
                }
            }
        }
    }

    /// Runs a script of statements (no parameters), in `tx` if given.
    pub async fn exec(&self, sql: &str, tx: Option<&str>) -> Result<Vec<QueryResult>, DbError> {
        if let Some(id) = tx {
            let tx = self.tx(id).await?;
            let mut guard = tx.lock().await;
            let open = guard.as_mut().ok_or_else(|| DbError::msg("That transaction has ended."))?;
            open.touched = Instant::now();
            return run_script(&open.client, sql).await;
        }
        let client = self.pool.get().await?;
        run_script(&client, sql).await
    }

    /// Starts a transaction on its own connection (as `role` with `claims`, when given). Returns its id.
    pub async fn begin(&self, role: Option<Role>, claims: Option<&Value>) -> Result<String, DbError> {
        let client = self.pool.get().await?;
        client.batch_execute("begin").await?;
        if let Some(role) = role {
            if let Err(e) = set_role(&client, role, claims).await {
                let _ = client.batch_execute("rollback").await;
                return Err(e);
            }
        }
        let id = format!("tx{}", self.next_tx.fetch_add(1, Ordering::Relaxed));
        self.txs.lock().await.insert(id.clone(), Arc::new(Mutex::new(Some(OpenTx { client, touched: Instant::now() }))));
        Ok(id)
    }

    pub async fn tx_query(&self, id: &str, sql: &str, params: &[Value], array: bool) -> Result<QueryResult, DbError> {
        self.in_tx(id, sql, params, array).await
    }

    async fn in_tx(&self, id: &str, sql: &str, params: &[Value], array: bool) -> Result<QueryResult, DbError> {
        let tx = self.tx(id).await?;
        let mut guard = tx.lock().await;
        let open = guard.as_mut().ok_or_else(|| DbError::msg("That transaction has ended."))?;
        open.touched = Instant::now();
        run(&open.client, sql, params, array).await
    }

    pub async fn tx_exec(&self, id: &str, sql: &str) -> Result<Vec<QueryResult>, DbError> {
        self.exec(sql, Some(id)).await
    }

    pub async fn commit(&self, id: &str) -> Result<(), DbError> {
        self.end(id, true).await
    }

    pub async fn rollback(&self, id: &str) -> Result<(), DbError> {
        self.end(id, false).await
    }

    async fn tx(&self, id: &str) -> Result<Arc<Mutex<Option<OpenTx>>>, DbError> {
        self.txs.lock().await.get(id).cloned().ok_or_else(|| DbError::msg("That transaction has ended."))
    }

    async fn end(&self, id: &str, commit: bool) -> Result<(), DbError> {
        let tx = self.txs.lock().await.remove(id).ok_or_else(|| DbError::msg("That transaction has ended."))?;
        let open = tx.lock().await.take().ok_or_else(|| DbError::msg("That transaction has ended."))?;
        if commit {
            if let Err(e) = open.client.batch_execute("commit").await {
                let _ = open.client.batch_execute("rollback").await;
                return Err(e.into());
            }
        } else {
            open.client.batch_execute("rollback").await?;
        }
        Ok(())
    }

    /// Open transactions (the perf log and tests read it).
    pub async fn open_transactions(&self) -> usize {
        self.txs.lock().await.len()
    }

    /// `climbos_jobs`, `climbos_sync` and any channel added with `listen`: (channel, payload).
    pub fn subscribe(&self) -> broadcast::Receiver<(String, String)> {
        self.notify.subscribe()
    }

    /// Adds a channel to the listener.
    pub async fn listen(&self, channel: &str) -> Result<(), DbError> {
        if !channel.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') || channel.is_empty() {
            return Err(DbError::msg("A channel name is letters, digits and underscores."));
        }
        let mut extra = self.listen_extra.lock().await;
        if CHANNELS.contains(&channel) || extra.iter().any(|c| c == channel) {
            return Ok(());
        }
        if let Some(c) = self.listen_conn.lock().await.as_ref() {
            c.batch_execute(&format!("listen {channel}")).await?;
        }
        extra.push(channel.to_string());
        Ok(())
    }

    fn start_idle_reaper(self: Arc<Self>) {
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(5)).await;
                self.pool.retain(|_, m| m.last_used() < POOL_IDLE);
                let ids: Vec<String> = {
                    let txs = self.txs.lock().await;
                    let mut stale = Vec::new();
                    for (id, tx) in txs.iter() {
                        if let Ok(g) = tx.try_lock() {
                            if g.as_ref().is_some_and(|o| o.touched.elapsed() > TX_IDLE) {
                                stale.push(id.clone());
                            }
                        }
                    }
                    stale
                };
                for id in ids {
                    eprintln!("[db] rolled back transaction {id}: left open for {} s", TX_IDLE.as_secs());
                    let _ = self.rollback(&id).await;
                }
            }
        });
    }

    /// A dedicated connection that LISTENs and forwards notifications; it reconnects if the server restarts.
    async fn start_listener(self: Arc<Self>, app: Option<AppHandle>, target: Target) -> Result<(), DbError> {
        let svc = self.clone();
        let connect = move |svc: Arc<Service>, app: Option<AppHandle>, target: Target| async move {
            let (client, mut conn) = target.config("climbos-listen").connect(NoTls).await?;
            let tx = svc.notify.clone();
            let handle = tauri::async_runtime::spawn(async move {
                let stream = futures_util::stream::poll_fn(move |cx| conn.poll_message(cx));
                pin_mut!(stream);
                while let Ok(Some(msg)) = stream.try_next().await {
                    if let tokio_postgres::AsyncMessage::Notification(n) = msg {
                        let _ = tx.send((n.channel().to_string(), n.payload().to_string()));
                        if let Some(app) = &app {
                            let _ = app.emit_to(crate::background::LABEL, "climbos://db-notify", json!({ "channel": n.channel(), "payload": n.payload() }));
                        }
                    }
                }
            });
            let mut channels: Vec<String> = CHANNELS.iter().map(|s| s.to_string()).collect();
            channels.extend(svc.listen_extra.lock().await.iter().cloned());
            client.batch_execute(&channels.iter().map(|c| format!("listen {c};")).collect::<String>()).await?;
            *svc.listen_conn.lock().await = Some(client);
            Ok::<_, DbError>(handle)
        };
        let first = connect(svc.clone(), app.clone(), target.clone()).await?;
        tauri::async_runtime::spawn(async move {
            let mut handle = first;
            loop {
                let _ = (&mut handle).await;
                if crate::postgres::stopping() {
                    return;
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
                match connect(svc.clone(), app.clone(), target.clone()).await {
                    Ok(h) => handle = h,
                    Err(e) => {
                        eprintln!("[db] notifications: couldn't reconnect: {e}");
                        tokio::time::sleep(Duration::from_secs(4)).await;
                        // Try again on the next turn with a finished handle.
                        handle = tauri::async_runtime::spawn(async {});
                    }
                }
            }
        });
        Ok(())
    }
}

// ---------------------------------------------------------------- the background window's commands

fn err_value(e: DbError) -> Value {
    serde_json::to_value(e).unwrap_or_else(|_| json!({ "message": "Database error" }))
}

type CmdResult<T> = Result<T, Value>;

fn guard(webview: &Webview) -> CmdResult<()> {
    crate::background::guard(webview).map_err(|m| json!({ "message": m }))
}

/// Where the database stands: `starting` (with what it's doing), `ready`, `fallback` (PGlite, with why) or `failed`.
/// With `wait`, answers only once it's no longer starting.
#[tauri::command]
pub async fn db_status(webview: Webview, wait: Option<bool>) -> CmdResult<Value> {
    guard(&webview)?;
    if wait.unwrap_or(false) {
        crate::postgres::wait_settled().await;
    }
    Ok(crate::postgres::status_json())
}

/// One statement, optionally as a role with claims or inside an open transaction: one call per request.
#[tauri::command]
pub async fn db_query_as(webview: Webview, req: QueryRequest) -> CmdResult<QueryResult> {
    guard(&webview)?;
    service().map_err(err_value)?.query(&req).await.map_err(err_value)
}

#[tauri::command]
pub async fn db_exec(webview: Webview, sql: String, tx: Option<String>) -> CmdResult<Vec<QueryResult>> {
    guard(&webview)?;
    service().map_err(err_value)?.exec(&sql, tx.as_deref()).await.map_err(err_value)
}

#[tauri::command]
pub async fn db_tx_begin(webview: Webview, role: Option<Role>, claims: Option<Value>) -> CmdResult<String> {
    guard(&webview)?;
    service().map_err(err_value)?.begin(role, claims.as_ref()).await.map_err(err_value)
}

#[tauri::command]
pub async fn db_tx_query(webview: Webview, tx: String, sql: String, params: Option<Vec<Value>>, row_mode: Option<String>) -> CmdResult<QueryResult> {
    guard(&webview)?;
    service().map_err(err_value)?.tx_query(&tx, &sql, &params.unwrap_or_default(), row_mode.as_deref() == Some("array")).await.map_err(err_value)
}

#[tauri::command]
pub async fn db_tx_exec(webview: Webview, tx: String, sql: String) -> CmdResult<Vec<QueryResult>> {
    guard(&webview)?;
    service().map_err(err_value)?.tx_exec(&tx, &sql).await.map_err(err_value)
}

#[tauri::command]
pub async fn db_tx_commit(webview: Webview, tx: String) -> CmdResult<()> {
    guard(&webview)?;
    service().map_err(err_value)?.commit(&tx).await.map_err(err_value)
}

#[tauri::command]
pub async fn db_tx_rollback(webview: Webview, tx: String) -> CmdResult<()> {
    guard(&webview)?;
    service().map_err(err_value)?.rollback(&tx).await.map_err(err_value)
}

/// Adds a notification channel (climbos_jobs and climbos_sync are always on); notifications arrive as the
/// `climbos://db-notify` event, `{channel, payload}`.
#[tauri::command]
pub async fn db_listen(webview: Webview, channel: String) -> CmdResult<()> {
    guard(&webview)?;
    service().map_err(err_value)?.listen(&channel).await.map_err(err_value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn row_counts_follow_pglite() {
        assert!(counts_rows("insert into t values (1)"));
        assert!(counts_rows("  -- note\n update t set x = 1"));
        assert!(counts_rows("with d as (select 1) delete from t where id in (select * from d)"));
        assert!(!counts_rows("with d as (delete from t returning id) select count(*) from d"));
        assert!(!counts_rows("select public.add(1)"));
        assert!(!counts_rows("create table t (x int)"));
    }

    #[test]
    fn scripts_split_on_top_level_semicolons() {
        assert_eq!(split_counted("insert into t values (';'); select 1; update t set x = 2"), vec![true, false, true]);
        assert_eq!(split_counted("create function f() returns int as $$ begin; return 1; end $$ language plpgsql; delete from t"), vec![false, true]);
    }
}
