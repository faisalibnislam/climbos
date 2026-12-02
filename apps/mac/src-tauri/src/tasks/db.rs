//! The worker's `Database` (apps/worker/src/db.ts) on the app's database service: every piece of work runs in a short
//! transaction, as `service_role` (the worker's `asService`) or as a signed-in person (`asUser`), with exactly the
//! statements the TypeScript side sends, so security-definer functions and RLS see the same settings.
//!
//! Values in and out are JSON with PGlite's rules (db/values.rs), as the TypeScript tasks see them.

use std::sync::Arc;

use serde_json::{json, Value};

use crate::db::{DbError, Service};

#[derive(Clone)]
pub struct Db {
    svc: Arc<Service>,
}

/// One open transaction. Commit it; one dropped without a commit is rolled back.
pub struct Tx {
    svc: Arc<Service>,
    id: String,
    done: bool,
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
}

impl Db {
    pub fn new(svc: Arc<Service>) -> Self {
        Db { svc }
    }

    pub fn service(&self) -> &Arc<Service> {
        &self.svc
    }

    /// `asService`: a transaction with `set local role service_role` (no claims, as the worker sets none).
    pub async fn as_service(&self) -> Result<Tx, DbError> {
        let id = self.svc.begin(None, None).await?;
        let tx = Tx { svc: self.svc.clone(), id, done: false };
        tx.svc.tx_exec(&tx.id, "set local role service_role").await?;
        Ok(tx)
    }

    /// `asUser`: `set local role authenticated` and the person's claims, word for word as db.ts sends them.
    pub async fn as_user(&self, user_id: &str) -> Result<Tx, DbError> {
        if !is_uuid(user_id) {
            return Err(DbError::msg("asUser needs a user id"));
        }
        let id = self.svc.begin(None, None).await?;
        let tx = Tx { svc: self.svc.clone(), id, done: false };
        tx.svc.tx_exec(&tx.id, "set local role authenticated").await?;
        tx.query(
            "select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claims', $2, true)",
            &[json!(user_id), json!(json!({ "sub": user_id, "role": "authenticated" }).to_string())],
        )
        .await?;
        Ok(tx)
    }

    /// One statement in a service transaction of its own (`db.asService((q) => q.query(sql, params))`): its rows.
    pub async fn service_rows(&self, sql: &str, params: &[Value]) -> Result<Vec<Value>, DbError> {
        let mut tx = self.as_service().await?;
        let rows = tx.query(sql, params).await?;
        tx.commit().await?;
        Ok(rows)
    }

    /// One statement as the app's own login role, with no role switch: what the job runner's own queries run as
    /// (jobs-core.ts `add`). graphile_worker's schema is the runner's, not service_role's.
    pub async fn runner_rows(&self, sql: &str, params: &[Value]) -> Result<Vec<Value>, DbError> {
        Ok(self.svc.query(&crate::db::QueryRequest { sql: sql.into(), params: params.to_vec(), ..Default::default() }).await?.rows)
    }

    /// The first row of one statement in a service transaction of its own.
    pub async fn service_row(&self, sql: &str, params: &[Value]) -> Result<Option<Value>, DbError> {
        Ok(self.service_rows(sql, params).await?.into_iter().next())
    }
}

impl Tx {
    /// Runs one statement: its rows as JSON objects.
    pub async fn query(&self, sql: &str, params: &[Value]) -> Result<Vec<Value>, DbError> {
        Ok(self.svc.tx_query(&self.id, sql, params, false).await?.rows)
    }

    pub async fn row(&self, sql: &str, params: &[Value]) -> Result<Option<Value>, DbError> {
        Ok(self.query(sql, params).await?.into_iter().next())
    }

    pub async fn commit(&mut self) -> Result<(), DbError> {
        self.done = true;
        self.svc.commit(&self.id).await
    }

    pub async fn rollback(&mut self) -> Result<(), DbError> {
        self.done = true;
        self.svc.rollback(&self.id).await
    }
}

impl Drop for Tx {
    fn drop(&mut self) {
        if self.done {
            return;
        }
        // An error part-way (the `?` above): roll back, as the TypeScript transaction does when its function throws.
        let svc = self.svc.clone();
        let id = std::mem::take(&mut self.id);
        tauri::async_runtime::spawn(async move {
            let _ = svc.rollback(&id).await;
        });
    }
}

// ---------------------------------------------------------------- reading rows as the TypeScript does

/// `Number(row[key] ?? 0)`: numbers, numeric text (bigint, numeric) and null/missing as 0; anything else NaN → 0.
pub fn num(row: &Value, key: &str) -> f64 {
    match row.get(key) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                0.0
            } else {
                t.parse::<f64>().unwrap_or(0.0)
            }
        }
        Some(Value::Bool(true)) => 1.0,
        _ => 0.0,
    }
}

/// `Number(row?.[key] ?? 0)` as a whole count (the counts here are whole numbers).
pub fn count(row: Option<&Value>, key: &str) -> i64 {
    row.map(|r| num(r, key)).unwrap_or(0.0) as i64
}

/// A text column, or None for null/missing.
pub fn text(row: &Value, key: &str) -> Option<String> {
    match row.get(key) {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Null) | None => None,
        // Dates and bigints come tagged ({"$date": "…"}, db/values.rs); their text is what the TypeScript reads.
        Some(Value::Object(o)) if o.len() == 1 && (o.contains_key("$date") || o.contains_key("$bigint")) => o.values().next().and_then(|v| v.as_str()).map(String::from),
        Some(other) => Some(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_as_javascript_reads_them() {
        let r = json!({ "a": 3, "b": "12", "c": null, "d": "x", "e": 2.5 });
        assert_eq!(num(&r, "a"), 3.0);
        assert_eq!(num(&r, "b"), 12.0);
        assert_eq!(num(&r, "c"), 0.0);
        assert_eq!(num(&r, "missing"), 0.0);
        assert_eq!(num(&r, "d"), 0.0);
        assert_eq!(num(&r, "e"), 2.5);
        assert!(is_uuid("6f1c2a4e-0000-4000-8000-00000000000a"));
        assert!(!is_uuid("nope"));
    }
}
