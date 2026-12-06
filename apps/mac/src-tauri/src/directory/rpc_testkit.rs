//! Test helpers for the Directory's RPCs and jobs: a temporary cluster with a staff Owner, a workspace with an
//! editor and a viewer, the Directory open on a scratch folder, the app's router, and a small stand-in import (the
//! import job is ported elsewhere; this writes an import's source rows and people the way model_tests.rs does).

use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use climbos_directory::local::merged::{merged_people_sql, source_candidates};
use climbos_directory::local::model::{merge_group_sql, prov_type, MERGE_FIELDS};
use climbos_directory::local::sql::{lit, lit_path};
use climbos_directory::local::store::people_column_list;
use climbos_directory::local::Boost;

use super::local::{LocalDirectory, OpenOptions};
use super::merged::quiet_log;
use super::pg::Row;
use super::secrets::MemorySecrets;
use super::testing::{Scratch, TestDb};
use super::types::{Caller, JobCtx};
use crate::api::{Ctx, Router};
use crate::db::Role;

pub const OWNER: &str = "00000000-0000-0000-0000-00000000a0a1";
pub const EDITOR: &str = "00000000-0000-0000-0000-00000000a0a2";
pub const VIEWER: &str = "00000000-0000-0000-0000-00000000a0a3";
pub const STRANGER: &str = "00000000-0000-0000-0000-00000000a0a4";

pub struct Env {
    pub db: TestDb,
    pub scratch: Scratch,
    pub dir: Arc<LocalDirectory>,
    pub ctx: Arc<Ctx>,
    pub router: Router,
    pub ws: String,
    n: AtomicI64,
}

pub fn caller(id: &str) -> Caller {
    Caller { role: Role::Authenticated, claims: json!({ "sub": id, "role": "authenticated", "email": format!("{}@example.com", &id[30..]) }) }
}

fn api_caller(c: &Caller) -> crate::api::Caller {
    crate::api::Caller { role: c.role, claims: c.claims.clone() }
}

/// Tests run one Directory at a time (DuckDB's caps and the job registry are per process).
static ONE: Mutex<()> = Mutex::new(());

pub fn env(name: &str) -> Option<(Env, std::sync::MutexGuard<'static, ()>)> {
    env_with(name, |_| {})
}

/// env() with the Directory's open options adjusted (the search bench: real DuckDB limits instead of 1 GB and 2 threads).
pub fn env_with(name: &str, adjust: impl FnOnce(&mut OpenOptions)) -> Option<(Env, std::sync::MutexGuard<'static, ()>)> {
    let guard = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let db = TestDb::start()?;
    let scratch = Scratch::new(name);
    let pg = db.pg.clone();
    // auth.users belongs to the cluster's owner.
    for (id, email) in [(OWNER, "owner@example.com"), (EDITOR, "editor@example.com"), (VIEWER, "viewer@example.com"), (STRANGER, "stranger@example.com")] {
        let name = email.split('@').next().unwrap();
        pg.exec_schema(&format!("insert into auth.users (id, email, raw_user_meta_data) values ('{id}', '{email}', '{{\"full_name\": \"{name}\"}}'::jsonb)")).unwrap();
    }
    let owner = caller(OWNER);
    let ws = pg.as_role(Role::Authenticated, &owner.claims, |tx| tx.value("select public.create_workspace('Formkit', 'formkit') as id", &[], "id")).unwrap();
    let ws = ws.as_str().unwrap().to_string();
    pg.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')", &[json!(ws), json!(EDITOR), json!(VIEWER)]).unwrap();
    // The router first: registering adds the schema SQL the parts run when the Directory opens (search.rs).
    let mut router = Router::new();
    super::routes::register(&mut router);
    let mut o = OpenOptions::new(&scratch.0, pg);
    o.memory_limit = Some("1GB".into());
    o.threads = Some(2);
    o.boost = Boost::Off;
    o.log = quiet_log();
    adjust(&mut o);
    o.secrets = Some(Arc::new(MemorySecrets { all: Mutex::new(Default::default()) }));
    let dir = LocalDirectory::open(o).unwrap();
    super::rpc::use_directory(&scratch.0, Some(dir.clone()));
    let ctx = Arc::new(Ctx::new(scratch.0.clone(), None, Some(db.pg.svc.clone())));
    Some((Env { db, scratch, dir, ctx, router, ws, n: AtomicI64::new(0) }, guard))
}

impl Drop for Env {
    fn drop(&mut self) {
        super::rpc::use_directory(&self.scratch.0, None);
        self.dir.close();
    }
}

