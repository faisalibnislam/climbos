//! The import and the other Directory jobs end to end on a temporary Postgres cluster and DuckDB (directory.test.ts,
//! delete-job.test.ts, lanes.test.ts, job-kinds.test.ts, company-import.test.ts, job-start-geo.test.ts's import side,
//! sources-e2e.test.ts's file imports, duck-guard.test.ts's read threads): importing CSV, SQL dump, SQLite, Excel,
//! JSON and Parquet files through the directory_import job, progress, rejects, de-duplication, resuming after an
//! interruption, deleting datasets, the two lanes, People Data Labs' companies and the one-time promotion of kept
//! columns. Each test skips when there's no Postgres build.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use regex::Regex;
use serde_json::{json, Value};

use climbos_directory::local::model::{parse_token, MERGE_FIELDS};
use climbos_directory::local::sources::preview_source;
use climbos_directory::local::store::{list_dir, DirectoryStore};

use super::check::guess_directory_mapping;
use super::company_import::{gunzip, make_company_import, pdl_check, queue_company_import, sniff, unzip, CompanyImportDeps, Fetch, HttpResponse};
use super::delete_job::{make_delete, queue_delete, DeleteDeps};
use super::import::{cleanup_summary, file_payload, left, make_import, queue_ai_clean, queue_import, read_parallelism, retry_job, ImportDeps, QueueImport, CLEAN_RULES};
use super::jobs::then_recycle;
use super::lanes::{lane_logged, lanes_sql, reroute_light_jobs, HEAVY_QUEUE, LIGHT_DELETE_MAX_PEOPLE, LIGHT_QUEUE};
use super::local::{local_directory_sql, text};
use super::merged::{DirectoryModel, ModelLog};
use super::pg::Row;
use super::promote::{field_from_header, make_promote_extras, promotable_keys, promote_done, queue_promote_extras, suggest_mapping};
use super::testing::{Scratch, TestDb};
use super::types::{JobCtx, Task};
use crate::db::Role;

struct Kit {
    db: TestDb,
    scratch: Scratch,
    store: Arc<DirectoryStore>,
    model: Arc<DirectoryModel>,
    admin: String,
    logged: Arc<Mutex<Vec<(String, Value)>>>,
}

fn kit(name: &str) -> Option<Kit> {
    kit_with(name, None)
}

/// A kit whose Directory uses this DuckDB (the bench's caps).
fn kit_with(name: &str, duck: Option<climbos_directory::local::Duck>) -> Option<Kit> {
    let db = TestDb::start()?;
    db.pg.exec_schema(crate::api::jobs::JOBS_SCHEMA).unwrap();
    db.pg.exec_schema(&local_directory_sql()).unwrap();
    db.pg.exec_schema(&lanes_sql()).unwrap();
    let scratch = Scratch::new(name);
    let store = DirectoryStore::open(&scratch.0.join("directory"), duck.unwrap_or_else(|| scratch.duck())).unwrap();
    let logged: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
    let l = logged.clone();
    let log: ModelLog = Arc::new(move |_, m, meta| l.lock().unwrap().push((m.to_string(), meta.clone())));
    let model = DirectoryModel::open(store.clone(), db.pg.clone(), log, &[]).unwrap();
    // As the cluster's owner: the app's role may not write auth.users.
    let admin = uuid::Uuid::new_v4().to_string();
    db.pg
        .exec_schema(&format!(
            "insert into auth.users (id, email, raw_user_meta_data) values ('{admin}', 'owner@example.com', '{{}}');
             insert into public.platform_admins (user_id, role, added_by) values ('{admin}', 'owner', '{admin}');
             insert into public.outreach_platform_suppressions (value, reason, source) values ('sup@spam.com', 'test', 'admin');"
        ))
        .unwrap();
    Some(Kit { db, scratch, store, model, admin, logged })
}

fn ctx() -> JobCtx {
    JobCtx { attempts: 1, max_attempts: 3, queue_name: None, abort: Arc::new(AtomicBool::new(false)) }
}

impl Kit {
    fn log(&self) -> ModelLog {
        let l = self.logged.clone();
        Arc::new(move |_, m, meta| l.lock().unwrap().push((m.to_string(), meta.clone())))
    }

    fn import_deps(&self) -> ImportDeps {
        let mut d = ImportDeps::new(self.db.pg.clone(), self.store.clone(), self.model.clone(), &self.scratch.0.join("storage"), self.log());
        d.chunk_bytes = 400;
        d.every = Duration::from_millis(10);
        d.free_bytes = Some(Arc::new(|| 1e12));
        d
    }

    fn import_task(&self) -> Task {
        make_import(self.import_deps())
    }

    fn delete_task(&self) -> Task {
        let mut d = DeleteDeps::new(self.db.pg.clone(), self.store.clone(), self.log());
        d.every = Duration::from_millis(10);
        make_delete(d)
    }

    fn file(&self, name: &str, body: &str) -> PathBuf {
        let f = self.scratch.0.join(name);
        std::fs::write(&f, body).unwrap();
        f
    }

    /// Queues an import of a file as climbos_directory_import_local does (preview, the mapping guessed from its headers
    /// unless given). Returns (dataset id, job id).
    fn start(&self, path: &Path, name: &str, table: Option<&str>, mapping: Option<Value>) -> (String, String) {
        let mut pv = preview_source(path, table, Some(&self.store.duck)).unwrap();
        let headers: Vec<String> = pv["headers"].as_array().unwrap().iter().map(text).collect();
        if let Some(t) = table {
            pv["table"] = json!(t);
        }
        let q = QueueImport {
            me: self.admin.clone(),
            name: name.into(),
            what: path.file_name().unwrap().to_string_lossy().into_owned(),
            bytes: pv["bytes"].as_f64().unwrap_or(0.0),
            mapping: mapping.unwrap_or_else(|| guess_directory_mapping(&headers)),
            headers,
            keep_blocked: true,
            payload: file_payload(&path.to_string_lossy(), &pv),
            from_db: false,
            format: text(&pv["kind"]),
            ..Default::default()
        };
        self.db.pg.as_role(Role::ServiceRole, &json!({ "sub": self.admin }), |tx| queue_import(tx, &q)).unwrap()
    }

    fn job(&self, id: &str) -> Row {
        self.db.pg.query("select status, progress, result, error, payload, dataset_id::text as dataset_id from public.directory_jobs where id = $1", &[json!(id)]).unwrap().remove(0)
    }

    fn dataset(&self, id: &str) -> Row {
        self.db.pg.query("select * from public.directory_datasets where id = $1", &[json!(id)]).unwrap().into_iter().next().unwrap_or_default()
    }

    /// Rows of a DuckDB query; `$people` is the people, `$visible` the people as searches see them.
    fn q(&self, sql: &str) -> Vec<Row> {
        let c = self.model.connect().unwrap();
        c.rows(&sql.replace("$people", &self.store.people_sql()).replace("$visible", &self.store.visible_sql()), &[]).unwrap()
    }

    fn n(&self, sql: &str) -> i64 {
        self.q(sql)[0]["n"].as_i64().unwrap()
    }

    /// Runs `f` while watching the job's progress.
    fn watching<T>(&self, job: &str, f: impl FnOnce() -> T) -> (T, Vec<Value>) {
        let done = Arc::new(AtomicBool::new(false));
        let seen: Arc<Mutex<Vec<Value>>> = Arc::default();
        let h = {
            let (pg, done, seen, job) = (self.db.pg.clone(), done.clone(), seen.clone(), job.to_string());
            std::thread::spawn(move || {
                while !done.load(Ordering::SeqCst) {
                    if let Ok(r) = pg.value("select progress from public.directory_jobs where id = $1", &[json!(job)], "progress") {
                        seen.lock().unwrap().push(r);
                    }
                    std::thread::sleep(Duration::from_millis(2));
                }
            })
        };
        let out = f();
        done.store(true, Ordering::SeqCst);
        h.join().unwrap();
        let s = seen.lock().unwrap().clone();
        (out, s)
    }

    /// Quits mid-job once its progress passes `until`: the job pauses ("carries on").
    fn interrupt(&self, task: &Task, job: &str, until: impl Fn(&Value) -> bool + Send + 'static) -> Row {
        let c = ctx();
        let done = Arc::new(AtomicBool::new(false));
        let h = {
            let (pg, done, abort, job) = (self.db.pg.clone(), done.clone(), c.abort.clone(), job.to_string());
            std::thread::spawn(move || {
                while !done.load(Ordering::SeqCst) {
                    if let Ok(p) = pg.value("select progress from public.directory_jobs where id = $1", &[json!(job)], "progress") {
                        if until(&p) {
                            abort.store(true, Ordering::SeqCst);
                        }
                    }
                    std::thread::sleep(Duration::from_millis(1));
                }
            })
        };
        let r = task(&json!({ "directory_job_id": job }), &c);
        done.store(true, Ordering::SeqCst);
        h.join().unwrap();
        let e = r.expect_err("the job should have paused");
        assert!(e.contains("carries on"), "{e}");
        self.job(job)
    }
}

fn run(task: &Task, job: &str) -> Result<(), String> {
    task(&json!({ "directory_job_id": job }), &ctx())
}

fn chunk_at_least(n: u64) -> impl Fn(&Value) -> bool {
    move |p: &Value| p["checkpoint"]["chunk"].as_u64().unwrap_or(0) >= n
}

fn has_all(list: &Value, items: &[&str]) -> bool {
    let l: Vec<String> = list.as_array().map(|a| a.iter().map(text).collect()).unwrap_or_default();
    items.iter().all(|i| l.iter().any(|x| x == i))
}

const CSV1: &str = "Name,Email,Company,Website,Title,Phone,LinkedIn,City,State,Country
Jane Doe,jane@acme.com,Acme,acme.com,CEO,(512) 867-5309,,Austin,TX,US
Jane D.,JANE@acme.com,,,VP,,https://linkedin.com/in/janedoe,,,
Bob Smith,bob@shop.co.uk,Shop,,Owner,,,London,,United Kingdom
\"Multi
Line\",multi@beta.io,Beta,,\"Head of \"\"Growth\"\"\",,,Denver,CO,USA
Bad Email,not-an-email,,,,,,,,
No Key,,,,,,,,,
Sup Person,sup@spam.com,Spam,,,,,,,US
Temp Person,temp@mailinator.com,,,,,,,,US
Li Only,,Solo,,Founder,,https://www.linkedin.com/in/li-only,,,US";

fn csv1() -> String {
    let mut s = CSV1.to_string();
    for i in 0..30 {
        s.push_str(&format!("\nPerson {i},p{i}@corp{}.com,Corp {},,Engineer,,,Austin,TX,US", i % 3, i % 3));
    }
    s
}

/// Each field's provenance token, expanded from the sparse form (prov + src_tok).
fn eff() -> String {
    format!(
        "{{{}}} as prov",
        MERGE_FIELDS
            .iter()
            .map(|f| format!("'{f}': eff_tok(prov.{f}, src_tok, {})", if *f == "email_status" { "nullif(email_status, 'unverified')".to_string() } else { f.to_string() }))
            .collect::<Vec<_>>()
            .join(", ")
    )
}

// ------------------------------------------------------------------------------------------------ directory.test.ts

