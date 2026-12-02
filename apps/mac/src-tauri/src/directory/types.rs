//! What every part of the Rust Directory shares: the caller of an RPC, RPC errors in PostgREST's shape, job tasks and
//! their context (the TypeScript `ImportTask` and its helpers), and the job's progress snapshot.
//!
//! The app's router and job runner (crate::api, from the routing work) call these: an RPC is
//! `fn(args, &Caller) -> Result<Value, RpcError>` and a job is `fn(payload, &JobCtx) -> Result<(), String>`, both
//! run on blocking threads (DuckDB and the Postgres bridge block).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};

use super::pg::PgError;
use crate::db::Role;

/// Who is calling an RPC: their role and JWT claims (`sub` is their user id).
#[derive(Clone, Debug)]
pub struct Caller {
    pub role: Role,
    pub claims: Value,
}

impl Caller {
    pub fn sub(&self) -> Option<&str> {
        self.claims.get("sub").and_then(Value::as_str).filter(|s| !s.is_empty())
    }

    /// The claims the database's internal checks run with (service_role, the caller's identity kept).
    pub fn checker_claims(&self) -> Value {
        let mut c = self.claims.as_object().cloned().unwrap_or_default();
        if !c.contains_key("sub") {
            c.insert("sub".into(), json!(""));
        }
        Value::Object(c)
    }
}

impl From<&crate::api::Caller> for Caller {
    fn from(c: &crate::api::Caller) -> Caller {
        Caller { role: c.role, claims: c.claims.clone() }
    }
}

/// An RPC's error as PostgREST sends it (TypeScript RestError): HTTP status, code, message, details, hint.
#[derive(Clone, Debug, PartialEq)]
pub struct RpcError {
    pub status: u16,
    pub code: String,
    pub message: String,
    pub details: Option<String>,
    pub hint: Option<String>,
}

impl RpcError {
    pub fn new(status: u16, code: &str, message: impl Into<String>) -> RpcError {
        RpcError { status, code: code.into(), message: message.into(), details: None, hint: None }
    }

    /// 400 with PostgREST's "invalid input" code (P0001), as the TypeScript handlers threw for bad arguments.
    pub fn bad(message: impl Into<String>) -> RpcError {
        RpcError::new(400, "P0001", message)
    }

    pub fn forbidden(message: impl Into<String>) -> RpcError {
        RpcError::new(403, "42501", message)
    }

    /// A Postgres error mapped to PostgREST's status codes (rest.ts pgError), for a caller of this role.
    pub fn from_pg(e: &PgError, role: Role) -> RpcError {
        let code = e.code.clone().unwrap_or_else(|| "XX000".into());
        let status = if code == "42501" {
            if role == Role::Anon { 401 } else { 403 }
        } else if code == "23505" || code == "23503" {
            409
        } else if code == "42P01" || code == "42883" {
            404
        } else if code == "P0001" || code.starts_with("22") || code.starts_with("23") || code == "42703" {
            400
        } else if code.len() == 5 && code.starts_with("PT") && code[2..].chars().all(|c| c.is_ascii_digit()) {
            code[2..].parse().unwrap_or(400)
        } else if code == "57014" {
            500
        } else {
            400
        };
        RpcError { status, code, message: e.message.clone(), details: None, hint: None }
    }

    /// PostgREST's error body.
    pub fn body(&self) -> Value {
        json!({ "code": self.code, "message": self.message, "details": self.details, "hint": self.hint })
    }
}

impl From<PgError> for RpcError {
    /// For engine-level queries (the caller's role is unknown here): as an authenticated caller.
    fn from(e: PgError) -> Self {
        RpcError::from_pg(&e, Role::Authenticated)
    }
}

impl From<String> for RpcError {
    /// Plain failures (DuckDB, files): 500 with the message, as an Error thrown in a TypeScript handler.
    fn from(m: String) -> Self {
        RpcError::new(500, "XX000", m)
    }
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

pub type RpcResult = Result<Value, RpcError>;

/// An RPC override: the call's arguments (a JSON object) and the caller.
pub type Rpc = Arc<dyn Fn(&Value, &Caller) -> RpcResult + Send + Sync>;

/// What the job runner tells a task (the TypeScript helpers: job attempts, the lane it runs on, the abort signal).
#[derive(Clone, Debug, Default)]
pub struct JobCtx {
    pub attempts: u32,
    pub max_attempts: u32,
    /// "directory" or "directory_light" (lanes.rs).
    pub queue_name: Option<String>,
    /// Set when climbOS is closing (the task pauses and resumes from its checkpoint next time).
    pub abort: Arc<AtomicBool>,
}

impl JobCtx {
    pub fn aborted(&self) -> bool {
        self.abort.load(Ordering::SeqCst)
    }
}

/// A job's code (by kind): the job's payload and the runner's context.
pub type Task = Arc<dyn Fn(&Value, &JobCtx) -> Result<(), String> + Send + Sync>;

/// "2026-12-03T10:00:00.000Z" (JavaScript's toISOString()).
pub fn iso_now() -> String {
    climbos_directory::local::store::iso_now()
}

/// A whole number as en-GB writes it ("1,234,567"; toLocaleString("en-GB")).
pub fn en_gb(n: f64) -> String {
    let neg = n < 0.0;
    let rounded = (n.abs() * 1000.0).round() / 1000.0;
    let int = rounded.trunc() as u64;
    let frac = rounded - rounded.trunc();
    let digits = int.to_string();
    let mut out = String::new();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    if frac > 0.0 {
        let f = format!("{frac:.3}");
        out.push_str(f.trim_start_matches('0').trim_end_matches('0'));
    }
    if neg { format!("-{out}") } else { out }
}

/// "12.3M", "45k", "9,999" (import.ts short()).
pub fn short(n: f64) -> String {
    if n >= 1e9 {
        format!("{:.1}B", n / 1e9)
    } else if n >= 1e6 {
        format!("{:.1}M", n / 1e6)
    } else if n >= 1e4 {
        format!("{}k", (n / 1e3).round() as i64)
    } else {
        en_gb(n)
    }
}

/// "1.2 GB", "45 MB", "3 kB" (import.ts size()).
pub fn size(b: f64) -> String {
    if b >= 1e9 {
        format!("{:.1} GB", b / 1e9)
    } else if b >= 1e6 {
        format!("{} MB", (b / 1e6).round() as i64)
    } else {
        format!("{} kB", ((b / 1e3).round() as i64).max(1))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn numbers() {
        assert_eq!(super::en_gb(1234567.0), "1,234,567");
        assert_eq!(super::short(12_345_678.0), "12.3M");
        assert_eq!(super::short(45_400.0), "45k");
        assert_eq!(super::short(9_999.0), "9,999");
        assert_eq!(super::size(2_500_000.0), "3 MB");
    }
}
