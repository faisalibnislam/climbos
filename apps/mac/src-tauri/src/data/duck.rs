//! DuckDB from async code: a connection moved onto a blocking thread for each statement, with DuckDB's own progress
//! read meanwhile and the statement interrupted when the job stops (duck.ts rows, runWithProgress).

use std::sync::Arc;
use std::time::Duration;

use climbos_directory::local::DuckConn as Conn;
use serde_json::{Map, Value};

use super::jobs::Fail;

/// One DuckDB connection, used from async code.
pub struct Duck {
    conn: Option<Conn>,
}

impl Duck {
    pub fn new(conn: Conn) -> Duck {
        Duck { conn: Some(conn) }
    }

    /// Runs `f` with the connection on a blocking thread.
    pub async fn with<T: Send + 'static>(&mut self, f: impl FnOnce(&Conn) -> Result<T, String> + Send + 'static) -> Result<T, Fail> {
        let conn = self.conn.take().ok_or_else(|| Fail::Other("The DuckDB connection was lost.".into()))?;
        let (conn, r) = tokio::task::spawn_blocking(move || {
            let r = f(&conn);
            (conn, r)
        })
        .await
        .map_err(|e| Fail::Other(e.to_string()))?;
        self.conn = Some(conn);
        r.map_err(Fail::Other)
    }

    pub async fn run(&mut self, sql: impl Into<String>) -> Result<(), Fail> {
        let sql = sql.into();
        self.with(move |c| c.run(&sql)).await
    }

    /// Every row as an object.
    pub async fn rows(&mut self, sql: impl Into<String>) -> Result<Vec<Map<String, Value>>, Fail> {
        let sql = sql.into();
        self.with(move |c| c.read(&sql, &[]).map(|t| t.objects())).await
    }

    pub async fn one(&mut self, sql: impl Into<String>) -> Result<Map<String, Value>, Fail> {
        Ok(self.rows(sql).await?.into_iter().next().unwrap_or_default())
    }

    /// One number (`select count(*) as n …`), 0 when there's none.
    pub async fn count(&mut self, sql: impl Into<String>) -> Result<i64, Fail> {
        let r = self.one(sql).await?;
        Ok(r.values().next().and_then(num).unwrap_or(0.0) as i64)
    }

    /// Runs a long statement, calling `on_progress` with DuckDB's percentage every `every`, and interrupting it when
    /// `stop()` says so.
    pub async fn run_progress(&mut self, sql: impl Into<String>, on_progress: &(dyn Fn(Option<f64>) + Sync), every: Duration, stop: &(dyn Fn() -> bool + Sync)) -> Result<(), Fail> {
        let sql = sql.into();
        let conn = self.conn.take().ok_or_else(|| Fail::Other("The DuckDB connection was lost.".into()))?;
        let handle = conn.handle();
        let task = tokio::task::spawn_blocking(move || {
            let r = conn.run(&sql);
            (conn, r)
        });
        tokio::pin!(task);
        let mut stopped = false;
        let out = loop {
            tokio::select! {
                r = &mut task => break r,
                _ = tokio::time::sleep(every) => {
                    let (pct, _, _) = handle.progress();
                    on_progress(if pct >= 0.0 { Some(pct) } else { None });
                    if !stopped && stop() {
                        stopped = true;
                        handle.interrupt();
                    }
                }
            }
        };
        let (conn, r) = out.map_err(|e| Fail::Other(e.to_string()))?;
        self.conn = Some(conn);
        // Interrupted: the job runner tells a stop by staff from climbOS closing.
        if stopped && r.is_err() {
            return Err(Fail::Other("Interrupted.".into()));
        }
        r.map_err(Fail::Other)
    }

    pub fn into_conn(mut self) -> Option<Conn> {
        self.conn.take()
    }
}

pub fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

pub fn get_n(r: &Map<String, Value>, k: &str) -> i64 {
    r.get(k).and_then(num).unwrap_or(0.0) as i64
}

/// Loads a list of values into a temp table `name(value varchar primary key)` on this connection.
pub async fn load_values(d: &mut Duck, name: &str, col: &str, values: &[String]) -> Result<(), Fail> {
    d.run(format!("create or replace temp table {name} ({col} varchar primary key)")).await?;
    for part in values.chunks(5000) {
        if part.is_empty() {
            continue;
        }
        let v = part.iter().map(|x| format!("({})", super::util::lit(x))).collect::<Vec<_>>().join(",");
        d.run(format!("insert or ignore into {name} values {v}")).await?;
    }
    Ok(())
}

pub type StopFn = Arc<dyn Fn() -> bool + Send + Sync>;