#[test]
fn importing_a_csv_on_this_computer() {
    let Some(k) = kit("import-csv") else { return };
    let task = k.import_task();

    // Reads, normalises, de-duplicates and rejects, reporting progress as it goes.
    let f = k.file("people.csv", &csv1());
    let (ds1, job_id) = k.start(&f, "Test people", None, None);
    let (out, seen) = k.watching(&job_id, || run(&task, &job_id));
    out.unwrap();
    let j = k.job(&job_id);
    assert_eq!(j["status"], "done", "{:?}", j["error"]);
    assert!(seen.iter().any(|p| p["stage"] == "Reading rows"));
    let re = Regex::new(r"^\d+ of ~\d+ rows · .* of .* · .*/s").unwrap();
    assert!(seen.iter().any(|p| re.is_match(p["detail"].as_str().unwrap_or(""))), "{:?}", seen.iter().map(|p| p["detail"].clone()).collect::<Vec<_>>());
    assert!(seen.iter().any(|p| p["percent"].as_f64().is_some_and(|x| x > 0.0 && x < 100.0)));
    let p = &j["progress"];
    assert!(has_all(&p["history"], &["Reading rows", "Removing duplicates", "Writing Parquet"]), "{}", p["history"]);
    for (k2, v) in [("percent", 100), ("rows_read", 39), ("invalid", 3), ("suppressed", 1), ("merged", 1), ("blocked", 1), ("inserted", 34)] {
        assert_eq!(p[k2], json!(v), "{k2}: {p}");
    }
    assert!(p.get("checkpoint").is_none());
    let ds = k.dataset(&ds1);
    assert_eq!(ds["status"], "ready");
    for (k2, v) in [("rows_read", 39), ("rows_imported", 34), ("rows_merged", 1), ("rows_invalid", 3), ("rows_suppressed", 1), ("rows_blocked", 1)] {
        assert_eq!(ds[k2], json!(v), "{k2}");
    }
    // What the clean-up did, for the summary (and the throwaway inbox refused).
    assert_eq!(p["cleaned"]["title"], 2);
    assert_eq!(p["cleaned"]["throwaway_email"], 1);
    assert_eq!(p["cleaned"]["phone_code"], 1);
    let tidy = Regex::new(r"^Clean-up: .*wrote out abbreviations in 2 job titles.*rejected 1 throwaway emails").unwrap();
    assert!(p["history"].as_array().unwrap().iter().any(|h| tidy.is_match(h.as_str().unwrap())), "{}", p["history"]);

    // Jane: one person, the first row's values kept, the second's LinkedIn filling the gap.
    let jane = &k.q("select full_name, title, linkedin_url, phone, country, dataset_ids from $people where email = 'jane@acme.com'")[0];
    assert_eq!(jane["full_name"], "Jane Doe");
    assert_eq!(jane["title"], "Chief Executive Officer");
    assert_eq!(jane["linkedin_url"], "https://www.linkedin.com/in/janedoe");
    assert_eq!(jane["phone"], "+15128675309");
    assert_eq!(jane["country"], "US");
    assert_eq!(jane["dataset_ids"], json!([ds1]));
    let bob = &k.q("select region_blocked, country from $people where email = 'bob@shop.co.uk'")[0];
    assert_eq!(bob["region_blocked"], true);
    assert_eq!(bob["country"], "GB");
    let multi = &k.q("select full_name, title from $people where email = 'multi@beta.io'")[0];
    assert_eq!(multi["full_name"], "Multi Line");
    assert_eq!(multi["title"], "Head of \"Growth\"");
    assert_eq!(k.n("select count(*) as n from $people where email = 'sup@spam.com'"), 0);
    let t = k.store.manifest().totals;
    assert_eq!((t.people, t.blocked, t.available), (34, 1, 33));

    // Rejects, with reasons; the suppressed row keeps nothing about the person.
    let rejects = std::fs::read_to_string(k.store.root.join("rejects").join(format!("{ds1}.csv"))).unwrap();
    for s in ["The email address isn't valid.", "No email address or LinkedIn profile.", "On the suppression list", "Throwaway email address"] {
        assert!(rejects.contains(s), "{s}: {rejects}");
    }
    assert!(!rejects.contains("Sup Person"));
    assert!(text(&p["note"]).contains("4 rejected rows"), "{}", p["note"]);
    // The work folder goes; the import was logged.
    assert!(!k.store.root.join("imports").join(&job_id).exists());
    assert!(k.logged.lock().unwrap().iter().any(|(m, meta)| m == "directory import done" && meta["inserted"] == 34));

    // Merges a second dataset into the people already there.
    let f2 = k.file("more.csv", "Email,Name,Title,Country\njane@acme.com,Jane Other,CTO,\nnew@acme.com,New Person,Analyst,US");
    let (ds2, job2) = k.start(&f2, "More people", None, None);
    run(&task, &job2).unwrap();
    let p2 = k.job(&job2)["progress"].clone();
    assert_eq!((p2["inserted"].clone(), p2["merged"].clone()), (json!(1), json!(1)), "{p2}");
    // Field rules: same trust, so the newer dataset's values win; what it doesn't have stays, and every field says
    // where it came from.
    let jane = &k.q(&format!("select title, full_name, phone, dataset_ids, id, {} from $people where email = 'jane@acme.com'", eff()))[0];
    assert_eq!(jane["title"], "Chief Technology Officer");
    assert_eq!(jane["full_name"], "Jane Other");
    assert_eq!(jane["phone"], "+15128675309");
    assert_eq!(jane["dataset_ids"], json!([ds1, ds2]));
    assert!(Regex::new(&format!(r"^ds:{ds2}\|\d+\|0\|1\|$")).unwrap().is_match(jane["prov"]["title"].as_str().unwrap()), "{}", jane["prov"]);
    assert!(jane["prov"]["phone"].as_str().unwrap().starts_with(&format!("ds:{ds1}|")));
    let fresh = &k.q("select id from $people where email = 'new@acme.com'")[0];
    assert!(fresh["id"].as_i64().unwrap() > 34);
    assert_eq!(k.store.manifest().totals.people, 35);
    // The source rows of each file are kept (not a very large file).
    assert!(k.model.source_files().iter().any(|f| f.contains(&format!("ds={ds2}"))));

    // Deletes a dataset: people only in it go, the rest stay.
    let r = k.db.pg.as_role(Role::ServiceRole, &json!({ "sub": k.admin }), |tx| queue_delete(tx, &ds2, "More people")).unwrap();
    assert_eq!(r["queued"], true);
    let del = text(&r["job_id"]);
    // One delete per dataset at a time.
    assert!(k.db.pg.as_role(Role::ServiceRole, &json!({ "sub": k.admin }), |tx| queue_delete(tx, &ds2, "More people")).is_err());
    run(&k.delete_task(), &del).unwrap();
    let dp = k.job(&del)["progress"].clone();
    assert_eq!((dp["people_removed"].clone(), dp["people_kept"].clone(), dp["stage"].clone()), (json!(1), json!(1), json!("Done")), "{dp}");
    assert_eq!(k.n("select count(*) as n from $people where email = 'new@acme.com'"), 0);
    assert_eq!(k.store.manifest().totals.people, 34);
    let jane = &k.q("select dataset_ids from $people where email = 'jane@acme.com'")[0];
    assert_eq!(jane["dataset_ids"], json!([ds1]));
}

#[test]
fn resumes_from_its_checkpoint_after_climbos_closes() {
    let Some(k) = kit("import-resume") else { return };
    let task = k.import_task();
    let mut body = "email,name".to_string();
    for i in 0..400 {
        body.push_str(&format!("\nr{i}@resume.com,Resume {i}"));
    }
    let f = k.file("big.csv", &body);
    let (ds, job) = k.start(&f, "Resume test", None, None);
    let paused = k.interrupt(&task, &job, chunk_at_least(3));
    assert_eq!(paused["status"], "queued");
    let p = &paused["progress"];
    assert_eq!(p["stage"], "Paused");
    assert!(text(&p["detail"]).starts_with("climbOS closed. It carries on from"));
    assert_eq!(p["checkpoint"]["phase"], "read");
    assert!(p["checkpoint"]["chunk"].as_u64().unwrap() >= 3);
    assert!(p["rows_read"].as_u64().unwrap() < 400);

    run(&task, &job).unwrap();
    let done = k.job(&job);
    assert_eq!(done["status"], "done");
    assert_eq!((done["progress"]["rows_read"].clone(), done["progress"]["inserted"].clone(), done["progress"]["merged"].clone()), (json!(400), json!(400), json!(0)));
    let c = &k.q(&format!("select count(*) as n, count(distinct email) as d from $people where list_contains(dataset_ids, '{ds}')"))[0];
    assert_eq!((c["n"].clone(), c["d"].clone()), (json!(400), json!(400)));
    assert!(!k.store.root.join("imports").join(&job).exists());
}

#[test]
fn imports_sql_dumps_and_sqlite_files() {
    let Some(k) = kit("import-sql") else { return };
    let task = k.import_task();
    let f = k.file(
        "dump.sql",
        "-- PostgreSQL database dump\nCREATE TABLE public.leads (id integer, email text, full_name text, country text);\nCREATE TABLE public.other (x int);\nCOPY public.leads (id, email, full_name, country) FROM stdin;\n1\tdump1@sql.com\tDump One\tUS\n2\tdump2@sql.com\tDump\\tTwo\tCA\n\\.\nDROP TABLE public.leads;\n",
    );
    let pv = preview_source(&f, None, Some(&k.store.duck)).unwrap();
    assert_eq!(pv["kind"], "sql");
    assert_eq!(pv["tables"].as_array().unwrap().iter().map(|t| text(&t["name"])).collect::<Vec<_>>(), ["public.leads", "public.other"]);
    let (_, job) = k.start(&f, "Dump", Some("public.leads"), None);
    run(&task, &job).unwrap();
    assert_eq!(k.job(&job)["status"], "done", "{:?}", k.job(&job)["error"]);
    let got = k.q("select email, full_name, country from $people where email like 'dump%' order by email");
    assert_eq!(json!(got), json!([{ "email": "dump1@sql.com", "full_name": "Dump One", "country": "US" }, { "email": "dump2@sql.com", "full_name": "Dump Two", "country": "CA" }]));

    // SQLite, written with the Mac's own sqlite3 (skipped where there is none).
    let lite = k.scratch.0.join("leads.sqlite");
    let made = std::process::Command::new("/usr/bin/sqlite3")
        .arg(&lite)
        .arg("create table people (email text, name text, title text); insert into people values ('lite1@db.com', 'Lite One', 'CEO'), ('lite2@db.com', 'Lite Two', null);")
        .status()
        .is_ok_and(|s| s.success());
    if made {
        let pv = preview_source(&lite, None, Some(&k.store.duck)).unwrap();
        assert_eq!((pv["kind"].clone(), pv["table"].clone(), pv["headers"].clone()), (json!("sqlite"), json!("people"), json!(["email", "name", "title"])));
        let (_, job) = k.start(&lite, "SQLite", Some("people"), None);
        run(&task, &job).unwrap();
        assert_eq!(k.job(&job)["status"], "done");
        let got = k.q("select email, full_name, title from $people where email like 'lite%' order by email");
        assert_eq!(json!(got), json!([{ "email": "lite1@db.com", "full_name": "Lite One", "title": "Chief Executive Officer" }, { "email": "lite2@db.com", "full_name": "Lite Two", "title": null }]));
    }
}

// ------------------------------------------------------------------------------------------------ sources-e2e.test.ts (files)

/// Quits mid-import, checks it paused with part of the rows, then lets it finish.
fn quit_and_resume(k: &Kit, task: &Task, job: &str, total: u64) -> (Row, Vec<Value>) {
    let paused = k.interrupt(task, job, chunk_at_least(2));
    assert_eq!(paused["status"], "queued");
    assert_eq!(paused["progress"]["stage"], "Paused");
    assert_eq!(paused["progress"]["checkpoint"]["phase"], "read");
    assert!(paused["progress"]["rows_read"].as_u64().unwrap() < total);
    let (out, seen) = k.watching(job, || run(task, job));
    out.unwrap();
    let done = k.job(job);
    assert!(done["error"].is_null(), "{}", done["error"]);
    assert_eq!(done["status"], "done");
    (done, seen)
}

