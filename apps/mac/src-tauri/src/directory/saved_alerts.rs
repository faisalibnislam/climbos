//! Saved search alerts (docs/gaps-2026-12.md G9): "tell me when new UK marketing directors appear".
//!
//! A saved Find search with `alert` on (public.directory_saved_searches, synced to the team) is run again after each
//! Directory import or rebuild (import.rs on_done, the rebuild jobs) against only the people who are new since it last
//! ran on this Mac: ids from the store's next id at the last run up to its next id now (ids only grow, and a person
//! merged into an older record isn't new). The person who turned the alert on gets one bell notification with the
//! count, linking to Find with the search and `newIds`, so Open shows just those people. Which ids are new is this
//! Mac's own (ids differ between Macs), kept in climbos_local.directory_search_alerts; a teammate's Mac that already
//! told the same person about the same search in the last half hour stays quiet.
//!
//! Cost: the search with an id range (the search table's row groups outside it are skipped), at most 1,001 ids read
//! per alert, no paid calls.

use std::sync::Arc;

use serde::Serialize;
use serde_json::{json, Value};

use super::rpc::{opt_str, require_member, route};
use super::search::matching_ids;
use super::types::{Caller, RpcResult};
use super::LocalDirectory;
use crate::api::Router;

/// At most this many new people are counted per alert ("1,000+" past it).
pub const COUNT_CAP: usize = 1000;
/// A teammate's Mac that sent the same alert this recently means this Mac stays quiet.
const QUIET_MINUTES: i64 = 30;

const ALERTS_SQL: &str = "
create table if not exists climbos_local.directory_search_alerts (
  search_id uuid primary key,
  -- People with ids from here on are new to this search on this Mac.
  from_id bigint not null,
  last_run_at timestamptz,
  -- The last run that found people: how many, and their id range [new_from, new_to).
  new_count integer not null default 0,
  new_from bigint,
  new_to bigint
);
grant select, insert, update, delete on climbos_local.directory_search_alerts to service_role;";

/// One alerting search's run.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AlertRun {
    pub search_id: String,
    pub name: String,
    /// New matching people (capped at COUNT_CAP + 1).
    pub new: usize,
    /// Whether a notification went out from this Mac.
    pub notified: bool,
}

/// "12 new people match ‹UK marketing directors›", or "More than 1,000 …" past the cap.
pub fn alert_title(n: usize, name: &str) -> String {
    let count = if n > COUNT_CAP { "More than 1,000 new people".to_string() } else if n == 1 { "1 new person".to_string() } else { format!("{} new people", en(n)) };
    let verb = if n == 1 { "matches" } else { "match" };
    format!("{count} {verb} \u{201c}{name}\u{201d}")
}

fn en(n: usize) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// The Find link for a saved search's new people: `new=<from>-<to>` and the search's id (`saved=`: Find opens the
/// saved search's filters with the range; it also lets other Macs see this alert went out).
fn find_link(slug: &str, search_id: &str, from: i64, to: i64) -> String {
    format!("/app/{slug}/leads/directory?new={from}-{to}&saved={search_id}")
}