impl Env {
    pub fn root(&self) -> PathBuf {
        self.dir.root.clone()
    }

    /// An RPC through the app's router as `who`: (status, body).
    pub fn rpc(&self, name: &str, body: Value, who: &Caller) -> (u16, Value) {
        let req = crate::api::tests::req(&self.ctx, "POST", &format!("/rest/v1/rpc/{name}"), &body.to_string(), api_caller(who));
        let out = crate::api::tests::block(self.router.answer(req));
        (out.status, if out.body.is_empty() { Value::Null } else { out.body_json() })
    }

    /// An RPC as the staff Owner, which must succeed.
    pub fn ok(&self, name: &str, body: Value) -> Value {
        let (s, v) = self.rpc(name, body, &caller(OWNER));
        assert_eq!(s, 200, "{name}: {v}");
        v
    }

    pub fn pg(&self, sql: &str, params: &[Value]) -> Vec<Row> {
        self.db.pg.query(sql, params).unwrap()
    }

    pub fn pg_one(&self, sql: &str, params: &[Value]) -> Row {
        self.pg(sql, params).into_iter().next().unwrap_or_default()
    }

    /// Rows of a DuckDB query; `$people` is the visible people.
    pub fn q(&self, sql: &str) -> Vec<Row> {
        let c = self.dir.model.connect().unwrap();
        c.rows(&sql.replace("$people", &self.dir.store.visible_sql()), &[]).unwrap()
    }

    pub fn id_of(&self, email: &str) -> i64 {
        self.q(&format!("select id from $people where email = {}", lit(email)))[0]["id"].as_i64().unwrap()
    }

    pub fn job_ctx(&self) -> JobCtx {
        JobCtx { attempts: 1, max_attempts: 3, ..Default::default() }
    }

    /// An import of these people (already normalised; fields by name) as dataset `name`. Returns the dataset id.
    pub fn import(&self, name: &str, people: &[Value]) -> String {
        let model = &self.dir.model;
        let store = &self.dir.store;
        let n = self.n.fetch_add(1, Ordering::SeqCst) + 1;
        let ds = self.pg("insert into public.directory_datasets (name, status) values ($1, 'ready') returning id::text as id", &[json!(name)])[0]["id"].as_str().unwrap().to_string();
        let at = 1_764_460_800_000i64 + n * 60_000;
        let tok = format!("ds:{ds}|{at}|0|1|");
        let c = model.connect().unwrap();
        let key = |p: &Value| p["email"].as_str().map(|e| format!("e:{e}")).or_else(|| p["linkedin_url"].as_str().map(|l| format!("l:{l}"))).unwrap();
        let keys: Vec<String> = people.iter().map(key).collect();
        let found = model.resolve_people(&c, &keys).unwrap();
        let first = store.manifest().people.is_none();
        let mut next = store.manifest().next_id.max(1);
        let new_from = next;
        let mut ids = vec![];
        let mut touched = vec![];
        for k in &keys {
            match found.get(k) {
                Some(id) => {
                    ids.push(*id);
                    touched.push(*id);
                }
                None => {
                    ids.push(next);
                    next += 1;
                }
            }
        }
        let rows: Vec<String> = people
            .iter()
            .zip(&ids)
            .enumerate()
            .map(|(row, (p, id))| {
                let fields: Vec<String> = MERGE_FIELDS.iter().map(|f| p.get(*f).and_then(Value::as_str).map(lit).unwrap_or_else(|| "null::varchar".into())).collect();
                // Extra columns (industry, employees…) as the import keeps them: a JSON object of the file's other columns.
                let extra = match p.get("extra") {
                    Some(Value::String(t)) => lit(t),
                    Some(x) => lit(&x.to_string()),
                    None => "'{}'".into(),
                };
                format!("({id}::bigint, {}::bigint, {}, {extra})", row + 1, fields.join(", "))
            })
            .collect();
        let rel = format!(
            "(select person_id, {} as dataset_id, row, epoch_ms({at}::bigint)::timestamp as imported_at, {}, {} as tok, null::{} as tk,
               coalesce(country in ('DE', 'FR', 'GB'), false) as region_blocked, extra
             from (values {}) t(person_id, row, {}, extra))",
            lit(&ds),
            MERGE_FIELDS.join(", "),
            lit(&tok),
            prov_type(),
            rows.join(", "),
            MERGE_FIELDS.join(", ")
        );
        model.write_source_rows(&rel, &ds, &format!("job{n}"), &mut |s| c.run(s)).unwrap();
        if first {
            store
                .with_lock(|| {
                    c.run("create or replace temp table m_alias (id bigint, root bigint)")?;
                    let merged = merged_people_sql(&merge_group_sql(&format!("({})", source_candidates(&model.sources_sql(None), None)), &[]), "null::bigint", &[]);
                    let dir = store.next_version_dir();
                    store.write_version(&c, &format!("(select {} from ({merged}))", people_column_list()), &dir, &mut |s| c.run(s), &mut |_, _| {})?;
                    store.switch_to(&c, &dir, |_| {})
                })
                .unwrap();
            drop(c);
            model.after_import(1, None, &|_, _| {}, None).unwrap();
        } else {
            let file = store.root.join("tmp").join(format!("touched-{n}.parquet"));
            let list = if touched.is_empty() { "null::bigint".to_string() } else { touched.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(", ") };
            c.run(&format!("copy (select id from (select unnest([{list}]) as id) where id is not null) to {} (format parquet)", lit_path(&file))).unwrap();
            store.with_lock(|| model.recompute(&c, &ids)).unwrap();
            drop(c);
            model.after_import(new_from, Some(&file), &|_, _| {}, None).unwrap();
        }
        ds
    }
}

