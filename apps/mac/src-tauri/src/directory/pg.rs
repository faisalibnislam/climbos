//! Postgres for the Directory's Rust code: the TypeScript engine's `pg.db.query(sql, params)` and `pg.as(role,
//! claims, fn)` over the database service (crate::db), as blocking calls.
//!
//! The Directory's steps are long, sequential DuckDB work on their own threads (jobs run on blocking threads, RPC
//! handlers in spawn_blocking), so Postgres is reached the same way: each call blocks on the app's async runtime. Never
//! call these from inside an async task.
//!
//! Rows come back as plain JSON the way the TypeScript code saw PGlite's rows once serialised: dates as ISO text,
//! int8 as a number (or text when it doesn't fit), bytea as base64 text.
//!
//! Engine-level queries (PGlite's superuser in the TypeScript engine) run as `service_role`, which bypasses row-level
//! security; requests run as the caller (`as_role`). Schema changes (LOCAL_DIRECTORY_SQL and the model's tables) need
//! the cluster owner: `Pg::owner` is set where the app has it.

use std::sync::Arc;

use serde_json::{Map, Value};

use crate::db::{QueryRequest, Role, Service};

/// The database's error, as the TypeScript code saw it: message and SQLSTATE.
#[derive(Debug, Clone)]
pub struct PgError {
    pub message: String,
    pub code: Option<String>,
}

impl std::fmt::Display for PgError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<crate::db::DbError> for PgError {
    fn from(e: crate::db::DbError) -> Self {
        PgError { message: e.message.clone(), code: e.code.clone() }
    }
}

impl From<PgError> for String {
    fn from(e: PgError) -> String {
        e.message
    }
}

pub type PgResult<T> = Result<T, PgError>;

/// A row as a JSON object.
pub type Row = Map<String, Value>;

#[derive(Clone)]
pub struct Pg {
    pub svc: Arc<Service>,
    /// The cluster owner's service, for schema changes (None where the app has none: they're then skipped).
    pub owner: Option<Arc<Service>>,
}

fn block<F: std::future::Future>(f: F) -> F::Output {
    tauri::async_runtime::block_on(f)
}

/// wire.ts tags to plain values: {"$date": iso} -> iso, {"$bigint": "n"} -> n (a number when it fits), {"$bytes": b} -> b.
pub fn plain(v: Value) -> Value {
    match v {
        Value::Array(a) => Value::Array(a.into_iter().map(plain).collect()),
        Value::Object(mut o) => {
            if o.len() == 1 {
                if let Some(d) = o.remove("$date") {
                    return d;
                }
                if let Some(b) = o.remove("$bigint") {
                    let s = b.as_str().unwrap_or_default().to_string();
                    return s.parse::<i64>().ok().filter(|n| n.unsigned_abs() <= (1u64 << 53)).map(Value::from).unwrap_or(Value::String(s));
                }
                if let Some(b) = o.remove("$bytes") {
                    return b;
                }
            }
            Value::Object(o.into_iter().map(|(k, v)| (k, plain(v))).collect())
        }
        other => other,
    }
}

fn rows_of(r: crate::db::QueryResult) -> Vec<Row> {
    r.rows
        .into_iter()
        .filter_map(|v| match plain(v) {
            Value::Object(o) => Some(o),
            _ => None,
        })
        .collect()
}

impl Pg {
    pub fn new(svc: Arc<Service>, owner: Option<Arc<Service>>) -> Pg {
        Pg { svc, owner }
    }

    /// The app's database service (once Postgres has started).
    pub fn app() -> PgResult<Pg> {
        Ok(Pg { svc: crate::db::service()?, owner: None })
    }

    /// One statement with the engine's rights (service_role). `params` are JSON values ($1, $2...).
    pub fn query(&self, sql: &str, params: &[Value]) -> PgResult<Vec<Row>> {
        let req = QueryRequest { sql: sql.into(), params: params.to_vec(), role: Some(Role::ServiceRole), ..Default::default() };
        Ok(rows_of(block(self.svc.query(&req))?))
    }

    /// The first row's column `col` (Null when there is no row).
    pub fn value(&self, sql: &str, params: &[Value], col: &str) -> PgResult<Value> {
        Ok(self.query(sql, params)?.into_iter().next().and_then(|mut r| r.remove(col)).unwrap_or(Value::Null))
    }

    /// The number of rows a statement changed.
    pub fn execute(&self, sql: &str, params: &[Value]) -> PgResult<u64> {
        let req = QueryRequest { sql: sql.into(), params: params.to_vec(), role: Some(Role::ServiceRole), ..Default::default() };
        Ok(block(self.svc.query(&req))?.affected_rows)
    }

    /// A script of statements (no parameters) as the owner when there is one (schema changes), else as the app.
    pub fn exec_schema(&self, sql: &str) -> PgResult<()> {
        let svc = self.owner.as_ref().unwrap_or(&self.svc);
        block(svc.exec(sql, None))?;
        Ok(())
    }

    /// Runs `f` in one transaction as `role` with `claims` (the TypeScript `pg.as(role, claims, fn)`): committed when
    /// `f` succeeds, rolled back when it fails.
    pub fn as_role<T, E: From<PgError>>(&self, role: Role, claims: &Value, f: impl FnOnce(&Tx) -> Result<T, E>) -> Result<T, E> {
        let id = block(self.svc.begin(Some(role), Some(claims))).map_err(|e| E::from(PgError::from(e)))?;
        let tx = Tx { svc: self.svc.clone(), id: id.clone() };
        match f(&tx) {
            Ok(v) => {
                block(self.svc.commit(&id)).map_err(|e| E::from(PgError::from(e)))?;
                Ok(v)
            }
            Err(e) => {
                let _ = block(self.svc.rollback(&id));
                Err(e)
            }
        }
    }

    /// Runs `f` in one transaction with the engine's rights.
    pub fn transaction<T, E: From<PgError>>(&self, f: impl FnOnce(&Tx) -> Result<T, E>) -> Result<T, E> {
        self.as_role(Role::ServiceRole, &Value::Object(Map::new()), f)
    }
}

/// An open transaction.
pub struct Tx {
    svc: Arc<Service>,
    id: String,
}

impl Tx {
    pub fn query(&self, sql: &str, params: &[Value]) -> PgResult<Vec<Row>> {
        Ok(rows_of(block(self.svc.tx_query(&self.id, sql, params, false))?))
    }

    pub fn value(&self, sql: &str, params: &[Value], col: &str) -> PgResult<Value> {
        Ok(self.query(sql, params)?.into_iter().next().and_then(|mut r| r.remove(col)).unwrap_or(Value::Null))
    }

    pub fn execute(&self, sql: &str, params: &[Value]) -> PgResult<u64> {
        Ok(block(self.svc.tx_query(&self.id, sql, params, false))?.affected_rows)
    }

    pub fn exec(&self, sql: &str) -> PgResult<()> {
        block(self.svc.tx_exec(&self.id, sql))?;
        Ok(())
    }
}
