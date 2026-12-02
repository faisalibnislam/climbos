//! Removing a dataset that has no people in the Directory (remove-empty.ts; owner, 2026-12-02): a failed or stopped
//! import, or one that never got going. There is nothing to rewrite, so it goes at once instead of waiting for a
//! directory_delete job, which runs one at a time behind long jobs. Used by Delete, the bulk delete, "Remove failed
//! imports", stopping an import that added no rows, and housekeeping (failed imports with no people go after 7 days).
//! Its temporary files go with it (import staging folders on the Directory's folder and the working space, the
//! rejects file, its source rows); the file it was imported from is never touched.

use std::collections::HashSet;
use std::path::Path;

use serde_json::{json, Map, Value};

use climbos_directory::local::sql::lit;
use climbos_directory::local::working_space::WorkingSpace;
use climbos_directory::local::DirectoryStore;

use super::pg::Pg;
use super::rpc::{js_str, opt_str};
use crate::db::Role;

/// Failed imports this old (by the dataset's last update) are removed by housekeeping.
pub const FAILED_IMPORT_KEEP_MS: i64 = 7 * 24 * 60 * 60 * 1000;

pub struct RemoveDeps<'a> {
    pub pg: &'a Pg,
    pub store: &'a DirectoryStore,
    pub working_space: Option<&'a WorkingSpace>,
}

/// Why a dataset was removed (the audit row's `reason`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Reason {
    Delete,
    FailedImports,
    Stopped,
    Housekeeping,
}

impl Reason {
    fn as_str(self) -> &'static str {
        match self {
            Reason::Delete => "delete",
            Reason::FailedImports => "failed_imports",
            Reason::Stopped => "stopped",
            Reason::Housekeeping => "housekeeping",
        }
    }
}

pub struct RemoveOptions<'a> {
    pub by: Option<String>,
    pub reason: Reason,
    /// Datasets known to have people (datasets_with_people), when already worked out.
    pub people: Option<&'a HashSet<String>>,
    /// importing: "stop" — a just-stopped import is let through (its task notices and cleans its own staging folder).
    pub importing_stop: bool,
    /// A just-stopped import job whose task removes its own staging folder when it notices.
    pub keep_staging: Option<String>,
}

impl RemoveOptions<'_> {
    pub fn new(by: Option<String>, reason: Reason) -> RemoveOptions<'static> {
        RemoveOptions { by, reason, people: None, importing_stop: false, keep_staging: None }
    }
}

/// Of `ids`, the datasets that have people in the Directory (one scan of the merged people).
pub fn datasets_with_people(store: &DirectoryStore, ids: &[String]) -> Result<HashSet<String>, String> {
    if ids.is_empty() || store.manifest().totals.people == 0 {
        return Ok(HashSet::new());
    }
    let list = format!("[{}]", ids.iter().map(|i| lit(i)).collect::<Vec<_>>().join(", "));
    let c = store.duck.connect()?;
    let found = c.rows(
        &format!("select distinct ds from (select unnest(dataset_ids) as ds from {} where list_has_any(dataset_ids, {list})) where list_contains({list}, ds)", store.people_sql()),
        &[],
    )?;
    Ok(found.iter().map(|r| js_str(r.get("ds"))).collect())
}

fn field(r: &Map<String, Value>, k: &str) -> String {
    opt_str(r.get(k)).unwrap_or_default()
}

