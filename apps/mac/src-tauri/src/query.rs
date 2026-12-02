//! The small database interface the services moved from the Node engine use (models manager, smart search, the
//! alerts notifier): one statement at a time, optionally as a request's role and claims, rows as the engine saw
//! them (objects of JSON values with wire.ts's tags: see db/values.rs). It is the engine's `query(sql, params)` and
//! `pg.as(role, claims, ...)` in one call.
//!
//! The app runs it on the Rust database service (`crate::db::Service`); tests pass a closure that answers by the
//! statement's text, as the TypeScript tests' fake databases did.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use serde_json::{Map, Value};

pub use crate::db::{DbError, Role};

pub type Row = Map<String, Value>;
pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Who a statement runs as: a role and the request's JWT claims (`pg.as(role, claims, …)`).
#[derive(Clone, Debug)]
pub struct As {
    pub role: Role,
    pub claims: Option<Value>,
}

impl As {
    pub fn authenticated(claims: Option<Value>) -> As {
        As { role: Role::Authenticated, claims }
    }
    pub fn service(claims: Option<Value>) -> As {
        As { role: Role::ServiceRole, claims }
    }
}

pub trait Sql: Send + Sync {
    /// Runs one statement and returns its rows.
    fn run<'a>(&'a self, who: Option<&'a As>, sql: &'a str, params: Vec<Value>) -> BoxFut<'a, Result<Vec<Row>, DbError>>;
}

pub type Db = Arc<dyn Sql>;

/// Runs a statement as the app (no role switch).
pub async fn rows(db: &dyn Sql, sql: &str, params: Vec<Value>) -> Result<Vec<Row>, DbError> {
    db.run(None, sql, params).await
}

/// The first row's column, or Null.
pub fn first(rows: &[Row], column: &str) -> Value {
    rows.first().and_then(|r| r.get(column)).cloned().unwrap_or(Value::Null)
}

/// A text column (also a `{"$date": …}` tagged timestamp, as its ISO text).
pub fn text(row: &Row, column: &str) -> Option<String> {
    match row.get(column)? {
        Value::String(s) => Some(s.clone()),
        Value::Object(o) => o.get("$date").and_then(Value::as_str).map(str::to_string),
        Value::Null => None,
        other => Some(other.to_string()),
    }
}

fn to_rows(rows: Vec<Value>) -> Vec<Row> {
    rows.into_iter().filter_map(|r| if let Value::Object(o) = r { Some(o) } else { None }).collect()
}

impl Sql for crate::db::Service {
    fn run<'a>(&'a self, who: Option<&'a As>, sql: &'a str, params: Vec<Value>) -> BoxFut<'a, Result<Vec<Row>, DbError>> {
        Box::pin(async move {
            let req = crate::db::QueryRequest { sql: sql.to_string(), params, role: who.map(|w| w.role), claims: who.and_then(|w| w.claims.clone()), ..Default::default() };
            Ok(to_rows(self.query(&req).await?.rows))
        })
    }
}

/// The app's database service, once Postgres is up.
pub fn app_db() -> Result<Db, DbError> {
    let s: Db = crate::db::service()?;
    Ok(s)
}

/// An error an RPC answers with: HTTP status, SQLSTATE and message (the engine's `RestError`).
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct RpcError {
    #[serde(skip)]
    pub status: u16,
    pub code: String,
    pub message: String,
}

impl RpcError {
    pub fn new(status: u16, code: &str, message: &str) -> RpcError {
        RpcError { status, code: code.into(), message: message.into() }
    }
}

impl From<DbError> for RpcError {
    fn from(e: DbError) -> RpcError {
        RpcError { status: 400, code: e.code.clone().unwrap_or_else(|| "XX000".into()), message: e.message }
    }
}

#[cfg(test)]
pub mod fake {
    //! A fake database for tests: a closure answers each statement by its text and parameters.
    use super::*;
    use std::sync::Mutex;

    type Answer = dyn Fn(&str, &[Value], Option<&As>) -> Result<Vec<Value>, String> + Send + Sync;

    pub struct Fake {
        answer: Box<Answer>,
        pub log: Mutex<Vec<(String, Vec<Value>)>>,
    }

    impl Fake {
        pub fn new(answer: impl Fn(&str, &[Value], Option<&As>) -> Result<Vec<Value>, String> + Send + Sync + 'static) -> Arc<Fake> {
            Arc::new(Fake { answer: Box::new(answer), log: Mutex::new(Vec::new()) })
        }
    }

    impl Sql for Fake {
        fn run<'a>(&'a self, who: Option<&'a As>, sql: &'a str, params: Vec<Value>) -> BoxFut<'a, Result<Vec<Row>, DbError>> {
            Box::pin(async move {
                self.log.lock().unwrap().push((sql.to_string(), params.clone()));
                (self.answer)(sql, &params, who).map(to_rows).map_err(DbError::msg)
            })
        }
    }

    /// Runs a future to completion on a fresh runtime (tests).
    pub fn block_on<F: Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(f)
    }
}