#[test]
fn imports_excel_json_and_parquet_files_and_resumes() {
    use climbos_directory::local::xlsx_write::{utc_ms, write_xlsx, XCell, XSheet};
    let Some(k) = kit("import-formats") else { return };
    let task = k.import_task();
    const N: u64 = 300;

    // Excel: a sheet (dates, empty cells, other sheets ignored), resumed after quitting mid-sheet.
    let f = k.scratch.0.join("people.xlsx");
    let mut rows = vec![Some(vec!["Name".into(), "Email".into(), "Company".into(), "Joined".into(), "Score".into()])];
    for i in 0..N {
        rows.push(Some(vec![
            XCell::Text(format!("XL Person {i}")),
            XCell::Text(format!("xl{i}@sheet.io")),
            if i % 3 != 0 { XCell::Text(format!("Firm {}", i % 5)) } else { XCell::Empty },
            XCell::Date(utc_ms(2024, 1, 1 + i as i64, 0, 0, 0)),
            if i % 4 != 0 { XCell::Number(i as f64) } else { XCell::Empty },
        ]));
    }
    write_xlsx(&f, &[XSheet { name: "Readme".into(), rows: vec![Some(vec!["About this file".into()])] }, XSheet { name: "People".into(), rows }]).unwrap();
    let pv = preview_source(&f, None, Some(&k.store.duck)).unwrap();
    assert_eq!(pv["kind"], "xlsx");
    assert_eq!(pv["table"], "People");
    let (ds, job) = k.start(&f, "Excel people", Some("People"), None);
    let (done, seen) = quit_and_resume(&k, &task, &job, N);
    assert_eq!((done["progress"]["rows_read"].clone(), done["progress"]["inserted"].clone(), done["progress"]["merged"].clone()), (json!(N), json!(N), json!(0)));
    let re = Regex::new(r"rows · .* of .*").unwrap();
    assert!(seen.iter().any(|p| re.is_match(p["detail"].as_str().unwrap_or(""))));
    let got = &k.q(&format!("select count(*) as n, count(distinct email) as d from $people where list_contains(dataset_ids, '{ds}')"))[0];
    assert_eq!((got["n"].clone(), got["d"].clone()), (json!(N), json!(N)));
    let p = &k.q("select full_name, company_name, extra from $people where email = 'xl4@sheet.io'")[0];
    assert_eq!((p["full_name"].clone(), p["company_name"].clone()), (json!("XL Person 4"), json!("Firm 4")));
    assert_eq!(serde_json::from_str::<Value>(p["extra"].as_str().unwrap()).unwrap(), json!({ "Joined": "2024-01-05" }));

    // NDJSON with nested fields mapped, unreadable lines rejected, resumed.
    let mut lines = vec![];
    for i in 0..N {
        lines.push(json!({ "contact": { "email": format!("nd{i}@json.io"), "name": { "first": format!("First{i}"), "last": format!("Last{i}") } }, "org": { "name": format!("Org {}", i % 4) }, "tags": ["a", i] }).to_string());
        if i % 100 == 50 {
            lines.push("{broken json".into());
        }
    }
    let f = k.file("people.ndjson", &lines.join("\n"));
    let pv = preview_source(&f, None, Some(&k.store.duck)).unwrap();
    assert_eq!(pv["kind"], "json");
    assert_eq!(pv["headers"], json!(["contact.email", "contact.name.first", "contact.name.last", "org.name", "tags"]));
    let (ds, job) = k.start(&f, "NDJSON", None, Some(json!({ "0": "email", "1": "first_name", "2": "last_name", "3": "company", "4": "extra" })));
    let (done, _) = quit_and_resume(&k, &task, &job, N + 3);
    assert_eq!((done["progress"]["rows_read"].clone(), done["progress"]["inserted"].clone(), done["progress"]["invalid"].clone()), (json!(N + 3), json!(N), json!(3)));
    let p = &k.q("select first_name, last_name, company_name, extra from $people where email = 'nd7@json.io'")[0];
    assert_eq!((p["first_name"].clone(), p["last_name"].clone(), p["company_name"].clone()), (json!("First7"), json!("Last7"), json!("Org 3")));
    assert_eq!(serde_json::from_str::<Value>(p["extra"].as_str().unwrap()).unwrap(), json!({ "tags": "[\"a\",7]" }));
    let rejects = std::fs::read_to_string(k.store.root.join("rejects").join(format!("{ds}.csv"))).unwrap();
    assert!(Regex::new(r"not valid JSON.*\{broken json").unwrap().is_match(&rejects), "{rejects}");

    // A pretty-printed JSON array.
    let f = k.file(
        "people.json",
        "[\n  {\"email\": \"a@x.com\", \"name\": {\"first\": \"Ann\"}, \"tags\": [\"x\"]},\n  {\"email\": \"b@x.com\", \"note\": \"comma, and } brace\"},\n  {\"email\": \"c@x.com\",\n   \"name\": {\"first\": \"Cy\"}}\n]\n",
    );
    let (_, job) = k.start(&f, "JSON array", None, Some(json!({ "0": "email", "1": "first_name", "2": "extra", "3": "extra" })));
    run(&task, &job).unwrap();
    let p = k.job(&job)["progress"].clone();
    assert_eq!((p["rows_read"].clone(), p["inserted"].clone()), (json!(3), json!(3)), "{p}");

    // Parquet by row groups, structs flattened, resumed.
    let f = k.scratch.0.join("people.parquet");
    k.model
        .connect()
        .unwrap()
        .run(&format!(
            "copy (select 'pq' || i || '@parquet.io' as email, {{'full': 'PQ Person ' || i, 'title': 'CTO'}} as person, i as n from range({N}) t(i)) to '{}' (format parquet, row_group_size 40)",
            f.to_string_lossy()
        ))
        .unwrap();
    let pv = preview_source(&f, None, Some(&k.store.duck)).unwrap();
    assert_eq!((pv["kind"].clone(), pv["headers"].clone(), pv["rows"].clone()), (json!("parquet"), json!(["email", "person.full", "person.title", "n"]), json!(N)));
    let (_, job) = k.start(&f, "Parquet", None, Some(json!({ "0": "email", "1": "full_name", "2": "title", "3": "ignore" })));
    let (done, _) = quit_and_resume(&k, &task, &job, N);
    assert_eq!((done["progress"]["rows_read"].clone(), done["progress"]["inserted"].clone()), (json!(N), json!(N)));
    assert_eq!(json!(k.q("select full_name, title from $people where email = 'pq9@parquet.io'")), json!([{ "full_name": "PQ Person 9", "title": "Chief Technology Officer" }]));
}

// ------------------------------------------------------------------------------------------------ failures and retries

#[test]
fn failed_imports_clean_up_and_huge_files_keep_no_source_rows() {
    let Some(k) = kit("import-fail") else { return };
    // Not enough disk space before the first chunk: fails for good, says so, the dataset failed.
    let mut d = k.import_deps();
    d.free_bytes = Some(Arc::new(|| 1e6));
    let f = k.file("a.csv", "email,name\na@full.io,A");
    let (ds, job) = k.start(&f, "Full disk", None, None);
    run(&make_import(d), &job).unwrap();
    let j = k.job(&job);
    assert_eq!(j["status"], "failed");
    // Said at which step, as duckdb.rs's plain errors are.
    assert!(text(&j["error"]).starts_with("Checking free disk space: Not enough disk space: 1 MB is free, and climbOS always leaves"), "{}", j["error"]);
    assert_eq!(j["progress"]["stage"], "Failed");
    assert_eq!(k.dataset(&ds)["status"], "failed");
    assert!(!k.store.root.join("imports").join(&job).exists());

    // Retry: queued again with fresh attempts, the dataset importing; then it runs and finishes.
    k.db.pg.as_role(Role::ServiceRole, &json!({ "sub": k.admin }), |tx| retry_job(tx, &job, "directory_import", Some(&ds), &k.admin)).unwrap();
    let j = k.job(&job);
    assert_eq!((j["status"].clone(), j["progress"]["stage"].clone(), j["progress"]["detail"].clone()), (json!("queued"), json!("Waiting to start"), json!("Retrying")));
    assert_eq!(k.dataset(&ds)["status"], "importing");
    run(&k.import_task(), &job).unwrap();
    assert_eq!(k.job(&job)["status"], "done");

    // A file that's gone: fails for good with the path.
    let (_, job2) = k.start(&f, "Gone", None, None);
    std::fs::remove_file(&f).unwrap();
    run(&k.import_task(), &job2).unwrap();
    assert!(text(&k.job(&job2)["error"]).starts_with("The file isn't there any more: "));

    // An empty file.
    let f = k.file("empty.csv", "email,name\n");
    let (_, job3) = k.start(&f, "Empty", None, None);
    run(&k.import_task(), &job3).unwrap();
    assert_eq!(k.job(&job3)["error"], "The file has no rows under its header.");

    // A very large file (by the test's thresholds) keeps no source rows, and says so.
    let mut d = k.import_deps();
    d.huge = Some((2, 1e12));
    let f = k.file("huge.csv", "email,name\nh1@huge.io,H1\nh2@huge.io,H2\nh3@huge.io,H3");
    let (ds, job4) = k.start(&f, "Huge", None, None);
    run(&make_import(d), &job4).unwrap();
    let j = k.job(&job4);
    assert_eq!(j["status"], "done");
    assert!(j["progress"]["history"].as_array().unwrap().iter().any(|h| text(h).starts_with("Source rows not kept (very large file: 3 rows")));
    assert!(k.model.not_kept_datasets().contains(&ds));
    assert!(!k.model.source_files().iter().any(|f| f.contains(&format!("ds={ds}"))));

    // A job that isn't there, or isn't an import, is left alone.
    run(&k.import_task(), "00000000-0000-0000-0000-000000000000").unwrap();
    run(&k.import_task(), "not a uuid").unwrap();
}

#[test]
fn queues_the_ai_clean_up_after_an_import_once() {
    let Some(k) = kit("import-aiclean") else { return };
    let f = k.file("a.csv", "email,name\na@ai.io,A");
    let (ds, job) = k.start(&f, "AI", None, None);
    let mut d = k.import_deps();
    let pg = k.db.pg.clone();
    d.on_done = Some(Arc::new(move |ds: &str, _: &str| queue_ai_clean(&pg, Some(ds), "run", None, true).map(|_| ()).map_err(|e| e.message)));
    run(&make_import(d), &job).unwrap();
    let rows = k.db.pg.query("select id::text as id, payload, progress, dataset_id::text as ds from public.directory_jobs where kind = 'directory_ai_clean'", &[]).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0]["payload"].clone(), rows[0]["ds"].clone(), rows[0]["progress"]["detail"].clone()), (json!({ "mode": "run" }), json!(ds), json!("Waiting for the import to finish")));
    // A run already waiting for the dataset is reused; an apply waits while anything is queued.
    assert_eq!(queue_ai_clean(&k.db.pg, Some(&ds), "run", None, false).unwrap(), Some(text(&rows[0]["id"])));
    assert_eq!(queue_ai_clean(&k.db.pg, None, "apply", None, false).unwrap(), None);
}

// ------------------------------------------------------------------------------------------------ delete-job.test.ts

fn import_csv(k: &Kit, name: &str, lines: &[String]) -> String {
    let f = k.file(&format!("{name}.csv"), &format!("email,name\n{}", lines.join("\n")));
    let (ds, job) = k.start(&f, name, None, None);
    run(&k.import_task(), &job).unwrap();
    assert_eq!(k.job(&job)["status"], "done");
    ds
}