/// A person for `import`: email and the fields given (email_status defaults to unverified).
pub fn person(email: &str, more: Value) -> Value {
    let mut o = more.as_object().cloned().unwrap_or_default();
    o.insert("email".into(), json!(email));
    o.entry("email_status").or_insert(json!("unverified"));
    Value::Object(o)
}

#[test]
fn the_test_kit_imports_people_and_answers_rpcs() {
    let Some((e, _g)) = env("kit") else { return };
    e.import("Kit", &[person("a@kit.com", json!({ "full_name": "Ann Kit", "country": "US" })), person("b@kit.com", json!({ "full_name": "Bo Kit", "country": "US" }))]);
    assert_eq!(e.q("select count(*)::int as n from $people")[0]["n"], json!(2));
    let (s, _) = e.rpc("no_such_rpc", json!({}), &caller(OWNER));
    assert_eq!(s, 404);
    // Every override of rpc.ts's final list and the jobs they queue.
    let mut want: Vec<&str> = vec![
        "admin_directory_delete_dataset", "admin_directory_erase", "admin_directory_overview", "admin_directory_stop_job", "climbos_directory_add_matching",
        "climbos_directory_ai_clean_decide", "climbos_directory_ai_clean_review", "climbos_directory_ai_clean_start", "climbos_directory_ai_clean_status",
        "climbos_directory_ai_clean_switch", "climbos_directory_ai_clean_undo", "climbos_directory_bulk_decide", "climbos_directory_candidates", "climbos_directory_company", "climbos_directory_company_name", "climbos_directory_dataset_as_of", "climbos_directory_db_connect", "climbos_directory_db_connections",
        "climbos_directory_db_forget", "climbos_directory_decide", "climbos_directory_delete_datasets", "climbos_directory_disk", "climbos_directory_edit",
        "climbos_directory_dup_ai", "climbos_directory_dup_ai_set", "climbos_directory_enrich_now", "climbos_directory_import_local", "climbos_directory_jobs", "climbos_directory_linkedin_decide", "climbos_directory_lookup",
        "climbos_directory_merge_check_decide", "climbos_directory_merge_checks", "climbos_directory_merge_log", "climbos_directory_pdl_check", "climbos_directory_pdl_import", "climbos_directory_person", "climbos_directory_pick_file",
        "climbos_directory_preview", "climbos_directory_rebuild", "climbos_directory_remove_failed_imports", "climbos_directory_remove_rejects", "climbos_directory_rename_dataset",
        "climbos_directory_retry_job", "climbos_directory_reveal_rejects", "climbos_directory_save_trust", "climbos_directory_saved_alerts", "climbos_directory_search", "climbos_directory_set_working_space",
        "climbos_directory_suggest", "climbos_directory_trust", "climbos_directory_unmerge", "climbos_directory_working_space", "directory_add_to_leads",
        "directory_company_matches", "directory_search",
    ];
    want.sort();
    assert_eq!(e.router.rpc_names(), want);
    let kinds = crate::api::jobs::rust_kinds();
    for k in ["directory_enrich", "directory_rebuild", "directory_bulk_decide", "directory_unmerge", "directory_add_matching", "directory_enrich_now", "directory_match_recheck", "directory_ai_clean", "directory_dup_ai"] {
        assert!(kinds.iter().any(|x| x == k), "{k} isn't registered");
    }
}