/// Runs every alerting saved search against the people new since its last run on this Mac. A search seen for the
/// first time starts watching from now (nothing to report yet). Returns what each run found.
pub fn check_alerts(dir: &LocalDirectory) -> Result<Vec<AlertRun>, String> {
    let next_id = dir.store.manifest().next_id;
    let rows = dir
        .pg
        .query(
            "select s.id::text as id, s.workspace_id::text as ws, w.slug, s.name, s.filters, coalesce(s.alert_by, s.created_by)::text as user_id, a.from_id
               from public.directory_saved_searches s
               join public.workspaces w on w.id = s.workspace_id
               left join climbos_local.directory_search_alerts a on a.search_id = s.id
              where s.alert
              order by s.created_at",
            &[],
        )
        .map_err(|e| e.message)?;
    let mut out = vec![];
    for r in rows {
        let (Some(id), Some(ws)) = (opt_str(r.get("id")), opt_str(r.get("ws"))) else { continue };
        let name = opt_str(r.get("name")).unwrap_or_default();
        let from = r.get("from_id").and_then(Value::as_i64);
        let Some(from) = from.filter(|f| *f < next_id) else {
            // First look (start from now), or nobody new since.
            dir.pg
                .execute(
                    "insert into climbos_local.directory_search_alerts (search_id, from_id, last_run_at) values ($1::uuid, $2, now())
                     on conflict (search_id) do update set last_run_at = now()",
                    &[json!(id), json!(next_id)],
                )
                .map_err(|e| e.message)?;
            continue;
        };
        let mut filters = r.get("filters").filter(|f| f.is_object()).cloned().unwrap_or_else(|| json!({}));
        filters["newIds"] = json!([from, next_id]);
        let ids = matching_ids(dir, &ws, &filters, COUNT_CAP + 1).map_err(|e| e.message)?;
        let n = ids.len();
        dir.pg
            .execute(
                "update climbos_local.directory_search_alerts set from_id = $2, last_run_at = now(),
                   new_count = case when $3 > 0 then $3 else new_count end,
                   new_from = case when $3 > 0 then $4 else new_from end,
                   new_to = case when $3 > 0 then $2 else new_to end
                 where search_id = $1::uuid",
                &[json!(id), json!(next_id), json!(n as i64), json!(from)],
            )
            .map_err(|e| e.message)?;
        let mut notified = false;
        if n > 0 {
            let slug = opt_str(r.get("slug")).unwrap_or_default();
            let link = find_link(&slug, &id, from, next_id);
            let user = opt_str(r.get("user_id"));
            let recent = dir
                .pg
                .query(
                    "select 1 from public.notifications where kind = 'saved_search' and workspace_id = $1::uuid and link like '%saved=' || $2
                       and created_at > now() - make_interval(mins => $3) and ($4::uuid is null or user_id = $4::uuid) limit 1",
                    &[json!(ws), json!(id), json!(QUIET_MINUTES), json!(user)],
                )
                .map_err(|e| e.message)?;
            if recent.is_empty() {
                let body = "After the latest Directory update. Open shows only the new people.";
                let (audience, target) = match &user {
                    Some(u) => ("user", json!(u)),
                    None => ("editors", Value::Null),
                };
                dir.pg
                    .query(
                        "select public.notify($1::uuid, 'saved_search', $2, $3, $4, $5, $6::uuid)",
                        &[json!(ws), json!(alert_title(n, &name)), json!(body), json!(link), json!(audience), target],
                    )
                    .map_err(|e| e.message)?;
                notified = true;
            }
        }
        out.push(AlertRun { search_id: id, name, new: n, notified });
    }
    Ok(out)
}

/// After an import or a rebuild: the alerts, logged; a failure is logged and never fails the job.
pub fn after_update(dir: &LocalDirectory) {
    match check_alerts(dir) {
        Ok(runs) if !runs.is_empty() => (dir.log)("info", "directory: saved search alerts", &json!({ "runs": runs })),
        Ok(_) => {}
        Err(e) => (dir.log)("warn", "directory: saved search alerts failed", &json!({ "error": e })),
    }
}

/// The app's Directory when it's open (the import and rebuild jobs call after_update through it).
pub fn after_update_app() {
    if let Some(d) = LocalDirectory::opened() {
        after_update(&d);
    }
}

/// climbos_directory_saved_alerts: for each saved search of the workspace, what its alert last found on this Mac
/// (members): { id: { new_count, new_from, new_to, last_run_at } }.
fn saved_alerts(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let ws = require_member(&dir.pg, caller, a.get("ws"))?;
    let rows = dir.pg.query(
        "select a.search_id::text as id, a.new_count, a.new_from, a.new_to, a.last_run_at::text as last_run_at
           from climbos_local.directory_search_alerts a join public.directory_saved_searches s on s.id = a.search_id
          where s.workspace_id = $1::uuid",
        &[json!(ws)],
    )?;
    let mut out = serde_json::Map::new();
    for r in rows {
        let Some(id) = opt_str(r.get("id")) else { continue };
        out.insert(id, json!({ "new_count": r.get("new_count"), "new_from": r.get("new_from"), "new_to": r.get("new_to"), "last_run_at": r.get("last_run_at") }));
    }
    Ok(Value::Object(out))
}

pub fn register(r: &mut Router) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| super::local::add_local_sql(ALERTS_SQL));
    route(r, "climbos_directory_saved_alerts", saved_alerts);
}

#[cfg(test)]
#[path = "saved_alerts_tests.rs"]
mod tests;
