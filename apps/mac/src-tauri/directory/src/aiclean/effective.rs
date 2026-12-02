//! What each value's status is once people's decisions are counted in (ai-clean/effective.ts), as SQL.
//!
//! The machine's results are in the value cache (cache.rs); people's decisions are in Postgres, where they sync to the
//! team (the app loads them into a DuckDB temp table and the bulk decisions as [`Scope`]s). A value's status, newest
//! rule first:
//!   1. a decision on that value (Postgres row)            -> that decision
//!   2. bulk decisions, oldest first, each on the values whose machine status was already what it covers at the time
//!      (status_at <= decided_at): undo takes auto/accepted back, accept/reject settle review values above a confidence
//!   3. else the machine's status
//!
//! Searches, the review list and the counts all read this one relation (DuckDB), so none of them pages through Postgres.

use super::cache::{row_columns, ValueCache};
use super::Field;
use crate::local::sql::lit;

pub const DECIDED: [&str; 3] = ["accepted", "rejected", "undone"];
pub const MACHINE: [&str; 3] = ["auto", "review", "none"];

/// One bulk decision (a row of public.directory_clean_scopes).
#[derive(Clone, Debug, PartialEq)]
pub struct Scope {
    pub id: String,
    /// "undo", "accept" or "reject".
    pub kind: String,
    pub field: Option<String>,
    pub dataset_id: Option<String>,
    pub run_id: Option<String>,
    pub batch: Option<i64>,
    pub min_confidence: Option<f64>,
    pub decided_by: Option<String>,
    /// Milliseconds since 1970.
    pub at: f64,
}

fn js_num(x: f64) -> String {
    crate::local::fields::js_number(x)
}

/// The SQL condition a bulk decision covers (on a relation with the cache's columns, aliased `alias`).
pub fn scope_covers(s: &Scope, alias: &str) -> String {
    let mut conds = vec![format!("{alias}.status_at <= {}", s.at.floor() as i64)];
    if s.kind == "undo" {
        conds.push(format!("{alias}.status in ('auto', 'accepted')"));
    } else {
        conds.push(format!("{alias}.status = 'review'"));
        conds.push(format!("{alias}.suggestion is not null"));
        conds.push(format!("{alias}.confidence >= {}", js_num(s.min_confidence.unwrap_or(1.0) - 1e-6)));
    }
    if let Some(f) = s.field.as_deref().filter(|f| !f.is_empty()) {
        conds.push(format!("{alias}.field = {}", lit(f)));
    }
    if let Some(d) = s.dataset_id.as_deref().filter(|d| !d.is_empty()) {
        conds.push(format!("{alias}.first_dataset = {}", lit(d)));
    }
    if let Some(r) = s.run_id.as_deref().filter(|r| !r.is_empty()) {
        conds.push(format!("{alias}.run_id = {}", lit(r)));
    }
    if let Some(b) = s.batch {
        conds.push(format!("{alias}.batch = {b}"));
    }
    conds.join(" and ")
}

fn scope_status(kind: &str) -> &'static str {
    match kind {
        "undo" => "undone",
        "accept" => "accepted",
        _ => "rejected",
    }
}

fn cols() -> String {
    row_columns().iter().map(|(c, _)| *c).collect::<Vec<_>>().join(", ")
}

/// The temp table of people's decisions, with the cache's columns (no seq), made empty.
pub fn empty_decided_sql(table: &str) -> String {
    format!("create or replace temp table {table} as select {} where false", row_columns().iter().map(|(k, t)| format!("null::{t} as {k}")).collect::<Vec<_>>().join(", "))
}

/// The columns spec read_json() reads a decisions file with.
pub fn decided_json_spec() -> String {
    format!("{{{}}}", row_columns().iter().map(|(k, t)| format!("'{k}': '{t}'")).collect::<Vec<_>>().join(", "))
}

/// Every value with its status once decisions are counted in (the cache's columns, no seq). `dec` is the temp table of
/// people's decisions on the same connection; `field` narrows it to one field.
pub fn effective_sql(cache: &ValueCache, scopes: &[Scope], dec: &str, field: Option<Field>) -> String {
    let cols = cols();
    let only = |a: &str| field.map(|f| format!(" where {a}field = {}", lit(f.as_str()))).unwrap_or_default();
    let mut rel = format!("(select {cols} from {} c{})", cache.sql(), only("c."));
    // Bulk decisions in the order they were made: each sees the statuses the ones before it left.
    for s in scopes {
        if let (Some(f), Some(sf)) = (field, s.field.as_deref().filter(|x| !x.is_empty())) {
            if sf != f.as_str() {
                continue;
            }
        }
        rel = format!("(select * replace (case when {} then '{}' else v.status end as status) from {rel} v)", scope_covers(s, "v"), scope_status(&s.kind));
    }
    let decided = format!("(select {cols} from {dec}{})", only(""));
    format!(
        "(select {cols} from {rel} m anti join {decided} d on d.field = m.field and d.value_key = m.value_key
    union all by name select {cols} from {decided})"
    )
}
