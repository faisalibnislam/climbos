//! Admin › Data's way to the workspace database: the Rust database service (crate::db) with plain JSON rows.
//!
//! Rows come back as the TypeScript saw them from PGlite once sent to the page: dates as ISO strings (the service's
//! `{"$date": …}` tag taken off), bigints as numbers, JSON as JSON. Parameters are JSON values written as text for
//! the type Postgres infers (crate::db::values), so a uuid, a date, a jsonb or a text[] parameter is just a string,
//! an object or an array here.

use std::sync::Arc;

use serde_json::{Map, Value};

use super::jobs::Fail;
use crate::db::{QueryRequest, Role, Service};

pub type Row = Map<String, Value>;

/// The service, shareable.
#[derive(Clone)]
pub struct Pg {
    pub svc: Arc<Service>,
}

/// Takes wire.ts's tags off (dates to ISO strings, bigints to numbers), recursively.
pub fn plain(v: Value) -> Value {
    match v {
        Value::Object(o) => {
            if o.len() == 1 {
                if let Some(Value::String(s)) = o.get("$date") {
                    return Value::String(s.clone());
                }
                if let Some(Value::String(s)) = o.get("$bigint") {
                    return s.parse::<i64>().map(Value::from).or_else(|_| s.parse::<f64>().map(Value::from)).unwrap_or(Value::String(s.clone()));
                }
            }
            Value::Object(o.into_iter().map(|(k, x)| (k, plain(x))).collect())
        }
        Value::Array(a) => Value::Array(a.into_iter().map(plain).collect()),
        other => other,
    }
}

fn rows_of(rows: Vec<Value>) -> Vec<Row> {
    rows.into_iter()
        .filter_map(|r| match plain(r) {
            Value::Object(o) => Some(o),
            _ => None,
        })
        .collect()
}

impl Pg {
    pub fn new(svc: Arc<Service>) -> Pg {
        Pg { svc }
    }

    /// Every row of one statement (run as climbos_app, the app's own login, as `pg.db.query` was in TypeScript).
    pub async fn rows(&self, sql: &str, params: Vec<Value>) -> Result<Vec<Row>, Fail> {
        let r = self.svc.query(&QueryRequest { sql: sql.into(), params, ..Default::default() }).await?;
        Ok(rows_of(r.rows))
    }

    /// The first row, if any.
    pub async fn one(&self, sql: &str, params: Vec<Value>) -> Result<Option<Row>, Fail> {
        Ok(self.rows(sql, params).await?.into_iter().next())
    }

    /// Runs a statement; returns the rows it changed.
    pub async fn exec(&self, sql: &str, params: Vec<Value>) -> Result<u64, Fail> {
        let r = self.svc.query(&QueryRequest { sql: sql.into(), params, ..Default::default() }).await?;
        Ok(r.affected_rows)
    }

    /// One statement as `role` with `sub` as the user (`pg.as(role, { sub }, …)` with one query).
    pub async fn rows_as(&self, role: Role, sub: Option<&str>, sql: &str, params: Vec<Value>) -> Result<Vec<Row>, Fail> {
        let claims = claims(sub);
        let r = self.svc.query(&QueryRequest { sql: sql.into(), params, role: Some(role), claims: Some(claims), ..Default::default() }).await?;
        Ok(rows_of(r.rows))
    }

    /// A transaction as `role` (`pg.as(role, { sub }, async (tx) => …)`): commit it with [`Tx::commit`]; one left
    /// open is rolled back by [`Tx::rollback`] or, if dropped, by the service's idle reaper.
    pub async fn begin_as(&self, role: Role, sub: Option<&str>) -> Result<Tx, Fail> {
        let id = self.svc.begin(Some(role), Some(&claims(sub))).await?;
        Ok(Tx { svc: self.svc.clone(), id, open: true })
    }

    /// A transaction as the app's login (`pg.db.transaction`).
    pub async fn begin(&self) -> Result<Tx, Fail> {
        let id = self.svc.begin(None, None).await?;
        Ok(Tx { svc: self.svc.clone(), id, open: true })
    }
}

fn claims(sub: Option<&str>) -> Value {
    let mut c = Map::new();
    if let Some(s) = sub {
        c.insert("sub".into(), Value::String(s.into()));
    }
    Value::Object(c)
}

pub struct Tx {
    svc: Arc<Service>,
    id: String,
    open: bool,
}

impl Tx {
    pub async fn rows(&self, sql: &str, params: Vec<Value>) -> Result<Vec<Row>, Fail> {
        let r = self.svc.tx_query(&self.id, sql, &params, false).await?;
        Ok(rows_of(r.rows))
    }
    pub async fn one(&self, sql: &str, params: Vec<Value>) -> Result<Option<Row>, Fail> {
        Ok(self.rows(sql, params).await?.into_iter().next())
    }
    pub async fn exec(&self, sql: &str, params: Vec<Value>) -> Result<u64, Fail> {
        Ok(self.svc.tx_query(&self.id, sql, &params, false).await?.affected_rows)
    }
    pub async fn commit(mut self) -> Result<(), Fail> {
        self.open = false;
        Ok(self.svc.commit(&self.id).await?)
    }
    pub async fn rollback(mut self) -> Result<(), Fail> {
        self.open = false;
        Ok(self.svc.rollback(&self.id).await?)
    }
    /// Commits when `r` is Ok, else rolls back; returns `r`.
    pub async fn finish<T>(self, r: Result<T, Fail>) -> Result<T, Fail> {
        match r {
            Ok(v) => {
                self.commit().await?;
                Ok(v)
            }
            Err(e) => {
                let _ = self.rollback().await;
                Err(e)
            }
        }
    }
}

impl Drop for Tx {
    fn drop(&mut self) {
        if self.open {
            let svc = self.svc.clone();
            let id = std::mem::take(&mut self.id);
            tauri::async_runtime::spawn(async move {
                let _ = svc.rollback(&id).await;
            });
        }
    }
}

// ---------------------------------------------------------------- reading row fields

pub fn s(r: &Row, k: &str) -> String {
    match r.get(k) {
        Some(Value::String(x)) => x.clone(),
        Some(Value::Null) | None => String::new(),
        Some(v) => v.to_string(),
    }
}

pub fn so(r: &Row, k: &str) -> Option<String> {
    match r.get(k) {
        Some(Value::String(x)) => Some(x.clone()),
        Some(Value::Null) | None => None,
        Some(v) => Some(v.to_string()),
    }
}

pub fn n(r: &Row, k: &str) -> f64 {
    match r.get(k) {
        Some(Value::Number(x)) => x.as_f64().unwrap_or(0.0),
        Some(Value::String(x)) => x.parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

pub fn i(r: &Row, k: &str) -> i64 {
    n(r, k) as i64
}