fn versions(k: &Kit) -> Vec<String> {
    let mut v = list_dir(&k.store.root.join("people"));
    v.sort();
    v
}

fn delete_job(k: &Kit, ds: &str, name: &str) -> String {
    text(&k.db.pg.as_role(Role::ServiceRole, &json!({ "sub": k.admin }), |tx| queue_delete(tx, ds, name)).unwrap()["job_id"])
}

/// Holds the Directory's lock on another thread until released (another change running).
fn hold_lock(store: &Arc<DirectoryStore>) -> (std::sync::mpsc::Sender<()>, std::thread::JoinHandle<()>) {
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let (held_tx, held_rx) = std::sync::mpsc::channel::<()>();
    let s = store.clone();
    let h = std::thread::spawn(move || {
        s.with_lock(|| {
            let _ = held_tx.send(());
            let _ = rx.recv();
        })
    });
    held_rx.recv().unwrap();
    (tx, h)
}

fn wait_for(what: &str, f: impl Fn() -> bool) {
    let t0 = std::time::Instant::now();
    while !f() {
        assert!(t0.elapsed() < Duration::from_secs(30), "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn deleting_a_dataset() {
    let Some(k) = kit("delete") else { return };
    // A: 200 people, 50 of them also in B.
    let a = import_csv(&k, "Dataset A", &(0..200).map(|i| format!("a{i}@del.io,A {i}")).collect::<Vec<_>>());
    let b = import_csv(&k, "Dataset B", &(0..50).map(|i| format!("a{i}@del.io,B {i}")).collect::<Vec<_>>());
    let task = k.delete_task();

    // Queued, not run in the request.
    let job = delete_job(&k, &a, "Dataset A");
    let j = k.job(&job);
    assert_eq!((j["status"].clone(), j["dataset_id"].clone(), j["payload"].clone()), (json!("queued"), json!(a), json!({ "dataset_id": a, "dataset_name": "Dataset A" })));
    assert_eq!(j["progress"]["stage"], "Waiting to start");
    assert_eq!(k.store.manifest().totals.people, 200);

    // Pauses when climbOS quits mid-rewrite (here: while it waits for the lock), leaving the directory as it was.
    let before = versions(&k);
    let (release, h) = hold_lock(&k.store);
    let c = ctx();
    let runner = {
        let (task, c, job) = (task.clone(), c.clone(), job.clone());
        std::thread::spawn(move || task(&json!({ "directory_job_id": job }), &c))
    };
    wait_for("the count", || k.job(&job)["progress"]["checkpoint"]["phase"] == "write");
    c.abort.store(true, Ordering::SeqCst);
    release.send(()).unwrap();
    h.join().unwrap();
    let e = runner.join().unwrap().unwrap_err();
    assert!(e.contains("carries on"), "{e}");
    let j = k.job(&job);
    assert_eq!(j["status"], "queued");
    let p = &j["progress"];
    assert_eq!((p["stage"].clone(), p["people_removed"].clone(), p["people_kept"].clone(), p["checkpoint"]["phase"].clone()), (json!("Paused"), json!(150), json!(50), json!("write")));
    assert_eq!(versions(&k), before);
    assert_eq!(k.store.manifest().totals.people, 200);

    // Carries on at the next launch with a live bar, then removes the dataset.
    let (out, seen) = k.watching(&job, || run(&task, &job));
    out.unwrap();
    let j = k.job(&job);
    assert!(j["error"].is_null());
    assert_eq!(j["status"], "done");
    assert!(j["dataset_id"].is_null());
    let r = &j["result"];
    assert_eq!((r["people_removed"].clone(), r["people_kept"].clone(), r["stage"].clone(), r["percent"].clone()), (json!(150), json!(50), json!("Done"), json!(100)));
    assert!(seen.iter().any(|p| p["stage"] == "Writing Parquet"));
    assert!(seen.iter().any(|p| p["percent"].as_f64().is_some_and(|x| x > 0.0 && x < 100.0)));
    assert!(has_all(&r["history"], &["Counting people", "Writing Parquet", "Finishing"]), "{}", r["history"]);
    // People only in A are gone; people also in B stay, with B alone in their provenance.
    assert_eq!(k.store.manifest().totals.people, 50);
    assert_eq!(k.n(&format!("select count(*) as n from $people where list_contains(dataset_ids, '{a}')")), 0);
    assert_eq!(k.n(&format!("select count(*) as n from $people where dataset_ids = ['{b}']")), 50);
    assert!(k.dataset(&a).is_empty());
    assert!(!k.store.root.join("rejects").join(format!("{a}.csv")).exists());
    let audit = k.db.pg.query("select action, actor_id::text as actor from public.audit_log where target_id = $1 order by created_at", &[json!(a)]).unwrap();
    let actions: Vec<String> = audit.iter().map(|r| text(&r["action"])).collect();
    assert!(actions.contains(&"admin.directory_dataset_delete_started".into()) && actions.contains(&"admin.directory_dataset_deleted".into()), "{actions:?}");
    assert!(audit.iter().all(|r| r["actor"] == json!(k.admin)), "{audit:?}");
    assert_eq!(versions(&k).len(), 1);

    // Can be stopped by staff, keeping the dataset and the directory as they were.
    let job = delete_job(&k, &b, "Dataset B");
    let (release, h) = hold_lock(&k.store);
    let runner = {
        let (task, job) = (task.clone(), job.clone());
        std::thread::spawn(move || run(&task, &job))
    };
    wait_for("the count", || k.job(&job)["progress"]["checkpoint"]["phase"] == "write");
    k.db.pg.as_role(Role::Authenticated, &json!({ "sub": k.admin }), |tx| tx.query("select public.admin_directory_stop_job($1::uuid)", &[json!(job)])).unwrap();
    release.send(()).unwrap();
    h.join().unwrap();
    runner.join().unwrap().unwrap();
    let j = k.job(&job);
    assert_eq!((j["status"].clone(), j["error"].clone()), (json!("failed"), json!("Stopped by staff.")));
    assert!(!k.dataset(&b).is_empty());
    assert_eq!(k.store.manifest().totals.people, 50);
    assert_eq!(versions(&k).len(), 1);

    // Deleting the last dataset leaves an empty directory.
    let job = delete_job(&k, &b, "Dataset B");
    run(&task, &job).unwrap();
    let r = k.job(&job)["result"].clone();
    assert_eq!((r["people_removed"].clone(), r["people_kept"].clone()), (json!(50), json!(0)));
    let m = k.store.manifest();
    assert_eq!((m.people, m.totals.people), (None, 0));
    assert!(versions(&k).is_empty());
    assert_eq!(k.n("select count(*) as n from $people"), 0);
}

// ------------------------------------------------------------------------------------------------ lanes.test.ts

fn lane_of(k: &Kit, kind: &str, dataset: Option<&str>, payload: Value) -> String {
    let id = text(
        &k.db
            .pg
            .value("insert into public.directory_jobs (kind, dataset_id, payload, status) values ($1, $2, $3::jsonb, 'queued') returning id::text as id", &[json!(kind), json!(dataset), json!(payload.to_string())], "id")
            .unwrap(),
    );
    let q = text(&k.db.pg.value("select public.directory_job_queue($1) as q", &[json!(id)], "q").unwrap());
    k.db.pg.execute("delete from public.directory_jobs where id = $1", &[json!(id)]).unwrap();
    q
}

#[test]
fn lanes_put_quick_jobs_beside_long_ones() {
    let Some(k) = kit("lanes") else { return };
    let a = import_csv(&k, "Lane A", &(0..200).map(|i| format!("a{i}@lane.io,A {i}")).collect::<Vec<_>>());
    let b = import_csv(&k, "Lane B", &(0..50).map(|i| format!("a{i}@lane.io,B {i}")).collect::<Vec<_>>());
    let pg = &k.db.pg;
    // The test reads and changes the runner's table as the app's role.
    pg.exec_schema("grant all on graphile_worker.local_jobs to service_role; grant execute on all functions in schema graphile_worker to service_role").unwrap();
    pg.execute("delete from graphile_worker.local_jobs", &[]).unwrap();

    // Quick bookkeeping on the light lane, long work on the one-at-a-time lane.
    for kind in ["data_clear_temp", "data_empty_trash", "data_retention"] {
        assert_eq!(lane_of(&k, kind, None, json!({})), LIGHT_QUEUE, "{kind}");
    }
    for kind in ["directory_import", "directory_ai_clean", "directory_rebuild", "directory_enrich", "directory_bulk_decide", "directory_unmerge", "directory_promote_extras", "directory_company_import"] {
        assert_eq!(lane_of(&k, kind, (kind == "directory_import").then_some(a.as_str()), json!({})), HEAVY_QUEUE, "{kind}");
    }
    for kind in ["data_reimport", "data_reclean", "data_trash", "data_restore", "data_backup", "data_backup_restore", "data_backup_test", "data_compact", "data_licence_remove"] {
        assert_eq!(lane_of(&k, kind, None, json!({})), HEAVY_QUEUE, "{kind}");
    }

    // Deletes: small ready datasets are light; big ones, unfinished ones and busy ones stay in order.
    assert_eq!(lane_of(&k, "directory_delete", Some(&a), json!({})), LIGHT_QUEUE);
    assert_eq!(lane_of(&k, "directory_delete", None, json!({})), HEAVY_QUEUE);
    pg.execute("update public.directory_datasets set rows_imported = $2 where id = $1", &[json!(a), json!(LIGHT_DELETE_MAX_PEOPLE + 1)]).unwrap();
    assert_eq!(lane_of(&k, "directory_delete", Some(&a), json!({})), HEAVY_QUEUE);
    pg.execute("update public.directory_datasets set rows_imported = 200 where id = $1", &[json!(a)]).unwrap();
    pg.execute("update public.directory_datasets set status = 'failed' where id = $1", &[json!(a)]).unwrap();
    assert_eq!(lane_of(&k, "directory_delete", Some(&a), json!({})), HEAVY_QUEUE);
    pg.execute("update public.directory_datasets set status = 'ready' where id = $1", &[json!(a)]).unwrap();
    let other = text(&pg.value("insert into public.directory_jobs (kind, dataset_id, status) values ('directory_ai_clean', $1, 'queued') returning id::text as id", &[json!(a)], "id").unwrap());
    assert_eq!(lane_of(&k, "directory_delete", Some(&a), json!({})), HEAVY_QUEUE);
    pg.execute("delete from public.directory_jobs where id = $1", &[json!(other)]).unwrap();

    // Exports: light when they can hold only a few people.
    assert_eq!(lane_of(&k, "data_export", None, json!({ "filters": { "dataset_id": a } })), LIGHT_QUEUE);
    assert_eq!(lane_of(&k, "data_export", None, json!({ "filters": {} })), LIGHT_QUEUE);
    pg.execute("update public.directory_datasets set rows_imported = $2 where id = $1", &[json!(b), json!(LIGHT_DELETE_MAX_PEOPLE)]).unwrap();
    assert_eq!(lane_of(&k, "data_export", None, json!({ "filters": {} })), HEAVY_QUEUE);
    assert_eq!(lane_of(&k, "data_export", None, json!({ "filters": { "dataset_id": a } })), LIGHT_QUEUE);
    assert_eq!(lane_of(&k, "data_export", None, json!({ "filters": { "dataset_id": "not-a-uuid" } })), HEAVY_QUEUE);
    pg.execute("update public.directory_datasets set rows_imported = 50 where id = $1", &[json!(b)]).unwrap();

    // Dispatch queues each job on its lane, and jobs waiting from before move over at launch.
    let job = delete_job(&k, &a, "Lane A");
    let q = pg.query("select queue_name from graphile_worker.local_jobs where payload ->> 'directory_job_id' = $1", &[json!(job)]).unwrap();
    assert_eq!(json!(q), json!([{ "queue_name": LIGHT_QUEUE }]));
    pg.execute("update graphile_worker.local_jobs set queue_name = $1", &[json!(HEAVY_QUEUE)]).unwrap();
    let started = text(&pg.value("insert into public.directory_jobs (kind, status) values ('data_clear_temp', 'running') returning id::text as id", &[], "id").unwrap());
    pg.query("select graphile_worker.add_job('data_clear_temp', json_build_object('directory_job_id', $1::text), 'directory')", &[json!(started)]).unwrap();
    pg.execute("update graphile_worker.local_jobs set locked_at = now() where payload ->> 'directory_job_id' = $1", &[json!(started)]).unwrap();
    let long = text(&pg.value("insert into public.directory_jobs (kind) values ('directory_rebuild') returning id::text as id", &[], "id").unwrap());
    pg.query("select public.dispatch_directory_job($1)", &[json!(long)]).unwrap();
    k.logged.lock().unwrap().clear();
    assert_eq!(reroute_light_jobs(pg, &k.log()).unwrap(), 1);
    assert!(k.logged.lock().unwrap()[0].0.contains("moved to the light lane"));
    let all = pg.query("select payload ->> 'directory_job_id' as id, queue_name from graphile_worker.local_jobs", &[]).unwrap();
    let by: std::collections::HashMap<String, String> = all.iter().map(|r| (text(&r["id"]), text(&r["queue_name"]))).collect();
    assert_eq!(by[&job], LIGHT_QUEUE);
    assert_eq!(by[&started], HEAVY_QUEUE);
    assert_eq!(by[&long], HEAVY_QUEUE);
    pg.execute("delete from graphile_worker.local_jobs", &[]).unwrap();
    pg.execute("delete from public.directory_jobs where id = any(array[$1, $2]::uuid[])", &[json!(started), json!(long)]).unwrap();

    // A light job logs what it runs beside.
    let running = text(&pg.value("insert into public.directory_jobs (kind, status, started_at) values ('directory_rebuild', 'running', now()) returning id::text as id", &[], "id").unwrap());
    let ran = Arc::new(AtomicBool::new(false));
    let r2 = ran.clone();
    let inner: Task = Arc::new(move |_: &Value, _: &JobCtx| {
        r2.store(true, Ordering::SeqCst);
        Ok(())
    });
    k.logged.lock().unwrap().clear();
    let t = lane_logged("directory_delete", inner, pg.clone(), k.log());
    let mut c = ctx();
    c.queue_name = Some(LIGHT_QUEUE.into());
    t(&json!({ "directory_job_id": job }), &c).unwrap();
    assert!(ran.load(Ordering::SeqCst));
    let l = k.logged.lock().unwrap().clone();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].0, "light job started beside a long one");
    assert_eq!(l[0].1["beside"], json!([format!("directory_rebuild {running}")]));
    // On the long lane: nothing to say.
    k.logged.lock().unwrap().clear();
    c.queue_name = Some(HEAVY_QUEUE.into());
    t(&json!({ "directory_job_id": job }), &c).unwrap();
    assert!(k.logged.lock().unwrap().is_empty());

    // A light delete waits for disk space while another job runs, saying so, and carries on when there's room.
    let room = Arc::new(AtomicBool::new(false));
    let mut d = DeleteDeps::new(pg.clone(), k.store.clone(), k.log());
    d.every = Duration::from_millis(10);
    d.room_check = Duration::from_millis(20);
    let r3 = room.clone();
    d.free_bytes = Some(Arc::new(move |_: &Path| if r3.load(Ordering::SeqCst) { 1e15 } else { 0.0 }));
    let light = make_delete(d);
    let runner = {
        let (light, job) = (light.clone(), job.clone());
        let mut c = ctx();
        c.queue_name = Some(LIGHT_QUEUE.into());
        std::thread::spawn(move || light(&json!({ "directory_job_id": job }), &c))
    };
    wait_for("the wait for disk space", || text(&k.job(&job)["progress"]["detail"]).starts_with("Waiting for disk space"));
    room.store(true, Ordering::SeqCst);
    runner.join().unwrap().unwrap();
    assert_eq!(k.job(&job)["status"], "done");
    assert_eq!(k.store.manifest().totals.people, 50);

    // With no other job running it doesn't wait (DuckDB's watchdog keeps the floor, as before).
    pg.execute("update public.directory_jobs set status = 'done' where id = $1", &[json!(running)]).unwrap();
    let job = delete_job(&k, &b, "Lane B");
    let mut d = DeleteDeps::new(pg.clone(), k.store.clone(), k.log());
    d.free_bytes = Some(Arc::new(|_: &Path| 0.0));
    d.every = Duration::from_millis(10);
    let mut c = ctx();
    c.queue_name = Some(LIGHT_QUEUE.into());
    make_delete(d)(&json!({ "directory_job_id": job }), &c).unwrap();
    assert_eq!(k.job(&job)["status"], "done");
}