/// Removes the dataset at once when it has no people in the Directory and isn't being imported. Returns its name, or
/// None when it has people or is busy (then it needs a directory_delete job).
pub fn remove_empty_dataset(deps: &RemoveDeps, id: &str, opts: &RemoveOptions) -> Result<Option<String>, String> {
    let Some(ds) = deps.pg.query("select id::text, name, status from public.directory_datasets where id = $1", &[json!(id)])?.into_iter().next() else {
        return Ok(None);
    };
    let jobs = deps.pg.query("select id::text, kind, status from public.directory_jobs where dataset_id = $1", &[json!(id)])?;
    let active = |r: &Map<String, Value>| matches!(field(r, "status").as_str(), "queued" | "running");
    if jobs.iter().any(|j| field(j, "kind") == "directory_import" && active(j)) && !opts.importing_stop {
        return Ok(None);
    }
    // Another job working on its people (an enrich, a re-import): leave it to the delete job.
    if jobs.iter().any(|j| !matches!(field(j, "kind").as_str(), "directory_import" | "directory_delete") && active(j)) {
        return Ok(None);
    }
    let has_people = match opts.people {
        Some(p) => p.contains(id),
        None => datasets_with_people(deps.store, &[id.to_string()])?.contains(id),
    };
    if has_people {
        return Ok(None);
    }

    let name = field(&ds, "name");
    let claims = match &opts.by {
        Some(b) => json!({ "sub": b }),
        None => json!({}),
    };
    deps.pg.as_role(Role::ServiceRole, &claims, |tx| {
        // A delete waiting in the queue has nothing left to do; its row goes with the dataset (on delete cascade),
        // like the dataset's old import jobs.
        tx.execute("delete from public.directory_people p where p.dataset_ids = array[$1::uuid]", &[json!(id)])?;
        tx.execute("update public.directory_people p set dataset_ids = array_remove(p.dataset_ids, $1::uuid), updated_at = now() where $1::uuid = any (p.dataset_ids)", &[json!(id)])?;
        tx.execute("delete from public.directory_datasets where id = $1", &[json!(id)])?;
        let detail = json!({ "name": name, "people_removed": 0, "people_kept": 0, "at_once": true, "reason": opts.reason.as_str(), "status": field(&ds, "status") });
        tx.query("select public.write_platform_audit(null, 'admin.directory_dataset_deleted', 'directory_dataset', $1, $2::jsonb)", &[json!(id), json!(detail.to_string())])?;
        Ok::<_, String>(())
    })?;

    // Temporary files only: never the file it was imported from.
    let mut roots = vec![deps.store.root.clone()];
    if let Some(ws) = deps.working_space.and_then(|w| w.view().path) {
        roots.push(Path::new(&ws).join("climbos-work"));
    }
    for j in &jobs {
        let jid = field(j, "id");
        if opts.keep_staging.as_deref() == Some(jid.as_str()) || (field(j, "kind") == "directory_import" && field(j, "status") == "running") {
            continue;
        }
        for root in &roots {
            let _ = std::fs::remove_dir_all(root.join("imports").join(&jid));
        }
    }
    let _ = std::fs::remove_file(deps.store.root.join("rejects").join(format!("{id}.csv")));
    let _ = std::fs::remove_dir_all(deps.store.root.join("source").join(format!("ds={id}")));
    Ok(Some(name))
}

/// Failed datasets with no people in the Directory, optionally only those last updated before `before` (a time
/// Postgres reads), as (id, name).
pub fn failed_empty_datasets(deps: &RemoveDeps, before: Option<&str>) -> Result<Vec<(String, String)>, String> {
    let failed: Vec<(String, String)> = deps
        .pg
        .query(
            "select d.id::text, d.name from public.directory_datasets d
              where d.status = 'failed' and ($1::timestamptz is null or d.updated_at < $1)
                and not exists (select 1 from public.directory_jobs j where j.dataset_id = d.id and j.kind = 'directory_import' and j.status in ('queued', 'running'))
              order by d.created_at",
            &[json!(before)],
        )?
        .into_iter()
        .map(|r| (field(&r, "id"), field(&r, "name")))
        .collect();
    let ids: Vec<String> = failed.iter().map(|d| d.0.clone()).collect();
    let people = datasets_with_people(deps.store, &ids)?;
    Ok(failed.into_iter().filter(|d| !people.contains(&d.0)).collect())
}

/// Removes every failed dataset with no people (optionally only older ones); returns the names removed.
pub fn remove_failed_imports(deps: &RemoveDeps, by: Option<String>, reason: Reason, before: Option<&str>) -> Result<Vec<String>, String> {
    let none = HashSet::new();
    let mut removed = vec![];
    for (id, _) in failed_empty_datasets(deps, before)? {
        let o = RemoveOptions { people: Some(&none), ..RemoveOptions::new(by.clone(), reason) };
        if let Some(name) = remove_empty_dataset(deps, &id, &o)? {
            removed.push(name);
        }
    }
    Ok(removed)
}