#[test]
fn a_small_delete_beside_an_import_waits_for_the_lock_then_both_finish() {
    let Some(k) = kit("lanes-both") else { return };
    let a = import_csv(&k, "Both A", &(0..60).map(|i| format!("b{i}@both.io,B {i}")).collect::<Vec<_>>());
    // A long import and a small delete at the same time, each on its own thread like the two lanes.
    let mut body = "email,name".to_string();
    for i in 0..300 {
        body.push_str(&format!("\nn{i}@both.io,N {i}"));
    }
    let f = k.file("long.csv", &body);
    let (ds, imp) = k.start(&f, "Long", None, None);
    let del = delete_job(&k, &a, "Both A");
    let (task, dtask) = (k.import_task(), k.delete_task());
    let t1 = {
        let (task, imp) = (task.clone(), imp.clone());
        std::thread::spawn(move || run(&task, &imp))
    };
    let t2 = {
        let (dtask, del) = (dtask.clone(), del.clone());
        let mut c = ctx();
        c.queue_name = Some(LIGHT_QUEUE.into());
        std::thread::spawn(move || dtask(&json!({ "directory_job_id": del }), &c))
    };
    t1.join().unwrap().unwrap();
    t2.join().unwrap().unwrap();
    assert_eq!(k.job(&imp)["status"], "done");
    assert_eq!(k.job(&del)["status"], "done");
    assert_eq!(k.store.manifest().totals.people, 300);
    assert_eq!(k.n(&format!("select count(*) as n from $people where list_contains(dataset_ids, '{ds}')")), 300);
    assert_eq!(k.n(&format!("select count(*) as n from $people where list_contains(dataset_ids, '{a}')")), 0);
}

// ------------------------------------------------------------------------------------------------ job-kinds.test.ts

#[test]
fn directory_jobs_kinds_across_launches() {
    let Some(db) = TestDb::start() else { return };
    let launch = || {
        db.pg.exec_schema(&local_directory_sql()).unwrap();
        db.pg.exec_schema(&lanes_sql()).unwrap();
    };
    launch();
    let insert = |kind: &str| db.pg.execute("insert into public.directory_jobs (kind, status) values ($1, 'done')", &[json!(kind)]);
    for kind in ["data_retention", "data_backup", "directory_rebuild"] {
        insert(kind).unwrap();
    }
    // The next launches.
    launch();
    launch();
    let kinds: Vec<String> = db.pg.query("select kind from public.directory_jobs order by kind", &[]).unwrap().iter().map(|r| text(&r["kind"])).collect();
    assert_eq!(kinds, ["data_backup", "data_retention", "directory_rebuild"]);
    // Still refuses kinds nobody runs.
    for kind in ["worker_anything", "data_"] {
        let e = insert(kind).unwrap_err();
        assert!(e.message.contains("directory_jobs_kind_check"), "{}", e.message);
    }
}

// ------------------------------------------------------------------------------------------------ company-import.test.ts

/// Writes `data` as a gzip file with stored (uncompressed) deflate blocks: what any gzip reader takes.
fn gzip_stored(data: &[u8]) -> Vec<u8> {
    fn crc32(d: &[u8]) -> u32 {
        let mut c = 0xffff_ffffu32;
        for b in d {
            c ^= *b as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 { (c >> 1) ^ 0xedb8_8320 } else { c >> 1 };
            }
        }
        !c
    }
    let mut out = vec![0x1f, 0x8b, 8, 8, 0, 0, 0, 0, 0, 3];
    out.extend(b"companies.csv\0");
    let chunks: Vec<&[u8]> = if data.is_empty() { vec![&[][..]] } else { data.chunks(65535).collect() };
    for (i, ch) in chunks.iter().enumerate() {
        out.push(if i + 1 == chunks.len() { 1 } else { 0 });
        out.extend((ch.len() as u16).to_le_bytes());
        out.extend((!(ch.len() as u16)).to_le_bytes());
        out.extend(*ch);
    }
    out.extend(crc32(data).to_le_bytes());
    out.extend((data.len() as u32).to_le_bytes());
    out
}

type Calls = Arc<Mutex<Vec<(String, Option<String>)>>>;

/// A server for one file that answers HEAD and byte ranges; `cut_first_at` ends the first full download early.
fn server(file: Vec<u8>, cut_first_at: Option<usize>) -> (Fetch, Calls) {
    let calls: Calls = Arc::default();
    let cut = Arc::new(Mutex::new(cut_first_at));
    let c2 = calls.clone();
    let f: Fetch = Arc::new(move |url: &str, method: &str, range: Option<&str>| {
        c2.lock().unwrap().push((method.to_string(), range.map(str::to_string)));
        let mut headers = vec![("accept-ranges".to_string(), "bytes".to_string()), ("content-type".to_string(), "application/gzip".to_string())];
        if method == "HEAD" {
            headers.push(("content-length".into(), file.len().to_string()));
            return Ok(HttpResponse { status: 200, headers, url: url.into(), body: Box::new(std::io::empty()) });
        }
        let from: usize = range.and_then(|r| r.strip_prefix("bytes=")).and_then(|r| r.trim_end_matches('-').parse().ok()).unwrap_or(0);
        let mut body = file[from..].to_vec();
        if let Some(c) = cut.lock().unwrap().take() {
            body.truncate(c);
        }
        headers.push(("content-length".into(), (file.len() - from).to_string()));
        if range.is_some() {
            headers.push(("content-range".into(), format!("bytes {from}-{}/{}", file.len() - 1, file.len())));
        }
        Ok(HttpResponse { status: if range.is_some() { 206 } else { 200 }, headers, url: url.into(), body: Box::new(std::io::Cursor::new(body)) })
    });
    (f, calls)
}

const URL_GZ: &str = "https://download.example/pdl/companies.csv.gz?token=secret-fixture";

fn pdl_fixture() -> Vec<u8> {
    std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/engine/directory/fixtures/pdl-companies.handwritten.csv")).unwrap()
}

#[test]
fn people_data_labs_company_dataset() {
    let Some(k) = kit("pdl") else { return };
    let csv = pdl_fixture();
    let gz = gzip_stored(&csv);
    let allow: super::company_import::CheckUrl = Arc::new(|_: &str| Ok(()));

    // Tells the size before downloading, and refuses links that aren't https.
    let (f, calls) = server(gz.clone(), None);
    let got = pdl_check(URL_GZ, &f, &allow).unwrap();
    assert_eq!((got.bytes, got.filename.as_str(), got.resumable), (Some(gz.len() as u64), "companies.csv.gz", true));
    assert!(pdl_check("http://download.example/x", &f, &allow).unwrap_err().contains("https"));
    assert_eq!(*calls.lock().unwrap(), vec![("HEAD".to_string(), None)]);
    // The public-address check refuses this Mac, private addresses, social networks and odd ports.
    for u in ["https://127.0.0.1/x", "https://localhost/x", "https://www.linkedin.com/x", "https://example.com:8443/x", "https://10.0.0.1/x"] {
        assert!(super::company_import::assert_public_url(u).is_err(), "{u}");
    }

    // Downloads (carrying on after a cut), unpacks, and adds the companies keyed like the Directory's own.
    let (ds, job) = k
        .db
        .pg
        .as_role(Role::ServiceRole, &json!({ "sub": k.admin }), |tx| queue_company_import(tx, &k.admin, URL_GZ, None, Some(gz.len() as u64)))
        .unwrap()
        .unwrap();
    // One at a time.
    assert!(k.db.pg.as_role(Role::ServiceRole, &json!({ "sub": k.admin }), |tx| queue_company_import(tx, &k.admin, URL_GZ, None, None)).unwrap().is_err());
    let audit = k.db.pg.query("select a::text as d from public.audit_log a where target_id = $1", &[json!(ds)]).unwrap();
    assert!(!audit.is_empty());
    assert!(audit.iter().all(|r| !text(&r["d"]).contains("secret-fixture")));
    let (f, calls) = server(gz.clone(), Some(20));
    let mut d = CompanyImportDeps::new(k.db.pg.clone(), k.store.clone(), k.model.clone(), k.log());
    d.fetch = f;
    d.check_url = allow.clone();
    d.every = Duration::from_millis(10);
    let task = make_company_import(d.clone());
    // The first try is cut short: it's queued again, and the next try asks for the rest only.
    let e = run(&task, &job).unwrap_err();
    assert!(e.contains("ended early"), "{e}");
    let mut c = ctx();
    c.attempts = 2;
    task(&json!({ "directory_job_id": job }), &c).unwrap();
    assert_eq!(calls.lock().unwrap().iter().map(|c| c.1.clone()).collect::<Vec<_>>(), vec![None, Some("bytes=20-".to_string())]);
    let j = k.job(&job);
    assert!(j["error"].is_null(), "{}", j["error"]);
    assert_eq!(j["status"], "done");
    assert!(j["payload"].get("url").is_none());
    assert!(!json!(j).to_string().contains("secret-fixture"));
    assert_eq!(j["progress"]["companies"], 3);
    let dsr = k.dataset(&ds);
    assert_eq!((dsr["status"].clone(), dsr["rows_imported"].clone()), (json!("ready"), json!(3)));
    assert!(text(&dsr["licence"]).contains("CC BY 4.0"));
    let companies = k.q(&format!("select key, name, domain, website, city, country, employees, founded, linkedin_url, people from {} order by key", k.model.companies.sql()));
    assert_eq!(companies.len(), 3, "{companies:?}");
    let first = &companies[0];
    for (k2, v) in [
        ("key", json!("d:acmeanalytics.example")),
        ("name", json!("acme analytics")),
        ("website", json!("https://acmeanalytics.example")),
        ("city", json!("london")),
        ("country", json!("GB")),
        ("employees", json!("11-50")),
        ("founded", json!("2015")),
        ("linkedin_url", json!("https://www.linkedin.com/company/acme-analytics")),
        ("people", json!(0)),
    ] {
        assert_eq!(first[k2], v, "{k2}");
    }
    assert_eq!((companies[1]["key"].clone(), companies[1]["country"].clone(), companies[1]["founded"].clone()), (json!("d:brightline.example"), json!("US"), json!("2009")));
    assert_eq!((companies[2]["key"].clone(), companies[2]["domain"].clone()), (json!("n:no website|GB|leeds"), Value::Null));
    // Deleting the dataset removes its companies.
    k.model.dataset_deleted(&ds).unwrap();
    assert!(k.q(&format!("select key from {}", k.model.companies.sql())).is_empty());

    // Refuses a 7-Zip archive with what to do instead.
    let seven = vec![0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4];
    let sf = k.scratch.0.join("x.7z");
    std::fs::write(&sf, &seven).unwrap();
    assert_eq!(sniff(&sf), "7z");
    let (_, job) = k
        .db
        .pg
        .as_role(Role::ServiceRole, &json!({ "sub": k.admin }), |tx| queue_company_import(tx, &k.admin, "https://download.example/pdl.7z", None, None))
        .unwrap()
        .unwrap();
    d.fetch = server(seven, None).0;
    run(&make_company_import(d), &job).unwrap();
    let j = k.job(&job);
    assert_eq!(j["status"], "failed");
    assert!(text(&j["error"]).contains("7-Zip"));
}

#[test]
fn unpacks_gzip_and_zip_archives_in_rust() {
    let s = Scratch::new("unpack");
    let csv = pdl_fixture();
    let gz = s.0.join("a.gz");
    std::fs::write(&gz, gzip_stored(&csv)).unwrap();
    assert_eq!(sniff(&gz), "gzip");
    gunzip(&gz, &s.0.join("a.csv"), &|| false).unwrap();
    assert_eq!(std::fs::read(s.0.join("a.csv")).unwrap(), csv);
    // A damaged one is refused (its CRC-32).
    let mut bad = gzip_stored(&csv);
    let n = bad.len();
    bad[n - 8] ^= 0xff;
    std::fs::write(&gz, &bad).unwrap();
    assert!(gunzip(&gz, &s.0.join("b.csv"), &|| false).is_err());

    // zip: deflated entries in folders; the biggest data file is the dataset; __MACOSX is skipped.
    let zf = s.0.join("a.zip");
    {
        let mut w = zip::ZipWriter::new(std::fs::File::create(&zf).unwrap());
        let o = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        w.start_file("data/readme.txt", o).unwrap();
        std::io::Write::write_all(&mut w, b"hello").unwrap();
        w.start_file("data/companies.csv", o).unwrap();
        std::io::Write::write_all(&mut w, &csv).unwrap();
        w.start_file("__MACOSX/data/._companies.csv", o).unwrap();
        std::io::Write::write_all(&mut w, &vec![b'x'; csv.len() * 2]).unwrap();
        w.finish().unwrap();
    }
    assert_eq!(sniff(&zf), "zip");
    let into = s.0.join("unzipped");
    std::fs::create_dir_all(&into).unwrap();
    unzip(&zf, &into).unwrap();
    let big = super::company_import::biggest_data_file(&into).unwrap();
    assert!(big.ends_with("data/companies.csv"), "{big:?}");
    let mut got = vec![];
    std::fs::File::open(&big).unwrap().read_to_end(&mut got).unwrap();
    assert_eq!(got, csv);
    // JSON and CSV by their first bytes.
    std::fs::write(s.0.join("j"), b"  [{\"a\":1}]").unwrap();
    assert_eq!(sniff(&s.0.join("j")), "json");
    assert_eq!(sniff(&big), "csv");
}

// ------------------------------------------------------------------------------------------------ job-start-geo.test.ts

fn days_ago(n: i64) -> chrono::NaiveDate {
    let c = climbos_directory::local::store::iso_now();
    chrono::NaiveDate::parse_from_str(&c[..10], "%Y-%m-%d").unwrap() - chrono::Duration::days(n)
}

fn iso_days_ago(n: i64) -> String {
    days_ago(n).format("%Y-%m-%d").to_string()
}

const HEAD: &str = "first_name,last_name,email,title,person_seniority,person_functions,organization_name,organization_primary_domain,person_location_city,person_location_state,person_location_country,person_location_geojson,job_start_date";

fn apollo_csv(lines: &[Vec<String>]) -> String {
    let mut out = vec![HEAD.to_string()];
    for l in lines {
        out.push(l.iter().map(|v| if v.contains(',') || v.contains('"') { format!("\"{}\"", v.replace('"', "\"\"")) } else { v.clone() }).collect::<Vec<_>>().join(","));
    }
    out.join("\n")
}

fn row(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

#[test]
fn job_start_dates_and_geo_locations_on_import_and_promoted_once() {
    let Some(k) = kit("jobstart") else { return };
    let a40 = iso_days_ago(40);
    let fay = days_ago(200);
    let excel = (fay - chrono::NaiveDate::from_ymd_opt(1899, 12, 30).unwrap()).num_days().to_string();
    let hal = days_ago(730);
    let month_year = hal.format("%m/%Y").to_string();
    let rows_a = vec![
        row(&["Ann", "Ash", "ann@acme.io", "CTO", "c_suite", "['engineering']", "Acme", "acme.io", "Austin", "TX", "United States", "30.27, -97.74", &a40]),
        row(&["Bob", "Birch", "bob@beta.co", "VP Sales", "vp", "['sales']", "Beta", "beta.co", "", "", "", "-74.0060, 40.7128", "Jun 2017"]),
        row(&["Cat", "Cedar", "cat@gamma.ca", "Software Engineer", "entry", "['engineering']", "Gamma", "gamma.ca", "Toronto", "ON", "Canada", "NULL", "2019"]),
        row(&["Dan", "Dale", "dan@delta.com", "Marketing Manager", "manager", "marketing", "Delta", "delta.com", "Denver", "CO", "US", "garbage", "2031-01-01"]),
        row(&["Eve", "Elm", "eve@epsilon.com", "Account Executive", "senior", "sales", "Epsilon", "epsilon.com", "Round Rock", "TX", "US", "{\"type\":\"Point\",\"coordinates\":[-97.9,30.5]}", "1940-05-01"]),
        row(&["Fay", "Fir", "fay@zeta.com", "Head of People", "head", "human_resources", "Zeta", "zeta.com", "Boston", "MA", "US", "-71.06, 42.36", &excel]),
        row(&["Gil", "Gum", "gil@eta.com", "CEO", "c_suite", "", "Eta", "eta.com", "", "", "", "2.35, 48.86", "2015-03"]),
        row(&["Hal", "Hazel", "hal@theta.com", "Director of Finance", "director", "finance", "Theta", "theta.com", "Chicago", "IL", "US", "-87.63, 41.88", &month_year]),
    ];
    let headers: Vec<String> = HEAD.split(',').map(str::to_string).collect();
    // Every Apollo column is suggested.
    let m = suggest_mapping(&headers);
    assert_eq!(
        m,
        json!({ "0": "first_name", "1": "last_name", "2": "email", "3": "title", "4": "seniority", "5": "department", "6": "company", "7": "domain", "8": "city", "9": "state", "10": "country", "11": "geo", "12": "job_start" })
    );
    let f = k.file("apollo-a.csv", &apollo_csv(&rows_a));
    let (ds_a, job) = k.start(&f, "apollo-a", None, Some(m.clone()));
    run(&k.import_task(), &job).unwrap();
    let j = k.job(&job);
    assert_eq!(j["status"], "done", "{}", j["error"]);

    // The job start date with its precision; future and pre-1950 dates and an unreadable location left out.
    let people: std::collections::HashMap<String, Row> =
        k.q("select email, job_start_date, seniority, department, geo, city, state, country, region_blocked from $visible").into_iter().map(|r| (text(&r["email"]), r)).collect();
    let p = |e: &str| people.get(e).unwrap().clone();
    let pick = |e: &str, cols: &[&str]| Value::Array(cols.iter().map(|c| p(e)[*c].clone()).collect());
    assert_eq!(pick("ann@acme.io", &["job_start_date", "seniority", "department", "geo"]), json!([a40, "c_suite", "engineering", "30.27,-97.74"]));
    assert_eq!(pick("bob@beta.co", &["job_start_date", "geo"]), json!(["2017-06", "40.71,-74.01"]));
    assert_eq!(pick("cat@gamma.ca", &["job_start_date", "geo", "seniority"]), json!(["2019", null, "entry"]));
    assert_eq!(pick("dan@delta.com", &["job_start_date", "geo"]), json!([null, null]));
    assert_eq!(pick("eve@epsilon.com", &["job_start_date", "geo"]), json!([null, "30.5,-97.9"]));
    assert_eq!(p("fay@zeta.com")["job_start_date"], json!(fay.format("%Y-%m-%d").to_string()));
    assert_eq!(p("hal@theta.com")["job_start_date"], json!(hal.format("%Y-%m").to_string()));
    // Counted in the clean-up summary.
    let cleaned = &j["progress"]["cleaned"];
    assert_eq!(cleaned["job_start_bad"], 2);
    assert_eq!(cleaned["geo_bad"], 1);
    assert!(cleaned["place_geo"].as_u64().unwrap() >= 2);
    assert!(cleaned["job_start"].as_u64().unwrap() >= 3);
    // A missing place filled from coordinates, with its own lower-trust source; blocked by the coordinates' country.
    assert_eq!(pick("bob@beta.co", &["city", "state", "country"]), json!(["New York", "NY", "US"]));
    let bob = &k.q("select prov from $visible where email = 'bob@beta.co'")[0];
    assert_eq!(parse_token(bob["prov"]["city"].as_str()).unwrap().source, format!("geo:ds:{ds_a}"));
    assert_eq!(parse_token(bob["prov"]["country"].as_str()).unwrap().source, format!("geo:ds:{ds_a}"));
    assert_eq!(pick("gil@eta.com", &["country", "region_blocked"]), json!(["FR", true]));

    // Kept columns promoted once: a file imported as if before the targets existed keeps both columns as extras.
    let a20 = iso_days_ago(20);
    let f = k.file(
        "apollo-old.csv",
        &apollo_csv(&[
            row(&["Ivy", "Ivy", "ivy@iota.com", "COO", "c_suite", "", "Iota", "iota.com", "", "", "", "-122.42, 37.77; -122.35, 37.81", &a20]),
            row(&["Jon", "June", "jon@kappa.com", "Engineer", "", "", "Kappa", "kappa.com", "Seattle", "WA", "US", "", "2016"]),
        ]),
    );
    let mut old = m.clone();
    old["11"] = json!("extra");
    old["12"] = json!("extra");
    let (_, job) = k.start(&f, "apollo-old", None, Some(old));
    run(&k.import_task(), &job).unwrap();
    assert!(k.q("select job_start_date from $visible where email = 'ivy@iota.com'")[0]["job_start_date"].is_null());
    let id = queue_promote_extras(&k.db.pg, &k.store.root, false).unwrap().unwrap();
    let task = make_promote_extras(k.db.pg.clone(), k.model.clone(), Duration::from_millis(5));
    let (out, seen) = k.watching(&id, || task(&json!({ "directory_job_id": id }), &ctx()));
    out.unwrap();
    let j = k.db.pg.query("select status, result from public.directory_jobs where id = $1", &[json!(id)]).unwrap().remove(0);
    assert_eq!(j["status"], "done");
    assert_eq!(j["result"]["keys"], json!({ "job_start": ["job_start_date"], "geo": ["person_location_geojson"] }));
    assert_eq!((j["result"]["jobStart"].clone(), j["result"]["geo"].clone()), (json!(2), json!(1)));
    assert!(seen.iter().any(|p| p["stage"] == "Looking for kept columns"));
    let ivy = &k.q("select job_start_date, geo, city, country, prov from $visible where email = 'ivy@iota.com'")[0];
    assert_eq!((ivy["job_start_date"].clone(), ivy["geo"].clone(), ivy["city"].clone(), ivy["country"].clone()), (json!(a20), json!("37.79,-122.38;37.77,-122.42,37.81,-122.35"), json!("San Francisco"), json!("US")));
    assert!(parse_token(ivy["prov"]["city"].as_str()).unwrap().source.starts_with("geo:ds:"));
    // Once only.
    assert!(promote_done(&k.store.root));
    assert_eq!(queue_promote_extras(&k.db.pg, &k.store.root, false).unwrap(), None);
}

// ------------------------------------------------------------------------------------------------ smaller parts

#[test]
fn reads_chunks_with_as_many_threads_as_the_memory_cap_allows() {
    assert_eq!(read_parallelism("512MB", 8), (1, 1));
    assert_eq!(read_parallelism("1GB", 8), (2, 1));
    assert_eq!(read_parallelism("2GB", 8), (6, 2));
    assert_eq!(read_parallelism("8GB", 8), (8, 2));
    assert_eq!(read_parallelism("8GB", 2), (2, 1));
}

#[test]
fn words_for_time_left_and_the_clean_up() {
    assert_eq!(left(f64::NAN), "");
    assert_eq!(left(0.0), "");
    assert_eq!(left(1200.0), "about 5 s left");
    assert_eq!(left(23_000.0), "about 25 s left");
    assert_eq!(left(250_000.0), "about 4 min left");
    assert_eq!(left(4_320_000.0), "about 1 h 12 min left");
    // The rules in the order the import's bits use.
    let keys: Vec<&str> = CLEAN_RULES.iter().map(|(k, _)| *k).collect();
    assert_eq!(keys, climbos_directory::local::normalise_data::lists().d.clean_rule_keys.iter().map(String::as_str).collect::<Vec<_>>());
    let mut c = std::collections::BTreeMap::new();
    c.insert("email_typo".to_string(), 12431);
    c.insert("title".to_string(), 2);
    c.insert("throwaway_email".to_string(), 3002);
    c.insert("junk".to_string(), 0);
    assert_eq!(cleanup_summary(&c), "wrote out abbreviations in 2 job titles, fixed 12,431 email typos, rejected 3,002 throwaway emails");
}

#[test]
fn guesses_and_suggests_columns() {
    let h = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert_eq!(guess_directory_mapping(&h(&["Name", "E-mail", "Company", "Email", "Notes"])), json!({ "0": "full_name", "1": "email", "2": "company", "3": "extra", "4": "extra" }));
    assert_eq!(field_from_header("person_location_geojson"), Some(("geo", 1.0)));
    assert_eq!(field_from_header("Organization Website URL"), Some(("website", 1.0)));
    assert_eq!(field_from_header("organization_founded_year"), None);
    assert_eq!(field_from_header("Current role started on"), Some(("job_start", 0.85)));
    assert_eq!(field_from_header("lead_seniority"), Some(("seniority", 0.9)));
    assert_eq!(promotable_keys(&h(&["Joined", "job_start_date", "person_location_geojson", "start date"])), super::promote::PromoteKeys { job_start: h(&["job_start_date"]), geo: h(&["person_location_geojson"]) });
    // A lone latitude stays extra.
    assert_eq!(suggest_mapping(&h(&["email", "lat"])), json!({ "0": "email", "1": "extra" }));
}

#[test]
fn heavy_jobs_get_the_heavy_cap_and_give_memory_back() {
    let s = Scratch::new("recycle");
    let duck = s.duck();
    let seen = Arc::new(AtomicBool::new(false));
    let (d2, s2) = (duck.clone(), seen.clone());
    let inner: Task = Arc::new(move |_: &Value, _: &JobCtx| {
        s2.store(d2.is_heavy(), Ordering::SeqCst);
        d2.connect()?.run("select 1")?;
        Err("stopped on purpose".into())
    });
    let t = then_recycle(inner, "directory_import", duck.clone());
    assert_eq!(t(&json!({}), &ctx()).unwrap_err(), "stopped on purpose");
    assert!(seen.load(Ordering::SeqCst));
    assert!(!duck.is_heavy());
}

#[test]
fn the_launch_check_imports_and_searches_through_the_rpcs() {
    let Some(k) = kit("check") else { return };
    let f = k.file("check.csv", "email,name,title,country\nmary@check.io,Mary Check,Engineer,US\n");
    let task = k.import_task();
    let call = |name: &str, body: Value, admin: &str| -> Result<Value, String> {
        assert_eq!(admin, k.admin);
        match name {
            "climbos_directory_preview" => preview_source(Path::new(body["path"].as_str().unwrap()), None, Some(&k.store.duck)).map_err(|e| e.message),
            "climbos_directory_import_local" => {
                let (ds, job) = k.start(Path::new(body["path"].as_str().unwrap()), body["name"].as_str().unwrap(), None, Some(body["mapping"].clone()));
                run(&task, &job)?;
                Ok(json!({ "dataset_id": ds, "job_id": job }))
            }
            "climbos_directory_search" => Ok(json!({ "total": 1, "people": [{ "full_name": "Mary Check" }], "facets": {} })),
            _ => Err(format!("no {name}")),
        }
    };
    super::check::run_directory_check(&k.db.pg, &f.to_string_lossy(), &k.scratch.0, &call);
    let out: Value = serde_json::from_str(&std::fs::read_to_string(k.scratch.0.join("directory-check.json")).unwrap()).unwrap();
    assert_eq!(out["ok"], true, "{out}");
    assert_eq!(out["import"]["status"], "done");
    assert_eq!(out["import"]["inserted"], 1);
    assert_eq!(out["searches"]["keyword name"]["names"], json!(["Mary Check"]));
    assert_eq!(out["preview"]["headers"], json!(["email", "name", "title", "country"]));
}

// ------------------------------------------------------------------------------------------------ the bench

/// bench.ts writeCsv(): a synthetic contact CSV; about 5% repeat an earlier person, 2% have no usable email, every
/// 7th row has a quoted two-line note.
fn write_bench_csv(file: &Path, n: u64) {
    use std::io::Write;
    const FIRST: [&str; 20] = ["James", "Mary", "John", "Patricia", "Robert", "Jennifer", "Michael", "Linda", "William", "Elizabeth", "David", "Barbara", "Richard", "Susan", "Joseph", "Jessica", "Thomas", "Sarah", "Ana María", "Seán"];
    const LAST: [&str; 20] = ["Smith", "Johnson", "Williams", "Brown", "Jones", "Garcia", "Miller", "Davis", "Rodriguez", "Martinez", "O'Neill", "Lee", "Walker", "Hall", "Allen", "Young", "King", "Wright", "Scott", "Green"];
    const INDUSTRIES: [&str; 7] = ["Software", "Retail", "Finance", "Healthcare", "Construction", "Education", "Manufacturing"];
    const TITLES: [&str; 10] = ["CEO", "Founder", "VP Sales", "Head of Marketing", "Software Engineer", "Account Executive", "Operations Manager", "CFO", "Director of Growth", "Office Manager"];
    const PLACES: [[&str; 3]; 11] = [
        ["Austin", "TX", "US"], ["Denver", "CO", "US"], ["New York", "NY", "United States"], ["Toronto", "ON", "Canada"], ["Sydney", "NSW", "Australia"], ["Chicago", "IL", "USA"],
        ["Seattle", "WA", "US"], ["Vancouver", "BC", "CA"], ["Melbourne", "VIC", "AU"], ["London", "", "United Kingdom"], ["Berlin", "", "Germany"],
    ];
    let az = |s: &str| s.to_lowercase().chars().filter(|c| c.is_ascii_lowercase()).collect::<String>();
    let mut out = std::io::BufWriter::with_capacity(4 << 20, std::fs::File::create(file).unwrap());
    out.write_all(b"First Name,Last Name,Email,Company,Website,Title,Phone,LinkedIn,City,State,Country,Source,Notes,Industry,Employees\n").unwrap();
    for i in 0..n {
        let p = if i % 20 == 19 { i / 3 } else { i };
        let (f, l) = (FIRST[(p % 20) as usize], LAST[((p >> 3) % 20) as usize]);
        let co = p % 400_000;
        let [city, state, country] = PLACES[(p % 11) as usize];
        let email = if i % 50 == 49 { "n/a".to_string() } else { format!("{}.{}{p}@company{co}.com", az(f), az(l)) };
        let notes = if p % 7 == 0 { "\"Met at \"\"Expo\"\", follow up\nin Q3\"" } else { "" };
        let li = if p % 3 == 0 { format!("https://www.linkedin.com/in/{}-{p}", az(f)) } else { String::new() };
        writeln!(
            out,
            "{f},{l},{email},Company {co} Inc,https://www.company{co}.com,{},(512) 555-{:04},{li},{city},{state},{country},list-{},{notes},{},{}",
            TITLES[(p % 10) as usize],
            p % 10000,
            p % 5,
            INDUSTRIES[(co % 7) as usize],
            [8, 40, 150, 400, 900, 3000, 8000, 20000][(co % 8) as usize]
        )
        .unwrap();
    }
    out.flush().unwrap();
}

/// The import's timing on a big file (bench.ts, the import part), in release:
///   CSV=<file> | ROWS=3000000, MEMORY=4GB, THREADS=8, BENCH_DIR=<scratch folder>
///   cargo test --release --lib directory::import_tests::bench_import -- --ignored --nocapture
/// The step lines ("[directory] import Bench 1: ...") are the merge's steps with their times and limits.
#[test]
#[ignore]
fn bench_import() {
    use climbos_directory::local::{Boost, Duck, DuckOptions};
    let rows: u64 = std::env::var("ROWS").ok().and_then(|r| r.parse().ok()).unwrap_or(3_000_000);
    let dir = PathBuf::from(std::env::var("BENCH_DIR").unwrap_or_else(|_| std::env::temp_dir().join("climbos-bench-rust").to_string_lossy().into_owned()));
    std::fs::create_dir_all(&dir).unwrap();
    let csv = std::env::var("CSV").map(PathBuf::from).unwrap_or_else(|_| dir.join(format!("people-v2-{rows}.csv")));
    if !csv.exists() {
        let t = std::time::Instant::now();
        write_bench_csv(&csv, rows);
        eprintln!("wrote {}: {:.2} GB in {:.1} s", csv.display(), std::fs::metadata(&csv).unwrap().len() as f64 / 1e9, t.elapsed().as_secs_f64());
    }
    let bytes = std::fs::metadata(&csv).unwrap().len() as f64;
    let root = dir.join("directory");
    let _ = std::fs::remove_dir_all(&root);
    let duck = Duck::open(DuckOptions {
        temp_dir: root.join("tmp"),
        memory_limit: std::env::var("MEMORY").ok(),
        everyday_limit: None,
        threads: std::env::var("THREADS").ok().and_then(|t| t.parse().ok()),
        watch_dirs: vec![root.clone()],
        boost: Boost::Global,
    })
    .unwrap();
    eprintln!("DuckDB: memory_limit {} for heavy jobs, {} for searches, {} threads", duck.memory_limit(), duck.everyday_limit(), duck.threads());
    let Some(k) = kit_with("bench", Some(duck.clone())) else {
        eprintln!("no Postgres build: skipped");
        return;
    };
    let mut d = ImportDeps::new(k.db.pg.clone(), k.store.clone(), k.model.clone(), &k.scratch.0.join("storage"), k.log());
    if let Some(mb) = std::env::var("CHUNK_MB").ok().and_then(|m| m.parse::<u64>().ok()) {
        d.chunk_bytes = mb * 1024 * 1024;
    }
    // KEEP_MERGE=<folder>: keeps the last import's buckets of people found more than once for bench_merge.
    if let Ok(keep) = std::env::var("KEEP_MERGE") {
        *super::import::KEEP_MERGE_INPUT.lock().unwrap() = Some(PathBuf::from(keep));
    }
    let task = then_recycle(make_import(d), "directory_import", duck.clone());
    // TWICE=1 imports the same file again as a second dataset: every row then matches someone stored (the worst case
    // for merging).
    let passes = if std::env::var("TWICE").is_ok() { 2 } else { 1 };
    for pass in 1..=passes {
        eprintln!("-- import {pass}{}", if pass == 2 { " (same file again: every row matches someone stored)" } else { "" });
        let (_, job) = k.start(&csv, &format!("Bench {pass}"), None, None);
        let t0 = std::time::Instant::now();
        run(&task, &job).unwrap();
        let total = t0.elapsed().as_secs_f64();
        let j = k.job(&job);
        let p = &j["progress"];
        eprintln!("status {} {}", j["status"], text(&j["error"]));
        eprintln!("rows {}, new {}, merged {}, blocked {}, unusable {}", p["rows_read"], p["inserted"], p["merged"], p["blocked"], p["invalid"]);
        let rr = p["rows_read"].as_f64().unwrap_or(0.0);
        eprintln!("total {total:.1} s: {} rows/s, {:.0} MB/s", super::types::en_gb((rr / total).round()), bytes / 1e6 / total);
    }
    eprintln!("directory on disk {:.2} GB for {} people", k.store.manifest().bytes as f64 / 1e9, k.store.manifest().totals.people);
}

/// The import's merge of people found more than once on its own, on buckets kept by bench_import (KEEP_MERGE), in this
/// process or in a climbos-dirhost child (how the TypeScript engine ran DuckDB), with the same statement and settings:
///   MERGE_INPUT=<KEEP_MERGE folder> MODE=inproc|dirhost [DIRHOST=<binary>] [MEMORY=..] [THREADS=..] [PASSES=n]
///   cargo test --release --lib directory::import_tests::bench_merge -- --ignored --nocapture
#[test]
#[ignore]
fn bench_merge() {
    use climbos_directory::local::{Boost, Duck, DuckOptions};
    use std::io::{BufRead, BufReader, Write};
    use std::time::Instant;
    let input = PathBuf::from(std::env::var("MERGE_INPUT").expect("MERGE_INPUT"));
    let sql = std::fs::read_to_string(input.join("merge.sql")).unwrap();
    let defs: Vec<String> = serde_json::from_str(&std::fs::read_to_string(input.join("defs.json")).unwrap()).unwrap();
    let mut buckets = list_dir(&input.join("dups"));
    buckets.sort();
    let out_dir = input.join("out");
    let mode = std::env::var("MODE").unwrap_or_else(|_| "inproc".into());
    let passes: usize = std::env::var("PASSES").ok().and_then(|p| p.parse().ok()).unwrap_or(1);
    let duck = Duck::open(DuckOptions {
        temp_dir: input.join("tmp"),
        memory_limit: std::env::var("MEMORY").ok(),
        everyday_limit: None,
        threads: std::env::var("THREADS").ok().and_then(|t| t.parse().ok()),
        watch_dirs: vec![input.clone()],
        boost: Boost::Off,
    })
    .unwrap();
    let statement = |b: &str, i: usize| {
        let _ = std::fs::create_dir_all(&out_dir);
        sql.replace("@FILES@", &input.join("dups").join(b).join("*.parquet").to_string_lossy()).replace("@OUT@", &out_dir.join(format!("dup-{i}.parquet")).to_string_lossy())
    };
    for (i, d) in defs.iter().enumerate() {
        duck.define(&format!("bench-{i}"), d).unwrap();
    }
    // PRE="<sql>;;<sql>": statements run on the merging connection first (settings, tables that hold memory).
    let pre: Vec<String> = std::env::var("PRE").map(|p| p.split(";;").map(str::to_string).filter(|s| !s.trim().is_empty()).collect()).unwrap_or_default();
    eprintln!("{} buckets, mode {mode}, memory_limit {}, {} threads", buckets.len(), duck.memory_limit(), duck.threads());
    for pass in 1..=passes {
        let t0 = Instant::now();
        let mut each = vec![];
        if mode == "dirhost" {
            let bin = std::env::var("DIRHOST").map(PathBuf::from).unwrap_or_else(|_| Path::new(env!("CARGO_MANIFEST_DIR")).join("target/release/climbos-dirhost"));
            let mut child = std::process::Command::new(bin).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).spawn().unwrap();
            let mut tx = child.stdin.take().unwrap();
            let mut rx = BufReader::new(child.stdout.take().unwrap());
            let mut n = 0;
            let mut call = |command: &str, params: Value| -> Value {
                n += 1;
                writeln!(tx, "{}", json!({ "event": "shell", "requestId": n.to_string(), "command": command, "params": params })).unwrap();
                loop {
                    let mut line = String::new();
                    rx.read_line(&mut line).unwrap();
                    let v: Value = serde_json::from_str(&line).unwrap();
                    if v["method"] == "shell.result" {
                        assert!(v["params"]["error"].is_null(), "{command}: {}", v["params"]["error"]);
                        return v["params"]["result"].clone();
                    }
                }
            };
            let spill = input.join("tmp").join("dirhost");
            std::fs::create_dir_all(&spill).unwrap();
            call(
                "duck.open",
                json!({ "db": "b", "config": {
                    "threads": duck.threads().to_string(), "partitioned_write_flush_threshold": "50000",
                    "autoinstall_known_extensions": "false", "autoload_known_extensions": "true",
                    "memory_limit": duck.memory_limit(), "temp_directory": spill.to_string_lossy(), "max_temp_directory_size": "100000MB" } }),
            );
            call("duck.connect", json!({ "db": "b", "conn": "b:1" }));
            for d in defs.iter().chain(pre.iter()) {
                call("duck.run", json!({ "conn": "b:1", "sql": d }));
            }
            for (i, b) in buckets.iter().enumerate() {
                let t = Instant::now();
                call("duck.run", json!({ "conn": "b:1", "sql": statement(b, i) }));
                each.push(t.elapsed().as_secs_f64());
            }
            drop(tx);
            let _ = child.wait();
        } else {
            duck.heavy(|| {
                let c = duck.connect().unwrap();
                for p in &pre {
                    c.run(p).unwrap();
                }
                for (i, b) in buckets.iter().enumerate() {
                    let t = Instant::now();
                    c.run(&statement(b, i)).unwrap();
                    each.push(t.elapsed().as_secs_f64());
                }
            });
            duck.close();
        }
        let total = t0.elapsed().as_secs_f64();
        each.sort_by(f64::total_cmp);
        eprintln!("pass {pass} {mode}: {total:.1} s for {} buckets (median {:.2} s, slowest {:.2} s)", each.len(), each[each.len() / 2], each[each.len() - 1]);
    }
}


// HANDOFF 2026-12-07: a small first import (first/last name, reserved test domains) wrote 0 people.
#[test]
fn a_first_import_with_only_test_domains_adds_nothing_and_finishes() {
    let Some(k) = kit("import-first-small") else { return };
    let mut s = String::from("First Name,Last Name,Job Title,Company,Domain,Email");
    for i in 0..420 {
        let dom = if i % 2 == 0 { format!("co{}.example.com", i % 7) } else { format!("firm{}.example", i % 5) };
        s.push_str(&format!("\nAda{i},Lovelace{i},Engineer,Firm {},{dom},ada{i}@{dom}", i % 5));
    }
    let f = k.file("sample.csv", &s);
    let (_ds, job) = k.start(&f, "Sample", None, None);
    let r = run(&k.import_task(), &job);
    let j = k.job(&job);
    r.unwrap();
    // Reserved test domains are rejected on purpose; the import says so and finishes instead of failing.
    assert_eq!(j["status"], "done", "{:?}", j["error"]);
    assert!(has_all(&j["progress"]["history"], &["Nothing to add: none of the 420 rows could be used (the rejects file says why)"]), "{}", j["progress"]["history"]);
    assert!(versions(&k).is_empty(), "{:?}", versions(&k));

    // A later real file still becomes the first version.
    let ds = import_csv(&k, "real", &["ada@acme.com,Ada Lovelace".into(), "bob@shop.co.uk,Bob Smith".into()]);
    assert!(!ds.is_empty());
    assert_eq!(versions(&k).len(), 1);
}
